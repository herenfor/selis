//! Command planning and atomic reduction for `LibraryOrganization`.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};

use super::shelves::{live_custom_shelf_count, MAX_STORED_CUSTOM_SHELVES};
use super::tree::{parent_value, project_folders, stored_subtree_ids, FolderTreeProjection};
use super::{
    deserialize_required, next_stamp, normalize_custom_shelf_name, normalize_folder_name,
    normalize_smart_shelf_rule, valid_canonical_uuid, BookOrganization, CustomShelfKind,
    CustomShelfState, FolderMap, FolderState, LibraryOrganization, OrganizationEnvelope, Register,
    SmartShelfRule, Stamp, MAX_CUSTOM_SHELVES, MAX_CUSTOM_SHELF_BOOKS, MAX_FOLDER_DEPTH,
    MAX_SAFE_COUNTER, ORGANIZATION_SCHEMA_VERSION,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OrganizationCommand {
    CreateFolder {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shelf_id: Option<String>,
        folder_id: String,
        name: String,
        /// Omitted or explicit null both mean the root for this create command.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent_id: Option<String>,
    },
    MoveFolder {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shelf_id: Option<String>,
        folder_id: String,
        /// Must appear: null explicitly moves the folder to the root.
        #[serde(deserialize_with = "deserialize_required")]
        parent_id: Option<String>,
    },
    RenameFolder {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shelf_id: Option<String>,
        folder_id: String,
        name: String,
    },
    DeleteFolder {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shelf_id: Option<String>,
        folder_id: String,
    },
    SetFavorite {
        content_hashes: Vec<String>,
        value: bool,
    },
    MoveBooks {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shelf_id: Option<String>,
        content_hashes: Vec<String>,
        /// 必须出现：`null` 表示移出到未归类，缺字段不是同一次事件。
        #[serde(deserialize_with = "deserialize_required")]
        folder_id: Option<String>,
    },
    UpsertCustomShelf {
        shelf_id: String,
        name: String,
        kind: CustomShelfKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rule: Option<SmartShelfRule>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        book_hashes: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        created_at_ms: Option<u64>,
    },
    SetCustomShelfBooks {
        shelf_id: String,
        content_hashes: Vec<String>,
        member: bool,
    },
    DeleteCustomShelf {
        shelf_id: String,
    },
}

impl OrganizationCommand {
    fn folder_shelf_id(&self) -> Option<&str> {
        match self {
            Self::CreateFolder { shelf_id, .. }
            | Self::MoveFolder { shelf_id, .. }
            | Self::RenameFolder { shelf_id, .. }
            | Self::DeleteFolder { shelf_id, .. }
            | Self::MoveBooks { shelf_id, .. } => shelf_id.as_deref(),
            _ => None,
        }
    }
}

enum Mutation {
    PutFolder {
        folder_id: String,
        name: String,
        parent_id: Option<String>,
    },
    RenameFolder {
        folder_id: String,
        name: String,
    },
    SetFolderParent {
        folder_id: String,
        parent_id: Option<String>,
    },
    MarkFolderDeleted {
        folder_id: String,
    },
    SetFavorite {
        content_hash: String,
        value: bool,
    },
    SetFolder {
        content_hash: String,
        folder_id: Option<String>,
    },
    UpsertCustomShelf {
        shelf_id: String,
        name: String,
        kind: CustomShelfKind,
        rule: Option<SmartShelfRule>,
        set_books: Vec<(String, bool)>,
        created_at_ms: u64,
    },
    SetCustomShelfBook {
        shelf_id: String,
        content_hash: String,
        member: bool,
    },
    MarkCustomShelfDeleted {
        shelf_id: String,
    },
}

fn dedupe_hashes(content_hashes: &[String]) -> Result<Option<Vec<String>>, String> {
    let mut unique = Vec::with_capacity(content_hashes.len());
    let mut seen = HashSet::with_capacity(content_hashes.len());
    for hash in content_hashes {
        if !crate::linked_library::valid_content_hash(hash) {
            return Err("无效的书籍内容指纹".into());
        }
        if seen.insert(hash.clone()) {
            unique.push(hash.clone());
        }
    }
    Ok((!unique.is_empty()).then_some(unique))
}

fn require_known_books(
    content_hashes: &[String],
    known_content_hashes: &HashSet<String>,
) -> Result<Vec<String>, String> {
    let Some(unique) = dedupe_hashes(content_hashes)? else {
        return Ok(Vec::new());
    };
    if unique
        .iter()
        .any(|hash| !known_content_hashes.contains(hash))
    {
        return Err("书库中没有所选书籍，请刷新后重试".into());
    }
    Ok(unique)
}

fn require_live_shelf<'a>(
    state: &'a LibraryOrganization,
    shelf_id: &str,
) -> Result<&'a CustomShelfState, String> {
    if !valid_canonical_uuid(shelf_id) {
        return Err("无效的书架 ID".into());
    }
    match state.shelves.get(shelf_id) {
        None => Err("自定义书架不存在".into()),
        Some(shelf) if shelf.deleted.is_some() => Err("自定义书架已删除".into()),
        Some(shelf) => Ok(shelf),
    }
}

fn require_live_folder<'a>(
    folders: &'a FolderMap,
    folder_id: &str,
    missing: &str,
    deleted: &str,
) -> Result<&'a FolderState, String> {
    if !valid_canonical_uuid(folder_id) {
        return Err("无效的文件夹 ID".into());
    }
    match folders.get(folder_id) {
        Some(folder) if folder.deleted.is_none() => Ok(folder),
        Some(_) => Err(deleted.into()),
        None => Err(missing.into()),
    }
}

fn assert_no_stored_cycle(
    folders: &FolderMap,
    folder_id: &str,
    parent_id: &str,
) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    let mut current = Some(parent_id.to_string());
    while let Some(id) = current {
        if id == folder_id {
            return Err("文件夹层级不能形成环".into());
        }
        if !seen.insert(id.clone()) {
            return Err("文件夹层级存在循环".into());
        }
        let Some(folder) = folders.get(&id) else {
            break;
        };
        current = parent_value(folder).map(str::to_string);
    }
    Ok(())
}

/// Validate a local create/move target: no raw cycle, and every affected live
/// folder stays within five unclamped levels. Returns the candidate projection
/// so callers checking unique sibling names avoid projecting twice.
fn assert_folder_placement(
    folders: &FolderMap,
    folder_id: &str,
    parent_id: Option<&str>,
    creating: bool,
) -> Result<FolderTreeProjection, String> {
    let dummy_stamp = Stamp {
        counter: 1,
        device_id: "00000000-0000-4000-8000-000000000000".into(),
    };
    let mut candidate = folders.clone();
    if creating {
        candidate.insert(
            folder_id.to_string(),
            FolderState {
                name: Register {
                    value: "待校验".into(),
                    stamp: dummy_stamp.clone(),
                },
                parent_id: Some(Register {
                    value: parent_id.map(str::to_string),
                    stamp: dummy_stamp,
                }),
                deleted: None,
            },
        );
    } else {
        let folder = candidate
            .get_mut(folder_id)
            .ok_or_else(|| "文件夹不存在".to_string())?;
        folder.parent_id = Some(Register {
            value: parent_id.map(str::to_string),
            stamp: dummy_stamp,
        });
    }
    if let Some(parent) = parent_id {
        assert_no_stored_cycle(folders, folder_id, parent)?;
    }
    let projection = project_folders(&candidate);
    let affected = if creating {
        BTreeSet::from([folder_id.to_string()])
    } else {
        stored_subtree_ids(folders, folder_id)
    };
    for id in affected {
        let Some(folder) = candidate.get(&id) else {
            continue;
        };
        if folder.deleted.is_some() {
            continue;
        }
        match projection.unclamped_depth_by_id.get(&id) {
            Some(depth) if *depth <= MAX_FOLDER_DEPTH => {}
            _ => return Err(format!("文件夹层级不能超过 {MAX_FOLDER_DEPTH} 层")),
        }
    }
    Ok(projection)
}

/// Only shelf-scoped commands enforce unique names. On rename, compare
/// effective siblings (the stored parent may have been deleted remotely).
fn check_unique_sibling_name(
    tree: &FolderTreeProjection,
    folders: &FolderMap,
    id: &str,
    new_parent: Option<&Option<String>>,
    name: &str,
) -> Result<(), String> {
    let parent = match new_parent {
        Some(parent) => parent,
        None => tree
            .parent_by_id
            .get(id)
            .ok_or_else(|| "文件夹不存在".to_string())?,
    };
    if tree.children_by_parent.get(parent).is_some_and(|children| {
        children.iter().any(|other| {
            other != id
                && folders
                    .get(other)
                    .is_some_and(|folder| folder.name.value == name)
        })
    }) {
        return Err("已存在同名文件夹".to_string());
    }
    Ok(())
}

fn plan_command(
    state: &LibraryOrganization,
    command: &OrganizationCommand,
    known_content_hashes: &HashSet<String>,
) -> Result<Vec<Mutation>, String> {
    let mut mutations = Vec::new();
    let shelf_id = command.folder_shelf_id();
    let folders = match shelf_id {
        None => &state.folders,
        Some(id) => &require_live_shelf(state, id)?.folders,
    };
    match command {
        OrganizationCommand::CreateFolder {
            folder_id,
            name,
            parent_id,
            ..
        } => {
            if !valid_canonical_uuid(folder_id) {
                return Err("无效的文件夹 ID".into());
            }
            // A tombstoned UUID counts as used; creating again would revive it.
            if folders.contains_key(folder_id) {
                return Err("该文件夹 ID 已被使用".into());
            }
            if let Some(parent) = parent_id {
                require_live_folder(folders, parent, "父文件夹不存在", "父文件夹已解散")?;
            }
            let tree = assert_folder_placement(folders, folder_id, parent_id.as_deref(), true)?;
            let name = normalize_folder_name(name)?;
            if shelf_id.is_some() {
                check_unique_sibling_name(&tree, folders, folder_id, Some(parent_id), &name)?;
            }
            mutations.push(Mutation::PutFolder {
                folder_id: folder_id.clone(),
                name,
                parent_id: parent_id.clone(),
            });
        }
        OrganizationCommand::MoveFolder {
            folder_id,
            parent_id,
            ..
        } => {
            let folder = require_live_folder(folders, folder_id, "文件夹不存在", "文件夹已解散")?;
            if parent_id.as_deref() == Some(folder_id.as_str()) {
                return Err("文件夹不能移动到自身".into());
            }
            if let Some(parent) = parent_id {
                require_live_folder(folders, parent, "目标文件夹不存在", "目标文件夹已解散")?;
            }
            let tree = assert_folder_placement(folders, folder_id, parent_id.as_deref(), false)?;
            if shelf_id.is_some() {
                check_unique_sibling_name(
                    &tree,
                    folders,
                    folder_id,
                    Some(parent_id),
                    &folder.name.value,
                )?;
            }
            mutations.push(Mutation::SetFolderParent {
                folder_id: folder_id.clone(),
                parent_id: parent_id.clone(),
            });
        }
        OrganizationCommand::RenameFolder {
            folder_id, name, ..
        } => {
            require_live_folder(folders, folder_id, "文件夹不存在", "文件夹已解散")?;
            let name = normalize_folder_name(name)?;
            if shelf_id.is_some() {
                let tree = project_folders(folders);
                check_unique_sibling_name(&tree, folders, folder_id, None, &name)?;
            }
            mutations.push(Mutation::RenameFolder {
                folder_id: folder_id.clone(),
                name,
            });
        }
        OrganizationCommand::DeleteFolder { folder_id, .. } => {
            if !valid_canonical_uuid(folder_id) {
                return Err("无效的文件夹 ID".into());
            }
            match folders.get(folder_id) {
                Some(folder) if folder.deleted.is_some() => {
                    // Already deleted: no-op, no new event, book references stay.
                }
                Some(_) => mutations.push(Mutation::MarkFolderDeleted {
                    folder_id: folder_id.clone(),
                }),
                None => return Err("文件夹不存在".into()),
            }
        }
        OrganizationCommand::SetFavorite {
            content_hashes,
            value,
        } => {
            for content_hash in require_known_books(content_hashes, known_content_hashes)? {
                mutations.push(Mutation::SetFavorite {
                    content_hash,
                    value: *value,
                });
            }
        }
        OrganizationCommand::MoveBooks {
            content_hashes,
            folder_id,
            ..
        } => {
            let content_hashes = require_known_books(content_hashes, known_content_hashes)?;
            // An empty batch is a no-op: it neither writes nor needs a target.
            if !content_hashes.is_empty() {
                if let Some(target) = folder_id {
                    require_live_folder(
                        folders,
                        target,
                        "文件夹不存在",
                        "文件夹已解散，无法移入",
                    )?;
                }
                for content_hash in content_hashes {
                    mutations.push(Mutation::SetFolder {
                        content_hash,
                        folder_id: folder_id.clone(),
                    });
                }
            }
        }
        OrganizationCommand::UpsertCustomShelf {
            shelf_id,
            name,
            kind,
            rule,
            book_hashes,
            created_at_ms,
        } => {
            if !valid_canonical_uuid(shelf_id) {
                return Err("无效的书架 ID".into());
            }
            let normalized_name = normalize_custom_shelf_name(name)?;
            let existing = state.shelves.get(shelf_id);
            if let Some(shelf) = existing {
                if shelf.deleted.is_some() {
                    return Err("自定义书架已删除".into());
                }
            } else if live_custom_shelf_count(&state.shelves) >= MAX_CUSTOM_SHELVES {
                return Err(format!("自定义书架最多创建 {MAX_CUSTOM_SHELVES} 个"));
            } else if state.shelves.len() >= MAX_STORED_CUSTOM_SHELVES {
                return Err(format!("自定义书架记录数量不能超过 {MAX_STORED_CUSTOM_SHELVES} 个"));
            }
            let normalized_rule = match kind {
                CustomShelfKind::Smart => Some(normalize_smart_shelf_rule(
                    rule.as_ref().unwrap_or(&SmartShelfRule::default()),
                )),
                CustomShelfKind::Manual => None,
            };
            let mut set_books = Vec::new();
            if *kind == CustomShelfKind::Manual {
                if let Some(raw_hashes) = book_hashes {
                    let current_books = existing.map(|s| &s.books);
                    let existing_key_count = current_books.map_or(0, BTreeMap::len);
                    let mut added_key_count = 0usize;
                    let mut desired = HashSet::new();
                    let mut ordered = Vec::new();
                    for hash in raw_hashes {
                        if !crate::linked_library::valid_content_hash(hash) {
                            continue;
                        }
                        if !known_content_hashes.contains(hash) {
                            continue;
                        }
                        if desired.insert(hash.clone()) {
                            let already_stored = current_books
                                .is_some_and(|books| books.contains_key(hash));
                            if !already_stored {
                                added_key_count += 1;
                                if existing_key_count + added_key_count > MAX_CUSTOM_SHELF_BOOKS {
                                    return Err(format!(
                                        "自定义书架书籍记录不能超过 {MAX_CUSTOM_SHELF_BOOKS} 条"
                                    ));
                                }
                            }
                            ordered.push(hash.clone());
                        }
                    }
                    for hash in ordered {
                        let already = current_books
                            .and_then(|books| books.get(&hash))
                            .is_some_and(|reg| reg.value);
                        if !already {
                            set_books.push((hash, true));
                        }
                    }
                    if let Some(books) = current_books {
                        for (hash, reg) in books {
                            if reg.value && !desired.contains(hash) {
                                set_books.push((hash.clone(), false));
                            }
                        }
                    }
                }
            }
            let created = existing
                .map(|shelf| shelf.created_at_ms)
                .unwrap_or_else(|| created_at_ms.unwrap_or(0).min(MAX_SAFE_COUNTER));
            let unchanged = existing.is_some_and(|shelf| {
                shelf.name.value == normalized_name
                    && shelf.kind.value == *kind
                    && (*kind != CustomShelfKind::Smart
                        || shelf.rule.as_ref().map(|r| &r.value) == normalized_rule.as_ref())
                    && set_books.is_empty()
            });
            if !unchanged {
                mutations.push(Mutation::UpsertCustomShelf {
                    shelf_id: shelf_id.clone(),
                    name: normalized_name,
                    kind: *kind,
                    rule: normalized_rule,
                    set_books,
                    created_at_ms: created,
                });
            }
        }
        OrganizationCommand::SetCustomShelfBooks {
            shelf_id,
            content_hashes,
            member,
        } => {
            let shelf = require_live_shelf(state, shelf_id)?;
            if shelf.kind.value != CustomShelfKind::Manual {
                return Err("智能书架不支持手动增删书籍".into());
            }
            let hashes = if *member {
                require_known_books(content_hashes, known_content_hashes)?
            } else {
                dedupe_hashes(content_hashes)?.unwrap_or_default()
            };
            let existing_key_count = shelf.books.len();
            let mut added_key_count = 0usize;
            for content_hash in hashes {
                let current = shelf.books.get(&content_hash).is_some_and(|reg| reg.value);
                if current != *member {
                    if !shelf.books.contains_key(&content_hash) {
                        added_key_count += 1;
                        if existing_key_count + added_key_count > MAX_CUSTOM_SHELF_BOOKS {
                            return Err(format!(
                                "自定义书架书籍记录不能超过 {MAX_CUSTOM_SHELF_BOOKS} 条"
                            ));
                        }
                    }
                    mutations.push(Mutation::SetCustomShelfBook {
                        shelf_id: shelf_id.clone(),
                        content_hash,
                        member: *member,
                    });
                }
            }
        }
        OrganizationCommand::DeleteCustomShelf { shelf_id } => {
            if !valid_canonical_uuid(shelf_id) {
                return Err("无效的书架 ID".into());
            }
            match state.shelves.get(shelf_id) {
                Some(shelf) if shelf.deleted.is_some() => {}
                Some(_) => mutations.push(Mutation::MarkCustomShelfDeleted {
                    shelf_id: shelf_id.clone(),
                }),
                None => return Err("自定义书架不存在".into()),
            }
        }
    }
    Ok(mutations)
}

/// Reduces one local command against the latest envelope.  Every write in a
/// batch shares one stamp, and a rejected batch returns the input unchanged.
/// The returned envelope is identical to `envelope` when nothing was written.
pub fn apply_command(
    envelope: &OrganizationEnvelope,
    command: &OrganizationCommand,
    known_content_hashes: &HashSet<String>,
) -> Result<OrganizationEnvelope, String> {
    let mutations = plan_command(&envelope.state, command, known_content_hashes)?;
    if mutations.is_empty() {
        return Ok(envelope.clone());
    }
    let stamp = next_stamp(envelope)?;
    let mut state = envelope.state.clone();
    let shelf_id = command.folder_shelf_id();
    for mutation in mutations {
        match mutation {
            Mutation::PutFolder {
                folder_id,
                name,
                parent_id,
            } => {
                folder_map_mut(&mut state, shelf_id)?.insert(
                    folder_id,
                    FolderState {
                        name: Register {
                            value: name,
                            stamp: stamp.clone(),
                        },
                        parent_id: Some(Register {
                            // Root is an explicit stamped null.
                            value: parent_id,
                            stamp: stamp.clone(),
                        }),
                        deleted: None,
                    },
                );
            }
            Mutation::RenameFolder { folder_id, name } => {
                if let Some(folder) = folder_map_mut(&mut state, shelf_id)?.get_mut(&folder_id) {
                    folder.name = Register {
                        value: name,
                        stamp: stamp.clone(),
                    };
                }
            }
            Mutation::SetFolderParent {
                folder_id,
                parent_id,
            } => {
                if let Some(folder) = folder_map_mut(&mut state, shelf_id)?.get_mut(&folder_id) {
                    folder.parent_id = Some(Register {
                        value: parent_id,
                        stamp: stamp.clone(),
                    });
                }
            }
            Mutation::MarkFolderDeleted { folder_id } => {
                if let Some(folder) = folder_map_mut(&mut state, shelf_id)?.get_mut(&folder_id) {
                    folder.deleted = Some(stamp.clone());
                }
            }
            Mutation::SetFavorite {
                content_hash,
                value,
            } => {
                state
                    .books
                    .entry(content_hash)
                    .or_insert_with(empty_book)
                    .favorite = Some(Register {
                    value,
                    stamp: stamp.clone(),
                });
            }
            Mutation::SetFolder {
                content_hash,
                folder_id,
            } => {
                let assignment = Register {
                    // `null` is an explicit register, never a removed field.
                    value: folder_id,
                    stamp: stamp.clone(),
                };
                if let Some(id) = shelf_id {
                    state
                        .shelves
                        .get_mut(id)
                        .ok_or_else(|| "自定义书架不存在".to_string())?
                        .book_folders
                        .insert(content_hash, assignment);
                } else {
                    state
                        .books
                        .entry(content_hash)
                        .or_insert_with(empty_book)
                        .folder_id = Some(assignment);
                }
            }
            Mutation::UpsertCustomShelf {
                shelf_id,
                name,
                kind,
                rule,
                set_books,
                created_at_ms,
            } => {
                let entry = state
                    .shelves
                    .entry(shelf_id)
                    .or_insert_with(|| CustomShelfState {
                        name: Register {
                            value: name.clone(),
                            stamp: stamp.clone(),
                        },
                        kind: Register {
                            value: kind,
                            stamp: stamp.clone(),
                        },
                        rule: None,
                        books: BTreeMap::new(),
                        folders: BTreeMap::new(),
                        book_folders: BTreeMap::new(),
                        created_at_ms,
                        deleted: None,
                    });
                if entry.name.value != name {
                    entry.name = Register {
                        value: name,
                        stamp: stamp.clone(),
                    };
                }
                if entry.kind.value != kind {
                    entry.kind = Register {
                        value: kind,
                        stamp: stamp.clone(),
                    };
                }
                if let Some(next_rule) = rule {
                    if entry.rule.as_ref().map(|r| &r.value) != Some(&next_rule) {
                        entry.rule = Some(Register {
                            value: next_rule,
                            stamp: stamp.clone(),
                        });
                    }
                }
                for (book_hash, member) in set_books {
                    entry.books.insert(
                        book_hash,
                        Register {
                            value: member,
                            stamp: stamp.clone(),
                        },
                    );
                }
            }
            Mutation::SetCustomShelfBook {
                shelf_id,
                content_hash,
                member,
            } => {
                if let Some(shelf) = state.shelves.get_mut(&shelf_id) {
                    shelf.books.insert(
                        content_hash,
                        Register {
                            value: member,
                            stamp: stamp.clone(),
                        },
                    );
                }
            }
            Mutation::MarkCustomShelfDeleted { shelf_id } => {
                if let Some(shelf) = state.shelves.get_mut(&shelf_id) {
                    shelf.deleted = Some(stamp.clone());
                }
            }
        }
    }
    state.schema_version = ORGANIZATION_SCHEMA_VERSION;
    Ok(OrganizationEnvelope {
        device_id: envelope.device_id.clone(),
        counter: stamp.counter,
        state,
    })
}

fn folder_map_mut<'a>(
    state: &'a mut LibraryOrganization,
    shelf_id: Option<&str>,
) -> Result<&'a mut FolderMap, String> {
    match shelf_id {
        None => Ok(&mut state.folders),
        Some(id) => state
            .shelves
            .get_mut(id)
            .map(|shelf| &mut shelf.folders)
            .ok_or_else(|| "自定义书架不存在".to_string()),
    }
}

fn empty_book() -> BookOrganization {
    BookOrganization {
        favorite: None,
        folder_id: None,
    }
}
