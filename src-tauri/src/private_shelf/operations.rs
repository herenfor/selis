//! The private shelf uses the same causal repository and bounded ZIP reader
//! as the public shelf, with no route into the public app managers.
use super::{recover_shelf_move, run, source_files, PrivateShelfStatus, ShelfError};
use crate::{
    library_organization::OrganizationCommand,
    linked_library::{self, DeviceBinding},
    native_zip_session::{Fault, NativeZipSession, CHUNK_BYTES},
    portable_state::{
        AdoptSelection, BookReviewValue, BookmarkValue, EntityRef, NoteValue, PortableError,
        PortableResult, PortableStore, ProgressValue, ReleaseTarget, WriteIntent,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::File,
    io::{Seek, SeekFrom},
    path::Path,
    sync::atomic::Ordering,
    time::Instant,
};
use tauri::{Manager, WebviewWindow};

pub(super) struct Session {
    pub(super) id: String,
    pub(super) epoch: u64,
    pub(super) store: PortableStore,
    archives: HashMap<String, NativeZipSession>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockReply {
    pub(super) status: PrivateShelfStatus,
    pub(super) session_id: String,
}

impl Session {
    pub(super) fn new(store: PortableStore) -> Result<Self, ShelfError> {
        Ok(Self {
            id: new_id()?,
            epoch: 0,
            store,
            archives: HashMap::new(),
        })
    }

    fn owns(&self, session_id: &str, epoch: u64) -> bool {
        self.epoch == epoch && self.id == session_id
    }

    fn archive(&self, archive_id: &str) -> Result<&NativeZipSession, ShelfError> {
        self.archives
            .get(archive_id)
            .ok_or_else(|| ShelfError::new("archive-closed", "隐私书架的归档会话已关闭"))
    }
}

fn new_id() -> Result<String, ShelfError> {
    crate::portable_state::random_uuid_v4().map_err(ShelfError::storage)
}

pub(super) fn locked() -> ShelfError {
    ShelfError::new("locked", "隐私书架已锁定或会话已失效")
}

fn archive_error(fault: Fault) -> ShelfError {
    ShelfError::new("archive-error", format!("隐私书籍归档读取失败：{fault:?}"))
}

fn kindle_error(failure: crate::document_formats::kindle::Failure) -> ShelfError {
    ShelfError::new(
        failure.code(),
        format!("MOBI/AZW3：{}", failure.detail()),
    )
}

fn encode<T: Serialize>(value: T) -> Result<Value, ShelfError> {
    serde_json::to_value(value).map_err(ShelfError::storage)
}

fn repository<T: Serialize>(
    value: crate::portable_state::PortableResult<T>,
) -> Result<Value, ShelfError> {
    encode(value.map_err(|err| ShelfError::new(err.code, err.message))?)
}

/// Blocking callers can reuse the unlocked repository without selecting a
/// private data path themselves. The epoch also observes a pending lock.
pub(crate) fn with_import_store<T>(
    window: &WebviewWindow,
    session_id: &str,
    work: impl FnOnce(&mut PortableStore, &dyn Fn() -> bool) -> crate::portable_state::PortableResult<T>,
) -> crate::portable_state::PortableResult<T> {
    let locked = || PortableError {
        code: "locked".into(),
        message: "隐私书架已锁定或会话失效".into(),
        legacy_fallback_allowed: None,
    };
    if window.label() != "main" {
        return Err(locked());
    }
    let state = window.state::<super::PrivateShelfState>();
    let epoch = state.lock_epoch.load(Ordering::Acquire);
    let mut shelf = state.shelf.lock().map_err(|_| locked())?;
    let session = shelf
        .unlocked
        .as_mut()
        .filter(|s| s.owns(session_id, epoch))
        .ok_or_else(locked)?;
    let current = || state.lock_epoch.load(Ordering::Acquire) == epoch;
    if !current() {
        return Err(locked());
    }
    work(&mut session.store, &current)
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LibraryOperation {
    List,
    Import {
        source: ImportSource,
    },
    Delete {
        book_hash: String,
    },
    Organize {
        command: OrganizationCommand,
    },
    Read {
        book_hash: String,
    },
    Adopt {
        read_id: String,
        entity: EntityRef,
        selection: AdoptSelection,
    },
    WriteProgress {
        basis_id: String,
        intent: WriteIntent,
        value: ProgressValue,
        updated_at_ms: u64,
    },
    CreateBookmark {
        book_hash: String,
        id: String,
        value: BookmarkValue,
        updated_at_ms: u64,
    },
    WriteBookmark {
        basis_id: String,
        intent: WriteIntent,
        value: BookmarkValue,
        updated_at_ms: u64,
    },
    DeleteBookmark {
        book_hash: String,
        id: String,
    },
    CreateNote {
        book_hash: String,
        id: String,
        value: NoteValue,
        updated_at_ms: u64,
    },
    WriteNote {
        basis_id: String,
        intent: WriteIntent,
        value: NoteValue,
        updated_at_ms: u64,
    },
    DeleteNote {
        book_hash: String,
        id: String,
    },
    WriteBookReview {
        book_hash: String,
        review: Option<BookReviewValue>,
    },
    ReleaseBasis {
        basis_id: String,
    },
    ReleaseRead {
        read_id: String,
    },
    ReleaseBook {
        book_hash: String,
    },
    ArchiveOpen {
        book_hash: String,
        text_encoding: Option<String>,
    },
    ArchiveDirectory {
        archive_id: String,
        start: usize,
    },
    ArchiveClose {
        archive_id: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ImportSource {
    Path { path: String },
    Document { uri: String },
}

fn import_book(
    store: &mut PortableStore,
    source: ImportSource,
    root: &Path,
    window: &WebviewWindow,
    current: &dyn Fn() -> bool,
) -> Result<Value, ShelfError> {
    #[cfg(not(target_os = "android"))]
    let _ = window;
    #[cfg(target_os = "android")]
    let _staging;
    let (path, file_name, hash, before) = match source {
        ImportSource::Path { path } => {
            #[cfg(not(target_os = "android"))]
            {
                let path = linked_library::canonical_epub_path(&path)
                    .map_err(ShelfError::from_coded_message)?;
                let metadata = root
                    .join(super::METADATA)
                    .canonicalize()
                    .map_err(ShelfError::storage)?;
                if path.starts_with(metadata) {
                    return Err(ShelfError::new(
                        "private-source-inside-dir",
                        "请选择隐私资料目录以外的原书",
                    ));
                }
                let file_name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .ok_or_else(|| ShelfError::new("invalid-source", "无法取得文件名"))?
                    .to_owned();
                let (hash, before) =
                    linked_library::hash_file(&path).map_err(ShelfError::storage)?;
                (path, file_name, hash, before)
            }
            #[cfg(target_os = "android")]
            {
                let _ = path;
                return Err(ShelfError::new("invalid-source", "请通过系统选择器导入"));
            }
        }
        ImportSource::Document { uri } => {
            #[cfg(target_os = "android")]
            {
                let mut reader =
                    crate::android_uri_bridge::open_content_uri(window.app_handle(), &uri)
                        .map_err(ShelfError::storage)?;
                let file_name = reader
                    .display_name()
                    .ok_or_else(|| ShelfError::new("invalid-source", "无法取得文件名"))?
                    .to_owned();
                let sources = root.join(super::SOURCES);
                std::fs::create_dir_all(&sources).map_err(ShelfError::storage)?;
                // The temporary directory owns partial bytes. It is separate
                // from both databases and is removed on failure or cancellation.
                let temporary = tempfile::tempdir_in(&sources).map_err(ShelfError::storage)?;
                let path = temporary.path().join("incoming.part");
                let file = linked_library::stream_restricted_reader_to_staging(
                    &mut reader,
                    &path,
                    &|| !current(),
                )
                .map_err(|_| {
                    if current() {
                        ShelfError::new("import-failed", "无法读取所选文件")
                    } else {
                        locked()
                    }
                })?;
                _staging = temporary;
                let before = linked_library::snapshot(&path).map_err(ShelfError::storage)?;
                (path, file_name, file.content_hash, before)
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = uri;
                return Err(ShelfError::new("invalid-source", "请传入本机文件路径"));
            }
        }
    };
    if crate::document_formats::pdf(&file_name) {
        return Err(ShelfError::new("private-pdf-unsupported", "PDF 请导入普通书架阅读"));
    }
    let meta = linked_library::epub_meta::inspect_book(&path, &file_name)
        .map_err(ShelfError::from_coded_message)?;
    if linked_library::snapshot(&path).map_err(ShelfError::storage)? != before {
        return Err(ShelfError::new("source-changed", "源书在导入时发生了变化"));
    }
    if !current() {
        return Err(locked());
    }
    #[cfg(target_os = "android")]
    if let Some(raw) = store.binding_raw(&hash).map_err(ShelfError::storage)? {
        let mut binding: DeviceBinding = serde_json::from_str(&raw).map_err(ShelfError::storage)?;
        let library_root =
            linked_library::library_root(window.app_handle()).map_err(ShelfError::storage)?;
        if binding.document_uri().is_some()
            || linked_library::verify_binding_for_list_refresh(&mut binding, &library_root)
                .is_ok_and(|source| source.available)
        {
            return Ok(json!({ "bookHash": hash, "duplicate": true }));
        }
    }
    #[cfg(target_os = "android")]
    {
        let library_root = linked_library::library_root(window.app_handle()).map_err(ShelfError::storage)?;
        let target = linked_library::private_copy_path(&library_root, &hash).map_err(ShelfError::storage)?;
        let created = if target.exists() {
            let (actual, _) = linked_library::hash_file(&target).map_err(ShelfError::storage)?;
            if actual != hash {
                return Err(ShelfError::new(
                    "conflict",
                    "已有私密书籍副本的内容不一致",
                ));
            }
            false
        } else {
            std::fs::rename(&path, &target).map_err(ShelfError::storage)?;
            true
        };
        let result = publish_import(store, &target, file_name, hash, &meta, current);
        if result.is_err() && created {
            std::fs::remove_file(target).map_err(ShelfError::storage)?;
        }
        return result;
    }
    #[cfg(not(target_os = "android"))]
    publish_import(store, &path, file_name, hash, &meta, current)
}

fn publish_import(
    store: &mut PortableStore,
    path: &Path,
    file_name: String,
    hash: String,
    meta: &linked_library::ImportedMetadata,
    current: &dyn Fn() -> bool,
) -> Result<Value, ShelfError> {
    let snapshot = linked_library::snapshot(path).map_err(ShelfError::storage)?;
    let binding = linked_library::make_binding(hash.clone(), path, snapshot, meta);
    let record = linked_library::make_managed_record(hash.clone(), file_name, meta);
    let duplicate = store
        .binding_raw(&hash)
        .map_err(ShelfError::storage)?
        .is_some();
    if !current() {
        return Err(locked());
    }
    store
        .publish_linked_imports(
            vec![encode(record)?],
            vec![(
                hash.clone(),
                serde_json::to_string(&binding).map_err(ShelfError::storage)?,
            )],
            vec![hash.clone()],
            if duplicate {
                Vec::new()
            } else {
                vec![hash.clone()]
            },
            &[(hash.clone(), meta.rich_meta.clone())],
        )
        .map_err(ShelfError::storage)?;
    Ok(json!({ "bookHash": hash, "duplicate": duplicate }))
}

fn delete_book(
    store: &mut PortableStore,
    root: &Path,
    book_hash: &str,
    public: impl Fn() -> Result<Vec<DeviceBinding>, String>,
) -> PortableResult<()> {
    if let Some(raw) = store.binding_raw(book_hash)? {
        let binding: DeviceBinding = serde_json::from_str(&raw)
            .map_err(|error| PortableError::storage_error(error.to_string()))?;
        if binding.content_hash != book_hash {
            return Err(PortableError::invalid_data("原书绑定与书籍身份不一致"));
        }
        if binding.document_uri().is_none() {
            let path = binding.local_file(root).map_err(PortableError::storage_error)?;
            let sources = super::sources_directory(root).map_err(PortableError::storage_error)?;
            if binding.is_managed_library_copy() {
                let public = public().map_err(PortableError::storage_error)?;
                source_files::remove_public_copy(root, &path, book_hash, &public)
                    .map_err(PortableError::storage_error)?;
            } else if path.parent() == Some(sources.as_path()) {
                source_files::remove_file(&path)
                    .map_err(|error| PortableError::storage_error(error.to_string()))?;
            }
        }
    }
    store.hide_linked_record(book_hash)
}

fn open_archive(
    session: &mut Session,
    library_root: &Path,
    hash: &str,
    encoding: Option<&str>,
    current: &dyn Fn() -> bool,
    app: Option<&tauri::AppHandle>,
) -> Result<Value, ShelfError> {
    let raw = session
        .store
        .binding_raw(hash)
        .map_err(ShelfError::storage)?
        .ok_or_else(|| ShelfError::new("missing-source", "隐私书架没有此书的本机来源"))?;
    let binding: DeviceBinding = serde_json::from_str(&raw).map_err(ShelfError::storage)?;
    #[cfg(target_os = "android")]
    if let (Some(app), Some(uri)) = (app, binding.document_uri()) {
        let (read_id, book) = session.store.read(hash).map_err(ShelfError::storage)?;
        session.store.release(ReleaseTarget::ReadId(read_id)).map_err(ShelfError::storage)?;
        let book = book.ok_or_else(|| ShelfError::new("missing-source", "隐私书架中没有这本书"))?;
        let (archive, verify_ms, directory_ms) = linked_library::document_source::document_archive(
            app, uri, hash, &book.metadata.value.file_name, &book.metadata.value.title, encoding,
        ).map_err(|error| ShelfError::new(error.code, error.message))?;
        if !current() { return Err(locked()); }
        let id = new_id()?;
        let entry_count = archive.entry_count;
        session.archives.insert(id.clone(), archive);
        return Ok(json!({
            "protocolVersion": 1, "sessionId": id, "entryCount": entry_count, "chunkBytes": CHUNK_BYTES,
            "verifyMs": verify_ms, "directoryMs": directory_ms
        }));
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
    let source = binding
        .local_file(library_root)
        .map_err(|error| ShelfError::new("missing-source", error))?;
    let start = Instant::now();
    let mut file = File::open(source).map_err(ShelfError::storage)?;
    let (actual_hash, snapshot) =
        linked_library::hash_opened_file(&file).map_err(ShelfError::storage)?;
    if actual_hash != hash {
        return Err(ShelfError::new("source-changed", "私密原书内容已变化"));
    }
    if !current() {
        return Err(locked());
    }
    let verify_ms = start.elapsed().as_millis() as u64;
    file.seek(SeekFrom::Start(0)).map_err(ShelfError::storage)?;
    let stat = file.try_clone().map_err(ShelfError::storage)?;
    let guard = move || {
        if linked_library::snapshot_file(&stat).map_err(|_| Fault::Io)? == snapshot {
            Ok(())
        } else {
            Err(Fault::SourceChanged)
        }
    };
    let (read_id, book) = session.store.read(hash).map_err(ShelfError::storage)?;
    session
        .store
        .release(ReleaseTarget::ReadId(read_id))
        .map_err(ShelfError::storage)?;
    let book = book.ok_or_else(|| ShelfError::new("missing-source", "隐私书架中没有这本书"))?;
    if crate::document_formats::kindle(&book.metadata.value.file_name) {
        guard().map_err(archive_error)?;
        let app = app.ok_or_else(|| ShelfError::new("missing-source", "隐私书架缺少应用上下文"))?;
        let temp_root = linked_library::kindle_temp_root(app).map_err(ShelfError::storage)?;
        let reading = crate::document_formats::kindle::reading_archive_file(file, &temp_root)
            .map_err(kindle_error)?;
        guard().map_err(archive_error)?;
        let start = Instant::now();
        let archive = NativeZipSession::from_verified_reader(reading, guard)
            .map_err(archive_error)?;
        if !current() {
            return Err(locked());
        }
        let id = new_id()?;
        let entry_count = archive.entry_count;
        session.archives.insert(id.clone(), archive);
        return Ok(json!({
            "protocolVersion": 1, "sessionId": id, "entryCount": entry_count, "chunkBytes": CHUNK_BYTES,
            "verifyMs": verify_ms, "directoryMs": start.elapsed().as_millis() as u64
        }));
    }
    if crate::document_formats::virtual_archive(&book.metadata.value.file_name) {
        guard().map_err(archive_error)?;
        file = crate::document_formats::reading_archive(file, &book.metadata.value.file_name, encoding, &book.metadata.value.title)
            .map_err(ShelfError::storage)?;
        guard().map_err(archive_error)?;
    }
    let start = Instant::now();
    let archive = NativeZipSession::from_verified_file(file, guard).map_err(archive_error)?;
    if !current() {
        return Err(locked());
    }
    let id = new_id()?;
    let entry_count = archive.entry_count;
    session.archives.insert(id.clone(), archive);
    Ok(json!({
        "protocolVersion": 1, "sessionId": id, "entryCount": entry_count, "chunkBytes": CHUNK_BYTES,
        "verifyMs": verify_ms, "directoryMs": start.elapsed().as_millis() as u64
    }))
}

#[tauri::command]
pub async fn private_shelf_library(
    window: WebviewWindow,
    session_id: String,
    operation: LibraryOperation,
) -> Result<Value, ShelfError> {
    let epoch = super::main_state(&window)?
        .lock_epoch
        .load(Ordering::Acquire);
    let invoking_window = window.clone();
    run(window, move |shelf, root, state| {
        let current = || state.lock_epoch.load(Ordering::Acquire) == epoch;
        let session = shelf
            .unlocked
            .as_mut()
            .filter(|session| session.owns(&session_id, epoch) && current())
            .ok_or_else(locked)?;
        let store = &mut session.store;
        let result = match operation {
            LibraryOperation::List => repository(store.project_shelf()),
            LibraryOperation::Import { source } => {
                import_book(store, source, root, &invoking_window, &current)
            }
            LibraryOperation::Delete { book_hash } => {
                let app = invoking_window.app_handle();
                app.state::<crate::library_index::LibraryIndexState>()
                    .cleanup_books_if_present(app, std::slice::from_ref(&book_hash))
                    .map_err(ShelfError::storage)?;
                session.archives.clear();
                let library_root = linked_library::library_root(app).map_err(ShelfError::storage)?;
                linked_library::with_binding_lock(app, || {
                    let _lease = linked_library::source_lease(app).map_err(ShelfError::storage)?;
                    let public = || source_files::public_bindings(app, &library_root);
                    source_files::recover_with_app(app, &library_root, Some(store)).map_err(ShelfError::storage)?;
                    #[cfg(target_os = "android")]
                    if let Some(raw) = store.binding_raw(&book_hash).map_err(ShelfError::storage)? {
                        let binding: DeviceBinding = serde_json::from_str(&raw).map_err(ShelfError::storage)?;
                        if let Some(uri) = binding.document_uri() {
                            let bindings = linked_library::load_bindings(app).map_err(ShelfError::storage)?;
                            let result = repository(store.hide_linked_record(&book_hash))?;
                            linked_library::document_source::release_unreferenced_documents(app, &bindings, [uri.to_owned()]);
                            return Ok(result);
                        }
                    }
                    repository(delete_book(store, &library_root, &book_hash, public))
                }).map_err(ShelfError::storage)?
            }
            LibraryOperation::Organize { command } => {
                repository(store.apply_organization_command(&command))
            }
            LibraryOperation::Read { book_hash } => {
                let (read_id, book) = store.read(&book_hash).map_err(ShelfError::storage)?;
                Ok(json!({ "readId": read_id, "book": book }))
            }
            LibraryOperation::Adopt {
                read_id,
                entity,
                selection,
            } => {
                let basis_id = store
                    .adopt(&read_id, entity, selection)
                    .map_err(|err| ShelfError::new(err.code, err.message))?;
                Ok(json!({ "basisId": basis_id }))
            }
            LibraryOperation::WriteProgress {
                basis_id,
                intent,
                value,
                updated_at_ms,
            } => repository(store.write_progress(&basis_id, intent, value, updated_at_ms)),
            LibraryOperation::CreateBookmark {
                book_hash,
                id,
                value,
                updated_at_ms,
            } => repository(store.create_bookmark(&book_hash, &id, value, updated_at_ms)),
            LibraryOperation::WriteBookmark {
                basis_id,
                intent,
                value,
                updated_at_ms,
            } => repository(store.write_bookmark(&basis_id, intent, value, updated_at_ms)),
            LibraryOperation::DeleteBookmark { book_hash, id } => {
                repository(store.delete_bookmark(&book_hash, &id))
            }
            LibraryOperation::CreateNote {
                book_hash,
                id,
                value,
                updated_at_ms,
            } => repository(store.create_note(&book_hash, &id, value, updated_at_ms)),
            LibraryOperation::WriteNote {
                basis_id,
                intent,
                value,
                updated_at_ms,
            } => repository(store.write_note(&basis_id, intent, value, updated_at_ms)),
            LibraryOperation::DeleteNote { book_hash, id } => {
                repository(store.delete_note(&book_hash, &id))
            }
            LibraryOperation::WriteBookReview { book_hash, review } => {
                repository(store.write_book_review(&book_hash, review))
            }
            LibraryOperation::ReleaseBasis { basis_id } => {
                repository(store.release(ReleaseTarget::BasisId(basis_id)))
            }
            LibraryOperation::ReleaseRead { read_id } => {
                repository(store.release(ReleaseTarget::ReadId(read_id)))
            }
            LibraryOperation::ReleaseBook { book_hash } => {
                repository(store.release(ReleaseTarget::BookHash(book_hash)))
            }
            LibraryOperation::ArchiveOpen {
                book_hash,
                text_encoding,
            } => {
                let app = invoking_window.app_handle();
                let library_root = linked_library::library_root(app).map_err(ShelfError::storage)?;
                open_archive(session, &library_root, &book_hash, text_encoding.as_deref(), &current, Some(app))
            }
            LibraryOperation::ArchiveDirectory { archive_id, start } => encode(
                session
                    .archive(&archive_id)?
                    .directory_page(start)
                    .map_err(archive_error)?,
            ),
            LibraryOperation::ArchiveClose { archive_id } => {
                session.archives.remove(&archive_id);
                Ok(Value::Null)
            }
        };
        if !current() {
            return Err(locked());
        }
        result
    })
    .await
}

#[tauri::command]
pub async fn private_shelf_archive_read(
    window: WebviewWindow,
    session_id: String,
    archive_id: String,
    entry_index: usize,
    offset: u64,
) -> Result<tauri::ipc::Response, ShelfError> {
    let epoch = super::main_state(&window)?
        .lock_epoch
        .load(Ordering::Acquire);
    run(window, move |shelf, _, state| {
        let current = || state.lock_epoch.load(Ordering::Acquire) == epoch;
        let session = shelf
            .unlocked
            .as_ref()
            .filter(|session| session.owns(&session_id, epoch) && current())
            .ok_or_else(locked)?;
        let bytes = session
            .archive(&archive_id)?
            .read_chunk(entry_index, offset)
            .map_err(archive_error)?;
        if !current() {
            return Err(locked());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn private_shelf_cover(
    window: WebviewWindow,
    session_id: String,
    book_hash: String,
) -> Result<tauri::ipc::Response, ShelfError> {
    let epoch = super::main_state(&window)?
        .lock_epoch
        .load(Ordering::Acquire);
    let app = window.app_handle().clone();
    run(window, move |shelf, _, state| {
        let current = || state.lock_epoch.load(Ordering::Acquire) == epoch;
        let session = shelf
            .unlocked
            .as_ref()
            .filter(|session| session.owns(&session_id, epoch) && current())
            .ok_or_else(locked)?;
        let raw = session
            .store
            .binding_raw(&book_hash)
            .map_err(ShelfError::storage)?
            .ok_or_else(|| ShelfError::new("missing-source", "隐私书架没有此书的本机来源"))?;
        let binding: DeviceBinding = serde_json::from_str(&raw).map_err(ShelfError::storage)?;
        let read = || {
            #[cfg(target_os = "android")]
            if binding.document_uri().is_some() {
                return linked_library::document_source::document_cover(&app, &binding);
            }
            binding.read_local_cover(&linked_library::library_root(&app)?)
        };
        let bytes = read().map_err(ShelfError::storage)?;
        if !current() {
            return Err(locked());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MoveDirection {
    ToPrivate,
    ToLibrary,
}

pub(crate) fn move_book(
    source: &mut PortableStore,
    destination: &mut PortableStore,
    binding: DeviceBinding,
    root: &Path,
    direction: MoveDirection,
    current: impl FnOnce() -> bool,
) -> PortableResult<()> {
    let storage = PortableError::storage_error;
    let hash = binding.content_hash.clone();
    let encode = |binding: &DeviceBinding| serde_json::to_string(binding).map_err(|e| storage(e.to_string()));
    let binding = binding.into_shelf_move_binding(root).map_err(storage)?;
    let path = if binding.document_uri().is_none() { Some(binding.local_file(root).map_err(storage)?) } else { None };
    let sources = super::sources_directory(root).map_err(storage)?;
    match (direction, path) {
        (MoveDirection::ToPrivate, Some(path)) if binding.is_managed_library_copy() => {
            let pending = source_files::ManagedMove::begin(root, path, hash.clone()).map_err(storage)?;
            let moved = (|| {
                let (target, snapshot) = pending.copy(root).map_err(storage)?;
                let raw = encode(&binding.into_isolated_copy(&target, snapshot))?;
                source.move_local_book(destination, &hash, &raw, current)
            })();
            if moved.is_err() && destination.pending_shelf_move()?.is_none() {
                pending.finish(root, false, || Ok(Vec::new())).map_err(storage)?;
            }
            moved?;
        }
        (MoveDirection::ToLibrary, Some(path)) if path.parent() == Some(sources.as_path()) => {
            let (read_id, book) = source.read(&hash)?;
            source.release(ReleaseTarget::ReadId(read_id))?;
            let metadata = book.ok_or_else(|| PortableError::invalid_entity("源书架中没有这本书"))?.metadata.value;
            let wanted = linked_library::library_file_name(&metadata.file_name, &metadata.title);
            let mut reservations = super::managed_library_copies(root).map_err(storage)?;
            for raw in destination.bindings_raw()?.values() {
                reservations.push(serde_json::from_str(raw).map_err(|e| storage(e.to_string()))?);
            }
            let (name, snapshot) = linked_library::copy_into_library(root, &path, &hash, &wanted, &reservations)
                .map_err(storage)?;
            let target = linked_library::managed_named_path(root, &name).map_err(storage)?;
            let moved = encode(&binding.into_managed_library_copy(name, snapshot))
                .and_then(|raw| source.move_local_book(destination, &hash, &raw, current));
            if moved.is_err() && destination.pending_shelf_move()?.is_none() {
                source_files::remove_file(&target).map_err(|error| storage(error.to_string()))?;
            }
            moved?;
        }
        _ => source.move_local_book(destination, &hash, &encode(&binding)?, current)?,
    }
    let (public, private) = match direction {
        MoveDirection::ToPrivate => (source, destination),
        MoveDirection::ToLibrary => (destination, source),
    };
    recover_shelf_move(root, public, Some(private)).map_err(storage)?;
    Ok(())
}

#[tauri::command]
pub async fn private_shelf_move(
    window: WebviewWindow,
    session_id: String,
    book_hash: String,
    direction: MoveDirection,
) -> Result<(), ShelfError> {
    if !linked_library::valid_content_hash(&book_hash) {
        return Err(ShelfError::new("invalid-book", "无效的书籍内容指纹"));
    }
    let epoch = super::main_state(&window)?
        .lock_epoch
        .load(Ordering::Acquire);
    let app = window.app_handle().clone();
    let sync = crate::cloud_sync::commands::lock_for_local_delete(&app).await
        .map_err(|error| ShelfError::new("busy", format!("无法暂停本机同步：{:?}", error.code)))?;
    run(window, move |shelf, _, state| {
        let _sync = sync;
        let current = || state.lock_epoch.load(Ordering::Acquire) == epoch;
        let private = shelf
            .unlocked
            .as_mut()
            .filter(|session| session.owns(&session_id, epoch) && current())
            .ok_or_else(locked)?;
        let writes = app.state::<linked_library::LinkedLibraryWriteState>();
        let _guard = writes
            .0
            .try_lock()
            .map_err(|_| ShelfError::new("busy", "书库正在写入，请稍后重试"))?;
        let _activity = app
            .state::<crate::directory_import::job::DirectoryImportState>()
            .try_acquire_import_activity("private-shelf-move".into())
            .map_err(|err| ShelfError::new("busy", err))?;
        let root = linked_library::library_root(&app).map_err(ShelfError::storage)?;
        let _lease = linked_library::source_lease(&app).map_err(ShelfError::storage)?;
        if matches!(direction, MoveDirection::ToLibrary) {
            private.archives.clear();
        }
        crate::portable_state_commands::with_existing_store(&app, |library| {
            recover_shelf_move(&root, library, Some(&mut private.store)).map_err(PortableError::storage_error)?;
            let (source, destination) = match direction {
                MoveDirection::ToPrivate => (library, &mut private.store),
                MoveDirection::ToLibrary => (&mut private.store, library),
            };
            let raw = source.binding_raw(&book_hash)?;
            if destination.binding_raw(&book_hash)?.is_some() {
                if raw.is_none() {
                    return Ok(()); // An interrupted move has already been completed.
                }
                return Err(PortableError::invalid_entity(
                    "目标书架已有同一本书，未移动",
                ));
            }
            let raw = raw
                .ok_or_else(|| PortableError::invalid_entity("源书架没有这本书的原书绑定"))?;
            let binding: DeviceBinding = serde_json::from_str(&raw)
                .map_err(|error| PortableError::storage_error(error.to_string()))?;
            if binding.content_hash != book_hash {
                return Err(PortableError::invalid_data("原书绑定与书籍身份不一致"));
            }
            if matches!(direction, MoveDirection::ToPrivate) {
                linked_library::clear_shelf_move_cache(&app, &book_hash)
                    .map_err(PortableError::storage_error)?;
            }
            move_book(source, destination, binding, &root, direction, current)
        })
        .map_err(|err| ShelfError::new(err.code, err.message))?
        .ok_or_else(|| ShelfError::new("library-unavailable", "普通书架资料尚未就绪"))?;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn managed_book(root: &Path, name: &str) -> (std::path::PathBuf, DeviceBinding, Value) {
        let path = linked_library::writable_books_directory(root).unwrap().join(name);
        fs::write(&path, format!("第一章 {name}")).unwrap();
        let (hash, snapshot) = linked_library::hash_file(&path).unwrap();
        let metadata = linked_library::epub_meta::inspect_book(&path, name).unwrap();
        let record = json!(linked_library::make_managed_record(hash.clone(), name.into(), &metadata));
        let binding = linked_library::make_managed_binding(hash, snapshot, &metadata)
            .with_managed_file_name(name.into());
        (path, binding, record)
    }

    #[test]
    fn interrupted_managed_move_recovers_on_either_side_of_commit() {
        for committed in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("linked-library");
            let private_root = dir.path().join("private-shelf");
            let database = root.join("library.sqlite3");
            let mut public = PortableStore::open(&database).unwrap();
            let mut private = super::super::open_store(&private_root).unwrap();
            let (path, binding, record) = managed_book(&root, "book.txt");
            let hash = binding.content_hash.clone();
            let original = fs::read(&path).unwrap();
            public.publish_linked_imports(
                vec![record], vec![(hash.clone(), serde_json::to_string(&binding).unwrap())],
                vec![hash.clone()], vec![], &[],
            ).unwrap();
            let pending = source_files::ManagedMove::begin(&root, path.clone(), hash.clone()).unwrap();
            let (copy, snapshot) = pending.copy(&root).unwrap();
            assert_eq!(fs::read(&path).unwrap(), original);
            if committed {
                let isolated = binding.into_isolated_copy(&copy, snapshot);
                public.move_local_book(&mut private, &hash, &serde_json::to_string(&isolated).unwrap(), || true).unwrap();
            }
            // Both files exist at the interruption, with the journal left on disk.
            drop(private);
            drop(public);
            let mut public = PortableStore::open(&database).unwrap();
            recover_shelf_move(&root, &mut public, None).unwrap();
            if committed {
                assert_eq!(fs::read(&copy).unwrap(), original);
                assert!(!path.exists());
            } else {
                assert_eq!(fs::read(&path).unwrap(), original);
                assert!(!copy.exists());
            }
            recover_shelf_move(&root, &mut public, None).unwrap();
            assert_eq!(public.binding_raw(&hash).unwrap().is_some(), !committed);
        }
    }

    #[test]
    fn shelf_move_recovers_both_directions_after_only_destination_commits() {
        for direction in [MoveDirection::ToPrivate, MoveDirection::ToLibrary] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("linked-library");
            let database = root.join("library.sqlite3");
            let private_root = dir.path().join("private-shelf");
            let mut public = PortableStore::open(&database).unwrap();
            let mut private = super::super::open_store(&private_root).unwrap();
            let (path, binding, record) = managed_book(&root, "book.txt");
            let hash = binding.content_hash.clone();
            let original = fs::read(&path).unwrap();
            public.publish_linked_imports(vec![record], vec![(hash.clone(), serde_json::to_string(&binding).unwrap())], vec![], vec![], &[]).unwrap();
            let (source, target, binding) = match direction {
                MoveDirection::ToPrivate => (&mut public, &mut private, binding),
                MoveDirection::ToLibrary => {
                    move_book(&mut public, &mut private, binding, &root, MoveDirection::ToPrivate, || true).unwrap();
                    let binding = serde_json::from_str(&private.binding_raw(&hash).unwrap().unwrap()).unwrap();
                    (&mut private, &mut public, binding)
                }
            };
            let source_path = binding.local_file(&root).unwrap();
            // Fail the source COMMIT, not the DELETE. The destination's committed
            // book and receipt now represent the same state as a process crash.
            source.with_connection_mut(|db| {
                db.execute_batch("CREATE TABLE parent (id INTEGER PRIMARY KEY);
                    CREATE TABLE child (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
                    CREATE TRIGGER fail_source AFTER DELETE ON book_meta BEGIN INSERT INTO child VALUES (1); END;")?;
                Ok(())
            }).unwrap();
            assert!(move_book(source, target, binding, &root, direction, || true).is_err());
            assert!(source.binding_raw(&hash).unwrap().is_some());
            let target_binding: DeviceBinding = serde_json::from_str(&target.binding_raw(&hash).unwrap().unwrap()).unwrap();
            let target_path = target_binding.local_file(&root).unwrap();
            assert!(target.pending_shelf_move().unwrap().is_some());
            assert_eq!(fs::read(&source_path).unwrap(), original);
            assert_eq!(fs::read(&target_path).unwrap(), original);
            source.with_connection_mut(|db| {
                db.execute_batch("DROP TRIGGER fail_source; DROP TABLE child; DROP TABLE parent;")?;
                Ok(())
            }).unwrap();
            drop(public);
            drop(private);

            let mut public = PortableStore::open(&database).unwrap();
            recover_shelf_move(&root, &mut public, None).unwrap();
            recover_shelf_move(&root, &mut public, None).unwrap();
            let private = super::super::open_store(&private_root).unwrap();
            let publicly_owned = matches!(direction, MoveDirection::ToLibrary);
            assert_eq!(public.snapshot().unwrap().books.contains_key(&hash), publicly_owned);
            assert_eq!(private.snapshot().unwrap().books.contains_key(&hash), !publicly_owned);
            assert!(public.pending_shelf_move().unwrap().is_none());
            assert!(private.pending_shelf_move().unwrap().is_none());
            assert!(!source_path.exists());
            assert_eq!(fs::read(target_path).unwrap(), original);
        }
    }

    #[test]
    fn private_delete_and_reset_remove_only_unshared_legacy_managed_copies() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("linked-library");
        let private_root = dir.path().join("private-shelf");
        let mut private = super::super::open_store(&private_root).unwrap();
        let (deleted_path, deleted, _) = managed_book(&root, "delete.txt");
        let (reset_path, reset, _) = managed_book(&root, "reset.txt");
        let (kept_path, kept, _) = managed_book(&root, "shared.txt");
        for binding in [&deleted, &reset, &kept] {
            private.save_binding_raw(&binding.content_hash, &serde_json::to_string(binding).unwrap()).unwrap();
        }
        let public = || Ok(vec![kept.clone()]);
        delete_book(&mut private, &root, &deleted.content_hash, public).unwrap();
        assert!(!deleted_path.exists());
        assert!(private.binding_raw(&deleted.content_hash).unwrap().is_none());
        let external = dir.path().join("linked.txt");
        fs::write(&external, b"external").unwrap();
        let (hash, stamp) = linked_library::hash_file(&external).unwrap();
        let metadata = linked_library::epub_meta::inspect_book(&external, "linked.txt").unwrap();
        let linked = linked_library::make_binding(hash.clone(), &external, stamp, &metadata);
        private.save_binding_raw(&hash, &serde_json::to_string(&linked).unwrap()).unwrap();
        drop(private);

        super::super::Shelf::default().reset(&private_root, &root, true, public).unwrap();
        assert!(!reset_path.exists());
        assert!(kept_path.is_file());
        assert_eq!(fs::read(external).unwrap(), b"external");
    }

    #[test]
    fn moving_a_managed_book_preserves_bytes_cover_notes_and_progress() {
        let sandbox = tempfile::tempdir().unwrap();
        let root = sandbox.path().join("linked-library");
        let books = linked_library::writable_books_directory(&root).unwrap();
        let mut normal = PortableStore::open(&root.join("normal.sqlite3")).unwrap();
        let mut private = super::super::open_store(&sandbox.path().join("private-shelf")).unwrap();
        let path = books.join("book.epub");
        let original = include_bytes!("../../../samples/moby-dick.epub");
        fs::write(&path, original).unwrap();
        let (hash, stamp) = linked_library::hash_file(&path).unwrap();
        let meta = linked_library::epub_meta::inspect_epub(&path).unwrap();
        let binding = linked_library::make_managed_binding(hash.clone(), stamp, &meta)
            .with_managed_file_name("book.epub".into());
        let cover = binding.read_local_cover(&root).unwrap();
        assert!(!cover.is_empty());
        normal.publish_linked_imports(
            vec![json!(linked_library::make_managed_record(hash.clone(), "book.epub".into(), &meta))],
            vec![(hash.clone(), serde_json::to_string(&binding).unwrap())],
            vec![hash.clone()], vec![hash.clone()], &[(hash.clone(), meta.rich_meta.clone())],
        ).unwrap();
        normal
            .apply_organization_command(&OrganizationCommand::SetFavorite {
                content_hashes: vec![hash.clone()],
                value: true,
            })
            .unwrap();
        let locator =
            crate::portable_state::Locator::Legacy(crate::portable_state::LegacyLocator {
                locator_version: 0,
                spine_index: 0,
                page_hint: 2,
                anchor_index: None,
                anchor_ratio: None,
                anchor_text_offset: None,
                anchor_text_snippet: None,
                media_anchor: None,
            });
        normal
            .create_bookmark(
                &hash,
                &new_id().unwrap(),
                BookmarkValue {
                    locator: locator.clone(),
                    text: "原来的书签".into(),
                    created_at_ms: 10,
                },
                10,
            )
            .unwrap();
        normal.create_note(&hash, &new_id().unwrap(), NoteValue {
            chapter_path: "OPS/chapter_001.xhtml".into(), spine_index_hint: 0,
            text_profile: "visible-codepoints-no-whitespace-v1".into(),
            start_text_offset: 0, end_text_offset: 4, start_text_snippet: "Call".into(),
            end_text_snippet: "Call".into(), selected_text: "Call".into(), content: "A note".into(),
            style: None, color: None, created_at_ms: 10,
        }, 10).unwrap();
        let (read_id, snapshot) = normal.read(&hash).unwrap();
        let stamp = snapshot
            .unwrap()
            .progress
            .versions
            .last()
            .unwrap()
            .stamp
            .clone();
        let basis = normal
            .adopt(
                &read_id,
                EntityRef::Progress {
                    book_hash: hash.clone(),
                },
                AdoptSelection::Chosen { stamp },
            )
            .unwrap();
        normal
            .write_progress(
                &basis,
                WriteIntent::Auto,
                Some(crate::portable_state::Progress {
                    locator,
                    progress_pct_hint: 20,
                }),
                12,
            )
            .unwrap();
        let book = normal.snapshot().unwrap().books[&hash].clone();
        let move_in = |normal: &mut PortableStore, private: &mut PortableStore, authorized| {
            move_book(normal, private, binding.clone(), &root, MoveDirection::ToPrivate, || authorized)
        };
        assert!(move_in(&mut normal, &mut private, false).is_err());
        assert!(private.snapshot().unwrap().books.is_empty());
        assert_eq!(normal.snapshot().unwrap().books[&hash], book);
        assert_eq!(fs::read(&path).unwrap(), original);

        move_in(&mut normal, &mut private, true).unwrap();
        assert!(!path.exists());
        assert!(normal.snapshot().unwrap().books.is_empty());
        assert!(normal.binding_raw(&hash).unwrap().is_none());
        assert_eq!(private.snapshot().unwrap().books[&hash], book);
        assert!(private.project_shelf().unwrap().books[0].favorite);
        assert!(private.local_is_new_hashes().unwrap().contains(&hash));
        assert!(super::super::private_book_hashes(sandbox.path()).unwrap().contains(&hash));
        let isolated: DeviceBinding = serde_json::from_str(&private.binding_raw(&hash).unwrap().unwrap()).unwrap();
        let isolated_path = isolated.local_file(&root).unwrap();
        assert_eq!(isolated_path.parent().unwrap(), super::super::sources_directory(&root).unwrap());
        assert_eq!(fs::read(&isolated_path).unwrap(), original);
        assert_eq!(isolated.read_local_cover(&root).unwrap(), cover);

        fs::write(&path, b"another file").unwrap();
        assert!(move_book(&mut private, &mut normal, isolated.clone(), &root, MoveDirection::ToLibrary, || false).is_err());
        assert!(isolated_path.is_file());
        move_book(&mut private, &mut normal, isolated, &root, MoveDirection::ToLibrary, || true).unwrap();
        assert!(!isolated_path.exists());
        assert_eq!(fs::read(&path).unwrap(), b"another file");
        assert!(private.snapshot().unwrap().books.is_empty());
        assert_eq!(normal.snapshot().unwrap().books[&hash], book);
        let returned: DeviceBinding = serde_json::from_str(&normal.binding_raw(&hash).unwrap().unwrap()).unwrap();
        assert!(returned.is_managed_library_copy());
        assert_eq!(returned.read_local_cover(&root).unwrap(), cover);
        assert_eq!(fs::read(returned.local_file(&root).unwrap()).unwrap(), original);
        move_book(&mut normal, &mut private, returned, &root, MoveDirection::ToPrivate, || true).unwrap();
        delete_book(&mut private, &root, &hash, || Ok(vec![])).unwrap();
        assert_eq!(fs::read_dir(super::super::sources_directory(&root).unwrap()).unwrap().count(), 0);
        assert!(private.snapshot().unwrap().books.is_empty());
    }

    #[test]
    fn isolated_import_and_archive_never_publish_to_normal_repository() {
        let sandbox = tempfile::tempdir().unwrap();
        let root = sandbox.path().join("private-shelf");
        let normal = PortableStore::open(&sandbox.path().join("normal.sqlite3")).unwrap();
        let path = sandbox.path().join("private.txt");
        std::fs::write(&path, "第一章 私密内容").unwrap();
        let (hash, _) = linked_library::hash_file(&path).unwrap();
        let meta = linked_library::epub_meta::inspect_book(&path, "private.txt").unwrap();
        let mut private = Session::new(super::super::open_store(&root).unwrap()).unwrap();
        let old_id = private.id.clone();
        assert!(private.owns(&old_id, 0));
        assert!(!private.owns(&old_id, 1));
        assert!(!private.owns("other", 0));

        assert_eq!(
            publish_import(
                &mut private.store,
                &path,
                "private.txt".into(),
                hash.clone(),
                &meta,
                &|| false
            )
            .unwrap_err()
            .code,
            "locked"
        );
        assert!(private.store.project_shelf().unwrap().books.is_empty());
        publish_import(
            &mut private.store,
            &path,
            "private.txt".into(),
            hash.clone(),
            &meta,
            &|| true,
        )
        .unwrap();
        assert_eq!(private.store.project_shelf().unwrap().books.len(), 1);
        assert!(normal.project_shelf().unwrap().books.is_empty());
        assert!(normal.binding_raw(&hash).unwrap().is_none());

        private
            .store
            .apply_organization_command(&OrganizationCommand::SetFavorite {
                content_hashes: vec![hash.clone()],
                value: true,
            })
            .unwrap();
        assert!(private.store.project_shelf().unwrap().books[0].favorite);
        let (read_id, book) = private.store.read(&hash).unwrap();
        let stamp = book
            .unwrap()
            .progress
            .versions
            .last()
            .unwrap()
            .stamp
            .clone();
        let basis = private
            .store
            .adopt(
                &read_id,
                EntityRef::Progress {
                    book_hash: hash.clone(),
                },
                AdoptSelection::Chosen { stamp },
            )
            .unwrap();
        let value: ProgressValue = serde_json::from_value(json!({
            "locator": {
                "locatorVersion": 0, "spineIndex": 0, "pageHint": 1,
                "anchorIndex": null, "anchorRatio": null, "anchorTextOffset": null, "anchorTextSnippet": null
            }, "progressPctHint": 10
        })).unwrap();
        private
            .store
            .write_progress(&basis, WriteIntent::Auto, value, 1)
            .unwrap();
        assert!(private.store.project_shelf().unwrap().books[0]
            .progress
            .display
            .is_some());
        assert!(normal.project_shelf().unwrap().books.is_empty());

        let opened = open_archive(&mut private, &sandbox.path().join("linked-library"), &hash, Some("utf-8"), &|| true, None).unwrap();
        let session_id = opened["sessionId"].as_str().unwrap();
        let archive = private.archive(session_id).unwrap();
        let page = archive.directory_page(0).unwrap();
        let entry = page
            .entries
            .iter()
            .find(|entry| entry.name == "__reader__/document.json")
            .unwrap();
        assert!(!archive.read_chunk(entry.entry_index, 0).unwrap().is_empty());
        private.archives.remove(session_id);
        assert!(private.archive(session_id).is_err());

        delete_book(&mut private.store, &sandbox.path().join("linked-library"), &hash, || Ok(vec![])).unwrap();
        assert!(private.store.project_shelf().unwrap().books.is_empty());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "第一章 私密内容");
        drop(private);
        let reopened = Session::new(super::super::open_store(&root).unwrap()).unwrap();
        assert!(!reopened.owns(&old_id, 0));
    }
}
