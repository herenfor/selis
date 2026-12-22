use super::*;
use serde::Deserialize;

pub(crate) const SHELF_MOVE_RECEIPT: &str = "incomingShelfMove";

#[derive(Deserialize, Serialize)]
pub(crate) struct ShelfMoveReceipt {
    pub hash: String,
    pub source_binding: Option<String>,
}

impl PortableStore {
    /// Called with both repositories exclusively borrowed.
    pub(crate) fn move_local_book(
        &mut self,
        destination: &mut PortableStore,
        hash: &str,
        binding: &str,
        still_authorized: impl FnOnce() -> bool,
    ) -> PortableResult<()> {
        if !dto::valid_content_hash(hash) {
            return Err(PortableError::invalid_entity("无效的书籍内容指纹"));
        }
        let source_path = self
            .connection
            .path()
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| PortableError::storage_error("源资料库必须是本机文件"))?;
        let target_path = destination
            .connection
            .path()
            .filter(|path| !path.is_empty() && *path != source_path.as_str())
            .map(str::to_owned)
            .ok_or_else(|| PortableError::storage_error("目标资料库必须是另一个本机文件"))?;
        let source_first = source_path < target_path;
        // ATTACH with WAL doesn't guarantee cross-file crash atomicity or which
        // shelf commits first. Commit the destination and a recovery receipt
        // together before removing the source.
        self.connection.pragma_update(None, "synchronous", "FULL")?;
        destination.connection.pragma_update(None, "synchronous", "FULL")?;
        let (source, target) = if source_first {
            let source = self.connection.transaction()?;
            (source, destination.connection.transaction()?)
        } else {
            let target = destination.connection.transaction()?;
            (self.connection.transaction()?, target)
        };
        if book_meta_exists(&target, hash)? {
            return Err(PortableError::invalid_entity(
                "目标书架已有同一本书，未移动",
            ));
        }
        if load_meta_json::<ShelfMoveReceipt>(&target, SHELF_MOVE_RECEIPT)?.is_some() {
            return Err(PortableError::storage_error("请先完成上次书籍移动的清理"));
        }
        let source_binding = source
            .query_row("SELECT json FROM device_bindings WHERE hash=?1", [hash], |row| row.get(0))
            .optional()?;
        let snapshot = load_read_snapshot(&source, hash)?;
        let book = snapshot
            .book
            .ok_or_else(|| PortableError::invalid_entity("源书架中没有这本书"))?;
        store_book_shape(&target, hash, &book, &snapshot.revisions)?;
        target.execute(
            "INSERT INTO device_bindings(hash,json) VALUES(?1,?2)",
            params![hash, binding],
        )?;
        let catalog = source.query_row(
            "SELECT meta_version, rich_meta_json, tags_json, reading_status FROM book_local_catalog WHERE hash=?1",
            [hash], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?)),
        ).optional()?;
        if let Some((version, meta, tags, status)) = catalog {
            target.execute(
                "INSERT OR REPLACE INTO book_local_catalog(hash, meta_version, rich_meta_json, tags_json, reading_status)
                 VALUES(?1,?2,?3,?4,?5)",
                params![hash, version, meta, tags, status],
            )?;
        }
        let mut visible = load_local_visible_hashes(&target)?;
        visible.insert(hash.to_owned());
        save_local_visible_hashes(&target, &visible)?;
        let mut new = load_local_is_new_hashes(&target)?;
        if load_local_is_new_hashes(&source)?.contains(hash) {
            new.insert(hash.to_owned());
        }
        save_local_is_new_hashes(&target, &new)?;
        store_counter(&target, load_counter(&source)?.max(load_counter(&target)?))?;

        // Folder ids belong to their original shelf. Only the book-level
        // favorite follows the book.
        let mut source_organization = load_organization(&source)?;
        store_organization_counter(&source, max_observed_counter(&source_organization))?;
        if let Some(favorite) = source_organization
            .books
            .remove(hash)
            .and_then(|entry| entry.favorite)
        {
            let mut organization = load_organization(&target)?;
            store_organization_counter(&target, favorite.stamp.counter)?;
            organization.books.insert(
                hash.to_owned(),
                crate::library_organization::BookOrganization {
                    favorite: Some(favorite),
                    folder_id: None,
                },
            );
            store_organization(&target, &organization)?;
        }

        super::super::local_books::purge(&source, &[hash.to_owned()])?;
        if !still_authorized() {
            return Err(PortableError::invalid_entity("隐私书架已锁定，未移动"));
        }
        put_meta_json(
            &target,
            SHELF_MOVE_RECEIPT,
            &ShelfMoveReceipt { hash: hash.into(), source_binding },
        )?;
        target.commit()?;
        let removed = source.commit();
        destination.release(ReleaseTarget::BookHash(hash.to_owned()))?;
        removed?;
        // Purge pre-upgrade SQLite snapshots next to the source shelf so a book moved
        // into the private shelf leaves no stale plaintext trace in old upgrade backups.
        super::super::schema::prune_old_schema_backups(std::path::Path::new(&source_path), 0);
        self.release(ReleaseTarget::BookHash(hash.to_owned()))?;
        Ok(())
    }

    pub(crate) fn pending_shelf_move(&self) -> PortableResult<Option<ShelfMoveReceipt>> {
        load_meta_json(&self.connection, SHELF_MOVE_RECEIPT)
    }

    pub(crate) fn finish_shelf_move_source(&mut self, receipt: &ShelfMoveReceipt) -> PortableResult<()> {
        self.connection.pragma_update(None, "synchronous", "FULL")?;
        let tx = self.connection.transaction()?;
        if book_meta_exists(&tx, &receipt.hash)? {
            let binding: Option<String> = tx.query_row(
                "SELECT json FROM device_bindings WHERE hash=?1", [&receipt.hash], |row| row.get(0),
            ).optional()?;
            if binding != receipt.source_binding {
                return Err(PortableError::storage_error("源书绑定已更改，无法完成上次移动"));
            }
            store_organization_counter(&tx, max_observed_counter(&load_organization(&tx)?))?;
            super::super::local_books::purge(&tx, std::slice::from_ref(&receipt.hash))?;
        }
        tx.commit()?;
        if let Some(path) = self.connection.path().filter(|p| !p.is_empty()).map(str::to_owned) {
            super::super::schema::prune_old_schema_backups(std::path::Path::new(&path), 0);
        }
        self.release(ReleaseTarget::BookHash(receipt.hash.clone()))
    }

    pub(crate) fn clear_shelf_move(&mut self) -> PortableResult<()> {
        remove_meta(&self.connection, SHELF_MOVE_RECEIPT)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread, time::Duration};

    #[test]
    fn shelf_move_waits_for_writer_and_does_not_block_wal_reader() {
        let dir = tempfile::tempdir().unwrap();
        let source_path = dir.path().join("source.sqlite3");
        let target_path = dir.path().join("target.sqlite3");
        let hash = "a".repeat(64);
        let mut source = PortableStore::open(&source_path).unwrap();
        let mut target = PortableStore::open(&target_path).unwrap();
        source.publish_directory_import_batch(vec![serde_json::json!({
            "contentHash": hash, "title": "Book", "creator": "", "fileName": "book.epub",
            "addedAtMs": 1, "lastReadAtMs": 1, "spineIndex": 0, "page": 0, "progressPct": 0, "isNew": false,
        })], vec![(hash.clone(), "{}".into())], vec![], vec![], &[]).unwrap();
        assert!(source.move_local_book(&mut target, &hash, "{}", || false).is_err());
        assert!(source.binding_raw(&hash).unwrap().is_some());
        assert!(target.binding_raw(&hash).unwrap().is_none());

        let mut attached = super::super::super::open_sqlite(&source_path, OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
        attached.execute("ATTACH DATABASE ? AS target", [target_path.to_str().unwrap()]).unwrap();
        assert_eq!(attached.query_row("PRAGMA target.journal_mode", [], |r| r.get::<_, String>(0)).unwrap(), "wal");
        assert_eq!(attached.query_row("PRAGMA busy_timeout", [], |r| r.get::<_, u32>(0)).unwrap(), 5000);
        let write = attached.transaction_with_behavior(TransactionBehavior::Immediate).unwrap();
        let mut reader = super::super::super::open_sqlite(&target_path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let snapshot = reader.transaction().unwrap();
        assert!(!book_meta_exists(&snapshot, &hash).unwrap());

        let (send, done) = mpsc::channel();
        let moved_hash = hash.clone();
        let worker = thread::spawn(move || {
            send.send(source.move_local_book(&mut target, &moved_hash, "{}", || true)).unwrap();
            assert!(source.binding_raw(&moved_hash).unwrap().is_none());
            assert!(target.binding_raw(&moved_hash).unwrap().is_some());
        });
        assert!(matches!(done.recv_timeout(Duration::from_millis(50)), Err(mpsc::RecvTimeoutError::Timeout)));
        write.commit().unwrap();
        done.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        worker.join().unwrap();
        assert!(!book_meta_exists(&snapshot, &hash).unwrap());
        snapshot.commit().unwrap();
        assert!(book_meta_exists(&reader, &hash).unwrap());
    }

    #[test]
    fn shelf_move_purges_source_schema_backups_to_prevent_private_leak() {
        let dir = tempfile::tempdir().unwrap();
        let source_path = dir.path().join("source.sqlite3");
        let target_path = dir.path().join("target.sqlite3");
        let hash = "b".repeat(64);
        let mut source = PortableStore::open(&source_path).unwrap();
        let mut target = PortableStore::open(&target_path).unwrap();
        source.publish_directory_import_batch(vec![serde_json::json!({
            "contentHash": hash, "title": "Secret", "creator": "", "fileName": "secret.epub",
            "addedAtMs": 1, "lastReadAtMs": 1, "spineIndex": 0, "page": 0, "progressPct": 0, "isNew": false,
        })], vec![(hash.clone(), "{}".into())], vec![], vec![], &[]).unwrap();

        let old_backup = dir.path().join("source.sqlite3.before-v12-00000000-0000-4000-8000-000000000012.sqlite");
        let new_backup = dir.path().join("source.sqlite3.before-v13-00000000-0000-4000-8000-000000000013.sqlite");
        let unrelated = dir.path().join("other.sqlite");
        std::fs::write(&old_backup, b"v12").unwrap();
        std::fs::write(&new_backup, b"v13").unwrap();
        std::fs::write(&unrelated, b"keep").unwrap();

        source.move_local_book(&mut target, &hash, "{}", || true).unwrap();
        assert!(!old_backup.exists());
        assert!(!new_backup.exists());
        assert!(unrelated.exists());
    }
}
