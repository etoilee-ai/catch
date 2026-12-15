//! The channel's command on `PATH` in settings, answered as the desktop's commands of the same names
//! answer them (ADR-0015 §3), with a `usr/local/bin` in the server's home in place of the system's.
//! The server carries no CLI, so its own executable stands in for the one the link points at.

use serde_json::Value;

use crate::reads::{Engine, ReadError};

pub fn answer(engine: &Engine, method: &str, args: &Value) -> Option<Result<Value, ReadError>> {
    crate::methods::dispatch(METHODS, engine, method, args)
}

crate::methods::methods! { engine;
    "terminalCommand" => TerminalCommand {} { use_case(engine, Ask::Overview) },
    "addTerminalCommand" => AddTerminalCommand {} { use_case(engine, Ask::Add) },
    "removeTerminalCommand" => RemoveTerminalCommand {} { use_case(engine, Ask::Remove) },
}

#[derive(Clone, Copy)]
enum Ask {
    Overview,
    Add,
    Remove,
}

#[cfg(unix)]
fn use_case(engine: &Engine, ask: Ask) -> Result<Value, ReadError> {
    use catch_domain::{BuildChannel, SystemText};
    use catch_engine::terminal_command::{self, Links};
    use serde_json::json;

    let cli = std::env::current_exe().map_err(|error| crate::reads::RequestError::Failed {
        message: SystemText::of(&error),
        retryable: false,
    })?;
    let command = BuildChannel::current().command();
    let dir = engine.host.home.join("usr").join("local").join("bin");
    let links =
        Links::new(command, &cli, &dir, &engine.data_dir, links::Granting { own_home: engine.own_home });
    Ok(match ask {
        Ask::Overview => json!(terminal_command::overview(&links, command)),
        Ask::Add => json!(terminal_command::add(&links)?),
        Ask::Remove => json!(terminal_command::remove(&links)?),
    })
}

/// The server shows the links of macOS; it never changes the user's Windows `Path`.
#[cfg(windows)]
fn use_case(_: &Engine, _: Ask) -> Result<Value, ReadError> {
    let unsupported = "the development server puts the command on PATH only on macOS and Linux";
    Err(crate::reads::RequestError::Failed {
        message: catch_domain::SystemText::verbatim(unsupported),
        retryable: false,
    }
    .into())
}

#[cfg(unix)]
mod links {
    use std::fs;
    use std::io;
    use std::os::unix::fs::symlink;

    use catch_domain::SystemText;
    use catch_engine::terminal_command::{Administrator, Change, Granted, TerminalCommandError};

    /// A user who enters their password when macOS asks for an administrator: the server's
    /// `usr/local/bin` does not exist until the command is first added, as on a new Mac with Apple
    /// silicon, so adding goes this way. It writes only in a home that is the server's own.
    pub struct Granting {
        pub own_home: bool,
    }

    impl Administrator for Granting {
        fn make(&self, change: Change<'_>) -> Result<Granted, TerminalCommandError> {
            let (Change::Link { link, .. } | Change::Relink { link, .. } | Change::Unlink { link }) = change;
            let made = match change {
                _ if !self.own_home => Err(io::Error::from(io::ErrorKind::PermissionDenied)),
                Change::Link { dir, target, link } => {
                    fs::create_dir_all(dir).and_then(|()| symlink(target, link))
                }
                Change::Relink { target, link } => fs::remove_file(link).and_then(|()| symlink(target, link)),
                Change::Unlink { link } => fs::remove_file(link),
            };
            made.map(|()| Granted::Done).map_err(|error| TerminalCommandError::Failed {
                path: link.display().to_string(),
                detail: SystemText::of(&error),
            })
        }
    }
}
