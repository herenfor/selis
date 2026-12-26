//! Thin async Tauri command adapters for the device-local linked library.
//!
//! All disk I/O, directory traversal, SQLite access, and write-lock waits are
//! offloaded via `crate::blocking_cmd` so the native UI event loop never blocks.

use super::*;
use crate::blocking_cmd::run_blocking_with_context;

#[tauri::command]
pub async fn linked_library_import_documents(
    app: AppHandle,
    request_id: String,
    documents: Vec<DocumentSelection>,
    on_progress: Channel<ImportProgress>,
    keep_original: Option<bool>,
    relink_hash: Option<String>,
) -> Result<ImportBatchResult, NativeImportError> {
    validate_document_request(&request_id, &documents)?;
    let original = keep_original.unwrap_or(false);
    if relink_hash
        .as_ref()
        .is_some_and(|hash| !original || documents.len() != 1 || !valid_content_hash(hash))
    {
        return Err(NativeImportError::invalid_request("重新连接需要选择一本原书"));
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, request_id, documents, on_progress, original, relink_hash);
        Err(NativeImportError::unsupported_platform())
    }

    #[cfg(target_os = "android")]
    {
        crate::blocking_cmd::run_blocking_cmd(
            move || {
                let job = reserve_import(&app, &request_id)?;
                let task_guard = ImportTaskGuard::new(app.clone(), job);
                send_import_progress(&on_progress, &request_id, "preparing", 0, documents.len());
                if original {
                    run_import_originals(
                        app,
                        request_id,
                        documents,
                        on_progress,
                        task_guard,
                        relink_hash,
                    )
                } else {
                    run_import_documents_blocking(
                        app,
                        request_id,
                        documents,
                        on_progress,
                        task_guard,
                    )
                }
            },
            |error| NativeImportError::internal_error(format!("导入工作线程失败：{error}"), true),
        )
        .await
    }
}

#[tauri::command]
pub async fn linked_library_cancel_document_import(
    app: AppHandle,
    request_id: String,
) -> Result<CancelDocumentImportReply, NativeImportError> {
    if request_id.trim().is_empty() {
        return Err(NativeImportError::invalid_request("requestId 不能为空"));
    }
    let active = app.state::<ManagedImportState>();
    let job = {
        let slot = active
            .0
            .lock()
            .map_err(|_| NativeImportError::internal_error("导入活动槽锁已损坏", false))?;
        slot.as_ref()
            .filter(|job| job.request_id == request_id)
            .cloned()
    };
    let Some(job) = job else {
        return Ok(CancelDocumentImportReply {
            status: "not_running".to_string(),
        });
    };
    let status = match job.gate.cancel() {
        ImportCancelReply::Requested => "requested",
        ImportCancelReply::TooLate => "too_late",
        ImportCancelReply::Finished => "not_running",
    };
    Ok(CancelDocumentImportReply {
        status: status.to_string(),
    })
}

#[tauri::command]
pub async fn linked_library_list_records(
    app: AppHandle,
) -> Result<Vec<LinkedLibraryRecordView>, String> {
    run_blocking_with_context("书库列表工作线程失败", move || list_records_blocking(app)).await
}

#[tauri::command]
pub async fn linked_library_book_location(
    app: AppHandle,
    content_hash: String,
) -> Result<BookLocationInfo, String> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    run_blocking_with_context("读取书籍位置失败", move || {
        let state = app.state::<LinkedLibraryWriteState>();
        let _guard = state.0.lock().map_err(|_| "链接书库写入锁已损坏")?;
        let root = library_root(&app)?;
        let binding = crate::portable_state_commands::with_store_or_legacy(&app, |store| match store {
            Some(store) => load_portable_binding_from_store(store, &root, &content_hash)
                .map_err(|error| error.to_string()),
            None => Ok(load_bindings_at(&root)?.into_iter().find(|b| b.content_hash == content_hash)),
        })?;
        book_location_info(&root, binding)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_import_paths(
    app: AppHandle,
    paths: Vec<String>,
    copy_to_library: Option<bool>,
) -> Result<ImportBatchResult, String> {
    #[cfg(target_os = "android")]
    {
        let _ = (app, paths, copy_to_library);
        return Err("Android 导入必须使用系统文档 URI".into());
    }
    #[cfg(not(target_os = "android"))]
    run_blocking_with_context("书籍导入工作线程失败", move || {
        import_paths_blocking(app, paths, copy_to_library)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_read_source_raw(
    app: AppHandle,
    content_hash: String,
) -> Result<tauri::ipc::Response, LinkedLibraryError> {
    run_blocking_with_context("源 EPUB 读取工作线程失败", move || {
        read_source_raw_blocking(app, content_hash)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_read_cover_raw(
    app: AppHandle,
    content_hash: String,
) -> Result<tauri::ipc::Response, LinkedLibraryError> {
    run_blocking_with_context("封面读取工作线程失败", move || {
        read_cover_raw_blocking(app, content_hash)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_archive_open(
    app: AppHandle,
    window: tauri::Window,
    content_hash: String,
    text_encoding: Option<String>,
) -> Result<ArchiveOpenView, LinkedLibraryError> {
    let owner = PageOwner::new(&app, window.label());
    run_blocking_with_context("原生归档打开工作线程失败", move || {
        archive::archive_open_blocking(app, owner, content_hash, text_encoding)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_archive_directory(
    app: AppHandle,
    window: tauri::Window,
    session_id: String,
    start: usize,
) -> Result<crate::native_zip_session::DirectoryPage, LinkedLibraryError> {
    let owner = window.label().to_string();
    let session = native_archive_session(&app, &owner, &session_id)?;
    run_blocking_with_context("原生归档目录工作线程失败", move || {
        session.directory_page(start).map_err(archive_fault_error)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_archive_compact_directory(
    app: AppHandle,
    window: tauri::Window,
    session_id: String,
) -> Result<tauri::ipc::Response, LinkedLibraryError> {
    let session = native_archive_session(&app, window.label(), &session_id)?;
    run_blocking_with_context("原生归档目录工作线程失败", move || {
        session
            .compact_directory()
            .map(tauri::ipc::Response::new)
            .map_err(archive_fault_error)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_archive_read(
    app: AppHandle,
    window: tauri::Window,
    session_id: String,
    entry_index: usize,
    offset: u64,
) -> Result<tauri::ipc::Response, LinkedLibraryError> {
    let owner = window.label().to_string();
    let session = native_archive_session(&app, &owner, &session_id)?;
    run_blocking_with_context("原生归档读取工作线程失败", move || {
        session
            .read_chunk(entry_index, offset)
            .map(tauri::ipc::Response::new)
            .map_err(archive_fault_error)
    })
    .await
}

#[tauri::command]
pub async fn reader_search_batch(
    app: AppHandle,
    window: tauri::Window,
    session_id: String,
    indices: Vec<usize>,
    phrase: String,
    tokens: Vec<String>,
    request: Option<crate::reader_search::Request>,
) -> Result<Vec<crate::reader_search::Scan>, LinkedLibraryError> {
    let session = native_archive_session(&app, window.label(), &session_id)?;
    run_blocking_with_context("书内搜索线程失败", move || {
        crate::reader_search::batch(&session, &indices, &phrase, &tokens, request)
            .map_err(archive_fault_error)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_archive_close(
    app: AppHandle,
    window: tauri::Window,
    session_id: String,
) -> Result<(), String> {
    let owner = window.label();
    let removed = {
        let state = app.state::<NativeArchiveState>();
        let mut sessions = state
            .0
            .lock()
            .map_err(|_| "原生归档会话表已损坏".to_string())?;
        match sessions.get(&session_id) {
            Some(entry) if entry.owner == owner => sessions.shift_remove(&session_id),
            Some(_) => return Err("原生归档会话不属于当前窗口".to_string()),
            None => None,
        }
    };
    if let Some(entry) = removed {
        entry.session.close();
    }
    Ok(())
}

#[tauri::command]
pub async fn linked_library_relink(
    app: AppHandle,
    content_hash: String,
    source_path: String,
) -> Result<LinkedLibraryRecordView, LinkedLibraryError> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    run_blocking_with_context("重新定位工作线程失败", move || {
        relink_blocking(&app, content_hash, source_path)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_settings_get(
    app: AppHandle,
) -> Result<LibrarySettingsView, LinkedLibraryError> {
    run_blocking_with_context("读取书库设置工作线程失败", move || {
        library_settings_view(&app)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_settings_set_copy(
    app: AppHandle,
    enabled: bool,
) -> Result<LibrarySettingsView, LinkedLibraryError> {
    run_blocking_with_context("保存书库设置工作线程失败", move || {
        set_copy_on_import_blocking(&app, enabled)
    })
    .await
}

/// Opens the library folder itself in File Explorer (created when empty).
#[tauri::command]
pub async fn linked_library_open_folder(app: AppHandle) -> Result<(), LinkedLibraryError> {
    run_blocking_with_context("打开书库文件夹工作线程失败", move || {
        open_library_folder_blocking(&app)
    })
    .await
}

/// Opens File Explorer with the book's file selected (Windows). Read-only:
/// no record, binding or sync state changes.
#[tauri::command]
pub async fn linked_library_reveal_source(
    app: AppHandle,
    content_hash: String,
) -> Result<RevealSourceResult, LinkedLibraryError> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    run_blocking_with_context("文件资源管理器工作线程失败", move || {
        reveal_source_blocking(&app, content_hash)
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn linked_library_update_progress(
    app: AppHandle,
    content_hash: String,
    last_read_at_ms: u64,
    spine_index: usize,
    page: usize,
    progress_pct: u32,
    anchor_index: Option<usize>,
    anchor_ratio: Option<f64>,
    anchor_text_offset: Option<u64>,
    anchor_text_snippet: Option<String>,
    media_anchor: Option<LinkedLibraryMediaAnchor>,
) -> Result<LinkedLibraryRecordView, String> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    if !valid_optional_ratio(anchor_ratio) {
        return Err("阅读锚点比例必须在 0 到 1 之间".into());
    }
    if !valid_optional_anchor_text(anchor_text_offset, &anchor_text_snippet) {
        return Err("阅读文本锚点无效".into());
    }
    if !valid_optional_media_anchor(&media_anchor) {
        return Err("阅读媒体锚点无效".into());
    }
    run_blocking_with_context("更新阅读进度工作线程失败", move || {
        update_progress_blocking(
            &app,
            content_hash,
            last_read_at_ms,
            spine_index,
            page,
            progress_pct,
            anchor_index,
            anchor_ratio,
            anchor_text_offset,
            anchor_text_snippet,
            media_anchor,
        )
    })
    .await
}

#[tauri::command]
pub async fn linked_library_mark_opened(
    app: AppHandle,
    content_hash: String,
) -> Result<LinkedLibraryRecordView, String> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    run_blocking_with_context("更新打开状态工作线程失败", move || {
        mark_opened_blocking(&app, content_hash)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_update_bookmarks(
    app: AppHandle,
    content_hash: String,
    bookmarks: Vec<LinkedLibraryBookmark>,
) -> Result<LinkedLibraryRecordView, String> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    if bookmarks.iter().any(|bookmark| {
        !valid_optional_ratio(bookmark.anchor_ratio)
            || !valid_optional_anchor_text(
                bookmark.anchor_text_offset,
                &bookmark.anchor_text_snippet,
            )
            || !valid_optional_media_anchor(&bookmark.media_anchor)
    }) {
        return Err("书签锚点比例、文本锚点或媒体锚点无效".into());
    }
    run_blocking_with_context("更新书签工作线程失败", move || {
        update_bookmarks_blocking(&app, content_hash, bookmarks)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_update_notes(
    app: AppHandle,
    content_hash: String,
    notes: Vec<LinkedLibraryNote>,
) -> Result<LinkedLibraryRecordView, String> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    let mut ids = HashSet::with_capacity(notes.len());
    if notes
        .iter()
        .any(|note| !valid_note(note) || !ids.insert(note.id.clone()))
    {
        return Err("笔记数据无效或包含重复 ID".into());
    }
    run_blocking_with_context("更新笔记工作线程失败", move || {
        update_notes_blocking(&app, content_hash, notes)
    })
    .await
}

/// Replaces only the portable state after the frontend has completed its
/// explicit archive merge. Bindings remain device-private and untouched.
#[tauri::command]
pub async fn linked_library_replace_records(
    app: AppHandle,
    records: Vec<LinkedLibraryRecord>,
) -> Result<Vec<LinkedLibraryRecordView>, String> {
    run_blocking_with_context("替换书库记录工作线程失败", move || {
        replace_records_blocking(&app, records)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_deletable_sources(
    app: AppHandle,
    content_hashes: Vec<String>,
) -> Result<Vec<String>, String> {
    run_blocking_with_context("检查本地书籍文件失败", move || {
        deletable_sources(&app, &content_hashes)
    }).await
}

#[tauri::command]
pub async fn linked_library_delete_record(
    app: AppHandle,
    content_hash: String,
    delete_source_files: Option<bool>,
) -> Result<Vec<String>, String> {
    linked_library_delete_records(app, vec![content_hash], delete_source_files).await
}

#[tauri::command]
pub async fn linked_library_delete_records(
    app: AppHandle,
    content_hashes: Vec<String>,
    delete_source_files: Option<bool>,
) -> Result<Vec<String>, String> {
    if content_hashes.is_empty() {
        return Ok(Vec::new());
    }
    let sync = crate::cloud_sync::commands::lock_for_local_delete(&app).await
        .map_err(|error| format!("无法暂停本机同步：{:?}", error.code))?;
    run_blocking_with_context("删除书籍任务失败", move || {
        let _sync = sync;
        delete_records(&app, content_hashes, delete_source_files.unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn linked_library_thumbnail_read(
    app: AppHandle,
    content_hash: String,
) -> Result<tauri::ipc::Response, String> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    run_blocking_with_context("读取封面缓存工作线程失败", move || {
        read_thumbnail_blocking(&app, &content_hash)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_thumbnail_write_raw(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let hash = request
        .headers()
        .get("x-content-hash")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if !valid_content_hash(hash) {
        return Err("缺少或无效的 x-content-hash".into());
    }
    let mime = request
        .headers()
        .get("x-thumbnail-mime")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if !matches!(mime, "image/jpeg" | "image/webp") {
        return Err("x-thumbnail-mime 必须是受支持的图片类型".into());
    }
    let bytes = crate::ipc_bytes::decode_request_bytes(
        request.body(),
        Some(MAX_THUMBNAIL_BYTES),
        "缩略图写入必须使用原始二进制",
    )?;
    if bytes.is_empty() || bytes.len() > MAX_THUMBNAIL_BYTES {
        return Err("缩略图大小无效".into());
    }
    let hash = hash.to_owned();
    let mime = mime.to_owned();
    let bytes = bytes.into_owned();
    run_blocking_with_context("写入封面缓存工作线程失败", move || {
        write_thumbnail_blocking(&app, hash, mime, bytes)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_thumbnail_delete(
    app: AppHandle,
    content_hash: String,
) -> Result<(), String> {
    if !valid_content_hash(&content_hash) {
        return Err("无效的书籍内容指纹".into());
    }
    run_blocking_with_context("删除封面缓存工作线程失败", move || {
        delete_thumbnail_blocking(&app, &content_hash)
    })
    .await
}

/// 返回最新完整 portable state：不含 envelope 顶层的 `deviceId`/`counter`（事件
/// stamp 里仍带这些字段）。首次调用会在写锁内初始化本机身份，因此和相邻命令一
/// 样放到阻塞池，避免等待书库写锁或磁盘时卡住调用线程。
#[tauri::command]
pub async fn linked_library_get_organization(
    app: AppHandle,
) -> Result<LibraryOrganization, String> {
    run_blocking_with_context("读取收藏与文件夹任务失败", move || {
        get_organization_state(&app)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_apply_organization(
    app: AppHandle,
    command: OrganizationCommand,
) -> Result<LibraryOrganization, String> {
    // File reads/writes stay off the UI thread, matching the delete commands.
    run_blocking_with_context("保存收藏与文件夹任务失败", move || {
        apply_organization_command(&app, command)
    })
    .await
}

#[tauri::command]
pub async fn linked_library_merge_organization(
    app: AppHandle,
    incoming: LibraryOrganization,
) -> Result<LibraryOrganization, String> {
    run_blocking_with_context("合并收藏与文件夹任务失败", move || {
        merge_organization_command(&app, incoming)
    })
    .await
}
