//! Persisted BYOK AI settings and OS credential storage helpers.

use crate::cloud_sync::secrets::{self, SecretScope};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

use super::protocol::{protocol_endpoint_url, url_is_local_network, ByokAiProtocol, ResolvedProtocol};

const CONFIG_FILE: &str = "byok_ai_config.json";
const CONFIG_MAX_BYTES: u64 = 64 * 1024;
const KEY_SCOPE_ID: &str = "a1a1a1a1-0000-4000-8000-00000000b001";
pub(super) const MAX_BASE_URL_CHARS: usize = 2048;
pub(super) const MAX_MODEL_CHARS: usize = 256;
pub(super) const MAX_API_KEY_CHARS: usize = 4096;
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
pub(super) struct StoredConfig {
    #[serde(default)]
    pub(super) enabled: bool,
    #[serde(default)]
    pub(super) protocol: ByokAiProtocol,
    #[serde(default)]
    pub(super) base_url: String,
    #[serde(default)]
    pub(super) model: String,
    #[serde(default)]
    pub(super) reasoning_effort: Option<String>,
    #[serde(default)]
    pub(super) key_hint: Option<String>,
}

impl StoredConfig {
    pub(super) fn into_dto(self) -> ByokAiConfigDto {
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

pub(super) async fn load_stored_config(app: &AppHandle) -> StoredConfig {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || read_stored_config(&app))
        .await
        .unwrap_or_default()
}

pub(super) async fn save_stored_config(app: &AppHandle, config: StoredConfig) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || write_stored_config(&app, &config))
        .await
        .map_err(|_| "storage-error".to_string())?
}


pub(super) fn normalize_reasoning_effort(raw: Option<String>) -> Result<Option<String>, &'static str> {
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


pub(super) fn mask_key_hint(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() < 9 {
        return "••••".to_string();
    }
    let prefix: String = chars[..3].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}...{suffix}")
}


pub(super) async fn load_api_key(app: &AppHandle) -> Result<Zeroizing<String>, String> {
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

pub(super) async fn store_api_key(app: &AppHandle, key: String) -> Result<(), String> {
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

pub(super) async fn delete_api_key(app: &AppHandle) -> Result<(), String> {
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


pub(super) fn ready_request_settings(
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
    pub(super) fn has_key(&self) -> bool {
        self.key_hint.as_deref().is_some_and(|hint| !hint.trim().is_empty())
    }
}

