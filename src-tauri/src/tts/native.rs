//! OS-native TTS bridge:
//! - Windows: WinRT `SpeechSynthesizer` synthesizing WAV bytes directly (zero extra crates).
//! - Android: inlined `NativeTtsPlugin.kt` wrapping `android.speech.tts.TextToSpeech`.
//! - Linux: runtime probe for `spd-say` (no compile-time `libspeechd` dependency).

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTtsVoiceDto {
    pub id: String,
    pub name: String,
    pub lang: String,
    pub local_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTtsStatusDto {
    pub available: bool,
    /// `"synthesize"` returns WAV bytes to frontend `<audio>`; `"speak"` speaks natively on OS.
    pub mode: String,
    pub engine_name: Option<String>,
    pub reason: Option<String>,
    pub voices: Vec<NativeTtsVoiceDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTtsSpeakResult {
    /// `"done"` or `"stopped"`
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTtsQueueStartInput {
    pub session_id: String,
    pub book_title: String,
    pub chapter_title: String,
    pub sentences: Vec<String>,
    pub start_index: usize,
    pub voice_id: Option<String>,
    pub rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTtsQueueStateDto {
    pub seq: u64,
    pub session_id: String,
    pub status: String,
    pub index: usize,
    pub total: usize,
    pub error: Option<String>,
}

pub(super) async fn status(app: AppHandle) -> Result<NativeTtsStatusDto, String> {
    #[cfg(windows)]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(windows_impl::status)
            .await
            .map_err(|_| "native-tts-failed".to_string())
    }
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || android_impl::status(&app))
            .await
            .map_err(|_| "native-tts-failed".to_string())?
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(linux_impl::status)
            .await
            .map_err(|_| "native-tts-failed".to_string())
    }
    #[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
    {
        let _ = app;
        Ok(NativeTtsStatusDto {
            available: false,
            mode: "speak".to_string(),
            engine_name: None,
            reason: Some("unsupported".to_string()),
            voices: Vec::new(),
        })
    }
}

pub(super) async fn synthesize(
    app: AppHandle,
    text: String,
    voice_id: Option<String>,
    rate: f64,
) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        let _ = app;
        let trimmed = text.trim().to_string();
        if trimmed.is_empty() {
            return Err("invalid-input".to_string());
        }
        tauri::async_runtime::spawn_blocking(move || {
            windows_impl::synthesize(&trimmed, voice_id.as_deref(), rate)
        })
        .await
        .map_err(|_| "native-tts-failed".to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, text, voice_id, rate);
        Err("unsupported".to_string())
    }
}

pub(super) async fn speak(
    app: AppHandle,
    utterance_id: String,
    text: String,
    voice_id: Option<String>,
    rate: f64,
) -> Result<NativeTtsSpeakResult, String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Ok(NativeTtsSpeakResult {
            status: "done".to_string(),
        });
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, utterance_id, text, voice_id, rate);
        Err("unsupported".to_string())
    }
    #[cfg(target_os = "linux")]
    {
        let _ = (app, utterance_id);
        tauri::async_runtime::spawn_blocking(move || {
            linux_impl::speak(&trimmed, voice_id.as_deref(), rate)
        })
        .await
        .map_err(|_| "native-tts-failed".to_string())?
    }
    #[cfg(not(any(target_os = "android", target_os = "linux")))]
    {
        let _ = (app, utterance_id, voice_id, rate);
        Err("unsupported".to_string())
    }
}

pub(super) async fn stop(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || android_impl::stop(&app))
            .await
            .map_err(|_| "native-tts-failed".to_string())?
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(linux_impl::stop)
            .await
            .map_err(|_| "native-tts-failed".to_string())?;
        Ok(())
    }
    #[cfg(not(any(target_os = "android", target_os = "linux")))]
    {
        let _ = app;
        Ok(())
    }
}

pub(super) async fn queue_start(
    app: AppHandle,
    input: NativeTtsQueueStartInput,
) -> Result<NativeTtsQueueStateDto, String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || android_impl::start_queue(&app, input))
            .await
            .map_err(|_| "native-tts-failed".to_string())?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, input);
        Err("unsupported".to_string())
    }
}

pub(super) async fn queue_control(
    app: AppHandle,
    action: String,
    index: Option<usize>,
    rate: Option<f64>,
    voice_id: Option<String>,
) -> Result<NativeTtsQueueStateDto, String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            android_impl::control_queue(&app, &action, index, rate, voice_id.as_deref())
        })
        .await
        .map_err(|_| "native-tts-failed".to_string())?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, action, index, rate, voice_id);
        Err("unsupported".to_string())
    }
}

pub(super) async fn queue_wait(
    app: AppHandle,
    since_seq: u64,
    timeout_ms: u64,
) -> Result<NativeTtsQueueStateDto, String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            android_impl::wait_queue(&app, since_seq, timeout_ms)
        })
        .await
        .map_err(|_| "native-tts-failed".to_string())?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, since_seq, timeout_ms);
        Err("unsupported".to_string())
    }
}

pub(super) fn shutdown_sync(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        let _ = android_impl::stop(app);
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        linux_impl::stop();
    }
    #[cfg(not(any(target_os = "android", target_os = "linux")))]
    {
        let _ = app;
    }
}

#[cfg(windows)]
mod windows_impl {
    use super::{NativeTtsStatusDto, NativeTtsVoiceDto};
    use windows::{
        core::HSTRING,
        Media::SpeechSynthesis::SpeechSynthesizer,
        Storage::Streams::DataReader,
    };

    const MAX_WAV_BYTES: usize = 32 * 1024 * 1024;

    pub(super) fn status() -> NativeTtsStatusDto {
        let Ok(all) = SpeechSynthesizer::AllVoices() else {
            return NativeTtsStatusDto {
                available: false,
                mode: "synthesize".to_string(),
                engine_name: Some("Windows WinRT".to_string()),
                reason: Some("no-engine".to_string()),
                voices: Vec::new(),
            };
        };
        let mut voices = Vec::new();
        for voice in all {
            let Ok(id) = voice.Id() else { continue };
            let Ok(name) = voice.DisplayName() else { continue };
            let lang = voice
                .Language()
                .map(|l| l.to_string_lossy())
                .unwrap_or_default();
            voices.push(NativeTtsVoiceDto {
                id: id.to_string_lossy(),
                name: name.to_string_lossy(),
                lang,
                local_only: true,
            });
        }
        let available = !voices.is_empty();
        NativeTtsStatusDto {
            available,
            mode: "synthesize".to_string(),
            engine_name: Some("Windows WinRT".to_string()),
            reason: if available {
                None
            } else {
                Some("no-engine".to_string())
            },
            voices,
        }
    }

    pub(super) fn synthesize(
        text: &str,
        voice_id: Option<&str>,
        rate: f64,
    ) -> Result<Vec<u8>, String> {
        let synth = SpeechSynthesizer::new().map_err(|_| "no-engine".to_string())?;
        if let Some(target_id) = voice_id.filter(|v| !v.is_empty()) {
            if let Ok(all) = SpeechSynthesizer::AllVoices() {
                for voice in all {
                    if voice
                        .Id()
                        .is_ok_and(|id| id.to_string_lossy() == target_id)
                    {
                        let _ = synth.SetVoice(&voice);
                        break;
                    }
                }
            }
        }
        if let Ok(options) = synth.Options() {
            let clamped = if rate.is_finite() {
                rate.clamp(0.5, 4.0)
            } else {
                1.0
            };
            let _ = options.SetSpeakingRate(clamped);
        }
        let stream = synth
            .SynthesizeTextToStreamAsync(&HSTRING::from(text))
            .map_err(|_| "native-tts-failed".to_string())?
            .join()
            .map_err(|_| "native-tts-failed".to_string())?;
        let size_u64 = stream.Size().map_err(|_| "native-tts-failed".to_string())?;
        if size_u64 == 0 {
            return Err("empty-audio".to_string());
        }
        let size = usize::try_from(size_u64).map_err(|_| "audio-too-large".to_string())?;
        if size > MAX_WAV_BYTES {
            return Err("audio-too-large".to_string());
        }
        let input = stream
            .GetInputStreamAt(0)
            .map_err(|_| "native-tts-failed".to_string())?;
        let reader =
            DataReader::CreateDataReader(&input).map_err(|_| "native-tts-failed".to_string())?;
        let loaded = reader
            .LoadAsync(size as u32)
            .map_err(|_| "native-tts-failed".to_string())?
            .join()
            .map_err(|_| "native-tts-failed".to_string())? as usize;
        let mut buf = vec![0u8; loaded];
        reader
            .ReadBytes(&mut buf)
            .map_err(|_| "native-tts-failed".to_string())?;
        let _ = reader.Close();
        let _ = stream.Close();
        let _ = synth.Close();
        Ok(buf)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn probes_winrt_voices_and_synthesizes_wav() {
            let st = status();
            if st.available {
                let wav = synthesize("你好", None, 1.0).expect("WinRT synthesis should succeed");
                assert!(wav.len() > 44);
                assert_eq!(&wav[..4], b"RIFF");
            }
        }
    }
}

#[cfg(target_os = "android")]
mod android_impl {
    use super::{NativeTtsQueueStartInput, NativeTtsQueueStateDto, NativeTtsStatusDto};
    use serde::{Deserialize, Serialize};
    use tauri::plugin::{Builder as PluginBuilder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime};

    const PLUGIN_NAME: &str = "nativeTts";
    const PLUGIN_PACKAGE: &str = "dev.herenfor.epubreader";
    const PLUGIN_CLASS: &str = "NativeTtsPlugin";

    #[derive(Deserialize)]
    struct EmptyResponse {}

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ControlQueueRequest<'a> {
        action: &'a str,
        index: Option<usize>,
        rate: Option<f64>,
        voice_id: Option<&'a str>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct WaitQueueRequest {
        since_seq: u64,
        timeout_ms: u64,
    }

    pub(crate) struct AndroidTts<R: Runtime>(PluginHandle<R>);

    pub(crate) fn plugin<R: Runtime>() -> TauriPlugin<R> {
        PluginBuilder::new(PLUGIN_NAME)
            .setup(|app, api| {
                let handle = api.register_android_plugin(PLUGIN_PACKAGE, PLUGIN_CLASS)?;
                app.manage(AndroidTts(handle));
                Ok(())
            })
            .build()
    }

    pub(super) fn status<R: Runtime>(app: &AppHandle<R>) -> Result<NativeTtsStatusDto, String> {
        let handle = app.state::<AndroidTts<R>>();
        handle
            .0
            .run_mobile_plugin::<NativeTtsStatusDto>("status", ())
            .map_err(|_| "no-engine".to_string())
    }

    pub(super) fn start_queue<R: Runtime>(
        app: &AppHandle<R>,
        input: NativeTtsQueueStartInput,
    ) -> Result<NativeTtsQueueStateDto, String> {
        let handle = app.state::<AndroidTts<R>>();
        handle
            .0
            .run_mobile_plugin::<NativeTtsQueueStateDto>("startQueue", input)
            .map_err(|error| error.to_string())
    }

    pub(super) fn control_queue<R: Runtime>(
        app: &AppHandle<R>,
        action: &str,
        index: Option<usize>,
        rate: Option<f64>,
        voice_id: Option<&str>,
    ) -> Result<NativeTtsQueueStateDto, String> {
        let handle = app.state::<AndroidTts<R>>();
        handle
            .0
            .run_mobile_plugin::<NativeTtsQueueStateDto>(
                "controlQueue",
                ControlQueueRequest {
                    action,
                    index,
                    rate,
                    voice_id,
                },
            )
            .map_err(|error| error.to_string())
    }

    pub(super) fn wait_queue<R: Runtime>(
        app: &AppHandle<R>,
        since_seq: u64,
        timeout_ms: u64,
    ) -> Result<NativeTtsQueueStateDto, String> {
        let handle = app.state::<AndroidTts<R>>();
        handle
            .0
            .run_mobile_plugin::<NativeTtsQueueStateDto>(
                "waitQueue",
                WaitQueueRequest {
                    since_seq,
                    timeout_ms,
                },
            )
            .map_err(|error| error.to_string())
    }

    pub(super) fn stop<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        let handle = app.state::<AndroidTts<R>>();
        let _ = handle.0.run_mobile_plugin::<EmptyResponse>("stop", ());
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub(crate) use android_impl::plugin as android_plugin;

#[cfg(target_os = "linux")]
mod linux_impl {
    use super::{NativeTtsSpeakResult, NativeTtsStatusDto, NativeTtsVoiceDto};
    use std::process::{Child, Command, Stdio};
    use std::sync::{Mutex, OnceLock};

    static ACTIVE_CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

    fn child_slot() -> &'static Mutex<Option<Child>> {
        ACTIVE_CHILD.get_or_init(|| Mutex::new(None))
    }

    fn has_spd_say() -> bool {
        Command::new("spd-say")
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    pub(super) fn status() -> NativeTtsStatusDto {
        if !has_spd_say() {
            return NativeTtsStatusDto {
                available: false,
                mode: "speak".to_string(),
                engine_name: None,
                reason: Some("no-engine".to_string()),
                voices: Vec::new(),
            };
        }
        NativeTtsStatusDto {
            available: true,
            mode: "speak".to_string(),
            engine_name: Some("speech-dispatcher".to_string()),
            reason: None,
            voices: vec![NativeTtsVoiceDto {
                id: "default".to_string(),
                name: "System Default".to_string(),
                lang: String::new(),
                local_only: true,
            }],
        }
    }

    pub(super) fn speak(
        text: &str,
        _voice_id: Option<&str>,
        rate: f64,
    ) -> Result<NativeTtsSpeakResult, String> {
        stop();
        let clamped = if rate.is_finite() {
            rate.clamp(0.5, 2.5)
        } else {
            1.0
        };
        let spd_rate = ((clamped - 1.0) * 100.0).round().clamp(-100.0, 100.0) as i32;
        let child = Command::new("spd-say")
            .arg("-w")
            .arg("-r")
            .arg(spd_rate.to_string())
            .arg("--")
            .arg(text)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "no-engine".to_string())?;
        let pid = child.id();
        {
            if let Ok(mut guard) = child_slot().lock() {
                *guard = Some(child);
            }
        }
        loop {
            std::thread::sleep(std::time::Duration::from_millis(40));
            let mut guard = match child_slot().lock() {
                Ok(g) => g,
                Err(_) => return Ok(NativeTtsSpeakResult { status: "stopped".to_string() }),
            };
            match guard.as_mut() {
                Some(active) if active.id() == pid => match active.try_wait() {
                    Ok(Some(exit)) => {
                        *guard = None;
                        return Ok(NativeTtsSpeakResult {
                            status: if exit.success() { "done" } else { "stopped" }.to_string(),
                        });
                    }
                    Ok(None) => continue,
                    Err(_) => {
                        *guard = None;
                        return Ok(NativeTtsSpeakResult {
                            status: "stopped".to_string(),
                        });
                    }
                },
                _ => {
                    return Ok(NativeTtsSpeakResult {
                        status: "stopped".to_string(),
                    });
                }
            }
        }
    }

    pub(super) fn stop() {
        if let Ok(mut guard) = child_slot().lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let _ = Command::new("spd-say")
            .arg("-C")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}
