//! Deterministic folder tree projection and lineage queries shared with TS.
//!
//! Missing or deleted ancestors are skipped; live cycles are broken at the
//! lexicographically smallest UUID in each cycle.  A node beyond five levels is
//! attached to its fourth-level ancestor so the node itself occupies a real
//! fifth-level slot; reported parent/depth/ancestors stay structurally
//! consistent.  Raw registers are never rewritten.

use std::collections::{BTreeMap, BTreeSet};

use super::{FolderMap, FolderState, LibraryOrganization, MAX_FOLDER_DEPTH};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderTreeProjection {
    pub parent_by_id: BTreeMap<String, Option<String>>,
    pub depth_by_id: BTreeMap<String, usize>,
    pub unclamped_depth_by_id: BTreeMap<String, usize>,
    pub children_by_parent: BTreeMap<Option<String>, Vec<String>>,
}

pub(super) fn parent_value(folder: &FolderState) -> Option<&str> {
    folder
        .parent_id
        .as_ref()
        .and_then(|register| register.value.as_deref())
}

pub(super) fn live_ancestor_of(folders: &FolderMap, start: &str) -> Option<String> {
    let mut seen = BTreeSet::new();
    seen.insert(start.to_string());
    let mut current = folders.get(start).and_then(parent_value).map(str::to_string);
    while let Some(id) = current {
        if !seen.insert(id.clone()) {
            return (id == start).then_some(id);
        }
        let folder = folders.get(&id)?;
        if folder.deleted.is_none() {
            return Some(id);
        }
        current = parent_value(folder).map(str::to_string);
    }
    None
}

pub fn project_folder_tree(state: &LibraryOrganization) -> FolderTreeProjection {
    project_folders(&state.folders)
}

pub(super) fn project_folders(folders: &FolderMap) -> FolderTreeProjection {
    let mut live_ids: Vec<String> = folders
        .iter()
        .filter(|(_, folder)| folder.deleted.is_none())
        .map(|(id, _)| id.clone())
        .collect();
    live_ids.sort();
    let live: BTreeSet<&str> = live_ids.iter().map(String::as_str).collect();

    let next_live: BTreeMap<String, Option<String>> = live_ids
        .iter()
        .map(|id| (id.clone(), live_ancestor_of(folders, id)))
        .collect();

    // Break each functional-graph cycle at its smallest UUID.
    let mut cycle_roots = BTreeSet::new();
    let mut color: BTreeMap<String, u8> = BTreeMap::new();
    for start in &live_ids {
        if color.get(start).copied().unwrap_or(0) != 0 {
            continue;
        }
        let mut path: Vec<String> = Vec::new();
        let mut position: BTreeMap<String, usize> = BTreeMap::new();
        let mut cursor = Some(start.clone());
        while let Some(id) = cursor.clone() {
            if !live.contains(id.as_str()) {
                break;
            }
            match color.get(&id).copied().unwrap_or(0) {
                2 => break,
                1 => {
                    if let Some(root) = position
                        .get(&id)
                        .and_then(|index| path.get(*index..))
                        .and_then(|slice| slice.iter().min())
                    {
                        cycle_roots.insert(root.clone());
                    }
                    break;
                }
                _ => {}
            }
            color.insert(id.clone(), 1);
            position.insert(id.clone(), path.len());
            path.push(id.clone());
            cursor = next_live.get(&id).cloned().flatten();
        }
        for id in path {
            color.insert(id, 2);
        }
    }

    let mut base_parent: BTreeMap<String, Option<String>> = BTreeMap::new();
    for id in &live_ids {
        let parent = if cycle_roots.contains(id) {
            None
        } else {
            next_live.get(id).cloned().flatten()
        };
        base_parent.insert(id.clone(), parent);
    }

    let mut base_depth: BTreeMap<String, usize> = BTreeMap::new();
    for id in &live_ids {
        if base_depth.contains_key(id) {
            continue;
        }
        let mut path = Vec::new();
        let mut cursor = Some(id.clone());
        while let Some(node) = cursor.clone() {
            if base_depth.contains_key(&node) {
                break;
            }
            path.push(node.clone());
            cursor = base_parent.get(&node).cloned().flatten();
        }
        let mut depth = cursor
            .as_ref()
            .and_then(|node| base_depth.get(node).copied())
            .unwrap_or(0);
        for node in path.iter().rev() {
            depth += 1;
            base_depth.insert(node.clone(), depth);
        }
    }

    let mut parent_by_id = BTreeMap::new();
    let mut depth_by_id = BTreeMap::new();
    for id in &live_ids {
        let depth = base_depth.get(id).copied().unwrap_or(1);
        if depth <= MAX_FOLDER_DEPTH {
            parent_by_id.insert(id.clone(), base_parent.get(id).cloned().flatten());
            depth_by_id.insert(id.clone(), depth);
        } else {
            // Attach to the fourth-level ancestor so this node itself is the
            // fifth level.  Merely changing the reported depth while keeping
            // the fifth-level ancestor as parent would leave a sixth level.
            let mut cursor = id.clone();
            while base_depth.get(&cursor).copied().unwrap_or(1) > MAX_FOLDER_DEPTH - 1 {
                let Some(parent) = base_parent.get(&cursor).and_then(|p| p.as_ref()) else {
                    break;
                };
                cursor = parent.clone();
            }
            parent_by_id.insert(id.clone(), Some(cursor));
            depth_by_id.insert(id.clone(), MAX_FOLDER_DEPTH);
        }
    }

    let mut children_by_parent: BTreeMap<Option<String>, Vec<String>> = BTreeMap::new();
    for id in &live_ids {
        let parent = parent_by_id.get(id).cloned().flatten();
        children_by_parent
            .entry(parent)
            .or_default()
            .push(id.clone());
    }
    for children in children_by_parent.values_mut() {
        children.sort();
    }

    FolderTreeProjection {
        parent_by_id,
        depth_by_id,
        unclamped_depth_by_id: base_depth,
        children_by_parent,
    }
}

/// View projection only: hidden/unknown folders lift to their nearest live
/// ancestor while the raw reference is preserved.
#[cfg_attr(not(test), allow(dead_code))]
pub fn effective_folder_id<'a>(
    state: &'a LibraryOrganization,
    content_hash: &str,
) -> Option<&'a str> {
    let folder_id = state
        .books
        .get(content_hash)?
        .folder_id
        .as_ref()?
        .value
        .as_deref()?;
    match state.folders.get(folder_id) {
        Some(folder) if folder.deleted.is_none() => {
            state.folders.get_key_value(folder_id).map(|(id, _)| id.as_str())
        }
        Some(_) => {
            let promoted = live_ancestor_of(&state.folders, folder_id)?;
            match state.folders.get(&promoted) {
                Some(folder) if folder.deleted.is_none() => state
                    .folders
                    .get_key_value(&promoted)
                    .map(|(id, _)| id.as_str()),
                _ => None,
            }
        }
        None => None,
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn effective_folder_parent(state: &LibraryOrganization, folder_id: &str) -> Option<String> {
    if state
        .folders
        .get(folder_id)
        .is_none_or(|folder| folder.deleted.is_some())
    {
        return None;
    }
    project_folder_tree(state)
        .parent_by_id
        .get(folder_id)
        .cloned()
        .flatten()
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn effective_folder_depth(state: &LibraryOrganization, folder_id: &str) -> Option<usize> {
    if state
        .folders
        .get(folder_id)
        .is_none_or(|folder| folder.deleted.is_some())
    {
        return None;
    }
    project_folder_tree(state).depth_by_id.get(folder_id).copied()
}

/// Root-first effective ancestors, excluding the folder itself.
#[cfg_attr(not(test), allow(dead_code))]
pub fn effective_folder_ancestors(state: &LibraryOrganization, folder_id: &str) -> Vec<String> {
    let projection = project_folder_tree(state);
    if !projection.depth_by_id.contains_key(folder_id) {
        return Vec::new();
    }
    let mut result = Vec::new();
    let mut current = projection.parent_by_id.get(folder_id).cloned().flatten();
    while let Some(id) = current {
        result.push(id.clone());
        current = projection.parent_by_id.get(&id).cloned().flatten();
    }
    result.reverse();
    result
}

/// Effective direct children, ASCII sorted; deleted folders never appear.
#[cfg_attr(not(test), allow(dead_code))]
pub fn effective_folder_children(
    state: &LibraryOrganization,
    parent_id: Option<&str>,
) -> Vec<String> {
    if let Some(id) = parent_id {
        if state
            .folders
            .get(id)
            .is_none_or(|folder| folder.deleted.is_some())
        {
            return Vec::new();
        }
    }
    let key = parent_id.map(str::to_string);
    project_folder_tree(state)
        .children_by_parent
        .get(&key)
        .cloned()
        .unwrap_or_default()
}

/// All effective descendants (not including the folder), ASCII sorted.
#[cfg_attr(not(test), allow(dead_code))]
pub fn effective_folder_descendants(state: &LibraryOrganization, folder_id: &str) -> Vec<String> {
    if effective_folder_depth(state, folder_id).is_none() {
        return Vec::new();
    }
    let mut result = BTreeSet::new();
    let mut pending = effective_folder_children(state, Some(folder_id));
    while let Some(id) = pending.pop() {
        if !result.insert(id.clone()) {
            continue;
        }
        pending.extend(effective_folder_children(state, Some(&id)));
    }
    result.into_iter().collect()
}

/// Stored lineage for export/import selection: [folder, parent, ...].  Deleted
/// ancestors are included because they are needed to preserve the placement.
#[cfg_attr(not(test), allow(dead_code))]
pub fn folder_stored_lineage(state: &LibraryOrganization, folder_id: &str) -> Vec<String> {
    stored_lineage(&state.folders, folder_id)
}

pub(super) fn stored_lineage(folders: &FolderMap, folder_id: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut seen = BTreeSet::new();
    let mut current = Some(folder_id.to_string());
    while let Some(id) = current {
        if !seen.insert(id.clone()) {
            break;
        }
        let Some(folder) = folders.get(&id) else {
            break;
        };
        result.push(id.clone());
        current = parent_value(folder).map(str::to_string);
    }
    result
}

pub(super) fn stored_subtree_ids(folders: &FolderMap, root: &str) -> BTreeSet<String> {
    let mut children: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (id, folder) in folders {
        if let Some(parent) = parent_value(folder) {
            children
                .entry(parent.to_string())
                .or_default()
                .push(id.clone());
        }
    }
    let mut result = BTreeSet::new();
    let mut pending = vec![root.to_string()];
    while let Some(id) = pending.pop() {
        if !result.insert(id.clone()) {
            continue;
        }
        if let Some(next) = children.get(&id) {
            pending.extend(next.iter().cloned());
        }
    }
    result
}

/// Same projection rule as `effective_folder_id`: a missing register means not
/// favorited, and the stored value is never rewritten here.
#[cfg_attr(not(test), allow(dead_code))]
pub fn is_favorite(state: &LibraryOrganization, content_hash: &str) -> bool {
    state
        .books
        .get(content_hash)
        .and_then(|book| book.favorite.as_ref())
        .map(|register| register.value)
        .unwrap_or(false)
}
