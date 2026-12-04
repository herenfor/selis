//! Device-local linked library thumbnails operations and in-memory index cache.
//!
//! `ThumbnailCache` lazily loads `thumbnails/index.json` once per library root,
//! runs `reconcile_thumbnail_cache_at` once on the first `list_records` or
//! thumbnail write, tracks cumulative cache bytes incrementally for O(1) fast
//! path writes/LRU checks, allows concurrent file reads under a shared I/O
//! lock, and persists `index.json` updates via a single-flight coalesced
//! background flusher (with immediate flush on MIME change and shutdown).

use super::*;
use std::sync::RwLock;
use std::time::Duration;

const THUMBNAIL_INDEX_FLUSH_DELAY: Duration = Duration::from_millis(80);

pub(super) type ThumbnailMimeMap = HashMap<String, String>;

pub(super) trait ThumbnailMimeLookup {
    fn thumbnail_mime(&self, hash: &str) -> String;
}

impl ThumbnailMimeLookup for ThumbnailIndex {
    fn thumbnail_mime(&self, hash: &str) -> String {
        self.entries
            .iter()
            .find(|entry| entry.content_hash == hash)
            .map(|entry| entry.mime.clone())
            .unwrap_or_default()
    }
}

impl ThumbnailMimeLookup for ThumbnailMimeMap {
    fn thumbnail_mime(&self, hash: &str) -> String {
        self.get(hash).cloned().unwrap_or_default()
    }
}

#[derive(Debug, Clone)]
struct CachedThumbnailEntry {
    mime: String,
    size: u64,
    last_accessed_at_ms: u64,
    seq: u64,
}

#[derive(Default)]
struct ThumbnailCacheInner {
    root: Option<PathBuf>,
    reconciled: bool,
    entries: HashMap<String, CachedThumbnailEntry>,
    total_bytes: u64,
    next_seq: u64,
    dirty_gen: u64,
    flushed_gen: u64,
    flush_running: bool,
    disk_index_reads: u64,
    reconcile_runs: u64,
    disk_index_writes: u64,
}

impl ThumbnailCacheInner {
    fn snapshot_index(&self) -> ThumbnailIndex {
        let mut ordered: Vec<(&String, &CachedThumbnailEntry)> = self.entries.iter().collect();
        ordered.sort_by_key(|(_, entry)| entry.seq);
        ThumbnailIndex {
            entries: ordered
                .into_iter()
                .map(|(hash, entry)| ThumbnailEntry {
                    content_hash: hash.clone(),
                    mime: entry.mime.clone(),
                    size: entry.size,
                    last_accessed_at_ms: entry.last_accessed_at_ms,
                })
                .collect(),
        }
    }

    fn load_from_index(&mut self, root: PathBuf, index: ThumbnailIndex, reconciled: bool) {
        self.root = Some(root);
        self.reconciled = reconciled;
        self.entries.clear();
        self.total_bytes = 0;
        // Never reset `next_seq`: keeping it monotonic across reloads/reconciliations
        // ensures a delayed `evict_stale_entry_at` can never collide with a rewritten entry.
        for entry in index.entries {
            self.insert_entry(
                entry.content_hash,
                entry.mime,
                entry.size,
                entry.last_accessed_at_ms,
            );
        }
        self.dirty_gen = 0;
        self.flushed_gen = 0;
    }

    fn insert_entry(&mut self, hash: String, mime: String, size: u64, last_accessed_at_ms: u64) {
        if let Some(previous) = self.entries.remove(&hash) {
            self.total_bytes = self.total_bytes.saturating_sub(previous.size);
        }
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        self.total_bytes = self.total_bytes.saturating_add(size);
        self.entries.insert(
            hash,
            CachedThumbnailEntry {
                mime,
                size,
                last_accessed_at_ms,
                seq,
            },
        );
    }

    fn remove_entry(&mut self, hash: &str) -> Option<CachedThumbnailEntry> {
        let removed = self.entries.remove(hash)?;
        self.total_bytes = self.total_bytes.saturating_sub(removed.size);
        Some(removed)
    }

    fn plan_evictions(&self, max_cache_bytes: u64) -> Vec<String> {
        if self.total_bytes <= max_cache_bytes {
            return Vec::new();
        }
        let mut candidates: Vec<(&str, u64, u64, u64)> = self
            .entries
            .iter()
            .map(|(hash, entry)| {
                (
                    hash.as_str(),
                    entry.last_accessed_at_ms,
                    entry.seq,
                    entry.size,
                )
            })
            .collect();
        candidates.sort_by_key(|&(_, last_accessed, seq, _)| (last_accessed, seq));
        let mut projected = self.total_bytes;
        let mut evict = Vec::new();
        for (hash, _, _, size) in candidates {
            if projected <= max_cache_bytes {
                break;
            }
            projected = projected.saturating_sub(size);
            evict.push(hash.to_owned());
        }
        evict
    }

    fn mark_dirty(&mut self) {
        self.dirty_gen = self.dirty_gen.saturating_add(1);
    }
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ThumbnailCacheStats {
    pub(super) entry_count: usize,
    pub(super) total_bytes: u64,
    pub(super) disk_index_reads: u64,
    pub(super) reconcile_runs: u64,
    pub(super) disk_index_writes: u64,
}

/// Process-lifetime in-memory thumbnail cache with strict lock ordering:
/// `LinkedLibraryWriteState.0` -> `io_lock` -> `disk_write_lock` -> `inner`.
#[derive(Clone)]
pub(crate) struct ThumbnailCache {
    io_lock: Arc<RwLock<()>>,
    disk_write_lock: Arc<Mutex<()>>,
    inner: Arc<Mutex<ThumbnailCacheInner>>,
    max_cache_bytes: u64,
    flush_delay: Duration,
}

impl Default for ThumbnailCache {
    fn default() -> Self {
        Self::with_config(MAX_THUMBNAIL_CACHE_BYTES, THUMBNAIL_INDEX_FLUSH_DELAY)
    }
}

impl ThumbnailCache {
    pub(super) fn with_config(max_cache_bytes: u64, flush_delay: Duration) -> Self {
        Self {
            io_lock: Arc::new(RwLock::new(())),
            disk_write_lock: Arc::new(Mutex::new(())),
            inner: Arc::new(Mutex::new(ThumbnailCacheInner::default())),
            max_cache_bytes,
            flush_delay,
        }
    }

    fn lock_inner(&self) -> Result<std::sync::MutexGuard<'_, ThumbnailCacheInner>, String> {
        self.inner
            .lock()
            .map_err(|_| "缩略图缓存状态锁已损坏".to_string())
    }

    fn read_io(&self) -> Result<std::sync::RwLockReadGuard<'_, ()>, String> {
        self.io_lock
            .read()
            .map_err(|_| "缩略图读写锁已损坏".to_string())
    }

    fn write_io(&self) -> Result<std::sync::RwLockWriteGuard<'_, ()>, String> {
        self.io_lock
            .write()
            .map_err(|_| "缩略图读写锁已损坏".to_string())
    }

    fn lock_disk_write(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.disk_write_lock
            .lock()
            .map_err(|_| "缩略图索引落盘锁已损坏".to_string())
    }

    /// Lazily loads `thumbnails/index.json` once for `root` without running
    /// directory reconciliation (so read-only queries and committed record
    /// mutations never delete unrelated files or fail due to stray cache state).
    pub(super) fn ensure_loaded_at(&self, root: &Path) -> Result<(), String> {
        {
            let inner = self.lock_inner()?;
            if inner.root.as_deref() == Some(root) {
                return Ok(());
            }
        }
        let _io_guard = self.write_io()?;
        let _disk_guard = self.lock_disk_write()?;
        let needs_old_flush = {
            let inner = self.lock_inner()?;
            if inner.root.as_deref() == Some(root) {
                return Ok(());
            }
            inner.root.is_some() && inner.flushed_gen < inner.dirty_gen
        };
        if needs_old_flush {
            self.flush_under_disk_lock(false)?;
        }

        let index = load_thumbnail_index_at(root)?;
        let mut inner = self.lock_inner()?;
        inner.load_from_index(root.to_path_buf(), index, false);
        inner.disk_index_reads += 1;
        Ok(())
    }

    /// Ensures the cache is loaded and reconciled once per `root` (matching
    /// the two baseline reconciliation sites: `list_records` and `write_raw`).
    pub(super) fn ensure_reconciled_at(&self, root: &Path) -> Result<(), String> {
        {
            let inner = self.lock_inner()?;
            if inner.root.as_deref() == Some(root) && inner.reconciled {
                return Ok(());
            }
        }
        let _io_guard = self.write_io()?;
        let _disk_guard = self.lock_disk_write()?;

        let (already_loaded_this_root, was_dirty, needs_old_flush, loaded_snapshot) = {
            let inner = self.lock_inner()?;
            if inner.root.as_deref() == Some(root) {
                if inner.reconciled {
                    return Ok(());
                }
                (
                    true,
                    inner.flushed_gen < inner.dirty_gen,
                    false,
                    Some(inner.snapshot_index()),
                )
            } else {
                (
                    false,
                    false,
                    inner.root.is_some() && inner.flushed_gen < inner.dirty_gen,
                    None,
                )
            }
        };

        if needs_old_flush {
            self.flush_under_disk_lock(false)?;
        }

        let mut index = match loaded_snapshot {
            Some(snapshot) => snapshot,
            None => load_thumbnail_index_at(root)?,
        };
        let reconciled_changed =
            reconcile_thumbnail_cache_at(root, &mut index, self.max_cache_bytes)?;
        let should_persist = reconciled_changed || was_dirty;
        if should_persist {
            save_thumbnail_index_at(root, &index)?;
        }

        let mut inner = self.lock_inner()?;
        inner.load_from_index(root.to_path_buf(), index, true);
        if !already_loaded_this_root {
            inner.disk_index_reads += 1;
        }
        inner.reconcile_runs += 1;
        if should_persist {
            inner.disk_index_writes += 1;
        }
        Ok(())
    }

    fn acquire_loaded_read_io(
        &self,
        root: &Path,
    ) -> Result<std::sync::RwLockReadGuard<'_, ()>, String> {
        loop {
            self.ensure_loaded_at(root)?;
            let guard = self.read_io()?;
            let loaded = {
                let inner = self.lock_inner()?;
                inner.root.as_deref() == Some(root)
            };
            if loaded {
                return Ok(guard);
            }
        }
    }

    fn acquire_loaded_write_io(
        &self,
        root: &Path,
        require_reconciled: bool,
    ) -> Result<std::sync::RwLockWriteGuard<'_, ()>, String> {
        loop {
            if require_reconciled {
                self.ensure_reconciled_at(root)?;
            } else {
                self.ensure_loaded_at(root)?;
            }
            let guard = self.write_io()?;
            let ready = {
                let inner = self.lock_inner()?;
                inner.root.as_deref() == Some(root) && (!require_reconciled || inner.reconciled)
            };
            if ready {
                return Ok(guard);
            }
        }
    }

    pub(super) fn mime_at(&self, root: &Path, hash: &str) -> Result<String, String> {
        let _io_read = self.acquire_loaded_read_io(root)?;
        let inner = self.lock_inner()?;
        Ok(inner
            .entries
            .get(hash)
            .map(|entry| entry.mime.clone())
            .unwrap_or_default())
    }

    pub(super) fn mimes_snapshot_at(&self, root: &Path) -> Result<ThumbnailMimeMap, String> {
        let _io_read = self.acquire_loaded_read_io(root)?;
        let inner = self.lock_inner()?;
        Ok(inner
            .entries
            .iter()
            .map(|(hash, entry)| (hash.clone(), entry.mime.clone()))
            .collect())
    }

    pub(super) fn reconcile_and_mimes_snapshot_at(
        &self,
        root: &Path,
    ) -> Result<ThumbnailMimeMap, String> {
        loop {
            self.ensure_reconciled_at(root)?;
            let _io_read = self.read_io()?;
            let inner = self.lock_inner()?;
            if inner.root.as_deref() == Some(root) && inner.reconciled {
                return Ok(inner
                    .entries
                    .iter()
                    .map(|(hash, entry)| (hash.clone(), entry.mime.clone()))
                    .collect());
            }
        }
    }

    pub(super) fn read_at(&self, root: &Path, hash: &str) -> Result<Vec<u8>, String> {
        Ok(self
            .read_with_mime_at_with_time(root, hash, now_ms())?
            .map(|(bytes, _)| bytes)
            .unwrap_or_default())
    }

    pub(super) fn read_with_mime_at(
        &self,
        root: &Path,
        hash: &str,
    ) -> Result<Option<(Vec<u8>, String)>, String> {
        self.read_with_mime_at_with_time(root, hash, now_ms())
    }

    #[cfg(test)]
    pub(super) fn read_at_with_time(
        &self,
        root: &Path,
        hash: &str,
        now: u64,
    ) -> Result<Vec<u8>, String> {
        Ok(self
            .read_with_mime_at_with_time(root, hash, now)?
            .map(|(bytes, _)| bytes)
            .unwrap_or_default())
    }

    pub(super) fn read_with_mime_at_with_time(
        &self,
        root: &Path,
        hash: &str,
        now: u64,
    ) -> Result<Option<(Vec<u8>, String)>, String> {
        let path = thumbnail_path_at(root, hash)?;
        let io_read = self.acquire_loaded_read_io(root)?;
        let lookup = {
            let inner = self.lock_inner()?;
            inner.entries.get(hash).map(|entry| {
                (
                    entry.mime.clone(),
                    entry.size,
                    entry.last_accessed_at_ms,
                    entry.seq,
                )
            })
        };

        let Some((mime, expected_size, last_accessed_at_ms, seq)) = lookup else {
            drop(io_read);
            if path.exists() {
                let _io_write = self.write_io()?;
                let still_missing = {
                    let inner = self.lock_inner()?;
                    inner.root.as_deref() == Some(root) && !inner.entries.contains_key(hash)
                };
                if still_missing && path.exists() {
                    fs::remove_file(&path)
                        .map_err(|error| format!("无法清理孤立封面缓存：{error}"))?;
                }
            }
            return Ok(None);
        };

        if !matches!(mime.as_str(), "image/jpeg" | "image/webp") {
            drop(io_read);
            self.evict_stale_entry_at(root, hash, seq, true)?;
            return Ok(None);
        }

        let mut file = match File::open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                drop(io_read);
                self.evict_stale_entry_at(root, hash, seq, false)?;
                return Ok(None);
            }
            Err(error) => return Err(format!("无法读取封面缓存属性：{error}")),
        };
        let size = file
            .metadata()
            .map_err(|error| format!("无法读取封面缓存属性：{error}"))?
            .len();
        if size > MAX_THUMBNAIL_BYTES as u64 || size != expected_size {
            drop(file);
            drop(io_read);
            self.evict_stale_entry_at(root, hash, seq, true)?;
            return Err("封面缓存大小异常，已删除".into());
        }
        let mut bytes = Vec::with_capacity(size as usize);
        file.read_to_end(&mut bytes)
            .map_err(|error| format!("无法读取封面缓存：{error}"))?;
        if bytes.len() as u64 != expected_size {
            drop(file);
            drop(io_read);
            self.evict_stale_entry_at(root, hash, seq, true)?;
            return Err("封面缓存大小异常，已删除".into());
        }
        if bytes_conflict_with_mime(&bytes, &mime) {
            drop(file);
            drop(io_read);
            self.evict_stale_entry_at(root, hash, seq, true)?;
            return Err("封面缓存格式异常，已删除".into());
        }

        let mut should_flush = false;
        if now.saturating_sub(last_accessed_at_ms) >= THUMBNAIL_ACCESS_WRITE_INTERVAL_MS {
            let mut inner = self.lock_inner()?;
            if inner.root.as_deref() == Some(root) {
                if let Some(entry) = inner.entries.get(hash) {
                    if entry.seq == seq
                        && now.saturating_sub(entry.last_accessed_at_ms)
                            >= THUMBNAIL_ACCESS_WRITE_INTERVAL_MS
                    {
                        let next_seq = inner.next_seq;
                        inner.next_seq = inner.next_seq.saturating_add(1);
                        if let Some(entry) = inner.entries.get_mut(hash) {
                            entry.last_accessed_at_ms = now;
                            entry.seq = next_seq;
                        }
                        inner.mark_dirty();
                        should_flush = true;
                    }
                }
            }
        }
        drop(io_read);
        if should_flush {
            self.schedule_async_flush();
        }
        Ok(Some((bytes, mime)))
    }

    pub(super) fn evict_stale_entry_at(
        &self,
        root: &Path,
        hash: &str,
        expected_seq: u64,
        remove_file: bool,
    ) -> Result<(), String> {
        let _io_write = self.write_io()?;
        let matches = {
            let inner = self.lock_inner()?;
            inner.root.as_deref() == Some(root)
                && inner
                    .entries
                    .get(hash)
                    .is_some_and(|entry| entry.seq == expected_seq)
        };
        if !matches {
            return Ok(());
        }
        if remove_file {
            let path = thumbnail_path_at(root, hash)?;
            if path.exists() {
                fs::remove_file(&path)
                    .map_err(|error| format!("无法删除封面缓存：{error}"))?;
            }
        }
        let changed = {
            let mut inner = self.lock_inner()?;
            if inner.root.as_deref() == Some(root)
                && inner
                    .entries
                    .get(hash)
                    .is_some_and(|entry| entry.seq == expected_seq)
            {
                inner.remove_entry(hash);
                inner.mark_dirty();
                true
            } else {
                false
            }
        };
        if changed {
            self.schedule_async_flush();
        }
        Ok(())
    }

    pub(super) fn write_at(
        &self,
        root: &Path,
        hash: &str,
        mime: &str,
        bytes: &[u8],
    ) -> Result<(), String> {
        self.write_at_with_time(root, hash, mime, bytes, now_ms())
    }

    pub(super) fn write_at_with_time(
        &self,
        root: &Path,
        hash: &str,
        mime: &str,
        bytes: &[u8],
        now: u64,
    ) -> Result<(), String> {
        let path = thumbnail_path_at(root, hash)?;
        let _io_write = self.acquire_loaded_write_io(root, true)?;
        atomic_write_bytes(&path, bytes)?;

        let (evict_hashes, mime_changed) = {
            let mut inner = self.lock_inner()?;
            let mime_changed = inner
                .entries
                .get(hash)
                .is_some_and(|previous| previous.mime != mime);
            inner.insert_entry(hash.to_owned(), mime.to_owned(), bytes.len() as u64, now);
            inner.mark_dirty();
            (inner.plan_evictions(self.max_cache_bytes), mime_changed)
        };

        let mut evicted = Vec::with_capacity(evict_hashes.len());
        let mut evict_error = None;
        for evict_hash in evict_hashes {
            let evict_path = match thumbnail_path_at(root, &evict_hash) {
                Ok(path) => path,
                Err(error) => {
                    evict_error = Some(error);
                    break;
                }
            };
            if evict_path.exists() {
                if let Err(error) = fs::remove_file(&evict_path) {
                    evict_error = Some(format!("无法删除封面缓存：{error}"));
                    break;
                }
            }
            evicted.push(evict_hash);
        }

        if !evicted.is_empty() {
            let mut inner = self.lock_inner()?;
            for evict_hash in &evicted {
                inner.remove_entry(evict_hash);
            }
            inner.mark_dirty();
        }

        // Format-flipping an existing hash (e.g. JPEG -> WebP) flushes immediately
        // on this blocking worker so crash recovery cannot observe stale MIME.
        let immediate_flush_result = if mime_changed {
            self.flush_now_inner(false)
        } else {
            Ok(())
        };
        drop(_io_write);

        if !mime_changed {
            self.schedule_async_flush();
        }
        immediate_flush_result?;
        if let Some(error) = evict_error {
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn remove_many_at(&self, root: &Path, hashes: &[String]) -> Result<(), String> {
        let mut paths = Vec::with_capacity(hashes.len());
        for hash in hashes {
            paths.push((hash.as_str(), thumbnail_path_at(root, hash)?));
        }
        let _io_write = self.acquire_loaded_write_io(root, false)?;
        let mut removed_hashes = Vec::with_capacity(paths.len());
        let mut remove_error = None;
        for (hash, path) in paths {
            if path.exists() {
                if let Err(error) = fs::remove_file(&path) {
                    remove_error = Some(format!("无法删除封面缓存：{error}"));
                    break;
                }
            }
            removed_hashes.push(hash);
        }

        let mut dirty = false;
        if !removed_hashes.is_empty() {
            let mut inner = self.lock_inner()?;
            for hash in removed_hashes {
                if inner.remove_entry(hash).is_some() {
                    dirty = true;
                }
            }
            if dirty {
                inner.mark_dirty();
            }
        }
        drop(_io_write);

        if dirty {
            self.schedule_async_flush();
        }
        if let Some(error) = remove_error {
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn remove_at(&self, root: &Path, hash: &str) -> Result<(), String> {
        self.remove_many_at(root, &[hash.to_owned()])
    }

    /// Runs a legacy disk-mutating operation (such as `delete_records_at`) while
    /// holding exclusive thumbnail I/O and index-flush locks so concurrent reads
    /// and background flushes cannot interleave with or overwrite the disk commit.
    pub(super) fn with_exclusive_disk_index<T>(
        &self,
        root: &Path,
        removed_hashes: &[String],
        work: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let _io_write = self.write_io()?;
        let _disk_guard = self.lock_disk_write()?;
        self.flush_under_disk_lock(false)?;
        match work() {
            Ok(value) => {
                let mut inner = self.lock_inner()?;
                if inner.root.as_deref() == Some(root) {
                    for hash in removed_hashes {
                        inner.remove_entry(hash);
                    }
                    // `io_lock.write()` blocked concurrent mutations and we flushed above.
                    inner.flushed_gen = inner.dirty_gen;
                }
                Ok(value)
            }
            Err(error) => {
                // `work` may have partially updated disk files/index before failing;
                // drop the cached view so the next access re-syncs cleanly from disk.
                if let Ok(mut inner) = self.inner.lock() {
                    if inner.root.as_deref() == Some(root) {
                        inner.root = None;
                        inner.reconciled = false;
                        inner.entries.clear();
                        inner.total_bytes = 0;
                        inner.dirty_gen = 0;
                        inner.flushed_gen = 0;
                    }
                }
                Err(error)
            }
        }
    }

    #[cfg(test)]
    pub(super) fn flush_now(&self) -> Result<(), String> {
        self.flush_now_inner(false)
    }

    /// Waits for any in-flight thumbnail write/delete (via `io_lock.write()`)
    /// before flushing all dirty index updates to disk.
    pub(super) fn flush_for_shutdown(&self) -> Result<(), String> {
        let _io_write = self.write_io()?;
        self.flush_now_inner(false)
    }

    fn drain_dirty_flushes(&self) -> Result<(), String> {
        let result = self.flush_now_inner(true);
        if let Err(error) = &result {
            eprintln!("缩略图索引异步落盘失败：{error}");
            if let Ok(mut inner) = self.inner.lock() {
                inner.flush_running = false;
            }
        }
        result
    }

    fn flush_now_inner(&self, clear_running: bool) -> Result<(), String> {
        let _disk_guard = self.lock_disk_write()?;
        self.flush_under_disk_lock(clear_running)
    }

    fn flush_under_disk_lock(&self, clear_running: bool) -> Result<(), String> {
        loop {
            let pending = {
                let mut inner = self.lock_inner()?;
                if inner.flushed_gen >= inner.dirty_gen {
                    if clear_running {
                        inner.flush_running = false;
                    }
                    return Ok(());
                }
                let Some(root) = inner.root.clone() else {
                    if clear_running {
                        inner.flush_running = false;
                    }
                    return Ok(());
                };
                (root, inner.dirty_gen, inner.snapshot_index())
            };
            let (root, target_gen, snapshot) = pending;
            save_thumbnail_index_at(&root, &snapshot)?;
            let mut inner = self.lock_inner()?;
            inner.disk_index_writes += 1;
            if inner.root.as_deref() == Some(root.as_path()) {
                inner.flushed_gen = inner.flushed_gen.max(target_gen);
            }
            if inner.flushed_gen >= inner.dirty_gen {
                if clear_running {
                    inner.flush_running = false;
                }
                return Ok(());
            }
        }
    }

    fn schedule_async_flush(&self) {
        let should_spawn = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            if inner.flushed_gen >= inner.dirty_gen || inner.flush_running {
                false
            } else {
                inner.flush_running = true;
                true
            }
        };
        if !should_spawn {
            return;
        }
        let handle = self.clone();
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                if !handle.flush_delay.is_zero() {
                    tokio::time::sleep(handle.flush_delay).await;
                }
                let guard_cache = handle.clone();
                let join = tokio::task::spawn_blocking(move || {
                    let _ = handle.drain_dirty_flushes();
                })
                .await;
                if join.is_err() {
                    if let Ok(mut inner) = guard_cache.inner.lock() {
                        inner.flush_running = false;
                    }
                }
            });
        } else {
            let _ = self.drain_dirty_flushes();
        }
    }

    #[cfg(test)]
    pub(super) fn stats(&self) -> ThumbnailCacheStats {
        let inner = self.inner.lock().expect("thumbnail cache lock");
        ThumbnailCacheStats {
            entry_count: inner.entries.len(),
            total_bytes: inner.total_bytes,
            disk_index_reads: inner.disk_index_reads,
            reconcile_runs: inner.reconcile_runs,
            disk_index_writes: inner.disk_index_writes,
        }
    }

    #[cfg(test)]
    pub(super) fn lock_disk_write_for_test(&self) -> std::sync::MutexGuard<'_, ()> {
        self.disk_write_lock.lock().expect("disk write lock")
    }

    #[cfg(test)]
    pub(super) fn lock_io_write_for_test(&self) -> std::sync::RwLockWriteGuard<'_, ()> {
        self.io_lock.write().expect("io write lock")
    }

    #[cfg(test)]
    pub(super) fn record_dirty_entry_for_test(
        &self,
        hash: String,
        mime: String,
        size: u64,
        last_accessed_at_ms: u64,
    ) {
        let mut inner = self.inner.lock().expect("thumbnail cache lock");
        inner.insert_entry(hash, mime, size, last_accessed_at_ms);
        inner.mark_dirty();
    }
    #[cfg(test)]
    pub(super) fn entry_seq_for_test(&self, hash: &str) -> Option<u64> {
        self.inner
            .lock()
            .expect("thumbnail cache lock")
            .entries
            .get(hash)
            .map(|entry| entry.seq)
    }
}

pub(super) fn thumbnail_cache(app: &AppHandle) -> ThumbnailCache {
    app.state::<LinkedLibraryWriteState>().1.clone()
}

pub(super) fn thumbnail_mimes_snapshot(app: &AppHandle) -> Result<ThumbnailMimeMap, String> {
    let root = library_root(app)?;
    thumbnail_cache(app).mimes_snapshot_at(&root)
}

pub(super) fn reconcile_and_thumbnail_mimes_snapshot(
    app: &AppHandle,
) -> Result<ThumbnailMimeMap, String> {
    let root = library_root(app)?;
    thumbnail_cache(app).reconcile_and_mimes_snapshot_at(&root)
}

pub(super) fn thumbnail_mime_for(app: &AppHandle, hash: &str) -> Result<String, String> {
    let root = library_root(app)?;
    thumbnail_cache(app).mime_at(&root, hash)
}

pub(super) fn remove_thumbnail_cached(app: &AppHandle, hash: &str) -> Result<(), String> {
    let root = library_root(app)?;
    thumbnail_cache(app).remove_at(&root, hash)
}

pub(super) fn remove_thumbnails_cached(app: &AppHandle, hashes: &[String]) -> Result<(), String> {
    let root = library_root(app)?;
    thumbnail_cache(app).remove_many_at(&root, hashes)
}

/// Synchronously waits for in-flight thumbnail writes and flushes pending index
/// updates before process exit.
pub(crate) fn flush_thumbnail_cache(app: &AppHandle) {
    if let Some(state) = app.try_state::<LinkedLibraryWriteState>() {
        let _ = state.1.flush_for_shutdown();
    }
}

/// Immediately flushes pending thumbnail index updates on a blocking worker so
/// mobile suspend callbacks never stall the native UI event loop.
#[cfg(mobile)]
pub(crate) fn flush_thumbnail_cache_async(app: &AppHandle) {
    if let Some(state) = app.try_state::<LinkedLibraryWriteState>() {
        let cache = state.1.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _ = cache.flush_for_shutdown();
        });
    }
}

pub(super) fn read_thumbnail_blocking(
    app: &AppHandle,
    content_hash: &str,
) -> Result<tauri::ipc::Response, String> {
    let root = library_root(app)?;
    let bytes = thumbnail_cache(app).read_at(&root, content_hash)?;
    Ok(tauri::ipc::Response::new(bytes))
}

pub(crate) fn read_thumbnail_with_mime(
    app: &AppHandle,
    content_hash: &str,
) -> Result<Option<(Vec<u8>, String)>, String> {
    let root = library_root(app)?;
    thumbnail_cache(app).read_with_mime_at(&root, content_hash)
}

pub(super) fn write_thumbnail_blocking(
    app: &AppHandle,
    hash: String,
    mime: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let state = app.state::<LinkedLibraryWriteState>();
    let _guard = state
        .0
        .lock()
        .map_err(|_| "链接书库写入锁已损坏".to_string())?;
    if !load_records(app)?
        .iter()
        .any(|record| record.content_hash == hash)
    {
        return Err("书库中没有这本书，拒绝写入缓存".into());
    }
    let root = library_root(app)?;
    state.1.write_at(&root, &hash, &mime, &bytes)
}

pub(super) fn delete_thumbnail_blocking(
    app: &AppHandle,
    content_hash: &str,
) -> Result<(), String> {
    let state = app.state::<LinkedLibraryWriteState>();
    let _guard = state
        .0
        .lock()
        .map_err(|_| "链接书库写入锁已损坏".to_string())?;
    let root = library_root(app)?;
    state.1.remove_at(&root, content_hash)
}

pub(super) fn thumbnail_path_at(root: &Path, hash: &str) -> Result<PathBuf, String> {
    if !valid_content_hash(hash) {
        return Err("无效的书籍内容指纹".into());
    }
    Ok(thumbnails_root_at(root).join(format!("{hash}.thumb")))
}

pub(super) fn remove_thumbnail_at(
    root: &Path,
    index: &mut ThumbnailIndex,
    hash: &str,
) -> Result<(), String> {
    let path = thumbnail_path_at(root, hash)?;
    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("无法删除封面缓存：{error}"))?;
    }
    index.entries.retain(|entry| entry.content_hash != hash);
    Ok(())
}

pub(super) fn prune_thumbnail_cache_at(
    root: &Path,
    index: &mut ThumbnailIndex,
    max_cache_bytes: u64,
) -> Result<(), String> {
    index.entries.sort_by_key(|entry| entry.last_accessed_at_ms);
    let mut bytes: u64 = index.entries.iter().map(|entry| entry.size).sum();
    let mut evict = Vec::new();
    for entry in &index.entries {
        if bytes <= max_cache_bytes {
            break;
        }
        bytes = bytes.saturating_sub(entry.size);
        evict.push(entry.content_hash.clone());
    }
    for hash in evict {
        remove_thumbnail_at(root, index, &hash)?;
    }
    Ok(())
}

pub(super) fn thumbnail_hash_from_file_name(name: &str) -> Option<&str> {
    let hash = name.strip_suffix(".thumb")?;
    valid_content_hash(hash).then_some(hash)
}

/// Detects cross-format JPEG/WebP mismatches after an interrupted same-length
/// overwrite so both direct cold reads and restart reconciliation reject
/// mismatched bytes instead of serving them under the stale MIME.
fn bytes_conflict_with_mime(bytes: &[u8], mime: &str) -> bool {
    let is_jpeg = bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF;
    let is_webp = bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
    (mime == "image/jpeg" && is_webp) || (mime == "image/webp" && is_jpeg)
}

fn file_conflicts_with_mime(path: &Path, mime: &str) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut header = [0u8; 12];
    let mut read = 0usize;
    while read < header.len() {
        match file.read(&mut header[read..]) {
            Ok(0) => break,
            Ok(n) => read += n,
            Err(_) => return false,
        }
    }
    bytes_conflict_with_mime(&header[..read], mime)
}

/// Repair the regenerable cache after an interrupted file/index commit.
/// Unindexed `.thumb` files and atomic-write `.tmp` leftovers must not escape
/// the 100 MiB accounting boundary across restarts.
pub(super) fn reconcile_thumbnail_cache_at(
    library_root: &Path,
    index: &mut ThumbnailIndex,
    max_cache_bytes: u64,
) -> Result<bool, String> {
    let root = thumbnails_root_at(library_root);
    let mut changed = false;
    let mut retained = Vec::with_capacity(index.entries.len());
    let mut indexed_hashes = HashSet::new();

    for entry in std::mem::take(&mut index.entries) {
        let structurally_valid = valid_content_hash(&entry.content_hash)
            && matches!(entry.mime.as_str(), "image/jpeg" | "image/webp")
            && entry.size > 0
            && entry.size <= MAX_THUMBNAIL_BYTES as u64
            && indexed_hashes.insert(entry.content_hash.clone());
        if !structurally_valid {
            changed = true;
            continue;
        }
        let path = root.join(format!("{}.thumb", entry.content_hash));
        let valid_file = fs::symlink_metadata(&path)
            .map(|metadata| {
                metadata.file_type().is_file()
                    && !metadata.file_type().is_symlink()
                    && metadata.len() == entry.size
            })
            .unwrap_or(false)
            && !file_conflicts_with_mime(&path, &entry.mime);
        if valid_file {
            retained.push(entry);
        } else {
            indexed_hashes.remove(&entry.content_hash);
            if path.exists() {
                fs::remove_file(&path)
                    .map_err(|error| format!("无法清理异常封面缓存：{error}"))?;
            }
            changed = true;
        }
    }
    index.entries = retained;

    match fs::read_dir(&root) {
        Ok(entries) => {
            for item in entries {
                let item = item.map_err(|error| format!("无法扫描封面缓存：{error}"))?;
                let file_type = item
                    .file_type()
                    .map_err(|error| format!("无法读取封面缓存类型：{error}"))?;
                if !file_type.is_file() && !file_type.is_symlink() {
                    continue;
                }
                let name = item.file_name();
                let name = name.to_string_lossy();
                if name == "index.json" {
                    continue;
                }
                let is_indexed = thumbnail_hash_from_file_name(&name)
                    .map(|hash| indexed_hashes.contains(hash))
                    .unwrap_or(false);
                if !is_indexed {
                    fs::remove_file(item.path())
                        .map_err(|error| format!("无法清理孤立封面缓存：{error}"))?;
                    changed = true;
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("无法扫描封面缓存：{error}")),
    }

    let before_prune = index.entries.len();
    prune_thumbnail_cache_at(library_root, index, max_cache_bytes)?;
    Ok(changed || index.entries.len() != before_prune)
}
