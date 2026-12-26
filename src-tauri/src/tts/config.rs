//! Persisted online/custom TTS settings and OS credential storage helpers.

use crate::cloud_sync::secrets::{self, SecretScope};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

const CONFIG_FILE: &str = "online_tts_config.json";
const CONFIG_MAX_BYTES: u64 = 64 * 1024;
/// Fixed lowercase UUID required by Android `CloudSyncPlugin.kt` secret storage.
const KEY_SCOPE_ID: &str = "a1a1a1a1-0000-4000-8000-00000000c001";
const MAX_BASE_URL_CHARS: usize = 2048;
const MAX_FIELD_CHARS: usize = 256;
const MAX_API_KEY_CHARS: usize = 4096;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineTtsConfigDto {
    pub base_url: String,
    pub model: String,
    pub voice: String,
    pub response_format: String,
    pub has_api_key: bool,
    pub key_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StoredConfig {
    #[serde(default)]
    pub(super) base_url: String,
    #[serde(default = "default_model")]
    pub(super) model: String,
    #[serde(default = "default_voice")]
    pub(super) voice: String,
    #[serde(default = "default_format")]
    pub(super) response_format: String,
    #[serde(default)]
    pub(super) key_hint: Option<String>,
}

fn default_model() -> String {
    "tts-1".to_string()
}

fn default_voice() -> String {
    "alloy".to_string()
}

fn default_format() -> String {
    "mp3".to_string()
}

impl Default for StoredConfig {
    fn default() -> Self {
        Self {
            base_url: String::new(),
            model: default_model(),
            voice: default_voice(),
            response_format: default_format(),
            key_hint: None,
        }
    }
}

impl StoredConfig {
    pub(super) fn into_dto(self) -> OnlineTtsConfigDto {
        let has_api_key = self
            .key_hint
            .as_deref()
            .is_some_and(|hint| !hint.trim().is_empty());
        OnlineTtsConfigDto {
            base_url: self.base_url,
            model: self.model,
            voice: self.voice,
            response_format: self.response_format,
            has_api_key,
            key_hint: if has_api_key { self.key_hint } else { None },
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveOnlineTtsConfigInput {
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub voice: String,
    #[serde(default)]
    pub response_format: String,
    #[serde(default)]
    pub api_key: Option<String>,
}

fn ip_is_link_local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(addr) => addr.octets()[0] == 169 && addr.octets()[1] == 254,
        IpAddr::V6(addr) => {
            let first = addr.segments()[0];
            (first & 0xffc0) == 0xfe80
                || addr
                    .to_ipv4_mapped()
                    .is_some_and(|v4| ip_is_link_local(IpAddr::V4(v4)))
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

fn host_is_local_network(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower.ends_with(".local") || lower.ends_with(".lan") {
        return true;
    }
    let candidate = host.trim_start_matches('[').trim_end_matches(']');
    candidate
        .parse::<IpAddr>()
        .is_ok_and(|ip| ip.is_loopback() || ip_is_private_lan(ip))
}

pub(super) fn url_is_local_network(url: &Url) -> bool {
    url.host_str().is_some_and(host_is_local_network)
}

/// Public TTS servers require HTTPS; loopback and private LAN relays allow HTTP
/// and keyless access (e.g. local GPT-SoVITS, CosyVoice, Kokoro-FastAPI).
pub(super) fn validate_base_url(base_url: &str) -> Result<Url, &'static str> {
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

/// Normalize OpenAI-compatible speech endpoint URL: accepts `.../v1`, bare host,
/// or a full `.../audio/speech` path.
pub(super) fn speech_endpoint_url(base_url: &str) -> Result<Url, &'static str> {
    let mut url = validate_base_url(base_url)?;
    let path = url.path().trim_end_matches('/').to_string();
    let normalized = if path.ends_with("/audio/speech") {
        path
    } else if path.is_empty() {
        "/v1/audio/speech".to_string()
    } else {
        format!("{path}/audio/speech")
    };
    url.set_path(&normalized);
    Ok(url)
}

pub(super) fn normalize_format(raw: &str) -> Result<String, &'static str> {
    let value = raw.trim().to_ascii_lowercase();
    if value.is_empty() {
        return Ok(default_format());
    }
    match value.as_str() {
        "mp3" | "wav" | "opus" | "aac" | "flac" => Ok(value),
        _ => Err("invalid-config"),
    }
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
    let mut temp =
        tempfile::NamedTempFile::new_in(parent).map_err(|_| "storage-error".to_string())?;
    std::io::Write::write_all(&mut temp, &bytes).map_err(|_| "storage-error".to_string())?;
    temp.persist(&path).map_err(|_| "storage-error".to_string())?;
    Ok(())
}

pub(super) async fn load_stored_config(app: &AppHandle) -> StoredConfig {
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

pub(super) async fn prepare_network_and_load_key(
    app: &AppHandle,
    has_key: bool,
) -> Result<Option<Zeroizing<String>>, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Initialize Android platform TLS verifier even for keyless HTTPS endpoints.
        let ready = secrets::prepare(&app);
        if !has_key {
            return Ok(None);
        }
        if !ready && !secrets::prepare_force(&app) {
            return Err("secret-unavailable".to_string());
        }
        secrets::load_scoped(&app, SecretScope::OnlineTts, KEY_SCOPE_ID)
            .map(Some)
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
        secrets::save_scoped(&app, SecretScope::OnlineTts, KEY_SCOPE_ID, &key)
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
        secrets::delete_scoped(&app, SecretScope::OnlineTts, KEY_SCOPE_ID)
            .map_err(|_| "secret-unavailable".to_string())
    })
    .await
    .map_err(|_| "secret-unavailable".to_string())?
}

pub(super) async fn save_config(
    app: &AppHandle,
    input: SaveOnlineTtsConfigInput,
) -> Result<OnlineTtsConfigDto, String> {
    let existing = load_stored_config(app).await;
    let base_url = input.base_url.trim().to_string();
    if !base_url.is_empty() {
        validate_base_url(&base_url).map_err(str::to_string)?;
    }
    let model = input.model.trim().to_string();
    let voice = input.voice.trim().to_string();
    if model.len() > MAX_FIELD_CHARS
        || voice.len() > MAX_FIELD_CHARS
        || model.chars().any(char::is_control)
        || voice.chars().any(char::is_control)
    {
        return Err("invalid-config".to_string());
    }
    let response_format = normalize_format(&input.response_format).map_err(str::to_string)?;

    let mut key_hint = existing.key_hint;
    if let Some(raw_key) = input.api_key {
        let trimmed = raw_key.trim().to_string();
        if trimmed.len() > MAX_API_KEY_CHARS || trimmed.chars().any(char::is_control) {
            return Err("invalid-config".to_string());
        }
        if !trimmed.is_empty() {
            let hint = mask_key_hint(&trimmed);
            store_api_key(app, trimmed).await?;
            key_hint = Some(hint);
        }
    }

    let next = StoredConfig {
        base_url,
        model: if model.is_empty() {
            default_model()
        } else {
            model
        },
        voice: if voice.is_empty() {
            default_voice()
        } else {
            voice
        },
        response_format,
        key_hint,
    };
    save_stored_config(app, next.clone()).await?;
    Ok(next.into_dto())
}

pub(super) async fn clear_api_key(app: &AppHandle) -> Result<OnlineTtsConfigDto, String> {
    let mut existing = load_stored_config(app).await;
    let _ = delete_api_key(app).await;
    existing.key_hint = None;
    save_stored_config(app, existing.clone()).await?;
    Ok(existing.into_dto())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_openai_speech_endpoint_paths() {
        assert_eq!(
            speech_endpoint_url("https://api.openai.com/v1")
                .unwrap()
                .as_str(),
            "https://api.openai.com/v1/audio/speech"
        );
        assert_eq!(
            speech_endpoint_url("https://api.openai.com/v1/audio/speech")
                .unwrap()
                .as_str(),
            "https://api.openai.com/v1/audio/speech"
        );
        assert_eq!(
            speech_endpoint_url("http://192.168.1.20:8880")
                .unwrap()
                .as_str(),
            "http://192.168.1.20:8880/v1/audio/speech"
        );
        assert_eq!(
            speech_endpoint_url("http://127.0.0.1:8880/v1")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:8880/v1/audio/speech"
        );
    }

    #[test]
    fn rejects_public_http_and_link_local() {
        assert_eq!(
            validate_base_url("http://api.example.com/v1").unwrap_err(),
            "https-required"
        );
        assert_eq!(
            validate_base_url("http://169.254.169.254/latest").unwrap_err(),
            "invalid-config"
        );
    }
}
