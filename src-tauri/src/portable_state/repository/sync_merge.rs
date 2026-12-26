//! Portable snapshots, whole-state sync, selected imports and legacy migration.
use super::*;
use crate::portable_state::{local_books, select_local_import, PortablePreferences};
use rusqlite::Transaction;

fn store_preferences(connection: &Connection, preferences: Option<&PortablePreferences>) -> PortableResult<()> {
    match preferences {
        Some(preferences) => put_meta_json(connection, KEY_PREFERENCES, preferences),
        None => remove_meta(connection, KEY_PREFERENCES),
    }
}

impl PortableStore {
    pub fn snapshot(&self) -> PortableResult<PortableStateV3> {
        let transaction = Transaction::new_unchecked(&self.connection, TransactionBehavior::Deferred)?;
        load_state_at_connection(&transaction)
    }

    pub fn merge_validated_state(
        &mut self,
        incoming: PortableStateV3,
        apply_preferences: bool,
        migration_mark: Option<&str>,
    ) -> PortableResult<PortableStateV3> {
        let incoming_max = maximum_received_counter_from_state(&incoming)?;
        let transaction = self.connection.unchecked_transaction()?;
        let local = load_state_at_connection(&transaction)?;
        let local_max = maximum_received_counter_from_state(&local)?;
        let mut merged = merge_portable_states(&local, &incoming)?;
        merged.preferences = local.preferences;
        if let Some(preferences) = incoming.preferences.filter(|_| apply_preferences) {
            merged.preferences = Some(match merged.preferences {
                Some(local) => local.overlay(&preferences),
                None => preferences,
            });
        }
        let next_counter = load_counter(&transaction)?.max(local_max).max(incoming_max);
        ensure_installation_id(&transaction)?;
        store_merged_books(&transaction, &merged.books, &merged.books.keys().cloned().collect())?;
        store_organization(&transaction, &merged.organization)?;
        store_organization_counter(&transaction, max_observed_counter(&incoming.organization))?;
        crate::reading_letter::merge_portable_reading_activity(&transaction, &merged.reading_activity)?;
        store_preferences(&transaction, merged.preferences.as_ref())?;
        store_counter(&transaction, next_counter)?;
        if let Some(mark) = migration_mark {
            let mut marker = legacy::completed_marker();
            marker.mark = Some(mark.to_owned());
            put_meta_json(&transaction, KEY_MIGRATION, &marker)?;
        }
        transaction.commit()?;
        Ok(merged)
    }

    /// Merge a validated save file and its verified managed bindings atomically.
    pub fn merge_validated_import(
        &mut self,
        incoming: PortableStateV3,
        bindings: Vec<(String, String)>,
        apply_preferences: bool,
    ) -> PortableResult<PortableStateV3> {
        self.merge_validated_import_ref(&incoming, bindings, apply_preferences)
    }

    /// The LAN commit path borrows its incoming state instead of cloning it.
    pub fn merge_validated_import_ref(
        &mut self,
        incoming: &PortableStateV3,
        bindings: Vec<(String, String)>,
        apply_preferences: bool,
    ) -> PortableResult<PortableStateV3> {
        self.merge_local_import_ref(incoming, bindings, &BTreeSet::new(), apply_preferences)
            .map(|outcome| outcome.state)
    }

    pub fn merge_local_import_ref(
        &mut self,
        incoming: &PortableStateV3,
        bindings: Vec<(String, String)>,
        failed_attachments: &BTreeSet<String>,
        apply_preferences: bool,
    ) -> PortableResult<LocalImportOutcome> {
        dto::validate_portable_state(incoming)?;
        for (hash, raw) in &bindings {
            validate_binding(hash, raw)?;
            if !incoming.books.contains_key(hash) {
                return Err(PortableError::invalid_entity(
                    "invalid-entity：managed binding 必须对应本次导入的书籍",
                ));
            }
        }
        let transaction = self.connection.unchecked_transaction()?;
        let local = load_state_at_connection(&transaction)?;
        let locally_bound = load_locally_bound_hashes(&transaction)?;
        let mut eligible = locally_bound.clone();
        eligible.extend(bindings.iter().map(|(hash, _)| hash.clone()));
        let selection = select_local_import(&local, incoming, &eligible, failed_attachments)?;
        let incoming = selection.state;
        let imported_hashes: BTreeSet<String> = incoming.books.keys().cloned().collect();
        let mut visible = load_local_visible_hashes(&transaction)?;
        visible.extend(locally_bound);
        let mut is_new = load_local_is_new_hashes(&transaction)?;
        let local_max = maximum_received_counter_from_state(&local)?;
        let mut merged = merge_portable_states(&local, &incoming)?;
        // No implicit preferences: absence also preserves the local choice.
        merged.preferences = incoming.preferences.filter(|_| apply_preferences).or(local.preferences);
        dto::validate_reading_activity(&merged.reading_activity)?;
        let next_counter = load_counter(&transaction)?.max(local_max).max(selection.received_counter);
        ensure_installation_id(&transaction)?;
        store_merged_books(&transaction, &merged.books, &imported_hashes)?;
        store_organization(&transaction, &merged.organization)?;
        store_organization_counter(&transaction, selection.received_organization_counter)?;
        crate::reading_letter::merge_portable_reading_activity(&transaction, &incoming.reading_activity)?;
        store_preferences(&transaction, merged.preferences.as_ref())?;
        for (hash, raw) in bindings {
            if imported_hashes.contains(&hash) {
                upsert_binding(&transaction, &hash, &raw)?;
            }
        }
        for hash in &imported_hashes {
            if visible.insert(hash.clone()) {
                is_new.insert(hash.clone());
            }
        }
        save_local_visible_hashes(&transaction, &visible)?;
        save_local_is_new_hashes(&transaction, &is_new)?;
        store_counter(&transaction, next_counter)?;
        transaction.commit()?;
        Ok(LocalImportOutcome {
            state: merged,
            imported_books: imported_hashes.into_iter().collect(),
            skipped_book_count: selection.skipped_books.len(),
            skipped_books: selection.skipped_books,
        })
    }

    /// Only missing entities are initialized. Existing progress and annotations,
    /// including tombstones, remain local.
    pub fn import_legacy_records(
        &mut self,
        records: Vec<legacy::LegacyRecord>,
        organization: LibraryOrganization,
    ) -> PortableResult<LocalImportOutcome> {
        crate::library_organization::validate_organization(&organization)
            .map_err(PortableError::invalid_data)?;
        let transaction = self.connection.unchecked_transaction()?;
        let local = load_state_at_connection(&transaction)?;
        let installation_id = ensure_installation_id(&transaction)?;
        let mut counter = load_counter(&transaction)?.max(maximum_received_counter_from_state(&local)?);
        let incoming = legacy::build_import_state(
            &local, &records, &organization, &mut counter, &installation_id,
        )?;
        let selection = select_local_import(
            &local, &incoming, &load_locally_bound_hashes(&transaction)?, &BTreeSet::new(),
        )?;
        let incoming = selection.state;
        dto::validate_portable_state(&incoming)?;
        let merged = merge_portable_states(&local, &incoming)?;
        store_merged_books(&transaction, &merged.books, &merged.books.keys().cloned().collect())?;
        store_organization(&transaction, &merged.organization)?;
        store_organization_counter(&transaction, selection.received_organization_counter)?;
        store_counter(&transaction, counter.max(selection.received_counter))?;
        if !incoming.books.is_empty() {
            let mut visible = load_local_visible_hashes(&transaction)?;
            visible.extend(incoming.books.keys().cloned());
            save_local_visible_hashes(&transaction, &visible)?;
        }
        transaction.commit()?;
        Ok(LocalImportOutcome {
            state: merged,
            imported_books: incoming.books.into_keys().collect(),
            skipped_book_count: selection.skipped_books.len(),
            skipped_books: selection.skipped_books,
        })
    }

    pub fn import_legacy_records_json(
        &mut self,
        records: Vec<serde_json::Value>,
        organization: LibraryOrganization,
    ) -> PortableResult<LocalImportOutcome> {
        self.import_legacy_records(legacy::parse_legacy_records(records)?, organization)
    }

    pub fn migration_completed(&self) -> PortableResult<bool> {
        Ok(migration_marker(&self.connection)?.is_some_and(|marker| marker.status == "complete"))
    }

    /// Only the initial empty repository may still treat legacy JSON as truth.
    pub fn legacy_fallback_allowed(&self) -> PortableResult<bool> {
        let local_rows: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM local_meta UNION ALL SELECT 1 FROM device_bindings
                           UNION ALL SELECT 1 FROM directory_bindings)",
            [],
            |row| row.get(0),
        )?;
        Ok(!local_rows && !has_portable_rows(&self.connection)?)
    }

    pub fn migrate_legacy(&mut self, library_root: &Path) -> PortableResult<MigrationOutcome> {
        if self.migration_completed()? {
            return Ok(MigrationOutcome::AlreadyMigrated);
        }
        // All old-file I/O and conversion happen before the write transaction.
        let plan = legacy::build_migration_plan(library_root)?;
        dto::validate_portable_state(&plan.state)?;
        let transaction = self.connection.unchecked_transaction()?;
        if migration_marker(&transaction)?.is_some() || has_portable_rows(&transaction)? {
            return Err(PortableError::storage_error("资料库已有数据，旧资料迁移未执行"));
        }
        for (book_hash, book) in &plan.state.books {
            let mut revisions = BTreeMap::new();
            if let Some(version) = book.progress.versions.last() {
                revisions.insert("progress".to_string(), version.stamp.counter);
            }
            for (id, annotation) in &book.bookmarks {
                if let Some(version) = annotation.versions.last() {
                    revisions.insert(format!("bookmark:{id}"), version.stamp.counter);
                }
            }
            for (id, annotation) in &book.notes {
                if let Some(version) = annotation.versions.last() {
                    revisions.insert(format!("note:{id}"), version.stamp.counter);
                }
            }
            store_book_shape(&transaction, book_hash, book, &revisions)?;
        }
        for (hash, raw) in &plan.bindings {
            transaction.execute(
                "INSERT INTO device_bindings(hash, json) VALUES(?1, ?2)",
                params![hash, raw],
            )?;
        }
        store_organization(&transaction, &plan.state.organization)?;
        store_organization_counter(&transaction, max_observed_counter(&plan.state.organization))?;
        let visible = plan.state.books.keys().cloned().collect();
        save_local_visible_hashes(&transaction, &visible)?;
        put_meta_json(&transaction, KEY_INSTALLATION_ID, &plan.installation_id)?;
        store_counter(&transaction, plan.counter)?;
        // Fresh databases must not acquire unbound sync leftovers from legacy JSON.
        local_books::purge_unbound(&transaction)?;
        put_meta_json(&transaction, KEY_MIGRATION, &legacy::completed_marker())?;
        remove_meta(&transaction, KEY_PREFERENCES)?;
        let books = transaction.query_row("SELECT count(*) FROM book_meta", [], |row| row.get(0))?;
        let annotations = transaction.query_row("SELECT count(*) FROM annotations", [], |row| row.get(0))?;
        transaction.commit()?;
        Ok(MigrationOutcome::Migrated { books, annotations })
    }
}
