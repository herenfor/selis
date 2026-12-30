//! WebView2 returns a whole-window JPEG. Keep COM objects on their apartment;
//! crop and cap with Windows Imaging Component before publishing any bytes.
use super::ViewportRect;
use std::ptr::{null, null_mut};
use webview2_com::{
    CapturePreviewCompletedHandler,
    Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
};
use windows_webview::{
    Win32::{
        Graphics::Imaging::*,
        System::Com::{StructuredStorage::CreateStreamOnHGlobal, *},
    },
    core::{Error, HRESULT, Result as ComResult},
};

const S_OK: HRESULT = HRESULT(0);
const S_FALSE: HRESULT = HRESULT(1);
const RPC_E_CHANGED_MODE: HRESULT = HRESULT(0x8001_0106u32 as i32);

pub(super) async fn capture(
    window: &tauri::WebviewWindow,
    rect: ViewportRect,
    limit: u32,
) -> Result<(Vec<u8>, u32, u32), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |view| {
            // Dropping the handler on synchronous failure also closes the channel.
            // Never pump messages or wait for completion on this STA.
            unsafe {
                if tx.is_closed() {
                    return;
                }
                let Ok(webview) = view.controller().CoreWebView2() else {
                    return;
                };
                let Ok(stream) = CreateStreamOnHGlobal(Default::default(), true) else {
                    return;
                };
                let result = stream.clone();
                let handler = CapturePreviewCompletedHandler::create(Box::new(move |status| {
                    if !tx.is_closed() {
                        let _ = tx.send(status.and_then(|_| read_stream(&result)));
                    }
                    Ok(())
                }));
                let _ = webview.CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                    &stream,
                    &handler,
                );
            }
        })
        .map_err(|e| e.to_string())?;
    let jpeg = rx
        .await
        .map_err(|_| "capture unavailable")?
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || unsafe {
        let _apartment = match CoInitializeEx(None, COINIT_MULTITHREADED) {
            S_OK | S_FALSE => Some(Apartment),
            // Blocking pool threads may already be initialized as STA; WIC works on both
            // apartments, and we must not call CoUninitialize on an apartment we did not create.
            RPC_E_CHANGED_MODE => None,
            hr => {
                hr.ok()?;
                None
            }
        };
        crop(&jpeg, rect, limit)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn read_stream(stream: &IStream) -> ComResult<Vec<u8>> {
    // Only compressed bytes cross threads, bounded even for very large monitors.
    unsafe {
        let mut size = 0;
        stream.Seek(0, STREAM_SEEK_END, Some(&mut size))?;
        if size == 0 || size > 16 * 1024 * 1024 {
            return Err(Error::empty());
        }
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut bytes = vec![0; size as usize];
        let mut read = 0;
        stream
            .Read(bytes.as_mut_ptr().cast(), size as u32, Some(&mut read))
            .ok()?;
        if read as u64 != size {
            return Err(Error::empty());
        }
        Ok(bytes)
    }
}

fn crop(jpeg: &[u8], r: ViewportRect, limit: u32) -> ComResult<(Vec<u8>, u32, u32)> {
    // WIC borrows the input until the decoder is dropped. All objects below
    // are local to this worker, and both streams are memory-only.
    unsafe {
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let input = factory.CreateStream()?;
        input.InitializeFromMemory(jpeg)?;
        let decoder =
            factory.CreateDecoderFromStream(&input, null(), WICDecodeMetadataCacheOnDemand)?;
        let frame = decoder.GetFrame(0)?;
        let (mut w, mut h) = (0, 0);
        frame.GetSize(&mut w, &mut h)?;
        let (left, top, width, height) = r.crop(w, h).ok_or_else(Error::empty)?;
        let clip = factory.CreateBitmapClipper()?;
        clip.Initialize(
            &frame,
            &WICRect {
                X: left as i32,
                Y: top as i32,
                Width: width as i32,
                Height: height as i32,
            },
        )?;
        let scale = (limit as f64 / (width as f64 * height as f64))
            .sqrt()
            .min(1.0);
        let w = ((width as f64 * scale) as u32).clamp(1, limit);
        let h = ((height as f64 * scale) as u32).clamp(1, limit / w);
        let scaled = factory.CreateBitmapScaler()?;
        scaled.Initialize(&clip, w, h, WICBitmapInterpolationModeLinear)?;
        let output = CreateStreamOnHGlobal(Default::default(), true)?;
        let encoder = factory.CreateEncoder(&GUID_ContainerFormatJpeg, null())?;
        encoder.Initialize(&output, WICBitmapEncoderNoCache)?;
        let mut target = None;
        encoder.CreateNewFrame(&mut target, null_mut())?;
        let target = target.ok_or_else(Error::empty)?;
        target.Initialize(None)?;
        target.SetSize(w, h)?;
        let mut format = GUID_WICPixelFormat24bppBGR;
        target.SetPixelFormat(&mut format)?;
        target.WriteSource(&scaled, null())?;
        target.Commit()?;
        encoder.Commit()?;
        Ok((read_stream(&output)?, w, h))
    }
}
