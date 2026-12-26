//! Persisted Bangumi account profile and OS credential storage helpers.
//!
//! Only non-sensitive display metadata (`tokenHint`, `username`, `nickname`,
//! `avatarUrl`) lives in `bangumi_config.json`; the Personal Access Token is
//! stored strictly inside the platform credential vault (`SecretScope::Bangumi`).

use crate::cloud_sync::secrets::{self, SecretScope};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

const CONFIG_FILE: &str = "bangumi_config.json";
const CONFIG_MAX_BYTES: u64 = 64 * 1024;
// Strict canonical lowercase UUID required by Android CloudSyncPlugin Keystore bridge.
const TOKEN_SCOPE_ID: &str = "a1a1a1a1-0000-4000-8000-00000000d001";
pub(super) const MAX_TOKEN_CHARS: usize = 512;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BangumiConfigDto {
    pub connected: bool,
    pub token_hint: Option<String>,
    pub username: Option<String>,
    pub nickname: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StoredBangumiConfig {
    #[serde(default)]
    pub(super) token_hint: Option<String>,
    #[serde(default)]
    pub(super) username: Option<String>,
    #[serde(default)]
    pub(super) nickname: Option<String>,
    #[serde(default)]
    pub(super) avatar_url: Option<String>,
}

impl StoredBangumiConfig {
    pub(super) fn is_connected(&self) -> bool {
        self.token_hint
            .as_deref()
            .is_some_and(|hint| !hint.trim().is_empty())
            && self
                .username
                .as_deref()
                .is_some_and(|name| !name.trim().is_empty())
    }

    pub(super) fn into_dto(self) -> BangumiConfigDto {
        let connected = self.is_connected();
        BangumiConfigDto {
            connected,
            token_hint: if connected { self.token_hint } else { None },
            username: if connected { self.username } else { None },
            nickname: if connected { self.nickname } else { None },
            avatar_url: if connected { self.avatar_url } else { None },
        }
    }
}

fn config_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|root| root.join(CONFIG_FILE))
        .map_err(|_| "storage-error".to_string())
}

fn read_stored_config(app: &AppHandle) -> StoredBangumiConfig {
    let Ok(path) = config_path(app) else {
        return StoredBangumiConfig::default();
    };
    let Ok(metadata) = std::fs::metadata(&path) else {
        return StoredBangumiConfig::default();
    };
    if !metadata.is_file() || metadata.len() > CONFIG_MAX_BYTES {
        return StoredBangumiConfig::default();
    }
    std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<StoredBangumiConfig>(&bytes).ok())
        .unwrap_or_default()
}

fn write_stored_config(app: &AppHandle, config: &StoredBangumiConfig) -> Result<(), String> {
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

pub(super) async fn load_stored_config(app: &AppHandle) -> StoredBangumiConfig {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || read_stored_config(&app))
        .await
        .unwrap_or_default()
}

pub(super) async fn save_stored_config(
    app: &AppHandle,
    config: StoredBangumiConfig,
) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || write_stored_config(&app, &config))
        .await
        .map_err(|_| "storage-error".to_string())?
}

pub(super) fn mask_token_hint(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() < 9 {
        return "••••".to_string();
    }
    let prefix: String = chars[..4].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}...{suffix}")
}

/// Ensure platform TLS verifier (Android `rustls-platform-verifier`) is initialized
/// before any outbound HTTPS request, even unauthenticated book search.
pub(super) async fn prepare_network(app: &AppHandle) {
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let _ = secrets::prepare(&app);
    })
    .await;
}

pub(super) async fn load_token(app: &AppHandle) -> Result<Zeroizing<String>, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !secrets::prepare_force(&app) {
            return Err("secret-unavailable".to_string());
        }
        secrets::load_scoped(&app, SecretScope::Bangumi, TOKEN_SCOPE_ID)
            .map_err(|_| "secret-unavailable".to_string())
    })
    .await
    .map_err(|_| "secret-unavailable".to_string())?
}

pub(super) async fn store_token(app: &AppHandle, token: String) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !secrets::prepare_force(&app) {
            return Err("secret-unavailable".to_string());
        }
        secrets::save_scoped(&app, SecretScope::Bangumi, TOKEN_SCOPE_ID, &token)
            .map_err(|_| "secret-unavailable".to_string())
    })
    .await
    .map_err(|_| "secret-unavailable".to_string())?
}

pub(super) async fn delete_token(app: &AppHandle) -> Result<(), String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !secrets::prepare_force(&app) {
            return Err("secret-unavailable".to_string());
        }
        secrets::delete_scoped(&app, SecretScope::Bangumi, TOKEN_SCOPE_ID)
            .map_err(|_| "secret-unavailable".to_string())
    })
    .await
    .map_err(|_| "secret-unavailable".to_string())?
}
