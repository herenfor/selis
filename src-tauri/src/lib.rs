mod blocking_cmd;
mod bangumi;
mod book_remote_images;
mod byok_ai;
mod haptics;
mod tts;
mod document_formats;
mod android_app_task;
mod android_app_update;
mod android_image_share;
mod android_reader_system_bars;
mod android_volume_key;
mod reader_keep_screen_on;
mod android_battery;
mod android_lan_network;
mod android_lan_scan;
mod android_uri_bridge;
mod build_info;
mod digest_hex;
mod app_diagnostics;
mod app_update;
#[cfg(target_os = "linux")]
mod linux_webview_recovery;
#[cfg(target_os = "linux")]
mod linux_graphics;
mod external_open;
#[cfg(desktop)]
mod window_state;
#[cfg(test)]
mod build_info_contract;
mod directory_import;
mod import_gate;
mod ipc_bytes;
mod lan_save;
pub(crate) mod native_zip_session;
mod reader_search;
mod reader_viewport_snapshot;
mod selis_protocol;
pub(crate) mod transfer_policy;
mod portable_state_commands;
mod private_shelf;
mod book_catalog;
mod reading_letter;
mod save_file;
mod settings_backup;
mod readest_import;
mod koreader_import;
mod book_export;
// Cloud service remains disconnected until the user confirms a connection.
#[allow(dead_code)]
mod cloud_sync;

macro_rules! configure_invoke_handler {
    ($builder:expr) => {
        $builder.invoke_handler(tauri::generate_handler![
            book_remote_images::book_remote_image,
            book_remote_images::cancel_book_remote_image,
            byok_ai::byok_ai_get_config,
            byok_ai::byok_ai_save_config,
            byok_ai::byok_ai_clear_api_key,
            byok_ai::byok_ai_test_connection,
            byok_ai::byok_ai_list_models,
            byok_ai::byok_ai_stream_chat,
            byok_ai::byok_ai_cancel_chat,
            tts::tts_native_status,
            tts::tts_native_synthesize,
            tts::tts_native_speak,
            tts::tts_native_stop,
            tts::tts_native_queue_start,
            tts::tts_native_queue_control,
            tts::tts_native_queue_wait,
            tts::tts_online_get_config,
            tts::tts_online_save_config,
            tts::tts_online_clear_api_key,
            tts::tts_online_synthesize,
            tts::tts_online_cancel,
            bangumi::bangumi_get_config,
            bangumi::bangumi_save_token,
            bangumi::bangumi_clear_token,
            bangumi::bangumi_verify_token,
            bangumi::bangumi_search_books,
            bangumi::bangumi_get_subject_collection,
            bangumi::bangumi_push_collection,
            app_update::app_update_install_kind,
            cloud_sync::commands::cloud_sync_get_status,
            cloud_sync::commands::cloud_sync_test_connection,
            cloud_sync::commands::cloud_sync_connect,
            cloud_sync::commands::cloud_sync_trigger,
            cloud_sync::commands::cloud_sync_set_context,
            cloud_sync::commands::cloud_sync_cancel,
            cloud_sync::commands::cloud_sync_disconnect,
            cloud_sync::commands::cloud_sync_reset_identity,
            cloud_sync::commands::cloud_sync_devices,
            cloud_sync::commands::cloud_sync_progress_sources,
            cloud_sync::commands::cloud_sync_cloud_books,
            cloud_sync::books::cloud_book_upload_preview,
            cloud_sync::books::cloud_book_upload,
            cloud_sync::books::cloud_book_upload_cancel,
            cloud_sync::books::cloud_book_upload_current,
            cloud_sync::book_download::cloud_book_download_preview,
            cloud_sync::book_download::cloud_book_download_cancel_preview,
            cloud_sync::book_download::cloud_book_download,
            cloud_sync::book_download::cloud_book_download_cancel,
            cloud_sync::book_download::cloud_book_download_current,
            linked_library::linked_library_import_paths,
            linked_library::linked_library_list_records,
            linked_library::linked_library_book_location,
            linked_library::linked_library_import_documents,
            directory_import::commands::directory_import_page_generation,
            directory_import::commands::directory_import_pick,
            directory_import::commands::directory_import_scan,
            directory_import::commands::directory_import_page,
            directory_import::commands::directory_import_start,
            directory_import::commands::directory_import_issues,
            directory_import::commands::directory_import_cancel,
            directory_import::commands::directory_import_dispose,
            directory_import::watch::library_folder_watch_get,
            directory_import::watch::library_folder_watch_configure,
            directory_import::watch::library_folder_watch_scan,
            private_shelf::private_shelf_status,
            private_shelf::private_shelf_setup,
            private_shelf::private_shelf_unlock,
            private_shelf::private_shelf_lock,
            private_shelf::private_shelf_reset,
            private_shelf::operations::private_shelf_library,
            private_shelf::operations::private_shelf_archive_read,
            private_shelf::operations::private_shelf_cover,
            private_shelf::operations::private_shelf_move,
            linked_library::linked_library_cancel_document_import,
            external_open::external_open_peek,
            external_open::external_open_ack,
            android_uri_bridge::android_pick_link_documents,
            android_uri_bridge::android_read_content_uri,
            android_uri_bridge::android_write_text_content_uri,
            android_battery::android_battery_subscribe,
            android_battery::android_battery_unsubscribe,
            android_lan_scan::android_lan_scan_qr,
            android_lan_scan::android_lan_open_app_settings,
            android_app_task::android_move_task_to_back,
            android_app_task::android_app_foreground,
            android_app_update::android_app_update,
            android_image_share::share_image,
            android_image_share::save_image_to_gallery,
        android_reader_system_bars::android_reader_system_bars,
            android_reader_system_bars::android_status_bar_appearance,
            reader_keep_screen_on::reader_set_keep_screen_on,
            android_volume_key::android_volume_key_set_mode,
            haptics::haptics_impact,
            reader_viewport_snapshot::reader_capture_viewport_snapshot,
            reader_viewport_snapshot::reader_release_viewport_snapshot,
            linked_library::linked_library_read_source_raw,
            linked_library::linked_library_read_cover_raw,
            linked_library::pdf_range::pdf_range_open,
            linked_library::pdf_range::pdf_range_read,
            linked_library::pdf_range::pdf_range_close,
            linked_library::linked_library_archive_open,
            linked_library::linked_library_archive_directory,
            linked_library::linked_library_archive_compact_directory,
            linked_library::linked_library_archive_read,
            linked_library::reader_search_batch,
            linked_library::linked_library_archive_close,
            linked_library::linked_library_relink,
            linked_library::linked_library_reveal_source,
            linked_library::linked_library_settings_get,
            linked_library::linked_library_location_plan,
            linked_library::linked_library_location_start,
            linked_library::linked_library_location_cancel,
            linked_library::linked_library_location_recover,
            linked_library::linked_library_settings_set_copy,
            linked_library::linked_library_open_folder,
            linked_library::linked_library_deletable_sources,
            linked_library::linked_library_delete_record,
            linked_library::linked_library_delete_records,
            linked_library::linked_library_update_progress,
            linked_library::linked_library_mark_opened,
            linked_library::linked_library_update_bookmarks,
            linked_library::linked_library_update_notes,
            linked_library::linked_library_replace_records,
            linked_library::linked_library_thumbnail_read,
            linked_library::linked_library_thumbnail_write_raw,
            linked_library::linked_library_thumbnail_delete,
            linked_library::linked_library_get_organization,
            linked_library::linked_library_apply_organization,
            linked_library::linked_library_merge_organization,
            portable_state_commands::portable_state_activate,
            portable_state_commands::portable_state_runtime_status,
            portable_state_commands::portable_state_read,
            portable_state_commands::portable_state_adopt,
            portable_state_commands::portable_state_write,
            portable_state_commands::portable_state_create_annotation,
            portable_state_commands::portable_state_delete_annotation,
            portable_state_commands::portable_state_release,
            portable_state_commands::portable_state_snapshot,
            portable_state_commands::portable_state_merge_state,
            portable_state_commands::portable_state_merge_legacy_records,
            portable_state_commands::portable_state_list_local_visible,
            portable_state_commands::portable_state_set_local_visible,
            portable_state_commands::portable_state_get_organization,
            portable_state_commands::portable_state_apply_organization,
            portable_state_commands::portable_state_merge_organization,
            portable_state_commands::portable_state_reserve_stamps,
            portable_state_commands::portable_state_write_book_review,
            book_catalog::book_catalog_list,
            book_catalog::book_catalog_set_tags,
            book_catalog::book_catalog_set_reading_status,
            book_catalog::book_catalog_refresh_metadata,
            reading_letter::reading_letter_load,
            reading_letter::reading_letter_record_delta,
            reading_letter::reading_letter_mark_finished,
            reading_letter::reading_letter_save_state,
            readest_import::readest_backup_open,
            readest_import::readest_backup_config,
            readest_import::readest_backup_read,
            readest_import::readest_import_targets,
            readest_import::readest_import_commit,
            readest_import::readest_backup_close,
            readest_import::readest_books_stage,
            readest_import::readest_staged_archive_open,
            readest_import::readest_books_release,
            readest_import::readest_library_probe,
            koreader_import::koreader_sidecar_open,
            koreader_import::koreader_sidecar_read,
            koreader_import::koreader_import_target,
            koreader_import::koreader_import_commit,
            koreader_import::koreader_sidecar_close,
            save_file::commands::save_file_pick_export_destination,
            save_file::commands::save_file_export,
            book_export::book_source_export,
            save_file::commands::save_file_prepare_import,
            save_file::commands::save_file_locate_missing_books,
            save_file::commands::save_file_commit_import,
            save_file::commands::save_file_cancel,
            lan_save::commands::lan_save_host,
            lan_save::commands::lan_save_list_addresses,
            lan_save::commands::lan_save_join,
            lan_save::commands::lan_save_send,
            lan_save::commands::lan_save_accept,
            lan_save::commands::lan_save_commit,
            lan_save::commands::lan_save_close,
            lan_save::commands::lan_save_cancel_transfer,
            settings_backup::settings_backup_export,
            settings_backup::settings_backup_inspect,
            settings_backup::settings_backup_import_fonts,
            fonts_import_raw,
            fonts_import_paths,
            fonts_list,
            fonts_read,
            fonts_delete,
            system_fonts::system_fonts_list,
            build_info::app_build_info,
            app_diagnostics::app_diagnostics,
            library_index::ai_index_clear_all,
            library_index::ai_index_replace,
            library_index::ai_index_begin,
            library_index::ai_index_append,
            library_index::ai_index_commit,
            library_index::ai_index_abort,
            library_index::ai_index_status,
            library_index::ai_cache_status,
            library_index::ai_cache_clear,
            library_index::cache_storage_get_status,
            library_index::cache_storage_set_directory,
            library_index::cache_storage_reset_indexes,
            library_index::ai_search,
            library_index::ai_task_acquire_library_index,
            library_index::text_index_task_list,
            library_index::text_index_task_update
        ])
    };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    linux_graphics::prepare();
    let context = tauri::generate_context!();
    let install_kind = app_update::detect(
        &context.config().identifier,
        context.config().product_name.as_deref(),
    );
    let builder = tauri::Builder::default().manage(install_kind);
    #[cfg(desktop)]
    let single_instance = tauri_plugin_single_instance::Builder::new();
    // A Flatpak has its own library. Do not forward its file opens to a deb
    // instance (or vice versa) through the host's shared session bus.
    #[cfg(target_os = "linux")]
    let single_instance = if std::env::var("FLATPAK_ID").ok().as_deref()
        == Some(context.config().identifier.as_str())
    {
        single_instance.dbus_id(format!("{}.Flatpak", context.config().identifier))
    } else {
        single_instance
    };
    #[cfg(desktop)]
    let builder = builder.plugin(
        single_instance
            .callback(|app, args, cwd| {
                #[cfg(target_os = "linux")]
                if linux_graphics::requested(&args)
                    && linux_graphics::compatibility_mode() != "enabled"
                {
                    use tauri_plugin_dialog::DialogExt;
                    // The running host has already initialized WebKit. Never
                    // pretend a second process can change its rendering mode.
                    app.dialog()
                        .message("SeLis is already running. Quit it first, then start Graphics Compatibility Mode. Your saved books and reading progress will be kept.\n\nSeLis 已在运行。请先完全退出，再选择图形兼容模式启动；已保存的书籍和阅读进度会保留。")
                        .title("SeLis")
                        .show(|_| {});
                    return;
                }
                external_open::capture_arguments(
                    app,
                    args.into_iter().map(std::ffi::OsString::from),
                    std::path::Path::new(&cwd),
                );
                if let Some(main_window) = app.get_webview_window("main") {
                    for action in second_instance_activation_steps() {
                        let _ = match action {
                            ExistingWindowActivation::Unminimize => main_window.unminimize(),
                            ExistingWindowActivation::Show => main_window.show(),
                            ExistingWindowActivation::Focus => main_window.set_focus(),
                        };
                    }
                }
            })
            .build(),
    );
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(linux_webview_recovery::init());
    #[cfg(not(target_os = "android"))]
    let builder = builder.manage(external_open::ExternalOpenState::default());
    #[cfg(windows)]
    let builder = if install_kind == app_update::InstallKind::Installer {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };

    #[cfg(desktop)]
    let builder = builder.manage(window_state::WindowSizeState::default());

    let builder = builder
        .manage(MainPage::default())
        .manage(FontWriteState::default())
        .manage(book_remote_images::RemoteImageRequests::default())
        .manage(byok_ai::ByokAiRequests::default())
        .manage(tts::TtsOnlineRequests::default())
        .manage(LinkedLibraryWriteState::default())
        .manage(linked_library::LibraryLocationState::default())
        .manage(linked_library::pdf_range::PdfRanges::default())
        .manage(linked_library::NativeArchiveState::default())
        .manage(linked_library::ManagedImportState::default())
        .manage(directory_import::job::DirectoryImportState::default())
        .manage(portable_state_commands::PortableStateManager::default())
        .manage(private_shelf::PrivateShelfState::default())
        .manage(save_file::SaveFileManager::default())
        .manage(readest_import::ReadestImportState::default())
        .manage(koreader_import::KoreaderImportState::default())
        .manage(lan_save::LanSaveManager::default())
        .manage(cloud_sync::commands::CloudSyncManager::default())
        .manage(cloud_sync::books::CloudBookUploadManager::default())
        .manage(cloud_sync::book_download::CloudBookDownloadManager::default())
        .manage(library_index::LibraryIndexState::default())
        .setup(|app| {
            #[cfg(target_os = "android")]
            {
                // Anonymous TXT/FB2 and libmobi streams also need a writable
                // default. Configure tempfile, not the process environment.
                let temporary = app.path().app_cache_dir()?.join("tmp");
                std::fs::create_dir_all(&temporary)?;
                let _ = tempfile::env::override_temp_dir(&temporary);
            }
            #[cfg(desktop)]
            external_open::capture_arguments(
                app.handle(),
                std::env::args_os(),
                &std::env::current_dir().unwrap_or_default(),
            );
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                use windows::Win32::Foundation::{LPARAM, WPARAM};
                use windows::Win32::UI::WindowsAndMessaging::{
                    SendMessageW, ICON_BIG, ICON_SMALL2, WM_GETICON, WM_SETICON,
                };
                let hwnd = windows::Win32::Foundation::HWND(window.hwnd()?.0);
                // Tao owns the configured small icon for this window's lifetime.
                // Tauri sets only ICON_SMALL; Windows also needs ICON_BIG for the taskbar.
                // Reuse that handle so both slots share the same asset and ownership.
                unsafe {
                    let icon = SendMessageW(
                        hwnd,
                        WM_GETICON,
                        Some(WPARAM(ICON_SMALL2 as usize)),
                        Some(LPARAM(0)),
                    );
                    if icon.0 != 0 {
                        SendMessageW(
                            hwnd,
                            WM_SETICON,
                            Some(WPARAM(ICON_BIG as usize)),
                            Some(LPARAM(icon.0)),
                        );
                    }
                }
            }
            #[cfg(desktop)]
            window_state::restore(app.handle());
            let _ = save_file::cleanup_stale_staging(app.handle());
            let _ = lan_save::cleanup_stale_staging(app.handle());
            let _ = cloud_sync::book_download::cleanup_stale_staging(app.handle());
            app.state::<library_index::LibraryIndexState>()
                .capture_startup_cache_choice(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                let app = webview.app_handle();
                if app.state::<MainPage>().advance() != 0 {
                    close_window_resources(app, Some("main"));
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(external_open::plugin())
        .plugin(android_uri_bridge::plugin())
        .plugin(android_app_task::plugin())
        .plugin(android_app_update::plugin())
        .plugin(android_image_share::plugin())
        .plugin(reader_viewport_snapshot::android::plugin())
        .plugin(android_reader_system_bars::plugin())
        .plugin(reader_keep_screen_on::plugin())
        .plugin(android_volume_key::plugin())
        .plugin(android_battery::plugin())
        .plugin(android_lan_network::plugin())
        .plugin(android_lan_scan::plugin())
        .plugin(cloud_sync::android_plugin())
        .plugin(haptics::plugin())
        .plugin(tts::android_plugin());
    let builder = builder.register_asynchronous_uri_scheme_protocol("selis", selis_protocol::handle);

    configure_invoke_handler!(builder)
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(&event, tauri::RunEvent::Exit) {
                tts::shutdown_on_exit(app);
                #[cfg(desktop)]
                window_state::save_on_exit(app);
                lan_save::shutdown(app);
                cloud_sync::commands::shutdown(app);
                readest_import::shutdown(app);
                koreader_import::shutdown(app);
                app.state::<MainPage>().advance();
                close_window_resources(app, None);
                linked_library::flush_thumbnail_cache(app);
                return;
            }
            #[cfg(desktop)]
            match &event {
                tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }),
                    ..
                }
                | tauri::RunEvent::WebviewEvent {
                    label,
                    event: tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }),
                    ..
                } if label == "main" => directory_import::commands::remember_dropped_directories(app, paths),
                tauri::RunEvent::WindowEvent { label, event, .. } if label == "main" => {
                    window_state::handle_window_event(app, event);
                }
                _ => {}
            }
            if let tauri::RunEvent::WindowEvent {
                event: tauri::WindowEvent::Destroyed,
                label,
                ..
            } = &event
            {
                if label == "main" {
                    app.state::<MainPage>().advance();
                    readest_import::shutdown(app);
                    koreader_import::shutdown(app);
                }
                close_window_resources(app, Some(label));
            }
            #[cfg(mobile)]
            if let tauri::RunEvent::WindowEvent {
                event: tauri::WindowEvent::Suspended,
                ..
            } = &event
            {
                reader_viewport_snapshot::clear();
                lan_save::shutdown(app);
                cloud_sync::commands::shutdown(app);
                readest_import::shutdown(app);
                koreader_import::shutdown(app);
                linked_library::flush_thumbnail_cache_async(app);
            }
        });
}

#[derive(Default)]
struct MainPage(std::sync::atomic::AtomicU64);

impl MainPage {
    fn advance(&self) -> u64 {
        self.0.fetch_add(1, std::sync::atomic::Ordering::AcqRel)
    }

    fn generation(&self) -> u64 {
        self.0.load(std::sync::atomic::Ordering::Acquire)
    }
}

fn close_window_resources(app: &AppHandle, label: Option<&str>) {
    if label.is_none_or(|owner| owner == "main") {
        reader_viewport_snapshot::clear();
        app.state::<directory_import::job::DirectoryImportState>().close_page();
    }
    linked_library::pdf_range::close_window(app, label);
    linked_library::close_native_archives(app, label);
}

#[cfg(desktop)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExistingWindowActivation {
    Unminimize,
    Show,
    Focus,
}

#[cfg(desktop)]
fn second_instance_activation_steps() -> [ExistingWindowActivation; 3] {
    [
        ExistingWindowActivation::Show,
        ExistingWindowActivation::Unminimize,
        ExistingWindowActivation::Focus,
    ]
}

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

fn valid_content_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn app_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|error| format!("无法取得应用数据目录：{error}"))
}

// ---- 用户自定义字体 ----
// 字体文件存应用数据目录：<app_data>/fonts/<id>，索引 <app_data>/fonts.json。

#[derive(Default)]
pub(crate) struct FontWriteState(Mutex<()>);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FontEntry {
    id: String,
    file_name: String,
    family: String,
    size: u64,
    added_at_ms: u64,
}

pub(crate) fn fonts_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_root(app)?.join("fonts"))
}

fn fonts_index_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_root(app)?.join("fonts.json"))
}

pub(crate) fn load_fonts(app: &AppHandle) -> Result<Vec<FontEntry>, String> {
    let p = fonts_index_path(app)?;
    match fs::read_to_string(&p) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("字体索引损坏：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("无法读取字体索引：{e}")),
    }
}

pub(crate) fn save_fonts(app: &AppHandle, entries: &[FontEntry]) -> Result<(), String> {
    let p = fonts_index_path(app)?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建字体目录：{e}"))?;
    }
    let text =
        serde_json::to_string_pretty(entries).map_err(|e| format!("序列化字体索引失败：{e}"))?;
    let tmp = p.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("无法写入字体索引：{e}"))?;
    fs::rename(&tmp, &p).map_err(|e| format!("无法更新字体索引：{e}"))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// HTML 文件选择器上传字体：raw body + 头部元数据。
#[tauri::command]
fn fonts_import_raw(
    app: AppHandle,
    state: State<'_, FontWriteState>,
    request: tauri::ipc::Request<'_>,
) -> Result<FontEntry, String> {
    let id = request
        .headers()
        .get("x-font-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if !valid_content_hash(&id) {
        return Err("font-invalid: 无效的字体指纹".into());
    }
    let bytes = ipc_bytes::decode_request_bytes(
        request.body(),
        None,
        "invalid-request: 字体保存请求必须使用原始二进制",
    )?;
    if bytes.is_empty() {
        return Err("font-empty: 字体内容为空".into());
    }
    let file_name = request
        .headers()
        .get("x-font-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_else(|| "font.ttf".into());
    let family = request
        .headers()
        .get("x-font-family")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_else(|| file_name.clone());
    let dir = fonts_root(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建字体目录：{e}"))?;
    let _guard = state.0.lock().map_err(|_| "storage-error: 字体写入锁已损坏".to_string())?;
    let file_path = dir.join(&id);
    fs::write(&file_path, bytes.as_ref()).map_err(|e| format!("storage-error: 无法保存字体文件：{e}"))?;

    let mut entries = load_fonts(&app)?;
    entries.retain(|e| e.id != id);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let entry = FontEntry {
        id,
        file_name,
        family,
        size: bytes.len() as u64,
        added_at_ms: now,
    };
    entries.push(entry.clone());
    save_fonts(&app, &entries)?;
    Ok(entry)
}

#[tauri::command]
fn fonts_import_paths(
    app: AppHandle,
    state: State<'_, FontWriteState>,
    paths: Vec<String>,
) -> Result<Vec<FontEntry>, String> {
    let dir = fonts_root(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建字体目录：{e}"))?;
    let _guard = state.0.lock().map_err(|_| "字体写入锁已损坏".to_string())?;
    let mut entries = load_fonts(&app)?;
    let mut imported = Vec::new();

    for path_str in paths {
        let p = Path::new(&path_str);
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !["ttf", "otf", "woff", "woff2"].contains(&ext.as_str()) {
            continue;
        }
        let bytes = match fs::read(p) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("无法读取字体文件 {}: {e}", p.display());
                continue;
            }
        };
        if bytes.is_empty() {
            continue;
        }
        let hash = digest_hex::encode(&Sha256::digest(&bytes));
        let file_name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("font.ttf")
            .to_string();
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("CustomFont");
        let family = stem.split_whitespace().collect::<Vec<_>>().join(" ");
        let file_path = dir.join(&hash);
        fs::write(&file_path, bytes.as_slice()).map_err(|e| format!("无法保存字体文件：{e}"))?;

        entries.retain(|e| e.id != hash);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let entry = FontEntry {
            id: hash,
            file_name,
            family,
            size: bytes.len() as u64,
            added_at_ms: now,
        };
        entries.push(entry.clone());
        imported.push(entry);
    }
    save_fonts(&app, &entries)?;
    Ok(imported)
}

#[tauri::command]
fn fonts_list(app: AppHandle) -> Result<Vec<FontEntry>, String> {
    load_fonts(&app)
}

#[tauri::command]
fn fonts_read(app: AppHandle, font_id: String) -> Result<tauri::ipc::Response, String> {
    if !valid_content_hash(&font_id) {
        return Err("无效的字体指纹".into());
    }
    let p = fonts_root(&app)?.join(&font_id);
    fs::read(&p)
        .map(tauri::ipc::Response::new)
        .map_err(|e| format!("无法读取字体：{e}"))
}

#[tauri::command]
fn fonts_delete(
    app: AppHandle,
    state: State<'_, FontWriteState>,
    font_id: String,
) -> Result<(), String> {
    if !valid_content_hash(&font_id) {
        return Err("无效的字体指纹".into());
    }
    let _guard = state.0.lock().map_err(|_| "字体写入锁已损坏".to_string())?;
    let p = fonts_root(&app)?.join(&font_id);
    if p.exists() {
        fs::remove_file(&p).map_err(|e| format!("无法删除字体文件：{e}"))?;
    }
    let mut entries = load_fonts(&app)?;
    let before = entries.len();
    entries.retain(|e| e.id != font_id);
    if entries.len() == before {
        return Err("字体不存在".into());
    }
    save_fonts(&app, &entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_hash_requires_full_sha256_hex() {
        assert!(valid_content_hash(&"a".repeat(64)));
        assert!(valid_content_hash(&"A".repeat(64)));
        assert!(!valid_content_hash(&"a".repeat(63)));
        assert!(!valid_content_hash(&"g".repeat(64)));
    }

    #[cfg(desktop)]
    #[test]
    fn second_instance_shows_and_restores_main_window_before_focusing_it() {
        assert_eq!(
            second_instance_activation_steps(),
            [
                ExistingWindowActivation::Show,
                ExistingWindowActivation::Unminimize,
                ExistingWindowActivation::Focus,
            ]
        );
    }
}
mod library_index;
mod library_organization;
mod linked_library;
mod linked_library_error;
mod portable_state;
mod system_fonts;

use linked_library::LinkedLibraryWriteState;
