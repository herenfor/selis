//! Local context snapshot, disk-space checks, and atomic per-book publication
//! for WebDAV original-book downloads.

use super::super::{
    books::sync_disk,
    commands, engine,
    model::{Failure, FailureCode, Result},
    remote::Cancel,
    storage::exclude_books,
};
use crate::document_formats;
use crate::linked_library::{self, DeviceBinding, LinkedLibraryWriteState};
use crate::portable_state::{
    self, BookMetadata, PortableBook, PortableStateV3, ProgressState, Register, Stamp,
};
use crate::save_file::{available_space_for, parse_bindings, LocalBinding};
use crate::transfer_policy::SpaceBudget;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Clone)]
pub(super) struct LocalDownloadContext {
    pub(super) root: PathBuf,
    pub(super) local_metadata: BTreeMap<String, BookMetadata>,
    pub(super) present_hashes: BTreeSet<String>,
    pub(super) private: BTreeSet<String>,
}

pub(super) fn binding_stat_present<R: Runtime>(
    app: &AppHandle<R>,
    binding: &LocalBinding,
    root: &Path,
) -> bool {
    if binding.storage_kind == "android-document" {
        let Some(uri) = binding.document_uri.as_deref() else {
            return false;
        };
        if !linked_library::document_source::is_document_uri(uri) {
            return false;
        }
        #[cfg(target_os = "android")]
        {
            return linked_library::document_source::BookSource::Document(uri.to_owned())
                .open(Some(app))
                .is_ok_and(|(_, size)| size > 0);
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = app;
            return true;
        }
    }
    let Ok(path) = binding.source_path(root) else {
        return false;
    };
    let Ok(meta) = fs::metadata(&path) else {
        return false;
    };
    meta.is_file() && meta.len() > 0 && (binding.file_size == 0 || meta.len() == binding.file_size)
}

pub(super) async fn load_local_context<R: Runtime>(
    app: &AppHandle<R>,
    target_hashes: &[String],
) -> Result<LocalDownloadContext> {
    let app = app.clone();
    let local_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| Failure::new(FailureCode::StorageError))?;
    let root = local_dir.join("linked-library");
    let root_for_task = root.clone();
    let targets: BTreeSet<String> = target_hashes.iter().cloned().collect();
    let (local_metadata, present_hashes, private) = engine::blocking(move || {
        let private = crate::private_shelf::private_book_hashes(&local_dir)
            .map_err(|_| Failure::new(FailureCode::StorageError))?;
        let (metadata, raw_bindings) =
            crate::portable_state_commands::with_existing_store(&app, |store| {
                Ok((store.book_source_metadata()?, store.bindings_raw()?))
            })
            .map_err(|_| Failure::new(FailureCode::RepositoryError))?
            .ok_or_else(|| Failure::new(FailureCode::RepositoryNotReady))?;
        let bindings =
            parse_bindings(raw_bindings).map_err(|_| Failure::new(FailureCode::StorageError))?;
        let present_hashes: BTreeSet<String> = targets
            .into_iter()
            .filter(|hash| {
                bindings
                    .get(hash)
                    .is_some_and(|binding| binding_stat_present(&app, binding, &root_for_task))
            })
            .collect();
        Ok((metadata, present_hashes, private))
    })
    .await?;
    Ok(LocalDownloadContext {
        root,
        local_metadata,
        present_hashes,
        private,
    })
}

pub(super) fn check_disk_space(root: &Path, book_bytes: u64) -> std::result::Result<(), &'static str> {
    let budget = SpaceBudget::for_incremental(book_bytes).map_err(|_| "size-limit")?;
    let books_dir = linked_library::writable_books_directory(root).map_err(|_| "storage-error")?;
    let available = available_space_for(&books_dir).map_err(|_| "storage-error")?;
    budget.check(available).map_err(|_| "insufficient-space")
}

fn metadata_mtime_ns(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

/// Build a single-book `PortableStateV3` slice so SQLite only writes this book
/// while still restoring its full cloud progress, bookmarks, notes, folders,
/// custom shelves, and reading activity.
pub(super) fn build_single_book_incoming(
    hash: &str,
    remote_view: Option<&PortableStateV3>,
    local_snapshot: &PortableStateV3,
    private: &BTreeSet<String>,
    fallback_file_name: &str,
    inspected: &linked_library::ImportedMetadata,
    installation_id: &str,
) -> std::result::Result<PortableStateV3, &'static str> {
    let mut books = BTreeMap::new();
    let mut organization = crate::library_organization::empty_organization();
    let mut reading_activity = BTreeMap::new();

    if let Some(view) = remote_view {
        let mut sanitized = view.clone();
        exclude_books(&mut sanitized, private);
        if let Some(remote_book) = sanitized.books.get(hash) {
            books.insert(hash.to_string(), remote_book.clone());
        }
        organization = sanitized.organization;
        reading_activity = sanitized.reading_activity;
    }

    if !books.contains_key(hash) {
        if let Some(existing) = local_snapshot.books.get(hash) {
            books.insert(hash.to_string(), existing.clone());
        } else {
            let title = if inspected.title.trim().is_empty() {
                Path::new(fallback_file_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("未命名书籍")
                    .to_string()
            } else {
                inspected.title.clone()
            };
            let language = (!inspected.language.trim().is_empty())
                .then(|| inspected.language.clone());
            let metadata = BookMetadata {
                title,
                creator: inspected.creator.clone(),
                language,
                file_name: fallback_file_name.to_string(),
                added_at_ms: super::super::model::now_ms().max(1),
            };
            let stamp = Stamp {
                device_id: installation_id.to_string(),
                counter: 1,
            };
            books.insert(
                hash.to_string(),
                PortableBook {
                    metadata: Register {
                        value: metadata,
                        stamp,
                    },
                    progress: ProgressState {
                        versions: Vec::new(),
                    },
                    bookmarks: BTreeMap::new(),
                    notes: BTreeMap::new(),
                    review: None,
                },
            );
        }
    }

    let schema_version =
        portable_state::portable_schema_version(&books, &organization, &reading_activity);
    let state = PortableStateV3 {
        schema_version,
        books,
        organization,
        preferences: None,
        reading_activity,
    };
    portable_state::validate_portable_state(&state).map_err(|_| "storage-error")?;
    Ok(state)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CommitOutcome {
    Downloaded,
    AlreadyLocal,
}

/// Inspect the downloaded staged book, publish it into the managed library
/// without overwriting any existing file, and commit its binding + cloud
/// metadata in one SQLite transaction. Cleans up the published file if SQLite
/// commit fails.
pub(super) fn verify_and_commit_downloaded_book<R: Runtime>(
    app: &AppHandle<R>,
    hash: &str,
    staged_path: &Path,
    display_file_name: &str,
    fallback_title: &str,
    remote_view: Option<&PortableStateV3>,
) -> std::result::Result<CommitOutcome, &'static str> {
    let inspected = document_formats::inspect(staged_path, display_file_name)
        .map_err(|_| "invalid-book")?;
    if inspected.spine.is_empty() {
        return Err("invalid-book");
    }

    let local_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "storage-error")?;
    let root = local_dir.join("linked-library");
    let write_state = app.state::<LinkedLibraryWriteState>();
    let _write_guard = write_state.0.lock().map_err(|_| "storage-error")?;

    let private = crate::private_shelf::private_book_hashes(&local_dir)
        .map_err(|_| "storage-error")?;
    if private.contains(hash) {
        return Err("private-shelf");
    }

    let (local_snapshot, raw_bindings, installation_id) =
        crate::portable_state_commands::with_existing_store(app, |store| {
            Ok((
                store.snapshot()?,
                store.bindings_raw()?,
                store.installation_id()?,
            ))
        })
        .map_err(|_| "storage-error")?
        .ok_or("storage-error")?;

    let existing_bindings = parse_bindings(raw_bindings).map_err(|_| "storage-error")?;
    if existing_bindings
        .get(hash)
        .is_some_and(|binding| binding_stat_present(app, binding, &root))
    {
        return Ok(CommitOutcome::AlreadyLocal);
    }

    let mut reservations: Vec<DeviceBinding> =
        crate::portable_state_commands::with_existing_store(app, |store| {
            linked_library::load_portable_bindings_from_store(store, &root)
        })
        .map_err(|_| "storage-error")?
        .ok_or("storage-error")?;
    // Do not reserve this book's own stale managed name against itself when
    // restoring a missing local copy; other books and private copies stay reserved.
    reservations.retain(|binding| binding.content_hash != hash);
    let private_copies =
        crate::private_shelf::managed_library_copies(&root).map_err(|_| "storage-error")?;
    reservations.extend(private_copies);

    let title_for_name = if !fallback_title.trim().is_empty() {
        fallback_title
    } else {
        &inspected.title
    };
    let wanted_name = linked_library::library_file_name(display_file_name, title_for_name);
    let (published_name, _file_snapshot) =
        linked_library::publish_staged_copy(&root, staged_path, &wanted_name, &reservations)
            .map_err(|_| "storage-error")?;
    let published_path = linked_library::managed_named_path(&root, &published_name)
        .map_err(|_| "storage-error")?;

    let commit_result: std::result::Result<(), &'static str> = (|| {
        let meta = fs::metadata(&published_path).map_err(|_| "storage-error")?;
        let mut binding = LocalBinding::new_managed(hash, meta.len(), metadata_mtime_ns(&meta));
        binding.managed_file_name = Some(published_name.clone());
        binding.cover_zip_path = inspected.cover_zip_path.clone();
        binding.cover_mime = inspected.cover_mime.clone();
        let binding_raw = serde_json::to_string(&binding).map_err(|_| "storage-error")?;

        let install_id = installation_id
            .filter(|id| portable_state::valid_canonical_uuid(id))
            .unwrap_or_else(|| "00000000-0000-4000-8000-000000000001".to_string());
        let incoming = build_single_book_incoming(
            hash,
            remote_view,
            &local_snapshot,
            &private,
            display_file_name,
            &inspected,
            &install_id,
        )?;

        let outcome = crate::portable_state_commands::with_existing_store(app, |store| {
            let outcome = store.merge_local_import_ref(
                &incoming,
                vec![(hash.to_string(), binding_raw)],
                &BTreeSet::new(),
                false,
            )?;
            if inspected.rich_meta.is_some() {
                let _ = store.save_catalog_metadata(hash, inspected.rich_meta.as_ref());
            }
            Ok(outcome)
        })
        .map_err(|_| "storage-error")?
        .ok_or("storage-error")?;

        if !outcome.imported_books.iter().any(|item| item == hash) {
            return Err("storage-error");
        }
        Ok(())
    })();

    if let Err(code) = commit_result {
        let _ = fs::remove_file(&published_path);
        return Err(code);
    }

    #[cfg(target_os = "android")]
    {
        linked_library::remember_imported_archive(&root, &published_path, hash, display_file_name);
        if let Some(old_uri) = existing_bindings
            .get(hash)
            .and_then(|binding| binding.document_uri.as_deref())
        {
            let kept = existing_bindings.iter().filter_map(|(other_hash, binding)| {
                (other_hash != hash)
                    .then_some(binding.document_uri.as_deref())
                    .flatten()
            });
            linked_library::document_source::release_documents_except(
                app,
                kept,
                std::iter::once(old_uri.to_owned()),
            );
        }
    }

    Ok(CommitOutcome::Downloaded)
}

/// Recompute remaining cloud-only count after books are downloaded, persist it
/// to the cloud-sync sidecar if connected to the same session, and notify the
/// frontend so both the shelf and Settings -> Sync update immediately.
pub(super) async fn sync_cloud_only_count_after_download<R: Runtime>(
    app: &AppHandle<R>,
    connection_id: &str,
    remote_view: Option<&PortableStateV3>,
) {
    // Serialize sidecar updates against background metadata sync rounds so a
    // concurrent round cannot lose its newer remote_view or seen devices.
    let _gate = commands::lock_sync_gate(app).await;
    let app_clone = app.clone();
    let expected_connection = connection_id.to_string();
    let fallback_books: BTreeSet<String> = remote_view
        .map(|view| view.books.keys().cloned().collect())
        .unwrap_or_default();
    let remaining = engine::blocking(move || {
        let local_dir = app_clone
            .path()
            .app_local_data_dir()
            .map_err(|_| Failure::new(FailureCode::StorageError))?;
        let private = crate::private_shelf::private_book_hashes(&local_dir)
            .map_err(|_| Failure::new(FailureCode::StorageError))?;
        let bound = crate::portable_state_commands::with_existing_store(&app_clone, |store| {
            store.locally_bound_hashes()
        })
        .map_err(|_| Failure::new(FailureCode::RepositoryError))?
        .unwrap_or_default();

        let disk = sync_disk(&app_clone)?;
        let remaining = match disk.load(&Cancel::default())? {
            Some(mut session) if session.connection_id == expected_connection => {
                let count = session
                    .remote_view
                    .as_ref()
                    .map(|view| {
                        view.books
                            .keys()
                            .filter(|hash| !bound.contains(*hash) && !private.contains(*hash))
                            .count()
                    })
                    .unwrap_or(0);
                if session.cloud_only_book_count != count {
                    session.cloud_only_book_count = count;
                    let _ = disk.save(&session, &Cancel::default());
                }
                count
            }
            _ => fallback_books
                .iter()
                .filter(|hash| !bound.contains(*hash) && !private.contains(*hash))
                .count(),
        };
        Ok(remaining)
    })
    .await
    .unwrap_or(0);

    commands::note_books_downloaded(app, connection_id, remaining);
}
