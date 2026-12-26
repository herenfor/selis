//! Standalone TTS backend: OS native speech synthesis (with clean availability
//! probing) and OpenAI-compatible online/custom HTTP TTS synthesis.

mod config;
mod native;
mod online;

pub use config::{OnlineTtsConfigDto, SaveOnlineTtsConfigInput};
pub use native::{NativeTtsQueueStartInput, NativeTtsQueueStateDto, NativeTtsSpeakResult, NativeTtsStatusDto};
pub use online::TtsOnlineRequests;

#[cfg(target_os = "android")]
pub(crate) use native::android_plugin;

use tauri::{ipc::Response, AppHandle, State};

#[tauri::command]
pub async fn tts_native_status(app: AppHandle) -> Result<NativeTtsStatusDto, String> {
    native::status(app).await
}

#[tauri::command]
pub async fn tts_native_synthesize(
    app: AppHandle,
    text: String,
    voice_id: Option<String>,
    rate: Option<f64>,
) -> Result<Response, String> {
    let bytes = native::synthesize(app, text, voice_id, rate.unwrap_or(1.0)).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn tts_native_speak(
    app: AppHandle,
    utterance_id: String,
    text: String,
    voice_id: Option<String>,
    rate: Option<f64>,
) -> Result<NativeTtsSpeakResult, String> {
    native::speak(app, utterance_id, text, voice_id, rate.unwrap_or(1.0)).await
}

#[tauri::command]
pub async fn tts_native_stop(app: AppHandle) -> Result<(), String> {
    native::stop(app).await
}

#[tauri::command]
pub async fn tts_native_queue_start(
    app: AppHandle,
    input: NativeTtsQueueStartInput,
) -> Result<NativeTtsQueueStateDto, String> {
    native::queue_start(app, input).await
}

#[tauri::command]
pub async fn tts_native_queue_control(
    app: AppHandle,
    action: String,
    index: Option<usize>,
    rate: Option<f64>,
    voice_id: Option<String>,
) -> Result<NativeTtsQueueStateDto, String> {
    native::queue_control(app, action, index, rate, voice_id).await
}

#[tauri::command]
pub async fn tts_native_queue_wait(
    app: AppHandle,
    since_seq: u64,
    timeout_ms: Option<u64>,
) -> Result<NativeTtsQueueStateDto, String> {
    native::queue_wait(app, since_seq, timeout_ms.unwrap_or(15_000)).await
}

#[tauri::command]
pub async fn tts_online_get_config(app: AppHandle) -> Result<OnlineTtsConfigDto, String> {
    Ok(config::load_stored_config(&app).await.into_dto())
}

#[tauri::command]
pub async fn tts_online_save_config(
    app: AppHandle,
    input: SaveOnlineTtsConfigInput,
) -> Result<OnlineTtsConfigDto, String> {
    config::save_config(&app, input).await
}

#[tauri::command]
pub async fn tts_online_clear_api_key(app: AppHandle) -> Result<OnlineTtsConfigDto, String> {
    config::clear_api_key(&app).await
}

#[tauri::command]
pub async fn tts_online_synthesize(
    app: AppHandle,
    requests: State<'_, TtsOnlineRequests>,
    request_id: String,
    text: String,
    voice: Option<String>,
    speed: Option<f64>,
) -> Result<Response, String> {
    let bytes = online::synthesize(&app, &requests, request_id, text, voice, speed).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn tts_online_cancel(
    requests: State<'_, TtsOnlineRequests>,
    request_id: String,
) -> Result<bool, String> {
    Ok(requests.cancel(&request_id))
}

pub(crate) fn shutdown_on_exit(app: &AppHandle) {
    native::shutdown_sync(app);
}
