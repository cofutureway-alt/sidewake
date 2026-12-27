//! The code copied from the portal: `{ "url", "sessionId", "token" }`.

use std::fmt;
use std::net::Ipv4Addr;

/// Where to talk to, and the secret for it. The token is wiped when this is dropped.
pub struct Session {
    pub secure: bool,
    /// Host name or address, IPv6 without brackets.
    pub host: String,
    pub port: u16,
    pub id: String,
    pub token: Vec<u8>,
}

impl Session {
    /// Scheme, host and port, without a trailing slash.
    pub fn origin(&self) -> String {
        let scheme = if self.secure { "https" } else { "http" };
        format!("{scheme}://{}", self.authority())
    }

    /// Host, with the port only when it is not the usual one.
    pub fn authority(&self) -> String {
        let host = if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        if self.port == if self.secure { 443 } else { 80 } {
            host
        } else {
            format!("{host}:{}", self.port)
        }
    }

    pub fn token(&self) -> &str {
        std::str::from_utf8(&self.token).unwrap_or_default()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        wipe(&mut self.token);
    }
}

/// Overwrites secret bytes in a way the compiler keeps.
pub fn wipe(bytes: &mut [u8]) {
    for b in bytes {
        // SAFETY: `b` is a valid, exclusive reference.
        unsafe { std::ptr::write_volatile(b, 0) };
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum CodeError {
    Invalid,
    NeedsHttps,
}

impl fmt::Display for CodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            CodeError::Invalid => {
                "That is not a code from the portal. Copy it again and paste it here."
            }
            CodeError::NeedsHttps => {
                "That portal address is not secure. Open the portal with https and copy a new code."
            }
        })
    }
}

pub fn parse(text: &str) -> Result<Session, CodeError> {
    let text = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let value: serde_json::Value = serde_json::from_str(text).map_err(|_| CodeError::Invalid)?;
    let field = |name: &str| value.get(name).and_then(|v| v.as_str()).map(str::trim);
    let id = field("sessionId")
        .or_else(|| field("id"))
        .filter(|id| is_uuid(id))
        .ok_or(CodeError::Invalid)?;
    let token = field("token")
        .filter(|t| t.len() == 48 && t.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .ok_or(CodeError::Invalid)?;
    let (secure, host, port) =
        parse_origin(field("url").ok_or(CodeError::Invalid)?).ok_or(CodeError::Invalid)?;
    if !secure && !is_local(&host) {
        return Err(CodeError::NeedsHttps);
    }
    Ok(Session {
        secure,
        host,
        port,
        id: id.to_ascii_lowercase(),
        token: token.as_bytes().to_vec(),
    })
}

fn is_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// Accepts `scheme://host[:port]` with at most one trailing slash, and nothing else.
fn parse_origin(url: &str) -> Option<(bool, String, u16)> {
    let (scheme, rest) = url.split_once("://")?;
    let secure = match scheme.to_ascii_lowercase().as_str() {
        "https" => true,
        "http" => false,
        _ => return None,
    };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (host, port) = if let Some(v6) = rest.strip_prefix('[') {
        let (host, tail) = v6.split_once(']')?;
        host.parse::<std::net::Ipv6Addr>().ok()?;
        let port = match tail {
            "" => None,
            _ => Some(tail.strip_prefix(':')?),
        };
        (host, port)
    } else {
        let (host, port) = match rest.split_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (rest, None),
        };
        let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_';
        if host.is_empty() || !host.bytes().all(plain) {
            return None;
        }
        (host, port)
    };
    let port = match port {
        None if secure => 443,
        None => 80,
        Some(p) if p.bytes().all(|b| b.is_ascii_digit()) => p.parse().ok().filter(|p| *p != 0)?,
        Some(_) => return None,
    };
    Some((secure, host.to_ascii_lowercase(), port))
}

/// This computer or the home network, where there is no certificate to check.
fn is_local(host: &str) -> bool {
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        return ip.is_loopback() || ip.is_private() || ip.is_link_local();
    }
    host == "::1" || host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local")
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "01234567-89ab-cdef-0123-456789abcdef";
    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef";

    fn code(url: &str) -> String {
        format!(r#"{{"url":"{url}","sessionId":"{ID}","token":"{TOKEN}"}}"#)
    }

    fn error(text: &str) -> Option<CodeError> {
        parse(text).err()
    }

    #[test]
    fn reads_a_code() {
        let s = parse(&format!("\r\n  {}\n\n", code("https://apps.example.com/"))).unwrap();
        assert_eq!(s.origin(), "https://apps.example.com");
        assert_eq!((s.port, s.id.as_str(), s.token()), (443, ID, TOKEN));
        let spread = format!(
            "{{\n \"url\": \"https://apps.example.com:8443\",\n \"id\": \"{ID}\",\n \"token\": \"{TOKEN}\"\n}}"
        );
        assert_eq!(parse(&spread).unwrap().authority(), "apps.example.com:8443");
    }

    #[test]
    fn plain_http_only_at_home() {
        for url in [
            "http://localhost:3000",
            "http://127.0.0.1",
            "http://[::1]:80",
            "http://10.0.0.5",
            "http://172.16.0.1",
            "http://172.31.255.1",
            "http://192.168.1.10:8080",
            "http://169.254.3.4",
            "http://server.local",
        ] {
            assert!(parse(&code(url)).is_ok(), "{url}");
        }
        for url in [
            "http://apps.example.com",
            "http://172.32.0.1",
            "http://8.8.8.8",
            "http://192.168.1.1.example.com",
            "http://local",
        ] {
            assert_eq!(error(&code(url)), Some(CodeError::NeedsHttps), "{url}");
        }
    }

    #[test]
    fn refuses_anything_else() {
        for url in [
            "apps.example.com",
            "ftp://apps.example.com",
            "https://",
            "https://apps.example.com/path",
            "https://apps.example.com//",
            "https://apps.example.com?a=1",
            "https://user@apps.example.com",
            "https://apps.example.com:0",
            "https://apps.example.com:+1",
            "https://apps.example.com:99999",
        ] {
            assert_eq!(error(&code(url)), Some(CodeError::Invalid), "{url}");
        }
        let good = code("https://apps.example.com");
        for bad in [
            good.replace(TOKEN, &TOKEN.to_uppercase()),
            good.replace(TOKEN, &TOKEN[1..]),
            good.replace(ID, "not-an-id"),
            "hello".into(),
            String::new(),
            "[]".into(),
        ] {
            assert_eq!(error(&bad), Some(CodeError::Invalid));
        }
    }
}
