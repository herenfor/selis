//! Bangumi API v0 (`https://api.bgm.tv`) Tauri commands.
//!
//! Credentials live exclusively in the OS keyring / Android Keystore via
//! `cloud_sync::secrets::SecretScope::Bangumi`.

mod client;
mod config;

pub use client::{
    BangumiBookItem, BangumiSubjectCollectionDto, PushBangumiCollectionInput,
};
pub use config::BangumiConfigDto;

use config::{
    delete_token, load_stored_config, load_token, mask_token_hint, prepare_network,
    save_stored_config, store_token, StoredBangumiConfig, MAX_TOKEN_CHARS,
};
use tauri::AppHandle;

#[tauri::command]
pub async fn bangumi_get_config(app: AppHandle) -> Result<BangumiConfigDto, String> {
    Ok(load_stored_config(&app).await.into_dto())
}

#[tauri::command]
pub async fn bangumi_save_token(app: AppHandle, token: String) -> Result<BangumiConfigDto, String> {
    let trimmed = token.trim().to_string();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_TOKEN_CHARS
        || trimmed.chars().any(char::is_control)
    {
        return Err("invalid-token".to_string());
    }
    prepare_network(&app).await;
    // Verify the PAT live before persisting to the keyring so invalid tokens
    // fail immediately with a clear error.
    let profile = client::fetch_me(&trimmed).await?;
    store_token(&app, trimmed.clone()).await?;
    let stored = StoredBangumiConfig {
        token_hint: Some(mask_token_hint(&trimmed)),
        username: Some(profile.username),
        nickname: Some(profile.nickname),
        avatar_url: profile.avatar_url,
    };
    let dto = stored.clone().into_dto();
    save_stored_config(&app, stored).await?;
    Ok(dto)
}

#[tauri::command]
pub async fn bangumi_clear_token(app: AppHandle) -> Result<BangumiConfigDto, String> {
    let _ = delete_token(&app).await;
    let empty = StoredBangumiConfig::default();
    save_stored_config(&app, empty.clone()).await?;
    Ok(empty.into_dto())
}

#[tauri::command]
pub async fn bangumi_verify_token(app: AppHandle) -> Result<BangumiConfigDto, String> {
    let mut stored = load_stored_config(&app).await;
    if !stored.is_connected() {
        return Err("not-connected".to_string());
    }
    let token = load_token(&app).await?;
    let profile = client::fetch_me(token.as_str()).await?;
    stored.username = Some(profile.username);
    stored.nickname = Some(profile.nickname);
    stored.avatar_url = profile.avatar_url;
    let dto = stored.clone().into_dto();
    save_stored_config(&app, stored).await?;
    Ok(dto)
}

#[tauri::command]
pub async fn bangumi_search_books(
    app: AppHandle,
    keyword: String,
    limit: Option<u8>,
) -> Result<Vec<BangumiBookItem>, String> {
    let stored = load_stored_config(&app).await;
    prepare_network(&app).await;
    let token = if stored.is_connected() {
        load_token(&app).await.ok()
    } else {
        None
    };
    client::search_books(token.as_deref().map(String::as_str), &keyword, limit.unwrap_or(10)).await
}

#[tauri::command]
pub async fn bangumi_get_subject_collection(
    app: AppHandle,
    subject_id: u64,
) -> Result<BangumiSubjectCollectionDto, String> {
    let stored = load_stored_config(&app).await;
    prepare_network(&app).await;
    let token = if stored.is_connected() {
        load_token(&app).await.ok()
    } else {
        None
    };
    client::fetch_subject_collection(
        token.as_deref().map(String::as_str),
        stored.username.as_deref(),
        subject_id,
    )
    .await
}

#[tauri::command]
pub async fn bangumi_push_collection(
    app: AppHandle,
    input: PushBangumiCollectionInput,
) -> Result<(), String> {
    let stored = load_stored_config(&app).await;
    if !stored.is_connected() {
        return Err("not-connected".to_string());
    }
    let token = load_token(&app).await?;
    client::push_collection(token.as_str(), &input).await
}
