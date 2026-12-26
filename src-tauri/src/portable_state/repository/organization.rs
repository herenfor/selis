//! Organization commands, stamp allocation and shelf projection.
use super::*;
use crate::library_organization::{
    apply_command, is_favorite, merge_into_envelope, normalize_organization, OrganizationCommand,
    OrganizationEnvelope,
};
use crate::portable_state::merge::visible_versions;

pub(super) fn load_envelope(connection: &Connection) -> PortableResult<OrganizationEnvelope> {
    Ok(OrganizationEnvelope {
        device_id: ensure_installation_id(connection)?,
        counter: load_meta_json(connection, KEY_ORGANIZATION_COUNTER)?.unwrap_or(0),
        state: load_organization(connection)?,
    })
}

pub(super) fn store_envelope(connection: &Connection, envelope: &OrganizationEnvelope) -> PortableResult<()> {
    store_organization(connection, &envelope.state)?;
    store_organization_counter(connection, envelope.counter)
}

fn project_annotations<T: Clone + PartialEq + Serialize>(
    annotations: BTreeMap<String, Annotation<T>>,
) -> PortableResult<Vec<AnnotationProjection<T>>> {
    let mut result = Vec::new();
    for (id, annotation) in annotations {
        if annotation.deleted.is_some() {
            continue;
        }
        let versions = visible_versions(&annotation.versions)?;
        if let Some(display) = versions.last().cloned() {
            result.push(AnnotationProjection { id, conflict: versions.len() > 1, versions, display });
        }
    }
    Ok(result)
}

impl PortableStore {
    /// Reserve a contiguous counter range and return its first stamp.
    pub fn reserve_stamps(&mut self, count: u64) -> PortableResult<Stamp> {
        if count == 0 {
            return Err(PortableError::invalid_data("invalid-data：reserve_stamps count 必须为正"));
        }
        let transaction = self.connection.unchecked_transaction()?;
        let device_id = ensure_installation_id(&transaction)?;
        let state = load_state_at_connection(&transaction)?;
        let base = load_counter(&transaction)?.max(maximum_received_counter_from_state(&state)?);
        let end = base.checked_add(count)
            .ok_or_else(|| PortableError::clock_exhausted("clock-exhausted：本机计数器已耗尽"))?;
        if end > dto::MAX_SAFE_COUNTER {
            return Err(PortableError::clock_exhausted("clock-exhausted：本机计数器超出安全范围"));
        }
        store_counter(&transaction, end)?;
        transaction.commit()?;
        Ok(Stamp { device_id, counter: base + 1 })
    }

    pub fn basis_entity(&self, basis_id: &str) -> PortableResult<EntityRef> {
        self.bases.get(basis_id)
            .map(|basis| basis.entity().clone())
            .ok_or_else(|| PortableError::stale_basis("stale-basis"))
    }

    pub fn apply_organization_command(
        &mut self,
        command: &OrganizationCommand,
    ) -> PortableResult<LibraryOrganization> {
        let transaction = self.connection.unchecked_transaction()?;
        let envelope = load_envelope(&transaction)?;
        let known_hashes = {
            let mut statement = transaction.prepare("SELECT hash FROM book_meta")?;
            let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<_, _>>()?
        };
        let next = apply_command(&envelope, command, &known_hashes)
            .map_err(PortableError::invalid_data)?;
        store_envelope(&transaction, &next)?;
        transaction.commit()?;
        Ok(next.state)
    }

    pub fn merge_organization_state(
        &mut self,
        incoming: &LibraryOrganization,
    ) -> PortableResult<LibraryOrganization> {
        let incoming = normalize_organization(incoming.clone()).map_err(PortableError::invalid_data)?;
        let transaction = self.connection.unchecked_transaction()?;
        let envelope = load_envelope(&transaction)?;
        let next = merge_into_envelope(&envelope, &incoming).map_err(PortableError::invalid_data)?;
        store_envelope(&transaction, &next)?;
        transaction.commit()?;
        Ok(next.state)
    }

    pub fn project_shelf(&self) -> PortableResult<ShelfProjection> {
        let state = self.snapshot()?;
        let mut books = Vec::with_capacity(state.books.len());
        for (hash, book) in state.books {
            let versions = visible_versions(&book.progress.versions)?;
            books.push(ShelfBookProjection {
                metadata: book.metadata.value,
                metadata_stamp: book.metadata.stamp,
                progress: ProgressProjection {
                    display: versions.last().cloned(),
                    conflict: versions.len() > 1,
                    versions,
                },
                bookmarks: project_annotations(book.bookmarks)?,
                notes: project_annotations(book.notes)?,
                review: book.review.and_then(|register| register.value),
                favorite: is_favorite(&state.organization, &hash),
                folder_id: effective_folder_id(&state.organization, &hash).map(str::to_string),
                book_hash: hash,
            });
        }
        Ok(ShelfProjection { books, organization: state.organization })
    }
}
