//! Drain rejected requests after half-closing so unread input does not reset away the 503.

use std::io::{self, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::time::{Duration, Instant};

use super::RequestStream;

const TIMEOUT: Duration = Duration::from_millis(100);
const MAX_PENDING: usize = 8;

pub struct Rejections(SyncSender<TcpStream>);

impl Rejections {
    pub fn start() -> io::Result<Self> {
        let (send, receive) = sync_channel(MAX_PENDING);
        std::thread::Builder::new().name("dev-http-reject".into()).spawn(move || {
            for stream in receive {
                let _ = reject(stream);
            }
        })?;
        Ok(Self(send))
    }

    pub fn enqueue(&self, stream: TcpStream) {
        // Even overload handling has a resource limit; a full queue closes without a response.
        let _ = self.0.try_send(stream);
    }
}

fn reject(mut stream: TcpStream) -> io::Result<()> {
    let deadline = Instant::now() + TIMEOUT;
    stream.set_write_timeout(Some(TIMEOUT))?;
    stream
        .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")?;
    stream.shutdown(Shutdown::Write)?;
    io::copy(&mut RequestStream { stream, deadline }, &mut io::sink())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn a_client_that_keeps_its_side_open_cannot_hold_the_worker() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let _client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let stream = listener.accept().unwrap().0;
        let started = Instant::now();
        let error = reject(stream).unwrap_err();
        assert!(matches!(error.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock));
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
