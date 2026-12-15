//! One desktop app per profile. The first launch on a data directory locks `app.lock` there and
//! listens on a loopback port that it writes to `app.port`. A later launch on the same directory
//! finds the lock taken, connects to that port so the running app comes forward, and exits. A
//! profile is its data directory, so other profiles, each build channel's included, open
//! independently. The OS releases the lock when the app's process ends, however it ends.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::time::Duration;

const LOCK: &str = "app.lock";
const PORT: &str = "app.port";
/// How long a later launch keeps trying to reach an app that has taken the lock but may not have
/// written its port yet.
const ATTEMPTS: u32 = 20;
const PAUSE: Duration = Duration::from_millis(150);

pub enum Launch {
    /// This process is the profile's app while it keeps the instance.
    First(Instance),
    /// Another app has the profile; `forwarded` says whether its wake-up port was reached.
    Running { forwarded: bool },
}

/// Holds the profile's lock; dropping it frees the profile.
pub struct Instance {
    _lock: File,
    listener: TcpListener,
}

impl Instance {
    /// Calls `forward` for each later launch on this profile, for the rest of the process.
    pub fn serve(&self, forward: impl Fn() + Send + 'static) -> io::Result<()> {
        let listener = self.listener.try_clone()?;
        std::thread::spawn(move || {
            for launch in listener.incoming() {
                if launch.is_ok() {
                    forward();
                }
            }
        });
        Ok(())
    }
}

/// Claims the profile in `data_dir` for this process, or hands over to the app that has it.
pub fn claim(data_dir: &Path) -> io::Result<Launch> {
    fs::create_dir_all(data_dir)?;
    let lock = OpenOptions::new().create(true).truncate(false).write(true).open(data_dir.join(LOCK))?;
    match lock.try_lock() {
        Ok(()) => {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
            // Windows locks the locked file's bytes against other readers, so the port has its own
            // file. The newline marks it complete for a reader that races this write.
            fs::write(data_dir.join(PORT), format!("{}\n", listener.local_addr()?.port()))?;
            Ok(Launch::First(Instance { _lock: lock, listener }))
        }
        Err(TryLockError::WouldBlock) => Ok(Launch::Running { forwarded: forward(data_dir) }),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

/// Bringing the running app forward is best effort: it has the profile whether or not it answers.
fn forward(data_dir: &Path) -> bool {
    for _ in 0..ATTEMPTS {
        let port = fs::read_to_string(data_dir.join(PORT))
            .ok()
            .and_then(|text| text.strip_suffix('\n').and_then(|port| port.parse::<u16>().ok()));
        if let Some(port) = port {
            let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
            if TcpStream::connect_timeout(&address, PAUSE).is_ok() {
                return true;
            }
        }
        std::thread::sleep(PAUSE);
    }
    false
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;

    fn first(dir: &Path) -> Instance {
        match claim(dir).unwrap() {
            Launch::First(instance) => instance,
            Launch::Running { .. } => panic!("the profile was free"),
        }
    }

    #[test]
    fn a_later_launch_on_the_same_profile_hands_over_and_another_profile_opens() {
        let root = tempfile::tempdir().unwrap();
        let (profile, other) = (root.path().join("profile"), root.path().join("other"));
        let running = first(&profile);
        let (forwarded, launches) = mpsc::channel();
        running.serve(move || forwarded.send(()).unwrap()).unwrap();

        assert!(matches!(claim(&profile).unwrap(), Launch::Running { forwarded: true }));
        launches.recv_timeout(Duration::from_secs(10)).expect("the running app is asked to come forward");
        let beside = first(&other);

        drop((beside, running));
        root.close().unwrap();
    }

    #[test]
    fn the_profile_is_free_again_once_its_app_has_ended() {
        let root = tempfile::tempdir().unwrap();
        drop(first(root.path()));
        drop(first(root.path()));
        root.close().unwrap();
    }
}
