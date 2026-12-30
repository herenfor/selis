//! Portable favorites / nested folder organization.
//!
//! This module is pure data plus merge, clock and command reduction: it has no
//! Tauri or filesystem dependency so the same rules can be reused by another
//! front end later.  `linked_library` owns the `library-organization.json`
//! envelope file and the write mutex; it only calls in here with inputs that
//! already came from the IPC boundary or from that file.
//!
//! A book's identity is the full EPUB content SHA-256 and each book has at most
//! one folder register per namespace (main library or custom shelf). Favorites
//! and manual shelf membership are independent of these placements. Folders
//! form a tree through a stamped `parentId` register (max five levels).  Folder
//! deletion is a permanent tombstone: raw book/folder references are kept and
//! the view projection lifts children/books to the nearest live ancestor.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::BTreeMap;

mod commands;
mod shelves;
mod tree;

pub use commands::{apply_command, OrganizationCommand};
pub use shelves::{
    normalize_custom_shelf_name, normalize_smart_shelf_rule, CustomShelfKind, CustomShelfState,
    SmartShelfRule, MAX_CUSTOM_SHELVES, MAX_CUSTOM_SHELF_BOOKS,
};
#[cfg_attr(not(test), allow(unused_imports))]
pub use tree::{
    effective_folder_ancestors, effective_folder_children, effective_folder_depth,
    effective_folder_descendants, effective_folder_id, effective_folder_parent,
    folder_stored_lineage, is_favorite, project_folder_tree, FolderTreeProjection,
};

#[cfg(test)]
use tree::{parent_value, project_folders};

/// JS `Number.MAX_SAFE_INTEGER`; the logical clock must stay in this range.
pub const MAX_SAFE_COUNTER: u64 = 9_007_199_254_740_991;
pub const MAX_FOLDER_NAME_CODE_POINTS: usize = 40;
pub const ORGANIZATION_SCHEMA_VERSION: u8 = 4;
pub const ORGANIZATION_V3_SCHEMA_VERSION: u8 = 3;
pub const ORGANIZATION_V2_SCHEMA_VERSION: u8 = 2;
pub const ORGANIZATION_LEGACY_SCHEMA_VERSION: u8 = 1;
pub const MAX_FOLDER_DEPTH: usize = 5;

const CLOCK_EXHAUSTED: &str = "本机逻辑时钟已达上限，无法继续保存收藏与文件夹";

/// 字段必须出现：缺字段直接报错；字段存在时按自身类型解码，所以 `Option<T>`
/// 仍能表示“明确为空”。
fn deserialize_required<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer)
}

/// 字段可以缺省（得到 `None`），但只要出现就必须解码成对应对象；显式 `null`
/// 不算缺省，否则损坏文件会被悄悄当成“没有这个字段”。
fn deserialize_present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

fn deserialize_present_map<'de, D, K, V>(deserializer: D) -> Result<BTreeMap<K, V>, D::Error>
where
    D: serde::Deserializer<'de>,
    K: Ord + Deserialize<'de>,
    V: Deserialize<'de>,
{
    BTreeMap::<K, V>::deserialize(deserializer)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stamp {
    pub counter: u64,
    /// Lowercase canonical UUID of the device that produced this event.
    pub device_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    bound(deserialize = "T: serde::Deserialize<'de>")
)]
pub struct Register<T> {
    /// 必须出现；`T = Option<String>` 时 `null` 表示“明确移出到未归类”。
    #[serde(deserialize_with = "deserialize_required")]
    pub value: T,
    pub stamp: Stamp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderState {
    pub name: Register<String>,
    /// Parent relationship.  Missing means historical single-level data (root);
    /// new root events are an explicit `value: null`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present"
    )]
    pub parent_id: Option<Register<Option<String>>>,
    /// Permanent deletion marker; the same UUID can never be revived.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present"
    )]
    pub deleted: Option<Stamp>,
}

type FolderMap = BTreeMap<String, FolderState>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookOrganization {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present"
    )]
    pub favorite: Option<Register<bool>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present"
    )]
    pub folder_id: Option<Register<Option<String>>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryOrganization {
    pub schema_version: u8,
    pub folders: BTreeMap<String, FolderState>,
    pub books: BTreeMap<String, BookOrganization>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "deserialize_present_map"
    )]
    pub shelves: BTreeMap<String, CustomShelfState>,
}

impl LibraryOrganization {
    /// True when any custom shelf carries schema-v4 nested folder trees or book placements.
    pub fn has_custom_shelf_folders(&self) -> bool {
        self.shelves
            .values()
            .any(|shelf| !shelf.folders.is_empty() || !shelf.book_folders.is_empty())
    }

    /// Prune book data from local storage/cache, not folder events or tombstones.
    /// The result includes changes confined to a shelf (no main book entry).
    pub(crate) fn retain_books(&mut self, keep: impl Fn(&str) -> bool) -> bool {
        let before = self.books.len();
        self.books.retain(|hash, _| keep(hash));
        let mut changed = self.books.len() != before;
        for shelf in self.shelves.values_mut() {
            changed |= shelf.retain_books(&keep);
        }
        changed
    }
}

/// Device-local envelope.  Only `state` is portable; the clock identity never
/// travels to another device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationEnvelope {
    pub device_id: String,
    pub counter: u64,
    pub state: LibraryOrganization,
}

pub fn empty_organization() -> LibraryOrganization {
    LibraryOrganization {
        schema_version: ORGANIZATION_SCHEMA_VERSION,
        folders: BTreeMap::new(),
        books: BTreeMap::new(),
        shelves: BTreeMap::new(),
    }
}

/// ECMAScript `String.prototype.trim` whitespace.  Rust `char::is_whitespace`
/// additionally trims U+0085 and does not trim U+FEFF, so the set is explicit.
fn is_js_trim_whitespace(character: char) -> bool {
    matches!(
        character,
        '\u{0009}'..='\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

pub fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_trim_whitespace)
}

/// Number of Unicode scalar values, matching TS `[...value].length` /
/// `Array.from(value).length` rather than UTF-16 `string.length`.  The front end
/// must not use `value.length` for the 1–40 limit.
pub fn code_point_count(value: &str) -> usize {
    value.chars().count()
}

/// `8-4-4-4-12` lowercase hexadecimal.  Identity is never derived from a name.
pub fn valid_canonical_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    bytes.iter().enumerate().all(|(index, byte)| {
        if matches!(index, 8 | 13 | 18 | 23) {
            *byte == b'-'
        } else {
            byte.is_ascii_digit() || (b'a'..=b'f').contains(byte)
        }
    })
}

fn valid_stamp(stamp: &Stamp) -> bool {
    stamp.counter >= 1
        && stamp.counter <= MAX_SAFE_COUNTER
        && valid_canonical_uuid(&stamp.device_id)
}

/// Stored and incoming names must already be trimmed: a value that carries a
/// stamp is never silently rewritten, otherwise two devices would persist
/// different content for one event.
fn valid_folder_name(name: &str) -> bool {
    js_trim(name) == name && (1..=MAX_FOLDER_NAME_CODE_POINTS).contains(&code_point_count(name))
}

/// Local creation/rename trims first and then stamps the trimmed value.
pub fn normalize_folder_name(raw: &str) -> Result<String, String> {
    let trimmed = js_trim(raw);
    let count = code_point_count(trimmed);
    if count == 0 || count > MAX_FOLDER_NAME_CODE_POINTS {
        return Err(format!(
            "invalid-folder-name: 文件夹名称需为 1-{MAX_FOLDER_NAME_CODE_POINTS} 个字符"
        ));
    }
    Ok(trimmed.to_string())
}

/// `(counter, deviceId ASCII)` maximum; the clock orders events only.
pub fn compare_stamp(a: &Stamp, b: &Stamp) -> Ordering {
    a.counter
        .cmp(&b.counter)
        .then_with(|| a.device_id.as_bytes().cmp(b.device_id.as_bytes()))
}

fn merge_register<T: Clone>(
    a: Option<&Register<T>>,
    b: Option<&Register<T>>,
    compare_value: impl FnOnce(&T, &T) -> Ordering,
) -> Option<Register<T>> {
    match (a, b) {
        (None, None) => None,
        (Some(left), None) => Some(left.clone()),
        (None, Some(right)) => Some(right.clone()),
        (Some(left), Some(right)) => Some(winning_register(left, right, compare_value)),
    }
}

fn winning_register<T: Clone>(
    left: &Register<T>,
    right: &Register<T>,
    compare_value: impl FnOnce(&T, &T) -> Ordering,
) -> Register<T> {
    // A restored device may reuse a stamp. Break ties by the register value.
    match compare_stamp(&left.stamp, &right.stamp)
        .then_with(|| compare_value(&left.value, &right.value))
    {
        Ordering::Equal | Ordering::Greater => left.clone(),
        Ordering::Less => right.clone(),
    }
}

fn merge_deletion(a: Option<&Stamp>, b: Option<&Stamp>) -> Option<Stamp> {
    match (a, b) {
        (None, None) => None,
        (Some(stamp), None) | (None, Some(stamp)) => Some(stamp.clone()),
        (Some(left), Some(right)) => Some(if compare_stamp(left, right) == Ordering::Less {
            right.clone()
        } else {
            left.clone()
        }),
    }
}

fn merge_folder(a: &FolderState, b: &FolderState) -> FolderState {
    FolderState {
        // Match JavaScript string ordering (UTF-16 code units).
        name: winning_register(&a.name, &b.name, |a, b| a.encode_utf16().cmp(b.encode_utf16())),
        parent_id: merge_register(a.parent_id.as_ref(), b.parent_id.as_ref(), Ord::cmp),
        deleted: merge_deletion(a.deleted.as_ref(), b.deleted.as_ref()),
    }
}

fn merge_book(a: &BookOrganization, b: &BookOrganization) -> BookOrganization {
    BookOrganization {
        favorite: merge_register(a.favorite.as_ref(), b.favorite.as_ref(), Ord::cmp),
        folder_id: merge_register(a.folder_id.as_ref(), b.folder_id.as_ref(), Ord::cmp),
    }
}

fn merge_map<T, F>(
    a: &BTreeMap<String, T>,
    b: &BTreeMap<String, T>,
    merge: F,
) -> BTreeMap<String, T>
where
    T: Clone,
    F: Fn(&T, &T) -> T,
{
    // BTreeMap keeps keys sorted, matching the TS reference and stable fixtures.
    let mut merged = a.clone();
    for (key, right) in b {
        match merged.remove(key) {
            Some(left) => {
                merged.insert(key.clone(), merge(&left, right));
            }
            None => {
                merged.insert(key.clone(), right.clone());
            }
        }
    }
    merged
}

/// Commutative, associative and idempotent over valid event sets; inputs are
/// never mutated.
pub fn merge_organization(
    a: &LibraryOrganization,
    b: &LibraryOrganization,
) -> Result<LibraryOrganization, String> {
    let shelves = merge_map(&a.shelves, &b.shelves, shelves::merge_custom_shelf_state);
    if shelves.len() > shelves::MAX_STORED_CUSTOM_SHELVES {
        return Err("自定义书架数量超出安全上限".into());
    }
    for shelf in shelves.values() {
        if shelf.books.len() > MAX_CUSTOM_SHELF_BOOKS {
            return Err(format!(
                "自定义书架书籍记录不能超过 {MAX_CUSTOM_SHELF_BOOKS} 条"
            ));
        }
    }
    Ok(LibraryOrganization {
        schema_version: ORGANIZATION_SCHEMA_VERSION,
        folders: merge_map(&a.folders, &b.folders, merge_folder),
        books: merge_map(&a.books, &b.books, merge_book),
        shelves,
    })
}

fn max_folder_counter(folders: &FolderMap) -> u64 {
    folders
        .values()
        .map(|folder| {
            folder
                .name
                .stamp
                .counter
                .max(folder.parent_id.as_ref().map_or(0, |reg| reg.stamp.counter))
                .max(folder.deleted.as_ref().map_or(0, |stamp| stamp.counter))
        })
        .max()
        .unwrap_or(0)
}

pub fn max_observed_counter(state: &LibraryOrganization) -> u64 {
    let mut maximum = max_folder_counter(&state.folders);
    let mut observe = |stamp: Option<&Stamp>| {
        if let Some(stamp) = stamp {
            maximum = maximum.max(stamp.counter);
        }
    };
    for book in state.books.values() {
        observe(book.favorite.as_ref().map(|register| &register.stamp));
        observe(book.folder_id.as_ref().map(|register| &register.stamp));
    }
    maximum.max(shelves::max_shelf_counter(&state.shelves))
}

/// Must run while holding the library write lock, against the latest envelope.
pub fn next_stamp(envelope: &OrganizationEnvelope) -> Result<Stamp, String> {
    let counter = envelope
        .counter
        .max(max_observed_counter(&envelope.state))
        .checked_add(1)
        .filter(|counter| *counter <= MAX_SAFE_COUNTER)
        .ok_or_else(|| CLOCK_EXHAUSTED.to_string())?;
    Ok(Stamp {
        counter,
        device_id: envelope.device_id.clone(),
    })
}

/// Import makes no new event and never takes over the remote `deviceId`.
pub fn merge_into_envelope(
    local: &OrganizationEnvelope,
    incoming: &LibraryOrganization,
) -> Result<OrganizationEnvelope, String> {
    let state = merge_organization(&local.state, incoming)?;
    Ok(OrganizationEnvelope {
        device_id: local.device_id.clone(),
        counter: local
            .counter
            .max(max_observed_counter(&local.state))
            .max(max_observed_counter(incoming)),
        state,
    })
}

/// Boundary validation for data read from the organization file or received as
/// an archive merge input.
pub fn validate_organization(state: &LibraryOrganization) -> Result<(), String> {
    if !matches!(
        state.schema_version,
        ORGANIZATION_LEGACY_SCHEMA_VERSION
            | ORGANIZATION_V2_SCHEMA_VERSION
            | ORGANIZATION_V3_SCHEMA_VERSION
            | ORGANIZATION_SCHEMA_VERSION
    ) {
        return Err(format!(
            "收藏与文件夹数据版本不受支持：{}",
            state.schema_version
        ));
    }
    let legacy = state.schema_version == ORGANIZATION_LEGACY_SCHEMA_VERSION;
    let allow_shelves = state.schema_version >= ORGANIZATION_V3_SCHEMA_VERSION;
    let allow_shelf_folders = state.schema_version >= ORGANIZATION_SCHEMA_VERSION;
    validate_folders(&state.folders, legacy)?;
    for (content_hash, book) in &state.books {
        if !crate::linked_library::valid_content_hash(content_hash) {
            return Err("收藏与文件夹数据含有无效的书籍内容指纹".into());
        }
        if let Some(register) = &book.favorite {
            if !valid_stamp(&register.stamp) {
                return Err("收藏与文件夹数据含有无效的逻辑时钟".into());
            }
        }
        if let Some(register) = &book.folder_id {
            validate_folder_reference(register)?;
        }
    }
    shelves::validate_custom_shelves(&state.shelves, allow_shelves, allow_shelf_folders)
}

fn validate_folders(folders: &FolderMap, legacy: bool) -> Result<(), String> {
    for (folder_id, folder) in folders {
        if !valid_canonical_uuid(folder_id) {
            return Err("收藏与文件夹数据含有无效的文件夹 ID".into());
        }
        if !valid_folder_name(&folder.name.value) {
            return Err("收藏与文件夹数据含有无效的文件夹名称".into());
        }
        if !valid_stamp(&folder.name.stamp) {
            return Err("收藏与文件夹数据含有无效的逻辑时钟".into());
        }
        if legacy && folder.parent_id.is_some() {
            return Err("版本 1 的文件夹不能包含 parentId".into());
        }
        if let Some(register) = &folder.parent_id {
            validate_folder_reference(register)?;
        }
        if let Some(deleted) = &folder.deleted {
            if !valid_stamp(deleted) {
                return Err("收藏与文件夹数据含有无效的删除标记".into());
            }
        }
    }
    Ok(())
}

fn validate_folder_reference(register: &Register<Option<String>>) -> Result<(), String> {
    if !valid_stamp(&register.stamp) {
        return Err("收藏与文件夹数据含有无效的逻辑时钟".into());
    }
    if register
        .value
        .as_ref()
        .is_some_and(|id| !valid_canonical_uuid(id))
    {
        return Err("收藏与文件夹数据含有无效的文件夹 ID".into());
    }
    Ok(())
}

/// Validate then upgrade the in-memory shape without inventing parent events.
/// Legacy folders stay parentless (effective root); the next local write emits
/// a stamped parent register.
pub fn normalize_organization(mut state: LibraryOrganization) -> Result<LibraryOrganization, String> {
    validate_organization(&state)?;
    state.schema_version = ORGANIZATION_SCHEMA_VERSION;
    Ok(state)
}

pub fn validate_envelope(envelope: &OrganizationEnvelope) -> Result<(), String> {
    if !valid_canonical_uuid(&envelope.device_id) {
        return Err("收藏与文件夹数据含有无效的本机设备 ID".into());
    }
    if envelope.counter > MAX_SAFE_COUNTER {
        return Err("收藏与文件夹数据的逻辑时钟超出范围".into());
    }
    validate_organization(&envelope.state)
}

#[cfg(test)]
mod tests;
