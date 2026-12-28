#[cfg(test)]
use super::AiStorageStatus;
use super::{
    AiCacheStatus, AiIndexBookInput, AiIndexChunkInput, AiIndexStageAppendInput,
    AiIndexStageBeginInput, AiIndexStatus, AiJob, AiSearchHit, AiSearchInput,
};
use crate::library_index::task::{next_state, TaskState, TaskTransition};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

// v3 has the complete FTS/staging schema. v4–7 belonged to the retired local
// AI edition; their caches still open read-compatible, but a fresh cache must
// never claim those migrations happened.
pub(crate) const SCHEMA_VERSION: u32 = 3;
/// Highest cache schema version this build can open: 7 is the last version a
/// retired AI build stamped, and those users keep their index settings.
pub(crate) const MAX_SUPPORTED_SCHEMA_VERSION: u32 = 7;
const ROOT_NAME: &str = "ai";
const DATABASE_NAME: &str = "ai.sqlite3";
const OPTIONAL_DERIVED_TABLES: &[&str] = &[
    "rag_prep_staging",
    "rag_prep_jobs",
    "rag_prep_chunks",
    "rag_prep_indexes",
    "semantic_staging",
    "semantic_jobs",
    "semantic_snapshots",
    "semantic_vectors",
    "semantic_generations",
];
const CHUNK_FTS_SCHEMA: &str = "CREATE VIRTUAL TABLE chunk_fts USING fts5(
    normalized_text, content_hash UNINDEXED, chunk_id UNINDEXED, tokenize='trigram'
);";
pub(crate) const MAX_STAGE_BATCH_CHUNKS: usize = 256;
pub(crate) const MAX_STAGE_BATCH_BYTES: usize = 8 * 1024 * 1024;
const MAX_STAGE_CHUNK_BYTES: usize = 4 * 1024 * 1024;
const MAX_STAGE_TOTAL_CHUNKS: u64 = 1_000_000;
const MAX_STAGE_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
pub(crate) const LIBRARY_TEXT_INDEX_TASK_KIND: &str = "library-text-index";
const APP_EXIT_REASON: &str = "app-exit";
const LEGACY_APP_EXIT_REASON: &str = "应用退出，未完成任务已回收";
static JOB_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(crate) struct AiStore {
    root: PathBuf,
    connection: Mutex<Connection>,
}

impl AiStore {
    pub(crate) fn default_cache_directory(app_data_dir: impl AsRef<Path>) -> PathBuf {
        app_data_dir.as_ref().join(ROOT_NAME)
    }

    pub(crate) fn database_path_in(cache_directory: impl AsRef<Path>) -> PathBuf {
        cache_directory.as_ref().join(DATABASE_NAME)
    }

    #[cfg(test)]
    pub(crate) fn database_path(app_data_dir: impl AsRef<Path>) -> PathBuf {
        Self::database_path_in(Self::default_cache_directory(app_data_dir))
    }

    #[cfg(test)]
    pub(crate) fn open(app_data_dir: impl AsRef<Path>) -> Result<Self, String> {
        Self::open_with_cache_directory(Self::default_cache_directory(&app_data_dir))
    }

    /// Open the rebuildable cache from an explicit runtime directory.
    pub(crate) fn open_with_cache_directory(
        cache_directory: impl AsRef<Path>,
    ) -> Result<Self, String> {
        let root = cache_directory.as_ref();
        std::fs::create_dir_all(root).map_err(|error| format!("无法创建索引目录：{error}"))?;
        let connection = Connection::open(Self::database_path_in(root))
            .map_err(|error| format!("无法打开 AI SQLite 数据库：{error}"))?;
        connection
            .pragma_update(None, "foreign_keys", true)
            .map_err(|error| format!("启用 AI SQLite 外键约束失败：{error}"))?;
        // Cap page cache at ~2 MiB so full-library FTS5 builds stay bounded in RAM (#74).
        connection
            .pragma_update(None, "cache_size", -2000_i64)
            .map_err(|error| format!("设置 AI SQLite 缓存上限失败：{error}"))?;
        connection
            .busy_timeout(std::time::Duration::from_millis(5000))
            .map_err(|error| format!("设置 SQLite 等待上限失败：{error}"))?;

        let pre_migration_version = checked_cache_version(&connection)?;
        if pre_migration_version != 0 {
            migrate_legacy_cache(&connection, pre_migration_version)?;
        }
        if pre_migration_version == 0 {
            create_cache_schema(&connection)?;
        }
        let store = Self {
            root: root.to_path_buf(),
            connection: Mutex::new(connection),
        };
        store.reclaim_active_jobs();
        store.reclaim_staging();
        Ok(store)
    }

    pub(crate) fn cache_database_size(&self) -> Result<u64, String> {
        let database_path = Self::database_path_in(&self.root);
        let candidates = [
            database_path.clone(),
            database_path.with_file_name(format!("{DATABASE_NAME}-wal")),
            database_path.with_file_name(format!("{DATABASE_NAME}-shm")),
            database_path.with_file_name(format!("{DATABASE_NAME}-journal")),
        ];
        let mut total = 0_u64;
        for candidate in candidates {
            match std::fs::metadata(&candidate) {
                Ok(metadata) => {
                    total = total.saturating_add(metadata.len());
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(format!(
                        "读取缓存数据库大小失败（{}）：{error}",
                        candidate.display()
                    ));
                }
            }
        }
        Ok(total)
    }

    pub(crate) fn empty_full_text_cache_status() -> AiCacheStatus {
        AiCacheStatus {
            kind: FULL_TEXT_INDEX_CACHE_KIND.into(),
            display_name: "全文索引".into(),
            item_count: 0,
            size_bytes: None,
            updated_at: 0,
            state: "empty".into(),
        }
    }

    #[cfg(test)]
    pub(crate) fn status(&self) -> Result<AiStorageStatus, String> {
        let (books, chunks, jobs) = self.with_connection(|connection| {
            Ok((
                count(connection, "books")?,
                count(connection, "chunks")?,
                count(connection, "jobs")?,
            ))
        })?;
        let root_name = self
            .root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(ROOT_NAME)
            .to_string();
        Ok(AiStorageStatus {
            root_name,
            database_name: DATABASE_NAME.into(),
            schema_version: SCHEMA_VERSION,
            books,
            chunks,
            jobs,
        })
    }

    pub(crate) fn list_index_status(&self) -> Result<Vec<AiIndexStatus>, String> {
        self.with_connection(|connection| {
            let mut statement = connection
                .prepare(
                    "SELECT b.content_hash, b.parser_version, b.normalizer_version,
                            b.chunker_version, COUNT(c.chunk_id), b.updated_at_ms
                     FROM books b LEFT JOIN chunks c ON c.content_hash = b.content_hash
                     GROUP BY b.content_hash, b.parser_version, b.normalizer_version,
                              b.chunker_version, b.updated_at_ms
                     ORDER BY b.content_hash",
                )
                .map_err(|error| format!("准备 AI 索引状态查询失败：{error}"))?;
            let rows = statement
                .query_map([], |row| {
                    Ok(AiIndexStatus {
                        content_hash: row.get(0)?,
                        parser_version: row.get(1)?,
                        normalizer_version: row.get(2)?,
                        chunker_version: row.get(3)?,
                        chunk_count: row.get::<_, i64>(4)?.max(0) as u64,
                        updated_at: row.get::<_, i64>(5)?.max(0) as u64,
                    })
                })
                .map_err(|error| format!("读取 AI 索引状态失败：{error}"))?;
            rows.map(|row| row.map_err(|error| format!("解析 AI 索引状态失败：{error}")))
                .collect()
        })
    }

    pub(crate) fn list_cache_statuses(&self) -> Result<Vec<AiCacheStatus>, String> {
        Ok(vec![self.full_text_index_cache_status()?])
    }

    pub(crate) fn clear_cache(&self, kind: &str) -> Result<(), String> {
        match kind.trim() {
            FULL_TEXT_INDEX_CACHE_KIND => self.clear_all_indexes(),
            _ => Err(format!("不支持清理 AI 缓存类型：{kind}")),
        }
    }

    fn full_text_index_cache_status(&self) -> Result<AiCacheStatus, String> {
        let (item_count, updated_at, state) = self.with_connection(|connection| {
            let item_count = count(connection, "books")?;
            let active_stages = connection
                .query_row(
                    "SELECT COUNT(*) FROM index_staging",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(|error| format!("读取 AI 全文索引 staging 数量失败：{error}"))?
                .max(0) as u64;
            let latest_task: Option<(String, String)> = connection
                .query_row(
                    "SELECT state, kind FROM jobs WHERE kind = 'library-text-index' ORDER BY updated_at_ms DESC, id DESC LIMIT 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|error| format!("读取 AI 全文索引任务状态失败：{error}"))?;
            let updated_at = connection
                .query_row(
                    "SELECT MAX(updated_at_ms) FROM (
                       SELECT updated_at_ms FROM books
                       UNION ALL SELECT updated_at_ms FROM index_staging
                       UNION ALL SELECT updated_at_ms FROM jobs WHERE kind = 'library-text-index'
                     )",
                    [],
                    |row| row.get::<_, Option<i64>>(0),
                )
                .map_err(|error| format!("读取 AI 全文索引更新时间失败：{error}"))?
                .map(|value| value.max(0) as u64);
            let active_task = latest_task
                .as_ref()
                .is_some_and(|(state, _)| matches!(state.as_str(), "queued" | "running"));
            let state = if active_stages > 0 || active_task {
                "building"
            } else if matches!(latest_task.as_ref().map(|(state, _)| state.as_str()), Some("failed")) {
                "error"
            } else if item_count == 0 {
                "empty"
            } else if matches!(latest_task.as_ref().map(|(state, _)| state.as_str()), Some("cancelled")) {
                "partial"
            } else {
                "ready"
            };
            Ok((item_count, updated_at, state.to_string()))
        })?;
        // Caches written by retired AI builds can still hold other derived
        // tables, so the full-text category reports no exclusive size; the
        // whole file is reported as the separate total-cache metric.
        let size_bytes = None;
        Ok(AiCacheStatus {
            kind: FULL_TEXT_INDEX_CACHE_KIND.into(),
            display_name: "全文索引".into(),
            item_count,
            size_bytes,
            updated_at: updated_at.unwrap_or(0),
            state,
        })
    }

    #[cfg(test)]
    pub(crate) fn delete_book_derived_data(&self, content_hash: &str) -> Result<(), String> {
        self.delete_books_derived_data(&[content_hash.to_string()])
    }

    pub(crate) fn delete_books_derived_data(
        &self,
        content_hashes: &[String],
    ) -> Result<(), String> {
        let hashes = content_hashes
            .iter()
            .map(|hash| normalize_content_hash(hash))
            .collect::<Result<Vec<_>, _>>()?;
        if hashes.is_empty() {
            return Ok(());
        }
        self.with_connection(|connection| {
            let transaction = connection.unchecked_transaction()
                .map_err(|error| format!("开始书籍清理事务失败：{error}"))?;
            // FTS5's content_hash is UNINDEXED. Scan it once for the entire
            // selection, using a temporary key set without SQLite's bind limit.
            // This also works for old indexes whose rowids differ from chunks.
            transaction.execute_batch("CREATE TEMP TABLE reader_delete_books(content_hash TEXT PRIMARY KEY);")
                .map_err(|error| format!("创建书籍清理集合失败：{error}"))?;
            {
                let mut insert = transaction.prepare("INSERT OR IGNORE INTO reader_delete_books VALUES (?1)")
                    .map_err(|error| format!("准备书籍清理集合失败：{error}"))?;
                for hash in &hashes {
                    insert.execute([hash]).map_err(|error| format!("写入书籍清理集合失败：{error}"))?;
                }
            }
            let all_books_selected: bool = transaction.query_row(
                "SELECT NOT EXISTS (SELECT 1 FROM books WHERE content_hash NOT IN (SELECT content_hash FROM reader_delete_books))",
                [], |row| row.get(0),
            ).map_err(|error| format!("检查剩余索引书籍失败：{error}"))?;
            // Deleting the last indexed book need not tokenize every removed
            // paragraph again. Recreate the identical FTS schema in this same
            // transaction, after checking even orphan FTS rows are selected.
            let reset_fts = all_books_selected && transaction.query_row(
                "SELECT NOT EXISTS (SELECT 1 FROM chunk_fts WHERE content_hash IS NULL OR content_hash NOT IN (SELECT content_hash FROM reader_delete_books))",
                [], |row| row.get::<_, bool>(0),
            ).map_err(|error| format!("检查剩余全文索引失败：{error}"))?;
            if reset_fts {
                transaction.execute_batch(&format!("DROP TABLE chunk_fts; {CHUNK_FTS_SCHEMA}"))
                    .map_err(|error| format!("清空全文索引失败：{error}"))?;
            } else {
                transaction.execute(
                    "DELETE FROM chunk_fts WHERE content_hash IN (SELECT content_hash FROM reader_delete_books)", [],
                ).map_err(|error| format!("删除全文索引失败：{error}"))?;
            }
            for table in ["chunks", "index_staging", "jobs", "books"] {
                transaction.execute(
                    &format!("DELETE FROM {table} WHERE content_hash IN (SELECT content_hash FROM reader_delete_books)"), [],
                ).map_err(|error| format!("删除书籍派生数据 {table} 失败：{error}"))?;
            }
            // Retired AI builds left these optional tables behind in old caches.
            for &table in OPTIONAL_DERIVED_TABLES {
                let exists: bool = transaction.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                    [table], |row| row.get(0),
                ).map_err(|e| e.to_string())?;
                if exists {
                    transaction.execute(
                        &format!("DELETE FROM {table} WHERE book IN (SELECT content_hash FROM reader_delete_books)"), [],
                    ).map_err(|error| format!("删除书籍派生数据 {table} 失败：{error}"))?;
                }
            }
            transaction.execute_batch("DROP TABLE reader_delete_books;")
                .map_err(|error| format!("清理书籍临时集合失败：{error}"))?;
            transaction.commit().map_err(|error| format!("提交书籍清理事务失败：{error}"))
        })
    }

    #[cfg(test)]
    pub(crate) fn clear_all_derived_data(&self) -> Result<(), String> {
        self.with_connection(|connection| {
            let transaction = connection
                .unchecked_transaction()
                .map_err(|error| format!("开始 AI 全量清理事务失败：{error}"))?;
            for table in [
                "chunk_fts",
                "index_staging_chunks",
                "index_staging",
                "chunks",
                "jobs",
                "books",
            ] {
                transaction
                    .execute(&format!("DELETE FROM {table}"), [])
                    .map_err(|error| format!("清理 AI {table} 失败：{error}"))?;
            }
            for &table in OPTIONAL_DERIVED_TABLES {
                let exists: bool = transaction
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                        [table],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if exists {
                    transaction
                        .execute(&format!("DELETE FROM {table}"), [])
                        .map_err(|e| e.to_string())?;
                }
            }
            transaction
                .commit()
                .map_err(|error| format!("提交 AI 全量清理事务失败：{error}"))
        })
    }

    pub(crate) fn clear_all_indexes(&self) -> Result<(), String> {
        self.with_connection(|connection| {
            let transaction = connection
                .unchecked_transaction()
                .map_err(|error| format!("开始 AI 全文索引清理事务失败：{error}"))?;

            // Keep the guard in the same transaction as the deletes.  A
            // status check outside the transaction would leave a time-of-check
            // window where a worker continues writing into indexes we just
            // cleared.
            let active_jobs: i64 = transaction
                .query_row(
                    "SELECT COUNT(*) FROM jobs
                     WHERE kind = 'library-text-index' AND state IN ('queued','running')",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| format!("读取在途 AI 全文任务失败：{error}"))?;
            let staged_rows: i64 = transaction
                .query_row("SELECT COUNT(*) FROM index_staging", [], |row| row.get(0))
                .map_err(|error| format!("读取在途 AI 全文 staging 失败：{error}"))?;
            if active_jobs > 0 || staged_rows > 0 {
                return Err("正在建立全文索引，请完成或取消后再清理".into());
            }

            for table in [
                "index_staging_chunks",
                "index_staging",
                "chunk_fts",
                "chunks",
                "books",
            ] {
                transaction
                    .execute(&format!("DELETE FROM {table}"), [])
                    .map_err(|error| format!("清理 AI 全文索引 {table} 失败：{error}"))?;
            }
            transaction
                .execute("DELETE FROM jobs WHERE kind = 'library-text-index'", [])
                .map_err(|error| format!("清理 AI 全文索引任务失败：{error}"))?;
            // FTS5 deletes leave old segments until a merge. Rebuild the now
            // empty index so VACUUM can reclaim those pages as well.
            transaction
                .execute("INSERT INTO chunk_fts(chunk_fts) VALUES('rebuild')", [])
                .map_err(|error| format!("清理 AI 全文索引内部数据失败：{error}"))?;
            transaction
                .commit()
                .map_err(|error| format!("提交 AI 全文索引清理事务失败：{error}"))?;
            // Keep the connection lock through compaction, outside the delete
            // transaction.
            connection
                .execute_batch("VACUUM")
                .map_err(|error| format!("全文索引已清除，但回收缓存空间失败：{error}"))?;
            Self::shrink_connection_memory(connection);
            Ok(())
        })
    }

    pub(super) fn ensure_cache_reset_idle(&self) -> Result<(), String> {
        self.with_connection(|connection| {
            let busy: bool = connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM jobs WHERE state IN ('queued','running','paused'))
                 OR EXISTS(SELECT 1 FROM index_staging)",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| format!("无法检查缓存占用：{error}；请重启应用后再重置"))?;
            if busy {
                return Err("索引缓存存在未结束任务，请完成或取消后再重置".into());
            }
            Ok(())
        })
    }
    pub(crate) fn replace_book_index(&self, input: AiIndexBookInput) -> Result<u64, String> {
        let input = validate_index_book(input)?;
        let now = now_ms() as i64;
        self.with_connection(|connection| {
            let transaction = connection
                .unchecked_transaction()
                .map_err(|error| format!("开始 AI 建库事务失败：{error}"))?;
            transaction
                .execute(
                    "INSERT INTO books (content_hash, title, creator, language, parser_version, normalizer_version, chunker_version, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
                     ON CONFLICT(content_hash) DO UPDATE SET title=excluded.title, creator=excluded.creator,
                     language=excluded.language, parser_version=excluded.parser_version,
                     normalizer_version=excluded.normalizer_version, chunker_version=excluded.chunker_version,
                     updated_at_ms=excluded.updated_at_ms",
                    params![
                        input.content_hash,
                        input.title,
                        input.creator,
                        input.language,
                        input.parser_version,
                        input.normalizer_version,
                        input.chunker_version,
                        now
                    ],
                )
                .map_err(|error| format!("写入 AI 书籍元数据失败：{error}"))?;
            transaction
                .execute("DELETE FROM chunk_fts WHERE content_hash = ?1", [&input.content_hash])
                .map_err(|error| format!("替换 AI 全文索引失败：{error}"))?;
            transaction
                .execute("DELETE FROM chunks WHERE content_hash = ?1", [&input.content_hash])
                .map_err(|error| format!("替换 AI 正文块失败：{error}"))?;

            for chunk in &input.chunks {
                transaction
                    .execute(
                        "INSERT INTO chunks (content_hash, chunk_id, spine_index, chapter_path, chapter_title, content_type, original_text, normalized_text, anchor_json)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            input.content_hash,
                            chunk.chunk_id,
                            chunk.spine_index,
                            chunk.chapter_path,
                            chunk.chapter_title,
                            chunk.content_type,
                            chunk.original_text,
                            chunk.normalized_text,
                            chunk.anchor_json
                        ],
                    )
                    .map_err(|error| format!("写入 AI 正文块失败：{error}"))?;
                transaction
                    .execute(
                        "INSERT INTO chunk_fts (normalized_text, content_hash, chunk_id) VALUES (?1, ?2, ?3)",
                        params![chunk.normalized_text, input.content_hash, chunk.chunk_id],
                    )
                    .map_err(|error| format!("写入 AI 全文索引失败：{error}"))?;
            }
            transaction
                .commit()
                .map_err(|error| format!("提交 AI 建库事务失败：{error}"))?;
            Self::shrink_connection_memory(connection);
            Ok(input.chunks.len() as u64)
        })
    }

    pub(crate) fn begin_index_stage(
        &self,
        input: AiIndexStageBeginInput,
    ) -> Result<String, String> {
        let input = validate_stage_begin(input)?;
        let now = now_ms() as i64;
        let staging_id = format!(
            "stage_{now}_{}",
            JOB_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        self.with_connection(|connection| {
            let transaction = connection
                .unchecked_transaction()
                .map_err(|error| format!("开始 AI staging 事务失败：{error}"))?;
            // A new build for a book supersedes an abandoned build for that book.
            transaction
                .execute(
                    "DELETE FROM index_staging WHERE content_hash = ?1",
                    [&input.content_hash],
                )
                .map_err(|error| format!("清理旧 AI staging 失败：{error}"))?;
            transaction
                .execute(
                    "INSERT INTO index_staging
                       (staging_id, content_hash, title, creator, language, parser_version,
                        normalizer_version, chunker_version, expected_chunks, chunk_count,
                        total_bytes, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 0, ?10, ?10)",
                    params![
                        staging_id,
                        input.content_hash,
                        input.title,
                        input.creator,
                        input.language,
                        input.parser_version,
                        input.normalizer_version,
                        input.chunker_version,
                        input.expected_chunks.map(i64::from),
                        now
                    ],
                )
                .map_err(|error| format!("创建 AI staging 失败：{error}"))?;
            transaction
                .commit()
                .map_err(|error| format!("提交 AI staging 开始事务失败：{error}"))?;
            Ok(staging_id)
        })
    }

    pub(crate) fn append_index_stage(&self, input: AiIndexStageAppendInput) -> Result<u64, String> {
        validate_stage_id(&input.staging_id)?;
        let chunks = validate_stage_batch(input.chunks)?;
        let batch_bytes = chunks
            .iter()
            .map(chunk_wire_bytes)
            .try_fold(0usize, |total, bytes| total.checked_add(bytes))
            .ok_or_else(|| "AI staging 批次大小溢出".to_string())?;
        if chunks.len() > MAX_STAGE_BATCH_CHUNKS {
            return Err(format!(
                "AI staging 单批正文块数量不得超过 {MAX_STAGE_BATCH_CHUNKS}"
            ));
        }
        if batch_bytes > MAX_STAGE_BATCH_BYTES {
            return Err(format!(
                "AI staging 单批载荷不得超过 {} 字节",
                MAX_STAGE_BATCH_BYTES
            ));
        }
        if chunks.is_empty() {
            return Err("AI staging 批次不能为空".into());
        }
        let batch_count = chunks.len() as u64;
        let batch_bytes = batch_bytes as u64;
        self.with_connection(|connection| {
            let transaction = connection
                .unchecked_transaction()
                .map_err(|error| format!("开始 AI staging 追加事务失败：{error}"))?;
            let (current_count, current_bytes): (i64, i64) = transaction
                .query_row(
                    "SELECT chunk_count, total_bytes FROM index_staging WHERE staging_id = ?1",
                    [&input.staging_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|error| format!("读取 AI staging 状态失败：{error}"))?
                .ok_or_else(|| "AI staging 不存在或已结束".to_string())?;
            let next_count = u64::try_from(current_count.max(0))
                .unwrap_or(MAX_STAGE_TOTAL_CHUNKS)
                .checked_add(batch_count)
                .ok_or_else(|| "AI staging 正文块数量溢出".to_string())?;
            let next_bytes = u64::try_from(current_bytes.max(0))
                .unwrap_or(MAX_STAGE_TOTAL_BYTES)
                .checked_add(batch_bytes)
                .ok_or_else(|| "AI staging 总载荷大小溢出".to_string())?;
            if next_count > MAX_STAGE_TOTAL_CHUNKS {
                return Err(format!(
                    "AI staging 正文块数量不得超过 {MAX_STAGE_TOTAL_CHUNKS}"
                ));
            }
            if next_bytes > MAX_STAGE_TOTAL_BYTES {
                return Err(format!(
                    "AI staging 总载荷不得超过 {} 字节",
                    MAX_STAGE_TOTAL_BYTES
                ));
            }
            for chunk in &chunks {
                transaction
                    .execute(
                        "INSERT INTO index_staging_chunks
                           (staging_id, chunk_id, spine_index, chapter_path, chapter_title,
                            content_type, original_text, normalized_text, anchor_json)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            input.staging_id,
                            chunk.chunk_id,
                            chunk.spine_index,
                            chunk.chapter_path,
                            chunk.chapter_title,
                            chunk.content_type,
                            chunk.original_text,
                            chunk.normalized_text,
                            chunk.anchor_json
                        ],
                    )
                    .map_err(|error| format!("写入 AI staging 正文块失败：{error}"))?;
            }
            transaction
                .execute(
                    "UPDATE index_staging SET chunk_count = ?1, total_bytes = ?2, updated_at_ms = ?3
                     WHERE staging_id = ?4",
                    params![next_count as i64, next_bytes as i64, now_ms() as i64, input.staging_id],
                )
                .map_err(|error| format!("更新 AI staging 统计失败：{error}"))?;
            transaction
                .commit()
                .map_err(|error| format!("提交 AI staging 追加事务失败：{error}"))?;
            Ok(batch_count)
        })
    }

    pub(crate) fn commit_index_stage(&self, staging_id: &str) -> Result<u64, String> {
        validate_stage_id(staging_id)?;
        self.with_connection(|connection| {
            let transaction = connection
                .unchecked_transaction()
                .map_err(|error| format!("开始 AI staging 提交事务失败：{error}"))?;
            let stage = transaction
                .query_row(
                    "SELECT content_hash, title, creator, language, parser_version,
                            normalizer_version, chunker_version, expected_chunks, chunk_count,
                            total_bytes
                     FROM index_staging WHERE staging_id = ?1",
                    [staging_id],
                    |row| {
                        Ok(StageRecord {
                            content_hash: row.get(0)?,
                            title: row.get(1)?,
                            creator: row.get(2)?,
                            language: row.get(3)?,
                            parser_version: row.get(4)?,
                            normalizer_version: row.get(5)?,
                            chunker_version: row.get(6)?,
                            expected_chunks: row.get(7)?,
                            chunk_count: row.get(8)?,
                            total_bytes: row.get(9)?,
                        })
                    },
                )
                .optional()
                .map_err(|error| format!("读取 AI staging 元数据失败：{error}"))?
                .ok_or_else(|| "AI staging 不存在或已结束".to_string())?;
            let actual_count: i64 = transaction
                .query_row(
                    "SELECT COUNT(*) FROM index_staging_chunks WHERE staging_id = ?1",
                    [staging_id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("校验 AI staging 正文块失败：{error}"))?;
            if actual_count != stage.chunk_count {
                return Err("AI staging 正文块计数不一致".into());
            }
            if let Some(expected) = stage.expected_chunks {
                if expected != stage.chunk_count {
                    return Err(format!(
                        "AI staging 尚未收齐正文块：需要 {expected}，实际 {}",
                        stage.chunk_count
                    ));
                }
            }
            if stage.chunk_count < 0 || stage.total_bytes < 0 {
                return Err("AI staging 统计值无效".into());
            }
            transaction
                .execute(
                    "INSERT INTO books (content_hash, title, creator, language, parser_version, normalizer_version, chunker_version, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
                     ON CONFLICT(content_hash) DO UPDATE SET title=excluded.title, creator=excluded.creator,
                     language=excluded.language, parser_version=excluded.parser_version,
                     normalizer_version=excluded.normalizer_version, chunker_version=excluded.chunker_version,
                     updated_at_ms=excluded.updated_at_ms",
                    params![
                        stage.content_hash,
                        stage.title,
                        stage.creator,
                        stage.language,
                        stage.parser_version,
                        stage.normalizer_version,
                        stage.chunker_version,
                        now_ms() as i64
                    ],
                )
                .map_err(|error| format!("写入 AI 书籍元数据失败：{error}"))?;
            transaction
                .execute("DELETE FROM chunk_fts WHERE content_hash = ?1", [&stage.content_hash])
                .map_err(|error| format!("替换 AI 全文索引失败：{error}"))?;
            transaction
                .execute("DELETE FROM chunks WHERE content_hash = ?1", [&stage.content_hash])
                .map_err(|error| format!("替换 AI 正文块失败：{error}"))?;
            transaction
                .execute(
                    "INSERT INTO chunks (content_hash, chunk_id, spine_index, chapter_path, chapter_title, content_type, original_text, normalized_text, anchor_json)
                     SELECT ?1, chunk_id, spine_index, chapter_path, chapter_title, content_type,
                            original_text, normalized_text, anchor_json
                     FROM index_staging_chunks WHERE staging_id = ?2",
                    params![stage.content_hash, staging_id],
                )
                .map_err(|error| format!("提交 AI 正文块失败：{error}"))?;
            transaction
                .execute(
                    "INSERT INTO chunk_fts (normalized_text, content_hash, chunk_id)
                     SELECT normalized_text, ?1, chunk_id FROM index_staging_chunks WHERE staging_id = ?2",
                    params![stage.content_hash, staging_id],
                )
                .map_err(|error| format!("提交 AI 全文索引失败：{error}"))?;
            transaction
                .execute("DELETE FROM index_staging WHERE staging_id = ?1", [staging_id])
                .map_err(|error| format!("清理已提交 AI staging 失败：{error}"))?;
            transaction
                .commit()
                .map_err(|error| format!("提交 AI staging 事务失败：{error}"))?;
            Self::shrink_connection_memory(connection);
            Ok(stage.chunk_count as u64)
        })
    }

    pub(crate) fn abort_index_stage(&self, staging_id: &str) -> Result<(), String> {
        validate_stage_id(staging_id)?;
        self.with_connection(|connection| {
            connection
                .execute(
                    "DELETE FROM index_staging WHERE staging_id = ?1",
                    [staging_id],
                )
                .map_err(|error| format!("清理 AI staging 失败：{error}"))?;
            Ok(())
        })
    }

    pub(crate) fn search(&self, input: AiSearchInput) -> Result<Vec<AiSearchHit>, String> {
        let query = validate_search_query(&input.query)?;
        let limit = input.limit.unwrap_or(100).clamp(1, 200) as i64;
        let content_hash = input
            .content_hash
            .as_deref()
            .map(normalize_content_hash)
            .transpose()?;
        let content_type = input
            .content_type
            .as_deref()
            .map(|value| validate_text_field("内容类型", value, 64, false))
            .transpose()?;
        let title = input
            .title
            .as_deref()
            .map(|value| validate_text_field("书名过滤条件", value, 1024, false))
            .transpose()?;
        let creator = input
            .creator
            .as_deref()
            .map(|value| validate_text_field("作者过滤条件", value, 1024, false))
            .transpose()?;
        let chapter_path = input
            .chapter_path
            .as_deref()
            .map(|value| validate_text_field("章节过滤条件", value, 4096, false))
            .transpose()?;
        let parser_version = input
            .parser_version
            .as_deref()
            .map(|value| validate_text_field("解析器版本过滤条件", value, 128, false))
            .transpose()?;
        let normalizer_version = input
            .normalizer_version
            .as_deref()
            .map(|value| validate_text_field("规范化版本过滤条件", value, 128, false))
            .transpose()?;
        let chunker_version = input
            .chunker_version
            .as_deref()
            .map(|value| validate_text_field("分块器版本过滤条件", value, 128, false))
            .transpose()?;
        self.with_connection(|connection| {
            let mut hits = Vec::new();
            if query.chars().filter(|character| !character.is_whitespace()).count() >= 3 {
                let fts_query = format!("\"{}\"", query.replace('"', "\"\""));
                let mut statement = connection
                    .prepare(
                        "SELECT c.content_hash, b.title, b.creator, b.language, c.chunk_id, c.spine_index,
                                c.chapter_path, c.chapter_title, c.content_type, c.original_text,
                                c.normalized_text, c.anchor_json
                         FROM chunk_fts f
                         JOIN chunks c ON c.content_hash=f.content_hash AND c.chunk_id=f.chunk_id
                         JOIN books b ON b.content_hash=c.content_hash
                         WHERE chunk_fts MATCH ?1
                           AND (?2 IS NULL OR c.content_hash=?2)
                           AND (?3 IS NULL OR c.content_type=?3)
                           AND (?4 IS NULL OR b.title=?4)
                           AND (?5 IS NULL OR b.creator=?5)
                           AND (?6 IS NULL OR c.chapter_path=?6)
                           AND (?7 IS NULL OR b.parser_version=?7)
                           AND (?8 IS NULL OR b.normalizer_version=?8)
                           AND (?9 IS NULL OR b.chunker_version=?9)
                         ORDER BY bm25(chunk_fts), c.content_hash, c.spine_index, c.chunk_id
                         LIMIT ?10",
                    )
                    .map_err(|error| format!("准备 AI 全文查询失败：{error}"))?;
                let rows = statement
                    .query_map(
                        params![fts_query, content_hash, content_type, title, creator, chapter_path,
                            parser_version, normalizer_version, chunker_version, limit],
                        read_search_hit,
                    )
                    .map_err(|error| format!("执行 AI 全文查询失败：{error}"))?;
                for row in rows {
                    hits.push(row.map_err(|error| format!("解析 AI 全文结果失败：{error}"))?);
                }
            } else {
                let mut statement = connection
                    .prepare(
                        "SELECT c.content_hash, b.title, b.creator, b.language, c.chunk_id, c.spine_index,
                                c.chapter_path, c.chapter_title, c.content_type, c.original_text,
                                c.normalized_text, c.anchor_json
                         FROM chunks c JOIN books b ON b.content_hash=c.content_hash
                         WHERE instr(c.normalized_text, ?1) > 0
                           AND (?2 IS NULL OR c.content_hash=?2)
                           AND (?3 IS NULL OR c.content_type=?3)
                           AND (?4 IS NULL OR b.title=?4)
                           AND (?5 IS NULL OR b.creator=?5)
                           AND (?6 IS NULL OR c.chapter_path=?6)
                           AND (?7 IS NULL OR b.parser_version=?7)
                           AND (?8 IS NULL OR b.normalizer_version=?8)
                           AND (?9 IS NULL OR b.chunker_version=?9)
                         ORDER BY c.content_hash, c.spine_index, c.chunk_id LIMIT ?10",
                    )
                    .map_err(|error| format!("准备 AI 短查询失败：{error}"))?;
                let rows = statement
                    .query_map(params![query, content_hash, content_type, title, creator, chapter_path,
                        parser_version, normalizer_version, chunker_version, limit], read_search_hit)
                    .map_err(|error| format!("执行 AI 短查询失败：{error}"))?;
                for row in rows {
                    hits.push(row.map_err(|error| format!("解析 AI 短查询结果失败：{error}"))?);
                }
            }
            Ok(hits)
        })
    }

    #[cfg(test)]
    pub(crate) fn enqueue_task(
        &self,
        kind: String,
        content_hash: Option<String>,
    ) -> Result<AiJob, String> {
        let kind = validate_task_kind(&kind)?;
        let content_hash = content_hash
            .as_deref()
            .map(normalize_content_hash)
            .transpose()?;
        let now = now_ms();
        let id = format!("job_{now}_{}", JOB_SEQUENCE.fetch_add(1, Ordering::Relaxed));
        self.with_connection(|connection| {
            if kind == LIBRARY_TEXT_INDEX_TASK_KIND {
                let transaction = connection
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(|error| format!("开始创建 AI 全库任务事务失败：{error}"))?;
                if let Some(existing) = find_active_task(&transaction, &kind)? {
                    transaction
                        .commit()
                        .map_err(|error| format!("提交现有 AI 全库任务事务失败：{error}"))?;
                    return Ok(existing);
                }
                transaction
                    .execute(
                        "INSERT INTO jobs (id, kind, content_hash, state, progress, error, cancel_requested, created_at_ms, updated_at_ms)
                         VALUES (?1, ?2, ?3, 'queued', 0.0, NULL, 0, ?4, ?4)",
                        params![id, kind, content_hash, now as i64],
                    )
                    .map_err(|error| format!("创建 AI 全库任务失败：{error}"))?;
                transaction
                    .commit()
                    .map_err(|error| format!("提交创建 AI 全库任务事务失败：{error}"))?;
                return read_job(connection, &id);
            }
            connection
                .execute(
                    "INSERT INTO jobs (id, kind, content_hash, state, progress, error, cancel_requested, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, 'queued', 0.0, NULL, 0, ?4, ?4)",
                    params![id, kind, content_hash, now as i64],
                )
                .map_err(|error| format!("创建 AI 任务失败：{error}"))?;
            read_job(connection, &id)
        })
    }

    /// Atomically acquire the singleton library index task and start it.
    ///
    /// The task is persisted as running in the same immediate transaction that
    /// checks for an existing active task. This keeps duplicate callers from
    /// both observing an empty active set, including callers in separate
    /// processes sharing the SQLite database. An explicit acquire/start also
    /// resumes a paused singleton, while a plain enqueue still leaves it
    /// paused.
    pub(crate) fn acquire_library_index_task(&self) -> Result<AiJob, String> {
        self.with_connection(|connection| {
            let transaction = connection
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|error| format!("开始获取 AI 全库任务事务失败：{error}"))?;
            if find_active_task(&transaction, "reader-text-index")?.is_some() {
                return Err("阅读工具正在准备正文索引，请稍后重试".into());
            }
            if let Some(existing) = find_active_task(&transaction, LIBRARY_TEXT_INDEX_TASK_KIND)? {
                let id = existing.id;
                if matches!(existing.state, TaskState::Queued | TaskState::Paused) {
                    transaction
                        .execute(
                            "UPDATE jobs SET state = 'running', updated_at_ms = ?1 WHERE id = ?2",
                            params![now_ms() as i64, &id],
                        )
                        .map_err(|error| format!("启动现有 AI 全库任务失败：{error}"))?;
                }
                transaction
                    .commit()
                    .map_err(|error| format!("提交获取 AI 全库任务事务失败：{error}"))?;
                return read_job(connection, &id);
            }

            let now = now_ms();
            let id = format!("job_{now}_{}", JOB_SEQUENCE.fetch_add(1, Ordering::Relaxed));
            transaction
                .execute(
                    "INSERT INTO jobs (id, kind, content_hash, state, progress, error, cancel_requested, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, NULL, 'running', 0.0, NULL, 0, ?3, ?3)",
                    params![id, LIBRARY_TEXT_INDEX_TASK_KIND, now as i64],
                )
                .map_err(|error| format!("创建 AI 全库任务失败：{error}"))?;
            transaction
                .commit()
                .map_err(|error| format!("提交创建 AI 全库任务事务失败：{error}"))?;
            read_job(connection, &id)
        })
    }

    /// The UI owns a library full-text index task end to end: progress and
    /// terminal updates apply only to that kind of job.
    pub(super) fn update_text_index_task(
        &self,
        id: &str,
        update: super::TextIndexUpdate,
    ) -> Result<AiJob, String> {
        use super::TextIndexUpdate::*;
        self.with_job(id, |connection, job| {
            if job.kind != LIBRARY_TEXT_INDEX_TASK_KIND {
                return Err("任务不是全文索引任务".into());
            }
            match update {
                Progress { progress } => Self::write_progress(connection, job, progress),
                Complete => Self::write_transition(connection, job, TaskTransition::Complete),
                Cancel => Self::write_transition(connection, job, TaskTransition::Cancel),
                Fail { error } => Self::write_transition(connection, job, TaskTransition::Fail(error)),
            }
        })
    }

    fn with_job(
        &self,
        id: &str,
        update: impl FnOnce(&Connection, &AiJob) -> Result<(), String>,
    ) -> Result<AiJob, String> {
        validate_job_id(id)?;
        self.with_connection(|connection| {
            update(connection, &read_job(connection, id)?)?;
            read_job(connection, id)
        })
    }

    #[cfg(test)]
    pub(crate) fn transition_task(
        &self,
        id: &str,
        transition: TaskTransition,
    ) -> Result<AiJob, String> {
        self.with_job(id, |connection, job| Self::write_transition(connection, job, transition))
    }

    fn write_transition(connection: &Connection, current: &AiJob, transition: TaskTransition) -> Result<(), String> {
        if let TaskTransition::Fail(error) = &transition {
            if error.trim().is_empty() || error.chars().count() > 4096 {
                return Err("任务错误信息必须非空且不超过 4096 个字符".into());
            }
        }
        let next = next_state(current.state, &transition)?;
        let (error, cancel_requested, progress) = match &transition {
            TaskTransition::Fail(error) => (Some(error.as_str()), false, current.progress),
            TaskTransition::Cancel => (Some("任务已取消"), true, current.progress),
            TaskTransition::Complete => (None, false, 1.0),
            #[cfg(test)]
            _ => (current.error.as_deref(), current.cancel_requested, current.progress),
        };
        connection.execute(
            "UPDATE jobs SET state = ?1, progress = ?2, error = ?3, cancel_requested = ?4, updated_at_ms = ?5 WHERE id = ?6",
            params![next.as_str(), progress, error, cancel_requested as i64, now_ms() as i64, current.id],
        ).map_err(|error| format!("更新 AI 任务状态失败：{error}"))?;
        if matches!(
            transition,
            TaskTransition::Complete | TaskTransition::Cancel | TaskTransition::Fail(_)
        ) {
            Self::shrink_connection_memory(connection);
        }
        Ok(())
    }

    fn shrink_connection_memory(connection: &Connection) {
        let _ = connection.execute_batch("PRAGMA shrink_memory;");
    }

    #[cfg(test)]
    pub(crate) fn update_task_progress(&self, id: &str, progress: f64) -> Result<AiJob, String> {
        self.with_job(id, |connection, job| Self::write_progress(connection, job, progress))
    }

    fn write_progress(connection: &Connection, current: &AiJob, progress: f64) -> Result<(), String> {
        if !progress.is_finite() || !(0.0..=1.0).contains(&progress) {
            return Err("任务进度必须是 0 到 1 之间的有限数值".into());
        }
        if !matches!(current.state, TaskState::Running | TaskState::Paused) {
            return Err("只有 running 或 paused 任务可以更新进度".into());
        }
        connection.execute(
            "UPDATE jobs SET progress = ?1, updated_at_ms = ?2 WHERE id = ?3",
            params![progress, now_ms() as i64, current.id],
        ).map_err(|error| format!("更新 AI 任务进度失败：{error}"))?;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn list_tasks(&self) -> Result<Vec<AiJob>, String> {
        self.list_tasks_of_kind(None)
    }

    pub(super) fn list_tasks_of_kind(&self, kind: Option<&str>) -> Result<Vec<AiJob>, String> {
        self.with_connection(|connection| {
            let mut statement = connection
                .prepare(
                    "SELECT id, kind, content_hash, state, progress, error, cancel_requested, created_at_ms, updated_at_ms
                     FROM jobs WHERE ?1 IS NULL OR kind = ?1 ORDER BY created_at_ms ASC, id ASC",
                )
                .map_err(|error| format!("读取 AI 任务失败：{error}"))?;
            let rows = statement
                .query_map([kind], read_job_row)
                .map_err(|error| format!("读取 AI 任务失败：{error}"))?;
            rows.map(|row| row.map_err(|error| format!("解析 AI 任务失败：{error}")))
                .collect()
        })
    }

    pub(crate) fn reclaim_active_jobs(&self) {
        let Ok(connection) = self.connection.lock() else {
            return;
        };
        let _ = connection.execute(
            "UPDATE jobs SET state = 'cancelled', error = ?2, cancel_requested = 1, updated_at_ms = ?1
             WHERE state IN ('queued', 'running', 'paused')",
            params![now_ms() as i64, APP_EXIT_REASON],
        );
    }

    /// Staging rows are disposable work state. A new process never resumes an
    /// old IPC session; the next explicit begin starts from an empty staging
    /// area and live rows remain untouched until commit.
    pub(crate) fn reclaim_staging(&self) {
        let Ok(connection) = self.connection.lock() else {
            return;
        };
        let _ = connection.execute("DELETE FROM index_staging", []);
    }

    #[cfg(test)]
    pub(crate) fn insert_book_for_test(&self, content_hash: &str) -> Result<(), String> {
        let hash = normalize_content_hash(content_hash)?;
        self.with_connection(|connection| {
            connection
                .execute(
                    "INSERT INTO books (content_hash, title, creator, language, parser_version, normalizer_version, chunker_version, created_at_ms, updated_at_ms)
                     VALUES (?1, 'Test Book', 'Test Author', NULL, 'test-parser', 'test-normalizer', 'test-chunker', ?2, ?2)",
                    params![hash, now_ms() as i64],
                )
                .map_err(|error| format!("insert test book: {error}"))?;
            connection
                .execute(
                    "INSERT INTO chunks (content_hash, chunk_id, spine_index, chapter_path, chapter_title, content_type, original_text, normalized_text, anchor_json)
                     VALUES (?1, 'chunk-1', 0, 'chapter.xhtml', 'Chapter', 'body', 'text', 'text', '{}')",
                    [hash.as_str()],
                )
                .map_err(|error| format!("insert test chunk: {error}"))?;
            Ok(())
        })
    }

    pub(super) fn with_connection<T>(
        &self,
        operation: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "AI 数据库锁已损坏".to_string())?;
        operation(&mut connection)
    }

}

pub(crate) const FULL_TEXT_INDEX_CACHE_KIND: &str = "full-text-index";

fn checked_cache_version(connection: &Connection) -> Result<u32, String> {
    let version = connection.query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|error| format!("读取 AI schema 版本失败：{error}"))?;
    if version > MAX_SUPPORTED_SCHEMA_VERSION {
        return Err(format!("AI 数据库版本 {version} 高于当前支持的版本 {MAX_SUPPORTED_SCHEMA_VERSION}"));
    }
    Ok(version)
}

fn create_cache_schema(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(&format!(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS books (
               content_hash TEXT PRIMARY KEY CHECK(length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9A-Fa-f]*'),
               title TEXT NOT NULL,
               creator TEXT NOT NULL,
               language TEXT,
               parser_version TEXT NOT NULL,
               normalizer_version TEXT NOT NULL,
               chunker_version TEXT NOT NULL,
               created_at_ms INTEGER NOT NULL,
               updated_at_ms INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS chunks (
               content_hash TEXT NOT NULL REFERENCES books(content_hash) ON DELETE CASCADE,
               chunk_id TEXT NOT NULL,
               spine_index INTEGER NOT NULL,
               chapter_path TEXT NOT NULL,
               chapter_title TEXT,
               content_type TEXT NOT NULL,
               original_text TEXT NOT NULL,
               normalized_text TEXT NOT NULL,
               anchor_json TEXT NOT NULL,
               PRIMARY KEY(content_hash, chunk_id)
             );
             CREATE INDEX IF NOT EXISTS chunks_by_book_spine ON chunks(content_hash, spine_index);
             CREATE TABLE IF NOT EXISTS jobs (
               id TEXT PRIMARY KEY,
               kind TEXT NOT NULL,
               content_hash TEXT CHECK(content_hash IS NULL OR (length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9A-Fa-f]*')),
               state TEXT NOT NULL CHECK(state IN ('queued','running','paused','completed','failed','cancelled')),
               progress REAL NOT NULL DEFAULT 0.0 CHECK(progress >= 0.0 AND progress <= 1.0),
               error TEXT,
               cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)),
               created_at_ms INTEGER NOT NULL,
               updated_at_ms INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS jobs_by_book ON jobs(content_hash);
             CREATE INDEX IF NOT EXISTS jobs_by_state ON jobs(state);
             {CHUNK_FTS_SCHEMA}
             CREATE TABLE IF NOT EXISTS index_staging (
               staging_id TEXT PRIMARY KEY,
               content_hash TEXT NOT NULL CHECK(length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9A-Fa-f]*'),
               title TEXT NOT NULL,
               creator TEXT NOT NULL,
               language TEXT,
               parser_version TEXT NOT NULL,
               normalizer_version TEXT NOT NULL,
               chunker_version TEXT NOT NULL,
               expected_chunks INTEGER CHECK(expected_chunks IS NULL OR (expected_chunks >= 0 AND expected_chunks <= 1000000)),
               chunk_count INTEGER NOT NULL DEFAULT 0 CHECK(chunk_count >= 0 AND chunk_count <= 1000000),
               total_bytes INTEGER NOT NULL DEFAULT 0 CHECK(total_bytes >= 0 AND total_bytes <= 536870912),
               created_at_ms INTEGER NOT NULL,
               updated_at_ms INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS index_staging_by_book ON index_staging(content_hash);
             CREATE TABLE IF NOT EXISTS index_staging_chunks (
               staging_id TEXT NOT NULL REFERENCES index_staging(staging_id) ON DELETE CASCADE,
               chunk_id TEXT NOT NULL,
               spine_index INTEGER NOT NULL,
               chapter_path TEXT NOT NULL,
               chapter_title TEXT,
               content_type TEXT NOT NULL,
               original_text TEXT NOT NULL,
               normalized_text TEXT NOT NULL,
               anchor_json TEXT NOT NULL,
               PRIMARY KEY(staging_id, chunk_id)
             );
             CREATE INDEX IF NOT EXISTS index_staging_chunks_by_session
               ON index_staging_chunks(staging_id, spine_index);
             PRAGMA user_version = {SCHEMA_VERSION};
             COMMIT;"
        ))
        .map_err(|error| format!("创建全文索引 schema 失败：{error}"))
}

fn migrate_legacy_cache(connection: &Connection, version: u32) -> Result<(), String> {
    if version >= SCHEMA_VERSION {
        return Ok(());
    }
    debug_assert!(version > 0);
    if version == 1 {
        connection
            .execute_batch(&format!(
                "BEGIN;
                 ALTER TABLE books ADD COLUMN title TEXT NOT NULL DEFAULT '';
                 ALTER TABLE books ADD COLUMN creator TEXT NOT NULL DEFAULT '';
                 ALTER TABLE books ADD COLUMN language TEXT;
                 {CHUNK_FTS_SCHEMA}
                 INSERT INTO chunk_fts (normalized_text, content_hash, chunk_id)
                   SELECT normalized_text, content_hash, chunk_id FROM chunks;
                 PRAGMA user_version = 2;
                 COMMIT;",
            ))
            .map_err(|error| format!("升级 AI schema v2 失败：{error}"))?;
    }
    if version <= 2 {
        connection
            .execute_batch(
                "BEGIN;
                 CREATE TABLE IF NOT EXISTS index_staging (
                   staging_id TEXT PRIMARY KEY,
                   content_hash TEXT NOT NULL CHECK(length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9A-Fa-f]*'),
                   title TEXT NOT NULL,
                   creator TEXT NOT NULL,
                   language TEXT,
                   parser_version TEXT NOT NULL,
                   normalizer_version TEXT NOT NULL,
                   chunker_version TEXT NOT NULL,
                   expected_chunks INTEGER CHECK(expected_chunks IS NULL OR (expected_chunks >= 0 AND expected_chunks <= 1000000)),
                   chunk_count INTEGER NOT NULL DEFAULT 0 CHECK(chunk_count >= 0 AND chunk_count <= 1000000),
                   total_bytes INTEGER NOT NULL DEFAULT 0 CHECK(total_bytes >= 0 AND total_bytes <= 536870912),
                   created_at_ms INTEGER NOT NULL,
                   updated_at_ms INTEGER NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS index_staging_by_book ON index_staging(content_hash);
                 CREATE TABLE IF NOT EXISTS index_staging_chunks (
                   staging_id TEXT NOT NULL REFERENCES index_staging(staging_id) ON DELETE CASCADE,
                   chunk_id TEXT NOT NULL,
                   spine_index INTEGER NOT NULL,
                   chapter_path TEXT NOT NULL,
                   chapter_title TEXT,
                   content_type TEXT NOT NULL,
                   original_text TEXT NOT NULL,
                   normalized_text TEXT NOT NULL,
                   anchor_json TEXT NOT NULL,
                   PRIMARY KEY(staging_id, chunk_id)
                 );
                 CREATE INDEX IF NOT EXISTS index_staging_chunks_by_session
                   ON index_staging_chunks(staging_id, spine_index);
                 PRAGMA user_version = 3;
                 COMMIT;",
            )
            .map_err(|error| format!("升级 AI schema v3 失败：{error}"))?;
    }
    Ok(())
}

fn validate_index_book(mut input: AiIndexBookInput) -> Result<AiIndexBookInput, String> {
    input.content_hash = normalize_content_hash(&input.content_hash)?;
    input.title = validate_text_field("书名", &input.title, 1024, true)?;
    input.creator = validate_text_field("作者", &input.creator, 1024, true)?;
    input.language = normalize_optional_text_field("语言", input.language.as_deref(), 128)?;
    input.parser_version = validate_text_field("解析器版本", &input.parser_version, 128, false)?;
    input.normalizer_version =
        validate_text_field("标准化器版本", &input.normalizer_version, 128, false)?;
    input.chunker_version = validate_text_field("切块器版本", &input.chunker_version, 128, false)?;
    if input.chunks.len() > 1_000_000 {
        return Err("单书正文块数量超过安全上限".into());
    }
    for chunk in &mut input.chunks {
        chunk.chunk_id = validate_text_field("正文块 ID", &chunk.chunk_id, 256, false)?;
        chunk.chapter_path = validate_text_field("章节路径", &chunk.chapter_path, 4096, false)?;
        chunk.chapter_title = chunk
            .chapter_title
            .as_deref()
            .map(|value| validate_text_field("章节标题", value, 4096, true))
            .transpose()?;
        chunk.content_type = validate_text_field("内容类型", &chunk.content_type, 64, false)?;
        chunk.original_text = validate_chunk_text("正文", &chunk.original_text, 1_000_000)?;
        chunk.normalized_text =
            validate_chunk_text("标准化正文", &chunk.normalized_text, 1_000_000)?;
        chunk.anchor_json = validate_text_field("文本锚点", &chunk.anchor_json, 65_536, false)?;
        serde_json::from_str::<serde_json::Value>(&chunk.anchor_json)
            .map_err(|error| format!("文本锚点不是有效 JSON：{error}"))?;
    }
    Ok(input)
}

#[derive(Debug)]
struct StageRecord {
    content_hash: String,
    title: String,
    creator: String,
    language: Option<String>,
    parser_version: String,
    normalizer_version: String,
    chunker_version: String,
    expected_chunks: Option<i64>,
    chunk_count: i64,
    total_bytes: i64,
}

fn validate_stage_begin(
    mut input: AiIndexStageBeginInput,
) -> Result<AiIndexStageBeginInput, String> {
    input.content_hash = normalize_content_hash(&input.content_hash)?;
    input.title = validate_text_field("书名", &input.title, 1024, true)?;
    input.creator = validate_text_field("作者", &input.creator, 1024, true)?;
    input.language = normalize_optional_text_field("语言", input.language.as_deref(), 128)?;
    input.parser_version = validate_text_field("解析器版本", &input.parser_version, 128, false)?;
    input.normalizer_version =
        validate_text_field("标准化器版本", &input.normalizer_version, 128, false)?;
    input.chunker_version = validate_text_field("切块器版本", &input.chunker_version, 128, false)?;
    if input
        .expected_chunks
        .is_some_and(|count| u64::from(count) > MAX_STAGE_TOTAL_CHUNKS)
    {
        return Err(format!(
            "AI staging 预期正文块数量不得超过 {MAX_STAGE_TOTAL_CHUNKS}"
        ));
    }
    Ok(input)
}

fn validate_stage_batch(
    mut chunks: Vec<AiIndexChunkInput>,
) -> Result<Vec<AiIndexChunkInput>, String> {
    if chunks.len() > MAX_STAGE_BATCH_CHUNKS {
        return Err(format!(
            "AI staging 单批正文块数量不得超过 {MAX_STAGE_BATCH_CHUNKS}"
        ));
    }
    let mut ids = HashSet::with_capacity(chunks.len());
    for chunk in &mut chunks {
        validate_index_chunk(chunk)?;
        if !ids.insert(chunk.chunk_id.as_str()) {
            return Err("AI staging 单批包含重复正文块 ID".into());
        }
        if chunk_wire_bytes(chunk) > MAX_STAGE_CHUNK_BYTES {
            return Err(format!(
                "AI staging 单个正文块载荷不得超过 {} 字节",
                MAX_STAGE_CHUNK_BYTES
            ));
        }
    }
    Ok(chunks)
}

fn validate_index_chunk(chunk: &mut AiIndexChunkInput) -> Result<(), String> {
    chunk.chunk_id = validate_text_field("正文块 ID", &chunk.chunk_id, 256, false)?;
    chunk.chapter_path = validate_text_field("章节路径", &chunk.chapter_path, 4096, false)?;
    chunk.chapter_title = chunk
        .chapter_title
        .as_deref()
        .map(|value| validate_text_field("章节标题", value, 4096, true))
        .transpose()?;
    chunk.content_type = validate_text_field("内容类型", &chunk.content_type, 64, false)?;
    chunk.original_text = validate_chunk_text("正文", &chunk.original_text, 1_000_000)?;
    chunk.normalized_text = validate_chunk_text("标准化正文", &chunk.normalized_text, 1_000_000)?;
    chunk.anchor_json = validate_text_field("文本锚点", &chunk.anchor_json, 65_536, false)?;
    serde_json::from_str::<serde_json::Value>(&chunk.anchor_json)
        .map_err(|error| format!("文本锚点不是有效 JSON：{error}"))?;
    Ok(())
}

fn chunk_wire_bytes(chunk: &AiIndexChunkInput) -> usize {
    chunk
        .chunk_id
        .len()
        .saturating_add(std::mem::size_of_val(&chunk.spine_index))
        .saturating_add(chunk.chapter_path.len())
        .saturating_add(chunk.chapter_title.as_deref().map_or(0, str::len))
        .saturating_add(chunk.content_type.len())
        .saturating_add(chunk.original_text.len())
        .saturating_add(chunk.normalized_text.len())
        .saturating_add(chunk.anchor_json.len())
}

fn validate_stage_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err("无效的 AI staging ID".into());
    }
    Ok(())
}

fn validate_search_query(query: &str) -> Result<String, String> {
    validate_text_field("搜索词", query.trim(), 512, false)
}

fn validate_text_field(
    name: &str,
    value: &str,
    max_chars: usize,
    allow_empty: bool,
) -> Result<String, String> {
    let value = value.trim();
    if (!allow_empty && value.is_empty())
        || value.chars().count() > max_chars
        || value.chars().any(char::is_control)
    {
        return Err(format!("无效的{name}"));
    }
    Ok(value.to_string())
}

fn normalize_optional_text_field(
    name: &str,
    value: Option<&str>,
    max_chars: usize,
) -> Result<Option<String>, String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| validate_text_field(name, value, max_chars, false))
        .transpose()
}

fn validate_chunk_text(name: &str, value: &str, max_chars: usize) -> Result<String, String> {
    if value.trim().is_empty()
        || value.chars().count() > max_chars
        || value
            .chars()
            .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Err(format!("无效的{name}"));
    }
    Ok(value.to_string())
}

pub(super) fn read_search_hit(row: &rusqlite::Row<'_>) -> rusqlite::Result<AiSearchHit> {
    Ok(AiSearchHit {
        content_hash: row.get(0)?,
        title: row.get(1)?,
        creator: row.get(2)?,
        language: row.get(3)?,
        chunk_id: row.get(4)?,
        spine_index: row.get::<_, i64>(5)?.max(0) as u32,
        chapter_path: row.get(6)?,
        chapter_title: row.get(7)?,
        content_type: row.get(8)?,
        original_text: row.get(9)?,
        normalized_text: row.get(10)?,
        anchor_json: row.get(11)?,
    })
}

fn count(connection: &Connection, table: &str) -> Result<u64, String> {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    connection
        .query_row(&sql, [], |row| row.get::<_, i64>(0))
        .map(|count| count as u64)
        .map_err(|error| format!("读取 AI {table} 数量失败：{error}"))
}

fn read_job(connection: &Connection, id: &str) -> Result<AiJob, String> {
    connection
        .query_row(
            "SELECT id, kind, content_hash, state, progress, error, cancel_requested, created_at_ms, updated_at_ms FROM jobs WHERE id = ?1",
            [id],
            read_job_row,
        )
        .optional()
        .map_err(|error| format!("读取 AI 任务失败：{error}"))?
        .ok_or_else(|| "AI 任务不存在".into())
}

fn find_active_task(connection: &Connection, kind: &str) -> Result<Option<AiJob>, String> {
    let id = connection
        .query_row(
            "SELECT id FROM jobs
             WHERE kind = ?1 AND state IN ('queued', 'running', 'paused')
             ORDER BY created_at_ms ASC, id ASC LIMIT 1",
            [kind],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| format!("读取 AI 活动任务失败：{error}"))?;
    id.map(|id| read_job(connection, &id)).transpose()
}

/// Normalize only the known legacy exit reason, without rewriting history.
fn project_task_error(state: TaskState, cancel_requested: bool, error: Option<String>) -> Option<String> {
    if state == TaskState::Cancelled && cancel_requested && error.as_deref() == Some(LEGACY_APP_EXIT_REASON) {
        Some(APP_EXIT_REASON.to_string())
    } else {
        error
    }
}

fn read_job_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AiJob> {
    let state: String = row.get(3)?;
    let state = TaskState::parse(&state).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            3,
            rusqlite::types::Type::Text,
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("unknown task state: {state}"),
            )
            .into(),
        )
    })?;
    let cancel_requested = row.get::<_, i64>(6)? != 0;
    let error = project_task_error(state, cancel_requested, row.get(5)?);
    Ok(AiJob {
        id: row.get(0)?,
        kind: row.get(1)?,
        content_hash: row.get(2)?,
        state,
        progress: row.get(4)?,
        error,
        cancel_requested,
        created_at_ms: row.get::<_, i64>(7)?.max(0) as u64,
        updated_at_ms: row.get::<_, i64>(8)?.max(0) as u64,
    })
}

#[cfg(test)]
fn validate_task_kind(kind: &str) -> Result<String, String> {
    let kind = kind.trim();
    if kind.is_empty() || kind.chars().count() > 128 || !kind.chars().all(|c| !c.is_control()) {
        return Err("无效的 AI 任务类型".into());
    }
    Ok(kind.to_string())
}

fn validate_job_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err("无效的 AI 任务 ID".into());
    }
    Ok(())
}

pub(crate) fn normalize_content_hash(hash: &str) -> Result<String, String> {
    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("内容指纹必须是 64 位十六进制 SHA-256".into());
    }
    Ok(hash.to_ascii_lowercase())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests;
