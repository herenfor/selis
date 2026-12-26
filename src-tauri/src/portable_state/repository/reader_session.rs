//! Generation-scoped reads, trusted write bases and local reader writes.
use super::*;
use crate::portable_state::{
    capture_read_basis, prepare_observed_write, write_observed, AdoptSelection, BasisSelection,
    PreparedWrite, ReadBasis, WriteIntent,
};
use serde::de::DeserializeOwned;

pub(super) struct ReadSnapshot {
    pub(super) book_hash: String,
    pub(super) book: Option<PortableBook>,
    pub(super) revisions: BTreeMap<String, u64>,
}

pub(super) enum StoredBasis {
    Progress(ReadBasis<ProgressValue>),
    Bookmark(ReadBasis<BookmarkValue>),
    Note(ReadBasis<NoteValue>),
}

impl StoredBasis {
    pub(super) fn entity(&self) -> &EntityRef {
        match self {
            Self::Progress(basis) => &basis.entity,
            Self::Bookmark(basis) => &basis.entity,
            Self::Note(basis) => &basis.entity,
        }
    }
}

fn next_stamp(connection: &Connection, observed: u64) -> PortableResult<Stamp> {
    Ok(Stamp {
        device_id: ensure_installation_id(connection)?,
        counter: next_local_counter(load_counter(connection)?, observed)?,
    })
}

impl PortableStore {
    fn new_handle(&mut self, prefix: &str) -> String {
        self.next_handle = self.next_handle.saturating_add(1);
        format!("{}:{prefix}:{}", self.runtime_generation, self.next_handle)
    }

    fn insert_stored_basis(&mut self, basis: StoredBasis) -> String {
        let basis_id = self.new_handle("basis");
        self.bases.insert(basis_id.clone(), basis);
        basis_id
    }

    pub fn read(&mut self, book_hash: &str) -> PortableResult<(String, Option<PortableBook>)> {
        if !dto::valid_content_hash(book_hash) {
            return Err(PortableError::invalid_entity(
                "invalid-entity：bookHash 必须是 64 位小写内容指纹",
            ));
        }
        let transaction = self.connection.transaction_with_behavior(TransactionBehavior::Deferred)?;
        let snapshot = load_read_snapshot(&transaction, book_hash)?;
        drop(transaction);
        let read_id = self.new_handle("read");
        let book = snapshot.book.clone();
        self.reads.insert(read_id.clone(), snapshot);
        Ok((read_id, book))
    }

    pub fn adopt(
        &mut self,
        read_id: &str,
        entity: EntityRef,
        selection: AdoptSelection,
    ) -> PortableResult<String> {
        let snapshot = self.reads.get(read_id)
            .ok_or_else(|| PortableError::stale_basis("stale-basis：readId 已释放或不存在"))?;
        if snapshot.book_hash != entity.book_hash() {
            return Err(PortableError::invalid_entity("invalid-entity：readId 与实体书不同"));
        }
        let book = snapshot.book.as_ref()
            .ok_or_else(|| PortableError::invalid_entity("invalid-entity：书籍不存在"))?;
        let key = match &entity {
            EntityRef::Progress { .. } => "progress".to_string(),
            EntityRef::Bookmark { id, .. } => format!("bookmark:{id}"),
            EntityRef::Note { id, .. } => format!("note:{id}"),
        };
        let revision = snapshot.revisions.get(&key).copied().unwrap_or(0);
        let stored = match &entity {
            EntityRef::Progress { .. } => StoredBasis::Progress(capture_read_basis(
                entity, &book.progress.versions, revision, selection,
            )?),
            EntityRef::Bookmark { id, .. } => {
                let versions = book.bookmarks.get(id).map(|a| a.versions.as_slice()).unwrap_or_default();
                StoredBasis::Bookmark(capture_read_basis(entity, versions, revision, selection)?)
            }
            EntityRef::Note { id, .. } => {
                let versions = book.notes.get(id).map(|a| a.versions.as_slice()).unwrap_or_default();
                StoredBasis::Note(capture_read_basis(entity, versions, revision, selection)?)
            }
        };
        Ok(self.insert_stored_basis(stored))
    }

    pub fn write_progress(
        &mut self,
        basis_id: &str,
        intent: WriteIntent,
        value: ProgressValue,
        updated_at_ms: u64,
    ) -> PortableResult<WriteOutcome<ProgressState>> {
        let basis = match self.bases.get(basis_id) {
            Some(StoredBasis::Progress(basis)) => basis,
            Some(_) => return Err(PortableError::invalid_entity("invalid-entity：本机基线不是进度实体")),
            None => return Err(PortableError::stale_basis("stale-basis")),
        };
        dto::validate_progress(&value)?;
        let book_hash = basis.entity.book_hash();
        let transaction = self.connection.unchecked_transaction()?;
        if !book_meta_exists(&transaction, book_hash)? {
            return Err(PortableError::invalid_entity("invalid-entity：书籍不存在"));
        }
        let (current, local_revision) = load_progress_row(&transaction, book_hash)?.unwrap_or_default();
        let received = maximum_received_counter(&current.versions, &[], &[])?;
        let stamp = next_stamp(&transaction, received.max(basis.local_revision))?;
        let entity = basis.entity.clone();
        match prepare_observed_write(
            entity.clone(),
            &current.versions,
            local_revision,
            basis,
            intent,
            stamp.clone(),
            value,
            updated_at_ms,
        )? {
            PreparedWrite::Unchanged => Ok(WriteOutcome {
                status: WriteStatus::Unchanged,
                entity,
                state: current,
                next_basis_id: basis_id.to_string(),
            }),
            PreparedWrite::Write { versions, next_basis } => {
                let state = ProgressState { versions };
                save_progress_row(&transaction, book_hash, &state, stamp.counter)?;
                store_counter(&transaction, stamp.counter)?;
                transaction.commit()?;
                self.bases.remove(basis_id);
                let next_basis_id = self.insert_stored_basis(StoredBasis::Progress(next_basis));
                Ok(WriteOutcome { status: WriteStatus::Written, entity, state, next_basis_id })
            }
        }
    }

    fn write_annotation<T: Clone + PartialEq + Serialize + DeserializeOwned>(
        &mut self,
        basis_id: &str,
        basis: ReadBasis<T>,
        intent: WriteIntent,
        value: T,
        updated_at_ms: u64,
        wrap: fn(ReadBasis<T>) -> StoredBasis,
    ) -> PortableResult<AnnotationWriteOutcome<T>> {
        let kind = basis.entity.kind();
        let book_hash = basis.entity.book_hash();
        let id = basis.entity.annotation_id()
            .ok_or_else(|| PortableError::invalid_entity("invalid-entity：缺少注释 ID"))?;
        let transaction = self.connection.unchecked_transaction()?;
        let (current, local_revision) = load_annotation_row(&transaction, kind, book_hash, id)?
            .ok_or_else(|| PortableError::invalid_entity("invalid-entity：注释不存在"))?;
        if current.deleted.is_some() {
            return Err(PortableError::deleted_entity("deleted-entity：已删除的注释不能继续编辑"));
        }
        let received = maximum_received_counter(&current.versions, &[], &[])?;
        let stamp = next_stamp(&transaction, received.max(basis.local_revision))?;
        match prepare_observed_write(
            basis.entity.clone(),
            &current.versions,
            local_revision,
            &basis,
            intent,
            stamp.clone(),
            value,
            updated_at_ms,
        )? {
            PreparedWrite::Unchanged => Ok(AnnotationWriteOutcome {
                status: WriteStatus::Unchanged,
                entity: basis.entity,
                state: current,
                next_basis_id: basis_id.to_string(),
            }),
            PreparedWrite::Write { versions, next_basis } => {
                let state = Annotation { versions, deleted: None };
                save_annotation_row(&transaction, kind, book_hash, id, &state, stamp.counter)?;
                store_counter(&transaction, stamp.counter)?;
                transaction.commit()?;
                self.bases.remove(basis_id);
                let next_basis_id = self.insert_stored_basis(wrap(next_basis));
                Ok(AnnotationWriteOutcome {
                    status: WriteStatus::Written,
                    entity: basis.entity,
                    state,
                    next_basis_id,
                })
            }
        }
    }

    pub fn write_bookmark(
        &mut self,
        basis_id: &str,
        intent: WriteIntent,
        value: BookmarkValue,
        updated_at_ms: u64,
    ) -> PortableResult<AnnotationWriteOutcome<BookmarkValue>> {
        let basis = match self.bases.get(basis_id) {
            Some(StoredBasis::Bookmark(basis)) => basis.clone(),
            Some(_) => return Err(PortableError::invalid_entity("invalid-entity：本机基线不是书签实体")),
            None => return Err(PortableError::stale_basis("stale-basis")),
        };
        dto::validate_bookmark(&value)?;
        self.write_annotation(basis_id, basis, intent, value, updated_at_ms, StoredBasis::Bookmark)
    }

    pub fn write_note(
        &mut self,
        basis_id: &str,
        intent: WriteIntent,
        value: NoteValue,
        updated_at_ms: u64,
    ) -> PortableResult<AnnotationWriteOutcome<NoteValue>> {
        let basis = match self.bases.get(basis_id) {
            Some(StoredBasis::Note(basis)) => basis.clone(),
            Some(_) => return Err(PortableError::invalid_entity("invalid-entity：本机基线不是笔记实体")),
            None => return Err(PortableError::stale_basis("stale-basis")),
        };
        dto::validate_note(&value)?;
        self.write_annotation(basis_id, basis, intent, value, updated_at_ms, StoredBasis::Note)
    }

    fn create_annotation<T: Clone + PartialEq + Serialize + DeserializeOwned>(
        &mut self,
        entity: EntityRef,
        value: T,
        updated_at_ms: u64,
        wrap: fn(ReadBasis<T>) -> StoredBasis,
    ) -> PortableResult<AnnotationWriteOutcome<T>> {
        let book_hash = entity.book_hash();
        if !dto::valid_content_hash(book_hash) {
            return Err(PortableError::invalid_entity("invalid-entity：bookHash 必须是 64 位小写内容指纹"));
        }
        let id = entity.annotation_id().filter(|id| dto::valid_canonical_uuid(id))
            .ok_or_else(|| PortableError::invalid_entity("invalid-entity：新注释 ID 必须是 UUID"))?;
        let transaction = self.connection.unchecked_transaction()?;
        if !book_meta_exists(&transaction, book_hash)? {
            return Err(PortableError::invalid_entity("invalid-entity：书籍不存在"));
        }
        if load_annotation_row::<T>(&transaction, entity.kind(), book_hash, id)?.is_some() {
            return Err(PortableError::invalid_entity("invalid-entity：该注释 ID 已被使用"));
        }
        let stamp = next_stamp(&transaction, 0)?;
        let counter = stamp.counter;
        let versions = write_observed(&[], &[], stamp, value, updated_at_ms)?;
        let state = Annotation { versions, deleted: None };
        save_annotation_row(&transaction, entity.kind(), book_hash, id, &state, counter)?;
        store_counter(&transaction, counter)?;
        transaction.commit()?;
        let next_basis = ReadBasis {
            entity: entity.clone(),
            local_revision: counter,
            selection: BasisSelection::Chosen,
            observed: state.versions.clone(),
        };
        let next_basis_id = self.insert_stored_basis(wrap(next_basis));
        Ok(AnnotationWriteOutcome { status: WriteStatus::Written, entity, state, next_basis_id })
    }

    pub fn create_bookmark(
        &mut self,
        book_hash: &str,
        id: &str,
        value: BookmarkValue,
        updated_at_ms: u64,
    ) -> PortableResult<AnnotationWriteOutcome<BookmarkValue>> {
        dto::validate_bookmark(&value)?;
        let entity = EntityRef::Bookmark { book_hash: book_hash.into(), id: id.into() };
        self.create_annotation(entity, value, updated_at_ms, StoredBasis::Bookmark)
    }

    pub fn create_note(
        &mut self,
        book_hash: &str,
        id: &str,
        value: NoteValue,
        updated_at_ms: u64,
    ) -> PortableResult<AnnotationWriteOutcome<NoteValue>> {
        dto::validate_note(&value)?;
        let entity = EntityRef::Note { book_hash: book_hash.into(), id: id.into() };
        self.create_annotation(entity, value, updated_at_ms, StoredBasis::Note)
    }

    fn delete_annotation<T: DeserializeOwned + Serialize>(
        &mut self,
        entity: EntityRef,
    ) -> PortableResult<DeleteOutcome<T>> {
        let book_hash = entity.book_hash();
        if !dto::valid_content_hash(book_hash) {
            return Err(PortableError::invalid_entity("invalid-entity：bookHash 必须是 64 位小写内容指纹"));
        }
        let id = entity.annotation_id()
            .ok_or_else(|| PortableError::invalid_entity("invalid-entity：缺少注释 ID"))?;
        let transaction = self.connection.unchecked_transaction()?;
        let (current, _) = load_annotation_row(&transaction, entity.kind(), book_hash, id)?
            .ok_or_else(|| PortableError::invalid_entity("invalid-entity：注释不存在"))?;
        if current.deleted.is_some() {
            return Ok(DeleteOutcome { status: DeleteStatus::Unchanged, entity, state: current });
        }
        let received = maximum_received_counter(&current.versions, &[], &[])?;
        let stamp = next_stamp(&transaction, received)?;
        let counter = stamp.counter;
        let state = Annotation { versions: Vec::new(), deleted: Some(stamp) };
        save_annotation_row(&transaction, entity.kind(), book_hash, id, &state, counter)?;
        store_counter(&transaction, counter)?;
        transaction.commit()?;
        self.bases.retain(|_, basis| basis.entity() != &entity);
        Ok(DeleteOutcome { status: DeleteStatus::Deleted, entity, state })
    }

    pub fn delete_bookmark(
        &mut self,
        book_hash: &str,
        id: &str,
    ) -> PortableResult<DeleteOutcome<BookmarkValue>> {
        self.delete_annotation(EntityRef::Bookmark { book_hash: book_hash.into(), id: id.into() })
    }

    pub fn delete_note(
        &mut self,
        book_hash: &str,
        id: &str,
    ) -> PortableResult<DeleteOutcome<NoteValue>> {
        self.delete_annotation(EntityRef::Note { book_hash: book_hash.into(), id: id.into() })
    }

    pub fn write_book_review(
        &mut self,
        book_hash: &str,
        review: Option<BookReviewValue>,
    ) -> PortableResult<Register<Option<BookReviewValue>>> {
        if !dto::valid_content_hash(book_hash) {
            return Err(PortableError::invalid_entity(
                "invalid-entity：bookHash 必须是 64 位小写内容指纹",
            ));
        }
        if let Some(ref value) = review {
            dto::validate_book_review(value)?;
        }
        let transaction = self.connection.unchecked_transaction()?;
        if !book_meta_exists(&transaction, book_hash)? {
            return Err(PortableError::invalid_entity("invalid-entity：书籍不存在"));
        }
        let observed = load_book_review_row(&transaction, book_hash)?
            .map(|existing| existing.stamp.counter)
            .unwrap_or(0);
        let stamp = next_stamp(&transaction, observed)?;
        let counter = stamp.counter;
        let register = Register { value: review, stamp };
        save_book_review_row(&transaction, book_hash, &register)?;
        store_counter(&transaction, counter)?;
        transaction.commit()?;
        self.reads.retain(|_, snapshot| snapshot.book_hash != book_hash);
        Ok(register)
    }

    pub fn release(&mut self, target: ReleaseTarget) -> PortableResult<()> {
        match target {
            ReleaseTarget::BasisId(basis_id) => {
                self.bases.remove(&basis_id);
            }
            ReleaseTarget::ReadId(read_id) => {
                self.reads.remove(&read_id);
            }
            ReleaseTarget::BookHash(book_hash) => {
                if !dto::valid_content_hash(&book_hash) {
                    return Err(PortableError::invalid_entity("invalid-entity：bookHash 不合法"));
                }
                self.reads.retain(|_, snapshot| snapshot.book_hash != book_hash);
                self.bases.retain(|_, basis| basis.entity().book_hash() != book_hash);
            }
        }
        Ok(())
    }
}
