//! Platform-agnostic tactile haptics bridge.
//!
//! Currently implemented on Android via `HapticsPlugin` (`View.performHapticFeedback`),
//! which honors the system touch-feedback preference and requires no extra permissions.
//! Desktop builds return `Ok(())` as a no-op; future iOS support (`UIImpactFeedbackGenerator`)
//! can plug directly into this module without changing callers or IPC signatures.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HapticStyle {
    Light,
    Confirm,
    Selection,
}

impl HapticStyle {
    #[cfg(any(target_os = "android", test))]
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Confirm => "confirm",
            Self::Selection => "selection",
        }
    }
}

#[tauri::command]
pub async fn haptics_impact(app: tauri::AppHandle, style: HapticStyle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || android::impact(&app, style))
            .await
            .map_err(|error| format!("haptics_impact worker join failed: {error}"))?
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, style);
        Ok(())
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::HapticStyle;
    use serde::Serialize;
    use tauri::plugin::{Builder as PluginBuilder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime};

    const PLUGIN_NAME: &str = "haptics";
    const PLUGIN_PACKAGE: &str = "dev.herenfor.epubreader";
    const PLUGIN_CLASS: &str = "HapticsPlugin";

    struct HapticsHandle<R: Runtime>(PluginHandle<R>);

    #[derive(Serialize)]
    struct ImpactArgs<'a> {
        style: &'a str,
    }

    pub(crate) fn plugin<R: Runtime>() -> TauriPlugin<R> {
        PluginBuilder::new(PLUGIN_NAME)
            .setup(|app, api| {
                let handle = api.register_android_plugin(PLUGIN_PACKAGE, PLUGIN_CLASS)?;
                app.manage(HapticsHandle(handle));
                Ok(())
            })
            .build()
    }

    pub(crate) fn impact<R: Runtime>(app: &AppHandle<R>, style: HapticStyle) -> Result<(), String> {
        app.state::<HapticsHandle<R>>()
            .0
            .run_mobile_plugin::<serde_json::Value>(
                "impact",
                ImpactArgs {
                    style: style.as_str(),
                },
            )
            .map(|_| ())
            .map_err(|error| format!("haptics_impact failed: {error}"))
    }
}

#[cfg(target_os = "android")]
pub(crate) use android::plugin;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn haptic_style_wire_contract_matches_frontend() {
        for (style, expected) in [
            (HapticStyle::Light, "light"),
            (HapticStyle::Confirm, "confirm"),
            (HapticStyle::Selection, "selection"),
        ] {
            assert_eq!(style.as_str(), expected);
            let encoded = serde_json::to_string(&style).unwrap();
            assert_eq!(encoded, format!("\"{expected}\""));
            let decoded: HapticStyle = serde_json::from_str(&encoded).unwrap();
            assert_eq!(decoded, style);
        }
    }
}
