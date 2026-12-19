//! Per-shelf derived metadata and tags. These rows never enter portable state.
use crate::blocking_cmd::run_blocking_cmd;
use crate::linked_library::{self, DeviceBinding};
use crate::portable_state::{PortableError, PortableResult};
use crate::portable_state_commands::{with_store, PortableStateManager};
use crate::private_shelf::operations::with_import_store;
use indexmap::IndexSet;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewWindow};

pub const CURRENT_META_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCreator {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SeriesSource { Epub3, Calibre, Fb2 }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSeries {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_num: Option<f64>,
    pub source: SeriesSource,
}

impl BookSeries {
    pub fn new(name: &str, source: SeriesSource, position: Option<&str>) -> Self {
        let position = position.map(str::trim).filter(|s| !s.is_empty());
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        let position_num = position.filter(|s| match s.split_once('.') {
            Some((a, b)) => digits(a) && digits(b),
            None => digits(s),
        }).and_then(|s| s.parse::<f64>().ok()).filter(|n| n.is_finite());
        Self { name: name.trim().into(), source, position_raw: position.map(str::to_owned), position_num }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookRichMetadata {
    pub creators: Vec<BookCreator>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contributors: Vec<BookCreator>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub series: Option<BookSeries>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subjects: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

impl BookRichMetadata {
    pub fn creator(&self) -> String {
        let names: IndexSet<_> = self.creators.iter().map(|c| c.name.as_str()).collect();
        names.into_iter().collect::<Vec<_>>().join(" · ")
    }

    pub fn nonempty(self) -> Option<Self> {
        (self != Self::default()).then_some(self)
    }

    pub fn retained_bytes(&self) -> usize {
        let people = self.creators.iter().chain(&self.contributors);
        (self.creators.capacity() + self.contributors.capacity()) * std::mem::size_of::<BookCreator>()
            + people.map(|c| c.name.capacity() + c.role.as_ref().map_or(0, String::capacity)).sum::<usize>()
            + self.subjects.capacity() * std::mem::size_of::<String>()
            + self.subjects.iter().map(String::capacity).sum::<usize>()
            + self.series.as_ref().map_or(0, |s| s.name.capacity() + s.position_raw.as_ref().map_or(0, String::capacity))
            + self.publisher.as_ref().map_or(0, String::capacity)
            + self.description.as_ref().map_or(0, String::capacity)
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCatalogEntry {
    pub meta_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rich_meta: Option<BookRichMetadata>,
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reading_status: Option<ManualReadingStatus>,
}

/// A user's manual reading status. Absent/null means the automatic derivation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ManualReadingStatus { Reading, Unread, Finished, Shelved }

impl ManualReadingStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Reading => "reading",
            Self::Unread => "unread",
            Self::Finished => "finished",
            Self::Shelved => "shelved",
        }
    }
}

/// Stored values are read back leniently: an unknown status means automatic.
fn parse_status(raw: Option<String>) -> Option<ManualReadingStatus> {
    raw.and_then(|value| serde_json::from_value(serde_json::Value::String(value)).ok())
}

type Catalog = BTreeMap<String, BookCatalogEntry>;
pub(crate) type MetadataRow = (String, Option<BookRichMetadata>);

/// Local catalog values a metadata scan must not lose.
pub(crate) struct CatalogRowState {
    tags_json: String,
    reading_status: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TagEditMode { Set, Add, Remove }

fn json_error(e: serde_json::Error) -> PortableError {
    PortableError::storage_error(format!("本机书目数据错误：{e}"))
}

fn list(conn: &Connection) -> PortableResult<Catalog> {
    let mut stmt = conn.prepare("SELECT hash, meta_version, rich_meta_json, tags_json, reading_status FROM book_local_catalog")?;
    let mut rows = stmt.query([])?;
    let mut result = Catalog::new();
    while let Some(row) = rows.next()? {
        let meta: Option<String> = row.get(2)?;
        let tags: Option<String> = row.get(3)?;
        result.insert(row.get(0)?, BookCatalogEntry {
            meta_version: row.get(1)?,
            rich_meta: meta.as_deref().map(serde_json::from_str).transpose().map_err(json_error)?,
            tags: serde_json::from_str(tags.as_deref().unwrap_or("[]")).map_err(json_error)?,
            reading_status: parse_status(row.get(4)?),
        });
    }
    Ok(result)
}

/// A scan runs outside the store lock. Only write still-bound books and return
/// their current tags and manual reading status.
pub(crate) fn save_metadata(conn: &Connection, hash: &str, rich: Option<&BookRichMetadata>)
    -> PortableResult<Option<CatalogRowState>>
{
    let json = rich.map(serde_json::to_string).transpose().map_err(json_error)?;
    let mut stmt = conn.prepare_cached("INSERT INTO book_local_catalog(hash, meta_version, rich_meta_json)
        SELECT hash, ?2, ?3 FROM device_bindings WHERE hash=?1
        ON CONFLICT(hash) DO UPDATE SET meta_version=excluded.meta_version, rich_meta_json=excluded.rich_meta_json
        RETURNING COALESCE(tags_json, '[]'), reading_status")?;
    Ok(stmt.query_row(params![hash, CURRENT_META_VERSION, json],
        |r| Ok(CatalogRowState { tags_json: r.get(0)?, reading_status: r.get(1)? })).optional()?)
}

fn tags_for(conn: &Connection, hash: &str) -> PortableResult<Vec<String>> {
    let json: Option<String> = conn.prepare_cached("SELECT tags_json FROM book_local_catalog WHERE hash=?1")?.query_row(
        [hash], |r| r.get(0)).optional()?.flatten();
    serde_json::from_str(json.as_deref().unwrap_or("[]")).map_err(json_error)
}

fn set_tags(conn: &mut Connection, hashes: Vec<String>, mode: TagEditMode, tags: Vec<String>)
    -> PortableResult<BTreeMap<String, Vec<String>>>
{
    let edits: IndexSet<_> = tags.iter().map(|tag| tag.trim().chars().take(32).collect::<String>())
        .filter(|tag| !tag.is_empty()).collect();
    let tx = conn.transaction()?;
    let mut updated = BTreeMap::new();
    for hash in hashes {
        let mut tags: IndexSet<_> = match mode {
            TagEditMode::Set => IndexSet::new(),
            _ => tags_for(&tx, &hash)?.into_iter().collect(),
        };
        if matches!(mode, TagEditMode::Remove) {
            tags.retain(|tag| !edits.contains(tag));
        } else {
            tags.extend(edits.iter().cloned());
        }
        let tags: Vec<_> = tags.into_iter().take(32).collect();
        // A tags-only row must still be eligible for an only-missing scan.
        tx.prepare_cached("INSERT INTO book_local_catalog(hash, meta_version, tags_json) VALUES(?1, 0, ?2)
            ON CONFLICT(hash) DO UPDATE SET tags_json=excluded.tags_json")?
            .execute(params![hash, serde_json::to_string(&tags).map_err(json_error)?])?;
        updated.insert(hash, tags);
    }
    tx.commit()?;
    Ok(updated)
}

fn set_reading_status(conn: &mut Connection, hashes: Vec<String>, status: Option<ManualReadingStatus>)
    -> PortableResult<BTreeMap<String, Option<ManualReadingStatus>>>
{
    let text = status.map(ManualReadingStatus::as_str);
    let tx = conn.transaction()?;
    let mut updated = BTreeMap::new();
    for hash in hashes {
        // A status-only row must still be eligible for an only-missing scan.
        tx.prepare_cached("INSERT INTO book_local_catalog(hash, meta_version, reading_status) VALUES(?1, 0, ?2)
            ON CONFLICT(hash) DO UPDATE SET reading_status=excluded.reading_status")?
            .execute(params![hash, text])?;
        updated.insert(hash, status);
    }
    tx.commit()?;
    Ok(updated)
}

fn scan_paths(conn: &Connection, root: &Path, hashes: Option<Vec<String>>, only_missing: bool)
    -> PortableResult<Vec<(String, PathBuf, String)>>
{
    let selected = hashes.as_ref().map(serde_json::to_string).transpose().map_err(json_error)?;
    let mut stmt = conn.prepare("SELECT d.hash, d.json, json_extract(b.json, '$.value.fileName')
        FROM device_bindings d LEFT JOIN book_meta b USING(hash) LEFT JOIN book_local_catalog c USING(hash)
        WHERE (?1 IS NULL OR d.hash IN (SELECT value FROM json_each(?1)))
        AND (NOT ?2 OR c.meta_version IS NULL OR c.meta_version < ?3)")?;
    let mut rows = stmt.query(params![selected, hashes.is_none() && only_missing, CURRENT_META_VERSION])?;
    let mut paths = Vec::new();
    while let Some(row) = rows.next()? {
        let hash: String = row.get(0)?;
        let Ok(binding) = serde_json::from_str::<DeviceBinding>(&row.get::<_, String>(1)?) else { continue };
        let Ok(path) = binding.local_file(root) else { continue };
        // Private copies use .book, older managed copies always use .epub.
        let name = row.get::<_, Option<String>>(2)?.unwrap_or_else(|| path.to_string_lossy().into_owned());
        paths.push((hash, path, name));
    }
    Ok(paths)
}

fn scan(paths: Vec<(String, PathBuf, String)>) -> Vec<MetadataRow> {
    paths.into_iter().filter_map(|(hash, path, name)| {
        if !path.is_file() { return None; }
        let rich = match crate::document_formats::extension(&name).to_ascii_lowercase().as_str() {
            "epub" => linked_library::epub_meta::read_rich_metadata(&path),
            "fb2" => crate::document_formats::fb2::read_rich_metadata(&path),
            _ => return None,
        };
        Some((hash, rich.ok()?))
    }).collect()
}

fn save_refresh(conn: &mut Connection, rows: Vec<MetadataRow>) -> PortableResult<Catalog> {
    let tx = conn.transaction()?;
    let mut updated = Catalog::new();
    for (hash, rich_meta) in rows {
        let Some(state) = save_metadata(&tx, &hash, rich_meta.as_ref())? else { continue };
        let tags = serde_json::from_str(&state.tags_json).map_err(json_error)?;
        updated.insert(hash, BookCatalogEntry {
            meta_version: CURRENT_META_VERSION,
            rich_meta,
            tags,
            reading_status: parse_status(state.reading_status),
        });
    }
    tx.commit()?;
    Ok(updated)
}

fn with_catalog<T>(window: &WebviewWindow, session: Option<&str>, work: impl FnOnce(&mut Connection) -> PortableResult<T>) -> PortableResult<T> {
    if let Some(id) = session {
        return with_import_store(window, id, |store, _| store.with_connection_mut(work));
    }
    with_store(window.app_handle(), &window.state::<PortableStateManager>(), |store| store.with_connection_mut(work))
}

#[tauri::command]
pub async fn book_catalog_list(window: WebviewWindow, session_id: Option<String>) -> PortableResult<Catalog> {
    run_blocking_cmd(move || with_catalog(&window, session_id.as_deref(), |c| list(c)), PortableError::storage_error).await
}

#[tauri::command]
pub async fn book_catalog_set_tags(
    window: WebviewWindow, session_id: Option<String>, hashes: Vec<String>, mode: TagEditMode, tags: Vec<String>,
) -> PortableResult<BTreeMap<String, Vec<String>>> {
    run_blocking_cmd(move || with_catalog(&window, session_id.as_deref(), |c| set_tags(c, hashes, mode, tags)), PortableError::storage_error).await
}

#[tauri::command]
pub async fn book_catalog_set_reading_status(
    window: WebviewWindow, session_id: Option<String>, hashes: Vec<String>, status: Option<ManualReadingStatus>,
) -> PortableResult<BTreeMap<String, Option<ManualReadingStatus>>> {
    run_blocking_cmd(move || with_catalog(&window, session_id.as_deref(), |c| set_reading_status(c, hashes, status)), PortableError::storage_error).await
}

#[tauri::command]
pub async fn book_catalog_refresh_metadata(
    window: WebviewWindow, session_id: Option<String>, hashes: Option<Vec<String>>, only_missing: Option<bool>,
) -> PortableResult<Catalog> {
    run_blocking_cmd(move || {
        let root = linked_library::library_root(window.app_handle()).map_err(PortableError::storage_error)?;
        let session = session_id.as_deref();
        let paths = with_catalog(&window, session, |c| scan_paths(c, &root, hashes, only_missing == Some(true)))?;
        let rows = scan(paths);
        with_catalog(&window, session, |c| save_refresh(c, rows))
    }, PortableError::storage_error).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable_state::PortableStore;
    use std::fs::{self, File};
    use std::io::Write;

    #[test]
    fn tags_are_ordered_bounded_and_do_not_mark_metadata_as_scanned() {
        let mut store = PortableStore::open_in_memory().unwrap();
        store.with_connection_mut(|db| {
            let hashes = vec!["a".into(), "b".into()];
            let tags = vec![" 读过 ".into(), "".into(), "读过".into(), "𠮷".repeat(33)];
            let set = set_tags(db, hashes.clone(), TagEditMode::Set, tags)?;
            assert_eq!(set["a"], ["读过", &"𠮷".repeat(32)]);
            assert_eq!(set["a"], set["b"]);
            let added = set_tags(db, hashes, TagEditMode::Add, vec!["读过".into(), " 收藏 ".into()])?;
            assert_eq!(added["a"].len(), 3);
            let removed = set_tags(db, vec!["a".into()], TagEditMode::Remove, vec!["𠮷".repeat(32)])?;
            assert_eq!(removed["a"], ["读过", "收藏"]);
            set_tags(db, vec!["b".into()], TagEditMode::Set, (0..40).map(|i| i.to_string()).collect())?;
            let catalog = list(db)?;
            assert_eq!(catalog["a"].meta_version, 0);
            assert_eq!(catalog["b"].tags.len(), 32);
            assert_eq!(catalog["b"].tags[31], "31");
            Ok(())
        }).unwrap();
    }

    #[test]
    fn reading_status_is_manual_local_and_cleared_back_to_auto() {
        let mut store = PortableStore::open_in_memory().unwrap();
        store.with_connection_mut(|db| {
            let hashes = vec!["a".into(), "b".into()];
            let set = set_reading_status(db, hashes, Some(ManualReadingStatus::Shelved))?;
            assert_eq!(set["a"], Some(ManualReadingStatus::Shelved));
            assert_eq!(list(db)?["b"].reading_status, Some(ManualReadingStatus::Shelved));
            // A status-only row is still eligible for an only-missing scan.
            assert_eq!(list(db)?["a"].meta_version, 0);
            set_tags(db, vec!["a".into()], TagEditMode::Set, vec!["keep".into()])?;
            let cleared = set_reading_status(db, vec!["b".into()], None)?;
            assert_eq!(cleared["b"], None);
            let catalog = list(db)?;
            assert_eq!(catalog["b"].reading_status, None);
            assert_eq!(catalog["a"].tags, ["keep"]);
            assert_eq!(catalog["a"].reading_status, Some(ManualReadingStatus::Shelved));
            Ok(())
        }).unwrap();
    }

    #[test]
    fn refresh_reads_only_package_or_description_and_keeps_tags() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut zip = zip::ZipWriter::new(File::create(root.join("A.EPUB")).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("META-INF/container.xml", options).unwrap();
        zip.write_all(br#"<container><rootfile full-path="book.opf"/></container>"#).unwrap();
        zip.start_file("book.opf", options).unwrap();
        zip.write_all(b"<package><metadata><creator>A</creator></metadata></package>").unwrap();
        zip.finish().unwrap();
        fs::write(root.join("B.fb2"), r#"<FictionBook><description><title-info>
            <author><nickname>Jane</nickname></author><genre> fantasy </genre><genre>fantasy</genre>
            <sequence name="Saga" number="02"/></title-info></description><body><broken>"#).unwrap();
        fs::write(root.join("broken.epub"), "not a zip").unwrap();
        fs::write(root.join("other.txt"), "other").unwrap();
        let mut store = PortableStore::open_in_memory().unwrap();
        store.with_connection_mut(|db| {
            for name in ["A.EPUB", "B.fb2", "missing.epub", "broken.epub", "other.txt"] {
                let raw = serde_json::json!({"contentHash": name, "canonicalSourcePath": root.join(name),
                    "fileSize": 1, "sourceMtimeNs": 0, "coverMime": "", "lastVerifiedAtMs": 0});
                db.execute("INSERT INTO device_bindings VALUES(?1, ?2)", params![name, raw.to_string()])?;
            }
            set_tags(db, vec!["A.EPUB".into()], TagEditMode::Set, vec!["keep".into()])?;
            set_reading_status(db, vec!["A.EPUB".into()], Some(ManualReadingStatus::Finished))?;
            let paths = scan_paths(db, root, None, true)?;
            let updated = save_refresh(db, scan(paths))?;
            assert_eq!(updated.len(), 2);
            assert_eq!(updated, list(db)?);
            assert_eq!(updated["A.EPUB"].tags, ["keep"]);
            assert_eq!(updated["A.EPUB"].reading_status, Some(ManualReadingStatus::Finished));
            assert_eq!(updated["A.EPUB"].rich_meta.as_ref().unwrap().creator(), "A");
            let fb2 = updated["B.fb2"].rich_meta.as_ref().unwrap();
            assert_eq!(fb2.creator(), "Jane");
            assert_eq!(fb2.subjects, ["fantasy"]);
            assert_eq!(fb2.series, Some(BookSeries::new("Saga", SeriesSource::Fb2, Some("02"))));
            assert!(scan(scan_paths(db, root, None, true)?).is_empty());
            let forced = scan_paths(db, root, Some(vec!["A.EPUB".into()]), true)?;
            assert_eq!(save_refresh(db, scan(forced))?["A.EPUB"].tags, ["keep"]);
            assert_eq!(scan(scan_paths(db, root, None, false)?).len(), 2);
            Ok(())
        }).unwrap();
    }

    #[test]
    fn catalog_is_local_follows_a_move_and_is_purged_with_the_book() {
        let dir = tempfile::tempdir().unwrap();
        let mut public = PortableStore::open(&dir.path().join("public.db")).unwrap();
        let mut private = PortableStore::open(&dir.path().join("private.db")).unwrap();
        let hash = "a".repeat(64);
        let rich = BookRichMetadata { publisher: Some("local publisher".into()), ..Default::default() };
        public.publish_directory_import_batch(vec![serde_json::json!({
            "contentHash": hash, "title": "A", "creator": "", "fileName": "book.epub",
            "addedAtMs": 1, "lastReadAtMs": 0, "spineIndex": 0, "page": 0, "progressPct": 0, "isNew": true
        })], vec![(hash.clone(), "{}".into())], vec![], vec![], &[(hash.clone(), Some(rich.clone()))]).unwrap();
        let before = public.with_connection_mut(|db| {
            set_tags(db, vec![hash.clone()], TagEditMode::Set, vec!["local tag".into()])?;
            set_reading_status(db, vec![hash.clone()], Some(ManualReadingStatus::Unread))?;
            list(db)
        }).unwrap();
        assert_eq!(before[&hash].rich_meta, Some(rich));
        assert_eq!(before[&hash].meta_version, CURRENT_META_VERSION);
        assert_eq!(before[&hash].reading_status, Some(ManualReadingStatus::Unread));
        let portable = serde_json::to_string(&public.snapshot().unwrap()).unwrap();
        assert!(!portable.contains("local publisher") && !portable.contains("local tag"));
        public.move_local_book(&mut private, &hash, "{}", || true).unwrap();
        assert!(public.with_connection_mut(|db| list(db)).unwrap().is_empty());
        assert_eq!(private.with_connection_mut(|db| list(db)).unwrap(), before);
        private.hide_linked_record(&hash).unwrap();
        assert!(private.with_connection_mut(|db| list(db)).unwrap().is_empty());
    }
}
