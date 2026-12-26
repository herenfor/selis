//! SQLite storage for portable reading state and device-local library data.

mod bindings;
mod directory_import;
mod organization;
mod reader_session;
mod readest;
mod readest_folders;
mod rows;
mod shelf_move;
mod sync_merge;
#[cfg(test)]
mod tests;

pub(crate) use readest::{
    KoreaderProgressImport, KoreaderProgressOutcome, ReadestAnnotation, ReadestBookImport,
    ReadestImportOutcome, ReadestTarget,
};
pub(crate) use rows::ensure_installation_id as ensure_installation_id_on_connection;
pub(crate) use shelf_move::SHELF_MOVE_RECEIPT;

use bindings::*;
use reader_session::{ReadSnapshot, StoredBasis};
use rows::*;
use super::dto::{
    self, Annotation, BookMetadata, BookReviewValue, BookmarkValue, NoteValue, PortableBook,
    PortableStateV3, ProgressState, ProgressValue, Register, Stamp, Version,
};
use super::error::{PortableError, PortableResult};
use super::legacy;
use super::merge::{
    maximum_received_counter, maximum_received_counter_from_state, merge_portable_states,
    next_local_counter, EntityRef,
};
use crate::library_organization::{
    effective_folder_id, max_observed_counter, LibraryOrganization, Stamp as OrganizationStamp,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressProjection {
    pub versions: Vec<Version<ProgressValue>>,
    pub display: Option<Version<ProgressValue>>,
    pub conflict: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationProjection<T> {
    pub id: String,
    pub versions: Vec<Version<T>>,
    pub display: Version<T>,
    pub conflict: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfBookProjection {
    pub book_hash: String,
    pub metadata: BookMetadata,
    pub metadata_stamp: Stamp,
    pub progress: ProgressProjection,
    pub bookmarks: Vec<AnnotationProjection<BookmarkValue>>,
    pub notes: Vec<AnnotationProjection<NoteValue>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<BookReviewValue>,
    pub favorite: bool,
    pub folder_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfProjection {
    pub books: Vec<ShelfBookProjection>,
    pub organization: LibraryOrganization,
}

/// Raw placement observed before import and rechecked inside the transaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryPlacementSnapshot {
    pub raw_folder_id: Option<String>,
    /// Missing register and explicit-null register differ.
    pub stamp: Option<OrganizationStamp>,
    pub effective_folder_id: Option<String>,
    /// Captured before publication, which itself creates the book row.
    pub is_existing_book: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryFolderCreate {
    pub folder_id: String,
    pub name: String,
    /// Parent for the new tree node; None creates at the root/anchor.
    pub parent_id: Option<String>,
}

/// Effective position of a live folder at preview time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryTargetSnapshot {
    pub folder_id: String,
    pub effective_parent_id: Option<String>,
    pub depth: usize,
    /// Root-first ancestry detects moves that preserve immediate parent and depth.
    pub ancestor_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryBindingWrite {
    /// Planner JSON `[sourceRootKey, segments]` or, for a non-root anchor,
    /// `[sourceRootKey, segments, anchorFolderId]`; never a shortened label.
    pub directory_key: String,
    pub folder_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryPlacementRequest {
    pub content_hash: String,
    pub target_folder_id: Option<String>,
    pub is_existing_book: bool,
    pub observed: DirectoryPlacementSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirectoryPlacementDecision {
    Keep,
    Move,
    PlacementChanged,
    TargetDeleted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryPlacementOutcome {
    pub content_hash: String,
    pub decision: DirectoryPlacementDecision,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryImportBatchOutcome {
    pub placements: Vec<DirectoryPlacementOutcome>,
    pub created_folders: usize,
    pub bindings_written: usize,
    /// Captured before commit to exclude intervening user moves.
    pub created_target_snapshots: Vec<DirectoryTargetSnapshot>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WriteStatus {
    Written,
    Unchanged,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteOutcome<S> {
    pub status: WriteStatus,
    pub entity: EntityRef,
    pub state: S,
    pub next_basis_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationWriteOutcome<T> {
    pub status: WriteStatus,
    pub entity: EntityRef,
    pub state: Annotation<T>,
    pub next_basis_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DeleteStatus {
    Deleted,
    Unchanged,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteOutcome<T> {
    pub status: DeleteStatus,
    pub entity: EntityRef,
    pub state: Annotation<T>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReleaseTarget {
    BasisId(String),
    ReadId(String),
    BookHash(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MigrationOutcome {
    Migrated { books: usize, annotations: usize },
    AlreadyMigrated,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalImportOutcome {
    #[serde(flatten)]
    pub state: PortableStateV3,
    pub imported_books: Vec<String>,
    pub skipped_book_count: usize,
    pub skipped_books: Vec<super::SkippedImportBook>,
}

pub struct PortableStore {
    connection: Connection,
    next_handle: u64,
    reads: BTreeMap<String, ReadSnapshot>,
    bases: BTreeMap<String, StoredBasis>,
    runtime_generation: String,
}

/// Handles from a replaced store must not address a new store's same sequence number.
fn next_store_generation() -> String {
    static MARKER: OnceLock<String> = OnceLock::new();
    static INSTANCE: AtomicU64 = AtomicU64::new(0);
    let marker = MARKER.get_or_init(|| {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        format!("runtime-{nanos}")
    });
    let instance = INSTANCE.fetch_add(1, Ordering::Relaxed) + 1;
    format!("{marker}-{instance}")
}

impl PortableStore {
    pub fn open(path: &Path) -> PortableResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| {
                PortableError::storage_error(format!("无法创建资料库目录：{error}"))
            })?;
        }
        let connection = super::open_sqlite(path, OpenFlags::default())?;
        Self::from_connection(connection)
    }

    pub fn open_in_memory() -> PortableResult<Self> {
        let connection = super::open_sqlite(":memory:", OpenFlags::default())?;
        Self::from_connection(connection)
    }

    fn from_connection(mut connection: Connection) -> PortableResult<Self> {
        super::schema::initialize(&mut connection)?;
        Ok(Self {
            connection,
            next_handle: 0,
            reads: BTreeMap::new(),
            bases: BTreeMap::new(),
            runtime_generation: next_store_generation(),
        })
    }

    pub fn runtime_generation(&self) -> &str {
        &self.runtime_generation
    }

    pub(crate) fn with_connection_mut<T>(
        &mut self,
        work: impl FnOnce(&mut Connection) -> PortableResult<T>,
    ) -> PortableResult<T> {
        work(&mut self.connection)
    }
}
