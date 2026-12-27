//! Explicit reset of the rebuildable full-text index cache.
use super::AiStore;
use rusqlite::{Connection, OpenFlags};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
static RESET_SEQUENCE: AtomicU64 = AtomicU64::new(0);
const CACHE_FILES: [&str; 4] = [
    "ai.sqlite3",
    "ai.sqlite3-wal",
    "ai.sqlite3-shm",
    "ai.sqlite3-journal",
];

pub(super) fn reset(directory: &Path) -> Result<AiStore, String> {
    reset_with(directory, || AiStore::open_with_cache_directory(directory))
}

fn reset_with(
    directory: &Path,
    open: impl FnOnce() -> Result<AiStore, String>,
) -> Result<AiStore, String> {
    // Never discard a database whose schema this build cannot verify.
    let database = AiStore::database_path_in(directory);
    if database.try_exists().map_err(|error| format!("cache-reset-failed: 无法检查索引数据库：{error}"))? {
        verify_reset_source(&database)?;
    }
    fs::create_dir_all(directory).map_err(|error| format!("cache-not-writable: 无法访问索引缓存目录：{error}"))?;
    let backup = directory.join(format!(
        ".index-reset-{}-{}",
        std::process::id(),
        RESET_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&backup).map_err(|error| format!("cache-not-writable: 无法准备索引缓存恢复目录：{error}"))?;
    let mut moved = Vec::new();
    for name in CACHE_FILES {
        let source = directory.join(name);
        if !source.exists() {
            continue;
        }
        if let Err(error) = fs::rename(&source, backup.join(name)) {
            for old in moved.iter().rev() {
                fs::rename(backup.join(old), directory.join(old)).map_err(|restore| {
                    format!(
                        "cache-reset-failed: 重置未完成，旧库还原失败：{restore}；旧文件保留于 {}",
                        backup.display()
                    )
                })?;
            }
            let _ = fs::remove_dir(&backup);
            return Err(format!(
                "cache-reset-busy: 无法关闭或移动索引缓存：{error}；请停止索引任务后重试"
            ));
        }
        moved.push(name);
    }
    match open() {
        Ok(store) => {
            // Also finish leftovers from an interrupted earlier reset, but
            // only after the replacement database has opened successfully.
            finish_backups(directory)?;
            Ok(store)
        }
        Err(error) => {
            // A failed open has released its SQLite connections. Remove only
            // the failed replacement, then put the originals back.
            for name in CACHE_FILES {
                let partial = directory.join(name);
                if partial.exists() {
                    fs::remove_file(partial).map_err(|restore| {
                        format!(
                            "cache-reset-failed: 重置失败，无法移除未完成的新库：{restore}；原库位于 {}",
                            backup.display()
                        )
                    })?;
                }
            }
            for name in &moved {
                fs::rename(backup.join(name), directory.join(name)).map_err(|restore| {
                    format!(
                        "cache-reset-failed: 重置失败，旧库还原失败：{restore}；原文件位于 {}",
                        backup.display()
                    )
                })?;
            }
            let _ = fs::remove_dir(&backup);
            Err(format!("cache-reset-failed: 索引缓存重置失败，原库已还原：{error}"))
        }
    }
}

fn verify_reset_source(database: &Path) -> Result<(), String> {
    let inspected = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|connection| {
            let version = connection.query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))?;
            Ok((connection, version))
        });
    // AI has already verified the separate durable metadata store, so it
    // can repair an unreadable cache. Core has no such proof: leave it in place.
    let (connection, version) = inspected.map_err(|error| format!("cache-reset-failed: 无法确认旧库版本，不能重置索引缓存：{error}"))?;

    if version > super::store::MAX_SUPPORTED_SCHEMA_VERSION {
        return Err(format!("cache-unsupported-version: 索引数据库版本 {version} 高于当前支持版本，请使用新版应用，不能重置"));
    }
    if version < 7 && connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND (name='provider_models' OR name GLOB 'model_*'))",
        [], |row| row.get::<_, bool>(0),
    ).map_err(|error| error.to_string())? {
        return Err("cache-reset-failed: 持久配置尚未安全迁移，不能重置索引缓存".into());
    }
    Ok(())
}

fn finish_backups(directory: &Path) -> Result<(), String> {
    let finish = || -> std::io::Result<()> {
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let Some(suffix) = name.strip_prefix(".index-reset-") else {
                continue;
            };
            let parts: Vec<_> = suffix.split('-').collect();
            if parts.len() != 2
                || !parts
                    .iter()
                    .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
                || !entry.file_type()?.is_dir()
            {
                continue;
            }
            for file in CACHE_FILES {
                let old = entry.path().join(file);
                if old.exists() {
                    fs::remove_file(old)?;
                }
            }
            fs::remove_dir(entry.path())?;
        }
        Ok(())
    };
    finish()
        .map_err(|error| format!("cache-reset-cleanup-failed: 索引缓存已重置，但旧文件回收失败：{error}；请再次重置以完成清理"))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "epub-index-reset-test-{}-{}",
            std::process::id(),
            RESET_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        drop(AiStore::open(&root).unwrap());
        root
    }
    #[test]
    fn index_cache_reset_cleans_backups_without_changing_metadata() {
        let root = fixture();
        let interrupted = root.join("ai/.index-reset-111-222");
        fs::create_dir(&interrupted).unwrap();
        fs::write(interrupted.join("ai.sqlite3"), b"old reset backup").unwrap();
        // Only AI can discard a corrupt cache, after verifying durable metadata.
        let store = reset(&AiStore::default_cache_directory(&root)).unwrap();
        assert_eq!(store.status().unwrap().books, 0);
        assert!(!root.join("ai/metadata.sqlite3").exists());
        assert!(!fs::read_dir(root.join("ai")).unwrap().any(|item| item
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".index-reset-")));
        drop(store);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn index_cache_reset_refuses_missing_metadata_and_future_cache() {
        let root = fixture();
        let database = AiStore::database_path(&root);
        let connection = Connection::open(&database).unwrap();
        connection.pragma_update(None, "user_version", 999).unwrap();
        drop(connection);
        let before = fs::read(&database).unwrap();
        assert!(reset(&root.join("ai"))
            .err()
            .unwrap()
            .contains("版本"));
        assert_eq!(before, fs::read(&database).unwrap());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn index_cache_reset_restores_old_file_if_replacement_open_fails() {
        let root = fixture();
        let database = AiStore::database_path(&root);
        let before = fs::read(&database).unwrap();
        let result = reset_with(&root.join("ai"), || {
            fs::write(&database, b"unfinished replacement").unwrap();
            Err("simulated open failure".into())
        });
        assert!(result.err().unwrap().contains("原库已还原"));
        assert_eq!(before, fs::read(database).unwrap());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn core_refuses_reset_before_moving_an_unverifiable_database() {
        let root = tempfile::tempdir().unwrap();
        let directory = AiStore::default_cache_directory(root.path());
        let database = AiStore::database_path_in(&directory);
        fs::create_dir(&directory).unwrap();
        // A directory in place of the database fails the read-only SQLite open.
        fs::create_dir(&database).unwrap();
        let refuse = || {
            let result = reset_with(&directory, || panic!("must not open a replacement"));
            assert!(result.err().unwrap().contains("不能重置"));
            assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        };
        refuse();
        fs::remove_dir(&database).unwrap();

        // A damaged SQLite header can open successfully but fail user_version.
        let original = b"damaged database with potentially recoverable model data";
        fs::write(&database, original).unwrap();
        refuse();
        assert_eq!(fs::read(&database).unwrap(), original);
    }

    #[test]
    fn core_keeps_pre_split_model_data_available_for_ai_migration() {
        let root = tempfile::tempdir().unwrap();
        let directory = AiStore::default_cache_directory(root.path());
        drop(AiStore::open(root.path()).unwrap());
        let path = AiStore::database_path_in(&directory);
        let legacy = Connection::open(&path).unwrap();
        legacy.execute_batch("CREATE TABLE model_library_config(path TEXT); INSERT INTO model_library_config VALUES ('legacy'); PRAGMA user_version=6;").unwrap();
        drop(legacy);

        drop(AiStore::open(root.path()).unwrap());
        assert!(reset(&directory).err().unwrap().contains("迁移"));
        let legacy = Connection::open(path).unwrap();
        assert_eq!(legacy.query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0)).unwrap(), 6);
        assert_eq!(legacy.query_row("SELECT path FROM model_library_config", [], |r| r.get::<_, String>(0)).unwrap(), "legacy");
        assert!(!directory.join("metadata.sqlite3").exists());
    }
}
