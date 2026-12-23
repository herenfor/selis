//! Manual, streaming download of original books from the connected WebDAV
//! space (`books/<sha[0..2]>/<sha>.<ext>` + `<sha>.ok`).
//!
//! Deliberately separate from the small metadata sync engine (`devices/`).
//! One cancelable batch job runs at a time, mutually excluded with local
//! imports and cloud book uploads through `DirectoryImportState`.

mod commit;
mod runner;
#[cfg(test)]
mod tests;

use super::{
    books::{
        remote_failure, shard_name, shard_path, sync_disk, unique_hashes, BookFailure,
        CompletionMarker, MARKER_FORMAT, MARKER_LIMIT, MARKER_VERSION,
    },
    commands, engine,
    model::{Failure, FailureCode, Result},
    remote::{Cancel, ReadResult, RemoteErrorCode, RemotePath, SyncRemote, WebDavRemote},
    secrets,
};
use crate::directory_import::job::DirectoryImportState;
use crate::document_formats;
use crate::portable_state::valid_canonical_uuid;
use commit::load_local_context;
use runner::{build_plans, run_download};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{ipc::Channel, AppHandle, Manager, Runtime};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDownloadPreview {
    pub connection_id: String,
    pub books: Vec<BookDownloadPreviewBook>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDownloadPreviewBook {
    pub content_hash: String,
    pub title: String,
    pub creator: String,
    pub file_name: String,
    pub extension: String,
    pub bytes: u64,
    pub ready: bool,
    pub code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDownloadProgress {
    pub job_id: String,
    pub connection_id: String,
    pub phase: String,
    pub index: usize,
    pub count: usize,
    pub content_hash: String,
    pub book_received: u64,
    pub book_total: u64,
    pub batch_received: u64,
    pub batch_total: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDownloadItem {
    pub content_hash: String,
    pub title: String,
    pub outcome: String,
    pub code: Option<String>,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDownloadResult {
    pub job_id: String,
    pub connection_id: String,
    pub status: String,
    pub books: Vec<BookDownloadItem>,
    pub downloaded: usize,
    pub already_local: usize,
    pub failed: usize,
    pub cancelled: usize,
    pub not_attempted: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentBookDownload {
    pub job_id: String,
    pub connection_id: String,
    pub progress: Option<BookDownloadProgress>,
}

pub struct CloudBookDownloadManager {
    job: Mutex<Option<Arc<DownloadJob>>>,
    preview_cancel: Mutex<Option<Cancel>>,
}

impl Default for CloudBookDownloadManager {
    fn default() -> Self {
        Self {
            job: Mutex::new(None),
            preview_cancel: Mutex::new(None),
        }
    }
}

pub(super) struct DownloadJob {
    pub(super) job_id: String,
    pub(super) connection_id: String,
    pub(super) cancel: Cancel,
    pub(super) latest: Mutex<Option<BookDownloadProgress>>,
}

impl CloudBookDownloadManager {
    fn start(&self, job: Arc<DownloadJob>) -> Result<()> {
        let mut slot = self
            .job
            .lock()
            .map_err(|_| Failure::new(FailureCode::StorageError))?;
        if slot.is_some() {
            return Err(Failure::new(FailureCode::Busy));
        }
        *slot = Some(job);
        Ok(())
    }

    fn clear(&self, job_id: &str) {
        if let Ok(mut slot) = self.job.lock() {
            if slot.as_ref().is_some_and(|job| job.job_id == job_id) {
                *slot = None;
            }
        }
    }

    fn cancel(&self, job_id: &str) -> bool {
        if let Ok(slot) = self.job.lock() {
            if let Some(job) = slot.as_ref().filter(|job| job.job_id == job_id) {
                job.cancel.cancel();
                return true;
            }
        }
        false
    }

    fn current(&self) -> Option<CurrentBookDownload> {
        let slot = self.job.lock().ok()?;
        let job = slot.as_ref()?;
        Some(CurrentBookDownload {
            job_id: job.job_id.clone(),
            connection_id: job.connection_id.clone(),
            progress: job.latest.lock().ok().and_then(|p| p.clone()),
        })
    }

    fn begin_preview(&self) -> Cancel {
        let cancel = Cancel::default();
        if let Ok(mut slot) = self.preview_cancel.lock() {
            if let Some(previous) = slot.replace(cancel.clone()) {
                previous.cancel();
            }
        }
        cancel
    }

    fn cancel_preview(&self) {
        if let Ok(mut slot) = self.preview_cancel.lock() {
            if let Some(previous) = slot.take() {
                previous.cancel();
            }
        }
    }
}

struct ActiveDownloadJob<R: Runtime> {
    app: AppHandle<R>,
    job_id: String,
    cancel: Cancel,
}

impl<R: Runtime> Drop for ActiveDownloadJob<R> {
    fn drop(&mut self) {
        self.cancel.cancel();
        if let Some(manager) = self.app.try_state::<CloudBookDownloadManager>() {
            manager.clear(&self.job_id);
        }
    }
}

pub(crate) fn cancel_active<R: Runtime>(app: &AppHandle<R>) {
    if let Some(manager) = app.try_state::<CloudBookDownloadManager>() {
        manager.cancel_preview();
        if let Ok(slot) = manager.job.lock() {
            if let Some(job) = slot.as_ref() {
                job.cancel.cancel();
            }
        }
    }
}

struct DownloadStart<R: Runtime> {
    job: Arc<DownloadJob>,
    _active: ActiveDownloadJob<R>,
}

fn start_download_job<R: Runtime>(
    app: &AppHandle<R>,
    job_id: String,
    connection_id: String,
    count: usize,
    epoch: u64,
) -> Result<DownloadStart<R>> {
    commands::check_upload_start(app, &connection_id, epoch)?;
    let job = Arc::new(DownloadJob {
        job_id: job_id.clone(),
        connection_id: connection_id.clone(),
        cancel: Cancel::default(),
        latest: Mutex::new(Some(BookDownloadProgress {
            job_id: job_id.clone(),
            connection_id: connection_id.clone(),
            phase: "preparing".into(),
            index: 0,
            count,
            content_hash: String::new(),
            book_received: 0,
            book_total: 0,
            batch_received: 0,
            batch_total: 0,
        })),
    });
    app.state::<CloudBookDownloadManager>().start(job.clone())?;
    let active = ActiveDownloadJob {
        app: app.clone(),
        job_id: job_id.clone(),
        cancel: job.cancel.clone(),
    };
    if job.cancel.check().is_err() {
        drop(active);
        return Err(Failure::new(FailureCode::Cancelled));
    }
    if let Err(error) = commands::check_upload_start(app, &connection_id, epoch) {
        drop(active);
        return Err(error);
    }
    Ok(DownloadStart {
        job,
        _active: active,
    })
}

pub(super) type ProgressSink = Arc<dyn Fn(BookDownloadProgress) + Send + Sync>;

pub(super) struct StagingDirGuard(PathBuf);

impl StagingDirGuard {
    pub(super) fn create(root: &Path, job_id: &str) -> Result<Self> {
        let books_dir = crate::linked_library::writable_books_directory(root)
            .map_err(|_| Failure::new(FailureCode::StorageError))?;
        let dir = books_dir
            .join(".staging")
            .join(format!("cloud-download-{job_id}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).map_err(|_| Failure::new(FailureCode::StorageError))?;
        Ok(Self(dir))
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Remove any orphaned `cloud-download-*` staging directories left behind by
/// an abrupt crash on a previous run.
pub(crate) fn cleanup_stale_staging<R: Runtime>(app: &AppHandle<R>) -> std::result::Result<(), ()> {
    let root = app
        .path()
        .app_local_data_dir()
        .map(|path| path.join("linked-library"))
        .map_err(|_| ())?;
    let dir = crate::linked_library::managed_books_directory(&root)
        .map_err(|_| ())?
        .join(".staging");
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(_) => return Ok(()),
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with("cloud-download-") {
            continue;
        }
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RemoteBookTarget {
    pub(super) object_path: RemotePath,
    pub(super) extension: String,
    pub(super) bytes: u64,
    pub(super) file_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum RemoteBookResolution {
    Ready(RemoteBookTarget),
    NotUploaded,
    Incomplete,
    Conflict,
    Failed(String),
}

fn shard_candidates(
    hash: &str,
    entries: &BTreeMap<String, Option<u64>>,
) -> (bool, Vec<(String, String, Option<u64>)>) {
    let marker_name = format!("{hash}.ok");
    let has_marker = entries.contains_key(&marker_name);
    let prefix = format!("{hash}.");
    let mut candidates = Vec::new();
    for (name, size) in entries {
        let Some(ext) = name.strip_prefix(&prefix) else {
            continue;
        };
        if ext == "ok" || ext.contains('.') {
            continue;
        }
        if document_formats::supported(name) {
            candidates.push((name.clone(), ext.to_ascii_lowercase(), *size));
        }
    }
    (has_marker, candidates)
}

fn validate_marker(
    bytes: &[u8],
    expected_hash: &str,
    expected_space_id: &str,
) -> Option<CompletionMarker> {
    let marker: CompletionMarker = serde_json::from_slice(bytes).ok()?;
    let ext = marker.extension.to_ascii_lowercase();
    if marker.format != MARKER_FORMAT
        || marker.version != MARKER_VERSION
        || marker.sha256 != expected_hash
        || marker.space_id != expected_space_id
        || marker.bytes == 0
        || !document_formats::supported(&format!("a.{ext}"))
    {
        return None;
    }
    Some(marker)
}

async fn read_completion_marker(
    remote: &WebDavRemote,
    hash: &str,
    space_id: &str,
    cancel: &Cancel,
) -> std::result::Result<Option<CompletionMarker>, BookFailure> {
    let path = shard_path(shard_name(hash))
        .and_then(|dir| dir.child(&format!("{hash}.ok")))
        .map_err(remote_failure)?;
    match remote
        .get(&path, None, MARKER_LIMIT as usize, cancel)
        .await
        .map_err(remote_failure)?
    {
        ReadResult::Content { bytes, .. } => Ok(validate_marker(&bytes, hash, space_id)),
        ReadResult::Missing => Ok(None),
        ReadResult::NotModified => Err(BookFailure::local("invalid-response")),
    }
}

pub(super) async fn resolve_remote_book(
    remote: &WebDavRemote,
    hash: &str,
    hint_file_name: &str,
    space_id: &str,
    entries: &BTreeMap<String, Option<u64>>,
    cancel: &Cancel,
) -> std::result::Result<RemoteBookResolution, BookFailure> {
    let (has_marker, candidates) = shard_candidates(hash, entries);
    if !has_marker && candidates.is_empty() {
        return Ok(RemoteBookResolution::NotUploaded);
    }
    if !has_marker || candidates.is_empty() {
        return Ok(RemoteBookResolution::Incomplete);
    }
    let hint_usable = !hint_file_name.trim().is_empty();
    if candidates.len() == 1 {
        let (name, ext, size) = &candidates[0];
        if let Some(bytes) = size {
            if *bytes == 0 {
                return Ok(RemoteBookResolution::Conflict);
            }
            if hint_usable {
                let object_path = shard_path(shard_name(hash))
                    .and_then(|dir| dir.child(name))
                    .map_err(remote_failure)?;
                let file_name = if document_formats::extension(hint_file_name)
                    .eq_ignore_ascii_case(ext)
                {
                    hint_file_name.to_string()
                } else {
                    format!("{hash}.{ext}")
                };
                return Ok(RemoteBookResolution::Ready(RemoteBookTarget {
                    object_path,
                    extension: ext.clone(),
                    bytes: *bytes,
                    file_name,
                }));
            }
        }
    }

    let Some(marker) = read_completion_marker(remote, hash, space_id, cancel).await? else {
        return Ok(RemoteBookResolution::Conflict);
    };
    let marker_ext = marker.extension.to_ascii_lowercase();
    let Some((name, ext, size)) = candidates.iter().find(|(_, ext, _)| ext == &marker_ext) else {
        return Ok(RemoteBookResolution::Conflict);
    };
    if size.is_some_and(|listed| listed != marker.bytes) {
        return Ok(RemoteBookResolution::Conflict);
    }
    let object_path = shard_path(shard_name(hash))
        .and_then(|dir| dir.child(name))
        .map_err(remote_failure)?;
    let file_name = if hint_usable
        && document_formats::extension(hint_file_name).eq_ignore_ascii_case(ext)
    {
        hint_file_name.to_string()
    } else if !marker.file_name.trim().is_empty()
        && document_formats::extension(&marker.file_name).eq_ignore_ascii_case(ext)
    {
        marker.file_name
    } else {
        format!("{hash}.{ext}")
    };
    Ok(RemoteBookResolution::Ready(RemoteBookTarget {
        object_path,
        extension: ext.clone(),
        bytes: marker.bytes,
        file_name,
    }))
}

#[tauri::command]
pub async fn cloud_book_download_preview(
    app: AppHandle,
    book_hashes: Vec<String>,
) -> Result<BookDownloadPreview> {
    commands::ensure_interactive_foreground(&app);
    let hashes = unique_hashes(book_hashes)?;
    commands::load_once(&app).await?;
    let Some(connection) = commands::current_connection(&app)? else {
        return Err(Failure::new(FailureCode::ConnectionRequired));
    };
    if !commands::native_ready_force(&app).await {
        return Err(Failure::new(FailureCode::NativeBridgeUnavailable));
    }
    let expected_connection = connection.connection_id.clone();
    let disk = sync_disk(&app)?;
    let app_for_load = app.clone();
    let (session, password) = engine::blocking(move || {
        let session = disk
            .load(&Cancel::default())?
            .ok_or_else(|| Failure::new(FailureCode::ConnectionRequired))?;
        if session.connection_id != expected_connection {
            return Err(Failure::new(FailureCode::ConnectionRequired));
        }
        let password = secrets::load(&app_for_load, &session.connection_id)?;
        Ok((session, password))
    })
    .await?;
    let remote = WebDavRemote::new(
        &session.settings.base_url,
        &session.settings.remote_root,
        super::remote::Credentials {
            username: session.settings.username.clone(),
            app_password: password,
        },
    )?;
    let cancel = app.state::<CloudBookDownloadManager>().begin_preview();
    match engine::read_space(&remote, &cancel).await? {
        Some(space) if space.space_id == session.space.space_id => {}
        _ => return Err(Failure::new(FailureCode::SpaceChanged)),
    }

    let local = load_local_context(&app, &hashes).await?;
    let remote_view = session.remote_view.as_ref();
    let mut shards = BTreeSet::new();
    for hash in &hashes {
        if local.private.contains(hash) || local.present_hashes.contains(hash) {
            continue;
        }
        shards.insert(shard_name(hash).to_string());
    }

    let mut listings = BTreeMap::new();
    let mut shard_errors = BTreeMap::<String, String>::new();
    for shard in shards {
        cancel.check()?;
        match super::books::list_shard(&remote, &shard, &cancel).await {
            Ok(entries) => {
                listings.insert(shard, entries);
            }
            Err(error) if error.code == RemoteErrorCode::Cancelled => {
                return Err(Failure::new(FailureCode::Cancelled));
            }
            Err(error) => {
                let failure = remote_failure(error.clone());
                if failure.stop {
                    return Err(error.into());
                }
                shard_errors.insert(shard, failure.code);
            }
        }
    }

    let mut books = Vec::with_capacity(hashes.len());
    let mut total_bytes = 0u64;
    for hash in hashes {
        let remote_meta = remote_view
            .and_then(|view| view.books.get(&hash))
            .map(|book| &book.metadata.value);
        let local_meta = local.local_metadata.get(&hash);
        let title = remote_meta
            .map(|m| m.title.clone())
            .filter(|t| !t.trim().is_empty())
            .or_else(|| local_meta.map(|m| m.title.clone()))
            .unwrap_or_default();
        let creator = remote_meta
            .map(|m| m.creator.clone())
            .filter(|c| !c.trim().is_empty())
            .or_else(|| local_meta.map(|m| m.creator.clone()))
            .unwrap_or_default();
        let hint_name = remote_meta
            .map(|m| m.file_name.clone())
            .filter(|name| !name.trim().is_empty())
            .or_else(|| local_meta.map(|m| m.file_name.clone()))
            .unwrap_or_default();

        if local.private.contains(&hash) {
            books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some("private-shelf".into()),
            });
            continue;
        }
        if local.present_hashes.contains(&hash) {
            books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some("already-local".into()),
            });
            continue;
        }
        cancel.check()?;
        let shard = shard_name(&hash);
        if let Some(code) = shard_errors.get(shard) {
            books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some(code.clone()),
            });
            continue;
        }
        let empty = BTreeMap::new();
        let entries = listings.get(shard).unwrap_or(&empty);
        let resolved = resolve_remote_book(
            &remote,
            &hash,
            &hint_name,
            &session.space.space_id,
            entries,
            &cancel,
        )
        .await;
        match resolved {
            Ok(RemoteBookResolution::Ready(target)) => {
                total_bytes = total_bytes.saturating_add(target.bytes);
                books.push(BookDownloadPreviewBook {
                    content_hash: hash,
                    title,
                    creator,
                    file_name: target.file_name,
                    extension: target.extension,
                    bytes: target.bytes,
                    ready: true,
                    code: None,
                });
            }
            Ok(RemoteBookResolution::NotUploaded) => books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some("not-uploaded".into()),
            }),
            Ok(RemoteBookResolution::Incomplete) => books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some("remote-incomplete".into()),
            }),
            Ok(RemoteBookResolution::Conflict) => books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some("remote-conflict".into()),
            }),
            Ok(RemoteBookResolution::Failed(code)) => books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some(code),
            }),
            Err(error) => books.push(BookDownloadPreviewBook {
                content_hash: hash,
                title,
                creator,
                file_name: hint_name,
                extension: String::new(),
                bytes: 0,
                ready: false,
                code: Some(error.code),
            }),
        }
    }

    Ok(BookDownloadPreview {
        connection_id: connection.connection_id,
        books,
        total_bytes,
    })
}

#[tauri::command]
pub async fn cloud_book_download(
    app: AppHandle,
    job_id: String,
    book_hashes: Vec<String>,
    on_progress: Channel<BookDownloadProgress>,
) -> Result<BookDownloadResult> {
    if !valid_canonical_uuid(&job_id) {
        return Err(Failure::new(FailureCode::InvalidConfig));
    }
    let hashes = unique_hashes(book_hashes)?;
    let epoch = commands::upload_start_epoch(&app)?;
    commands::load_once(&app).await?;
    let Some(connection) = commands::current_connection(&app)? else {
        return Err(Failure::new(FailureCode::ConnectionRequired));
    };
    let connection_id = connection.connection_id.clone();
    let start = start_download_job(
        &app,
        job_id.clone(),
        connection_id.clone(),
        hashes.len(),
        epoch,
    )?;
    app.state::<CloudBookDownloadManager>().cancel_preview();
    let job = start.job.clone();
    if !commands::native_ready_force(&app).await {
        return Err(Failure::new(FailureCode::NativeBridgeUnavailable));
    }
    let disk = sync_disk(&app)?;
    let app_for_load = app.clone();
    let expected_connection = connection_id.clone();
    let (session, password) = engine::blocking(move || {
        let session = disk
            .load(&Cancel::default())?
            .ok_or_else(|| Failure::new(FailureCode::ConnectionRequired))?;
        if session.connection_id != expected_connection {
            return Err(Failure::new(FailureCode::ConnectionRequired));
        }
        let password = secrets::load(&app_for_load, &session.connection_id)?;
        Ok((session, password))
    })
    .await?;
    let remote = WebDavRemote::new(
        &session.settings.base_url,
        &session.settings.remote_root,
        super::remote::Credentials {
            username: session.settings.username.clone(),
            app_password: password,
        },
    )?;

    let channel = on_progress.clone();
    let latest = job.clone();
    let progress_sink: ProgressSink = Arc::new(move |progress| {
        if let Ok(mut value) = latest.latest.lock() {
            *value = Some(progress.clone());
        }
        let _ = channel.send(progress);
    });
    let _activity = app
        .state::<DirectoryImportState>()
        .try_acquire_import_activity(format!("cloud-book-download:{job_id}"))
        .map_err(|_| Failure::new(FailureCode::Busy))?;
    let local = load_local_context(&app, &hashes).await?;
    let staging = StagingDirGuard::create(&local.root, &job_id)?;
    let plans = build_plans(&hashes, &local, session.remote_view.as_ref());
    let cancel = job.cancel.clone();
    run_download(
        &app,
        &staging,
        job,
        plans,
        &local.root,
        session.remote_view,
        &remote,
        &connection_id,
        &session.space.space_id,
        progress_sink,
        &cancel,
    )
    .await
}

#[tauri::command]
pub fn cloud_book_download_cancel(app: AppHandle, job_id: String) -> bool {
    if !valid_canonical_uuid(&job_id) {
        return false;
    }
    app.try_state::<CloudBookDownloadManager>()
        .is_some_and(|manager| manager.cancel(&job_id))
}

#[tauri::command]
pub fn cloud_book_download_cancel_preview(app: AppHandle) {
    if let Some(manager) = app.try_state::<CloudBookDownloadManager>() {
        manager.cancel_preview();
    }
}

#[tauri::command]
pub fn cloud_book_download_current(app: AppHandle) -> Option<CurrentBookDownload> {
    app.try_state::<CloudBookDownloadManager>()
        .and_then(|manager| manager.current())
}

#[cfg(test)]
pub(crate) async fn test_resolve_remote_status(
    remote: &WebDavRemote,
    hash: &str,
    hint_file_name: &str,
    space_id: &str,
) -> std::result::Result<&'static str, String> {
    let cancel = Cancel::default();
    let entries = super::books::list_shard(remote, shard_name(hash), &cancel)
        .await
        .map_err(|error| error.code.as_str().to_string())?;
    match resolve_remote_book(remote, hash, hint_file_name, space_id, &entries, &cancel)
        .await
        .map_err(|error| error.code)?
    {
        RemoteBookResolution::Ready(_) => Ok("ready"),
        RemoteBookResolution::NotUploaded => Ok("not-uploaded"),
        RemoteBookResolution::Incomplete => Ok("remote-incomplete"),
        RemoteBookResolution::Conflict => Ok("remote-conflict"),
        RemoteBookResolution::Failed(code) => Err(code),
    }
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn test_run_download<R: Runtime>(
    app: &AppHandle<R>,
    remote: &WebDavRemote,
    hashes: Vec<String>,
    remote_view: Option<crate::portable_state::PortableStateV3>,
    connection_id: &str,
    space_id: &str,
    cancel: Cancel,
) -> Result<BookDownloadResult> {
    let local = load_local_context(app, &hashes).await?;
    let job_id = crate::save_file::new_uuid().unwrap();
    let staging = StagingDirGuard::create(&local.root, &job_id)?;
    let job = Arc::new(DownloadJob {
        job_id,
        connection_id: connection_id.into(),
        cancel: cancel.clone(),
        latest: Mutex::new(None),
    });
    let plans = build_plans(&hashes, &local, remote_view.as_ref());
    let sink: ProgressSink = Arc::new(|_| {});
    run_download(
        app,
        &staging,
        job,
        plans,
        &local.root,
        remote_view,
        remote,
        connection_id,
        space_id,
        sink,
        &cancel,
    )
    .await
}
