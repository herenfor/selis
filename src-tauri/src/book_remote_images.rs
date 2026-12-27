//! Only the trusted reading frontend asks for bytes from this service.
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    redirect::Policy,
    StatusCode, Url,
};
use std::{
    collections::HashMap,
    error::Error as StdError,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

const MAX_BYTES: usize = 4 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const TIMEOUT: Duration = Duration::from_secs(20);
const QUEUE_TIMEOUT: Duration = Duration::from_secs(60);
const ERR_DNS_LOOKUP: &str = "remote-image-dns: 解析书籍图片域名失败";
const ERR_ADDR_BLOCKED: &str = "remote-image-blocked: 书籍图片地址不可用";
const ERR_REQUEST_TIMEOUT: &str = "remote-image-timeout: 书籍图片请求超时";
const ERR_FETCH_FAILED: &str = "remote-image-failed: 获取书籍图片失败";
const ERR_UPSTREAM_BUSY: &str = "remote-image-busy: 书籍图片服务暂时繁忙";
const ERR_RESPONSE_UNSUPPORTED: &str = "remote-image-invalid: 书籍图片响应不受支持";
static DOWNLOADS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
static CLIENT: OnceLock<Result<reqwest::Client, &'static str>> = OnceLock::new();

fn public_ip(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(addr) => {
            let [a, b, c, _] = addr.octets();
            !matches!(a, 0 | 10 | 127 | 224..=255)
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 169 && b == 254)
                && !(a == 172 && (16..=31).contains(&b))
                && !(a == 192 && (b == 0 || b == 168 || b == 88 && c == 99))
                && !(a == 198 && (b == 18 || b == 19))
                && !addr.is_documentation()
        }
        IpAddr::V6(addr) => {
            let [a, b, ..] = addr.segments();
            (0x2000..=0x3fff).contains(&a)
                && a != 0x2002
                && a != 0x3fff
                && !(a == 0x2001 && (b < 0x0200 || b == 0x0db8))
        }
    }
}

fn image_url(source: &str) -> Option<Url> {
    if source.len() > 4096 {
        return None;
    }
    let mut url = Url::parse(source).ok()?;
    let hostname = url.domain()?;
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || !hostname.contains('.')
        || hostname.ends_with('.')
        || [".localhost", ".local", ".internal", ".lan", ".home.arpa"]
            .iter()
            .any(|suffix| hostname.ends_with(suffix))
    {
        return None;
    }
    url.set_fragment(None);
    Some(url)
}

fn raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

fn validate_public_addrs(addresses: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, &'static str> {
    if addresses.is_empty()
        || addresses.len() > 32
        || addresses.iter().any(|addr| !public_ip(addr.ip()))
    {
        return Err(ERR_ADDR_BLOCKED);
    }
    Ok(addresses)
}

async fn resolve_public_addrs(domain: &str) -> Result<Vec<SocketAddr>, &'static str> {
    let addresses: Vec<_> = tokio::net::lookup_host((domain, 443))
        .await
        .map_err(|_| ERR_DNS_LOOKUP)?
        .take(33)
        .collect();
    validate_public_addrs(addresses)
}

struct PublicDnsResolver;

impl Resolve for PublicDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let addresses = resolve_public_addrs(&host).await.map_err(|message| {
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    message,
                )) as Box<dyn StdError + Send + Sync>
            })?;
            let addrs: Addrs = Box::new(addresses.into_iter());
            Ok(addrs)
        })
    }
}

fn shared_client() -> Result<&'static reqwest::Client, &'static str> {
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .https_only(true)
                .redirect(Policy::none())
                .dns_resolver(Arc::new(PublicDnsResolver))
                .connect_timeout(CONNECT_TIMEOUT)
                .timeout(TIMEOUT)
                .pool_max_idle_per_host(4)
                .pool_idle_timeout(Duration::from_secs(30))
                .build()
                .map_err(|_| "remote-image-failed: 无法创建书籍图片请求")
        })
        .as_ref()
        .map_err(|err| *err)
}

fn classify_send_error(err: &reqwest::Error) -> &'static str {
    let mut source: Option<&(dyn StdError + 'static)> = Some(err);
    while let Some(current) = source {
        let text = current.to_string();
        if text.contains(ERR_ADDR_BLOCKED) {
            return ERR_ADDR_BLOCKED;
        }
        if text.contains(ERR_DNS_LOOKUP) {
            return ERR_DNS_LOOKUP;
        }
        source = current.source();
    }
    if err.is_timeout() {
        ERR_REQUEST_TIMEOUT
    } else {
        ERR_FETCH_FAILED
    }
}

fn validate_response_status(status: StatusCode) -> Result<(), &'static str> {
    if status.is_success() {
        return Ok(());
    }
    if status == StatusCode::TOO_MANY_REQUESTS
        || status == StatusCode::REQUEST_TIMEOUT
        || status.is_server_error()
    {
        return Err(ERR_UPSTREAM_BUSY);
    }
    Err(ERR_RESPONSE_UNSUPPORTED)
}

async fn download(source: &str) -> Result<Vec<u8>, &'static str> {
    let url = image_url(source).ok_or("remote-image-blocked: 不支持的书籍图片地址")?;
    let client = shared_client()?;
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "image/png,image/jpeg,image/webp")
        .send()
        .await
        .map_err(|err| classify_send_error(&err))?;
    validate_response_status(response.status())?;
    if response
        .content_length()
        .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err(ERR_RESPONSE_UNSUPPORTED);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|err| {
        if err.is_timeout() {
            ERR_REQUEST_TIMEOUT
        } else {
            "remote-image-failed: 读取书籍图片失败"
        }
    })? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err("remote-image-too-large: 书籍图片体积过大");
        }
        bytes.extend_from_slice(&chunk);
    }
    validate_image(&bytes)?;
    Ok(bytes)
}

/// The bytes decide the format; a server's Content-Type is advisory. Some
/// hosts label PNG uploads as image/jpeg (or application/octet-stream), and
/// browsers sniff the bytes instead of trusting the header. Rejecting that
/// mismatch turned a common hosting quirk into missing illustrations.
fn validate_image(bytes: &[u8]) -> Result<(), &'static str> {
    if raster_mime(bytes).is_none() {
        return Err("remote-image-invalid: 书籍图片格式无效");
    }
    let size = imagesize::blob_size(bytes).map_err(|_| "remote-image-invalid: 书籍图片格式无效")?;
    if size.width == 0
        || size.height == 0
        || size.width > 8192
        || size.height > 8192
        || size.width * size.height > 16_000_000
    {
        return Err("remote-image-invalid: 书籍图片尺寸不受支持");
    }
    Ok(())
}

#[derive(Default)]
pub(crate) struct RemoteImageRequests(Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>);

struct RequestGuard<'a> {
    requests: &'a RemoteImageRequests,
    request_id: String,
}

impl Drop for RequestGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.requests.0.lock() {
            pending.remove(&self.request_id);
        }
    }
}

async fn acquire_download_permit<'a>(
    semaphore: &'a tokio::sync::Semaphore,
    cancelled: &mut tokio::sync::oneshot::Receiver<()>,
    queue_timeout: Duration,
) -> Result<tokio::sync::SemaphorePermit<'a>, &'static str> {
    tokio::select! {
        res = tokio::time::timeout(queue_timeout, semaphore.acquire()) => match res {
            Ok(Ok(permit)) => Ok(permit),
            Ok(Err(_)) => Err("remote-image-failed: 书籍图片服务不可用"),
            Err(_) => Err("remote-image-timeout: 书籍图片请求排队超时"),
        },
        _ = cancelled => Err("remote-image-cancelled: 书籍图片请求已取消"),
    }
}

#[tauri::command]
pub(crate) async fn book_remote_image(
    window: tauri::WebviewWindow,
    requests: tauri::State<'_, RemoteImageRequests>,
    url: String,
    request_id: String,
) -> Result<tauri::ipc::Response, &'static str> {
    if window.label() != "main" || !cfg!(any(target_os = "windows", target_os = "android")) {
        return Err("unsupported-platform: 书籍图片只在原生主阅读窗口可用");
    }
    if request_id.len() != 36
        || !request_id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("invalid-request: 书籍图片请求编号无效");
    }
    let (cancel, mut cancelled) = tokio::sync::oneshot::channel();
    {
        let mut pending = requests.0.lock().map_err(|_| "remote-image-failed: 书籍图片服务不可用")?;
        if pending.contains_key(&request_id) {
            return Err("invalid-request: 重复的书籍图片请求");
        }
        pending.insert(request_id.clone(), cancel);
    }
    let _guard = RequestGuard {
        requests: requests.inner(),
        request_id,
    };
    let _permit = acquire_download_permit(&DOWNLOADS, &mut cancelled, QUEUE_TIMEOUT).await?;
    let result = tokio::select! {
        result = tokio::time::timeout(TIMEOUT, download(&url)) => result.unwrap_or(Err(ERR_REQUEST_TIMEOUT)),
        _ = &mut cancelled => Err("remote-image-cancelled: 书籍图片请求已取消"),
    };
    result.map(tauri::ipc::Response::new)
}

#[tauri::command]
pub(crate) async fn cancel_book_remote_image(
    window: tauri::WebviewWindow,
    requests: tauri::State<'_, RemoteImageRequests>,
    request_id: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Ok(());
    }
    if let Ok(mut pending) = requests.0.lock() {
        if let Some(cancel) = pending.remove(&request_id) {
            let _ = cancel.send(());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn remote_images_require_public_https() {
        for denied in [
            "http://example.org/a.png",
            "https://u:p@example.org/",
            "https://example.org:8443/",
            "https://127.0.0.1/",
            "https://device.local/",
            "https://[::1]/",
        ] {
            assert!(image_url(denied).is_none());
        }
        for denied in [
            "127.0.0.1",
            "100.64.0.1",
            "192.168.1.1",
            "169.254.1.2",
            "::ffff:8.8.8.8",
            "2002::1",
            "fe80::1",
        ] {
            assert!(!public_ip(denied.parse().unwrap()));
        }
        assert!(public_ip("8.8.8.8".parse().unwrap()));
        assert!(image_url("https://example.org/a.png").is_some());
    }

    /// A PNG upload served as image/jpeg (or octet-stream) must still pass:
    /// the bytes are the format, the Content-Type header is advisory.
    #[test]
    fn png_bytes_are_accepted_regardless_of_the_header() {
        const PNG_1X1: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        assert_eq!(raster_mime(PNG_1X1), Some("image/png"));
        assert!(validate_image(PNG_1X1).is_ok());
        assert!(validate_image(b"<html>not an image</html>").is_err());
    }

    #[test]
    fn download_semaphore_queues_and_cancels_cleanly() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        rt.block_on(async {
            let sem = tokio::sync::Semaphore::new(2);
            let p1 = sem.acquire().await.unwrap();
            let p2 = sem.acquire().await.unwrap();

            // Queued waiter should cancel immediately when signalled.
            let (tx, mut rx) = tokio::sync::oneshot::channel();
            let _ = tx.send(());
            let err = acquire_download_permit(&sem, &mut rx, Duration::from_secs(5))
                .await
                .unwrap_err();
            assert_eq!(err, "remote-image-cancelled: 书籍图片请求已取消");

            // Queued waiter succeeds once an active permit is released.
            let (_tx2, mut rx2) = tokio::sync::oneshot::channel();
            let waiter = acquire_download_permit(&sem, &mut rx2, Duration::from_secs(5));
            drop(p1);
            let p3 = waiter.await.expect("queued request should acquire freed slot");
            drop(p3);
            drop(p2);
        });
    }

    #[test]
    fn public_addr_validation_and_status_classification() {
        assert_eq!(
            validate_public_addrs(vec![]).unwrap_err(),
            ERR_ADDR_BLOCKED
        );
        let mixed = vec![
            "8.8.8.8:443".parse().unwrap(),
            "127.0.0.1:443".parse().unwrap(),
        ];
        assert_eq!(validate_public_addrs(mixed).unwrap_err(), ERR_ADDR_BLOCKED);
        let too_many: Vec<SocketAddr> = (0..33)
            .map(|i| format!("8.8.8.{}:443", (i % 200) + 1).parse().unwrap())
            .collect();
        assert_eq!(validate_public_addrs(too_many).unwrap_err(), ERR_ADDR_BLOCKED);
        assert!(validate_public_addrs(vec!["1.1.1.1:443".parse().unwrap()]).is_ok());

        assert!(validate_response_status(StatusCode::OK).is_ok());
        assert_eq!(
            validate_response_status(StatusCode::TOO_MANY_REQUESTS).unwrap_err(),
            ERR_UPSTREAM_BUSY
        );
        assert_eq!(
            validate_response_status(StatusCode::REQUEST_TIMEOUT).unwrap_err(),
            ERR_UPSTREAM_BUSY
        );
        assert_eq!(
            validate_response_status(StatusCode::SERVICE_UNAVAILABLE).unwrap_err(),
            ERR_UPSTREAM_BUSY
        );
        assert_eq!(
            validate_response_status(StatusCode::NOT_FOUND).unwrap_err(),
            ERR_RESPONSE_UNSUPPORTED
        );
        assert!(shared_client().is_ok());
    }
}
