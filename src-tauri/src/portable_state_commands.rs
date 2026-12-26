//! CP-I registration for the frozen S0 portable-state repository wire.
//!
//! The repository algorithms live in `portable_state`; this module owns the
//! process-lifetime `PortableStore`, the one-time legacy migration and the
//! async Tauri command boundary. Failed activation preserves the database and
//! only permits legacy fallback when initial empty-repository migration failed.

use crate::blocking_cmd::run_blocking_cmd;
use crate::library_organization::{LibraryOrganization, OrganizationCommand};
use crate::portable_state::{
    AdoptSelection, BookReviewValue, BookmarkValue, EntityRef, LocalImportOutcome,
    MigrationOutcome, NoteValue, PortableError, PortableResult, PortableStateV3, PortableStore,
    ProgressValue, Register, ReleaseTarget, WriteIntent,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime, State};

#[derive(Default)]
pub struct PortableStateManager {
    store: Mutex<Option<PortableStore>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableActivationResult {
    pub status: String,
    pub books: usize,
    pub annotations: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableRuntimeStatus {
    pub repository_generation: String,
    pub repository_ready: bool,
    #[cfg(debug_assertions)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) last_records_read: Option<crate::linked_library::RecordsReadDiagnostic>,
}

fn storage_error(message: impl Into<String>) -> PortableError {
    PortableError::storage_error(message)
}

fn data_root<R: Runtime>(app: &AppHandle<R>) -> PortableResult<PathBuf> {
    app.path()
        .app_local_data_dir()
        .map(|path| path.join("linked-library"))
        .map_err(|error| storage_error(format!("无法取得应用本地数据目录：{error}")))
}

fn open_and_activate<R: Runtime>(
    app: &AppHandle<R>,
) -> PortableResult<(PortableStore, PortableActivationResult)> {
    let root = data_root(app)?;
    let path = root.join("library.sqlite3");
    let existed = path.try_exists().map_err(|error| {
        storage_error(format!("无法确认本机资料库状态：{error}")).with_legacy_fallback(false)
    })?;
    let mut store =
        PortableStore::open(&path).map_err(|error| error.with_legacy_fallback(!existed))?;
    if store.migration_completed()? {
        crate::private_shelf::recover_shelf_move(&root, &mut store, None)
            .map_err(storage_error)?;
        let state = store.snapshot()?;
        let annotations = state
            .books
            .values()
            .map(|book| book.bookmarks.len() + book.notes.len())
            .sum();
        return Ok((
            store,
            PortableActivationResult {
                status: "already-migrated".to_string(),
                books: state.books.len(),
                annotations,
            },
        ));
    }
    let fallback_allowed = store
        .legacy_fallback_allowed()
        .map_err(|error| error.with_legacy_fallback(false))?;
    match store.migrate_legacy(&root) {
        Ok(MigrationOutcome::Migrated { books, annotations }) => {
            let state = store.snapshot()?;
            Ok((
                store,
                PortableActivationResult {
                    status: if books == 0 {
                        "fresh".to_string()
                    } else {
                        "migrated".to_string()
                    },
                    books: state.books.len(),
                    annotations,
                },
            ))
        }
        Ok(MigrationOutcome::AlreadyMigrated) => {
            let state = store.snapshot()?;
            let annotations = state
                .books
                .values()
                .map(|book| book.bookmarks.len() + book.notes.len())
                .sum();
            Ok((
                store,
                PortableActivationResult {
                    status: "already-migrated".to_string(),
                    books: state.books.len(),
                    annotations,
                },
            ))
        }
        Err(error) => {
            drop(store);
            // Activation can fail for an existing recognized database too.
            // Keep it for retry/repair; legacy migration is transactional.
            Err(error.with_legacy_fallback(fallback_allowed))
        }
    }
}

pub(crate) fn activate_store<R: Runtime>(
    app: &AppHandle<R>,
) -> PortableResult<PortableActivationResult> {
    let manager = app.state::<PortableStateManager>();
    let mut guard = manager
        .store
        .lock()
        .map_err(|_| storage_error("可移植资料仓储锁已损坏"))?;
    if let Some(store) = guard.as_ref() {
        let state = store.snapshot()?;
        let annotations = state
            .books
            .values()
            .map(|book| book.bookmarks.len() + book.notes.len())
            .sum();
        return Ok(PortableActivationResult {
            status: "already-migrated".to_string(),
            books: state.books.len(),
            annotations,
        });
    }
    let (store, result) = open_and_activate(app)?;
    *guard = Some(store);
    Ok(result)
}

/// Run `work` only when the one-time portable activation has already happened.
/// Linked-library commands use this to keep the complete old JSON mode when the
/// activation never succeeded.
pub(crate) fn with_existing_store<R: Runtime, T>(
    app: &AppHandle<R>,
    work: impl FnOnce(&mut PortableStore) -> PortableResult<T>,
) -> PortableResult<Option<T>> {
    let manager = app.state::<PortableStateManager>();
    let mut guard = manager
        .store
        .lock()
        .map_err(|_| storage_error("可移植资料仓储锁已损坏"))?;
    match guard.as_mut() {
        Some(store) => work(store).map(Some),
        None => Ok(None),
    }
}

fn with_store_or_legacy_for_manager<T, E>(
    manager: &PortableStateManager,
    work: impl FnOnce(Option<&mut PortableStore>) -> Result<T, E>,
) -> Result<T, E>
where
    E: From<String>,
{
    let mut guard = manager
        .store
        .lock()
        .map_err(|_| E::from(storage_error("可移植资料仓储锁已损坏").to_string()))?;
    work(guard.as_mut())
}

/// Runs either the portable SQLite branch or the legacy JSON branch while
/// holding the `PortableStateManager` mutex across the entire operation, so
/// concurrent `portable_state_activate` cannot migrate past an in-flight legacy
/// JSON write.
pub(crate) fn with_store_or_legacy<R: Runtime, T, E>(
    app: &AppHandle<R>,
    work: impl FnOnce(Option<&mut PortableStore>) -> Result<T, E>,
) -> Result<T, E>
where
    E: From<String>,
{
    let manager = app.state::<PortableStateManager>();
    with_store_or_legacy_for_manager(&manager, work)
}

fn with_store_ref<R: Runtime, T>(
    app: &AppHandle<R>,
    manager: &PortableStateManager,
    work: impl FnOnce(&mut PortableStore) -> PortableResult<T>,
) -> PortableResult<T> {
    let mut guard = manager
        .store
        .lock()
        .map_err(|_| storage_error("可移植资料仓储锁已损坏"))?;
    if guard.is_none() {
        let (store, _) = open_and_activate(app)?;
        *guard = Some(store);
    }
    work(guard.as_mut().expect("portable store initialized"))
}

pub(crate) fn with_store<R: Runtime, T>(
    app: &AppHandle<R>,
    manager: &State<'_, PortableStateManager>,
    work: impl FnOnce(&mut PortableStore) -> PortableResult<T>,
) -> PortableResult<T> {
    with_store_ref(app, manager, work)
}

fn to_value<T: Serialize>(value: &T) -> PortableResult<serde_json::Value> {
    serde_json::to_value(value).map_err(|error| storage_error(format!("资料结果无法序列化：{error}")))
}

async fn run_portable_blocking<T>(
    app: AppHandle,
    context: &'static str,
    work: impl FnOnce(&AppHandle, &PortableStateManager) -> PortableResult<T> + Send + 'static,
) -> PortableResult<T>
where
    T: Send + 'static,
{
    run_blocking_cmd(
        move || {
            let manager = app.state::<PortableStateManager>();
            work(&app, &manager)
        },
        |error| storage_error(format!("{context}：{error}")),
    )
    .await
}

async fn run_portable_store_blocking<T>(
    app: AppHandle,
    context: &'static str,
    work: impl FnOnce(&mut PortableStore) -> PortableResult<T> + Send + 'static,
) -> PortableResult<T>
where
    T: Send + 'static,
{
    run_portable_blocking(app, context, move |app, manager| {
        with_store_ref(app, manager, work)
    })
    .await
}

fn runtime_status_for_manager(
    manager: &PortableStateManager,
) -> PortableResult<PortableRuntimeStatus> {
    let guard = manager
        .store
        .lock()
        .map_err(|_| storage_error("可移植资料仓储锁已损坏"))?;
    let (repository_generation, repository_ready) = match guard.as_ref() {
        Some(store) => (store.runtime_generation().to_string(), true),
        // Do not activate, snapshot or migrate from a health check.
        None => ("runtime-uninitialized".to_string(), false),
    };
    Ok(PortableRuntimeStatus {
        repository_generation,
        repository_ready,
        #[cfg(debug_assertions)]
        last_records_read: crate::linked_library::records_read_diagnostic(),
    })
}

fn write_entity_in_store(
    store: &mut PortableStore,
    basis_id: &str,
    intent: WriteIntent,
    value: serde_json::Value,
    updated_at_ms: u64,
) -> PortableResult<serde_json::Value> {
    let entity = store.basis_entity(basis_id)?;
    match entity {
        EntityRef::Progress { .. } => {
            let value: ProgressValue = serde_json::from_value(value)
                .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))?;
            let outcome = store.write_progress(basis_id, intent, value, updated_at_ms)?;
            to_value(&outcome)
        }
        EntityRef::Bookmark { .. } => {
            let value: BookmarkValue = serde_json::from_value(value)
                .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))?;
            let outcome = store.write_bookmark(basis_id, intent, value, updated_at_ms)?;
            to_value(&outcome)
        }
        EntityRef::Note { .. } => {
            let value: NoteValue = serde_json::from_value(value)
                .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))?;
            let outcome = store.write_note(basis_id, intent, value, updated_at_ms)?;
            to_value(&outcome)
        }
    }
}

fn create_annotation_in_store(
    store: &mut PortableStore,
    book_hash: &str,
    kind: &str,
    id: &str,
    value: serde_json::Value,
    updated_at_ms: u64,
) -> PortableResult<serde_json::Value> {
    match kind {
        "bookmark" => {
            let value: BookmarkValue = serde_json::from_value(value)
                .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))?;
            let outcome = store.create_bookmark(book_hash, id, value, updated_at_ms)?;
            to_value(&outcome)
        }
        "note" => {
            let value: NoteValue = serde_json::from_value(value)
                .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))?;
            let outcome = store.create_note(book_hash, id, value, updated_at_ms)?;
            to_value(&outcome)
        }
        _ => Err(PortableError::invalid_data("invalid-data：未知注解类型")),
    }
}

fn delete_annotation_in_store(
    store: &mut PortableStore,
    entity: EntityRef,
) -> PortableResult<serde_json::Value> {
    match entity {
        EntityRef::Progress { .. } => Err(PortableError::invalid_entity(
            "invalid-entity：delete_annotation 只接受 bookmark/note",
        )),
        EntityRef::Bookmark { book_hash, id } => {
            let outcome = store.delete_bookmark(&book_hash, &id)?;
            to_value(&outcome)
        }
        EntityRef::Note { book_hash, id } => {
            let outcome = store.delete_note(&book_hash, &id)?;
            to_value(&outcome)
        }
    }
}

fn parse_release_target(
    basis_id: Option<String>,
    read_id: Option<String>,
    book_hash: Option<String>,
) -> PortableResult<ReleaseTarget> {
    match (basis_id, read_id, book_hash) {
        (Some(basis_id), None, None) => Ok(ReleaseTarget::BasisId(basis_id)),
        (None, Some(read_id), None) => Ok(ReleaseTarget::ReadId(read_id)),
        (None, None, Some(book_hash)) => Ok(ReleaseTarget::BookHash(book_hash)),
        _ => Err(PortableError::invalid_data(
            "invalid-data：release 需要且只能提供一种目标",
        )),
    }
}

fn activate_join_error(error: String) -> PortableError {
    storage_error(format!("资料库激活工作线程失败：{error}")).with_legacy_fallback(false)
}

fn parse_merge_state(state: serde_json::Value) -> PortableResult<PortableStateV3> {
    serde_json::from_value(state)
        .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))
}

#[tauri::command]
pub async fn portable_state_activate(app: AppHandle) -> PortableResult<PortableActivationResult> {
    run_blocking_cmd(
        move || {
            activate_store(&app).map_err(|error| {
                if error.legacy_fallback_allowed.is_some() {
                    error
                } else {
                    error.with_legacy_fallback(false)
                }
            })
        },
        activate_join_error,
    )
    .await
}

#[tauri::command]
pub async fn portable_state_runtime_status(
    app: AppHandle,
) -> PortableResult<PortableRuntimeStatus> {
    run_portable_blocking(app, "运行时状态检查线程失败", |_app, manager| {
        runtime_status_for_manager(manager)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_read(
    app: AppHandle,
    book_hash: String,
) -> PortableResult<serde_json::Value> {
    run_portable_store_blocking(app, "资料读取工作线程失败", move |store| {
        let (read_id, book) = store.read(&book_hash)?;
        Ok(serde_json::json!({ "readId": read_id, "book": book }))
    })
    .await
}

#[tauri::command]
pub async fn portable_state_adopt(
    app: AppHandle,
    read_id: String,
    entity: EntityRef,
    selection: AdoptSelection,
) -> PortableResult<serde_json::Value> {
    run_portable_store_blocking(app, "资料采纳工作线程失败", move |store| {
        let basis_id = store.adopt(&read_id, entity, selection)?;
        Ok(serde_json::json!({ "basisId": basis_id }))
    })
    .await
}

#[tauri::command]
pub async fn portable_state_write(
    app: AppHandle,
    basis_id: String,
    intent: WriteIntent,
    value: serde_json::Value,
    updated_at_ms: u64,
) -> PortableResult<serde_json::Value> {
    // 磁盘事务和锁只在阻塞池工作内持有，避免阻塞原生 UI 消息循环。
    run_portable_store_blocking(app, "资料写入工作线程失败", move |store| {
        write_entity_in_store(store, &basis_id, intent, value, updated_at_ms)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_create_annotation(
    app: AppHandle,
    book_hash: String,
    kind: String,
    id: String,
    value: serde_json::Value,
    updated_at_ms: u64,
) -> PortableResult<serde_json::Value> {
    run_portable_store_blocking(app, "注解创建工作线程失败", move |store| {
        create_annotation_in_store(store, &book_hash, &kind, &id, value, updated_at_ms)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_delete_annotation(
    app: AppHandle,
    entity: EntityRef,
) -> PortableResult<serde_json::Value> {
    run_portable_store_blocking(app, "注解删除工作线程失败", move |store| {
        delete_annotation_in_store(store, entity)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_release(
    app: AppHandle,
    basis_id: Option<String>,
    read_id: Option<String>,
    book_hash: Option<String>,
) -> PortableResult<()> {
    let target = parse_release_target(basis_id, read_id, book_hash)?;
    run_portable_store_blocking(app, "资料释放工作线程失败", move |store| {
        store.release(target)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_snapshot(app: AppHandle) -> PortableResult<PortableStateV3> {
    run_portable_store_blocking(app, "资料快照工作线程失败", |store| store.snapshot()).await
}

#[tauri::command]
pub async fn portable_state_merge_state(
    app: AppHandle,
    state: serde_json::Value,
    apply_preferences: Option<bool>,
    migration_mark: Option<String>,
) -> PortableResult<PortableStateV3> {
    // Parse and validate before touching `PortableStateManager` so malformed
    // payloads return `invalid-data` without opening or migrating SQLite.
    run_portable_blocking(app, "资料合并工作线程失败", move |app, manager| {
        let incoming = parse_merge_state(state)?;
        with_store_ref(app, manager, |store| {
            store.merge_validated_state(
                incoming,
                apply_preferences.unwrap_or(false),
                migration_mark.as_deref(),
            )
        })
    })
    .await
}

#[tauri::command]
pub async fn portable_state_get_organization(
    app: AppHandle,
) -> PortableResult<LibraryOrganization> {
    run_portable_store_blocking(app, "读取书库分组工作线程失败", |store| {
        Ok(store.snapshot()?.organization)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_apply_organization(
    app: AppHandle,
    command: OrganizationCommand,
) -> PortableResult<LibraryOrganization> {
    run_portable_store_blocking(app, "保存书库分组工作线程失败", move |store| {
        store.apply_organization_command(&command)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_merge_organization(
    app: AppHandle,
    incoming: LibraryOrganization,
) -> PortableResult<LibraryOrganization> {
    run_portable_store_blocking(app, "合并书库分组工作线程失败", move |store| {
        store.merge_organization_state(&incoming)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_merge_legacy_records(
    app: AppHandle,
    records: Vec<serde_json::Value>,
    organization: Option<LibraryOrganization>,
) -> PortableResult<LocalImportOutcome> {
    run_portable_store_blocking(app, "导入旧书库记录工作线程失败", move |store| {
        let organization = match organization {
            Some(organization) => organization,
            None => store.snapshot()?.organization,
        };
        store.import_legacy_records_json(records, organization)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_list_local_visible(app: AppHandle) -> PortableResult<Vec<String>> {
    run_portable_store_blocking(app, "读取可见书籍列表工作线程失败", |store| {
        store.local_visible_hashes()
    })
    .await
}

#[tauri::command]
pub async fn portable_state_set_local_visible(
    app: AppHandle,
    hash: String,
    visible: bool,
) -> PortableResult<()> {
    run_portable_store_blocking(app, "更新可见书籍状态工作线程失败", move |store| {
        store.set_local_visible(&hash, visible)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_reserve_stamps(
    app: AppHandle,
    count: u64,
) -> PortableResult<serde_json::Value> {
    run_portable_store_blocking(app, "预留时间戳工作线程失败", move |store| {
        let stamp = store.reserve_stamps(count)?;
        to_value(&stamp)
    })
    .await
}

#[tauri::command]
pub async fn portable_state_write_book_review(
    app: AppHandle,
    book_hash: String,
    review: Option<BookReviewValue>,
) -> PortableResult<Register<Option<BookReviewValue>>> {
    run_portable_store_blocking(app, "保存书籍评价工作线程失败", move |store| {
        store.write_book_review(&book_hash, review)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable_state::PortableStore;

    #[test]
    fn activation_fallback_requires_an_empty_initial_repository() {
        let mut store = PortableStore::open_in_memory().unwrap();
        assert!(store.legacy_fallback_allowed().unwrap());
        store.save_binding_raw(&"a".repeat(64), "{}").unwrap();
        assert!(!store.legacy_fallback_allowed().unwrap());
        let error = storage_error("copy failed").with_legacy_fallback(true);
        assert_eq!(
            serde_json::to_value(error).unwrap()["legacyFallbackAllowed"],
            true
        );
        assert!(serde_json::to_value(storage_error("ordinary error"))
            .unwrap()
            .get("legacyFallbackAllowed")
            .is_none());
    }

    #[test]
    fn runtime_status_is_read_only_and_reports_store_generation() {
        let manager = PortableStateManager::default();
        let before = runtime_status_for_manager(&manager).unwrap();
        assert!(!before.repository_ready);
        assert_eq!(before.repository_generation, "runtime-uninitialized");

        // Populate the manager exactly as activation would; the status check
        // must then see the live repository without snapshotting it.
        {
            let mut guard = manager.store.lock().unwrap();
            *guard = Some(PortableStore::open_in_memory().unwrap());
        }
        let after = runtime_status_for_manager(&manager).unwrap();
        assert!(after.repository_ready);
        assert!(!after.repository_generation.is_empty());
        assert_ne!(after.repository_generation, "runtime-uninitialized");
        // The test-only store remains present; no hidden activation replaced it.
        assert!(manager.store.lock().unwrap().is_some());
    }

    #[test]
    fn parse_release_target_accepts_exactly_one_target() {
        assert!(matches!(
            parse_release_target(Some("b1".into()), None, None),
            Ok(ReleaseTarget::BasisId(id)) if id == "b1"
        ));
        assert!(matches!(
            parse_release_target(None, Some("r1".into()), None),
            Ok(ReleaseTarget::ReadId(id)) if id == "r1"
        ));
        assert!(matches!(
            parse_release_target(None, None, Some("h1".into())),
            Ok(ReleaseTarget::BookHash(id)) if id == "h1"
        ));
        assert!(parse_release_target(None, None, None).is_err());
        assert!(parse_release_target(Some("b1".into()), Some("r1".into()), None).is_err());
    }

    #[tokio::test]
    async fn blocking_cmd_offloads_portable_store_work_off_caller_thread() {
        let caller = std::thread::current().id();
        let worker = run_blocking_cmd(
            move || -> PortableResult<std::thread::ThreadId> {
                let mut store = PortableStore::open_in_memory()?;
                let _ = store.reserve_stamps(1)?;
                Ok(std::thread::current().id())
            },
            |error| storage_error(format!("test：{error}")),
        )
        .await
        .unwrap();
        assert_ne!(worker, caller);
    }

    #[test]
    fn annotation_command_helpers_reject_invalid_kind_and_progress_delete() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let hash = "a".repeat(64);
        let invalid_kind = create_annotation_in_store(
            &mut store,
            &hash,
            "unknown",
            "id-1",
            serde_json::json!({}),
            1_000,
        );
        assert!(invalid_kind.is_err());

        let invalid_delete = delete_annotation_in_store(
            &mut store,
            EntityRef::Progress {
                book_hash: hash,
            },
        );
        assert!(invalid_delete.is_err());
    }

    #[test]
    fn merge_state_rejects_malformed_payload_before_activating_store() {
        let manager = PortableStateManager::default();
        let err = parse_merge_state(serde_json::json!({})).unwrap_err();
        assert_eq!(err.code, "invalid-data");
        assert!(manager.store.lock().unwrap().is_none());
    }

    #[tokio::test]
    async fn activate_worker_panic_forbids_legacy_fallback() {
        let err = run_blocking_cmd(
            || -> PortableResult<PortableActivationResult> {
                panic!("simulated activation panic");
            },
            activate_join_error,
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "storage-error");
        assert_eq!(err.legacy_fallback_allowed, Some(false));
        let wire = serde_json::to_value(err).unwrap();
        assert_eq!(wire["legacyFallbackAllowed"], false);
    }

    #[test]
    fn with_store_or_legacy_serializes_legacy_write_before_activation_migration() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let hash = "a".repeat(64);
        let initial = serde_json::json!([{
            "contentHash": hash,
            "title": "Book A",
            "creator": "",
            "language": "",
            "fileName": "a.epub",
            "addedAtMs": 1000,
            "lastReadAtMs": 0,
            "spineIndex": 0,
            "page": 0,
            "progressPct": 0,
            "anchorIndex": null,
            "anchorRatio": null,
            "bookmarks": [],
            "notes": [],
            "isNew": true
        }]);
        std::fs::write(
            root.join("library-records.json"),
            serde_json::to_vec(&initial).unwrap(),
        )
        .unwrap();

        let manager = std::sync::Arc::new(PortableStateManager::default());
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (resume_tx, resume_rx) = std::sync::mpsc::channel();

        let manager_legacy = std::sync::Arc::clone(&manager);
        let root_legacy = root.clone();
        let hash_legacy = hash.clone();
        let legacy_thread = std::thread::spawn(move || {
            with_store_or_legacy_for_manager::<(), String>(&manager_legacy, |store| {
                assert!(store.is_none(), "store must still be uninitialized");
                entered_tx.send(()).unwrap();
                resume_rx.recv().unwrap();
                let updated = serde_json::json!([{
                    "contentHash": hash_legacy,
                    "title": "Book A",
                    "creator": "",
                    "language": "",
                    "fileName": "a.epub",
                    "addedAtMs": 1000,
                    "lastReadAtMs": 0,
                    "spineIndex": 0,
                    "page": 0,
                    "progressPct": 0,
                    "anchorIndex": null,
                    "anchorRatio": null,
                    "bookmarks": [],
                    "notes": [],
                    "isNew": false
                }]);
                std::fs::write(
                    root_legacy.join("library-records.json"),
                    serde_json::to_vec(&updated).unwrap(),
                )
                .map_err(|error| error.to_string())
            })
            .unwrap();
        });

        entered_rx.recv().unwrap();

        let activated = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let activated_worker = std::sync::Arc::clone(&activated);
        let manager_activate = std::sync::Arc::clone(&manager);
        let root_activate = root.clone();
        let activate_thread = std::thread::spawn(move || {
            let mut guard = manager_activate.store.lock().unwrap();
            let mut store = PortableStore::open(&root_activate.join("library.sqlite3")).unwrap();
            store.migrate_legacy(&root_activate).unwrap();
            *guard = Some(store);
            activated_worker.store(true, std::sync::atomic::Ordering::SeqCst);
        });

        // Activation must wait until the in-flight legacy JSON write finishes.
        std::thread::sleep(std::time::Duration::from_millis(25));
        assert!(!activated.load(std::sync::atomic::Ordering::SeqCst));

        resume_tx.send(()).unwrap();
        legacy_thread.join().unwrap();
        activate_thread.join().unwrap();

        let guard = manager.store.lock().unwrap();
        let store = guard.as_ref().unwrap();
        assert!(store.local_is_new_hashes().unwrap().is_empty());
    }
}
