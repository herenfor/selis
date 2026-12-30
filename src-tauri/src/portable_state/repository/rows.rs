//! SQLite rows shared by reader sessions, imports and sync transactions.
use super::*;
use crate::library_organization::{empty_organization, normalize_organization};
use serde::de::DeserializeOwned;

pub(super) const KEY_INSTALLATION_ID: &str = "installationId";
const KEY_COUNTER: &str = "counter";
// Organization stamps are independent of reading events.
pub(super) const KEY_ORGANIZATION_COUNTER: &str = "organizationCounter";
pub(super) const KEY_MIGRATION: &str = "migration";
pub(super) const KEY_PREFERENCES: &str = "preferences";
const KEY_ORGANIZATION: &str = "state";

pub(super) fn parse_json<T: DeserializeOwned>(raw: &str, label: &str) -> PortableResult<T> {
    serde_json::from_str(raw)
        .map_err(|error| PortableError::storage_error(format!("{label} JSON 无法解析：{error}")))
}

pub(super) fn serialize_json<T: Serialize + ?Sized>(value: &T) -> PortableResult<String> {
    serde_json::to_string(value)
        .map_err(|error| PortableError::storage_error(format!("资料 JSON 无法序列化：{error}")))
}

fn revision(value: i64) -> PortableResult<u64> {
    u64::try_from(value).map_err(|_| PortableError::storage_error("资料库 localRevision 为负数"))
}

pub(super) fn load_meta_json<T: DeserializeOwned>(
    connection: &Connection,
    key: &str,
) -> PortableResult<Option<T>> {
    let raw: Option<String> = connection
        .query_row("SELECT json FROM local_meta WHERE key = ?1", [key], |row| row.get(0))
        .optional()?;
    raw.map(|raw| parse_json(&raw, key)).transpose()
}

pub(super) fn put_meta_json<T: Serialize + ?Sized>(
    connection: &Connection,
    key: &str,
    value: &T,
) -> PortableResult<()> {
    connection.execute(
        "INSERT INTO local_meta(key, json) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET json = excluded.json",
        params![key, serialize_json(value)?],
    )?;
    Ok(())
}

pub(super) fn remove_meta(connection: &Connection, key: &str) -> PortableResult<()> {
    connection.execute("DELETE FROM local_meta WHERE key = ?1", [key])?;
    Ok(())
}

pub(super) fn load_counter(connection: &Connection) -> PortableResult<u64> {
    Ok(load_meta_json(connection, KEY_COUNTER)?.unwrap_or(0))
}

pub(super) fn store_counter(connection: &Connection, counter: u64) -> PortableResult<()> {
    put_meta_json(connection, KEY_COUNTER, &counter)
}

pub(crate) fn ensure_installation_id(connection: &Connection) -> PortableResult<String> {
    if let Some(id) = load_meta_json::<String>(connection, KEY_INSTALLATION_ID)? {
        if !dto::valid_canonical_uuid(&id) {
            return Err(PortableError::storage_error("资料库 installationId 不是规范 UUID"));
        }
        return Ok(id);
    }
    let id = legacy::random_uuid_v4()?;
    put_meta_json(connection, KEY_INSTALLATION_ID, &id)?;
    Ok(id)
}

pub(super) fn load_organization(connection: &Connection) -> PortableResult<LibraryOrganization> {
    let raw: Option<String> = connection
        .query_row("SELECT json FROM organization WHERE key = ?1", [KEY_ORGANIZATION], |row| {
            row.get(0)
        })
        .optional()?;
    match raw {
        Some(raw) => normalize_organization(parse_json(&raw, "organization")?)
            .map_err(PortableError::invalid_data),
        None => Ok(empty_organization()),
    }
}

pub(super) fn store_organization(
    connection: &Connection,
    organization: &LibraryOrganization,
) -> PortableResult<()> {
    crate::library_organization::validate_organization(organization)
        .map_err(PortableError::invalid_data)?;
    connection.execute(
        "INSERT INTO organization(key, json) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET json = excluded.json",
        params![KEY_ORGANIZATION, serialize_json(organization)?],
    )?;
    Ok(())
}

pub(super) fn store_organization_counter(connection: &Connection, observed: u64) -> PortableResult<()> {
    let previous = load_meta_json::<u64>(connection, KEY_ORGANIZATION_COUNTER)?.unwrap_or(0);
    if observed > previous {
        put_meta_json(connection, KEY_ORGANIZATION_COUNTER, &observed)?;
    }
    Ok(())
}

pub(super) fn book_meta_exists(connection: &Connection, hash: &str) -> PortableResult<bool> {
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM book_meta WHERE hash = ?1)",
        [hash],
        |row| row.get(0),
    )?)
}

pub(super) fn load_book_meta_row(
    connection: &Connection,
    book_hash: &str,
) -> PortableResult<Option<Register<BookMetadata>>> {
    let raw: Option<String> = connection
        .query_row("SELECT json FROM book_meta WHERE hash = ?1", [book_hash], |row| row.get(0))
        .optional()?;
    raw.map(|raw| parse_json(&raw, "book_meta")).transpose()
}

pub(super) fn load_progress_row(
    connection: &Connection,
    book_hash: &str,
) -> PortableResult<Option<(ProgressState, u64)>> {
    let row: Option<(String, i64)> = connection
        .query_row(
            "SELECT json, local_revision FROM progress WHERE hash = ?1",
            [book_hash],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    row.map(|(raw, rev)| Ok((parse_json(&raw, "progress")?, revision(rev)?))).transpose()
}

pub(super) fn save_progress_row(
    connection: &Connection,
    book_hash: &str,
    progress: &ProgressState,
    local_revision: u64,
) -> PortableResult<()> {
    connection.execute(
        "INSERT INTO progress(hash, json, local_revision) VALUES(?1, ?2, ?3)
         ON CONFLICT(hash) DO UPDATE SET json = excluded.json, local_revision = excluded.local_revision",
        params![book_hash, serialize_json(progress)?, local_revision],
    )?;
    Ok(())
}

pub(super) fn load_annotation_row<T: DeserializeOwned>(
    connection: &Connection,
    kind: &str,
    book_hash: &str,
    id: &str,
) -> PortableResult<Option<(Annotation<T>, u64)>> {
    let row: Option<(String, i64)> = connection
        .query_row(
            "SELECT json, local_revision FROM annotations WHERE hash = ?1 AND kind = ?2 AND id = ?3",
            [book_hash, kind, id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    row.map(|(raw, rev)| Ok((parse_json(&raw, "annotations")?, revision(rev)?))).transpose()
}

pub(super) fn save_annotation_row<T: Serialize>(
    connection: &Connection,
    kind: &str,
    book_hash: &str,
    id: &str,
    annotation: &Annotation<T>,
    local_revision: u64,
) -> PortableResult<()> {
    connection.execute(
        "INSERT INTO annotations(hash, kind, id, json, local_revision) VALUES(?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(hash, kind, id) DO UPDATE SET json = excluded.json, local_revision = excluded.local_revision",
        params![book_hash, kind, id, serialize_json(annotation)?, local_revision],
    )?;
    Ok(())
}

fn insert_annotation(book: &mut PortableBook, kind: &str, id: String, raw: &str) -> PortableResult<()> {
    match kind {
        "bookmark" => {
            book.bookmarks.insert(id, parse_json(raw, kind)?);
        }
        "note" => {
            book.notes.insert(id, parse_json(raw, kind)?);
        }
        _ => return Err(PortableError::storage_error(format!("annotations 行 kind 未知：{kind}"))),
    }
    Ok(())
}

pub(super) fn load_book_review_row(
    connection: &Connection,
    book_hash: &str,
) -> PortableResult<Option<Register<Option<BookReviewValue>>>> {
    let raw: Option<String> = connection
        .query_row("SELECT json FROM book_reviews WHERE hash = ?1", [book_hash], |row| row.get(0))
        .optional()?;
    raw.map(|raw| parse_json(&raw, "book_reviews")).transpose()
}

pub(super) fn save_book_review_row(
    connection: &Connection,
    book_hash: &str,
    review: &Register<Option<BookReviewValue>>,
) -> PortableResult<()> {
    connection.execute(
        "INSERT INTO book_reviews(hash, json) VALUES(?1, ?2)
         ON CONFLICT(hash) DO UPDATE SET json = excluded.json",
        params![book_hash, serialize_json(review)?],
    )?;
    Ok(())
}

pub(super) fn load_state_at_connection(connection: &Connection) -> PortableResult<PortableStateV3> {
    let mut books = BTreeMap::new();
    {
        let mut statement = connection.prepare("SELECT hash, json FROM book_meta")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let raw: String = row.get(1)?;
            books.insert(row.get::<_, String>(0)?, PortableBook {
                metadata: parse_json(&raw, "book_meta")?,
                progress: ProgressState::default(),
                bookmarks: BTreeMap::new(),
                notes: BTreeMap::new(),
                review: None,
            });
        }
    }
    {
        let mut statement = connection.prepare("SELECT hash, json FROM progress")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let hash: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let book = books.get_mut(&hash)
                .ok_or_else(|| PortableError::storage_error("progress 行没有对应 book_meta"))?;
            book.progress = parse_json(&raw, "progress")?;
        }
    }
    {
        let mut statement = connection.prepare("SELECT hash, kind, id, json FROM annotations")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let hash: String = row.get(0)?;
            let kind: String = row.get(1)?;
            let raw: String = row.get(3)?;
            let book = books.get_mut(&hash)
                .ok_or_else(|| PortableError::storage_error("annotations 行没有对应 book_meta"))?;
            insert_annotation(book, &kind, row.get(2)?, &raw)?;
        }
    }
    {
        let mut statement = connection.prepare("SELECT hash, json FROM book_reviews")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let hash: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let book = books.get_mut(&hash)
                .ok_or_else(|| PortableError::storage_error("book_reviews 行没有对应 book_meta"))?;
            book.review = Some(parse_json(&raw, "book_reviews")?);
        }
    }
    let organization = load_organization(connection)?;
    let reading_activity = crate::reading_letter::export_portable_reading_activity(connection)?;
    let state = PortableStateV3 {
        schema_version: dto::portable_schema_version(&books, &organization, &reading_activity),
        books,
        organization,
        preferences: load_meta_json(connection, KEY_PREFERENCES)?,
        reading_activity,
    };
    dto::validate_portable_state(&state)?;
    Ok(state)
}

pub(super) fn load_read_snapshot(connection: &Connection, book_hash: &str) -> PortableResult<ReadSnapshot> {
    let mut revisions = BTreeMap::new();
    let Some(metadata) = load_book_meta_row(connection, book_hash)? else {
        let has_orphan: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM progress WHERE hash = ?1
             UNION ALL SELECT 1 FROM annotations WHERE hash = ?1
             UNION ALL SELECT 1 FROM book_reviews WHERE hash = ?1)",
            [book_hash],
            |row| row.get(0),
        )?;
        if has_orphan {
            return Err(PortableError::storage_error("资料行没有对应的 book_meta"));
        }
        return Ok(ReadSnapshot { book_hash: book_hash.to_owned(), book: None, revisions });
    };
    let (progress, progress_revision) = load_progress_row(connection, book_hash)?.unwrap_or_default();
    revisions.insert("progress".to_owned(), progress_revision);
    let review = load_book_review_row(connection, book_hash)?;
    let mut book = PortableBook {
        metadata,
        progress,
        bookmarks: BTreeMap::new(),
        notes: BTreeMap::new(),
        review,
    };
    let mut statement = connection
        .prepare("SELECT kind, id, json, local_revision FROM annotations WHERE hash = ?1")?;
    let mut rows = statement.query([book_hash])?;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let id: String = row.get(1)?;
        let raw: String = row.get(2)?;
        revisions.insert(format!("{kind}:{id}"), revision(row.get(3)?)?);
        insert_annotation(&mut book, &kind, id, &raw)?;
    }
    dto::validate_portable_book(&book)?;
    Ok(ReadSnapshot { book_hash: book_hash.to_owned(), book: Some(book), revisions })
}

pub(super) fn has_portable_rows(connection: &Connection) -> PortableResult<bool> {
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM book_meta UNION ALL SELECT 1 FROM progress
                       UNION ALL SELECT 1 FROM annotations UNION ALL SELECT 1 FROM book_reviews
                       UNION ALL SELECT 1 FROM organization)",
        [],
        |row| row.get(0),
    )?)
}

pub(super) fn migration_marker(connection: &Connection) -> PortableResult<Option<legacy::MigrationMarker>> {
    load_meta_json(connection, KEY_MIGRATION)
}

pub(super) fn store_book_shape(
    connection: &Connection,
    book_hash: &str,
    book: &PortableBook,
    local_revisions: &BTreeMap<String, u64>,
) -> PortableResult<()> {
    connection.execute(
        "INSERT INTO book_meta(hash, json) VALUES(?1, ?2)
         ON CONFLICT(hash) DO UPDATE SET json = excluded.json",
        params![book_hash, serialize_json(&book.metadata)?],
    )?;
    let revision = |key: &str| local_revisions.get(key).copied().unwrap_or(0);
    save_progress_row(connection, book_hash, &book.progress, revision("progress"))?;
    for (id, annotation) in &book.bookmarks {
        let rev = revision(&format!("bookmark:{id}"));
        save_annotation_row(connection, "bookmark", book_hash, id, annotation, rev)?;
    }
    for (id, annotation) in &book.notes {
        let rev = revision(&format!("note:{id}"));
        save_annotation_row(connection, "note", book_hash, id, annotation, rev)?;
    }
    if let Some(review) = &book.review {
        save_book_review_row(connection, book_hash, review)?;
    }
    Ok(())
}

fn read_local_revisions(
    connection: &Connection,
    hashes: &BTreeSet<String>,
) -> PortableResult<BTreeMap<String, BTreeMap<String, u64>>> {
    if hashes.is_empty() {
        return Ok(BTreeMap::new());
    }
    let mut grouped = BTreeMap::<String, BTreeMap<String, u64>>::new();
    let mut statement = connection.prepare(
        "SELECT hash, 'progress', local_revision FROM progress
         UNION ALL SELECT hash, kind || ':' || id, local_revision FROM annotations",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let hash: String = row.get(0)?;
        if hashes.contains(&hash) {
            grouped
                .entry(hash)
                .or_default()
                .insert(row.get(1)?, revision(row.get(2)?)?);
        }
    }
    Ok(grouped)
}

/// Preserve local revisions without rescanning every revision for every book.
pub(super) fn store_merged_books(
    connection: &Connection,
    books: &BTreeMap<String, PortableBook>,
    hashes: &BTreeSet<String>,
) -> PortableResult<()> {
    let revisions = read_local_revisions(connection, hashes)?;
    let empty = BTreeMap::new();
    for hash in hashes {
        if let Some(book) = books.get(hash) {
            store_book_shape(connection, hash, book, revisions.get(hash).unwrap_or(&empty))?;
        }
    }
    Ok(())
}

impl PortableStore {
    pub fn installation_id(&self) -> PortableResult<Option<String>> {
        load_meta_json(&self.connection, KEY_INSTALLATION_ID)
    }

    pub fn counter(&self) -> PortableResult<u64> {
        load_counter(&self.connection)
    }
}
