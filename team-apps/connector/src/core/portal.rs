//! The three requests of the pairing session, over WinHTTP with certificate checks on.

use super::code::{wipe, Session};
use serde::Deserialize;
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Networking::WinHttp::*;

const MAX_RESPONSE: usize = 512 * 1024;
const TOTAL_TIME: Duration = Duration::from_secs(45);

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Follow {
    pub device: String,
    pub paired: bool,
    pub network: FollowNetwork,
    pub check: Check,
    pub account_ready: bool,
    pub setup_path: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct FollowNetwork {
    pub mode: String,
    pub connected: bool,
    pub tunnel: Option<String>,
    pub qr: Option<Vec<String>>,
    pub profile: Option<String>,
    pub settings: Vec<TunnelSetting>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct TunnelSetting {
    pub group: String,
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Check {
    pub status: String,
    pub message: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PortalError {
    /// 401: the token is wrong.
    Token,
    /// 410: the session ended.
    Ended,
    /// No usable answer: network, certificate, timeout, busy or broken server.
    Offline,
    /// The portal said no, with its own sentence when it sent one.
    Refused(Option<String>),
}

pub trait Portal {
    fn follow(&self, s: &Session) -> Result<Follow, PortalError>;
    fn upload(&self, s: &Session, pairing: &[u8]) -> Result<(), PortalError>;
    fn check(&self, s: &Session) -> Result<(), PortalError>;
}

pub struct WinHttpPortal;

impl Portal for WinHttpPortal {
    fn follow(&self, s: &Session) -> Result<Follow, PortalError> {
        let body = call(s, "GET", "", None, &[])?;
        // A page that is not the portal's answer, such as a Wi-Fi sign-in page.
        serde_json::from_slice(&body).map_err(|_| PortalError::Offline)
    }

    fn upload(&self, s: &Session, pairing: &[u8]) -> Result<(), PortalError> {
        let (content_type, mut body) = multipart(pairing);
        let result = call(s, "POST", "/upload", Some(&content_type), &body);
        wipe(&mut body);
        result.map(drop)
    }

    fn check(&self, s: &Session) -> Result<(), PortalError> {
        call(s, "POST", "/check", None, &[]).map(drop)
    }
}

fn multipart(file: &[u8]) -> (String, Vec<u8>) {
    const BOUNDARY: &str = "sidewake-7d81b4c2f0a94e6c";
    let head = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"pairing\"; filename=\"rp-pairing.plist\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    );
    let tail = format!("\r\n--{BOUNDARY}--\r\n");
    let mut body = Vec::with_capacity(head.len() + file.len() + tail.len());
    body.extend_from_slice(head.as_bytes());
    body.extend_from_slice(file);
    body.extend_from_slice(tail.as_bytes());
    (format!("multipart/form-data; boundary={BOUNDARY}"), body)
}

struct Handle(*mut c_void);

impl Handle {
    fn new(raw: *mut c_void) -> Result<Self, PortalError> {
        if raw.is_null() {
            Err(PortalError::Offline)
        } else {
            Ok(Handle(raw))
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle came from WinHTTP and is closed once.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn ok(result: i32) -> Result<(), PortalError> {
    if result == 0 {
        Err(PortalError::Offline)
    } else {
        Ok(())
    }
}

fn set_option(handle: &Handle, option: u32, value: u32) -> Result<(), PortalError> {
    // SAFETY: the option takes a DWORD, passed with its size.
    ok(unsafe { WinHttpSetOption(handle.0, option, (&value as *const u32).cast(), 4) })
}

fn call(
    s: &Session,
    method: &str,
    suffix: &str,
    content_type: Option<&str>,
    body: &[u8],
) -> Result<Vec<u8>, PortalError> {
    let mut headers = format!(
        "X-Sidewake-Client: connector\r\nX-Pairing-Token: {}\r\n",
        s.token()
    );
    if let Some(kind) = content_type {
        headers.push_str(&format!("Content-Type: {kind}\r\n"));
    }
    let mut headers = wide(&headers);
    let result = send(s, method, suffix, &headers, body);
    for unit in &mut headers {
        // SAFETY: `unit` is a valid, exclusive reference.
        unsafe { std::ptr::write_volatile(unit, 0) };
    }
    let (status, response) = result?;
    match status {
        200..=299 => Ok(response),
        401 => Err(PortalError::Token),
        410 => Err(PortalError::Ended),
        408 | 429 | 500..=599 => Err(PortalError::Offline),
        _ => Err(PortalError::Refused(
            serde_json::from_slice::<serde_json::Value>(&response)
                .ok()
                .and_then(|v| Some(v.get("error")?.as_str()?.to_owned()))
                .filter(|m| !m.is_empty() && m.len() <= 300),
        )),
    }
}

fn send(
    s: &Session,
    method: &str,
    suffix: &str,
    headers: &[u16],
    body: &[u8],
) -> Result<(u32, Vec<u8>), PortalError> {
    let started = Instant::now();
    // The home network is reached directly; a proxy would see the token in plain text.
    let access = if s.secure {
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY
    } else {
        WINHTTP_ACCESS_TYPE_NO_PROXY
    };
    let agent = wide("Sidewake-Connector");
    let host = wide(&s.host);
    let verb = wide(method);
    let path = wide(&format!("/api/pairing/{}{suffix}", s.id));
    let length = u32::try_from(body.len()).map_err(|_| PortalError::Offline)?;

    // SAFETY: every string is null terminated and outlives its call; handles close in reverse order.
    unsafe {
        let session = Handle::new(WinHttpOpen(agent.as_ptr(), access, null(), null(), 0))?;
        ok(WinHttpSetTimeouts(session.0, 8_000, 8_000, 15_000, 15_000))?;
        let connection = Handle::new(WinHttpConnect(session.0, host.as_ptr(), s.port, 0))?;
        let request = Handle::new(WinHttpOpenRequest(
            connection.0,
            verb.as_ptr(),
            path.as_ptr(),
            null(),
            null(),
            null(),
            if s.secure { WINHTTP_FLAG_SECURE } else { 0 },
        ))?;
        set_option(
            &request,
            WINHTTP_OPTION_REDIRECT_POLICY,
            WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
        )?;
        set_option(
            &request,
            WINHTTP_OPTION_DISABLE_FEATURE,
            WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION,
        )?;
        ok(WinHttpSendRequest(
            request.0,
            headers.as_ptr(),
            u32::MAX,
            if body.is_empty() {
                null()
            } else {
                body.as_ptr().cast()
            },
            length,
            length,
            0,
        ))?;
        ok(WinHttpReceiveResponse(request.0, null_mut()))?;

        let mut status = 0u32;
        let mut size = 4u32;
        ok(WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&mut status as *mut u32).cast(),
            &mut size,
            null_mut(),
        ))?;

        let mut response = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            let mut read = 0u32;
            ok(WinHttpReadData(
                request.0,
                chunk.as_mut_ptr().cast(),
                chunk.len() as u32,
                &mut read,
            ))?;
            if read == 0 {
                break;
            }
            response.extend_from_slice(&chunk[..read as usize]);
            if response.len() > MAX_RESPONSE || started.elapsed() > TOTAL_TIME {
                return Err(PortalError::Offline);
            }
        }
        Ok((status, response))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread::JoinHandle;

    /// Answers one request and returns what it received.
    fn server(response: String) -> (Session, JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = stream.read(&mut chunk).unwrap();
                got.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&got).into_owned();
                if let Some(end) = text.find("\r\n\r\n") {
                    let length = text[..end]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")?
                                .trim()
                                .parse()
                                .ok()
                        })
                        .unwrap_or(0usize);
                    if got.len() >= end + 4 + length {
                        break;
                    }
                }
                if n == 0 {
                    break;
                }
            }
            let _ = stream.write_all(response.as_bytes());
            String::from_utf8_lossy(&got).into_owned()
        });
        (session(port), thread)
    }

    fn session(port: u16) -> Session {
        Session {
            secure: false,
            host: "127.0.0.1".into(),
            port,
            id: "01234567-89ab-cdef-0123-456789abcdef".into(),
            token: b"0123456789abcdef0123456789abcdef0123456789abcdef".to_vec(),
        }
    }

    fn reply(status: &str, extra: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[test]
    fn follows() {
        let body = r#"{"device":"Sam's iPhone","paired":true,"network":{"mode":"vpn","connected":false,"tunnel":null,"qr":["10"],"profile":null,"settings":[]},"check":{"status":"idle","message":""},"account_ready":false,"setup_path":"/d/1","new_field":1}"#;
        let (s, server) = server(reply("200 OK", "", body));
        let follow = WinHttpPortal.follow(&s).unwrap();
        assert_eq!(follow.device, "Sam's iPhone");
        assert!(follow.paired && follow.network.qr == Some(vec!["10".into()]));
        let request = server.join().unwrap();
        assert!(
            request.starts_with("GET /api/pairing/01234567-89ab-cdef-0123-456789abcdef HTTP/1.1")
        );
        assert!(request.contains("X-Pairing-Token: 0123456789abcdef"));
        assert!(request.contains("X-Sidewake-Client: connector"));
    }

    #[test]
    fn uploads_as_a_form() {
        let (s, server) = server(reply("200 OK", "", r#"{"ok":true}"#));
        WinHttpPortal.upload(&s, b"<plist>sample</plist>").unwrap();
        let request = server.join().unwrap();
        assert!(
            request.starts_with("POST /api/pairing/01234567-89ab-cdef-0123-456789abcdef/upload ")
        );
        assert!(request.contains("multipart/form-data; boundary="));
        assert!(request.contains("name=\"pairing\"; filename=\"rp-pairing.plist\""));
        assert!(request.contains("<plist>sample</plist>\r\n--sidewake-"));
    }

    #[test]
    fn maps_refusals() {
        for (status, extra, body, expected) in [
            ("401 Unauthorized", "", "{}", PortalError::Token),
            ("410 Gone", "", "{}", PortalError::Ended),
            ("503 Unavailable", "", "", PortalError::Offline),
            (
                "302 Found",
                "Location: http://127.0.0.1:9/\r\n",
                "",
                PortalError::Refused(None),
            ),
            (
                "409 Conflict",
                "",
                r#"{"error":"Try again later."}"#,
                PortalError::Refused(Some("Try again later.".into())),
            ),
        ] {
            let (s, server) = server(reply(status, extra, body));
            assert_eq!(WinHttpPortal.check(&s), Err(expected), "{status}");
            assert!(server.join().unwrap().starts_with("POST /api/pairing/"));
        }
    }

    #[test]
    fn caps_the_answer_and_reports_no_server() {
        let (s, _server) = server(reply("200 OK", "", &"x".repeat(MAX_RESPONSE + 1)));
        assert_eq!(WinHttpPortal.check(&s), Err(PortalError::Offline));
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        assert_eq!(
            WinHttpPortal.check(&session(port)),
            Err(PortalError::Offline)
        );
    }
}
