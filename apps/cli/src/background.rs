//! Private installed collector: no window, watcher, telemetry, network client or agent process.
use std::path::Path;
use std::process::ExitCode;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use catch_engine::background_archive::{enabled, installation_exists, permits_sources, source_snapshot};
use catch_store::{StoreError, Writer};

fn main() -> ExitCode {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!(
            "catch-background-sync {} {}",
            catch_domain::BuildChannel::current().identifier(),
            option_env!("CATCH_RELEASE_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))
        );
        return ExitCode::SUCCESS;
    }
    if !cfg!(target_os = "macos") {
        return ExitCode::SUCCESS;
    }
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => {
            // Scheduled jobs have no reader for detailed paths/content; foreground recovery still
            // reports storage and source failures with the existing UI.
            eprintln!("catch-background-sync: collection_failed");
            ExitCode::from(2)
        }
    }
}

fn run() -> anyhow::Result<()> {
    let executable = std::env::current_exe()?;
    if !installation_exists(&executable) {
        return Ok(());
    }
    let mut host = catch_source::host_env_from_process()?;
    // launchd may inherit shell overrides. Only the installed channel and its saved locations
    // decide where unattended collection reads and writes.
    host.vars.clear();
    let data = catch_store::default_data_dir(&host);
    collect(&data, &host, move || installation_exists(&executable), shutdown::install)
}

fn collect(
    data: &Path,
    host: &catch_domain::HostEnv,
    installed: impl Fn() -> bool + Send + Sync + 'static,
    prepare: impl FnOnce(&catch_engine::Engine, Arc<AtomicBool>) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    if !installed() || !enabled(data)? || !data.join("archive.db").is_file() {
        return Ok(());
    }
    let Some(sources) = source_snapshot(data)? else { return Ok(()) };
    if catch_registry::adapters(host)
        .iter()
        .any(|adapter| !sources.directories.contains_key(adapter.id.as_str()))
    {
        return Ok(());
    }
    let baseline = catch_registry::configured_host(host, &sources.directories);
    let store = match Writer::open(data) {
        Ok(store) => store,
        Err(StoreError::Locked(_)) => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    if !installed() || !enabled(data)? {
        return Ok(());
    }
    let (_, mut adapters) =
        catch_registry::configured_adapters(&baseline, &store.reader().source_directories()?);
    let base = sources.cwd.clone();
    let data = data.to_path_buf();
    let stopped = Arc::new(AtomicBool::new(false));
    let revoked = Arc::clone(&stopped);
    let permitted: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(move || {
        if revoked.load(Ordering::SeqCst) {
            return false;
        }
        let allowed = installed() && permits_sources(&data, &sources).unwrap_or(false);
        if !allowed {
            revoked.store(true, Ordering::SeqCst);
        }
        allowed && !revoked.load(Ordering::SeqCst)
    });
    for adapter in &mut adapters {
        anyhow::ensure!(
            adapter.reader.restrict_background(catch_source::files::SourceFiles::background(
                &host.home,
                base.as_deref(),
                Arc::clone(&permitted),
            )),
            "source does not support scheduled reads"
        );
    }
    let mut engine = catch_engine::Engine::new(store, adapters, host.clone());
    engine.archive_only();
    prepare(&engine, stopped)?;
    catch_engine::writer::sync_once_while(&mut engine, || permitted())?;
    Ok(())
}

#[path = "background/shutdown.rs"]
mod shutdown;
#[cfg(test)]
#[path = "background/tests.rs"]
mod tests;
