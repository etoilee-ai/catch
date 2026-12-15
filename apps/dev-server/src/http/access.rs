//! Reject browser requests whose authority or origin is not this loopback listener.

#[derive(Default)]
pub struct Access {
    host: Option<String>,
    origin: Option<String>,
}

impl Access {
    pub fn header(&mut self, name: &str, value: &str) -> Result<(), u16> {
        let field = if name.eq_ignore_ascii_case("host") {
            &mut self.host
        } else if name.eq_ignore_ascii_case("origin") {
            &mut self.origin
        } else {
            return Ok(());
        };
        if field.replace(value.trim().to_owned()).is_some() {
            return Err(403);
        }
        Ok(())
    }

    pub fn validate(&self, port: u16) -> Result<(), u16> {
        let Some(host) = &self.host else { return Err(403) };
        if host != &format!("127.0.0.1:{port}") && host != &format!("localhost:{port}") {
            return Err(403);
        }
        if self.origin.as_ref().is_some_and(|origin| origin != &format!("http://{host}")) {
            return Err(403);
        }
        Ok(())
    }
}
