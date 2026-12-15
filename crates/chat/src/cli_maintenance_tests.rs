//! Cleanup admission is platform independent and requires no installed CLI or credentials.
use catch_domain::{CliInstallAction, CliInstallPhase, HostEnv, shutdown::ShutdownError};

use crate::{ChatError, Chats, cli_maintenance::progress_plan};

fn setup() -> (tempfile::TempDir, Chats, Vec<catch_source::SourceAdapter>) {
    let home = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), ..Default::default() };
    let adapters = vec![catch_adapter_codex::adapter(&host)];
    let chats = Chats::new(host, home.path().into(), || {});
    (home, chats, adapters)
}

#[test]
fn host_callback_panics_block_new_work_across_client_generations() {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    for panic_at in [0, 1] {
        let (_home, mut chats, adapters) = setup();
        let notifications = Arc::new(AtomicUsize::new(0));
        chats.changed = Arc::new(move || {
            assert_ne!(notifications.fetch_add(1, Ordering::SeqCst), panic_at, "host notification panic");
        });
        let snapshot = chats.maintenance_snapshot(&adapters).unwrap();
        let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let operation = chats
                .begin_cli_operation(
                    "codex",
                    progress_plan(CliInstallAction::Update),
                    CliInstallPhase::Verifying.into(),
                    &snapshot,
                )
                .unwrap();
            operation.finish();
        }));
        assert!(panic.is_err());
        let mut host = chats.host();
        host.vars.insert("TEST_CONFIGURATION".into(), "changed".into());
        chats.set_source_host(host);
        assert_eq!(snapshot.client.check_admission(), Err(ShutdownError::Unconfirmed));
        assert!(matches!(
            chats.cli_auth_status(&adapters, "codex"),
            Err(ChatError::Shutdown(ShutdownError::Unconfirmed))
        ));
        let cwd = chats.host().home.to_string_lossy().into_owned();
        assert!(matches!(
            chats.start(&adapters, "codex", &cwd, None, None, None),
            Err(ChatError::Shutdown(ShutdownError::Unconfirmed))
        ));
    }
}

#[test]
fn operation_completion_is_published_only_after_cleanup_admission_is_decided() {
    use std::sync::{Arc, Mutex, OnceLock, Weak};
    for uncertain in [false, true] {
        let (_home, mut chats, adapters) = setup();
        let owner: Arc<OnceLock<Weak<Chats>>> = Arc::default();
        let observed = Arc::new(Mutex::new(Vec::new()));
        let (callback_owner, callback_observed) = (owner.clone(), observed.clone());
        chats.changed = Arc::new(move || {
            let chats = callback_owner.get().unwrap().upgrade().unwrap();
            callback_observed.lock().unwrap().push((
                matches!(chats.ensure_running(), Err(ChatError::Shutdown(ShutdownError::Unconfirmed))),
                crate::recover(&chats.cli_install).is_some(),
                chats.shutdown.status().pending > 0,
            ));
        });
        let chats = Arc::new(chats);
        owner.set(Arc::downgrade(&chats)).unwrap();
        let snapshot = chats.maintenance_snapshot(&adapters).unwrap();
        let operation = chats
            .begin_cli_operation(
                "codex",
                progress_plan(CliInstallAction::Update),
                CliInstallPhase::Verifying.into(),
                &snapshot,
            )
            .unwrap();
        if uncertain {
            drop(chats.shutdown.admit().unwrap());
        }
        operation.finish();
        assert_eq!(*observed.lock().unwrap(), [(false, true, true), (uncertain, uncertain, true)]);
    }
}
