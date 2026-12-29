//! Single-use capability for the main reader. Only metadata crosses invoke IPC.
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::http::{Method, Request, Response, StatusCode, header};
use tauri::{Manager, WebviewWindow};

#[cfg(target_os = "android")]
pub(crate) mod android;
#[cfg(windows)]
mod windows;

const TTL: Duration = Duration::from_secs(10);
const MAX_PIXELS: u32 = 1_200_000;
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MIME: &str = "image/jpeg";
const PREFIX: &str = "/__reader_snapshot/";
static CAPTURE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Entry {
    id: String,
    origin: String,
    expires: Instant,
    bytes: Vec<u8>,
}

struct Store {
    generation: u64,
    entries: VecDeque<Entry>,
}

fn store() -> MutexGuard<'static, Store> {
    static STORE: Mutex<Store> = Mutex::new(Store {
        generation: 0,
        entries: VecDeque::new(),
    });
    STORE.lock().unwrap_or_else(|e| e.into_inner())
}

/// A reload, suspension or window close also retires any in-flight result.
pub(crate) fn clear() {
    let mut store = store();
    store.generation = store.generation.wrapping_add(1);
    store.entries.clear();
}

/// WebView-relative CSS pixels. Older clients omit the viewport and send physical pixels.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ViewportRect {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    #[serde(default)]
    viewport_width: f64,
    #[serde(default)]
    viewport_height: f64,
}

#[cfg(any(windows, test))]
impl ViewportRect {
    fn crop(self, w: u32, h: u32) -> Option<(u32, u32, u32, u32)> {
        let (sx, sy) = if self.viewport_width >= 1.0 && self.viewport_height >= 1.0 {
            (
                w as f64 / self.viewport_width,
                h as f64 / self.viewport_height,
            )
        } else if self.viewport_width == 0.0 && self.viewport_height == 0.0 {
            (1.0, 1.0)
        } else {
            return None;
        };
        if !sx.is_finite() || !sy.is_finite() {
            return None;
        }
        // Round edges, not extents: adjacent fractional CSS boxes share a pixel boundary.
        let x = |v: f64| ((v * sx).round() as u32).min(w);
        let y = |v: f64| ((v * sy).round() as u32).min(h);
        let (left, top) = (x(self.left), y(self.top));
        let (right, bottom) = (x(self.left + self.width), y(self.top + self.height));
        (right > left && bottom > top).then(|| (left, top, right - left, bottom - top))
    }
}

fn valid_rect(rect: ViewportRect) -> bool {
    rect.left.is_finite()
        && rect.top.is_finite()
        && rect.width.is_finite()
        && rect.height.is_finite()
        && rect.viewport_width.is_finite()
        && rect.viewport_height.is_finite()
        && rect.left >= 0.0
        && rect.top >= 0.0
        && rect.width > 0.0
        && rect.height > 0.0
        && (rect.viewport_width == 0.0 || rect.viewport_width >= 1.0)
        && (rect.viewport_height == 0.0 || rect.viewport_height >= 1.0)
        && rect.left + rect.width <= i32::MAX as f64
        && rect.top + rect.height <= i32::MAX as f64
}

#[derive(Serialize)]
pub(crate) struct ViewportSnapshotMeta {
    id: String,
    url: String,
    width: u32,
    height: u32,
    mime: &'static str,
}

fn insert(generation: u64, entry: Entry) -> Result<(), &'static str> {
    let mut store = store();
    if generation != store.generation {
        return Err("expired");
    }
    let entries = &mut store.entries;
    entries.retain(|old| old.expires > Instant::now() && old.id != entry.id);
    if entries.len() >= 2 {
        entries.pop_front();
    }
    entries.push_back(entry);
    Ok(())
}

fn release(id: &str) {
    store().entries.retain(|e| e.id != id);
}

#[tauri::command]
pub(crate) fn reader_release_viewport_snapshot(window: WebviewWindow, id: String) {
    if window.label() == "main" {
        release(&id);
    }
}

#[tauri::command]
pub(crate) async fn reader_capture_viewport_snapshot(
    window: WebviewWindow,
    max_pixels: Option<u32>,
    rect: ViewportRect,
) -> Result<ViewportSnapshotMeta, String> {
    let _exclusive = CAPTURE.try_lock().map_err(|_| "busy")?;
    let generation = store().generation;
    let origin = window
        .url()
        .map_err(|_| "unavailable")?
        .origin()
        .ascii_serialization();
    let dev = tauri::is_dev()
        && window
            .app_handle()
            .config()
            .build
            .dev_url
            .as_ref()
            .is_some_and(|url| origin == url.origin().ascii_serialization());
    let packaged = matches!(
        origin.as_str(),
        "http://tauri.localhost" | "https://tauri.localhost"
    );
    if window.label() != "main" || !(dev || packaged) || !valid_rect(rect) {
        return Err("unavailable".into());
    }
    let limit = max_pixels.unwrap_or(MAX_PIXELS).clamp(1, MAX_PIXELS);
    let (bytes, width, height) =
        tokio::time::timeout(Duration::from_secs(5), capture(&window, rect, limit))
            .await
            .map_err(|_| "timeout")??;
    if bytes.len() > MAX_BYTES
        || !bytes.starts_with(&[0xff, 0xd8])
        || width == 0
        || height == 0
        || u64::from(width) * u64::from(height) > u64::from(limit)
    {
        return Err("invalid capture".into());
    }
    let mut random = [0; 24];
    getrandom::fill(&mut random).map_err(|_| "unavailable")?;
    let id = crate::digest_hex::encode(&random);
    insert(
        generation,
        Entry {
            id: id.clone(),
            origin,
            expires: Instant::now() + TTL,
            bytes,
        },
    )?;
    let expired = id.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TTL).await;
        release(&expired);
    });
    Ok(ViewportSnapshotMeta {
        url: format!("selis://localhost{PREFIX}{id}"),
        id,
        width,
        height,
        mime: MIME,
    })
}

#[cfg(target_os = "android")]
use android::capture;
#[cfg(windows)]
use windows::capture;
#[cfg(not(any(windows, target_os = "android")))]
async fn capture(
    _: &WebviewWindow,
    _: ViewportRect,
    _: u32,
) -> Result<(Vec<u8>, u32, u32), String> {
    Err("unavailable".into())
}

fn take(label: &str, request: &Request<Vec<u8>>) -> Option<Entry> {
    let uri = request.uri();
    let id = uri.path().strip_prefix(PREFIX)?;
    let headers = request.headers();
    let origin = headers.get(header::ORIGIN)?.to_str().ok()?;
    if label != "main"
        || request.method() != Method::GET
        || uri.scheme_str()? != "selis"
        || uri.authority()?.as_str() != "localhost"
        || uri.query().is_some()
        || id.len() != 48
        || headers.contains_key(header::RANGE)
        || headers.get("sec-fetch-dest").is_some_and(|v| v != "empty")
        || headers.get("sec-fetch-mode").is_some_and(|v| v != "cors")
    {
        return None;
    }
    let mut store = store();
    let entries = &mut store.entries;
    entries.retain(|e| e.expires > Instant::now());
    let index = entries
        .iter()
        .position(|e| e.id == id && e.origin == origin)?;
    entries.remove(index)
}

pub(crate) fn serve(label: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let builder = Response::builder()
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    match take(label, request) {
        Some(entry) => builder
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, entry.origin)
            .header(header::CONTENT_TYPE, MIME)
            .header(header::CONTENT_LENGTH, entry.bytes.len())
            .body(entry.bytes),
        None => builder.status(StatusCode::NOT_FOUND).body(Vec::new()),
    }
    .unwrap_or_else(|_| {
        Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proportional_crop_rounds_edges_and_clips_to_the_frame() {
        let rect: ViewportRect = serde_json::from_value(serde_json::json!({
            "left": 12.4, "top": 30.5, "width": 700.25, "height": 900,
            "viewportWidth": 800, "viewportHeight": 600
        }))
        .unwrap();
        assert_eq!(rect.crop(1000, 900), Some((16, 46, 875, 854)));
        assert_eq!(rect.crop(1200, 900), Some((19, 46, 1050, 854)));
        assert_eq!(serde_json::to_value(rect).unwrap()["viewportWidth"], 800.0);
    }

    #[test]
    fn legacy_physical_crop_needs_no_viewport() {
        let rect: ViewportRect =
            serde_json::from_str(r#"{"left":10,"top":40,"width":800,"height":600}"#).unwrap();
        assert!(valid_rect(rect));
        assert_eq!(rect.crop(1440, 3120), Some((10, 40, 800, 600)));
        assert_eq!(rect.crop(600, 400), Some((10, 40, 590, 360)));
        assert_eq!(rect.crop(10, 400), None);
    }

    #[test]
    fn rejects_subnormal_or_subpixel_viewport_dimensions() {
        let tiny = ViewportRect {
            left: 0.0,
            top: 0.0,
            width: 800.0,
            height: 600.0,
            viewport_width: 1e-309,
            viewport_height: 600.0,
        };
        assert!(!valid_rect(tiny));
        assert_eq!(tiny.crop(1080, 1920), None);

        let subpixel = ViewportRect {
            viewport_width: 800.0,
            viewport_height: 0.5,
            ..tiny
        };
        assert!(!valid_rect(subpixel));
        assert_eq!(subpixel.crop(1080, 1920), None);

        let negative = ViewportRect {
            viewport_width: -800.0,
            viewport_height: 600.0,
            ..tiny
        };
        assert!(!valid_rect(negative));
        assert_eq!(negative.crop(1080, 1920), None);

        let valid = ViewportRect {
            viewport_width: 1.0,
            viewport_height: 1.0,
            ..tiny
        };
        assert!(valid_rect(valid));
    }

    #[test]
    fn restricted_bounded_one_shot() {
        let origin = "http://tauri.localhost";
        let generation = store().generation;
        let put = |n: u8, ttl| {
            insert(
                generation,
                Entry {
                    id: format!("{n:048x}"),
                    origin: origin.into(),
                    expires: Instant::now() + ttl,
                    bytes: vec![n],
                },
            )
        };
        let url = |n: u8| format!("selis://localhost{PREFIX}{n:048x}");
        let request = |n, source: &str| Request::get(url(n)).header(header::ORIGIN, source);
        let get = |n| serve("main", &request(n, origin).body(vec![]).unwrap());
        for n in 1..=3 {
            put(n, TTL).unwrap();
        }
        assert_eq!(get(1).status(), 404);
        let valid = request(2, origin).body(vec![]).unwrap();
        assert_eq!(serve("other", &valid).status(), 404);
        for rejected in [
            Request::get(url(2)),
            Request::post(url(2)).header(header::ORIGIN, origin),
            Request::get(url(2) + "?extra").header(header::ORIGIN, origin),
            request(2, "null"),
            request(2, "https://untrusted.invalid"),
            request(2, origin).header("sec-fetch-dest", "image"),
            request(2, origin).header(header::RANGE, "bytes=0-1"),
        ] {
            let res = serve("main", &rejected.body(vec![]).unwrap());
            assert_eq!(res.status(), 404);
            assert!(
                !res.headers()
                    .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            );
            assert!(res.body().is_empty());
        }
        let response = get(2);
        assert_eq!(
            response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            origin
        );
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(response.body(), &[2]);
        assert_eq!(get(2).status(), 404);
        release(&format!("{:048x}", 3));
        assert_eq!(get(3).status(), 404);
        put(4, Duration::ZERO).unwrap();
        assert_eq!(get(4).status(), 404);
        put(5, TTL).unwrap();
        clear();
        assert_eq!(get(5).status(), 404);
        assert!(put(6, TTL).is_err());
    }
}
