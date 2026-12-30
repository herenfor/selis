//! Local SQLite structure identity, independent of portable JSON/LAN versions.
use super::error::{PortableError, PortableResult};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, MAIN_DB};
use std::{path::Path, time::Duration};

// Local SQLite versions (not program, portable JSON, organization or LAN versions):
// 0: known historical six/seven-table unmarked DB; recognize first, then convert.
// 1: stamped schema allowing hidden/unbound sync records. -> 2: Backup API,
//    purge unbound books in one transaction, write user_version=2 last.
// 2: local-owned book data; deletion purges all book state. Reopen is read-only
//    with respect to conversion.
// 3: local reader compatibility gate for readable managed filenames and a
//    selectable books root. 2 -> 3 backs up and changes only user_version;
//    it MUST NOT rerun the old purge. No portable/LAN/WebDAV version changes.
// 4: TXT/comic source and encoded virtual chapter identities. Back up then mark; no row rewrite.
// 5: FB2 sources and deterministic virtual chapter/resource identities.
//    4 -> 5 backs up then marks only; never repeats the historical row purge.
// 6: pure highlights and note style/color. 5 -> 6 backs up then marks only;
//    older clients must refuse these annotation values, never purge/rewrite them.
// 7: MOBI/AZW3 source identities. 6 -> 7 backs up then marks only; a version 6
//    client must refuse a 7 database rather than interpreting Kindle locations.
// 8: nested folder parent relations. 7 -> 8 backs up then marks only; a 7 client
//    must refuse an 8 database rather than dropping parentId and flattening.
// 9: offline PDF source metadata and progress anchors.
// 10: local reading-letter daily activity table (`reading_activity`). 9 -> 10 backs
//     up via Backup API, adds `reading_activity`, and updates user_version without rewriting rows.
// 11: derived book metadata and user tags, local to each shelf.
// 12: manual reading status (`reading_status`) on the local `book_local_catalog`.
//     11 -> 12 backs up, then adds the nullable column in place; no row rewrite.
// 13: portable custom shelves (`organization.shelves`, schema v3) and per-device
//     G-Counter reading activity (`reading_activity_devices`). 12 -> 13 backs up
//     via Backup API, creates `reading_activity_devices`, moves any existing local
//     `reading_activity` rows under this installation's `installationId`, and stamps 13.
// 14: portable per-book ratings & reviews (`book_reviews`). 13 -> 14 backs up
//     via Backup API, creates `book_reviews`, and stamps 14 without rewriting rows.
// 15: custom-shelf nested folders & book placements (`organization.shelves.*.folders`
//     / `bookFolders`, org schema v4). 14 -> 15 backs up via Backup API and stamps 15
//     without rewriting rows; a v14 client refuses v15 instead of silently dropping
//     custom-shelf folder fields on deserialization.
const SCHEMA_VERSION: i64 = 15;
const MAX_RETAINED_SCHEMA_BACKUPS: usize = 2;
const DIRECTORY_TABLE: &str = "directory_bindings";
const READING_ACTIVITY_TABLE: &str = "reading_activity";
const READING_ACTIVITY_DEVICES_TABLE: &str = "reading_activity_devices";
const CATALOG_TABLE: &str = "book_local_catalog";
const BOOK_REVIEWS_TABLE: &str = "book_reviews";
/// v11 `book_local_catalog`: recognized so an existing shelf upgrades in place.
const CATALOG_TABLE_V11_DDL: &str = "CREATE TABLE book_local_catalog (hash TEXT PRIMARY KEY NOT NULL,
                 meta_version INTEGER NOT NULL,
                 rich_meta_json TEXT,
                 tags_json TEXT)";
const TABLES: &[(&str, &str)] = &[
    (
        "book_meta",
        "CREATE TABLE book_meta (hash TEXT PRIMARY KEY NOT NULL,
                 json TEXT NOT NULL)",
    ),
    (
        "progress",
        "CREATE TABLE progress (hash TEXT PRIMARY KEY NOT NULL,
                 json TEXT NOT NULL,
                 local_revision INTEGER NOT NULL)",
    ),
    (
        "annotations",
        "CREATE TABLE annotations (hash TEXT NOT NULL,
                 kind TEXT NOT NULL,
                 id TEXT NOT NULL,
                 json TEXT NOT NULL,
                 local_revision INTEGER NOT NULL,
                 PRIMARY KEY (hash, kind, id))",
    ),
    (
        "organization",
        "CREATE TABLE organization (key TEXT PRIMARY KEY NOT NULL,
                 json TEXT NOT NULL)",
    ),
    (
        "device_bindings",
        "CREATE TABLE device_bindings (hash TEXT PRIMARY KEY NOT NULL,
                 json TEXT NOT NULL)",
    ),
    (
        "local_meta",
        "CREATE TABLE local_meta (key TEXT PRIMARY KEY NOT NULL,
                 json TEXT NOT NULL)",
    ),
    (
        "directory_bindings",
        "CREATE TABLE directory_bindings (directory_key TEXT PRIMARY KEY NOT NULL,
                 folder_id TEXT NOT NULL)",
    ),
    (
        "reading_activity",
        "CREATE TABLE reading_activity (date_key TEXT NOT NULL,
                 book_hash TEXT NOT NULL,
                 seconds INTEGER NOT NULL,
                 hours_json TEXT NOT NULL,
                 first_minute INTEGER,
                 last_minute INTEGER,
                 PRIMARY KEY (date_key, book_hash))",
    ),
    (
        CATALOG_TABLE,
        "CREATE TABLE book_local_catalog (hash TEXT PRIMARY KEY NOT NULL,
                 meta_version INTEGER NOT NULL,
                 rich_meta_json TEXT,
                 tags_json TEXT,
                 reading_status TEXT)",
    ),
    (
        READING_ACTIVITY_DEVICES_TABLE,
        "CREATE TABLE reading_activity_devices (device_id TEXT NOT NULL,
                 date_key TEXT NOT NULL,
                 book_hash TEXT NOT NULL,
                 seconds INTEGER NOT NULL,
                 hours_json TEXT NOT NULL,
                 first_minute INTEGER,
                 last_minute INTEGER,
                 PRIMARY KEY (device_id, date_key, book_hash))",
    ),
    (
        BOOK_REVIEWS_TABLE,
        "CREATE TABLE book_reviews (hash TEXT PRIMARY KEY NOT NULL,
                 json TEXT NOT NULL)",
    ),
];

fn normalized_ddl(sql: &str) -> String {
    sql.chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect::<String>()
        .to_ascii_lowercase()
}

pub(crate) fn open_sqlite(path: impl AsRef<Path>, flags: OpenFlags) -> rusqlite::Result<Connection> {
    let connection = Connection::open_with_flags(path, flags)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    // Read-only connections read the live WAL but cannot change the journal mode
    // of a legacy database they may inspect before its first writable open.
    if !flags.contains(OpenFlags::SQLITE_OPEN_READ_ONLY) {
        connection.pragma_update(None, "journal_mode", "WAL")?;
    }
    Ok(connection)
}

pub(super) fn initialize(connection: &mut Connection) -> PortableResult<()> {
    connection.set_transaction_behavior(TransactionBehavior::Immediate);
    connection.execute_batch("PRAGMA foreign_keys = ON;")?;
    let database_path = connection
        .path()
        .filter(|path| !path.is_empty())
        .map(str::to_owned);
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = transaction.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version > SCHEMA_VERSION {
        return Err(PortableError::unsupported_database_version(format!(
            "本机资料库结构版本{version}高于当前支持的{SCHEMA_VERSION}，请使用较新版本的阅读器"
        )));
    }
    let objects = {
        let mut statement = transaction.prepare(
            "SELECT name, type, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name"
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let fresh = version == 0 && objects.is_empty();
    let has_directory = objects.iter().any(|(name, _, _)| name == DIRECTORY_TABLE);
    let has_reading_activity = objects.iter().any(|(name, _, _)| name == READING_ACTIVITY_TABLE);
    let has_catalog = objects.iter().any(|(name, _, _)| name == CATALOG_TABLE);
    let has_reading_activity_devices = objects
        .iter()
        .any(|(name, _, _)| name == READING_ACTIVITY_DEVICES_TABLE);
    let has_book_reviews = objects.iter().any(|(name, _, _)| name == BOOK_REVIEWS_TABLE);
    let missing_optional = usize::from(!has_directory && version == 0)
        + usize::from(!has_reading_activity && version < 10)
        + usize::from(!has_catalog && version < 11)
        + usize::from(!has_reading_activity_devices && version < 13)
        + usize::from(!has_book_reviews && version < 14);
    let known = objects.len() == TABLES.len() - missing_optional
        && objects.iter().all(|(name, kind, sql)| {
            kind == "table"
                && TABLES.iter().any(|(expected_name, ddl)| {
                    name == expected_name && (normalized_ddl(sql) == normalized_ddl(ddl)
                        || (*expected_name == CATALOG_TABLE
                            && normalized_ddl(sql) == normalized_ddl(CATALOG_TABLE_V11_DDL)))
                })
        });
    if !fresh && (!known || !(0..=SCHEMA_VERSION).contains(&version)) {
        return Err(PortableError::unrecognized_database_format(
            "本机资料库结构无法识别，原资料已保留",
        ));
    }
    if !fresh && version < SCHEMA_VERSION {
        if let Some(path) = database_path.as_deref() {
            if version < 2 {
                backup_before_v2(Path::new(path))?;
            } else {
                backup_before_version(Path::new(path), SCHEMA_VERSION)?;
            }
        }
    }
    for (name, ddl) in TABLES {
        if fresh
            || (!has_directory && *name == DIRECTORY_TABLE)
            || (!has_reading_activity && *name == READING_ACTIVITY_TABLE)
            || (!has_catalog && *name == CATALOG_TABLE)
            || (!has_reading_activity_devices && *name == READING_ACTIVITY_DEVICES_TABLE)
            || (!has_book_reviews && *name == BOOK_REVIEWS_TABLE)
        {
            transaction.execute_batch(ddl)?;
        }
    }
    add_catalog_reading_status(&transaction)?;
    if !fresh && version < 13 {
        migrate_reading_activity_to_devices(&transaction)?;
    }
    if !fresh && version < 2 {
        super::local_books::purge_unbound(&transaction)?;
    }
    if version < SCHEMA_VERSION {
        transaction.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    transaction.commit()?;
    // Only prune historical pre-upgrade backups AFTER the schema check/upgrade commits cleanly.
    // Running on normal opens too ensures already-upgraded installs clean up older v2..v12 buildup.
    if let Some(path) = database_path.as_deref() {
        prune_old_schema_backups(Path::new(path), MAX_RETAINED_SCHEMA_BACKUPS);
    }
    Ok(())
}

/// Idempotent: fresh databases already carry the column, v11 shelves gain it here.
fn add_catalog_reading_status(connection: &Connection) -> PortableResult<()> {
    let mut statement = connection.prepare("PRAGMA table_info(book_local_catalog)")?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)? == "reading_status" {
            return Ok(());
        }
    }
    connection.execute_batch("ALTER TABLE book_local_catalog ADD COLUMN reading_status TEXT")?;
    Ok(())
}

/// Move legacy single-device `reading_activity` rows into `reading_activity_devices`
/// under this shelf's canonical `installationId` so future syncs can merge cleanly.
fn migrate_reading_activity_to_devices(connection: &Connection) -> PortableResult<()> {
    let has_legacy_rows: bool = connection
        .query_row("SELECT EXISTS(SELECT 1 FROM reading_activity LIMIT 1)", [], |row| row.get::<_, i64>(0))
        .unwrap_or(0)
        != 0;
    if !has_legacy_rows {
        return Ok(());
    }
    let device_id = super::repository::ensure_installation_id_on_connection(connection)?;
    connection.execute(
        "INSERT OR IGNORE INTO reading_activity_devices(
             device_id, date_key, book_hash, seconds, hours_json, first_minute, last_minute
         )
         SELECT ?1, date_key, book_hash, seconds, hours_json, first_minute, last_minute
         FROM reading_activity",
        [&device_id],
    )?;
    connection.execute("DELETE FROM reading_activity", [])?;
    Ok(())
}

fn backup_before_v2(path: &Path) -> PortableResult<()> {
    backup_before_version(path, 2)
}

fn backup_before_version(path: &Path, target: i64) -> PortableResult<()> {
    // The caller holds BEGIN IMMEDIATE: other writers cannot change the source.
    // A separate read connection sees the last committed DB including WAL;
    // backing up the caller's write transaction itself would be SQLITE_LOCKED.
    let source = open_sqlite(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut name = path.as_os_str().to_os_string();
    name.push(format!(
        ".before-v{target}-{}.sqlite",
        super::legacy::random_uuid_v4()?
    ));
    let destination = std::path::PathBuf::from(name);
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&destination)
        .map_err(|e| PortableError::storage_error(format!("转换前备份无法创建：{e}")))?;
    // Let the Backup API initialize the standalone destination. Putting an
    // empty destination into WAL first would pin its page size before copying.
    if let Err(error) = source.backup(
        MAIN_DB,
        &destination,
        None::<fn(rusqlite::backup::Progress)>,
    ) {
        let _ = std::fs::remove_file(&destination);
        return Err(PortableError::storage_error(format!(
            "转换前 SQLite 备份失败：{error}"
        )));
    }
    // Retain the original backup even if subsequent conversion rolls back.
    Ok(())
}

fn parse_schema_backup_version(db_file_name: &str, candidate_name: &str) -> Option<i64> {
    let prefix = format!("{db_file_name}.before-v");
    let rest = candidate_name.strip_prefix(&prefix)?;
    let body = rest.strip_suffix(".sqlite")?;
    let (ver_str, suffix) = body.split_once('-')?;
    if ver_str.is_empty() || suffix.is_empty() || !ver_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    ver_str.parse::<i64>().ok().filter(|v| *v > 0)
}

/// Rolling retention for `<db>.before-v<N>-<uuid>.sqlite` pre-upgrade snapshots.
/// Keeps the newest `keep` backups ordered by `(target_version, modified_time, file_name)`.
/// Best-effort: never fails database opening or shelf moves if an OS lock prevents deletion.
pub(crate) fn prune_old_schema_backups(db_path: &Path, keep: usize) {
    let (Some(parent), Some(db_file_name)) = (db_path.parent(), db_path.file_name().and_then(|n| n.to_str())) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    let mut backups: Vec<(i64, std::time::SystemTime, String, std::path::PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
            continue;
        };
        let Some(target_version) = parse_schema_backup_version(db_file_name, &name) else {
            continue;
        };
        let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        backups.push((target_version, modified, name, path));
    }
    if backups.len() <= keep {
        return;
    }
    backups.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)).then_with(|| b.2.cmp(&a.2)));
    for (_, _, _, old_path) in backups.into_iter().skip(keep) {
        let _ = std::fs::remove_file(&old_path);
        for suffix in ["-wal", "-shm"] {
            let mut sidecar = old_path.as_os_str().to_os_string();
            sidecar.push(suffix);
            let _ = std::fs::remove_file(std::path::PathBuf::from(sidecar));
        }
    }
}

#[cfg(test)]
mod schema_version_tests {
    use super::*;
    use crate::portable_state::PortableStore;
    use std::path::PathBuf;

    fn test_db() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.sqlite");
        (dir, path)
    }

    #[test]
    fn wal_readers_see_committed_snapshots_while_writers_wait_and_commit() {
        let (_dir, path) = test_db();
        let mut writer = PortableStore::open(&path).unwrap();
        writer.reserve_stamps(1).unwrap();
        writer.with_connection_mut(|connection| {
            let mode: String = connection.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
            let timeout: u32 = connection.pragma_query_value(None, "busy_timeout", |r| r.get(0))?;
            assert_eq!((mode.as_str(), timeout), ("wal", 5000));
            Ok(())
        }).unwrap();
        let mut contender = PortableStore::open(&path).unwrap();
        let mut reader = open_sqlite(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mode: String = reader.pragma_query_value(None, "journal_mode", |r| r.get(0)).unwrap();
        let timeout: u32 = reader.pragma_query_value(None, "busy_timeout", |r| r.get(0)).unwrap();
        assert_eq!((mode.as_str(), timeout), ("wal", 5000));
        let snapshot = reader.transaction().unwrap();
        let counter = |db: &Connection| db.query_row(
            "SELECT CAST(json AS INTEGER) FROM local_meta WHERE key='counter'", [], |r| r.get::<_, u64>(0),
        ).unwrap();
        assert_eq!(counter(&snapshot), 1);
        let (ready, started) = std::sync::mpsc::channel();
        let (finished, done) = std::sync::mpsc::channel();
        writer.with_connection_mut(|db| {
            let tx = db.transaction()?;
            tx.execute("UPDATE local_meta SET json='2' WHERE key='counter'", [])?;
            let worker = std::thread::spawn(move || {
                ready.send(()).unwrap();
                finished.send(contender.reserve_stamps(1)).unwrap();
            });
            started.recv().unwrap();
            assert!(matches!(done.recv_timeout(Duration::from_millis(50)), Err(std::sync::mpsc::RecvTimeoutError::Timeout)));
            assert_eq!(counter(&snapshot), 1);
            tx.commit()?;
            worker.join().unwrap();
            assert_eq!(done.recv().unwrap()?.counter, 3);
            Ok(())
        }).unwrap();
        assert_eq!(counter(&snapshot), 1);
        snapshot.commit().unwrap();
        assert_eq!(counter(&reader), 3);
    }

    fn backups(path: &Path) -> Vec<PathBuf> {
        let prefix = format!("{}.before-v2-", path.file_name().unwrap().to_string_lossy());
        std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|p| {
                p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(&prefix)
            })
            .collect()
    }

    #[test]
    fn v10_adds_empty_catalog_and_preserves_reading_activity() {
        let (dir, path) = test_db();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(include_str!("testdata/local-schema-v1.sql")).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == READING_ACTIVITY_TABLE).unwrap().1).unwrap();
        db.execute_batch("PRAGMA user_version=10;
            INSERT INTO reading_activity VALUES ('2025-01-01','a',90,'[]',NULL,NULL);").unwrap();
        drop(PortableStore::open(&path).unwrap());
        let copy = std::fs::read_dir(dir.path()).unwrap().flatten()
            .find(|f| f.file_name().to_string_lossy().contains(&format!(".before-v{SCHEMA_VERSION}-"))).unwrap();
        let backup = Connection::open(copy.path()).unwrap();
        assert_eq!(backup.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), 10);
        assert_eq!(backup.query_row("SELECT seconds FROM reading_activity", [], |r| r.get::<_, i64>(0)).unwrap(), 90);
        assert_eq!(backup.query_row("SELECT count(*) FROM book_meta", [], |r| r.get::<_, i64>(0)).unwrap(), 3);
        assert_eq!(db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), SCHEMA_VERSION);
        assert_eq!(db.query_row("SELECT count(*) FROM reading_activity", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert_eq!(db.query_row("SELECT seconds FROM reading_activity_devices WHERE date_key='2025-01-01' AND book_hash='a'", [], |r| r.get::<_, i64>(0)).unwrap(), 90);
        assert_eq!(db.query_row("SELECT count(*) FROM book_meta", [], |r| r.get::<_, i64>(0)).unwrap(), 3);
        assert_eq!(db.query_row("SELECT count(*) FROM book_local_catalog", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert!(!backup.table_exists(None, CATALOG_TABLE).unwrap());
    }

    #[test]
    fn v12_migrates_reading_activity_to_devices_with_backup() {
        let (dir, path) = test_db();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(include_str!("testdata/local-schema-v1.sql")).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == READING_ACTIVITY_TABLE).unwrap().1).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == CATALOG_TABLE).unwrap().1).unwrap();
        db.execute_batch(
            "PRAGMA user_version=12;
             INSERT INTO reading_activity VALUES ('2026-08-15', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 420, '{\"21\":420}', 1260, 1267);",
        )
        .unwrap();
        let mut store = PortableStore::open(&path).unwrap();
        let copy = std::fs::read_dir(dir.path()).unwrap().flatten()
            .find(|f| f.file_name().to_string_lossy().contains(&format!(".before-v{SCHEMA_VERSION}-")))
            .expect("v12 -> v13 upgrade must write a pre-upgrade SQLite backup");
        let backup = Connection::open(copy.path()).unwrap();
        assert_eq!(backup.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), 12);
        assert_eq!(backup.query_row("SELECT seconds FROM reading_activity", [], |r| r.get::<_, i64>(0)).unwrap(), 420);

        let snap = store.with_connection_mut(|c| crate::reading_letter::load_snapshot(c)).unwrap();
        let hash = "a".repeat(64);
        assert_eq!(snap.log.days["2026-08-15"].books[&hash], 420);
        assert_eq!(snap.log.days["2026-08-15"].hours["21"], 420);
        assert_eq!(snap.log.days["2026-08-15"].first_minute, Some(1260));
        assert_eq!(snap.log.days["2026-08-15"].last_minute, Some(1267));
        let portable = store.snapshot().unwrap();
        assert_eq!(portable.schema_version, 12);
        assert_eq!(portable.reading_activity.len(), 1);
        let (_, by_date) = portable.reading_activity.iter().next().unwrap();
        assert_eq!(by_date["2026-08-15"][&hash].seconds, 420);
    }

    #[test]
    fn prunes_historical_schema_backups_on_upgrade_reopen_and_preserves_on_error() {
        let (dir, path) = test_db();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(include_str!("testdata/local-schema-v1.sql")).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == READING_ACTIVITY_TABLE).unwrap().1).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == CATALOG_TABLE).unwrap().1).unwrap();
        db.execute_batch("PRAGMA user_version=12;").unwrap();

        let db_name = path.file_name().unwrap().to_string_lossy();
        for old_v in [2, 3, 4, 6, 7, 8, 9, 10, 11, 12] {
            std::fs::write(
                dir.path().join(format!("{db_name}.before-v{old_v}-00000000-0000-4000-8000-0000000000{old_v:02}.sqlite")),
                b"dummy",
            )
            .unwrap();
        }
        let unrelated = dir.path().join("keep-me.sqlite");
        std::fs::write(&unrelated, b"user").unwrap();

        // 1. Upgrading v12 -> v13 creates before-v13 and prunes before-v2..v11, leaving only v13 + v12.
        drop(PortableStore::open(&path).unwrap());
        let list_versions = || -> Vec<i64> {
            let mut vers: Vec<i64> = std::fs::read_dir(dir.path())
                .unwrap()
                .flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().to_string();
                    parse_schema_backup_version(&db_name, &name)
                })
                .collect();
            vers.sort();
            vers
        };
        assert_eq!(list_versions(), vec![12, SCHEMA_VERSION]);
        assert!(unrelated.exists());

        // 2. Reopening an already-v13 DB also cleans up any historical buildup immediately.
        for extra_v in [3, 5, 9] {
            std::fs::write(
                dir.path().join(format!("{db_name}.before-v{extra_v}-11111111-1111-4111-8111-1111111111{extra_v:02}.sqlite")),
                b"old",
            )
            .unwrap();
        }
        drop(PortableStore::open(&path).unwrap());
        assert_eq!(list_versions(), vec![12, SCHEMA_VERSION]);

        // 3. A failed/unsupported future schema open must NEVER delete existing backups.
        db.execute_batch("PRAGMA user_version=99;").unwrap();
        std::fs::write(
            dir.path().join(format!("{db_name}.before-v4-22222222-2222-4222-8222-222222222222.sqlite")),
            b"keep-on-error",
        )
        .unwrap();
        assert!(PortableStore::open(&path).is_err());
        assert_eq!(list_versions(), vec![4, 12, SCHEMA_VERSION]);
    }

    #[test]
    fn v11_catalog_gains_reading_status_without_losing_rows() {
        let (_dir, path) = test_db();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(include_str!("testdata/local-schema-v1.sql")).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == READING_ACTIVITY_TABLE).unwrap().1).unwrap();
        db.execute_batch(CATALOG_TABLE_V11_DDL).unwrap();
        db.execute_batch("PRAGMA user_version=11;
            INSERT INTO book_local_catalog VALUES ('a', 1, NULL, '[\"keep\"]');").unwrap();
        let catalog_columns = |conn: &Connection| {
            let mut statement = conn.prepare("PRAGMA table_info(book_local_catalog)").unwrap();
            statement.query_map([], |row| row.get::<_, String>(1)).unwrap()
                .collect::<Result<Vec<_>, _>>().unwrap()
        };
        assert_eq!(catalog_columns(&db), ["hash", "meta_version", "rich_meta_json", "tags_json"]);
        drop(PortableStore::open(&path).unwrap());
        assert_eq!(db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), SCHEMA_VERSION);
        assert_eq!(catalog_columns(&db), ["hash", "meta_version", "rich_meta_json", "tags_json", "reading_status"]);
        assert_eq!(db.query_row("SELECT tags_json FROM book_local_catalog WHERE hash='a'", [], |r| r.get::<_, String>(0)).unwrap(), "[\"keep\"]");
        assert_eq!(db.query_row("SELECT reading_status FROM book_local_catalog WHERE hash='a'", [], |r| r.get::<_, Option<String>>(0)).unwrap(), None);
        // Reopening a migrated shelf neither backs up nor alters the table again.
        drop(PortableStore::open(&path).unwrap());
        assert_eq!(catalog_columns(&db), ["hash", "meta_version", "rich_meta_json", "tags_json", "reading_status"]);
    }

    #[test]
    fn kindle_prior_versions_are_backed_up_without_purging_records() {
        for prior_version in [2, 3, 4, 5, 6, 7, 8, 9] {
        let (_dir, db) = test_db();
        let connection = Connection::open(&db).unwrap();
        connection
            .execute_batch(include_str!("testdata/local-schema-v1.sql"))
            .unwrap();
        connection.execute_batch(&format!("PRAGMA user_version={prior_version}")).unwrap();
        let before: String = connection
            .query_row("SELECT json FROM organization", [], |row| row.get(0))
            .unwrap();
        drop(PortableStore::open(&db).unwrap());
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM book_meta", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            3
        );
        assert_eq!(
            connection
                .query_row("SELECT json FROM organization", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            before
        );
        let prefix = format!("{}.before-v{SCHEMA_VERSION}-", db.file_name().unwrap().to_string_lossy());
        let copies: Vec<_> = std::fs::read_dir(db.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                let name = path.file_name().unwrap().to_string_lossy();
                name.starts_with(&prefix) && name.ends_with(".sqlite")
            })
            .collect();
        assert_eq!(copies.len(), 1);
        let backup = Connection::open(&copies[0]).unwrap();
        assert_eq!(
            backup
                .pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
                .unwrap(),
            prior_version
        );
        drop(PortableStore::open(&db).unwrap());
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM book_meta", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            3
        );
        let copies_after = std::fs::read_dir(db.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                name.starts_with(&prefix) && name.ends_with(".sqlite")
            })
            .count();
        assert_eq!(copies_after, 1);
        drop(backup);
        std::fs::remove_file(&copies[0]).unwrap();
        }
    }

    #[test]
    fn version_one_conversion_keeps_bound_missing_book_and_backs_up_wal() {
        let (_dir, db) = test_db();
        let connection = Connection::open(&db).unwrap();
        connection
            .execute_batch(include_str!("testdata/local-schema-v1.sql"))
            .unwrap();
        // Keep this connection alive: committed WAL must be in the backup.
        connection
            .execute_batch(
                "PRAGMA journal_mode=WAL; UPDATE local_meta SET json='8' WHERE key='counter';",
            )
            .unwrap();
        let store = PortableStore::open(&db).unwrap();
        let state = store.snapshot().unwrap();
        let retained = "c".repeat(64);
        assert_eq!(state.books.keys().collect::<Vec<_>>(), vec![&retained]);
        assert!(crate::library_organization::is_favorite(
            &state.organization,
            &retained
        ));
        assert_eq!(state.organization.folders.len(), 1);
        assert_eq!(state.organization.books.len(), 1);
        assert_eq!(store.counter().unwrap(), 8);
        for table in ["book_meta", "progress", "device_bindings"] {
            assert_eq!(
                connection
                    .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                1
            );
        }
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM annotations", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert_eq!(store.local_is_new_hashes().unwrap(), vec![retained]);
        let paths = backups(&db);
        assert_eq!(paths.len(), 1);
        let backup = Connection::open(&paths[0]).unwrap();
        assert_eq!(
            backup
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            backup
                .query_row("SELECT count(*) FROM book_meta", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            3
        );
        assert_eq!(
            backup
                .query_row("SELECT json FROM local_meta WHERE key='counter'", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            "8"
        );
        drop(backup);
        drop(store);
        drop(PortableStore::open(&db).unwrap());
        assert_eq!(backups(&db), paths);
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
    }

    #[test]
    fn version_one_failure_rolls_back_and_can_retry() {
        let (_dir, db) = test_db();
        let connection = Connection::open(&db).unwrap();
        connection
            .execute_batch(include_str!("testdata/local-schema-v1.sql"))
            .unwrap();
        // A malformed local flag must abort conversion without changing the source.
        connection
            .execute(
                "UPDATE local_meta SET json='null' WHERE key='isNewHashes'",
                [],
            )
            .unwrap();
        let before: String = connection
            .query_row("SELECT json FROM organization", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            PortableStore::open(&db).err().unwrap().code,
            "storage-error"
        );
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM book_meta", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            3
        );
        assert_eq!(
            connection
                .query_row("SELECT json FROM organization", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            before
        );
        assert_eq!(backups(&db).len(), 1);
        connection
            .execute(
                "UPDATE local_meta SET json='[]' WHERE key='isNewHashes'",
                [],
            )
            .unwrap();
        drop(PortableStore::open(&db).unwrap());
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
    }

    #[test]
    fn unmarked_legacy_is_recognized_and_marked() {
        let (_dir, db) = test_db();
        let connection = Connection::open(&db).unwrap();
        connection
            .execute_batch(include_str!("testdata/legacy-schema-v0.sql"))
            .unwrap();
        drop(connection);
        drop(PortableStore::open(&db).unwrap());
        let connection = Connection::open(&db).unwrap();
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
        assert_eq!(
            connection
                .query_row("SELECT json FROM local_meta WHERE key='counter'", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            "7"
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM directory_bindings", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM reading_activity", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        // An unknown schema cannot be hidden by creating the known tables.
        let (_other_dir, unknown) = test_db();
        let connection = Connection::open(&unknown).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE private_data (value TEXT); INSERT INTO private_data VALUES ('keep');",
            )
            .unwrap();
        assert_eq!(
            PortableStore::open(&unknown).err().unwrap().code,
            "unrecognized-database-format"
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM sqlite_schema WHERE type='table'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn marked_highlight_database_reopens_idempotently() {
        let (_dir, db) = test_db();
        drop(PortableStore::open(&db).unwrap());
        let connection = Connection::open(&db).unwrap();
        connection
            .execute("INSERT INTO local_meta VALUES ('counter','9')", [])
            .unwrap();
        drop(connection);
        for _ in 0..2 {
            drop(PortableStore::open(&db).unwrap());
        }
        let connection = Connection::open(&db).unwrap();
        assert_eq!(
            connection
                .query_row("SELECT json FROM local_meta WHERE key='counter'", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            "9"
        );
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
    }

    #[test]
    fn highlight_newer_database_is_rejected_without_changes() {
        let (_dir, db) = test_db();
        let connection = Connection::open(&db).unwrap();
        connection.execute_batch(&format!("PRAGMA user_version={}; CREATE TABLE future_data (value TEXT); INSERT INTO future_data VALUES ('keep');", SCHEMA_VERSION + 1)).unwrap();
        assert_eq!(
            PortableStore::open(&db).err().unwrap().code,
            "unsupported-database-version"
        );
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION + 1
        );
        assert_eq!(
            connection
                .query_row("SELECT value FROM future_data", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            "keep"
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM sqlite_schema WHERE type='table'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
    }

    #[test]
    fn v13_upgrades_to_v14_adding_book_reviews_with_backup() {
        let (dir, path) = test_db();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(include_str!("testdata/local-schema-v1.sql")).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == READING_ACTIVITY_TABLE).unwrap().1).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == CATALOG_TABLE).unwrap().1).unwrap();
        db.execute_batch(TABLES.iter().find(|(name, _)| *name == READING_ACTIVITY_DEVICES_TABLE).unwrap().1).unwrap();
        db.execute_batch("PRAGMA user_version=13;").unwrap();
        let store = PortableStore::open(&path).unwrap();
        let copy = std::fs::read_dir(dir.path()).unwrap().flatten()
            .find(|f| f.file_name().to_string_lossy().contains(&format!(".before-v{SCHEMA_VERSION}-")))
            .expect("v13 -> v14 upgrade must write a pre-upgrade SQLite backup");
        let backup = Connection::open(copy.path()).unwrap();
        assert_eq!(backup.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), 13);
        assert!(!backup.table_exists(None, BOOK_REVIEWS_TABLE).unwrap());
        drop(store);
        assert_eq!(db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), SCHEMA_VERSION);
        assert_eq!(db.query_row("SELECT count(*) FROM book_reviews", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert_eq!(db.query_row("SELECT count(*) FROM book_meta", [], |r| r.get::<_, i64>(0)).unwrap(), 3);
    }

    #[test]
    fn v14_upgrades_to_v15_with_backup_and_no_row_rewrite() {
        let (dir, path) = test_db();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(include_str!("testdata/local-schema-v1.sql")).unwrap();
        for table in [
            READING_ACTIVITY_TABLE,
            CATALOG_TABLE,
            READING_ACTIVITY_DEVICES_TABLE,
            BOOK_REVIEWS_TABLE,
        ] {
            db.execute_batch(TABLES.iter().find(|(name, _)| *name == table).unwrap().1).unwrap();
        }
        db.execute_batch("PRAGMA user_version=14;").unwrap();
        let before_org: String = db
            .query_row("SELECT json FROM organization WHERE key='state'", [], |r| r.get(0))
            .unwrap();
        let store = PortableStore::open(&path).unwrap();
        let copy = std::fs::read_dir(dir.path()).unwrap().flatten()
            .find(|f| f.file_name().to_string_lossy().contains(&format!(".before-v{SCHEMA_VERSION}-")))
            .expect("v14 -> v15 upgrade must write a pre-upgrade SQLite backup");
        let backup = Connection::open(copy.path()).unwrap();
        assert_eq!(backup.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), 14);
        drop(store);
        assert_eq!(db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), SCHEMA_VERSION);
        assert_eq!(
            db.query_row("SELECT json FROM organization WHERE key='state'", [], |r| r.get::<_, String>(0)).unwrap(),
            before_org
        );
        assert_eq!(db.query_row("SELECT count(*) FROM book_meta", [], |r| r.get::<_, i64>(0)).unwrap(), 3);
        // Reopening a v15 database is idempotent and does not write another backup.
        drop(PortableStore::open(&path).unwrap());
        let backup_count = std::fs::read_dir(dir.path()).unwrap().flatten()
            .filter(|f| {
                let name = f.file_name();
                let name = name.to_string_lossy();
                name.contains(&format!(".before-v{SCHEMA_VERSION}-")) && name.ends_with(".sqlite")
            })
            .count();
        assert_eq!(backup_count, 1);
    }
}
