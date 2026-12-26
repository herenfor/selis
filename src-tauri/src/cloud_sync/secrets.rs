//! Native credential backend. No filesystem plaintext fallback in the product.
use super::model::{Failure, FailureCode, Result};
use zeroize::Zeroizing;

/// Which feature owns a credential. Platform stores keep scopes separate so
/// a WebDAV password and a BYOK AI key can never overwrite each other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SecretScope {
    WebDav,
    ByokAi,
    OnlineTts,
    Bangumi,
}

impl SecretScope {
    /// Human-readable namespace used in platform credential labels.
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::WebDav => "WebDAV",
            Self::ByokAi => "BYOK AI",
            Self::OnlineTts => "Online TTS",
            Self::Bangumi => "Bangumi",
        }
    }

    /// Linux Secret Service `service` attribute value.
    #[cfg(target_os = "linux")]
    pub(crate) fn service(self) -> &'static str {
        match self {
            Self::WebDav => "EPUBReader-WebDAV",
            Self::ByokAi => "EPUBReader-ByokAI",
            Self::OnlineTts => "EPUBReader-OnlineTTS",
            Self::Bangumi => "EPUBReader-Bangumi",
        }
    }
}

/// Whether this process can store credentials and reach a WebDAV server.
/// Android answers true only after `prepare` has found the Keystore and set
/// up the platform certificate verifier; before that nothing may connect.
pub fn available() -> bool {
    #[cfg(target_os = "android")]
    {
        android::ready()
    }
    #[cfg(windows)]
    {
        true
    }
    #[cfg(target_os = "linux")]
    {
        linux::available()
    }
    #[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
    {
        false
    }
}

/// One-time platform setup before any credential use or network request.
/// Blocking (Android calls into Kotlin, Linux probes the session D-Bus); run it
/// on a worker thread.
pub fn prepare(app: &tauri::AppHandle) -> bool {
    prepare_with_retry(app, false)
}

/// Explicit user action may retry a previously unavailable Linux keyring
/// immediately instead of waiting for the status probe cooldown.
pub fn prepare_force(app: &tauri::AppHandle) -> bool {
    prepare_with_retry(app, true)
}

fn prepare_with_retry(app: &tauri::AppHandle, force: bool) -> bool {
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        linux::prepare(force)
    }
    #[cfg(target_os = "android")]
    {
        let _ = force;
        android::prepare(app)
    }
    #[cfg(windows)]
    {
        let _ = (app, force);
        true
    }
    #[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
    {
        let _ = (app, force);
        false
    }
}

pub fn save(app: &tauri::AppHandle, connection_id: &str, password: &str) -> Result<()> {
    save_scoped(app, SecretScope::WebDav, connection_id, password)
}

pub fn save_scoped(
    app: &tauri::AppHandle,
    scope: SecretScope,
    connection_id: &str,
    password: &str,
) -> Result<()> {
    #[cfg(windows)]
    {
        windows::save_scoped(&app.config().identifier, scope, connection_id, password)
    }
    #[cfg(target_os = "android")]
    {
        let _ = scope;
        android::save(app, connection_id, password)
    }
    #[cfg(target_os = "linux")]
    {
        linux::save_scoped(app, scope, connection_id, password)
    }
    #[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
    {
        let _ = (app, scope, connection_id, password);
        Err(Failure::new(FailureCode::NativeBridgeUnavailable))
    }
}

pub fn load(app: &tauri::AppHandle, connection_id: &str) -> Result<Zeroizing<String>> {
    load_scoped(app, SecretScope::WebDav, connection_id)
}

pub fn load_scoped(
    app: &tauri::AppHandle,
    scope: SecretScope,
    connection_id: &str,
) -> Result<Zeroizing<String>> {
    #[cfg(windows)]
    {
        windows::load_scoped(&app.config().identifier, scope, connection_id)
            .map(|secret| Zeroizing::new(secret))
    }
    #[cfg(target_os = "android")]
    {
        let _ = scope;
        android::load(app, connection_id).map(Zeroizing::new)
    }
    #[cfg(target_os = "linux")]
    {
        linux::load_scoped(app, scope, connection_id)
    }
    #[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
    {
        let _ = (app, scope, connection_id);
        Err(Failure::new(FailureCode::NativeBridgeUnavailable))
    }
}

pub fn delete(app: &tauri::AppHandle, connection_id: &str) -> Result<()> {
    delete_scoped(app, SecretScope::WebDav, connection_id)
}

pub fn delete_scoped(
    app: &tauri::AppHandle,
    scope: SecretScope,
    connection_id: &str,
) -> Result<()> {
    #[cfg(windows)]
    {
        windows::delete_scoped(&app.config().identifier, scope, connection_id)
    }
    #[cfg(target_os = "android")]
    {
        let _ = scope;
        android::delete(app, connection_id)
    }
    #[cfg(target_os = "linux")]
    {
        linux::delete_scoped(app, scope, connection_id)
    }
    #[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
    {
        let _ = (app, scope, connection_id);
        Err(Failure::new(FailureCode::NativeBridgeUnavailable))
    }
}

#[cfg(windows)]
mod windows;

#[cfg(all(windows, test))]
pub(crate) fn test_load_by_identifier(
    identifier: &str,
    connection_id: &str,
) -> Result<Zeroizing<String>> {
    windows::load(identifier, connection_id).map(Zeroizing::new)
}

#[cfg(target_os = "android")]
mod android;

#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "android")]
pub(crate) use android::plugin;
