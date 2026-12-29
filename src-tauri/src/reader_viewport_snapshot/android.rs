use super::{MAX_BYTES, ViewportRect};
use serde::Serialize;
use std::sync::{
    Mutex,
    atomic::{AtomicI32, Ordering},
};
use tauri::{
    Manager, Runtime,
    plugin::{Builder, PluginHandle, TauriPlugin},
};
use tokio::sync::oneshot;

struct SnapshotPlugin<R: Runtime>(PluginHandle<R>);

pub(crate) fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("reader-snapshot")
        .setup(|app, api| {
            let handle =
                api.register_android_plugin("dev.herenfor.epubreader", "ReaderSnapshotPlugin")?;
            app.manage(SnapshotPlugin(handle));
            Ok(())
        })
        .build()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Args {
    ticket: i32,
    max_pixels: u32,
    // Forward fractional CSS edges and viewport dimensions unchanged to the WebView.
    #[serde(flatten)]
    rect: ViewportRect,
}

type Image = (Vec<u8>, u32, u32);
static NEXT: AtomicI32 = AtomicI32::new(1);
// CAPTURE serializes requests. A timed-out PixelCopy must not supply a later turn.
static PENDING: Mutex<Option<(i32, oneshot::Sender<Image>)>> = Mutex::new(None);

// Also runs when the outer timeout drops the plugin future before JNI replies.
struct Pending(i32);

impl Drop for Pending {
    fn drop(&mut self) {
        if let Ok(mut slot) = PENDING.lock() {
            slot.take_if(|(id, _)| *id == self.0);
        }
    }
}

pub(super) async fn capture(
    window: &tauri::WebviewWindow,
    rect: ViewportRect,
    max_pixels: u32,
) -> Result<Image, String> {
    let ticket = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    *PENDING.lock().map_err(|_| "unavailable")? = Some((ticket, tx));
    let _pending = Pending(ticket);
    let handle = window.state::<SnapshotPlugin<tauri::Wry>>();
    let args = Args {
        ticket,
        max_pixels,
        rect,
    };
    handle
        .0
        .run_mobile_plugin_async::<serde_json::Value>("capture", args)
        .await
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "capture cancelled".into())
}

/// Binary handoff on the JPEG worker. No paths, data URLs or serialized pixels.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_herenfor_epubreader_ReaderSnapshotNative_deliver<'a>(
    mut env: jni::EnvUnowned<'a>,
    _class: jni::objects::JClass<'a>,
    ticket: i32,
    jpeg: jni::objects::JByteArray<'a>,
    width: i32,
    height: i32,
) -> jni::sys::jboolean {
    env.with_env(|env| -> Result<bool, jni::errors::Error> {
        if jpeg.len(env)? > MAX_BYTES || width <= 0 || height <= 0 {
            return Ok(false);
        }
        let sender = PENDING
            .lock()
            .ok()
            .and_then(|mut slot| slot.take_if(|(id, _)| *id == ticket));
        let Some((_, tx)) = sender else {
            return Ok(false);
        };
        let image = (env.convert_byte_array(jpeg)?, width as u32, height as u32);
        Ok(tx.send(image).is_ok())
    })
    .resolve::<jni::errors::LogErrorAndDefault>()
}
