//! Cross-platform BYOK external AI assistant.
//!
//! The renderer never owns the API key: it is stored through the native OS
//! credential backend (`cloud_sync::secrets`) and loaded only by these
//! commands. Configuration on disk contains only `{ enabled, baseUrl, model,
//! keyHint }`; no plaintext key fallback exists. Upstream requests are bounded,
//! redirect-free, and never echo response bodies or credentials in errors.

mod config;
mod protocol;
mod requests;

pub use config::{ByokAiConfigDto, SaveByokAiConfigInput};
pub use protocol::ByokChatMessage;
pub use requests::ByokAiRequests;

use config::{
    delete_api_key, load_api_key, load_stored_config, mask_key_hint, normalize_reasoning_effort,
    ready_request_settings, save_stored_config, store_api_key, MAX_API_KEY_CHARS,
    MAX_BASE_URL_CHARS, MAX_MODEL_CHARS,
};
use protocol::{
    apply_protocol_headers, models_endpoint_url, parse_model_ids, protocol_request_body,
    take_utf8_prefix, url_is_local_network, validate_base_url, validate_messages,
};
use requests::{client, status_error, transport_error, valid_request_id};
use reqwest::header;
use serde::Deserialize;
use tauri::{ipc::Channel, AppHandle};

const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ByokChatStreamInput {
    pub request_id: String,
    pub messages: Vec<ByokChatMessage>,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
}


#[tauri::command]
pub async fn byok_ai_get_config(app: AppHandle) -> Result<ByokAiConfigDto, String> {
    Ok(load_stored_config(&app).await.into_dto())
}

#[tauri::command]
pub async fn byok_ai_save_config(
    app: AppHandle,
    input: SaveByokAiConfigInput,
) -> Result<ByokAiConfigDto, String> {
    let base_url = input.base_url.trim().to_string();
    let model = input.model.trim().to_string();
    let reasoning_effort = normalize_reasoning_effort(input.reasoning_effort).map_err(str::to_string)?;
    if base_url.chars().count() > MAX_BASE_URL_CHARS
        || model.chars().count() > MAX_MODEL_CHARS
        || model.chars().any(char::is_control)
    {
        return Err("invalid-config".to_string());
    }
    if !base_url.is_empty() {
        validate_base_url(&base_url).map_err(str::to_string)?;
    }
    let mut stored = load_stored_config(&app).await;
    let new_key = input
        .api_key
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty());
    if let Some(key) = new_key {
        if key.chars().count() > MAX_API_KEY_CHARS || key.chars().any(char::is_control) {
            return Err("invalid-config".to_string());
        }
        store_api_key(&app, key.clone()).await?;
        stored.key_hint = Some(mask_key_hint(&key));
    }
    stored.enabled = input.enabled;
    stored.protocol = input.protocol;
    stored.base_url = base_url;
    stored.model = model;
    stored.reasoning_effort = reasoning_effort;
    let dto = stored.clone().into_dto();
    save_stored_config(&app, stored).await?;
    Ok(dto)
}

#[tauri::command]
pub async fn byok_ai_clear_api_key(app: AppHandle) -> Result<ByokAiConfigDto, String> {
    delete_api_key(&app).await?;
    let mut stored = load_stored_config(&app).await;
    stored.key_hint = None;
    let dto = stored.clone().into_dto();
    save_stored_config(&app, stored).await?;
    Ok(dto)
}


#[tauri::command]
pub async fn byok_ai_test_connection(app: AppHandle) -> Result<String, String> {
    let stored = load_stored_config(&app).await;
    let (protocol, url, has_key) = ready_request_settings(&stored, false)?;
    let key = if has_key {
        Some(load_api_key(&app).await?)
    } else {
        None
    };
    let messages = vec![ByokChatMessage {
        role: "user".into(),
        content: "Reply with OK.".into(),
    }];
    let body = protocol_request_body(
        protocol,
        &stored.model,
        &messages,
        false,
        None,
        None,
        stored.reasoning_effort.as_deref(),
    )
    .map_err(str::to_string)?;
    let req = client(&url)
        .map_err(str::to_string)?
        .post(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .header(header::ACCEPT_ENCODING, "identity");
    let response = apply_protocol_headers(req, protocol, key.as_ref())?
        .body(body)
        .send()
        .await
        .map_err(|error| transport_error(&error).to_string())?;
    if !response.status().is_success() {
        return Err(status_error(response.status()));
    }
    let mut response = response;
    let mut total = 0usize;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| transport_error(&error).to_string())?
    {
        total = total.saturating_add(chunk.len());
        if total > MAX_RESPONSE_BYTES {
            return Err("response-too-large".to_string());
        }
    }
    Ok("ok".to_string())
}

#[tauri::command]
pub async fn byok_ai_list_models(app: AppHandle) -> Result<Vec<String>, String> {
    let stored = load_stored_config(&app).await;
    if stored.base_url.trim().is_empty() {
        return Err("not-configured".to_string());
    }
    let (protocol, url) =
        models_endpoint_url(&stored.base_url, stored.protocol).map_err(str::to_string)?;
    let has_key = stored.has_key();
    if !has_key && !url_is_local_network(&url) {
        return Err("no-api-key".to_string());
    }
    let key = if has_key {
        Some(load_api_key(&app).await?)
    } else {
        None
    };
    let req = client(&url)
        .map_err(str::to_string)?
        .get(url)
        .header(header::ACCEPT, "application/json")
        .header(header::ACCEPT_ENCODING, "identity");
    let response = apply_protocol_headers(req, protocol, key.as_ref())?
        .send()
        .await
        .map_err(|error| transport_error(&error).to_string())?;
    if !response.status().is_success() {
        return Err(status_error(response.status()));
    }
    let mut response = response;
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| transport_error(&error).to_string())?
    {
        if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err("response-too-large".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    parse_model_ids(&body).map_err(str::to_string)
}


#[tauri::command]
pub async fn byok_ai_stream_chat(
    app: AppHandle,
    requests: tauri::State<'_, ByokAiRequests>,
    input: ByokChatStreamInput,
    on_chunk: Channel<String>,
) -> Result<(), String> {
    if !valid_request_id(&input.request_id) {
        return Err("invalid-request".to_string());
    }
    validate_messages(&input.messages).map_err(str::to_string)?;
    let stored = load_stored_config(&app).await;
    if !stored.enabled {
        return Err("disabled".to_string());
    }
    let (protocol, url, has_key) = ready_request_settings(&stored, true)?;
    let body = protocol_request_body(
        protocol,
        &stored.model,
        &input.messages,
        true,
        input.temperature,
        input.max_tokens,
        stored.reasoning_effort.as_deref(),
    )
    .map_err(str::to_string)?;
    let mut active = requests
        .begin(&input.request_id)
        .map_err(str::to_string)?;
    let key = if has_key {
        tokio::select! {
            biased;
            _ = active.cancelled() => return Err("cancelled".to_string()),
            loaded = load_api_key(&app) => Some(loaded?),
        }
    } else {
        None
    };
    if active.is_cancelled() {
        return Err("cancelled".to_string());
    }
    let req = client(&url)
        .map_err(str::to_string)?
        .post(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "text/event-stream")
        .header(header::ACCEPT_ENCODING, "identity");
    let request = apply_protocol_headers(req, protocol, key.as_ref())?.body(body);
    let cancel_rx = active.subscribe();
    let mut stream_handle = tokio::spawn(async move {
        let mut response = request
            .send()
            .await
            .map_err(|error| transport_error(&error).to_string())?;
        if *cancel_rx.borrow() {
            return Err("cancelled".to_string());
        }
        if !response.status().is_success() {
            return Err(status_error(response.status()));
        }
        let mut total = 0usize;
        let mut pending: Vec<u8> = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| transport_error(&error).to_string())?
        {
            if *cancel_rx.borrow() {
                return Err("cancelled".to_string());
            }
            total = total.saturating_add(chunk.len());
            if total > MAX_RESPONSE_BYTES {
                return Err("response-too-large".to_string());
            }
            pending.extend_from_slice(&chunk);
            while let Some(text) = take_utf8_prefix(&mut pending) {
                if *cancel_rx.borrow() || on_chunk.send(text).is_err() {
                    return Err("cancelled".to_string());
                }
            }
        }
        if !pending.is_empty() && !*cancel_rx.borrow() {
            let tail = String::from_utf8_lossy(&pending).into_owned();
            if !tail.is_empty() && on_chunk.send(tail).is_err() {
                return Err("cancelled".to_string());
            }
        }
        Ok(())
    });
    tokio::select! {
        biased;
        _ = active.cancelled() => {
            stream_handle.abort();
            Err("cancelled".to_string())
        }
        joined = &mut stream_handle => match joined {
            Ok(result) => result,
            Err(_) => Err("cancelled".to_string()),
        }
    }
}

#[tauri::command]
pub async fn byok_ai_cancel_chat(
    requests: tauri::State<'_, ByokAiRequests>,
    request_id: String,
) -> Result<(), String> {
    requests.cancel(&request_id);
    Ok(())
}


#[cfg(test)]
mod tests;
