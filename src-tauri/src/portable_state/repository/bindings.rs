//! Device-local visibility, new-book markers and linked source bindings.
use super::*;
use crate::library_organization::empty_organization;
use crate::portable_state::local_books;

const KEY_LOCAL_VISIBLE: &str = "visibleHashes";
const KEY_LOCAL_IS_NEW: &str = "isNewHashes";

fn load_hashes(connection: &Connection, key: &str) -> PortableResult<BTreeSet<String>> {
    let hashes: BTreeSet<String> = load_meta_json(connection, key)?.unwrap_or_default();
    if hashes.iter().any(|hash| !dto::valid_content_hash(hash)) {
        return Err(PortableError::storage_error(match key {
            KEY_LOCAL_VISIBLE => "本机可见性数据含有不规范 contentHash",
            _ => "本机新书标记含有不规范 contentHash",
        }));
    }
    Ok(hashes)
}

pub(super) fn load_local_visible_hashes(connection: &Connection) -> PortableResult<BTreeSet<String>> {
    load_hashes(connection, KEY_LOCAL_VISIBLE)
}

pub(super) fn load_local_is_new_hashes(connection: &Connection) -> PortableResult<BTreeSet<String>> {
    load_hashes(connection, KEY_LOCAL_IS_NEW)
}

pub(super) fn save_local_visible_hashes(connection: &Connection, hashes: &BTreeSet<String>) -> PortableResult<()> {
    put_meta_json(connection, KEY_LOCAL_VISIBLE, hashes)
}

pub(super) fn save_local_is_new_hashes(connection: &Connection, hashes: &BTreeSet<String>) -> PortableResult<()> {
    put_meta_json(connection, KEY_LOCAL_IS_NEW, hashes)
}

pub(super) fn load_locally_bound_hashes(connection: &Connection) -> PortableResult<BTreeSet<String>> {
    let mut query = connection.prepare("SELECT b.hash FROM book_meta b JOIN device_bindings d ON d.hash=b.hash")?;
    let rows = query.query_map([], |row| row.get::<_, String>(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn validate_hash(hash: &str) -> PortableResult<()> {
    if !dto::valid_content_hash(hash) {
        return Err(PortableError::invalid_entity("invalid-entity：contentHash 必须是 64 位小写内容指纹"));
    }
    Ok(())
}

pub(super) fn validate_binding(hash: &str, raw: &str) -> PortableResult<()> {
    validate_hash(hash)?;
    serde_json::from_str::<serde_json::Value>(raw).map_err(|error| {
        PortableError::invalid_data(format!("invalid-data：设备绑定不是合法 JSON：{error}"))
    })?;
    Ok(())
}

pub(super) fn upsert_binding(connection: &Connection, hash: &str, raw: &str) -> PortableResult<()> {
    connection.execute(
        "INSERT INTO device_bindings(hash, json) VALUES(?1, ?2)
         ON CONFLICT(hash) DO UPDATE SET json = excluded.json",
        [hash, raw],
    )?;
    Ok(())
}

fn validate_flags(visible: &[String], is_new: &[String]) -> PortableResult<()> {
    if visible.iter().chain(is_new).any(|hash| !dto::valid_content_hash(hash)) {
        return Err(PortableError::invalid_entity("invalid-entity：本机标记 contentHash 必须是 64 位小写内容指纹"));
    }
    Ok(())
}

fn publish_bindings(
    connection: &Connection,
    bindings: &[(String, String)],
    visible: Vec<String>,
    is_new: Vec<String>,
) -> PortableResult<()> {
    for (hash, raw) in bindings {
        upsert_binding(connection, hash, raw)?;
    }
    for (key, added) in [(KEY_LOCAL_VISIBLE, visible), (KEY_LOCAL_IS_NEW, is_new)] {
        if !added.is_empty() {
            let mut hashes = load_hashes(connection, key)?;
            hashes.extend(added);
            put_meta_json(connection, key, &hashes)?;
        }
    }
    Ok(())
}

/// Directory and Readest imports initialize only missing books, not the whole shelf.
pub(super) fn publish_import_rows_typed(
    connection: &Connection,
    new_records: &[legacy::LegacyRecord],
    bindings: Vec<(String, String)>,
    visible_hashes: Vec<String>,
    is_new_hashes: Vec<String>,
) -> PortableResult<()> {
    for (hash, raw) in &bindings {
        validate_binding(hash, raw)?;
    }
    validate_flags(&visible_hashes, &is_new_hashes)?;
    let installation_id = ensure_installation_id(connection)?;
    let mut counter = load_counter(connection)?;
    if !new_records.is_empty() {
        let empty = PortableStateV3 {
            schema_version: 3,
            books: BTreeMap::new(),
            organization: empty_organization(),
            preferences: None,
            reading_activity: BTreeMap::new(),
        };
        let incoming = legacy::build_import_state(
            &empty, new_records, &empty.organization, &mut counter, &installation_id,
        )?;
        for (hash, book) in &incoming.books {
            store_book_shape(connection, hash, book, &BTreeMap::new())?;
        }
    }
    publish_bindings(connection, &bindings, visible_hashes, is_new_hashes)?;
    store_counter(connection, counter)
}

pub(super) fn publish_import_rows(
    connection: &Connection,
    records: Vec<serde_json::Value>,
    bindings: Vec<(String, String)>,
    visible_hashes: Vec<String>,
    is_new_hashes: Vec<String>,
) -> PortableResult<()> {
    let parsed = legacy::parse_legacy_records(records)?;
    let mut new_records = Vec::new();
    for record in parsed {
        if !book_meta_exists(connection, record.content_hash())? {
            new_records.push(record);
        }
    }
    publish_import_rows_typed(connection, &new_records, bindings, visible_hashes, is_new_hashes)
}

fn merge_linked_records(
    connection: &Connection,
    records: &[legacy::LegacyRecord],
    bindings: &[(String, String)],
) -> PortableResult<PortableStateV3> {
    let local = load_state_at_connection(connection)?;
    let installation_id = ensure_installation_id(connection)?;
    let mut counter = load_counter(connection)?.max(maximum_received_counter_from_state(&local)?);
    let mut incoming = legacy::build_import_state(
        &local, records, &local.organization, &mut counter, &installation_id,
    )?;
    // A bound source can repair the placeholder file name from old Android imports.
    let bound: BTreeSet<&str> = bindings.iter().map(|(hash, _)| hash.as_str()).collect();
    for record in records {
        let hash = record.content_hash();
        if record.file_name() == "book.epub" || !bound.contains(hash) {
            continue;
        }
        let Some(existing) = local.books.get(hash) else { continue };
        if existing.metadata.value.file_name != "book.epub" {
            continue;
        }
        let book = incoming.books.get_mut(hash)
            .ok_or_else(|| PortableError::invalid_entity("invalid-entity：缺少导入书籍"))?;
        let mut value = existing.metadata.value.clone();
        value.file_name = record.file_name().to_owned();
        counter = next_local_counter(counter, 0)?;
        book.metadata = Register {
            value,
            stamp: Stamp { device_id: installation_id.clone(), counter },
        };
    }
    dto::validate_portable_state(&incoming)?;
    let merged = merge_portable_states(&local, &incoming)?;
    counter = counter.max(maximum_received_counter_from_state(&merged)?);
    store_merged_books(connection, &merged.books, &merged.books.keys().cloned().collect())?;
    store_counter(connection, counter)?;
    Ok(merged)
}

impl PortableStore {
    /// Bindings contain absolute paths and URIs; never include them in portable state.
    pub fn binding_raw(&self, content_hash: &str) -> PortableResult<Option<String>> {
        validate_hash(content_hash)?;
        Ok(self.connection.query_row(
            "SELECT json FROM device_bindings WHERE hash = ?1",
            [content_hash],
            |row| row.get(0),
        ).optional()?)
    }

    pub fn bindings_raw(&self) -> PortableResult<BTreeMap<String, String>> {
        let mut bindings = BTreeMap::new();
        let mut statement = self.connection.prepare("SELECT hash, json FROM device_bindings")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let hash: String = row.get(0)?;
            if !dto::valid_content_hash(&hash) {
                return Err(PortableError::storage_error("device_bindings 行含有不规范 contentHash"));
            }
            bindings.insert(hash, row.get(1)?);
        }
        Ok(bindings)
    }

    pub(crate) fn locally_bound_hashes(&self) -> PortableResult<BTreeSet<String>> {
        load_locally_bound_hashes(&self.connection)
    }

    /// Original-file export never needs progress or annotation bodies.
    pub(crate) fn book_source_metadata(&self) -> PortableResult<BTreeMap<String, BookMetadata>> {
        let mut query = self.connection.prepare("SELECT hash, json FROM book_meta")?;
        let mut rows = query.query([])?;
        let mut result = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let raw: String = row.get(1)?;
            let register: Register<BookMetadata> = parse_json(&raw, "book metadata")?;
            result.insert(row.get(0)?, register.value);
        }
        Ok(result)
    }

    /// Actual shelf visibility also includes bound books with missing old flags.
    pub fn local_shelf_hashes(&self) -> PortableResult<Vec<String>> {
        let mut hashes = load_local_visible_hashes(&self.connection)?;
        hashes.extend(load_locally_bound_hashes(&self.connection)?);
        Ok(hashes.into_iter().collect())
    }

    pub fn local_visible_hashes(&self) -> PortableResult<Vec<String>> {
        Ok(load_local_visible_hashes(&self.connection)?.into_iter().collect())
    }

    pub fn local_is_new_hashes(&self) -> PortableResult<Vec<String>> {
        Ok(load_local_is_new_hashes(&self.connection)?.into_iter().collect())
    }

    fn set_local_flag(&mut self, key: &str, hash: &str, enabled: bool) -> PortableResult<()> {
        validate_hash(hash)?;
        let transaction = self.connection.unchecked_transaction()?;
        let mut hashes = load_hashes(&transaction, key)?;
        if enabled {
            hashes.insert(hash.to_owned());
        } else {
            hashes.remove(hash);
        }
        put_meta_json(&transaction, key, &hashes)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn set_local_visible(&mut self, content_hash: &str, visible: bool) -> PortableResult<()> {
        self.set_local_flag(KEY_LOCAL_VISIBLE, content_hash, visible)
    }

    pub fn set_local_is_new(&mut self, content_hash: &str, is_new: bool) -> PortableResult<()> {
        self.set_local_flag(KEY_LOCAL_IS_NEW, content_hash, is_new)
    }

    pub fn save_binding_raw(&mut self, content_hash: &str, raw: &str) -> PortableResult<()> {
        validate_binding(content_hash, raw)?;
        upsert_binding(&self.connection, content_hash, raw)
    }

    pub fn remove_binding(&mut self, content_hash: &str) -> PortableResult<()> {
        validate_hash(content_hash)?;
        self.connection.execute("DELETE FROM device_bindings WHERE hash = ?1", [content_hash])?;
        Ok(())
    }

    pub fn replace_bindings_snapshot(&mut self, bindings: Vec<(String, String)>) -> PortableResult<()> {
        for (hash, raw) in &bindings {
            validate_binding(hash, raw)?;
        }
        let transaction = self.connection.unchecked_transaction()?;
        transaction.execute("DELETE FROM device_bindings", [])?;
        for (hash, raw) in &bindings {
            transaction.execute(
                "INSERT INTO device_bindings(hash, json) VALUES(?1, ?2)",
                params![hash, raw],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// A snapshot replaces the exact local flags; an import extends them.
    pub fn publish_linked_records_snapshot(
        &mut self,
        records: Vec<serde_json::Value>,
        visible_hashes: Vec<String>,
        is_new_hashes: Vec<String>,
    ) -> PortableResult<PortableStateV3> {
        let parsed = legacy::parse_legacy_records(records)?;
        validate_flags(&visible_hashes, &is_new_hashes)?;
        let transaction = self.connection.unchecked_transaction()?;
        let merged = merge_linked_records(&transaction, &parsed, &[])?;
        save_local_visible_hashes(&transaction, &visible_hashes.into_iter().collect())?;
        save_local_is_new_hashes(&transaction, &is_new_hashes.into_iter().collect())?;
        transaction.commit()?;
        Ok(merged)
    }

    pub fn publish_linked_imports(
        &mut self,
        records: Vec<serde_json::Value>,
        bindings: Vec<(String, String)>,
        visible_hashes: Vec<String>,
        is_new_hashes: Vec<String>,
        catalog: &[crate::book_catalog::MetadataRow],
    ) -> PortableResult<PortableStateV3> {
        let parsed = legacy::parse_legacy_records(records)?;
        for (hash, raw) in &bindings {
            validate_binding(hash, raw)?;
        }
        validate_flags(&visible_hashes, &is_new_hashes)?;
        let transaction = self.connection.unchecked_transaction()?;
        let merged = merge_linked_records(&transaction, &parsed, &bindings)?;
        publish_bindings(&transaction, &bindings, visible_hashes, is_new_hashes)?;
        for (hash, rich) in catalog {
            crate::book_catalog::save_metadata(&transaction, hash, rich.as_ref())?;
        }
        transaction.commit()?;
        Ok(merged)
    }

    pub(crate) fn save_catalog_metadata(
        &self,
        hash: &str,
        rich: Option<&crate::book_catalog::BookRichMetadata>,
    ) -> PortableResult<()> {
        crate::book_catalog::save_metadata(&self.connection, hash, rich)?;
        Ok(())
    }

    /// Local deletion purges the book and its portable data; no book tombstone.
    pub fn hide_linked_record(&mut self, content_hash: &str) -> PortableResult<()> {
        self.hide_linked_records(&[content_hash.to_string()])
    }

    pub fn hide_linked_records(&mut self, content_hashes: &[String]) -> PortableResult<()> {
        for hash in content_hashes {
            validate_hash(hash)?;
        }
        let transaction = self.connection.unchecked_transaction()?;
        let organization = load_organization(&transaction)?;
        store_organization_counter(&transaction, max_observed_counter(&organization))?;
        local_books::purge(&transaction, content_hashes)?;
        transaction.commit()?;
        for hash in content_hashes {
            self.release(ReleaseTarget::BookHash(hash.clone()))?;
        }
        Ok(())
    }
}
