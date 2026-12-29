//! Directory preview snapshots and bounded, transactional batch publication.
use super::*;
use super::organization::{load_envelope, store_envelope};
use crate::library_organization::{
    apply_command, normalize_folder_name, project_folder_tree, valid_canonical_uuid,
    FolderTreeProjection, OrganizationCommand,
};
use std::collections::HashSet;

fn directory_target_snapshot(
    state: &LibraryOrganization,
    projection: &FolderTreeProjection,
    folder_id: &str,
) -> Option<DirectoryTargetSnapshot> {
    if state.folders.get(folder_id)?.deleted.is_some() {
        return None;
    }
    let effective_parent_id = projection.parent_by_id.get(folder_id).cloned().flatten();
    let mut ancestor_ids = Vec::new();
    let mut parent = effective_parent_id.as_ref();
    while let Some(id) = parent {
        ancestor_ids.push(id.clone());
        parent = projection.parent_by_id.get(id).and_then(Option::as_ref);
    }
    ancestor_ids.reverse();
    Some(DirectoryTargetSnapshot {
        folder_id: folder_id.to_string(),
        effective_parent_id,
        depth: *projection.depth_by_id.get(folder_id)?,
        ancestor_ids,
    })
}

pub(super) fn observe_directory_placement(
    state: &LibraryOrganization,
    content_hash: &str,
    is_existing_book: bool,
) -> DirectoryPlacementSnapshot {
    let register = state.books.get(content_hash).and_then(|book| book.folder_id.as_ref());
    DirectoryPlacementSnapshot {
        raw_folder_id: register.and_then(|register| register.value.clone()),
        stamp: register.map(|register| register.stamp.clone()),
        effective_folder_id: effective_folder_id(state, content_hash).map(str::to_string),
        is_existing_book,
    }
}

impl PortableStore {
    /// Scan captures live folder positions once for the import preview.
    pub fn directory_target_snapshots(
        &self,
    ) -> PortableResult<BTreeMap<String, DirectoryTargetSnapshot>> {
        let state = load_organization(&self.connection)?;
        let projection = project_folder_tree(&state);
        Ok(state.folders.keys().filter_map(|id| {
            directory_target_snapshot(&state, &projection, id).map(|snapshot| (id.clone(), snapshot))
        }).collect())
    }

    pub fn directory_target_snapshots_for(
        &self,
        folder_ids: &[String],
    ) -> PortableResult<BTreeMap<String, DirectoryTargetSnapshot>> {
        let state = load_organization(&self.connection)?;
        let projection = project_folder_tree(&state);
        Ok(folder_ids.iter().filter_map(|id| {
            directory_target_snapshot(&state, &projection, id).map(|snapshot| (id.clone(), snapshot))
        }).collect())
    }

    pub fn directory_bindings(&self) -> PortableResult<BTreeMap<String, String>> {
        let mut statement = self.connection
            .prepare("SELECT directory_key, folder_id FROM directory_bindings")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn directory_placement_snapshots(
        &self,
        content_hashes: &[String],
    ) -> PortableResult<BTreeMap<String, DirectoryPlacementSnapshot>> {
        let state = load_organization(&self.connection)?;
        let mut snapshots = BTreeMap::new();
        for hash in content_hashes {
            if !dto::valid_content_hash(hash) {
                return Err(PortableError::invalid_entity("invalid-entity：目录导入内容指纹无效"));
            }
            let exists = book_meta_exists(&self.connection, hash)?;
            snapshots.insert(hash.clone(), observe_directory_placement(&state, hash, exists));
        }
        Ok(snapshots)
    }

    /// Recheck preview targets and decide each move against the live placement
    /// inside the write transaction, so stale plans cannot overwrite user moves.
    pub fn apply_directory_import_batch<F>(
        &mut self,
        creates: &[DirectoryFolderCreate],
        placements: &[DirectoryPlacementRequest],
        bindings: &[DirectoryBindingWrite],
        target_snapshots: &[DirectoryTargetSnapshot],
        mut decide: F,
    ) -> PortableResult<DirectoryImportBatchOutcome>
    where
        F: FnMut(
            &DirectoryPlacementRequest,
            &DirectoryPlacementSnapshot,
            bool,
        ) -> DirectoryPlacementDecision,
    {
        let mut create_by_id = BTreeMap::new();
        for create in creates {
            if !valid_canonical_uuid(&create.folder_id) {
                return Err(PortableError::invalid_entity("invalid-entity：目录导入创建了无效文件夹 ID"));
            }
            normalize_folder_name(&create.name).map_err(PortableError::invalid_entity)?;
            if create.parent_id.as_deref().is_some_and(|id| !valid_canonical_uuid(id)) {
                return Err(PortableError::invalid_entity("invalid-entity：目录导入创建了无效父文件夹 ID"));
            }
            if create_by_id.insert(create.folder_id.as_str(), create).is_some() {
                return Err(PortableError::invalid_entity("invalid-entity：目录导入重复创建文件夹 ID"));
            }
        }
        let mut known_hashes = HashSet::new();
        for placement in placements {
            if !dto::valid_content_hash(&placement.content_hash) {
                return Err(PortableError::invalid_entity("invalid-entity：目录导入书籍内容指纹无效"));
            }
            known_hashes.insert(placement.content_hash.clone());
        }
        for binding in bindings {
            if !valid_canonical_uuid(&binding.folder_id) {
                return Err(PortableError::invalid_entity("invalid-entity：目录导入目录绑定文件夹 ID 无效"));
            }
            if binding.directory_key.is_empty() {
                return Err(PortableError::invalid_entity("invalid-entity：目录绑定键不能为空"));
            }
        }

        let transaction = self.connection.unchecked_transaction()?;
        let mut envelope = load_envelope(&transaction)?;
        let state = &envelope.state;
        let projection = project_folder_tree(state);
        for expected in target_snapshots {
            let current = directory_target_snapshot(state, &projection, &expected.folder_id);
            if current.as_ref() != Some(expected) {
                return Err(PortableError::invalid_data(
                    "invalid-data：目录目标文件夹在预览后发生变化，请重新预览",
                ));
            }
        }
        for hash in &known_hashes {
            if !book_meta_exists(&transaction, hash)? {
                return Err(PortableError::invalid_entity(
                    "invalid-entity：目录导入提交的书籍尚未写入本机资料",
                ));
            }
        }

        let mut outcomes = Vec::with_capacity(placements.len());
        let mut moves_by_folder: Vec<(String, Vec<String>)> = Vec::new();
        for placement in placements {
            let current = observe_directory_placement(state, &placement.content_hash, true);
            let target_alive = placement.target_folder_id.as_deref().is_some_and(|id| {
                match state.folders.get(id) {
                    Some(folder) => folder.deleted.is_none(),
                    None => create_by_id.contains_key(id),
                }
            });
            let decision = decide(placement, &current, target_alive);
            if decision == DirectoryPlacementDecision::Move {
                let folder_id = placement.target_folder_id.as_ref().ok_or_else(|| {
                    PortableError::invalid_entity("invalid-entity：未分类目标不应产生移动决定")
                })?;
                match moves_by_folder.iter_mut().find(|(id, _)| id == folder_id) {
                    Some((_, hashes)) => {
                        if !hashes.contains(&placement.content_hash) {
                            hashes.push(placement.content_hash.clone());
                        }
                    }
                    None => moves_by_folder.push((folder_id.clone(), vec![placement.content_hash.clone()])),
                }
            }
            outcomes.push(DirectoryPlacementOutcome {
                content_hash: placement.content_hash.clone(),
                decision,
            });
        }

        // Only create targets of real moves and their missing ancestors.
        let mut needed = BTreeSet::new();
        for (target, _) in &moves_by_folder {
            let mut next = create_by_id.get(target.as_str());
            while let Some(create) = next {
                if !needed.insert(create.folder_id.as_str()) {
                    break;
                }
                let Some(parent) = create.parent_id.as_deref() else { break };
                if state.folders.contains_key(parent) {
                    break;
                }
                next = create_by_id.get(parent);
                if next.is_none() {
                    return Err(PortableError::invalid_entity("invalid-entity：目录导入缺少父文件夹"));
                }
            }
        }
        let mut pending = Vec::new();
        for create in creates.iter().filter(|c| needed.contains(c.folder_id.as_str())) {
            if let Some(existing) = state.folders.get(&create.folder_id) {
                let parent = existing.parent_id.as_ref().and_then(|register| register.value.as_deref());
                if existing.deleted.is_none() && parent != create.parent_id.as_deref() {
                    return Err(PortableError::invalid_data(
                        "invalid-data：目标文件夹父级在预览后发生变化，请重新预览",
                    ));
                }
            } else {
                pending.push(create);
            }
        }

        // Preserve planner order among siblings, even if a child precedes its parent.
        let mut created_ids = BTreeSet::new();
        while !pending.is_empty() {
            let mut deferred = Vec::new();
            let count = pending.len();
            for create in pending {
                if let Some(parent) = &create.parent_id {
                    if !envelope.state.folders.get(parent).is_some_and(|f| f.deleted.is_none()) {
                        deferred.push(create);
                        continue;
                    }
                }
                envelope = apply_command(
                    &envelope,
                    &OrganizationCommand::CreateFolder {
                        shelf_id: None,
                        folder_id: create.folder_id.clone(),
                        name: create.name.clone(),
                        parent_id: create.parent_id.clone(),
                    },
                    &known_hashes,
                ).map_err(PortableError::invalid_data)?;
                created_ids.insert(create.folder_id.as_str());
            }
            if deferred.len() == count {
                return Err(PortableError::invalid_entity("invalid-entity：目录导入父文件夹顺序无法满足"));
            }
            pending = deferred;
        }
        for (folder_id, content_hashes) in moves_by_folder {
            envelope = apply_command(
                &envelope,
                &OrganizationCommand::MoveBooks {
                    shelf_id: None,
                    content_hashes,
                    folder_id: Some(folder_id),
                },
                &known_hashes,
            ).map_err(PortableError::invalid_data)?;
        }

        let mut bindings_written = 0;
        for binding in bindings {
            if !envelope.state.folders.get(&binding.folder_id).is_some_and(|f| f.deleted.is_none()) {
                continue;
            }
            transaction.execute(
                "INSERT INTO directory_bindings(directory_key, folder_id) VALUES(?1, ?2)
                 ON CONFLICT(directory_key) DO UPDATE SET folder_id = excluded.folder_id",
                params![binding.directory_key, binding.folder_id],
            )?;
            bindings_written += 1;
        }
        store_envelope(&transaction, &envelope)?;
        let created_target_snapshots = if created_ids.is_empty() {
            Vec::new()
        } else {
            let projection = project_folder_tree(&envelope.state);
            created_ids.iter().filter_map(|id| {
                directory_target_snapshot(&envelope.state, &projection, id)
            }).collect()
        };
        transaction.commit()?;
        Ok(DirectoryImportBatchOutcome {
            placements: outcomes,
            created_folders: created_ids.len(),
            bindings_written,
            created_target_snapshots,
        })
    }

    /// Unlike whole-library merges, only missing books in this batch are written.
    pub fn publish_directory_import_batch(
        &mut self,
        records: Vec<serde_json::Value>,
        bindings: Vec<(String, String)>,
        visible_hashes: Vec<String>,
        is_new_hashes: Vec<String>,
        catalog: &[crate::book_catalog::MetadataRow],
    ) -> PortableResult<()> {
        let transaction = self.connection.unchecked_transaction()?;
        publish_import_rows(&transaction, records, bindings, visible_hashes, is_new_hashes)?;
        for (hash, rich) in catalog {
            crate::book_catalog::save_metadata(&transaction, hash, rich.as_ref())?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// Direct typed path for in-process directory imports without JSON round-trips.
    pub(crate) fn publish_directory_import_records(
        &mut self,
        records: &[crate::linked_library::LinkedLibraryRecord],
        bindings: Vec<(String, String)>,
        visible_hashes: Vec<String>,
        is_new_hashes: Vec<String>,
        catalog: &[crate::book_catalog::MetadataRow],
    ) -> PortableResult<()> {
        let transaction = self.connection.unchecked_transaction()?;
        let mut new_records = Vec::new();
        for record in records {
            if !book_meta_exists(&transaction, &record.content_hash)? {
                new_records.push(legacy::LegacyRecord::from(record));
            }
        }
        publish_import_rows_typed(&transaction, &new_records, bindings, visible_hashes, is_new_hashes)?;
        for (hash, rich) in catalog {
            crate::book_catalog::save_metadata(&transaction, hash, rich.as_ref())?;
        }
        transaction.commit()?;
        Ok(())
    }
}
