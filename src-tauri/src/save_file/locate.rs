//! Locate original book bytes for a prepared import. No library writes happen here.
use super::commands::{FileTask, build_prepare_preview, library_root};
use super::{
    LocateMissingProgress, LocateMissingSource, PROGRESS_INTERVAL, PreparedAttachment,
    PreparedImport, SaveFileError, SaveFileLocateResult, SaveFileLocation, sha256_file_cancellable,
};
use crate::android_uri_bridge::{RestrictedReadError, RestrictedReader};
use crate::directory_import::types::{DirectorySource, EntrySource};
use crate::document_formats;
use crate::linked_library::{HashingWriter, epub_meta::inspect_book};
use crate::portable_state_commands::with_existing_store;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Instant;
use tauri::ipc::Channel;
use tauri::{AppHandle, Runtime};

const BOOK_LIMIT: u64 = crate::transfer_policy::LAN_TRANSFER_BYTE_LIMIT;

fn candidates<R: Runtime>(
    app: &AppHandle<R>,
    source: LocateMissingSource,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<(String, EntrySource)>, SaveFileError> {
    match source {
        LocateMissingSource::Directory { location } => {
            let source = match location {
                SaveFileLocation::Path { path } => DirectorySource::Path { path },
                SaveFileLocation::Uri { uri } => DirectorySource::TreeUri { uri },
            };
            // Reuse folder import's picker authorization, root checks and SAF bridge.
            let source = crate::directory_import::commands::picked_source(app, &source)
                .map_err(SaveFileError::invalid_request)?;
            let scan = crate::directory_import::job::scan_source(
                app,
                &source,
                Some(&library_root(app)?),
                cancelled,
            )
            .map_err(SaveFileError::invalid_request)?;
            if scan.cancelled {
                return Err(SaveFileError::cancelled());
            }
            Ok(scan
                .entries
                .into_iter()
                .map(|entry| (entry.epub.file_name, entry.source))
                .collect())
        }
        LocateMissingSource::Files { locations } => {
            #[cfg(target_os = "android")]
            let multiple = locations.len() > 1;
            let mut files = Vec::new();
            for location in locations {
                if cancelled() {
                    return Err(SaveFileError::cancelled());
                }
                match location {
                    SaveFileLocation::Path { path } => {
                        let path = PathBuf::from(path);
                        let name = path.file_name().unwrap_or_default().to_string_lossy();
                        if document_formats::supported(&name) {
                            files.push((name.into_owned(), EntrySource::Path(path)));
                        }
                    }
                    SaveFileLocation::Uri { uri } => {
                        if !uri.starts_with("content://") {
                            return Err(SaveFileError::invalid_request(
                                "文件来源必须是 content:// URI",
                            ));
                        }
                        // Never guess a name from an opaque URI or retain a batch of FDs.
                        #[cfg(target_os = "android")]
                        let name = if multiple {
                            crate::android_uri_bridge::open_content_uri(app, &uri)
                                .ok()
                                .and_then(|reader| reader.display_name().map(str::to_owned))
                                .unwrap_or_default()
                        } else {
                            String::new()
                        };
                        #[cfg(not(target_os = "android"))]
                        let name = String::new();
                        if name.is_empty() || document_formats::supported(&name) {
                            files.push((name, EntrySource::TreeUri(uri)));
                        }
                    }
                }
            }
            Ok(files)
        }
    }
}

fn stage_candidate<R: Runtime>(
    app: &AppHandle<R>,
    source: EntrySource,
    staging: &Path,
    missing: &BTreeMap<&str, &str>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Option<PreparedAttachment>, SaveFileError> {
    let (mut reader, expected) = match source {
        EntrySource::Path(path) => {
            let Ok(meta) = fs::symlink_metadata(&path) else {
                return Ok(None);
            };
            if !meta.is_file() || meta.len() == 0 || meta.len() > BOOK_LIMIT {
                return Ok(None);
            }
            let hash = match sha256_file_cancellable(&path, cancelled) {
                Ok(hash) if missing.contains_key(hash.as_str()) => hash,
                Err(error) if error.code == "cancelled" => return Err(error),
                _ => return Ok(None),
            };
            // Hash again while staging: a change after the first pass is not a match.
            let Ok(file) = File::open(path) else {
                return Ok(None);
            };
            let reader = RestrictedReader::from_file(file, 0, -1)
                .map_err(|error| SaveFileError::storage_error(error.to_string()))?;
            (reader, Some(hash))
        }
        EntrySource::TreeUri(uri) => {
            #[cfg(target_os = "android")]
            {
                let Ok(reader) = crate::android_uri_bridge::open_content_uri(app, &uri) else {
                    return Ok(None);
                };
                (reader, None)
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = (app, uri);
                return Err(SaveFileError::unsupported_platform(
                    "content URI 查找只在 Android 可用",
                ));
            }
        }
    };
    if reader
        .declared_length()
        .is_some_and(|size| size == 0 || size > BOOK_LIMIT)
    {
        return Ok(None);
    }
    // A single temporary file is automatically removed on mismatch, failure or cancel.
    let mut temp = tempfile::NamedTempFile::new_in(staging)?;
    let mut writer = HashingWriter::with_limit(temp.as_file_mut(), BOOK_LIMIT);
    let bytes = match reader.copy_limited_to(&mut writer, cancelled) {
        Ok(bytes) => bytes,
        Err(RestrictedReadError::Cancelled) => return Err(SaveFileError::cancelled()),
        Err(RestrictedReadError::PrematureEof { .. } | RestrictedReadError::AndroidBridge(_)) => {
            return Ok(None);
        }
        Err(_) if writer.exceeded() => return Ok(None),
        Err(error) => return Err(SaveFileError::storage_error(error.to_string())),
    };
    if cancelled() {
        return Err(SaveFileError::cancelled());
    }
    let hash = writer.hash_hex();
    if bytes == 0 || expected.is_some_and(|expected| expected != hash) {
        return Ok(None);
    }
    let Some(name) = missing.get(hash.as_str()) else {
        return Ok(None);
    };
    // Use the original format, not the potentially renamed file's suffix.
    if !inspect_book(temp.path(), name).is_ok_and(|book| !book.spine.is_empty()) {
        return Ok(None);
    }
    let extension = document_formats::extension(name).to_ascii_lowercase();
    let staging_path = staging.join(format!("{hash}.{extension}"));
    temp.as_file().sync_all()?;
    temp.persist(&staging_path).map_err(|error| error.error)?;
    Ok(Some(PreparedAttachment {
        content_hash: hash.clone(),
        staging_path,
        bytes,
        sha256: hash,
    }))
}

pub(super) fn locate<R: Runtime>(
    app: &AppHandle<R>,
    task: &FileTask,
    prepared: &mut PreparedImport,
    source: LocateMissingSource,
    target_hash: Option<String>,
    on_progress: Channel<LocateMissingProgress>,
) -> Result<SaveFileLocateResult, SaveFileError> {
    let cancelled = || task.cancelled.load(Ordering::Acquire);
    let mut progress = LocateMissingProgress {
        scanned_files: 0,
        total_files: None,
        matched_books: 0,
    };
    let _ = on_progress.send(progress.clone());
    let eligible = with_existing_store(app, |store| prepared.eligible_hashes(store))?
        .ok_or_else(|| SaveFileError::storage_error("可移植资料仓储尚未激活"))?;
    let mut missing = BTreeMap::new();
    for (hash, book) in &prepared.incoming.books {
        if eligible.contains(hash) || target_hash.as_ref().is_some_and(|target| target != hash) {
            continue;
        }
        let name = book.metadata.value.file_name.as_str();
        let name = if document_formats::supported(name) {
            name
        } else {
            "book.epub"
        };
        missing.insert(hash.as_str(), name);
    }
    if target_hash.is_some() && missing.is_empty() {
        return Err(SaveFileError::invalid_request(
            "targetHash 不属于当前缺失书籍",
        ));
    }
    let mut files = if missing.is_empty() {
        Vec::new()
    } else {
        candidates(app, source, &cancelled)?
    };
    let names: BTreeSet<_> = missing.values().map(|name| name.to_lowercase()).collect();
    files.sort_by_cached_key(|(name, _)| !names.contains(&name.to_lowercase()));
    progress.total_files = Some(files.len());
    let mut last = Instant::now();
    let _ = on_progress.send(progress.clone());
    for (_, file) in files {
        if cancelled() {
            return Err(SaveFileError::cancelled());
        }
        let attachment = stage_candidate(app, file, &prepared.staging_dir, &missing, &cancelled)?;
        progress.scanned_files += 1;
        let matched = attachment.is_some();
        if let Some(attachment) = attachment {
            missing.remove(attachment.content_hash.as_str());
            prepared.total_uncompressed_bytes += attachment.bytes;
            prepared.attachments.push(attachment);
            progress.matched_books += 1;
            if missing.is_empty() {
                break;
            }
        }
        if matched || last.elapsed() >= PROGRESS_INTERVAL {
            let _ = on_progress.send(progress.clone());
            last = Instant::now();
        }
    }
    let _ = on_progress.send(progress.clone());
    if cancelled() {
        return Err(SaveFileError::cancelled());
    }
    let preview = build_prepare_preview(app, &task.job_id, prepared)?;
    let remaining_missing_count = preview
        .skipped_books
        .iter()
        .filter(|book| book.reason == "not-local")
        .count();
    Ok(SaveFileLocateResult {
        preview,
        matched_count: progress.matched_books,
        scanned_count: progress.scanned_files,
        remaining_missing_count,
    })
}
