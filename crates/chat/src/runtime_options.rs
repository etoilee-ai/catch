//! Keep transport configuration while preventing inherited interpreter code-loading/debug controls.

/// Node's NODE_OPTIONS grammar uses spaces, double quotes and backslash escapes inside quotes.
/// Single quotes are literal; shell tokenizers would change Windows paths and quoted option values.
fn arguments(input: &str) -> Option<Vec<String>> {
    let mut result = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = input.chars();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' if quoted => current.push(chars.next()?),
            '"' => quoted = !quoted,
            ' ' if !quoted => {
                if !current.is_empty() {
                    result.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(ch),
        }
    }
    if quoted {
        return None;
    }
    if !current.is_empty() {
        result.push(current);
    }
    Some(result)
}

fn boolean(name: &str) -> bool {
    let name = name.strip_prefix("--no-").map_or(name.to_owned(), |rest| format!("--{rest}"));
    matches!(
        name.as_str(),
        "--use-openssl-ca"
            | "--use-bundled-ca"
            | "--use-system-ca"
            | "--use-env-proxy"
            | "--openssl-shared-config"
            | "--openssl-legacy-provider"
            | "--tls-min-v1.0"
            | "--tls-min-v1.1"
            | "--tls-min-v1.2"
            | "--tls-min-v1.3"
            | "--tls-max-v1.2"
            | "--tls-max-v1.3"
    )
}

fn quote(value: &str) -> String {
    if value.contains([' ', '"', '\\']) {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        value.to_owned()
    }
}

/// CA and proxy selectors are part of the user's effective connection settings, even when they
/// share NODE_OPTIONS with a broken preload. Never read the configuration/certificate files here.
pub(super) fn transport_options(input: &str) -> String {
    let Some(args) = arguments(input) else { return String::new() };
    let mut args = args.iter().peekable();
    let mut kept = Vec::new();
    while let Some(arg) = args.next() {
        let (name, value) =
            arg.split_once('=').map_or((arg.as_str(), None), |(name, value)| (name, Some(value)));
        let name = name.replace('_', "-");
        if boolean(&name) {
            kept.push(quote(arg));
        } else if matches!(name.as_str(), "--openssl-config" | "--tls-cipher-list") {
            let value = value.or_else(|| args.next_if(|next| !next.starts_with('-')).map(String::as_str));
            if let Some(value) = value {
                kept.push(quote(&format!("{name}={value}")));
            }
        }
    }
    kept.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_certificate_and_proxy_controls_without_preloads_or_debuggers() {
        assert_eq!(
            transport_options(
                "--require bad.js --use-openssl-ca --inspect-brk --use-env-proxy --import=bad.mjs"
            ),
            "--use-openssl-ca --use-env-proxy"
        );
        assert_eq!(
            transport_options("--use-system-ca --use_openssl_ca --no-use-system-ca --tls-min-v1.2"),
            "--use-system-ca --use_openssl_ca --no-use-system-ca --tls-min-v1.2"
        );
    }

    #[test]
    fn preserves_quoted_transport_values_and_windows_escapes() {
        let input = r#"--openssl-config="C:\\Company Roots\\openssl.cnf" --require="/bad/--use-system-ca" --tls-cipher-list "HIGH:!aNULL""#;
        let output = transport_options(input);
        assert_eq!(
            arguments(&output).unwrap(),
            [r"--openssl-config=C:\Company Roots\openssl.cnf", "--tls-cipher-list=HIGH:!aNULL",]
        );
        assert!(!output.contains("--use-system-ca"));
    }

    #[test]
    fn malformed_options_do_not_enter_the_bundled_runtime() {
        assert!(transport_options("--use-openssl-ca \"unterminated").is_empty());
        assert!(transport_options("--openssl-config").is_empty());
        assert!(transport_options("--openssl-config --require=bad.mjs").is_empty());
        assert!(transport_options("'--use-system-ca'").is_empty());
    }
}
