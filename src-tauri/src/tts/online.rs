//! OpenAI-compatible HTTP TTS synthesis with request cancellation.

use reqwest::{
    header::{self, HeaderValue},
    redirect::Policy,
    Client, Url,
};
use serde_json::json;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::AppHandle;
use tokio::sync::watch;

use super::config::{
    load_stored_config, prepare_network_and_load_key, speech_endpoint_url, url_is_local_network,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_INPUT_CHARS: usize = 2000;
const MAX_AUDIO_BYTES: usize = 16 * 1024 * 1024;
const MAX_EARLY_CANCELLED_IDS: usize = 128;

#[derive(Default)]
struct RequestsState {
    active: HashMap<String, watch::Sender<bool>>,
    early_cancelled: VecDeque<String>,
}

#[derive(Clone, Default)]
pub struct TtsOnlineRequests {
    inner: Arc<Mutex<RequestsState>>,
}

impl TtsOnlineRequests {
    fn begin(&self, request_id: &str) -> Result<ActiveRequest, &'static str> {
        if !valid_request_id(request_id) {
            return Err("invalid-request");
        }
        let mut state = self.inner.lock().map_err(|_| "busy")?;
        if let Some(pos) = state.early_cancelled.iter().position(|id| id == request_id) {
            state.early_cancelled.remove(pos);
            return Err("cancelled");
        }
        if state.active.contains_key(request_id) {
            return Err("busy");
        }
        let (sender, receiver) = watch::channel(false);
        state.active.insert(request_id.to_string(), sender);
        Ok(ActiveRequest {
            requests: self.clone(),
            request_id: request_id.to_string(),
            receiver,
        })
    }

    pub(super) fn cancel(&self, request_id: &str) -> bool {
        let Ok(mut state) = self.inner.lock() else {
            return false;
        };
        if let Some(sender) = state.active.remove(request_id) {
            sender.send_replace(true);
            return true;
        }
        if valid_request_id(request_id)
            && !state.early_cancelled.iter().any(|id| id == request_id)
        {
            if state.early_cancelled.len() >= MAX_EARLY_CANCELLED_IDS {
                state.early_cancelled.pop_front();
            }
            state.early_cancelled.push_back(request_id.to_string());
        }
        false
    }
}

struct ActiveRequest {
    requests: TtsOnlineRequests,
    request_id: String,
    receiver: watch::Receiver<bool>,
}

impl ActiveRequest {
    async fn cancelled(&mut self) {
        if *self.receiver.borrow() {
            return;
        }
        let _ = self.receiver.wait_for(|cancelled| *cancelled).await;
    }
}

impl Drop for ActiveRequest {
    fn drop(&mut self) {
        if let Ok(mut state) = self.requests.inner.lock() {
            state.active.remove(&self.request_id);
        }
    }
}

fn valid_request_id(request_id: &str) -> bool {
    !request_id.is_empty()
        && request_id.len() <= 128
        && request_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

static PUBLIC_TTS_CLIENT: OnceLock<Client> = OnceLock::new();
static LOCAL_TTS_CLIENT: OnceLock<Client> = OnceLock::new();

fn build_client(local_network: bool) -> Result<Client, &'static str> {
    let mut builder = Client::builder()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
        .user_agent("SeLis-TTS/1");
    if local_network {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| "network")
}

fn client_for(url: &Url) -> Result<Client, &'static str> {
    let local = url_is_local_network(url);
    let slot = if local {
        &LOCAL_TTS_CLIENT
    } else {
        &PUBLIC_TTS_CLIENT
    };
    if let Some(existing) = slot.get() {
        return Ok(existing.clone());
    }
    let created = build_client(local)?;
    let _ = slot.set(created.clone());
    Ok(created)
}

pub(super) async fn synthesize(
    app: &AppHandle,
    requests: &TtsOnlineRequests,
    request_id: String,
    text: String,
    voice_override: Option<String>,
    speed_override: Option<f64>,
) -> Result<Vec<u8>, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_INPUT_CHARS {
        return Err("invalid-input".to_string());
    }
    let mut active = requests.begin(&request_id).map_err(str::to_string)?;
    let cfg = load_stored_config(app).await;
    if cfg.base_url.trim().is_empty() {
        return Err("not-configured".to_string());
    }
    let endpoint = speech_endpoint_url(&cfg.base_url).map_err(str::to_string)?;
    let has_key = cfg
        .key_hint
        .as_deref()
        .is_some_and(|hint| !hint.trim().is_empty());
    let api_key = prepare_network_and_load_key(app, has_key).await?;
    if !url_is_local_network(&endpoint) && api_key.is_none() {
        return Err("missing-api-key".to_string());
    }

    let voice = voice_override
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or(cfg.voice);
    let speed = speed_override
        .filter(|s| s.is_finite())
        .map(|s| s.clamp(0.25, 4.0))
        .unwrap_or(1.0);
    let body = json!({
        "model": cfg.model,
        "input": trimmed,
        "voice": voice,
        "response_format": cfg.response_format,
        "speed": speed,
    });

    let payload = serde_json::to_vec(&body).map_err(|_| "invalid-input".to_string())?;
    let client = client_for(&endpoint).map_err(str::to_string)?;
    let mut builder = client
        .post(endpoint)
        .header(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))
        .body(payload);
    if let Some(key) = api_key {
        let auth = HeaderValue::from_str(&format!("Bearer {}", key.as_str()))
            .map_err(|_| "invalid-config".to_string())?;
        builder = builder.header(header::AUTHORIZATION, auth);
    }

    let response = tokio::select! {
        _ = active.cancelled() => return Err("cancelled".to_string()),
        res = builder.send() => res.map_err(|err| if err.is_timeout() { "timeout" } else { "network" }.to_string())?,
    };

    let status = response.status();
    if status.is_redirection() {
        return Err("redirect-blocked".to_string());
    }
    if !status.is_success() {
        return Err(format!("http-{}", status.as_u16()));
    }
    if response
        .content_length()
        .is_some_and(|len| len as usize > MAX_AUDIO_BYTES)
    {
        return Err("audio-too-large".to_string());
    }

    let bytes = tokio::select! {
        _ = active.cancelled() => return Err("cancelled".to_string()),
        res = response.bytes() => res.map_err(|err| if err.is_timeout() { "timeout" } else { "network" }.to_string())?,
    };
    if bytes.is_empty() {
        return Err("empty-audio".to_string());
    }
    if bytes.len() > MAX_AUDIO_BYTES {
        return Err("audio-too-large".to_string());
    }
    Ok(bytes.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn early_cancel_blocks_later_begin() {
        let requests = TtsOnlineRequests::default();
        assert!(!requests.cancel("tts-1"));
        assert_eq!(requests.begin("tts-1").err(), Some("cancelled"));
    }
}
