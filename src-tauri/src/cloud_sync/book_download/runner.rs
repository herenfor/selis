//! Streaming download batch runner for WebDAV original books.

use super::{
    commit::{
        check_disk_space, sync_cloud_only_count_after_download,
        verify_and_commit_downloaded_book, CommitOutcome, LocalDownloadContext,
    },
    resolve_remote_book, BookDownloadItem, BookDownloadProgress, BookDownloadResult, DownloadJob,
    ProgressSink, RemoteBookResolution, StagingDirGuard,
};
use crate::cloud_sync::{
    books::{connection_current, list_shard, remote_failure, shard_name, PROGRESS_INTERVAL},
    engine,
    model::{FailureCode, Result},
    remote::{
        is_transient_retryable, wait_retry_backoff, Cancel, RemoteErrorCode, StreamDownloadError,
        StreamDownloadOutcome, WebDavRemote, MAX_TRANSIENT_RETRIES,
    },
};
use crate::portable_state::PortableStateV3;
use crate::transfer_policy::LAN_TRANSFER_BYTE_LIMIT;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{AppHandle, Runtime};

#[derive(Clone)]
struct ProgressEmitter {
    sink: ProgressSink,
    job_id: String,
    connection_id: String,
    index: usize,
    count: usize,
    content_hash: String,
    book_total: u64,
    batch_base: u64,
    batch_total: u64,
    last: Arc<Mutex<Instant>>,
}

impl ProgressEmitter {
    fn new(
        sink: ProgressSink,
        job: &DownloadJob,
        index: usize,
        count: usize,
        content_hash: &str,
        book_total: u64,
        batch_base: u64,
        batch_total: u64,
    ) -> Self {
        Self {
            sink,
            job_id: job.job_id.clone(),
            connection_id: job.connection_id.clone(),
            index,
            count,
            content_hash: content_hash.to_string(),
            book_total,
            batch_base,
            batch_total,
            last: Arc::new(Mutex::new(Instant::now() - PROGRESS_INTERVAL)),
        }
    }

    fn emit(&self, phase: &str, received: u64, force: bool) {
        let Ok(mut last) = self.last.lock() else {
            return;
        };
        if !force && last.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        *last = Instant::now();
        (self.sink)(BookDownloadProgress {
            job_id: self.job_id.clone(),
            connection_id: self.connection_id.clone(),
            phase: phase.to_string(),
            index: self.index,
            count: self.count,
            content_hash: self.content_hash.clone(),
            book_received: received.min(self.book_total),
            book_total: self.book_total,
            batch_received: self.batch_base.saturating_add(received).min(self.batch_total),
            batch_total: self.batch_total,
        });
    }
}

pub(super) struct PlannedBook {
    pub(super) content_hash: String,
    pub(super) title: String,
    pub(super) file_name: String,
    pub(super) bytes: u64,
    pub(super) local_skip: Option<LocalSkip>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum LocalSkip {
    PrivateShelf,
    AlreadyLocal,
}

fn item_for(
    plan: &PlannedBook,
    outcome: &str,
    code: Option<String>,
    bytes: u64,
) -> BookDownloadItem {
    BookDownloadItem {
        content_hash: plan.content_hash.clone(),
        title: plan.title.clone(),
        outcome: outcome.to_string(),
        code,
        bytes,
    }
}

fn stopped_result(
    job_id: &str,
    connection_id: &str,
    plans: &[PlannedBook],
    code: &str,
) -> BookDownloadResult {
    let books: Vec<BookDownloadItem> = plans
        .iter()
        .map(|plan| item_for(plan, "not-attempted", Some(code.to_string()), plan.bytes))
        .collect();
    BookDownloadResult {
        job_id: job_id.to_string(),
        connection_id: connection_id.to_string(),
        status: "stopped".into(),
        not_attempted: books.len(),
        books,
        downloaded: 0,
        already_local: 0,
        failed: 0,
        cancelled: 0,
    }
}

fn cancelled_result(
    job_id: &str,
    connection_id: &str,
    plans: &[PlannedBook],
) -> BookDownloadResult {
    let books: Vec<BookDownloadItem> = plans
        .iter()
        .map(|plan| item_for(plan, "not-attempted", None, plan.bytes))
        .collect();
    BookDownloadResult {
        job_id: job_id.to_string(),
        connection_id: connection_id.to_string(),
        status: "cancelled".into(),
        not_attempted: books.len(),
        books,
        downloaded: 0,
        already_local: 0,
        failed: 0,
        cancelled: 0,
    }
}

pub(super) fn build_plans(
    hashes: &[String],
    local: &LocalDownloadContext,
    remote_view: Option<&PortableStateV3>,
) -> Vec<PlannedBook> {
    hashes
        .iter()
        .map(|hash| {
            let remote_meta = remote_view
                .and_then(|view| view.books.get(hash))
                .map(|book| &book.metadata.value);
            let local_meta = local.local_metadata.get(hash);
            let title = remote_meta
                .map(|m| m.title.clone())
                .filter(|t| !t.trim().is_empty())
                .or_else(|| local_meta.map(|m| m.title.clone()))
                .unwrap_or_default();
            let file_name = remote_meta
                .map(|m| m.file_name.clone())
                .filter(|name| !name.trim().is_empty())
                .or_else(|| local_meta.map(|m| m.file_name.clone()))
                .unwrap_or_default();
            let local_skip = if local.private.contains(hash) {
                Some(LocalSkip::PrivateShelf)
            } else if local.present_hashes.contains(hash) {
                Some(LocalSkip::AlreadyLocal)
            } else {
                None
            };
            PlannedBook {
                content_hash: hash.clone(),
                title,
                file_name,
                bytes: 0,
                local_skip,
            }
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn run_download<R: Runtime>(
    app: &AppHandle<R>,
    staging_dir: &StagingDirGuard,
    job: Arc<DownloadJob>,
    mut plans: Vec<PlannedBook>,
    local_root: &Path,
    remote_view: Option<PortableStateV3>,
    remote: &WebDavRemote,
    connection_id: &str,
    space_id: &str,
    sink: ProgressSink,
    cancel: &Cancel,
) -> Result<BookDownloadResult> {
    let count = plans.len();
    sink(BookDownloadProgress {
        job_id: job.job_id.clone(),
        connection_id: connection_id.to_string(),
        phase: "preparing".into(),
        index: 0,
        count,
        content_hash: String::new(),
        book_received: 0,
        book_total: 0,
        batch_received: 0,
        batch_total: 0,
    });

    if cancel.check().is_err() {
        return Ok(cancelled_result(&job.job_id, connection_id, &plans));
    }

    let mut space_attempt = 0usize;
    loop {
        match engine::read_space(remote, cancel).await {
            Ok(Some(space)) if space.space_id == space_id => break,
            Ok(_) => {
                return Ok(stopped_result(
                    &job.job_id,
                    connection_id,
                    &plans,
                    "space-mismatch",
                ))
            }
            Err(error) if error.code == FailureCode::Cancelled => {
                return Ok(cancelled_result(&job.job_id, connection_id, &plans))
            }
            Err(error) => {
                let retryable = error
                    .remote
                    .as_ref()
                    .is_some_and(|r| is_transient_retryable(r.code));
                if retryable && space_attempt < MAX_TRANSIENT_RETRIES {
                    let retry_after = error.remote.as_ref().and_then(|r| r.retry_after_seconds);
                    if !wait_retry_backoff(space_attempt, retry_after, cancel).await {
                        return Ok(cancelled_result(&job.job_id, connection_id, &plans));
                    }
                    space_attempt += 1;
                    continue;
                }
                return Err(error);
            }
        }
    }

    if !connection_current(app, connection_id).await {
        return Ok(stopped_result(
            &job.job_id,
            connection_id,
            &plans,
            "connection-changed",
        ));
    }

    sink(BookDownloadProgress {
        job_id: job.job_id.clone(),
        connection_id: connection_id.to_string(),
        phase: "checking".into(),
        index: 0,
        count,
        content_hash: String::new(),
        book_received: 0,
        book_total: 0,
        batch_received: 0,
        batch_total: 0,
    });

    // One PROPFIND per shard across all books that still need downloading.
    let shards: BTreeSet<String> = plans
        .iter()
        .filter(|plan| plan.local_skip.is_none())
        .map(|plan| shard_name(&plan.content_hash).to_string())
        .collect();
    let mut listings = BTreeMap::new();
    let mut shard_errors = BTreeMap::<String, String>::new();
    let mut stop_code: Option<String> = None;
    for shard in shards {
        if cancel.check().is_err() {
            return Ok(cancelled_result(&job.job_id, connection_id, &plans));
        }
        match list_shard(remote, &shard, cancel).await {
            Ok(entries) => {
                listings.insert(shard, entries);
            }
            Err(error) if error.code == RemoteErrorCode::Cancelled => {
                return Ok(cancelled_result(&job.job_id, connection_id, &plans));
            }
            Err(error) => {
                let failure = remote_failure(error);
                if failure.stop {
                    stop_code = Some(failure.code);
                    break;
                }
                shard_errors.insert(shard, failure.code);
            }
        }
    }
    if let Some(code) = stop_code {
        return Ok(stopped_result(&job.job_id, connection_id, &plans, &code));
    }

    let mut resolutions = BTreeMap::<String, RemoteBookResolution>::new();
    for plan in &mut plans {
        if plan.local_skip.is_some() {
            continue;
        }
        let shard = shard_name(&plan.content_hash);
        if shard_errors.contains_key(shard) {
            continue;
        }
        if cancel.check().is_err() {
            return Ok(cancelled_result(&job.job_id, connection_id, &plans));
        }
        let empty = BTreeMap::new();
        let entries = listings.get(shard).unwrap_or(&empty);
        let resolved = resolve_remote_book(
            remote,
            &plan.content_hash,
            &plan.file_name,
            space_id,
            entries,
            cancel,
        )
        .await;
        match resolved {
            Ok(RemoteBookResolution::Ready(target)) => {
                plan.bytes = target.bytes;
                if plan.file_name.trim().is_empty() && !target.file_name.trim().is_empty() {
                    plan.file_name = target.file_name.clone();
                }
                resolutions.insert(
                    plan.content_hash.clone(),
                    RemoteBookResolution::Ready(target),
                );
            }
            Ok(other) => {
                resolutions.insert(plan.content_hash.clone(), other);
            }
            Err(error) if error.code == "cancelled" => {
                return Ok(cancelled_result(&job.job_id, connection_id, &plans));
            }
            Err(error) => {
                if error.stop {
                    return Ok(stopped_result(
                        &job.job_id,
                        connection_id,
                        &plans,
                        &error.code,
                    ));
                }
                resolutions.insert(
                    plan.content_hash.clone(),
                    RemoteBookResolution::Failed(error.code),
                );
            }
        }
    }

    let batch_total: u64 = plans
        .iter()
        .filter(|plan| matches!(resolutions.get(&plan.content_hash), Some(RemoteBookResolution::Ready(_))))
        .map(|plan| plan.bytes)
        .sum();

    let mut items = Vec::with_capacity(plans.len());
    let mut processed_bytes = 0u64;
    let mut cancelled = false;
    let mut downloaded_any = false;

    for (index, plan) in plans.iter().enumerate() {
        if cancelled || stop_code.is_some() {
            items.push(item_for(plan, "not-attempted", stop_code.clone(), plan.bytes));
            continue;
        }
        if cancel.check().is_err() {
            cancelled = true;
            items.push(item_for(plan, "cancelled", None, plan.bytes));
            continue;
        }
        if let Some(skip) = plan.local_skip {
            match skip {
                LocalSkip::AlreadyLocal => {
                    items.push(item_for(plan, "already-local", None, plan.bytes));
                }
                LocalSkip::PrivateShelf => {
                    items.push(item_for(
                        plan,
                        "failed",
                        Some("private-shelf".into()),
                        plan.bytes,
                    ));
                }
            }
            continue;
        }
        if let Some(code) = shard_errors.get(shard_name(&plan.content_hash)) {
            items.push(item_for(plan, "failed", Some(code.clone()), plan.bytes));
            continue;
        }
        let target = match resolutions.get(&plan.content_hash) {
            Some(RemoteBookResolution::Ready(target)) => target,
            Some(RemoteBookResolution::NotUploaded) => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("not-uploaded".into()),
                    plan.bytes,
                ));
                continue;
            }
            Some(RemoteBookResolution::Incomplete) => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("remote-incomplete".into()),
                    plan.bytes,
                ));
                continue;
            }
            Some(RemoteBookResolution::Conflict) => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("remote-conflict".into()),
                    plan.bytes,
                ));
                continue;
            }
            Some(RemoteBookResolution::Failed(code)) => {
                items.push(item_for(plan, "failed", Some(code.clone()), plan.bytes));
                continue;
            }
            None => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("not-uploaded".into()),
                    plan.bytes,
                ));
                continue;
            }
        };

        if let Err(code) = check_disk_space(local_root, target.bytes) {
            if code == "insufficient-space" {
                stop_code = Some(code.to_string());
            }
            items.push(item_for(plan, "failed", Some(code.into()), target.bytes));
            processed_bytes = processed_bytes.saturating_add(target.bytes);
            continue;
        }

        let progress = ProgressEmitter::new(
            sink.clone(),
            &job,
            index,
            plans.len(),
            &plan.content_hash,
            target.bytes,
            processed_bytes,
            batch_total,
        );
        progress.emit("downloading", 0, true);

        let staged_path = staging_dir
            .path()
            .join(format!("{}.{}", plan.content_hash, target.extension));
        let _ = tokio::fs::remove_file(&staged_path).await;

        let latest_received = std::sync::atomic::AtomicU64::new(0);
        let stream_result = remote
            .get_stream(
                &target.object_path,
                Some(target.bytes),
                LAN_TRANSFER_BYTE_LIMIT,
                &staged_path,
                cancel,
                |received| {
                    latest_received.store(received, std::sync::atomic::Ordering::Relaxed);
                    progress.emit("downloading", received, false);
                },
                || {
                    progress.emit(
                        "retrying",
                        latest_received.load(std::sync::atomic::Ordering::Relaxed),
                        true,
                    );
                },
            )
            .await;

        let stats = match stream_result {
            Ok(StreamDownloadOutcome::Downloaded(stats)) => stats,
            Ok(StreamDownloadOutcome::Missing) => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("not-uploaded".into()),
                    target.bytes,
                ));
                processed_bytes = processed_bytes.saturating_add(target.bytes);
                continue;
            }
            Ok(StreamDownloadOutcome::SizeMismatch) => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("hash-mismatch".into()),
                    target.bytes,
                ));
                processed_bytes = processed_bytes.saturating_add(target.bytes);
                continue;
            }
            Err(StreamDownloadError::Storage) => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("storage-error".into()),
                    target.bytes,
                ));
                processed_bytes = processed_bytes.saturating_add(target.bytes);
                continue;
            }
            Err(StreamDownloadError::Remote(error)) => {
                if error.code == RemoteErrorCode::Cancelled {
                    cancelled = true;
                    items.push(item_for(plan, "cancelled", None, target.bytes));
                } else {
                    let failure = remote_failure(error);
                    if failure.stop {
                        stop_code = Some(failure.code.clone());
                    }
                    items.push(item_for(
                        plan,
                        "failed",
                        Some(failure.code),
                        target.bytes,
                    ));
                }
                processed_bytes = processed_bytes.saturating_add(target.bytes);
                continue;
            }
        };

        progress.emit("verifying", target.bytes, true);
        if stats.bytes != target.bytes || stats.sha256 != plan.content_hash {
            let _ = tokio::fs::remove_file(&staged_path).await;
            items.push(item_for(
                plan,
                "failed",
                Some("hash-mismatch".into()),
                target.bytes,
            ));
            processed_bytes = processed_bytes.saturating_add(target.bytes);
            continue;
        }

        if cancel.check().is_err() {
            let _ = tokio::fs::remove_file(&staged_path).await;
            cancelled = true;
            items.push(item_for(plan, "cancelled", None, target.bytes));
            processed_bytes = processed_bytes.saturating_add(target.bytes);
            continue;
        }
        if !connection_current(app, connection_id).await {
            let _ = tokio::fs::remove_file(&staged_path).await;
            stop_code = Some("connection-changed".into());
            items.push(item_for(
                plan,
                "failed",
                Some("connection-changed".into()),
                target.bytes,
            ));
            processed_bytes = processed_bytes.saturating_add(target.bytes);
            continue;
        }

        progress.emit("importing", target.bytes, true);
        let commit_app = app.clone();
        let commit_hash = plan.content_hash.clone();
        let commit_staged = staged_path.clone();
        let commit_name = if !plan.file_name.trim().is_empty() {
            plan.file_name.clone()
        } else {
            target.file_name.clone()
        };
        let commit_title = plan.title.clone();
        let commit_view = remote_view.clone();
        let commit = tauri::async_runtime::spawn_blocking(move || {
            verify_and_commit_downloaded_book(
                &commit_app,
                &commit_hash,
                &commit_staged,
                &commit_name,
                &commit_title,
                commit_view.as_ref(),
            )
        })
        .await;
        let _ = tokio::fs::remove_file(&staged_path).await;

        match commit {
            Ok(Ok(CommitOutcome::Downloaded)) => {
                downloaded_any = true;
                items.push(item_for(plan, "downloaded", None, target.bytes));
            }
            Ok(Ok(CommitOutcome::AlreadyLocal)) => {
                items.push(item_for(plan, "already-local", None, target.bytes));
            }
            Ok(Err(code)) => {
                items.push(item_for(plan, "failed", Some(code.into()), target.bytes));
            }
            Err(_) => {
                items.push(item_for(
                    plan,
                    "failed",
                    Some("storage-error".into()),
                    target.bytes,
                ));
            }
        }
        processed_bytes = processed_bytes.saturating_add(target.bytes);
    }

    if downloaded_any {
        sync_cloud_only_count_after_download(app, connection_id, remote_view.as_ref()).await;
    }

    let downloaded = items
        .iter()
        .filter(|item| item.outcome == "downloaded")
        .count();
    let already_local = items
        .iter()
        .filter(|item| item.outcome == "already-local")
        .count();
    let failed = items.iter().filter(|item| item.outcome == "failed").count();
    let cancelled_count = items
        .iter()
        .filter(|item| item.outcome == "cancelled")
        .count();
    let not_attempted = items
        .iter()
        .filter(|item| item.outcome == "not-attempted")
        .count();
    let status = if cancelled {
        "cancelled"
    } else if stop_code.is_some() {
        "stopped"
    } else if failed > 0 {
        "partial"
    } else {
        "completed"
    };
    Ok(BookDownloadResult {
        job_id: job.job_id.clone(),
        connection_id: connection_id.to_string(),
        status: status.into(),
        books: items,
        downloaded,
        already_local,
        failed,
        cancelled: cancelled_count,
        not_attempted,
    })
}
