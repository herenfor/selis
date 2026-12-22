//! Cross-platform BYOK external AI assistant.
//!
//! The renderer never owns the API key: it is stored through the native OS
//! credential backend (`cloud_sync::secrets`) and loaded only by these
//! commands. Configuration on disk contains only `{ enabled, baseUrl, model,
//! keyHint }`; no plaintext key fallback exists. Upstream requests are bounded,
//! redirect-free, and never echo response bodies or credentials in errors.

use crate::cloud_sync::secrets::{self, SecretScope};
use reqwest::{
    header::{self, HeaderValue},
    redirect::Policy,
    Client, Url,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    net::IpAddr,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager};
use tokio::sync::watch;
use zeroize::Zeroizing;

const CONFIG_FILE: &str = "byok_ai_config.json";
const CONFIG_MAX_BYTES: u64 = 64 * 1024;
const KEY_SCOPE_ID: &str = "a1a1a1a1-0000-4000-8000-00000000b001";
const MAX_BASE_URL_CHARS: usize = 2048;
const MAX_MODEL_CHARS: usize = 256;
const MAX_API_KEY_CHARS: usize = 4096;
const MAX_REQUEST_BYTES: usize = 512 * 1024;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_MODELS_RETURNED: usize = 500;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum ByokAiProtocol {
    #[default]
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "openai-chat")]
    OpenAiChat,
    #[serde(rename = "openai-responses")]
    OpenAiResponses,
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "gemini")]
    Gemini,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ResolvedProtocol {
    OpenAiChat,
    OpenAiResponses,
    Anthropic,
    Gemini,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ByokAiConfigDto {
    pub enabled: bool,
    pub protocol: ByokAiProtocol,
    pub base_url: String,
    pub model: String,
    pub reasoning_effort: Option<String>,
    pub has_api_key: bool,
    pub key_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredConfig {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    protocol: ByokAiProtocol,
    #[serde(default)]
    base_url: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    reasoning_effort: Option<String>,
    #[serde(default)]
    key_hint: Option<String>,
}

impl StoredConfig {
    fn into_dto(self) -> ByokAiConfigDto {
        let has_api_key = self.key_hint.as_deref().is_some_and(|hint| !hint.trim().is_empty());
        ByokAiConfigDto {
            enabled: self.enabled,
            protocol: self.protocol,
            base_url: self.base_url,
            model: self.model,
            reasoning_effort: self.reasoning_effort,
            has_api_key,
            key_hint: if has_api_key { self.key_hint } else { None },
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveByokAiConfigInput {
    pub enabled: bool,
    #[serde(default)]
    pub protocol: ByokAiProtocol,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ByokChatMessage {
    pub role: String,
    pub content: String,
}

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

const MAX_EARLY_CANCELLED_IDS: usize = 128;

#[derive(Default)]
struct RequestsState {
    active: HashMap<String, watch::Sender<bool>>,
    /// Request IDs cancelled before `begin()` arrived (e.g. rapid task switching).
    early_cancelled: VecDeque<String>,
}

#[derive(Clone, Default)]
pub struct ByokAiRequests {
    inner: Arc<Mutex<RequestsState>>,
}

impl ByokAiRequests {
    fn begin(self: &ByokAiRequests, request_id: &str) -> Result<ActiveRequest, &'static str> {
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

    fn cancel(&self, request_id: &str) -> bool {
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

    #[cfg(test)]
    fn pending_count(&self) -> usize {
        self.inner.lock().map(|state| state.active.len()).unwrap_or(0)
    }
}

struct ActiveRequest {
    requests: ByokAiRequests,
    request_id: String,
    receiver: watch::Receiver<bool>,
}

impl ActiveRequest {
    fn is_cancelled(&self) -> bool {
        *self.receiver.borrow()
    }

    fn subscribe(&self) -> watch::Receiver<bool> {
        self.receiver.clone()
    }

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

fn config_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|root| root.join(CONFIG_FILE))
        .map_err(|_| "storage-error".to_string())
}

fn read_stored_config(app: &AppHandle) -> StoredConfig {
    let Ok(path) = config_path(app) else {
        return StoredConfig::default();
    };
    let Ok(metadata) = std::fs::metadata(&path) else {
        return StoredConfig::default();
    };
    if !metadata.is_file() || metadata.len() > CONFIG_MAX_BYTES {
        return StoredConfig::default();
    }
    std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<StoredConfig>(&bytes).ok())
        .unwrap_or_default()
}

fn write_stored_config(app: &AppHandle, config: &StoredConfig) -> Result<(), String> {
    let path = config_path(app)?;
    let parent = path.parent().ok_or_else(|| "storage-error".to_string())?;
    std::fs::create_dir_all(parent).map_err(|_| "storage-error".to_string())?;
    let bytes = serde_json::to_vec_pretty(config).map_err(|_| "storage-error".to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "storage-error".to_string())?;
    std::io::Write::write_all(&mut temp, &bytes).map_err(|_| "storage-error".to_string())?;
    temp.persist(&path).map_err(|_| "storage-error".to_string())?;
    Ok(())
}

async fn load_stored_config(app: &AppHandle) -> StoredConfig {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || read_stored_config(&app))
        .await
        .unwrap_or_default()
}

async fn save_stored_config(app: &AppHandle, config: StoredConfig) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || write_stored_config(&app, &config))
        .await
        .map_err(|_| "storage-error".to_string())?
}

fn ip_is_link_local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(addr) => addr.octets()[0] == 169 && addr.octets()[1] == 254,
        IpAddr::V6(addr) => {
            let first = addr.segments()[0];
            (first & 0xffc0) == 0xfe80
                || addr.to_ipv4_mapped().is_some_and(|v4| ip_is_link_local(IpAddr::V4(v4)))
        }
    }
}

fn ip_is_private_lan(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(addr) => {
            let [a, b, _, _] = addr.octets();
            a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168)
        }
        IpAddr::V6(addr) => {
            if let Some(v4) = addr.to_ipv4_mapped() {
                return ip_is_private_lan(IpAddr::V4(v4));
            }
            (addr.segments()[0] & 0xfe00) == 0xfc00
        }
    }
}

fn host_is_loopback(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let candidate = host.trim_start_matches('[').trim_end_matches(']');
    candidate.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

fn host_is_local_network(host: &str) -> bool {
    if host_is_loopback(host) {
        return true;
    }
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower.ends_with(".local") || lower.ends_with(".lan") {
        return true;
    }
    let candidate = host.trim_start_matches('[').trim_end_matches(']');
    candidate.parse::<IpAddr>().is_ok_and(ip_is_private_lan)
}

/// Validate a BYOK base URL. Public endpoints always require HTTPS; plain HTTP
/// and keyless access are allowed for loopback and private LAN gateways
/// (Ollama, vLLM, LM Studio, home LAN relays), while link-local and unspecified
/// addresses remain blocked.
fn validate_base_url(base_url: &str) -> Result<Url, &'static str> {
    if base_url.is_empty()
        || base_url.len() > MAX_BASE_URL_CHARS
        || base_url.contains('\\')
        || base_url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("invalid-config");
    }
    let url = Url::parse(base_url).map_err(|_| "invalid-config")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid-config");
    }
    let host = url.host_str().ok_or("invalid-config")?;
    let host_ip = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
        .ok();
    if host_ip.is_some_and(|ip| ip_is_link_local(ip) || ip.is_unspecified()) {
        return Err("invalid-config");
    }
    if url.scheme() == "http" && !host_is_local_network(host) {
        return Err("https-required");
    }
    Ok(url)
}

fn url_is_local_network(url: &Url) -> bool {
    url.host_str().is_some_and(host_is_local_network)
}

fn normalize_reasoning_effort(raw: Option<String>) -> Result<Option<String>, &'static str> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return Ok(None);
    }
    match trimmed.as_str() {
        "none" | "low" | "medium" | "high" => Ok(Some(trimmed)),
        _ => Err("invalid-config"),
    }
}

fn resolve_protocol(configured: ByokAiProtocol, url: &Url) -> ResolvedProtocol {
    match configured {
        ByokAiProtocol::OpenAiChat => ResolvedProtocol::OpenAiChat,
        ByokAiProtocol::OpenAiResponses => ResolvedProtocol::OpenAiResponses,
        ByokAiProtocol::Anthropic => ResolvedProtocol::Anthropic,
        ByokAiProtocol::Gemini => ResolvedProtocol::Gemini,
        ByokAiProtocol::Auto => {
            let path = url.path().trim_end_matches('/');
            let host = url.host_str().unwrap_or("").to_ascii_lowercase();
            if path.ends_with("/responses") {
                ResolvedProtocol::OpenAiResponses
            } else if path.ends_with("/messages") || host.contains("anthropic.com") {
                ResolvedProtocol::Anthropic
            } else if path.contains(":generateContent")
                || path.contains(":streamGenerateContent")
                || host.contains("generativelanguage.googleapis.com")
            {
                ResolvedProtocol::Gemini
            } else {
                ResolvedProtocol::OpenAiChat
            }
        }
    }
}

/// Resolve endpoint URL for OpenAI Chat, OpenAI Responses, Anthropic Messages,
/// or Google Gemini, accepting both a base URL like `.../v1` and a full path.
fn protocol_endpoint_url(
    base_url: &str,
    configured: ByokAiProtocol,
    model: &str,
    stream: bool,
) -> Result<(ResolvedProtocol, Url), &'static str> {
    let mut url = validate_base_url(base_url)?;
    let protocol = resolve_protocol(configured, &url);
    let path = url.path().trim_end_matches('/').to_string();
    match protocol {
        ResolvedProtocol::OpenAiChat => {
            let normalized = if path.ends_with("/chat/completions") {
                path
            } else if path.is_empty() {
                "/chat/completions".to_string()
            } else {
                format!("{path}/chat/completions")
            };
            url.set_path(&normalized);
        }
        ResolvedProtocol::OpenAiResponses => {
            let normalized = if path.ends_with("/responses") {
                path
            } else if path.is_empty() {
                "/responses".to_string()
            } else {
                format!("{path}/responses")
            };
            url.set_path(&normalized);
        }
        ResolvedProtocol::Anthropic => {
            let normalized = if path.ends_with("/messages") {
                path
            } else if path.is_empty() {
                "/v1/messages".to_string()
            } else {
                format!("{path}/messages")
            };
            url.set_path(&normalized);
        }
        ResolvedProtocol::Gemini => {
            let action = if stream { "streamGenerateContent" } else { "generateContent" };
            let normalized = if path.contains(":generateContent") || path.contains(":streamGenerateContent") {
                path
            } else {
                let model_id = model.trim().trim_start_matches("models/");
                if path.is_empty() {
                    format!("/v1beta/models/{model_id}:{action}")
                } else {
                    format!("{path}/models/{model_id}:{action}")
                }
            };
            url.set_path(&normalized);
            if stream {
                url.set_query(Some("alt=sse"));
            }
        }
    }
    Ok((protocol, url))
}

fn models_endpoint_url(
    base_url: &str,
    configured: ByokAiProtocol,
) -> Result<(ResolvedProtocol, Url), &'static str> {
    let mut url = validate_base_url(base_url)?;
    let protocol = resolve_protocol(configured, &url);
    let raw_path = url.path().trim_end_matches('/');
    let stripped = if let Some(prefix) = raw_path.strip_suffix("/chat/completions") {
        prefix
    } else if let Some(prefix) = raw_path.strip_suffix("/responses") {
        prefix
    } else if let Some(prefix) = raw_path.strip_suffix("/messages") {
        prefix
    } else if let Some(idx) = raw_path.find("/models/") {
        &raw_path[..idx]
    } else {
        raw_path
    }
    .trim_end_matches('/');

    let normalized = if stripped.ends_with("/models") {
        stripped.to_string()
    } else if stripped.is_empty() {
        match protocol {
            ResolvedProtocol::Gemini => "/v1beta/models".to_string(),
            _ => "/v1/models".to_string(),
        }
    } else {
        format!("{stripped}/models")
    };
    url.set_path(&normalized);
    url.set_query(None);
    Ok((protocol, url))
}

fn parse_model_ids(bytes: &[u8]) -> Result<Vec<String>, &'static str> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| "invalid-response")?;
    let mut out = Vec::new();
    let mut push_id = |raw: &str| {
        if out.len() >= MAX_MODELS_RETURNED {
            return;
        }
        let cleaned = raw.trim().trim_start_matches("models/").trim();
        if cleaned.is_empty()
            || cleaned.chars().count() > MAX_MODEL_CHARS
            || cleaned.chars().any(char::is_control)
        {
            return;
        }
        if !out.iter().any(|existing: &String| existing == cleaned) {
            out.push(cleaned.to_string());
        }
    };

    let collect_items = |items: &[serde_json::Value], push: &mut dyn FnMut(&str)| {
        for item in items {
            if let Some(s) = item.as_str() {
                push(s);
            } else if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                push(id);
            } else if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                push(name);
            }
        }
    };

    if let Some(data) = value.get("data").and_then(|v| v.as_array()) {
        collect_items(data, &mut push_id);
    } else if let Some(models) = value.get("models").and_then(|v| v.as_array()) {
        collect_items(models, &mut push_id);
    } else if let Some(items) = value.as_array() {
        collect_items(items, &mut push_id);
    }
    Ok(out)
}

fn mask_key_hint(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() < 9 {
        return "••••".to_string();
    }
    let prefix: String = chars[..3].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}...{suffix}")
}

fn valid_request_id(request_id: &str) -> bool {
    !request_id.is_empty()
        && request_id.len() <= 128
        && request_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn validate_messages(messages: &[ByokChatMessage]) -> Result<(), &'static str> {
    if messages.is_empty() || messages.len() > 64 {
        return Err("invalid-request");
    }
    for message in messages {
        let role = message.role.as_str();
        if !matches!(role, "system" | "user" | "assistant" | "developer")
            || message.content.trim().is_empty()
            || message.content.len() > MAX_REQUEST_BYTES
        {
            return Err("invalid-request");
        }
    }
    Ok(())
}

static PUBLIC_BYOK_CLIENT: OnceLock<Client> = OnceLock::new();
static LOCAL_BYOK_CLIENT: OnceLock<Client> = OnceLock::new();

fn build_byok_client(local_network: bool) -> Result<Client, &'static str> {
    let mut builder = Client::builder()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
        .user_agent("EPUBReader-BYOK/1");
    if local_network {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| "network")
}

fn client(url: &Url) -> Result<Client, &'static str> {
    let local = url_is_local_network(url);
    let slot = if local {
        &LOCAL_BYOK_CLIENT
    } else {
        &PUBLIC_BYOK_CLIENT
    };
    if let Some(existing) = slot.get() {
        return Ok(existing.clone());
    }
    let created = build_byok_client(local)?;
    let _ = slot.set(created.clone());
    Ok(created)
}

fn status_error(status: reqwest::StatusCode) -> String {
    if status.is_redirection() {
        "redirect-blocked".to_string()
    } else {
        format!("http-{}", status.as_u16())
    }
}

fn transport_error(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else {
        "network"
    }
}

async fn load_api_key(app: &AppHandle) -> Result<Zeroizing<String>, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !secrets::prepare_force(&app) {
            return Err("secret-unavailable".to_string());
        }
        secrets::load_scoped(&app, SecretScope::ByokAi, KEY_SCOPE_ID)
            .map_err(|_| "secret-unavailable".to_string())
    })
    .await
    .map_err(|_| "secret-unavailable".to_string())?
}

async fn store_api_key(app: &AppHandle, key: String) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !secrets::prepare_force(&app) {
            return Err("secret-unavailable".to_string());
        }
        secrets::save_scoped(&app, SecretScope::ByokAi, KEY_SCOPE_ID, &key)
            .map_err(|_| "secret-unavailable".to_string())
    })
    .await
    .map_err(|_| "secret-unavailable".to_string())?
}

async fn delete_api_key(app: &AppHandle) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !secrets::prepare_force(&app) {
            return Err("secret-unavailable".to_string());
        }
        secrets::delete_scoped(&app, SecretScope::ByokAi, KEY_SCOPE_ID)
            .map_err(|_| "secret-unavailable".to_string())
    })
    .await
    .map_err(|_| "secret-unavailable".to_string())?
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

fn split_system_and_dialogue(messages: &[ByokChatMessage]) -> (Option<String>, Vec<(&str, &str)>) {
    let mut system_parts = Vec::new();
    let mut dialogue = Vec::new();
    for msg in messages {
        if matches!(msg.role.as_str(), "system" | "developer") {
            system_parts.push(msg.content.as_str());
        } else {
            dialogue.push((msg.role.as_str(), msg.content.as_str()));
        }
    }
    let system = if system_parts.is_empty() {
        None
    } else {
        Some(system_parts.join("\n\n"))
    };
    (system, dialogue)
}

fn protocol_request_body(
    protocol: ResolvedProtocol,
    model: &str,
    messages: &[ByokChatMessage],
    stream: bool,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
    reasoning_effort: Option<&str>,
) -> Result<Vec<u8>, &'static str> {
    let valid_temp = temperature.filter(|v| v.is_finite() && (0.0..=2.0).contains(v));
    let valid_max = max_tokens.filter(|v| *v > 0);
    let effort = reasoning_effort.map(str::trim).filter(|s| !s.is_empty());
    let mut body = serde_json::Map::new();

    match protocol {
        ResolvedProtocol::OpenAiChat => {
            body.insert("model".into(), serde_json::Value::String(model.to_string()));
            body.insert(
                "messages".into(),
                serde_json::to_value(messages).map_err(|_| "invalid-request")?,
            );
            body.insert("stream".into(), serde_json::Value::Bool(stream));
            if let Some(value) = valid_temp {
                body.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = valid_max {
                body.insert("max_tokens".into(), serde_json::json!(value));
            }
            if let Some(value) = effort {
                body.insert("reasoning_effort".into(), serde_json::Value::String(value.to_string()));
            }
        }
        ResolvedProtocol::OpenAiResponses => {
            let (instructions, dialogue) = split_system_and_dialogue(messages);
            body.insert("model".into(), serde_json::Value::String(model.to_string()));
            if let Some(inst) = instructions {
                body.insert("instructions".into(), serde_json::Value::String(inst));
            }
            let input: Vec<serde_json::Value> = dialogue
                .into_iter()
                .map(|(role, content)| serde_json::json!({ "role": role, "content": content }))
                .collect();
            body.insert("input".into(), serde_json::Value::Array(input));
            body.insert("stream".into(), serde_json::Value::Bool(stream));
            if let Some(value) = valid_temp {
                body.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = valid_max {
                // OpenAI Responses API enforces a minimum of 16 output tokens.
                body.insert("max_output_tokens".into(), serde_json::json!(value.max(16)));
            }
            if let Some(value) = effort {
                body.insert("reasoning".into(), serde_json::json!({ "effort": value }));
            }
        }
        ResolvedProtocol::Anthropic => {
            let (system, dialogue) = split_system_and_dialogue(messages);
            body.insert("model".into(), serde_json::Value::String(model.to_string()));
            if let Some(sys) = system {
                body.insert("system".into(), serde_json::Value::String(sys));
            }
            let mapped: Vec<serde_json::Value> = dialogue
                .into_iter()
                .map(|(role, content)| serde_json::json!({ "role": role, "content": content }))
                .collect();
            body.insert("messages".into(), serde_json::Value::Array(mapped));
            body.insert("max_tokens".into(), serde_json::json!(valid_max.unwrap_or(2048)));
            body.insert("stream".into(), serde_json::Value::Bool(stream));
            if let Some(value) = valid_temp {
                body.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = effort.filter(|v| *v != "none") {
                body.insert("output_config".into(), serde_json::json!({ "effort": value }));
            }
        }
        ResolvedProtocol::Gemini => {
            let (system, dialogue) = split_system_and_dialogue(messages);
            if let Some(sys) = system {
                body.insert(
                    "systemInstruction".into(),
                    serde_json::json!({ "parts": [{ "text": sys }] }),
                );
            }
            let contents: Vec<serde_json::Value> = dialogue
                .into_iter()
                .map(|(role, content)| {
                    let g_role = if role == "assistant" { "model" } else { "user" };
                    serde_json::json!({ "role": g_role, "parts": [{ "text": content }] })
                })
                .collect();
            body.insert("contents".into(), serde_json::Value::Array(contents));
            let mut gen_cfg = serde_json::Map::new();
            if let Some(value) = valid_temp {
                gen_cfg.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = valid_max {
                gen_cfg.insert("maxOutputTokens".into(), serde_json::json!(value));
            }
            if let Some(value) = effort {
                if value == "none" {
                    gen_cfg.insert("thinkingConfig".into(), serde_json::json!({ "thinkingBudget": 0 }));
                } else {
                    gen_cfg.insert(
                        "thinkingConfig".into(),
                        serde_json::json!({ "thinkingLevel": value.to_ascii_uppercase() }),
                    );
                }
            }
            if !gen_cfg.is_empty() {
                body.insert("generationConfig".into(), serde_json::Value::Object(gen_cfg));
            }
        }
    }

    let bytes = serde_json::to_vec(&serde_json::Value::Object(body)).map_err(|_| "invalid-request")?;
    if bytes.len() > MAX_REQUEST_BYTES {
        return Err("request-too-large");
    }
    Ok(bytes)
}

fn apply_protocol_headers(
    mut request: reqwest::RequestBuilder,
    protocol: ResolvedProtocol,
    key: Option<&Zeroizing<String>>,
) -> Result<reqwest::RequestBuilder, String> {
    match protocol {
        ResolvedProtocol::OpenAiChat | ResolvedProtocol::OpenAiResponses => {
            if let Some(secret) = key {
                let auth = Zeroizing::new(format!("Bearer {}", secret.as_str()));
                let header = HeaderValue::from_str(&auth).map_err(|_| "invalid-config".to_string())?;
                request = request.header(header::AUTHORIZATION, header);
            }
        }
        ResolvedProtocol::Anthropic => {
            request = request.header("anthropic-version", "2023-06-01");
            if let Some(secret) = key {
                let header = HeaderValue::from_str(secret.as_str()).map_err(|_| "invalid-config".to_string())?;
                request = request.header("x-api-key", header);
            }
        }
        ResolvedProtocol::Gemini => {
            if let Some(secret) = key {
                let header = HeaderValue::from_str(secret.as_str()).map_err(|_| "invalid-config".to_string())?;
                request = request.header("x-goog-api-key", header);
            }
        }
    }
    Ok(request)
}

fn ready_request_settings(
    config: &StoredConfig,
    stream: bool,
) -> Result<(ResolvedProtocol, Url, bool), String> {
    if config.base_url.trim().is_empty() || config.model.trim().is_empty() {
        return Err("not-configured".to_string());
    }
    let (protocol, url) =
        protocol_endpoint_url(&config.base_url, config.protocol, &config.model, stream)
            .map_err(str::to_string)?;
    let has_key = config.has_key();
    if !has_key && !url_is_local_network(&url) {
        return Err("no-api-key".to_string());
    }
    Ok((protocol, url, has_key))
}

impl StoredConfig {
    fn has_key(&self) -> bool {
        self.key_hint.as_deref().is_some_and(|hint| !hint.trim().is_empty())
    }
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

fn take_utf8_prefix(pending: &mut Vec<u8>) -> Option<String> {
    if pending.is_empty() {
        return None;
    }
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let result = text.to_string();
            pending.clear();
            Some(result)
        }
        Err(error) => {
            let valid = error.valid_up_to();
            if valid > 0 {
                let result = std::str::from_utf8(&pending[..valid])
                    .expect("validated UTF-8 prefix")
                    .to_string();
                pending.drain(..valid);
                Some(result)
            } else if error.error_len().is_some() {
                // A malformed sequence inside a chunk: drop one byte and keep
                // the replacement character instead of failing the stream.
                pending.remove(0);
                Some("\u{FFFD}".to_string())
            } else {
                None
            }
        }
    }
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
mod tests {
    use super::*;

    #[test]
    fn endpoint_requires_https_except_loopback_and_private_lan_gateways() {
        assert!(validate_base_url("https://api.openai.com/v1").is_ok());
        assert!(validate_base_url("https://api.deepseek.com/v1").is_ok());
        assert_eq!(
            validate_base_url("http://api.openai.com/v1").unwrap_err(),
            "https-required"
        );
        assert_eq!(
            validate_base_url("http://8.8.8.8:8080/v1").unwrap_err(),
            "https-required"
        );
        assert_eq!(
            validate_base_url("http://172.32.0.1:8080/v1").unwrap_err(),
            "https-required"
        );
        for local in [
            "http://localhost:11434/v1",
            "http://127.0.0.1:1234/v1",
            "http://[::1]:8080/v1",
            "http://192.168.1.50:11434/v1",
            "http://10.0.0.8:1234/v1",
            "http://172.16.5.2:8080/v1",
            "http://[fd00::1]:11434/v1",
            "http://nas.local:11434/v1",
        ] {
            let parsed = validate_base_url(local).unwrap_or_else(|e| panic!("{local}: {e}"));
            assert!(url_is_local_network(&parsed), "{local}");
        }
        assert_eq!(
            validate_base_url("http://0.0.0.0:11434/v1").unwrap_err(),
            "invalid-config"
        );
        assert_eq!(
            validate_base_url("ftp://example.com/v1").unwrap_err(),
            "invalid-config"
        );
    }

    #[test]
    fn endpoint_blocks_link_local_credentials_query_and_fragment() {
        for denied in [
            "https://169.254.169.254/v1",
            "http://169.254.169.254/v1",
            "https://[fe80::1]/v1",
            "https://[::ffff:169.254.1.2]/v1",
            "https://user:pass@example.com/v1",
            "https://user@example.com/v1",
            "https://example.com/v1?key=abc",
            "https://example.com/v1#fragment",
            "https://example.com\\v1",
        ] {
            assert_eq!(
                validate_base_url(denied).unwrap_err(),
                "invalid-config",
                "{denied}"
            );
        }
    }

    #[test]
    fn protocol_endpoints_normalize_chat_responses_anthropic_and_gemini() {
        let cases = [
            (
                "https://api.openai.com/v1",
                ByokAiProtocol::Auto,
                "gpt-4o-mini",
                true,
                ResolvedProtocol::OpenAiChat,
                "https://api.openai.com/v1/chat/completions",
            ),
            (
                "http://127.0.0.1:3425/v1",
                ByokAiProtocol::OpenAiResponses,
                "neartoken/deepseek-flash",
                true,
                ResolvedProtocol::OpenAiResponses,
                "http://127.0.0.1:3425/v1/responses",
            ),
            (
                "http://127.0.0.1:3425/v1/responses",
                ByokAiProtocol::Auto,
                "auto/deepseek-flash",
                true,
                ResolvedProtocol::OpenAiResponses,
                "http://127.0.0.1:3425/v1/responses",
            ),
            (
                "https://api.anthropic.com/v1",
                ByokAiProtocol::Auto,
                "claude-sonnet-4",
                true,
                ResolvedProtocol::Anthropic,
                "https://api.anthropic.com/v1/messages",
            ),
            (
                "https://generativelanguage.googleapis.com/v1beta",
                ByokAiProtocol::Auto,
                "gemini-2.5-flash",
                true,
                ResolvedProtocol::Gemini,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
            ),
            (
                "https://generativelanguage.googleapis.com/v1beta",
                ByokAiProtocol::Gemini,
                "gemini-2.5-flash",
                false,
                ResolvedProtocol::Gemini,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
            ),
        ];
        for (input, proto, model, stream, expected_proto, expected_url) in cases {
            let (resolved, url) = protocol_endpoint_url(input, proto, model, stream).unwrap();
            assert_eq!(resolved, expected_proto, "{input}");
            assert_eq!(url.as_str(), expected_url, "{input}");
        }
    }

    #[test]
    fn protocol_bodies_format_reasoning_effort_and_messages_per_api() {
        let msgs = vec![
            ByokChatMessage { role: "system".into(), content: "You are SeLis.".into() },
            ByokChatMessage { role: "user".into(), content: "Explain this.".into() },
        ];
        let resp: serde_json::Value = serde_json::from_slice(
            &protocol_request_body(
                ResolvedProtocol::OpenAiResponses,
                "neartoken/deepseek-flash",
                &msgs,
                true,
                None,
                Some(12),
                Some("low"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(resp["instructions"], "You are SeLis.");
        assert_eq!(resp["input"][0]["role"], "user");
        assert_eq!(resp["reasoning"]["effort"], "low");
        assert_eq!(resp["max_output_tokens"], 16);

        let anth: serde_json::Value = serde_json::from_slice(
            &protocol_request_body(
                ResolvedProtocol::Anthropic,
                "claude-sonnet-4",
                &msgs,
                true,
                None,
                None,
                Some("low"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(anth["system"], "You are SeLis.");
        assert_eq!(anth["max_tokens"], 2048);
        assert_eq!(anth["output_config"]["effort"], "low");

        let gem: serde_json::Value = serde_json::from_slice(
            &protocol_request_body(
                ResolvedProtocol::Gemini,
                "gemini-2.5-flash",
                &msgs,
                true,
                None,
                Some(256),
                Some("low"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(gem["systemInstruction"]["parts"][0]["text"], "You are SeLis.");
        assert_eq!(gem["generationConfig"]["thinkingConfig"]["thinkingLevel"], "LOW");
    }

    #[test]
    fn loopback_allows_keyless_gateway_while_remote_requires_api_key() {
        let remote = StoredConfig {
            enabled: true,
            protocol: ByokAiProtocol::Auto,
            base_url: "https://api.openai.com/v1".into(),
            model: "gpt-4o-mini".into(),
            reasoning_effort: None,
            key_hint: None,
        };
        assert_eq!(ready_request_settings(&remote, true).unwrap_err(), "no-api-key");

        let local = StoredConfig {
            base_url: "http://127.0.0.1:3425/v1".into(),
            protocol: ByokAiProtocol::OpenAiResponses,
            ..remote
        };
        let (proto, url, has_key) = ready_request_settings(&local, true).unwrap();
        assert_eq!(proto, ResolvedProtocol::OpenAiResponses);
        assert_eq!(url.as_str(), "http://127.0.0.1:3425/v1/responses");
        assert!(!has_key);
    }

    #[test]
    fn models_endpoint_and_parser_cover_openai_anthropic_and_gemini() {
        let (_, u1) = models_endpoint_url("http://127.0.0.1:3425/v1", ByokAiProtocol::OpenAiResponses).unwrap();
        assert_eq!(u1.as_str(), "http://127.0.0.1:3425/v1/models");
        let (_, u2) = models_endpoint_url("https://api.openai.com/v1/chat/completions", ByokAiProtocol::Auto).unwrap();
        assert_eq!(u2.as_str(), "https://api.openai.com/v1/models");
        let (_, u3) = models_endpoint_url("https://api.anthropic.com/v1/messages", ByokAiProtocol::Auto).unwrap();
        assert_eq!(u3.as_str(), "https://api.anthropic.com/v1/models");
        let (_, u4) = models_endpoint_url("https://generativelanguage.googleapis.com/v1beta", ByokAiProtocol::Gemini).unwrap();
        assert_eq!(u4.as_str(), "https://generativelanguage.googleapis.com/v1beta/models");

        let openai = parse_model_ids(br#"{"data":[{"id":"auto/deepseek-flash"},{"id":"auto/deepseek-flash"},{"id":"gpt-4o-mini"}]}"#).unwrap();
        assert_eq!(openai, vec!["auto/deepseek-flash", "gpt-4o-mini"]);

        let gemini = parse_model_ids(br#"{"models":[{"name":"models/gemini-2.5-flash"},{"name":"models/gemini-2.5-pro"}]}"#).unwrap();
        assert_eq!(gemini, vec!["gemini-2.5-flash", "gemini-2.5-pro"]);
    }

    #[test]
    fn key_hint_never_contains_the_full_secret() {
        let hint = mask_key_hint("sk-1234567890abcdef");
        assert_eq!(hint, "sk-...cdef");
        assert!(!hint.contains("1234567890"));
        assert_eq!(mask_key_hint("short"), "••••");
    }

    #[test]
    fn request_validation_keeps_roles_and_size_bounded() {
        assert!(valid_request_id("a1b2-c3d4_e5"));
        assert!(!valid_request_id(""));
        assert!(!valid_request_id("bad id"));
        assert!(validate_messages(&[ByokChatMessage {
            role: "user".into(),
            content: "hello".into()
        }])
        .is_ok());
        assert!(validate_messages(&[]).is_err());
        assert!(validate_messages(&[ByokChatMessage {
            role: "tool".into(),
            content: "hello".into()
        }])
        .is_err());
    }

    #[tokio::test]
    async fn cancel_registry_cleans_up_on_cancel_and_drop() {
        let requests = ByokAiRequests::default();
        let mut first = requests.begin("request-1").unwrap();
        assert_eq!(requests.pending_count(), 1);
        assert!(requests.begin("request-1").is_err());
        assert!(requests.cancel("request-1"));
        assert_eq!(requests.pending_count(), 0);
        assert!(!requests.cancel("request-1"));
        tokio::time::timeout(Duration::from_millis(100), first.cancelled())
            .await
            .expect("cancel must wake the waiting stream");
        drop(first);

        let second = requests.begin("request-2").unwrap();
        assert_eq!(requests.pending_count(), 1);
        drop(second);
        assert_eq!(requests.pending_count(), 0);
        assert!(!requests.cancel("request-2"));

        // Early cancellation before begin() must prevent a late-starting stream from running.
        assert!(!requests.cancel("early-request-3"));
        assert_eq!(requests.begin("early-request-3").err(), Some("cancelled"));
        assert_eq!(requests.pending_count(), 0);
    }

    #[test]
    fn utf8_decoder_splits_chunks_without_corrupting_multibyte_text() {
        let bytes = "data: 你好\n\n".as_bytes();
        let split = 8; // inside the three-byte sequence
        let mut pending = bytes[..split].to_vec();
        let first = take_utf8_prefix(&mut pending).unwrap();
        assert_eq!(first, "data: ");
        pending.extend_from_slice(&bytes[split..]);
        let rest = take_utf8_prefix(&mut pending).unwrap();
        assert_eq!(rest, "你好\n\n");
        assert!(pending.is_empty());
    }
}
