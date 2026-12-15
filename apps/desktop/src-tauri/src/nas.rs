//! The page's calls to a NAS server it syncs with (PRD §12), made here because the page's own fetch would need the
//! server to allow the app's origin. Only `/api/` on http or https is reachable this way, and the answer comes back
//! whole.

use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::Url;
use ureq::http::{Method, Request};

/// As long as the page waits for an upload of a long recording.
const TIMEOUT: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Deserialize)]
pub struct NasRequest {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    /// False for a call with no body, rather than an empty one.
    body: bool,
}

#[derive(Serialize)]
pub struct NasReply {
    status: u16,
    headers: Vec<(String, String)>,
}

impl NasRequest {
    /// The address and the method, when it is a call the page may make.
    fn allowed(&self) -> Option<(Url, Method)> {
        let method = match self.method.as_str() {
            "GET" => Method::GET,
            "PUT" => Method::PUT,
            "POST" => Method::POST,
            "DELETE" => Method::DELETE,
            _ => return None,
        };
        let url = Url::parse(&self.url).ok()?;
        let fine = matches!(url.scheme(), "http" | "https")
            && url.path().contains("/api/")
            && url.username().is_empty()
            && url.password().is_none();
        fine.then_some((url, method))
    }
}

/// Makes the call; the bytes are the answer's body.
pub fn fetch(request: &NasRequest, body: &[u8]) -> Result<(NasReply, Vec<u8>), String> {
    let (url, method) = request.allowed().ok_or("Voxlet only syncs with a NAS server’s /api.")?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        // An answer such as 409 is the page's to read.
        .http_status_as_error(false)
        // The token in the headers is for this server only.
        .max_redirects(0)
        .max_redirects_will_error(true)
        .allow_non_standard_methods(true)
        .proxy(None)
        .build()
        .into();
    let mut call = Request::builder().method(method).uri(url.as_str());
    for (name, value) in &request.headers {
        call = call.header(name, value);
    }
    let failed = |e: ureq::Error| format!("Couldn’t reach the NAS server: {e}");
    let mut reply = if request.body {
        agent.run(call.body(body).map_err(|e| e.to_string())?)
    } else {
        agent.run(call.body(()).map_err(|e| e.to_string())?)
    }
    .map_err(failed)?;
    if reply.status().is_redirection() && reply.headers().contains_key("location") {
        return Err("Couldn’t reach the NAS server: it redirects to another address.".into());
    }
    let headers = reply.headers().iter();
    let headers = headers.filter_map(|(name, value)| Some((name.to_string(), value.to_str().ok()?.into())));
    let head = NasReply { status: reply.status().as_u16(), headers: headers.collect() };
    let bytes = reply.body_mut().with_config().limit(u64::MAX).read_to_vec().map_err(failed)?;
    Ok((head, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn request(method: &str, url: &str) -> NasRequest {
        let headers = vec![("authorization".into(), "Bearer x".into()), ("if-match".into(), "\"v\"".into())];
        NasRequest { url: url.into(), method: method.into(), headers, body: method == "PUT" }
    }

    #[test]
    fn only_calls_to_an_api_are_allowed() {
        let fine = request("GET", "http://nas.local:8080/api/manifest").allowed().unwrap();
        assert_eq!(fine.0.as_str(), "http://nas.local:8080/api/manifest");
        assert!(request("DELETE", "https://nas.local/voxlet/api/files/a").allowed().is_some());
        for (method, url) in [
            ("GET", "file:///etc/api/passwd"),
            ("GET", "http://nas.local/other"),
            ("GET", "http://nas.local/other?x=/api/"),
            ("GET", "http://u:p@nas.local/api/x"),
            ("GET", "not a url"),
            ("PATCH", "http://nas.local/api/x"),
        ] {
            let e = fetch(&request(method, url), b"").err().unwrap();
            assert_eq!(e, "Voxlet only syncs with a NAS server’s /api.", "{method} {url}");
        }
    }

    /// A server that answers one call, which ends with `end`, with `answer`, and hands back what it was sent.
    fn serve(answer: &'static str, end: &'static [u8]) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/api/files/a", listener.local_addr().unwrap());
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut heard = Vec::new();
            let mut buffer = [0; 4096];
            while !heard.ends_with(end) {
                let n = stream.read(&mut buffer).unwrap();
                heard.extend_from_slice(&buffer[..n]);
            }
            stream.write_all(answer.as_bytes()).unwrap();
            String::from_utf8(heard).unwrap()
        });
        (address, served)
    }

    #[test]
    fn passes_the_call_on_and_the_answer_back_whatever_its_status() {
        let (url, served) = serve(
            "HTTP/1.1 409 Conflict\r\nX-Version: v2\r\nContent-Length: 3\r\nConnection: close\r\n\r\nold",
            b"new bytes.",
        );
        let (reply, body) = fetch(&request("PUT", &url), b"new bytes.").unwrap();
        assert_eq!((reply.status, body.as_slice()), (409, b"old".as_slice()));
        assert!(reply.headers.contains(&("x-version".into(), "v2".into())));
        let heard = served.join().unwrap();
        assert!(heard.starts_with("PUT /api/files/a HTTP/1.1\r\n"), "{heard}");
        assert!(heard.contains("authorization: Bearer x\r\n") && heard.contains("if-match: \"v\"\r\n"));
        assert!(heard.ends_with("new bytes."));
    }

    #[test]
    fn never_follows_a_server_elsewhere() {
        let (url, served) = serve(
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/api/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            b"\r\n\r\n",
        );
        assert!(fetch(&request("GET", &url), b"").is_err());
        served.join().unwrap();
    }
}
