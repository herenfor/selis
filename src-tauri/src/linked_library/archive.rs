//! Device-local linked library archive operations.

use super::*;
use super::archive_stamp::{read_receipt, receipt_path, ArchiveStamp};

pub(super) fn kindle_open_error(failure: crate::document_formats::kindle::Failure) -> LinkedLibraryError {
    LinkedLibraryError::new(
        failure.code(),
        format!("MOBI/AZW3：{}", failure.detail()),
    )
}

pub(super) fn archive_fault_error(fault: Fault) -> LinkedLibraryError {
    match fault {
        Fault::Closed => LinkedLibraryError::new("archive-closed", "原生归档会话已关闭"),
        Fault::InvalidRequest => LinkedLibraryError::new("invalid-request", "原生归档请求无效"),
        Fault::InvalidArchive => LinkedLibraryError::new("invalid-archive", "EPUB 归档结构无效"),
        Fault::CorruptEntry => LinkedLibraryError::new("corrupt-entry", "EPUB 资源校验失败"),
        Fault::SourceChanged => LinkedLibraryError::changed("源 EPUB 在读取期间发生了变化；请重新导入或重新定位"),
        Fault::DirectoryTooLarge => LinkedLibraryError::new("archive-too-large", "EPUB 归档目录条目过大"),
        Fault::Io => LinkedLibraryError::new("source-io", "读取源 EPUB 失败"),
    }
}

pub(crate) fn native_archive_session(
    app: &AppHandle,
    owner: &str,
    session_id: &str,
) -> Result<Arc<NativeZipSession>, String> {
    let state = app.state::<NativeArchiveState>();
    let sessions = state
        .0
        .lock()
        .map_err(|_| "storage-error: 原生归档会话表已损坏".to_string())?;
    let entry = sessions
        .get(session_id)
        .ok_or_else(|| "archive-closed: 原生归档会话不存在或已关闭".to_string())?;
    if entry.owner != owner {
        return Err("invalid-request: 原生归档会话不属于当前窗口".to_string());
    }
    Ok(Arc::clone(&entry.session))
}

pub(crate) fn archive_open_blocking(
    app: AppHandle,
    owner: PageOwner,
    content_hash: String,
    text_encoding: Option<String>,
) -> Result<ArchiveOpenView, LinkedLibraryError> {
    let _location_read = library_location::source_lease(&app)?;
    if !valid_content_hash(&content_hash) {
        return Err(LinkedLibraryError::new("invalid-request", "无效的书籍内容指纹"));
    }

    #[cfg(target_os = "android")]
    if let Some((binding, record)) = find_document_binding(&app, &content_hash)? {
        if crate::document_formats::mobi_disabled(&record.file_name) {
            return Err(kindle_open_error(
                crate::document_formats::kindle::Failure::disabled(),
            ));
        }
        let (session, verify_ms, directory_ms) = document_source::document_archive(
            &app, binding.document_uri().unwrap(), &content_hash, &record.file_name, &record.title,
            text_encoding.as_deref(),
        )?;
        // Recheck owner/binding after the blocking read; a removed or relinked
        // record must not publish a late session.
        if !find_document_binding(&app, &content_hash)?.is_some_and(|(current, _)| current == binding) {
            return Err(LinkedLibraryError::changed("原书绑定已变化"));
        }
        return register_archive(&app, owner, session, verify_ms, directory_ms, true);
    }

    let (root, pending) = prepare_library_source_read(&app, &content_hash)?;
    let PendingSourceRead {
        file_name,
        title,
        identity,
        old_snapshot,
        mut file,
    } = pending;
    if crate::document_formats::mobi_disabled(&file_name) {
        return Err(kindle_open_error(
            crate::document_formats::kindle::Failure::disabled(),
        ));
    }
    let verify_started = std::time::Instant::now();
    // Only the default app-owned book directory qualifies. User-controlled
    // paths and custom locations retain whole-source verification.
    let managed_comic = identity.storage_kind == StorageKind::Managed
        && identity.path.starts_with(root.join("books"))
        && matches!(crate::document_formats::extension(&file_name).to_ascii_lowercase().as_str(), "zip" | "cbz");
    let receipt = receipt_path(&root, &content_hash);
    let stamp = if managed_comic { ArchiveStamp::read(&file) } else { None };
    let hit = stamp.as_ref().is_some_and(|stamp| read_receipt(&receipt).as_ref() == Some(stamp));
    let verified_snapshot = if hit {
        snapshot_file(&file)?
    } else {
        let (actual_hash, verified_snapshot) = hash_opened_file(&file)?;
        if !actual_hash.eq_ignore_ascii_case(&content_hash) {
            return Err(LinkedLibraryError::changed("源 EPUB 在打开期间发生了变化；未将旧进度应用到新内容"));
        }
        verified_snapshot
    };
    if stamp.as_ref().is_some_and(|stamp| ArchiveStamp::read(&file).as_ref() != Some(stamp)) {
        return Err(archive_fault_error(Fault::SourceChanged));
    }
    let verify_ms = verify_started.elapsed().as_millis() as u64;
    file.seek(SeekFrom::Start(0))
        .map_err(|error| format!("无法重新定位源 EPUB：{error}"))?;
    let stat_file = file
        .try_clone()
        .map_err(|error| format!("无法复制源 EPUB 句柄：{error}"))?;
    let expected_snapshot = verified_snapshot.clone();
    let guard_stamp = stamp.clone();
    let guard = move || {
        let current = snapshot_file(&stat_file).map_err(|_| Fault::Io)?;
        if current == expected_snapshot && guard_stamp.as_ref().is_none_or(|stamp| ArchiveStamp::read(&stat_file).as_ref() == Some(stamp)) {
            Ok(())
        } else {
            Err(Fault::SourceChanged)
        }
    };

    if crate::document_formats::kindle(&file_name) {
        guard().map_err(archive_fault_error)?;
        let temp_root = kindle_temp_root(&app)?;
        let reading = crate::document_formats::kindle::reading_archive_file(file, &temp_root)
            .map_err(kindle_open_error)?;
        guard().map_err(archive_fault_error)?;
        let directory_started = std::time::Instant::now();
        let session = NativeZipSession::from_verified_reader(reading, guard)
            .map_err(archive_fault_error)?;
        let directory_ms = directory_started.elapsed().as_millis() as u64;
        finalize_library_source_read(&app, &root, &identity, &old_snapshot, &verified_snapshot)?;
        return register_archive(&app, owner, session, verify_ms, directory_ms, false);
    }
    if crate::document_formats::virtual_archive(&file_name) {
        guard().map_err(archive_fault_error)?;
        file = crate::document_formats::reading_archive(file, &file_name, text_encoding.as_deref(), &title)?;
        guard().map_err(archive_fault_error)?;
    }
    let directory_started = std::time::Instant::now();
    let index = stamp.as_ref().map(|_| (receipt.with_extension("zip-index-v1"), hit));
    let session = NativeZipSession::from_verified_file_indexed(file, guard, index).map_err(archive_fault_error)?;
    let directory_ms = directory_started.elapsed().as_millis() as u64;
    let entry_count = session.entry_count;
    finalize_library_source_read(&app, &root, &identity, &old_snapshot, &verified_snapshot)?;

    if !hit {
        if let Some(stamp) = stamp {
            let _ = atomic_write_json(&receipt, &stamp);
        }
    }

    register_archive(&app, owner, session, verify_ms, directory_ms, managed_comic && entry_count >= 2048)
}

pub(crate) fn register_archive<R: tauri::Runtime>(
    app: &AppHandle<R>, owner: PageOwner, session: NativeZipSession,
    verify_ms: u64, directory_ms: u64, compact_directory: bool,
) -> Result<ArchiveOpenView, LinkedLibraryError> {
    let entry_count = session.entry_count;
    let session_id = random_uuid_v4()?;
    let evicted = {
        let state = app.state::<NativeArchiveState>();
        let mut sessions = state
            .0
            .lock()
            .map_err(|_| "原生归档会话表已损坏".to_string())?;
        if !owner.is_current(app) {
            return Err("打开原生归档的窗口已关闭".into());
        }
        insert_session(&mut sessions, session_id.clone(), NativeArchiveSession {
            owner: owner.label, session: Arc::new(session),
        })
    };
    if let Some(entry) = evicted {
        entry.session.close();
    }
    Ok(ArchiveOpenView {
        protocol_version: 1,
        session_id,
        entry_count,
        chunk_bytes: CHUNK_BYTES,
        verify_ms,
        directory_ms,
        compact_directory: compact_directory && entry_count >= 2048,
    })
}

pub(crate) fn close_native_archives<R: tauri::Runtime>(app: &AppHandle<R>, owner: Option<&str>) {
    let removed = {
        let state = app.state::<NativeArchiveState>();
        let mut sessions = state.0.lock().unwrap_or_else(|e| e.into_inner());
        sessions
            .extract_if(.., |_, entry| owner.is_none_or(|label| entry.owner == label))
            .collect::<Vec<_>>()
    };
    for (_, entry) in removed {
        entry.session.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archive_cap_closes_oldest_and_reload_rejects_late_open() {
        let app = tauri::test::mock_app();
        app.manage(crate::MainPage::default());
        app.manage(NativeArchiveState::default());
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let page = || PageOwner::new(app.handle(), window.label());
        let zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new())).finish().unwrap();
        let open = |page| {
            let session = NativeZipSession::from_verified_reader(zip.clone(), || Ok(())).unwrap();
            register_archive(app.handle(), page, session, 0, 0, false)
        };
        let first = open(page()).unwrap().session_id;
        let state = app.state::<NativeArchiveState>();
        let retained = state.0.lock().unwrap()[&first].session.clone();
        for _ in 0..MAX_OPEN_SESSIONS {
            open(page()).unwrap();
        }
        assert_eq!(state.0.lock().unwrap().len(), MAX_OPEN_SESSIONS);
        assert!(!state.0.lock().unwrap().contains_key(&first));
        assert!(matches!(retained.directory_page(0), Err(Fault::Closed)));
        let stale = page();
        app.state::<crate::MainPage>().advance();
        close_native_archives(app.handle(), Some("main"));
        assert!(open(stale).is_err());
        assert!(state.0.lock().unwrap().is_empty());
    }
}
