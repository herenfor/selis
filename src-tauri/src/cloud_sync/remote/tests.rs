use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Default)]
struct Store {
    files: BTreeMap<String, Vec<u8>>,
    directories: BTreeSet<String>,
    requests: usize,
    fail_put_status: Option<u16>,
    early_put_status: Option<u16>,
    fail_delete_status: Option<u16>,
    slow_put: bool,
}

struct Server {
    base: String,
    store: Arc<Mutex<Store>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('"', "&quot;")
}

fn response_xml(path: &str, collection: bool, size: usize) -> String {
    format!(
        r#"<r:response><r:href>{}</r:href><r:propstat><r:prop><r:resourcetype>{}</r:resourcetype><r:getetag>"v1"</r:getetag><r:getcontentlength>{size}</r:getcontentlength></r:prop><r:status>HTTP/1.1 200 OK</r:status></r:propstat><r:propstat><r:prop><r:unavailable/></r:prop><r:status>HTTP/1.1 404 Not Found</r:status></r:propstat></r:response>"#,
        xml_escape(path),
        if collection { "<r:collection/>" } else { "" }
    )
}

impl Server {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/dav/", listener.local_addr().unwrap());
        let store = Arc::new(Mutex::new(Store {
            directories: BTreeSet::from(["/dav/".into()]),
            ..Default::default()
        }));
        let shared = store.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let shared = shared.clone();
                tokio::spawn(async move {
                    let mut input = Vec::new();
                    let header_end = loop {
                        let mut buf = [0; 4096];
                        let count = socket.read(&mut buf).await.unwrap();
                        if count == 0 {
                            return;
                        }
                        input.extend_from_slice(&buf[..count]);
                        assert!(input.len() < 1024 * 1024);
                        if let Some(index) = input.windows(4).position(|v| v == b"\r\n\r\n") {
                            break index + 4;
                        }
                    };
                    let header = String::from_utf8(input[..header_end].to_vec()).unwrap();
                    let mut lines = header.lines();
                    let first = lines.next().unwrap().split_whitespace().collect::<Vec<_>>();
                    let (method, path) = (first[0], first[1]);
                    let headers = lines
                        .filter_map(|line| line.split_once(':'))
                        .map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_string()))
                        .collect::<BTreeMap<_, _>>();
                    let length = headers
                        .get("content-length")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(0);
                    let early_put = if method == "PUT" {
                        shared.lock().unwrap().early_put_status
                    } else {
                        None
                    };
                    let body_length = if early_put.is_some() { 0 } else { length };
                    while input.len() - header_end < body_length {
                        let mut buf = [0; 4096];
                        let count = socket.read(&mut buf).await.unwrap();
                        if count == 0 {
                            return;
                        }
                        input.extend_from_slice(&buf[..count]);
                    }
                    let body = if early_put.is_some() {
                        &[][..]
                    } else {
                        &input[header_end..header_end + length]
                    };
                    let (status, result, extra) = {
                        let mut store = shared.lock().unwrap();
                        store.requests += 1;
                        assert!(headers
                            .get("authorization")
                            .is_some_and(|v| v.starts_with("Basic ")));
                        let mut result = Vec::new();
                        let mut extra = String::new();
                        let status = if let Some(code) = path
                            .rsplit('/')
                            .next()
                            .and_then(|v| v.strip_prefix("error-"))
                            .and_then(|v| v.parse::<u16>().ok())
                        {
                            extra = "Retry-After: 7\r\n".into();
                            code
                        } else if path.ends_with("/redirect") {
                            extra = "Location: https://example.invalid/never-follow\r\n".into();
                            302
                        } else if path.ends_with("/oversize") || path.ends_with("/chunked") {
                            result = b"abcd".to_vec();
                            200
                        } else if path.ends_with("/slow") {
                            200
                        } else {
                            match method {
                                "MKCOL" => {
                                    if store.directories.contains(path) {
                                        405
                                    } else {
                                        store.directories.insert(path.into());
                                        201
                                    }
                                }
                                "PUT" => {
                                    if let Some(code) = store.early_put_status {
                                        code
                                    } else if let Some(code) = store.fail_put_status {
                                        code
                                    } else {
                                        // Deliberately ignores If-None-Match, like the first live service.
                                        let existed = store
                                            .files
                                            .insert(path.into(), body.to_vec())
                                            .is_some();
                                        if existed {
                                            204
                                        } else {
                                            201
                                        }
                                    }
                                }
                                "GET" => match store.files.get(path) {
                                    Some(_)
                                        if headers.get("if-none-match").map(String::as_str)
                                            == Some("\"v1\"") =>
                                    {
                                        304
                                    }
                                    Some(bytes) => {
                                        result = bytes.clone();
                                        extra = "ETag: \"v1\"\r\n".into();
                                        200
                                    }
                                    None => 404,
                                },
                                "MOVE" => {
                                    let destination =
                                        Url::parse(headers.get("destination").unwrap())
                                            .unwrap()
                                            .path()
                                            .to_string();
                                    if headers.get("overwrite").map(String::as_str) == Some("F")
                                        && store.files.contains_key(&destination)
                                    {
                                        409
                                    } else if let Some(bytes) = store.files.remove(path) {
                                        store.files.insert(destination, bytes);
                                        201
                                    } else {
                                        404
                                    }
                                }
                                "PROPFIND" => {
                                    if !store.directories.contains(path) {
                                        404
                                    } else {
                                        let mut xml = format!(
                                            r#"<?xml version="1.0"?><r:multistatus xmlns:r="DAV:">{}"#,
                                            response_xml(path, true, 0)
                                        );
                                        for (file, bytes) in &store.files {
                                            if file
                                                .strip_prefix(path)
                                                .is_some_and(|v| !v.contains('/'))
                                            {
                                                xml.push_str(&response_xml(
                                                    file,
                                                    false,
                                                    bytes.len(),
                                                ));
                                            }
                                        }
                                        for dir in &store.directories {
                                            if dir != path
                                                && dir.strip_prefix(path).is_some_and(|v| {
                                                    !v.trim_end_matches('/').contains('/')
                                                })
                                            {
                                                xml.push_str(&response_xml(dir, true, 0));
                                            }
                                        }
                                        xml.push_str("</r:multistatus>");
                                        result = xml.into_bytes();
                                        207
                                    }
                                }
                                "DELETE" => {
                                    if let Some(code) = store.fail_delete_status {
                                        code
                                    } else {
                                        store.files.remove(path);
                                        if store.directories.remove(path) {
                                            store.files.retain(|p, _| !p.starts_with(path));
                                            store.directories.retain(|p| !p.starts_with(path));
                                        }
                                        204
                                    }
                                }
                                _ => 405,
                            }
                        };
                        (status, result, extra)
                    };
                    if method == "PUT" && shared.lock().unwrap().slow_put {
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                    if path.ends_with("/slow") {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                    let packet = if path.ends_with("/chunked") {
                        "HTTP/1.1 200 OK\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n0\r\n\r\n".as_bytes().to_vec()
                    } else {
                        let mut packet=format!("HTTP/1.1 {status} Test\r\nConnection: close\r\nContent-Length: {}\r\n{extra}\r\n",result.len()).into_bytes();
                        packet.extend(result);
                        packet
                    };
                    let _ = socket.write_all(&packet).await;
                    if early_put.is_some() {
                        // The 507 was intentionally sent before the request
                        // body was consumed. Drain the remaining body so a
                        // TCP reset cannot erase the response on loopback;
                        // the client has already stopped writing when hyper
                        // accepts this early response.
                        let mut sink = [0u8; 4096];
                        while matches!(socket.read(&mut sink).await, Ok(count) if count > 0) {}
                    }
                });
            }
        });
        Self { base, store, task }
    }

    fn fail_puts(&self, status: u16) {
        self.store.lock().unwrap().fail_put_status = Some(status);
    }

    fn allow_puts(&self) {
        self.store.lock().unwrap().fail_put_status = None;
    }

    fn slow_puts(&self) {
        self.store.lock().unwrap().slow_put = true;
    }

    fn fail_puts_early(&self, status: u16) {
        self.store.lock().unwrap().early_put_status = Some(status);
    }

    fn fail_deletes(&self, status: u16) {
        self.store.lock().unwrap().fail_delete_status = Some(status);
    }

    fn allow_deletes(&self) {
        self.store.lock().unwrap().fail_delete_status = None;
    }

    fn seed_dir(&self, relative: &str) {
        let mut store = self.store.lock().unwrap();
        let prefix = store
            .files
            .keys()
            .find(|name| name.ends_with("/space.json"))
            .and_then(|name| name.strip_suffix("/space.json"))
            .unwrap()
            .to_string();
        store.directories.insert(format!("{prefix}/{relative}/"));
    }

    fn seed_file(&self, relative: &str, bytes: Vec<u8>) {
        let mut store = self.store.lock().unwrap();
        let prefix = store
            .files
            .keys()
            .find(|name| name.ends_with("/space.json"))
            .and_then(|name| name.strip_suffix("/space.json"))
            .unwrap()
            .to_string();
        store.files.insert(format!("{prefix}/{relative}"), bytes);
    }

    fn remote(&self) -> WebDavRemote {
        WebDavRemote::build(
            &self.base,
            "test dir",
            Credentials {
                username: "test".into(),
                app_password: "test".to_owned().into(),
            },
            true,
        )
        .unwrap()
    }
}

fn space(id: &str) -> Space {
    Space {
        format: super::super::SPACE_FORMAT.into(),
        format_version: super::super::FORMAT_VERSION,
        space_id: id.into(),
        created_at_ms: 1,
    }
}

#[test]
fn dav_basic_auth_uses_the_wrapped_password() {
    let remote = WebDavRemote::new(
        "https://example.test/",
        "test",
        Credentials {
            username: "reader".into(),
            app_password: "clé".to_owned().into(),
        },
    )
    .unwrap();
    let request = remote.request(Method::GET, &RemotePath::root(), true).build().unwrap();
    let auth = &request.headers()[header::AUTHORIZATION];
    assert_eq!(auth, "Basic cmVhZGVyOmNsw6k=");
    assert!(auth.is_sensitive());
}

#[tokio::test]
async fn dav_probe_safe_initialization_publication_and_conditional_read() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let caps = probe(&remote, &cancel).await.unwrap();
    assert!(caps.move_file && caps.move_no_replace);
    assert!(!caps.conditional_create);
    assert!(server.store.lock().unwrap().files.is_empty());
    assert!(!server
        .store
        .lock()
        .unwrap()
        .directories
        .iter()
        .any(|p| p.contains(".probe-")));
    let a = space("11111111-1111-4111-8111-111111111111");
    let b = space("22222222-2222-4222-8222-222222222222");
    let (left, right) = tokio::join!(
        ensure_space(&remote, &a, true, caps, &cancel),
        ensure_space(&remote, &b, true, caps, &cancel)
    );
    let winner = left.unwrap();
    assert_eq!(winner, right.unwrap());
    assert!(winner == a || winner == b);
    let no_safety = Capabilities {
        move_file: true,
        move_no_replace: false,
        conditional_create: false,
    };
    // Existing space is still readable, regardless of first-create capabilities.
    assert_eq!(
        ensure_space(&remote, &a, false, no_safety, &cancel)
            .await
            .unwrap(),
        winner
    );
    let path = RemotePath::new("device.json.gz").unwrap();
    publish(&remote, &path, b"state".to_vec(), true, &cancel)
        .await
        .unwrap();
    let first = remote.get(&path, None, 64, &cancel).await.unwrap();
    assert_eq!(
        first,
        ReadResult::Content {
            bytes: b"state".to_vec(),
            etag: Some("\"v1\"".into())
        }
    );
    assert_eq!(
        remote
            .get(&path, Some("\"v1\""), 64, &cancel)
            .await
            .unwrap(),
        ReadResult::NotModified
    );
    assert_eq!(
        remote
            .get(&RemotePath::new("absent").unwrap(), None, 64, &cancel)
            .await
            .unwrap(),
        ReadResult::Missing
    );
    let target = RemotePath::new("space.json").unwrap();
    remote.delete(&target, false, &cancel).await.unwrap();
    assert_eq!(
        ensure_space(&remote, &a, false, caps, &cancel)
            .await
            .unwrap_err()
            .code,
        RemoteErrorCode::NotFound
    );
    assert_eq!(
        ensure_space(&remote, &a, true, no_safety, &cancel)
            .await
            .unwrap_err()
            .code,
        RemoteErrorCode::UnsafeCreation
    );
    assert!(!server
        .store
        .lock()
        .unwrap()
        .files
        .keys()
        .any(|p| p.contains(".upload-")));
}

#[tokio::test]
async fn dav_errors_redirects_body_limits_and_cancellation_are_bounded() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    for (status, code) in [
        (401, RemoteErrorCode::Authentication),
        (403, RemoteErrorCode::PermissionDenied),
        (409, RemoteErrorCode::Conflict),
        (412, RemoteErrorCode::Conflict),
        (423, RemoteErrorCode::Locked),
        (429, RemoteErrorCode::RateLimited),
        (507, RemoteErrorCode::QuotaExceeded),
        (503, RemoteErrorCode::ServerError),
    ] {
        let path = RemotePath::new(&format!("error-{status}")).unwrap();
        let error = remote.get(&path, None, 64, &cancel).await.unwrap_err();
        assert_eq!(error.code, code);
        assert_eq!(error.http_status, Some(status));
        assert_eq!(error.retry_after_seconds, Some(7));
    }
    assert_eq!(
        remote
            .get(&RemotePath::new("redirect").unwrap(), None, 64, &cancel)
            .await
            .unwrap_err()
            .code,
        RemoteErrorCode::UnsafeRedirect
    );
    for name in ["oversize", "chunked"] {
        assert_eq!(
            remote
                .get(&RemotePath::new(name).unwrap(), None, 3, &cancel)
                .await
                .unwrap_err()
                .code,
            RemoteErrorCode::SizeLimit
        );
    }
    let stopped = Cancel::default();
    stopped.cancel();
    let count = server.store.lock().unwrap().requests;
    assert_eq!(
        remote
            .get(&RemotePath::new("absent").unwrap(), None, 64, &stopped)
            .await
            .unwrap_err()
            .code,
        RemoteErrorCode::Cancelled
    );
    assert_eq!(server.store.lock().unwrap().requests, count);
    let in_flight = Cancel::default();
    let path = RemotePath::new("slow").unwrap();
    let request = remote.get(&path, None, 64, &in_flight);
    let interrupt = async {
        tokio::time::sleep(Duration::from_millis(30)).await;
        in_flight.cancel();
    };
    let (result, ()) = tokio::join!(request, interrupt);
    assert_eq!(result.unwrap_err().code, RemoteErrorCode::Cancelled);
}

#[test]
fn dav_xml_paths_and_gzip_do_not_turn_invalid_input_into_empty_state() {
    let url = Url::parse("https://nas.invalid/dav/test%20dir/").unwrap();
    let valid = format!(
        r#"<r:multistatus xmlns:r="DAV:">{}{}</r:multistatus>"#,
        response_xml(url.path(), true, 0),
        response_xml("/dav/test%20dir/a%3Fb%23c%2520", false, 9)
    );
    let entries = dav_xml::listing(valid.as_bytes(), &url).unwrap();
    assert_eq!(entries[0].name, "a?b#c%20");
    for bad in [
        valid.replace("a%3Fb%23c%2520", "%2e%2e/outside"),
        valid.replace("a%3Fb%23c%2520", "a%2Fb"),
        valid.replace(
            "/dav/test%20dir/a%3Fb%23c%2520",
            "https://elsewhere.invalid/x",
        ),
        valid.replace("200 OK", "403 Forbidden"),
        valid.trim_end_matches("</r:multistatus>").to_string(),
        "<html/>".into(),
        r#"<!DOCTYPE x [<!ENTITY x SYSTEM "file:///secret">]><x/>"#.into(),
    ] {
        assert!(dav_xml::listing(bad.as_bytes(), &url).is_err());
    }
    for path in ["../x", "x/../y", "x//y", "/x", "x\\y", ""] {
        assert!(RemotePath::new(path).is_err());
    }
    for base in [
        "http://nas.invalid/dav/",
        "https://user:secret@nas.invalid/",
        "https://nas.invalid/dav/?query",
        "https://nas.invalid/dav/#fragment",
    ] {
        assert!(WebDavRemote::new(
            base,
            "books",
            Credentials {
                username: "user".into(),
                app_password: "test".to_owned().into()
            }
        )
        .is_err());
    }
    let cancel = Cancel::default();
    let json = vec![b' '; 128 * 1024];
    let gzip = codec::encode(&json, &cancel).unwrap();
    assert_eq!(codec::decode(&gzip, &cancel).unwrap(), json);
    assert_eq!(
        codec::decode_with_limit(&gzip, 64, &cancel)
            .unwrap_err()
            .code,
        RemoteErrorCode::SizeLimit
    );
    assert_eq!(
        codec::decode(&gzip[..gzip.len() - 3], &cancel)
            .unwrap_err()
            .code,
        RemoteErrorCode::InvalidResponse
    );
    cancel.cancel();
    assert_eq!(
        codec::decode(&gzip, &cancel).unwrap_err().code,
        RemoteErrorCode::Cancelled
    );
}

#[tokio::test]
#[ignore = "explicit live probe, credentials remain outside the repository"]
async fn live_webdav_probe() {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Config {
        base_url: String,
        username: String,
        app_password: String,
        remote_root: String,
    }
    let path = std::env::var("EPUB_READER_WEBDAV_TEST_CONFIG")
        .expect("set the external configuration file path");
    let config: Config =
        serde_json::from_slice(&std::fs::read(path).expect("configuration unreadable"))
            .expect("configuration is not valid JSON");
    assert_eq!(
        config.remote_root, "EPUBReader-Test",
        "only the isolated experiment directory is allowed"
    );
    let remote = WebDavRemote::new(
        &config.base_url,
        &config.remote_root,
        Credentials {
            username: config.username,
            app_password: config.app_password.into(),
        },
    )
    .expect("invalid connection configuration");
    println!("isolated_probe_root={}", remote.root.path());
    let report = probe(&remote, &Cancel::default())
        .await
        .expect("sanitized probe error");
    println!("webdav_probe={}", serde_json::to_string(&report).unwrap());
}

#[tokio::test]
async fn dav_streaming_put_with_length_and_hash_check_are_bounded() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let path = RemotePath::new("books/aa/streamed.bin").unwrap();
    let payload = b"bounded streaming payload".to_vec();
    remote
        .put_stream(
            &path,
            payload.len() as u64,
            reqwest::Body::from(payload.clone()),
            &cancel,
        )
        .await
        .unwrap();
    assert!(server
        .store
        .lock()
        .unwrap()
        .files
        .iter()
        .any(
            |(name, bytes)| name.ends_with(&format!("/{}", path.as_relative()))
                && *bytes == payload
        ));
    assert_eq!(
        remote
            .hash_file(
                &path,
                &crate::save_file::hex_digest(&payload),
                payload.len() as u64,
                &cancel
            )
            .await
            .unwrap(),
        HashCheck::Match
    );
    assert_eq!(
        remote
            .hash_file(&path, &"0".repeat(64), payload.len() as u64, &cancel)
            .await
            .unwrap(),
        HashCheck::Mismatch
    );
    assert_eq!(
        remote
            .hash_file(
                &RemotePath::new("books/aa/missing.bin").unwrap(),
                &"0".repeat(64),
                1,
                &cancel
            )
            .await
            .unwrap(),
        HashCheck::Missing
    );
}

#[tokio::test]
async fn dav_source_stream_aborts_before_publish_when_hash_or_length_changed() {
    let server = Server::start().await;
    let remote = server.remote();
    let path = RemotePath::new("books/aa/source.epub").unwrap();
    let payload = vec![7u8; 256 * 1024];
    let file = std::env::temp_dir().join(format!(
        "epub-reader-stream-{}.bin",
        crate::save_file::new_uuid().unwrap()
    ));
    std::fs::write(&file, &payload).unwrap();
    let hash = crate::save_file::hex_digest(&payload);
    crate::cloud_sync::books::test_put_file(
        &remote,
        &path,
        file.clone(),
        hash.clone(),
        payload.len() as u64,
    )
    .await
    .unwrap();
    assert!(server
        .store
        .lock()
        .unwrap()
        .files
        .iter()
        .any(
            |(name, bytes)| name.ends_with(&format!("/{}", path.as_relative()))
                && *bytes == payload
        ));

    let bad = "0".repeat(64);
    let error = crate::cloud_sync::books::test_put_file(
        &remote,
        &RemotePath::new("books/aa/changed.epub").unwrap(),
        file.clone(),
        bad,
        payload.len() as u64,
    )
    .await
    .unwrap_err();
    assert_eq!(error, "source-changed");
    let _ = std::fs::remove_file(file);
}

#[tokio::test]
async fn dav_streaming_put_reports_quota_and_honors_cancel() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let quota = remote
        .put_stream(
            &RemotePath::new("books/aa/error-507").unwrap(),
            4,
            reqwest::Body::from(b"data".to_vec()),
            &cancel,
        )
        .await
        .unwrap_err();
    assert_eq!(quota.code, RemoteErrorCode::QuotaExceeded);
    assert_eq!(quota.http_status, Some(507));

    let in_flight = Cancel::default();
    let slow = RemotePath::new("books/aa/slow").unwrap();
    let request = remote.put_stream(&slow, 4, reqwest::Body::from(b"data".to_vec()), &in_flight);
    let interrupt = async {
        tokio::time::sleep(Duration::from_millis(40)).await;
        in_flight.cancel();
    };
    let (result, ()) = tokio::join!(request, interrupt);
    assert_eq!(result.unwrap_err().code, RemoteErrorCode::Cancelled);
}

#[tokio::test]
async fn dav_repairs_an_object_that_lost_its_completion_marker() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let payload = b"object without marker".to_vec();
    let hash = crate::save_file::hex_digest(&payload);
    let plan = crate::cloud_sync::books::test_plan(hash.clone(), payload.len() as u64);
    remote
        .create_collection(&RemotePath::new("books").unwrap(), &cancel)
        .await
        .unwrap();
    let shard = RemotePath::new("books").unwrap().child(&hash[..2]).unwrap();
    remote.create_collection(&shard, &cancel).await.unwrap();
    let (object_name, _) = crate::cloud_sync::books::test_paths(&plan);
    let object = shard.child(&object_name).unwrap();
    remote
        .put(&object, payload.clone(), WriteCondition::Any, &cancel)
        .await
        .unwrap();
    let caps = Capabilities {
        move_file: true,
        move_no_replace: true,
        conditional_create: false,
    };
    assert!(
        crate::cloud_sync::books::test_resolve_complete(&remote, &plan, "space-id", caps)
            .await
            .unwrap()
    );
    let (_, marker) = crate::cloud_sync::books::test_paths(&plan);
    assert!(server
        .store
        .lock()
        .unwrap()
        .files
        .keys()
        .any(|name| name.ends_with(&format!("/{marker}"))));
}

#[tokio::test]
async fn dav_original_book_batch_uploads_once_and_reports_partial_success() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let cloud_space = space("33333333-3333-4333-8333-333333333333");
    remote
        .put(
            &RemotePath::new("space.json").unwrap(),
            serde_json::to_vec(&cloud_space).unwrap(),
            WriteCondition::Any,
            &cancel,
        )
        .await
        .unwrap();

    let app = tauri::test::mock_builder()
        .manage(crate::cloud_sync::commands::CloudSyncManager::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let handle = app.handle().clone();
    crate::cloud_sync::commands::test_set_connection(
        &handle,
        crate::cloud_sync::model::ConnectionInfo {
            connection_id: "44444444-4444-4444-8444-444444444444".into(),
            settings: crate::cloud_sync::model::Settings {
                base_url: "https://nas.invalid/dav/".into(),
                remote_root: "test dir".into(),
                username: "test".into(),
            },
            space_id: cloud_space.space_id.clone(),
            device_label: "Test".into(),
        },
    );

    let payload = b"original book bytes for upload".to_vec();
    let hash = crate::save_file::hex_digest(&payload);
    let good = std::env::temp_dir().join(format!(
        "epub-reader-book-upload-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    std::fs::write(&good, &payload).unwrap();
    let missing = std::env::temp_dir().join(format!(
        "epub-reader-book-missing-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    let missing_hash = "b".repeat(64);
    let caps = Capabilities {
        move_file: true,
        move_no_replace: true,
        conditional_create: false,
    };
    let files = vec![
        (hash.clone(), good.clone(), payload.len() as u64),
        (missing_hash, missing, 12),
    ];
    let result = crate::cloud_sync::books::test_run_upload(
        &handle,
        &remote,
        files,
        "44444444-4444-4444-8444-444444444444",
        &cloud_space.space_id,
        caps,
    )
    .await
    .unwrap();
    assert_eq!(result.status, "partial");
    assert_eq!(result.uploaded, 1);
    assert_eq!(result.failed, 1);
    let shard = &hash[..2];
    let object = format!("/books/{shard}/{hash}.epub");
    let marker = format!("/books/{shard}/{hash}.ok");
    let store = server.store.lock().unwrap();
    assert!(store.files.keys().any(|name| name.ends_with(&object)));
    assert!(store.files.keys().any(|name| name.ends_with(&marker)));
    assert!(!store.files.keys().any(|name| name.contains(".pending")));
    drop(store);

    let retry = crate::cloud_sync::books::test_run_upload(
        &handle,
        &remote,
        vec![(hash, good.clone(), payload.len() as u64)],
        "44444444-4444-4444-8444-444444444444",
        &cloud_space.space_id,
        caps,
    )
    .await
    .unwrap();
    assert_eq!(retry.status, "completed");
    assert_eq!(retry.already_present, 1);
    assert_eq!(retry.uploaded, 0);

    let quota_payload = b"quota book one".to_vec();
    let quota_hash = crate::save_file::hex_digest(&quota_payload);
    let quota_file = std::env::temp_dir().join(format!(
        "epub-reader-book-quota-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    std::fs::write(&quota_file, &quota_payload).unwrap();
    let quota_missing = std::env::temp_dir().join(format!(
        "epub-reader-book-quota-missing-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    server.fail_puts(507);
    let stopped = crate::cloud_sync::books::test_run_upload(
        &handle,
        &remote,
        vec![
            (quota_hash, quota_file.clone(), quota_payload.len() as u64),
            ("c".repeat(64), quota_missing, 9),
        ],
        "44444444-4444-4444-8444-444444444444",
        &cloud_space.space_id,
        caps,
    )
    .await
    .unwrap();
    assert_eq!(stopped.status, "stopped");
    assert_eq!(stopped.failed, 1);
    assert_eq!(stopped.not_attempted, 1);
    assert_eq!(stopped.books[0].code.as_deref(), Some("quota-exceeded"));

    // Ten thousand already-present books must not cause per-book GET/PUT.
    server.allow_puts();
    server.seed_dir("books");
    let mut plans = Vec::with_capacity(10_000);
    for index in 0..10_000u32 {
        let hash = format!("{:02x}{:062x}", index % 256, index);
        let shard = &hash[..2];
        server.seed_dir(&format!("books/{shard}"));
        server.seed_file(&format!("books/{shard}/{hash}.epub"), vec![1; 10]);
        server.seed_file(&format!("books/{shard}/{hash}.ok"), b"{}".to_vec());
        plans.push(crate::cloud_sync::books::test_plan(hash, 10));
    }
    let before = server.store.lock().unwrap().requests;
    let scale = crate::cloud_sync::books::test_run_upload_plans(
        &handle,
        &remote,
        plans,
        "44444444-4444-4444-8444-444444444444",
        &cloud_space.space_id,
        caps,
    )
    .await
    .unwrap();
    let requests = server.store.lock().unwrap().requests - before;
    assert_eq!(scale.status, "completed");
    assert_eq!(scale.already_present, 10_000);
    assert_eq!(scale.uploaded, 0);
    assert_eq!(scale.failed, 0);
    assert_eq!(requests, 257, "one space GET plus one PROPFIND per shard");
    let _ = std::fs::remove_file(good);
    server.slow_puts();
    let cancel_payload = vec![9u8; 2 * 1024 * 1024];
    let cancel_hash = crate::save_file::hex_digest(&cancel_payload);
    let cancel_file = std::env::temp_dir().join(format!(
        "epub-reader-book-cancel-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    std::fs::write(&cancel_file, &cancel_payload).unwrap();
    let cancel = Cancel::default();
    let run = crate::cloud_sync::books::test_run_upload_plans_with_cancel(
        &handle,
        &remote,
        vec![crate::cloud_sync::books::test_plan_with_file(
            cancel_hash,
            cancel_file.clone(),
            cancel_payload.len() as u64,
        )],
        "44444444-4444-4444-8444-444444444444",
        &cloud_space.space_id,
        caps,
        cancel.clone(),
    );
    let interrupt = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        cancel.cancel();
    };
    let (cancelled_result, ()) = tokio::join!(run, interrupt);
    let cancelled_result = cancelled_result.unwrap();
    assert_eq!(cancelled_result.status, "cancelled");
    assert!(server
        .store
        .lock()
        .unwrap()
        .files
        .keys()
        .all(|name| !name.contains(".pending")));
    let _ = std::fs::remove_file(cancel_file);
    let _ = std::fs::remove_file(quota_file);
}

#[tokio::test]
async fn dav_early_quota_response_keeps_quota_and_stop_semantics() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let cloud_space = space("55555555-5555-4555-8555-555555555555");
    remote
        .put(
            &RemotePath::new("space.json").unwrap(),
            serde_json::to_vec(&cloud_space).unwrap(),
            WriteCondition::Any,
            &cancel,
        )
        .await
        .unwrap();

    let app = tauri::test::mock_builder()
        .manage(crate::cloud_sync::commands::CloudSyncManager::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let handle = app.handle().clone();
    crate::cloud_sync::commands::test_set_connection(
        &handle,
        crate::cloud_sync::model::ConnectionInfo {
            connection_id: "55555555-5555-4555-8555-555555555501".into(),
            settings: crate::cloud_sync::model::Settings {
                base_url: "https://nas.invalid/dav/".into(),
                remote_root: "test dir".into(),
                username: "test".into(),
            },
            space_id: cloud_space.space_id.clone(),
            device_label: "Test".into(),
        },
    );

    let payload = vec![3u8; 512 * 1024];
    let hash = crate::save_file::hex_digest(&payload);
    let file = std::env::temp_dir().join(format!(
        "epub-reader-early-quota-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    std::fs::write(&file, &payload).unwrap();
    let missing = std::env::temp_dir().join(format!(
        "epub-reader-early-quota-missing-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    server.fail_puts_early(507);
    let result = crate::cloud_sync::books::test_run_upload(
        &handle,
        &remote,
        vec![
            (hash, file.clone(), payload.len() as u64),
            ("d".repeat(64), missing, 12),
        ],
        "55555555-5555-4555-8555-555555555501",
        &cloud_space.space_id,
        Capabilities {
            move_file: true,
            move_no_replace: true,
            conditional_create: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(result.status, "stopped", "{:?}", result.books);
    assert_eq!(result.failed, 1);
    assert_eq!(result.not_attempted, 1);
    assert_eq!(
        result.books[0].code.as_deref(),
        Some("quota-exceeded"),
        "{:?}",
        result.books
    );
    assert_eq!(result.books[1].outcome, "not-attempted");

    // Reuse the same early-response fixture for a non-stop 500. The body
    // channel closes before the source is complete; that must not turn the
    // known remote failure into a user cancellation.
    let server_payload = b"early server error".to_vec();
    let server_hash = crate::save_file::hex_digest(&server_payload);
    let server_file = std::env::temp_dir().join(format!(
        "epub-reader-early-500-{}.epub",
        crate::save_file::new_uuid().unwrap()
    ));
    std::fs::write(&server_file, &server_payload).unwrap();
    server.fail_puts_early(500);
    let server_result = crate::cloud_sync::books::test_run_upload(
        &handle,
        &remote,
        vec![(
            server_hash,
            server_file.clone(),
            server_payload.len() as u64,
        )],
        "55555555-5555-4555-8555-555555555501",
        &cloud_space.space_id,
        Capabilities {
            move_file: true,
            move_no_replace: true,
            conditional_create: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(server_result.status, "partial", "{:?}", server_result.books);
    assert_eq!(server_result.books[0].outcome, "failed");
    assert_eq!(
        server_result.books[0].code.as_deref(),
        Some("server-error"),
        "{:?}",
        server_result.books
    );
    let _ = std::fs::remove_file(file);
    let _ = std::fs::remove_file(server_file);
}

#[tokio::test]
async fn dav_cleanup_survives_disconnect_and_is_scoped_to_server_and_space() {
    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let space_id = "66666666-6666-4666-8666-666666666666";
    let cloud_space = space(space_id);
    remote
        .put(
            &RemotePath::new("space.json").unwrap(),
            serde_json::to_vec(&cloud_space).unwrap(),
            WriteCondition::Any,
            &cancel,
        )
        .await
        .unwrap();
    let pending = "books/.00000000-0000-4000-8000-000000000001.job.pending";
    server.seed_file(pending, b"orphan pending".to_vec());
    let cleanup_root = std::env::temp_dir().join(format!(
        "epub-reader-er0018-cleanup-{}",
        crate::save_file::new_uuid().unwrap()
    ));
    let cleanup_path = crate::cloud_sync::books::test_cleanup_file(&cleanup_root);
    let owner = crate::cloud_sync::books::test_cleanup_owner(&remote, space_id);
    assert!(crate::cloud_sync::books::test_add_cleanup(
        &cleanup_path,
        &owner,
        pending
    ));

    // A different server, even with the same space id, must never receive
    // this record. It is not a network cleanup target.
    let other_server = Server::start().await;
    let other_remote = other_server.remote();
    let other_owner = crate::cloud_sync::books::test_cleanup_owner(&other_remote, space_id);
    let other_before = other_server.store.lock().unwrap().requests;
    assert!(
        !crate::cloud_sync::books::test_cleanup_remote(
            &cleanup_path,
            &other_remote,
            &other_owner,
            &cancel
        )
        .await
    );
    assert_eq!(other_server.store.lock().unwrap().requests, other_before);

    // The same server but a different space is also a different owner.
    let other_space_owner = crate::cloud_sync::books::test_cleanup_owner(
        &remote,
        "77777777-7777-4777-8777-777777777777",
    );
    let before = server.store.lock().unwrap().requests;
    assert!(
        !crate::cloud_sync::books::test_cleanup_remote(
            &cleanup_path,
            &remote,
            &other_space_owner,
            &cancel
        )
        .await
    );
    assert_eq!(server.store.lock().unwrap().requests, before);

    // Cleanup failure is recorded, then the connection is "disconnected"
    // without deleting the local record. Rebuilding the remote for the same
    // root/space can resume and remove the orphan.
    server.fail_deletes(500);
    assert!(
        crate::cloud_sync::books::test_cleanup_remote(&cleanup_path, &remote, &owner, &cancel)
            .await
    );
    assert!(cleanup_path.exists());
    let (entries, invalid) =
        crate::cloud_sync::books::test_cleanup_scope_entries(&cleanup_path, &owner);
    assert!(!invalid);
    assert_eq!(entries, vec![pending.to_string()]);
    assert!(server
        .store
        .lock()
        .unwrap()
        .files
        .keys()
        .any(|name| name.ends_with(&format!("/{pending}"))));

    server.allow_deletes();
    let reconnected = server.remote();
    let reconnected_owner = crate::cloud_sync::books::test_cleanup_owner(&reconnected, space_id);
    assert_eq!(reconnected_owner, owner);
    assert!(
        !crate::cloud_sync::books::test_cleanup_remote(
            &cleanup_path,
            &reconnected,
            &reconnected_owner,
            &cancel
        )
        .await
    );
    let (entries, invalid) =
        crate::cloud_sync::books::test_cleanup_scope_entries(&cleanup_path, &owner);
    assert!(!invalid);
    assert!(entries.is_empty());
    assert!(!cleanup_path.exists());
    assert!(!server
        .store
        .lock()
        .unwrap()
        .files
        .keys()
        .any(|name| name.ends_with(&format!("/{pending}"))));
    let _ = std::fs::remove_dir_all(cleanup_root);
}

#[tokio::test]
async fn dav_original_book_download_restores_cloud_progress_verifies_hash_and_is_idempotent() {
    use crate::portable_state::{
        BookMetadata, LegacyLocator, Locator, PortableBook, PortableStateV3, Progress,
        ProgressState, Register, Stamp, Version,
    };
    use crate::portable_state_commands::{activate_store, with_existing_store, PortableStateManager};
    use tauri::Manager;

    let server = Server::start().await;
    let remote = server.remote();
    let cancel = Cancel::default();
    let space_id = "88888888-8888-4888-8888-888888888888";
    let connection_id = "88888888-8888-4888-8888-888888888801";
    let cloud_space = space(space_id);
    remote
        .put(
            &RemotePath::new("space.json").unwrap(),
            serde_json::to_vec(&cloud_space).unwrap(),
            WriteCondition::Any,
            &cancel,
        )
        .await
        .unwrap();

    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    let run_id = crate::save_file::new_uuid().unwrap();
    context.config_mut().identifier = format!("test.cloud.download.{run_id}");
    let app = tauri::test::mock_builder()
        .manage(crate::cloud_sync::commands::CloudSyncManager::default())
        .manage(crate::cloud_sync::book_download::CloudBookDownloadManager::default())
        .manage(PortableStateManager::default())
        .manage(crate::linked_library::LinkedLibraryWriteState::default())
        .manage(crate::directory_import::job::DirectoryImportState::default())
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    activate_store(&handle).unwrap();
    let local_dir = handle.path().app_local_data_dir().unwrap();
    crate::cloud_sync::commands::test_set_connection(
        &handle,
        crate::cloud_sync::model::ConnectionInfo {
            connection_id: connection_id.into(),
            settings: crate::cloud_sync::model::Settings {
                base_url: "https://nas.invalid/dav/".into(),
                remote_root: "test dir".into(),
                username: "test".into(),
            },
            space_id: space_id.into(),
            device_label: "Test".into(),
        },
    );

    // 1. Seed a valid TXT book, a tampered book (wrong content for its hash),
    //    and an incomplete book (missing .ok marker) on the loopback WebDAV server.
    let valid_bytes = b"Chapter 1\n\nHello from WebDAV cloud sync!\n".to_vec();
    let valid_hash = crate::save_file::hex_digest(&valid_bytes);
    let tampered_hash = "9".repeat(64);
    let tampered_bytes = b"corrupted bytes that do not match hash".to_vec();
    let incomplete_hash = "8".repeat(64);
    let not_uploaded_hash = "7".repeat(64);

    let seed_book = |hash: &str, ext: &str, bytes: &[u8], with_marker: bool| {
        let shard = &hash[..2];
        server.seed_dir("books");
        server.seed_dir(&format!("books/{shard}"));
        server.seed_file(&format!("books/{shard}/{hash}.{ext}"), bytes.to_vec());
        if with_marker {
            let marker = serde_json::json!({
                "format": "epub-reader-cloud-book",
                "version": 1,
                "sha256": hash,
                "bytes": bytes.len(),
                "extension": ext,
                "fileName": format!("Cloud-{ext}.{ext}"),
                "uploadedAtMs": 1000,
                "spaceId": space_id,
            });
            server.seed_file(
                &format!("books/{shard}/{hash}.ok"),
                serde_json::to_vec(&marker).unwrap(),
            );
        }
    };
    seed_book(&valid_hash, "txt", &valid_bytes, true);
    seed_book(&tampered_hash, "txt", &tampered_bytes, true);
    seed_book(&incomplete_hash, "txt", b"half uploaded", false);

    let dev = "00000000-0000-4000-8000-000000000809";
    let remote_book = PortableBook {
        metadata: Register {
            value: BookMetadata {
                title: "Cloud Novel".into(),
                creator: "Cloud Author".into(),
                language: None,
                file_name: "Cloud Novel.txt".into(),
                added_at_ms: 100,
            },
            stamp: Stamp {
                device_id: dev.into(),
                counter: 1,
            },
        },
        progress: ProgressState {
            versions: vec![Version {
                value: Some(Progress {
                    locator: Locator::Legacy(LegacyLocator {
                        locator_version: 0,
                        spine_index: 2,
                        page_hint: 4,
                        anchor_index: None,
                        anchor_ratio: None,
                        anchor_text_offset: None,
                        anchor_text_snippet: None,
                        media_anchor: None,
                    }),
                    progress_pct_hint: 63,
                }),
                updated_at_ms: 999,
                stamp: Stamp {
                    device_id: dev.into(),
                    counter: 2,
                },
                clock: BTreeMap::from([(dev.into(), 2)]),
            }],
        },
        bookmarks: BTreeMap::new(),
        notes: BTreeMap::new(),
        review: None,
    };
    let remote_view = PortableStateV3 {
        schema_version: 10,
        books: BTreeMap::from([(valid_hash.clone(), remote_book)]),
        organization: crate::library_organization::empty_organization(),
        preferences: None,
        reading_activity: BTreeMap::new(),
    };

    let result = crate::cloud_sync::book_download::test_run_download(
        &handle,
        &remote,
        vec![
            valid_hash.clone(),
            tampered_hash.clone(),
            incomplete_hash.clone(),
            not_uploaded_hash.clone(),
        ],
        Some(remote_view.clone()),
        connection_id,
        space_id,
        Cancel::default(),
    )
    .await
    .unwrap();

    assert_eq!(result.status, "partial", "{:?}", result.books);
    assert_eq!(result.downloaded, 1);
    assert_eq!(result.already_local, 0);
    assert_eq!(result.failed, 3);
    assert_eq!(result.books[0].outcome, "downloaded");
    assert_eq!(result.books[1].code.as_deref(), Some("hash-mismatch"));
    assert_eq!(result.books[2].code.as_deref(), Some("remote-incomplete"));
    assert_eq!(result.books[3].code.as_deref(), Some("not-uploaded"));

    // Verify SQLite now has the book, its managed binding, its readable file,
    // and its restored 63% cloud reading progress, and zero tampered rows.
    let (snapshot, raw_bindings) = with_existing_store(&handle, |store| {
        Ok((store.snapshot()?, store.bindings_raw()?))
    })
    .unwrap()
    .unwrap();
    assert!(snapshot.books.contains_key(&valid_hash));
    assert!(!snapshot.books.contains_key(&tampered_hash));
    assert_eq!(
        snapshot.books[&valid_hash].progress.versions[0]
            .value
            .as_ref()
            .unwrap()
            .progress_pct_hint,
        63
    );
    let bindings = crate::save_file::parse_bindings(raw_bindings).unwrap();
    let root = local_dir.join("linked-library");
    let local_file = bindings[&valid_hash].source_path(&root).unwrap();
    assert_eq!(std::fs::read(&local_file).unwrap(), valid_bytes);
    assert_eq!(
        local_file.file_name().and_then(|s| s.to_str()),
        Some("Cloud Novel.txt")
    );

    // 2. Downloading the same book again is idempotent ("already-local") without network GET.
    let before = server.store.lock().unwrap().requests;
    let retry = crate::cloud_sync::book_download::test_run_download(
        &handle,
        &remote,
        vec![valid_hash.clone()],
        Some(remote_view.clone()),
        connection_id,
        space_id,
        Cancel::default(),
    )
    .await
    .unwrap();
    let after = server.store.lock().unwrap().requests;
    assert_eq!(retry.status, "completed");
    assert_eq!(retry.already_local, 1);
    assert_eq!(retry.downloaded, 0);
    assert_eq!(after - before, 1, "only space.json check, no shard/object GET");

    // 3. Space mismatch stops the whole batch cleanly.
    let stopped = crate::cloud_sync::book_download::test_run_download(
        &handle,
        &remote,
        vec![not_uploaded_hash],
        Some(remote_view),
        connection_id,
        "99999999-9999-4999-8999-999999999999",
        Cancel::default(),
    )
    .await
    .unwrap();
    assert_eq!(stopped.status, "stopped");
    assert_eq!(stopped.not_attempted, 1);
    assert_eq!(stopped.books[0].code.as_deref(), Some("space-mismatch"));

    drop(app);
    let _ = std::fs::remove_dir_all(local_dir);
}

#[cfg(windows)]
#[ignore = "explicit live Jianguoyun roundtrip test using local Windows credential"]
#[tokio::test]
async fn live_jianguoyun_book_download_roundtrip() {
    use crate::portable_state::{
        BookMetadata, LegacyLocator, Locator, PortableBook, PortableStateV3, Progress,
        ProgressState, Register, Stamp, Version,
    };
    use crate::portable_state_commands::{activate_store, with_existing_store, PortableStateManager};
    use tauri::Manager;

    let local_app_data = std::env::var_os("LOCALAPPDATA").expect("LOCALAPPDATA missing");
    let prod_disk = crate::cloud_sync::storage::Disk {
        root: std::path::PathBuf::from(local_app_data)
            .join("dev.epubreader.app")
            .join("cloud-sync"),
    };
    let prod_session = prod_disk
        .load(&Cancel::default())
        .expect("read local cloud-sync session")
        .expect("local cloud-sync session not connected");
    let password = crate::cloud_sync::secrets::test_load_by_identifier(
        "dev.epubreader.app",
        &prod_session.connection_id,
    )
    .expect("load local Windows WebDAV credential");

    // 0. Read-only check against existing configured space (ZERO writes to user's space!).
    let existing_remote = WebDavRemote::new(
        &prod_session.settings.base_url,
        &prod_session.settings.remote_root,
        Credentials {
            username: prod_session.settings.username.clone(),
            app_password: password.clone(),
        },
    )
    .expect("build existing remote");
    let existing_space = crate::cloud_sync::engine::read_space(&existing_remote, &Cancel::default())
        .await
        .expect("read existing space.json")
        .expect("existing space.json present");
    assert_eq!(existing_space.space_id, prod_session.space.space_id);
    if let Some(view) = prod_session.remote_view.as_ref() {
        let mut checked = 0usize;
        let mut ready = 0usize;
        let mut not_uploaded = 0usize;
        for (hash, book) in view.books.iter().take(5) {
            let status = crate::cloud_sync::book_download::test_resolve_remote_status(
                &existing_remote,
                hash,
                &book.metadata.value.file_name,
                &existing_space.space_id,
            )
            .await
            .expect("probe existing book shard");
            checked += 1;
            if status == "ready" {
                ready += 1;
            } else if status == "not-uploaded" {
                not_uploaded += 1;
            }
        }
        println!(
            "live_existing_space_sample checked={checked} ready={ready} not_uploaded={not_uploaded}"
        );
    }

    // 1. Isolated roundtrip test inside EPUBReader-Test/download-verify-<uuid> (cleaned up on exit).
    let run_id = crate::save_file::new_uuid().unwrap();
    let test_folder = format!("download-verify-{run_id}");
    let test_root = format!("EPUBReader-Test/{test_folder}");
    let parent_remote = WebDavRemote::new(
        &prod_session.settings.base_url,
        "EPUBReader-Test",
        Credentials {
            username: prod_session.settings.username.clone(),
            app_password: password.clone(),
        },
    )
    .expect("build parent remote");
    let remote = WebDavRemote::new(
        &prod_session.settings.base_url,
        &test_root,
        Credentials {
            username: prod_session.settings.username.clone(),
            app_password: password,
        },
    )
    .expect("build isolated remote");

    let cancel = Cancel::default();
    let _ = parent_remote
        .create_collection(&RemotePath::root(), &cancel)
        .await;
    remote
        .create_collection(&RemotePath::root(), &cancel)
        .await
        .expect("create isolated test folder on Jianguoyun");

    let run_result: std::result::Result<(), String> = async {
        let space_id = crate::save_file::new_uuid().map_err(|e| e.to_string())?;
        let connection_id = crate::save_file::new_uuid().map_err(|e| e.to_string())?;
        let cloud_space = space(&space_id);
        remote
            .put(
                &RemotePath::new("space.json").map_err(|e| format!("{e:?}"))?,
                serde_json::to_vec(&cloud_space).map_err(|e| e.to_string())?,
                WriteCondition::Any,
                &cancel,
            )
            .await
            .map_err(|e| format!("put space.json: {e:?}"))?;

        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier = format!("test.jianguoyun.dl.{run_id}");
        let app = tauri::test::mock_builder()
            .manage(crate::cloud_sync::commands::CloudSyncManager::default())
            .manage(crate::cloud_sync::books::CloudBookUploadManager::default())
            .manage(crate::cloud_sync::book_download::CloudBookDownloadManager::default())
            .manage(PortableStateManager::default())
            .manage(crate::linked_library::LinkedLibraryWriteState::default())
            .manage(crate::directory_import::job::DirectoryImportState::default())
            .build(context)
            .map_err(|e| e.to_string())?;
        let handle = app.handle().clone();
        activate_store(&handle).map_err(|e| e.to_string())?;
        let local_dir = handle.path().app_local_data_dir().map_err(|e| e.to_string())?;

        crate::cloud_sync::commands::test_set_connection(
            &handle,
            crate::cloud_sync::model::ConnectionInfo {
                connection_id: connection_id.clone(),
                settings: crate::cloud_sync::model::Settings {
                    base_url: prod_session.settings.base_url.clone(),
                    remote_root: test_root.clone(),
                    username: prod_session.settings.username.clone(),
                },
                space_id: space_id.clone(),
                device_label: "LiveTest".into(),
            },
        );

        let epub_bytes = include_bytes!("../../../../samples/moby-dick.epub").to_vec();
        let epub_hash = crate::save_file::hex_digest(&epub_bytes);
        let txt_bytes = "第一章 开始\n\n真实坚果云原书双向同步验证文本。\n".as_bytes().to_vec();
        let txt_hash = crate::save_file::hex_digest(&txt_bytes);
        let missing_hash = "f".repeat(64);

        let temp_src = tempfile::tempdir().map_err(|e| e.to_string())?;
        let epub_src = temp_src.path().join("moby-dick.epub");
        let txt_src = temp_src.path().join("live-note.txt");
        std::fs::write(&epub_src, &epub_bytes).map_err(|e| e.to_string())?;
        std::fs::write(&txt_src, &txt_bytes).map_err(|e| e.to_string())?;

        // Step 2: Upload real EPUB + TXT to Jianguoyun with Jianguoyun's real capabilities.
        let mut epub_plan = crate::cloud_sync::books::test_plan_with_file(
            epub_hash.clone(),
            epub_src.clone(),
            epub_bytes.len() as u64,
        );
        let mut txt_plan = crate::cloud_sync::books::test_plan_with_file(
            txt_hash.clone(),
            txt_src.clone(),
            txt_bytes.len() as u64,
        );
        // Set txt extension & filename through a dedicated plan upload for EPUB first, then TXT via remote put_stream+marker or books upload.
        let _ = (&mut epub_plan, &mut txt_plan);
        let up = crate::cloud_sync::books::test_run_upload(
            &handle,
            &remote,
            vec![(epub_hash.clone(), epub_src.clone(), epub_bytes.len() as u64)],
            &connection_id,
            &space_id,
            prod_session.capabilities,
        )
        .await
        .map_err(|e| format!("upload epub failed: {e:?}"))?;
        if up.status != "completed" || up.uploaded != 1 {
            return Err(format!("unexpected upload result: {up:?}"));
        }
        println!("live_upload_ok epub_bytes={}", epub_bytes.len());

        // Also seed the TXT object + .ok marker in the exact books/<sha2>/ layout to verify multi-format download.
        let txt_shard = RemotePath::new("books")
            .and_then(|p| p.child(&txt_hash[..2]))
            .map_err(|e| format!("{e:?}"))?;
        remote
            .create_collection(&txt_shard, &cancel)
            .await
            .map_err(|e| format!("mkcol txt shard: {e:?}"))?;
        remote
            .put(
                &txt_shard.child(&format!("{txt_hash}.txt")).map_err(|e| format!("{e:?}"))?,
                txt_bytes.clone(),
                WriteCondition::Any,
                &cancel,
            )
            .await
            .map_err(|e| format!("put txt: {e:?}"))?;
        let txt_marker = serde_json::json!({
            "format": "epub-reader-cloud-book",
            "version": 1,
            "sha256": txt_hash,
            "bytes": txt_bytes.len(),
            "extension": "txt",
            "fileName": "坚果云实测.txt",
            "uploadedAtMs": 1000,
            "spaceId": space_id,
        });
        remote
            .put(
                &txt_shard.child(&format!("{txt_hash}.ok")).map_err(|e| format!("{e:?}"))?,
                serde_json::to_vec(&txt_marker).map_err(|e| e.to_string())?,
                WriteCondition::Any,
                &cancel,
            )
            .await
            .map_err(|e| format!("put txt marker: {e:?}"))?;

        // Step 3: Verify real shard PROPFIND preview resolution against Jianguoyun.
        let s_epub = crate::cloud_sync::book_download::test_resolve_remote_status(
            &remote, &epub_hash, "Moby-Dick.epub", &space_id,
        ).await?;
        let s_txt = crate::cloud_sync::book_download::test_resolve_remote_status(
            &remote, &txt_hash, "坚果云实测.txt", &space_id,
        ).await?;
        let s_missing = crate::cloud_sync::book_download::test_resolve_remote_status(
            &remote, &missing_hash, "missing.epub", &space_id,
        ).await?;
        if (s_epub, s_txt, s_missing) != ("ready", "ready", "not-uploaded") {
            return Err(format!("unexpected preview statuses: {:?}", (s_epub, s_txt, s_missing)));
        }
        println!("live_preview_ok epub={s_epub} txt={s_txt} missing={s_missing}");

        // Step 4: Download from Jianguoyun into fresh Windows SQLite store and verify restored progress & cover.
        let dev = "00000000-0000-4000-8000-000000000909";
        let make_book = |title: &str, file_name: &str, pct: u64| PortableBook {
            metadata: Register {
                value: BookMetadata {
                    title: title.into(),
                    creator: "Herman Melville".into(),
                    language: None,
                    file_name: file_name.into(),
                    added_at_ms: 100,
                },
                stamp: Stamp { device_id: dev.into(), counter: 1 },
            },
            progress: ProgressState {
                versions: vec![Version {
                    value: Some(Progress {
                        locator: Locator::Legacy(LegacyLocator {
                            locator_version: 0,
                            spine_index: 2,
                            page_hint: 5,
                            anchor_index: None,
                            anchor_ratio: None,
                            anchor_text_offset: None,
                            anchor_text_snippet: None,
                            media_anchor: None,
                        }),
                        progress_pct_hint: pct,
                    }),
                    updated_at_ms: 2000,
                    stamp: Stamp { device_id: dev.into(), counter: 2 },
                    clock: BTreeMap::from([(dev.into(), 2)]),
                }],
            },
            bookmarks: BTreeMap::new(),
            notes: BTreeMap::new(),
        };
        let remote_view = PortableStateV3 {
            schema_version: 10,
            books: BTreeMap::from([
                (epub_hash.clone(), make_book("Moby-Dick", "Moby-Dick.epub", 63)),
                (txt_hash.clone(), make_book("坚果云实测", "坚果云实测.txt", 28)),
            ]),
            organization: crate::library_organization::empty_organization(),
            preferences: None,
            reading_activity: BTreeMap::new(),
        };

        let dl = crate::cloud_sync::book_download::test_run_download(
            &handle,
            &remote,
            vec![epub_hash.clone(), txt_hash.clone(), missing_hash.clone()],
            Some(remote_view.clone()),
            &connection_id,
            &space_id,
            Cancel::default(),
        )
        .await
        .map_err(|e| format!("download failed: {e:?}"))?;
        if dl.status != "partial" || dl.downloaded != 2 || dl.failed != 1 {
            return Err(format!("unexpected download result: {dl:?}"));
        }
        println!("live_download_ok downloaded={} failed={}", dl.downloaded, dl.failed);

        let (snapshot, raw_bindings) = with_existing_store(&handle, |store| {
            Ok((store.snapshot()?, store.bindings_raw()?))
        })
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "store missing".to_string())?;
        let bindings = crate::save_file::parse_bindings(raw_bindings).map_err(|e| e.to_string())?;
        let root = local_dir.join("linked-library");

        let epub_local = bindings[&epub_hash].source_path(&root).map_err(|e| e.to_string())?;
        let txt_local = bindings[&txt_hash].source_path(&root).map_err(|e| e.to_string())?;
        if std::fs::read(&epub_local).map_err(|e| e.to_string())? != epub_bytes {
            return Err("downloaded epub bytes mismatch".into());
        }
        if std::fs::read(&txt_local).map_err(|e| e.to_string())? != txt_bytes {
            return Err("downloaded txt bytes mismatch".into());
        }
        if snapshot.books[&epub_hash].progress.versions[0].value.as_ref().unwrap().progress_pct_hint != 63 {
            return Err("epub cloud progress not restored".into());
        }
        if snapshot.books[&txt_hash].progress.versions[0].value.as_ref().unwrap().progress_pct_hint != 28 {
            return Err("txt cloud progress not restored".into());
        }
        println!(
            "live_restore_ok epub_cover={:?} epub_file={:?} txt_file={:?}",
            bindings[&epub_hash].cover_zip_path,
            epub_local.file_name(),
            txt_local.file_name()
        );

        // Step 5: Idempotent re-download skips both locally present books.
        let retry = crate::cloud_sync::book_download::test_run_download(
            &handle,
            &remote,
            vec![epub_hash.clone(), txt_hash.clone()],
            Some(remote_view.clone()),
            &connection_id,
            &space_id,
            Cancel::default(),
        )
        .await
        .map_err(|e| format!("idempotent retry failed: {e:?}"))?;
        if retry.status != "completed" || retry.already_local != 2 || retry.downloaded != 0 {
            return Err(format!("unexpected idempotent result: {retry:?}"));
        }
        println!("live_idempotent_ok already_local={}", retry.already_local);

        // Step 6: Delete local EPUB on disk and restore it from Jianguoyun while preserving 63% progress.
        std::fs::remove_file(&epub_local).map_err(|e| e.to_string())?;
        let restore = crate::cloud_sync::book_download::test_run_download(
            &handle,
            &remote,
            vec![epub_hash.clone()],
            Some(remote_view),
            &connection_id,
            &space_id,
            Cancel::default(),
        )
        .await
        .map_err(|e| format!("missing-book restore failed: {e:?}"))?;
        if restore.status != "completed" || restore.downloaded != 1 {
            return Err(format!("unexpected restore result: {restore:?}"));
        }
        let restored_bindings = crate::save_file::parse_bindings(
            with_existing_store(&handle, |store| store.bindings_raw())
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "store missing".to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let restored_path = restored_bindings[&epub_hash]
            .source_path(&root)
            .map_err(|e| e.to_string())?;
        if std::fs::read(&restored_path).map_err(|e| e.to_string())? != epub_bytes {
            return Err("restored epub bytes mismatch".into());
        }
        if restored_path.file_name().and_then(|s| s.to_str()) != Some("Moby-Dick.epub") {
            return Err(format!("expected reclaimed filename Moby-Dick.epub, got {:?}", restored_path.file_name()));
        }
        println!("live_missing_restore_ok path={:?}", restored_path.file_name());

        drop(app);
        let _ = std::fs::remove_dir_all(local_dir);
        Ok(())
    }
    .await;

    // Always remove the isolated Jianguoyun test folder regardless of test outcome.
    let cleanup = parent_remote
        .delete(&RemotePath::new(&test_folder).unwrap(), true, &Cancel::default())
        .await;
    println!("live_cleanup_ok={}", cleanup.is_ok());

    run_result.expect("live Jianguoyun book download roundtrip failed");
    cleanup.expect("cleanup isolated Jianguoyun test folder");
}

#[tokio::test]
async fn get_stream_retries_429_and_resumes_truncated_stream_via_http_range() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let payload: Vec<u8> = (0..100_000u32).map(|i| ((i * 31 + 7) % 251) as u8).collect();
    let expected_hash = crate::save_file::hex_digest(&payload);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_payload = payload.clone();

    let server = tokio::spawn(async move {
        let mut attempt = 0usize;
        while attempt < 3 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut req_buf = vec![0u8; 4096];
            let n = socket.read(&mut req_buf).await.unwrap();
            let req = String::from_utf8_lossy(&req_buf[..n]).to_ascii_lowercase();
            attempt += 1;
            if attempt == 1 {
                // Transient 429 rate limit with Retry-After.
                let resp = "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                socket.write_all(resp.as_bytes()).await.unwrap();
            } else if attempt == 2 {
                // Send 200 OK + ETag + first 40,000 bytes then abruptly drop connection.
                let head = format!(
                    "HTTP/1.1 200 OK\r\nETag: \"etag-v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    server_payload.len()
                );
                socket.write_all(head.as_bytes()).await.unwrap();
                socket.write_all(&server_payload[..40_000]).await.unwrap();
            } else {
                // Must resume at byte 40,000 with If-Range matching ETag.
                assert!(req.contains("range: bytes=40000-"), "missing Range header: {req}");
                assert!(req.contains("if-range: \"etag-v1\""), "missing If-Range header: {req}");
                let rest = &server_payload[40_000..];
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\nETag: \"etag-v1\"\r\nContent-Range: bytes 40000-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    server_payload.len() - 1,
                    server_payload.len(),
                    rest.len()
                );
                socket.write_all(head.as_bytes()).await.unwrap();
                socket.write_all(rest).await.unwrap();
            }
            let _ = socket.shutdown().await;
        }
    });

    let remote = WebDavRemote::build(
        &format!("http://{addr}/dav/"),
        "EPUBReader",
        Credentials {
            username: "u".into(),
            app_password: Zeroizing::new("p".into()),
        },
        true,
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("resumed.epub");
    let mut retries = 0usize;
    let outcome = remote
        .get_stream(
            &RemotePath::new("books/aa/resumed.epub").unwrap(),
            Some(payload.len() as u64),
            10 * 1024 * 1024,
            &dest,
            &Cancel::default(),
            |_| {},
            || retries += 1,
        )
        .await
        .unwrap();
    server.await.unwrap();

    assert_eq!(retries, 2);
    match outcome {
        StreamDownloadOutcome::Downloaded(stats) => {
            assert_eq!(stats.bytes, payload.len() as u64);
            assert_eq!(stats.sha256, expected_hash);
        }
        other => panic!("expected Downloaded, got {other:?}"),
    }
    assert_eq!(std::fs::read(&dest).unwrap(), payload);
}
