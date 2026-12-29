//! Asynchronous `selis://` custom URI scheme protocol for zero-JS-copy
//! streaming of verified archive assets (images, fonts, media) and shelf
//! thumbnails directly to the WebView network layer.
//!
//! Security & Wry 0.55 cross-platform invariants:
//! - Only `localhost` authority (`selis://localhost/...` on Linux/macOS and
//!   `http://selis.localhost/...` on Windows WebView2 & Android WebView).
//! - Window-owner isolation: `/archive/<session_id>/...` checks
//!   `entry.owner == ctx.webview_label()`; `/thumbnail/<hash>` requires `"main"`.
//! - Asset-only MIME allowlist & HTML/JS blocklist (`403`) + navigation/document
//!   `Sec-Fetch-*` rejection + `X-Content-Type-Options: nosniff` +
//!   `Content-Security-Policy: default-src 'none'; sandbox`.
//! - Never returns `3xx` (Wry Android rejects `300..=399`).
//! - `ResponderGuard` guarantees `responder.respond(...)` is always invoked so
//!   WebView2 deferrals and Android's synchronous IO wait never stall.

use crate::linked_library::{self, valid_content_hash};
use crate::native_zip_session::{Fault, NativeZipSession};
use std::sync::OnceLock;
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{AppHandle, UriSchemeContext, UriSchemeResponder};
use tokio::sync::Semaphore;

const MAX_PROTOCOL_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_RANGE_CHUNK_BYTES: u64 = 2 * 1024 * 1024;
const MAX_CONCURRENT_IO_TASKS: usize = 12;
const HARDENED_CSP: &str = "default-src 'none'; sandbox";

static IO_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

fn io_semaphore() -> &'static Semaphore {
    IO_SEMAPHORE.get_or_init(|| Semaphore::new(MAX_CONCURRENT_IO_TASKS))
}

struct ResponderGuard {
    responder: Option<UriSchemeResponder>,
}

impl ResponderGuard {
    fn new(responder: UriSchemeResponder) -> Self {
        Self {
            responder: Some(responder),
        }
    }

    fn send(mut self, response: Response<Vec<u8>>) {
        if let Some(responder) = self.responder.take() {
            responder.respond(response);
        }
    }
}

impl Drop for ResponderGuard {
    fn drop(&mut self) {
        if let Some(responder) = self.responder.take() {
            responder.respond(empty_status(StatusCode::INTERNAL_SERVER_ERROR));
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum SelisRoute {
    ArchiveByIndex { session_id: String, entry_index: usize },
    Thumbnail { content_hash: String },
}

fn is_valid_session_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn parse_route(uri: &tauri::http::Uri) -> Result<SelisRoute, StatusCode> {
    if uri.host() != Some("localhost") {
        return Err(StatusCode::BAD_REQUEST);
    }
    let path = uri.path();
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    match segments.as_slice() {
        // `/archive/<session_id>/i/<entry_index>` or `/archive/<session_id>/i/<entry_index>/<filename>`
        ["archive", session_id, "i", index_str] | ["archive", session_id, "i", index_str, _] => {
            if !is_valid_session_id(session_id) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let entry_index = index_str
                .parse::<usize>()
                .map_err(|_| StatusCode::BAD_REQUEST)?;
            Ok(SelisRoute::ArchiveByIndex {
                session_id: (*session_id).to_owned(),
                entry_index,
            })
        }
        ["thumbnail", content_hash] => {
            if !valid_content_hash(content_hash) {
                return Err(StatusCode::BAD_REQUEST);
            }
            Ok(SelisRoute::Thumbnail {
                content_hash: (*content_hash).to_owned(),
            })
        }
        _ => Err(StatusCode::NOT_FOUND),
    }
}

#[derive(Debug, PartialEq, Eq)]
struct ByteRange {
    start: u64,
    end: u64,
}

fn parse_single_byte_range(header_value: &str, total: u64) -> Result<ByteRange, StatusCode> {
    if total == 0 {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let trimmed = header_value.trim();
    let spec = trimmed
        .strip_prefix("bytes=")
        .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;
    if spec.contains(',') {
        // Single-range only; reject multi-range cleanly.
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let (start_str, end_str) = spec
        .split_once('-')
        .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;
    if start_str.is_empty() {
        let suffix = end_str
            .trim()
            .parse::<u64>()
            .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
        if suffix == 0 {
            return Err(StatusCode::RANGE_NOT_SATISFIABLE);
        }
        // P2-02 #08: Preserve suffix semantics when capping to MAX_RANGE_CHUNK_BYTES
        // so clients reading trailing metadata always receive the actual end of file.
        let capped = suffix.min(total).min(MAX_RANGE_CHUNK_BYTES);
        return Ok(ByteRange {
            start: total - capped,
            end: total - 1,
        });
    }
    let start = start_str
        .trim()
        .parse::<u64>()
        .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
    if start >= total {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let mut end = if end_str.trim().is_empty() {
        total - 1
    } else {
        end_str
            .trim()
            .parse::<u64>()
            .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?
            .min(total - 1)
    };
    if end < start {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let max_end = start
        .saturating_add(MAX_RANGE_CHUNK_BYTES.saturating_sub(1))
        .min(total - 1);
    if end > max_end {
        end = max_end;
    }
    Ok(ByteRange { start, end })
}

fn is_blocked_extension(name: &str) -> bool {
    let ext = name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "html" | "xhtml" | "htm" | "js" | "mjs" | "cjs" | "xml" | "opf" | "ncx" | "php" | "asp" | "aspx"
    )
}

fn mime_for_extension(name: &str) -> Option<&'static str> {
    let ext = name.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" | "jpe" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "svg" | "svgz" => Some("image/svg+xml"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "woff2" => Some("font/woff2"),
        "woff" => Some("font/woff"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        "mp3" => Some("audio/mpeg"),
        "m4a" | "aac" => Some("audio/mp4"),
        "ogg" | "oga" | "opus" => Some("audio/ogg"),
        "wav" => Some("audio/wav"),
        "flac" => Some("audio/flac"),
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "ogv" => Some("video/ogg"),
        "vtt" => Some("text/vtt"),
        _ => None,
    }
}

fn sniff_asset_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("image/avif");
        }
        if brand == b"M4A " {
            return Some("audio/mp4");
        }
        return Some("video/mp4");
    }
    if bytes.len() >= 2 && &bytes[..2] == b"BM" {
        return Some("image/bmp");
    }
    if bytes.len() >= 4 && &bytes[..4] == b"wOF2" {
        return Some("font/woff2");
    }
    if bytes.len() >= 4 && &bytes[..4] == b"wOFF" {
        return Some("font/woff");
    }
    if bytes.len() >= 4 && &bytes[..4] == b"OTTO" {
        return Some("font/otf");
    }
    if bytes.len() >= 4 && (&bytes[..4] == b"\x00\x01\x00\x00" || &bytes[..4] == b"true") {
        return Some("font/ttf");
    }
    if bytes.len() >= 4 && &bytes[..4] == b"OggS" {
        return Some("audio/ogg");
    }
    if bytes.len() >= 4 && &bytes[..4] == b"fLaC" {
        return Some("audio/flac");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Some("audio/wav");
    }
    if bytes.len() >= 4 && &bytes[..4] == b"\x1a\x45\xdf\xa3" {
        return Some("video/webm");
    }
    if bytes.len() >= 3 && &bytes[..3] == b"ID3" {
        return Some("audio/mpeg");
    }
    None
}

fn looks_like_html_or_script(bytes: &[u8]) -> bool {
    let prefix_len = bytes.len().min(256);
    let trimmed = std::str::from_utf8(&bytes[..prefix_len])
        .unwrap_or("")
        .trim_start_matches('\u{feff}')
        .trim_start()
        .to_ascii_lowercase();
    trimmed.starts_with("<!doctype html")
        || trimmed.starts_with("<html")
        || trimmed.starts_with("<script")
        || trimmed.starts_with("<head")
        || trimmed.starts_with("<body")
}

fn resolve_asset_mime(entry_name: &str, bytes: Option<&[u8]>) -> Result<&'static str, StatusCode> {
    if is_blocked_extension(entry_name) {
        return Err(StatusCode::FORBIDDEN);
    }
    let ext_mime = mime_for_extension(entry_name);
    if let Some(payload) = bytes {
        if let Some(sniffed) = sniff_asset_mime(payload) {
            return Ok(sniffed);
        }
        if ext_mime != Some("image/svg+xml") && looks_like_html_or_script(payload) {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    ext_mime.ok_or(StatusCode::FORBIDDEN)
}

fn resolve_session_asset_mime(
    session: &NativeZipSession,
    entry_index: usize,
    entry_name: &str,
    inline_prefix: Option<&[u8]>,
) -> Result<&'static str, StatusCode> {
    if is_blocked_extension(entry_name) {
        return Err(StatusCode::FORBIDDEN);
    }
    if let Some(cached) = session.cached_verified_mime(entry_index) {
        return Ok(cached);
    }
    let resolved = if let Some(prefix) = inline_prefix {
        resolve_asset_mime(entry_name, Some(prefix))?
    } else if let Some(ext_mime) = mime_for_extension(entry_name) {
        ext_mime
    } else {
        // P2-02 #03: Sniff a bounded prefix for extensionless assets on HEAD and
        // non-zero Range requests so GET, HEAD and Range agree on verified MIME.
        let prefix = session
            .peek_entry_prefix(entry_index, 512)
            .map_err(fault_to_status)?;
        resolve_asset_mime(entry_name, Some(&prefix))?
    };
    session.cache_verified_mime(entry_index, resolved);
    Ok(resolved)
}

fn is_forbidden_fetch_metadata(request: &Request<Vec<u8>>) -> bool {
    if let Some(mode) = request.headers().get("sec-fetch-mode").and_then(|v| v.to_str().ok()) {
        if mode.eq_ignore_ascii_case("navigate") {
            return true;
        }
    }
    if let Some(dest) = request.headers().get("sec-fetch-dest").and_then(|v| v.to_str().ok()) {
        if matches!(
            dest.to_ascii_lowercase().as_str(),
            "document" | "iframe" | "embed" | "object" | "script" | "worker" | "sharedworker"
        ) {
            return true;
        }
    }
    false
}

fn base_response_builder(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, HARDENED_CSP)
}

fn empty_status(status: StatusCode) -> Response<Vec<u8>> {
    base_response_builder(status)
        .header(header::CONTENT_LENGTH, "0")
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn build_asset_response(
    status: StatusCode,
    mime: &str,
    body: Vec<u8>,
    content_length: u64,
    content_range: Option<String>,
) -> Response<Vec<u8>> {
    let mut builder = base_response_builder(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, content_length.to_string())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "private, max-age=3600");
    if let Some(range) = content_range {
        builder = builder.header(header::CONTENT_RANGE, range);
    }
    builder
        .body(body)
        .unwrap_or_else(|_| empty_status(StatusCode::INTERNAL_SERVER_ERROR))
}

fn fault_to_status(fault: Fault) -> StatusCode {
    match fault {
        Fault::Closed => StatusCode::GONE,
        Fault::InvalidRequest => StatusCode::PAYLOAD_TOO_LARGE,
        Fault::InvalidArchive | Fault::CorruptEntry | Fault::SourceChanged => {
            StatusCode::UNPROCESSABLE_ENTITY
        }
        Fault::DirectoryTooLarge | Fault::Io => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

fn serve_blocking_wry(
    app: &AppHandle,
    webview_label: &str,
    route: SelisRoute,
    is_head: bool,
    range_header: Option<String>,
) -> Response<Vec<u8>> {
    match route {
        SelisRoute::Thumbnail { content_hash } => {
            if webview_label != "main" {
                return empty_status(StatusCode::FORBIDDEN);
            }
            match linked_library::read_thumbnail_with_mime(app, &content_hash) {
                Ok(Some((bytes, mime))) => {
                    let len = bytes.len() as u64;
                    build_asset_response(
                        StatusCode::OK,
                        &mime,
                        if is_head { Vec::new() } else { bytes },
                        len,
                        None,
                    )
                }
                Ok(None) => empty_status(StatusCode::NOT_FOUND),
                Err(_) => empty_status(StatusCode::INTERNAL_SERVER_ERROR),
            }
        }
        SelisRoute::ArchiveByIndex {
            session_id,
            entry_index,
        } => {
            let session = match linked_library::native_archive_session(app, webview_label, &session_id) {
                Ok(session) => session,
                Err(message) if message.contains("不属于当前窗口") => {
                    return empty_status(StatusCode::FORBIDDEN);
                }
                Err(_) => return empty_status(StatusCode::NOT_FOUND),
            };
            let Some(meta) = session.stat_entry(entry_index) else {
                return empty_status(StatusCode::NOT_FOUND);
            };
            if meta.encrypted {
                return empty_status(StatusCode::FORBIDDEN);
            }
            if is_blocked_extension(&meta.entry.name) {
                return empty_status(StatusCode::FORBIDDEN);
            }

            let total = meta.entry.expanded_bytes;
            if is_head {
                let mime = match resolve_session_asset_mime(&session, entry_index, &meta.entry.name, None) {
                    Ok(mime) => mime,
                    Err(status) => return empty_status(status),
                };
                return build_asset_response(StatusCode::OK, mime, Vec::new(), total, None);
            }

            if let Some(range_raw) = range_header {
                let range = match parse_single_byte_range(&range_raw, total) {
                    Ok(range) => range,
                    Err(status) => {
                        return base_response_builder(status)
                            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                            .header(header::CONTENT_LENGTH, "0")
                            .body(Vec::new())
                            .unwrap_or_else(|_| empty_status(status));
                    }
                };
                let slice = match session.read_entry_range(entry_index, range.start, range.end) {
                    Ok(slice) => slice,
                    Err(fault) => return empty_status(fault_to_status(fault)),
                };
                let mime = match resolve_session_asset_mime(
                    &session,
                    entry_index,
                    &meta.entry.name,
                    if range.start == 0 { Some(&slice) } else { None },
                ) {
                    Ok(mime) => mime,
                    Err(status) => return empty_status(status),
                };
                let len = slice.len() as u64;
                let content_range = format!("bytes {}-{}/{}", range.start, range.end, total);
                return build_asset_response(
                    StatusCode::PARTIAL_CONTENT,
                    mime,
                    slice,
                    len,
                    Some(content_range),
                );
            }

            if total > MAX_PROTOCOL_ENTRY_BYTES {
                return empty_status(StatusCode::PAYLOAD_TOO_LARGE);
            }
            let bytes = match session.read_entry_bounded(entry_index, MAX_PROTOCOL_ENTRY_BYTES) {
                Ok(bytes) => bytes,
                Err(fault) => return empty_status(fault_to_status(fault)),
            };
            let mime = match resolve_session_asset_mime(&session, entry_index, &meta.entry.name, Some(&bytes)) {
                Ok(mime) => mime,
                Err(status) => return empty_status(status),
            };
            let len = bytes.len() as u64;
            build_asset_response(StatusCode::OK, mime, bytes, len, None)
        }
    }
}

/// Asynchronous Tauri URI scheme protocol handler registered under `"selis"`.
pub fn handle(
    ctx: UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let guard = ResponderGuard::new(responder);
    // Snapshot URLs must never inherit the public asset route's wildcard CORS.
    if request.uri().path().starts_with("/__reader_snapshot/") {
        guard.send(crate::reader_viewport_snapshot::serve(
            ctx.webview_label(),
            &request,
        ));
        return;
    }
    let method = request.method().clone();
    if method == Method::OPTIONS {
        let response = base_response_builder(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
            .header(header::CONTENT_LENGTH, "0")
            .body(Vec::new())
            .unwrap_or_else(|_| empty_status(StatusCode::NO_CONTENT));
        guard.send(response);
        return;
    }
    if method != Method::GET && method != Method::HEAD {
        guard.send(empty_status(StatusCode::METHOD_NOT_ALLOWED));
        return;
    }
    if is_forbidden_fetch_metadata(&request) {
        guard.send(empty_status(StatusCode::FORBIDDEN));
        return;
    }
    let route = match parse_route(request.uri()) {
        Ok(route) => route,
        Err(status) => {
            guard.send(empty_status(status));
            return;
        }
    };
    let is_head = method == Method::HEAD;
    let range_header = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let app = ctx.app_handle().clone();
    let webview_label = ctx.webview_label().to_owned();

    tauri::async_runtime::spawn(async move {
        let _permit = match io_semaphore().acquire().await {
            Ok(permit) => permit,
            Err(_) => {
                guard.send(empty_status(StatusCode::SERVICE_UNAVAILABLE));
                return;
            }
        };
        let result = tauri::async_runtime::spawn_blocking(move || {
            serve_blocking_wry(&app, &webview_label, route, is_head, range_header)
        })
        .await;
        match result {
            Ok(response) => guard.send(response),
            Err(_) => guard.send(empty_status(StatusCode::INTERNAL_SERVER_ERROR)),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_parsing_validates_host_session_and_hash() {
        let uri: tauri::http::Uri = "selis://localhost/archive/550e8400-e29b-41d4-a716-446655440000/i/42/cover.jpg?v=1"
            .parse()
            .unwrap();
        assert_eq!(
            parse_route(&uri),
            Ok(SelisRoute::ArchiveByIndex {
                session_id: "550e8400-e29b-41d4-a716-446655440000".into(),
                entry_index: 42,
            })
        );

        let hash = "a".repeat(64);
        let thumb_uri: tauri::http::Uri = format!("selis://localhost/thumbnail/{hash}?v=2")
            .parse()
            .unwrap();
        assert_eq!(
            parse_route(&thumb_uri),
            Ok(SelisRoute::Thumbnail { content_hash: hash })
        );

        let bad_host: tauri::http::Uri = "selis://evil.example/archive/abc/i/1".parse().unwrap();
        assert_eq!(parse_route(&bad_host), Err(StatusCode::BAD_REQUEST));

        let bad_thumb: tauri::http::Uri = "selis://localhost/thumbnail/not-a-hash".parse().unwrap();
        assert_eq!(parse_route(&bad_thumb), Err(StatusCode::BAD_REQUEST));

        let traversal: tauri::http::Uri = "selis://localhost/archive/../i/1".parse().unwrap();
        assert_eq!(parse_route(&traversal), Err(StatusCode::BAD_REQUEST));
    }

    #[test]
    fn blocks_executable_documents_and_sniffs_assets() {
        assert_eq!(resolve_asset_mime("OEBPS/ch1.xhtml", None), Err(StatusCode::FORBIDDEN));
        assert_eq!(resolve_asset_mime("OEBPS/app.js", None), Err(StatusCode::FORBIDDEN));
        assert_eq!(resolve_asset_mime("OEBPS/content.opf", None), Err(StatusCode::FORBIDDEN));
        assert_eq!(
            resolve_asset_mime("OEBPS/img/cover.png", Some(b"<!DOCTYPE html><html>")),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            resolve_asset_mime("OEBPS/img/cover.bin", Some(b"\x89PNG\r\n\x1a\n1234")),
            Ok("image/png")
        );
        assert_eq!(
            resolve_asset_mime("OEBPS/fonts/body.bin", Some(b"wOF2\x00\x01\x00\x00")),
            Ok("font/woff2")
        );
        assert_eq!(
            resolve_asset_mime("OEBPS/img/art.svg", Some(b"<svg xmlns='http://www.w3.org/2000/svg'/>")),
            Ok("image/svg+xml")
        );
    }

    #[test]
    fn byte_range_parsing_caps_chunks_and_rejects_invalid_ranges() {
        assert_eq!(
            parse_single_byte_range("bytes=0-99", 1000),
            Ok(ByteRange { start: 0, end: 99 })
        );
        assert_eq!(
            parse_single_byte_range("bytes=900-", 1000),
            Ok(ByteRange { start: 900, end: 999 })
        );
        assert_eq!(
            parse_single_byte_range("bytes=-50", 1000),
            Ok(ByteRange { start: 950, end: 999 })
        );
        // P2-02 #08: Suffix larger than MAX_RANGE_CHUNK_BYTES preserves the file tail.
        let eight_mib = 8 * 1024 * 1024;
        assert_eq!(
            parse_single_byte_range("bytes=-4194304", eight_mib),
            Ok(ByteRange {
                start: eight_mib - MAX_RANGE_CHUNK_BYTES,
                end: eight_mib - 1,
            })
        );
        assert_eq!(
            parse_single_byte_range("bytes=-1024", eight_mib),
            Ok(ByteRange {
                start: eight_mib - 1024,
                end: eight_mib - 1,
            })
        );
        assert_eq!(
            parse_single_byte_range("bytes=0-", 10 * 1024 * 1024),
            Ok(ByteRange {
                start: 0,
                end: MAX_RANGE_CHUNK_BYTES - 1
            })
        );
        assert_eq!(
            parse_single_byte_range("bytes=1000-1001", 1000),
            Err(StatusCode::RANGE_NOT_SATISFIABLE)
        );
        assert_eq!(
            parse_single_byte_range("bytes=0-1, 2-3", 1000),
            Err(StatusCode::RANGE_NOT_SATISFIABLE)
        );
    }

    #[test]
    fn response_headers_include_hardening_and_cors() {
        let resp = build_asset_response(StatusCode::OK, "image/webp", vec![1, 2, 3], 3, None);
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers().get(header::X_CONTENT_TYPE_OPTIONS).unwrap(), "nosniff");
        assert_eq!(resp.headers().get(header::CONTENT_SECURITY_POLICY).unwrap(), HARDENED_CSP);
        assert_eq!(resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), "*");
        assert_eq!(resp.headers().get(header::CONTENT_TYPE).unwrap(), "image/webp");
    }

    #[test]
    fn extensionless_png_resolves_consistently_across_head_range_and_get() {
        use std::io::{Cursor, Write};
        let mut buf = Vec::new();
        {
            let mut zw = zip::ZipWriter::new(Cursor::new(&mut buf));
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zw.start_file("illustrations/cover", opts).unwrap();
            let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
            png.extend_from_slice(&[0u8; 64]);
            zw.write_all(&png).unwrap();
            zw.finish().unwrap();
        }
        let session = NativeZipSession::from_verified_reader(Cursor::new(buf), || Ok(())).unwrap();
        // HEAD / non-zero Range (inline_prefix = None) sniffs & caches image/png.
        assert_eq!(
            resolve_session_asset_mime(&session, 0, "illustrations/cover", None),
            Ok("image/png")
        );
        assert_eq!(session.cached_verified_mime(0), Some("image/png"));
        // Subsequent GET / Range uses the same verified MIME.
        assert_eq!(
            resolve_session_asset_mime(&session, 0, "illustrations/cover", Some(b"\x89PNG\r\n\x1a\n")),
            Ok("image/png")
        );
    }
}
