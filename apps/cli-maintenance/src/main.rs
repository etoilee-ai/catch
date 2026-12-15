//! One JSON response on stdout; update progress on stderr.
use catch_cli_maintenance::{Error, MaintenanceClient, OperationOptions, Stage, Version};
use serde_json::{Value, json};
use std::process::ExitCode;

const USAGE: &str = "catch-maintain <inspect|plan|update|verify|install-plan|install|auth-status|login> <agent-id> [--minimum VERSION] [--channel-version VERSION] [--expect-target KEY]";

fn main() -> ExitCode {
    let (response, ok) = match run() {
        Ok(pair) => pair,
        Err(error) => (json!(error.at_stage(Stage::Request).response()), false),
    };
    println!("{response}");
    if ok { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

fn options(operation: &str, args: &[String]) -> Result<OperationOptions, Error> {
    let mut options = OperationOptions::default();
    for pair in args.chunks(2) {
        let [option, value] = pair else {
            return Err(Error::Message(USAGE.into()));
        };
        if operation == "update" && option == "--expect-target" {
            if value.is_empty() || options.expected_target.replace(value.clone()).is_some() {
                return Err(Error::Message(USAGE.into()));
            }
            continue;
        }
        let slot = match (operation, option.as_str()) {
            ("verify" | "update" | "install" | "install-plan", "--minimum") => {
                &mut options.requirements.minimum
            }
            ("verify" | "update" | "install" | "install-plan", "--channel-version") => {
                &mut options.requirements.channel_version
            }
            _ => return Err(Error::Message(USAGE.into())),
        };
        if slot.is_some() {
            return Err(Error::Message(USAGE.into()));
        }
        *slot = Some(Version::parse(value).map_err(|error| Error::Message(error.to_string()))?);
    }
    Ok(options)
}

fn run() -> Result<(Value, bool), Error> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [operation, agent, args @ ..] = &args[..] else {
        return Err(Error::Message(USAGE.into()));
    };
    let mut options = options(operation, args)?;
    let host = catch_source::host_env_from_process()
        .map_err(|error| Error::from(error).at_stage(Stage::Environment))?;
    let adapters = catch_registry::adapters(&host);
    let adapter = adapters
        .iter()
        .find(|adapter| adapter.id.as_str() == agent)
        .ok_or_else(|| Error::Message(format!("unknown adapter: {agent}")))?;
    if options.requirements.minimum.is_none() {
        options.requirements.minimum = adapter.cli_requirements().minimum;
    }
    let host = catch_source::cli_host(&host, &adapters);
    let target = adapter.into();
    let client = MaintenanceClient::new(host.clone());
    match operation.as_str() {
        "inspect" => Ok((json!(client.inspect(target, &options)?), true)),
        "plan" => Ok((json!(client.plan_update(target, &options)?), true)),
        "install-plan" => Ok((json!(client.plan_install(target, &options)?), true)),
        "verify" => {
            let verified = client.verify(target, &options)?;
            Ok((json!(verified), verified.satisfies_requirements()))
        }
        "auth-status" | "login" => {
            // This standalone terminal process owns signals. Embedded desktop calls use the
            // facade with explicit cancellation and the application's shutdown gate instead.
            let status = if operation == "login" {
                catch_cli_maintenance::login_interruptible(&host, target)
                    .map_err(|error| error.at_stage(Stage::Login))?
            } else {
                catch_cli_maintenance::auth_status_interruptible(&host, target)
                    .map_err(|error| error.at_stage(Stage::Authentication))?
            };
            Ok((
                json!({"authentication": status}),
                operation == "auth-status"
                    || status == catch_cli_maintenance::CliAuthentication::Authenticated,
            ))
        }
        "install" => {
            let installed =
                catch_cli_maintenance::install(&host, target, &options.requirements, true, |phase| {
                    eprintln!("{}", json!({"phase": phase}));
                })
                .map_err(|error| error.at_stage(Stage::Install))?;
            Ok((json!(installed), installed.after.satisfies_requirements()))
        }
        "update" => {
            let updated = catch_cli_maintenance::update_with_expected_target(
                &host,
                target,
                &options.requirements,
                options.expected_target.as_deref(),
                true,
                |phase| eprintln!("{}", json!({"phase": phase})),
            )
            .map_err(|error| error.at_stage(Stage::Update))?;
            Ok((json!(updated), updated.after.satisfies_requirements()))
        }
        _ => Err(Error::Message(USAGE.into())),
    }
}
