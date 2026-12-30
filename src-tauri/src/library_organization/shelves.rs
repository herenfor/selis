//! CRDT state, validation, merge, and command planning for custom & smart shelves.
//!
//! Each shelf is identified by a canonical lowercase UUID. Name, kind, and smart
//! filter rules are LWW registers stamped by `(counter, deviceId)`; manual shelf
//! membership uses per-book `Register<bool>` entries so concurrent additions and
//! removals across devices converge without overwriting each other. Deletion is a
//! permanent tombstone, matching folders.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashSet};

use super::tree::stored_lineage;
use super::{
    deserialize_present, is_js_trim_whitespace, max_folder_counter, merge_deletion, merge_folder,
    merge_map, merge_register, valid_canonical_uuid, valid_stamp, validate_folder_reference,
    validate_folders, winning_register, FolderState, Register, Stamp, MAX_SAFE_COUNTER,
};

pub const MAX_CUSTOM_SHELVES: usize = 64;
pub const MAX_STORED_CUSTOM_SHELVES: usize = 512;
pub const MAX_CUSTOM_SHELF_NAME_CODE_POINTS: usize = 16;
pub const MAX_CUSTOM_SHELF_BOOKS: usize = 5000;
pub const MAX_CUSTOM_SHELF_RULE_VALUES: usize = 200;
pub const MAX_CUSTOM_SHELF_RULE_QUERY_CODE_POINTS: usize = 80;

const READING_STATUSES: &[&str] = &["reading", "unread", "finished", "shelved"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CustomShelfKind {
    Manual,
    Smart,
}

impl CustomShelfKind {
    fn as_str(self) -> &'static str {
        match self {
            CustomShelfKind::Manual => "manual",
            CustomShelfKind::Smart => "smart",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SmartShelfRule {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub statuses: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorites_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub authors: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomShelfState {
    pub name: Register<String>,
    pub kind: Register<CustomShelfKind>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present"
    )]
    pub rule: Option<Register<SmartShelfRule>>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "super::deserialize_present_map"
    )]
    pub books: BTreeMap<String, Register<bool>>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "super::deserialize_present_map"
    )]
    pub folders: BTreeMap<String, FolderState>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "super::deserialize_present_map"
    )]
    pub book_folders: BTreeMap<String, Register<Option<String>>>,
    #[serde(default)]
    pub created_at_ms: u64,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present"
    )]
    pub deleted: Option<Stamp>,
}

impl CustomShelfState {
    /// Smart shelves can have placements without any membership registers.
    pub(crate) fn retain_books(&mut self, keep: impl Fn(&str) -> bool) -> bool {
        let before = self.books.len() + self.book_folders.len();
        self.books.retain(|hash, _| keep(hash));
        self.book_folders.retain(|hash, _| keep(hash));
        self.books.len() + self.book_folders.len() != before
    }

    pub(crate) fn assigned_folder_lineage(&self) -> BTreeSet<String> {
        self.book_folders
            .values()
            .filter_map(|reg| reg.value.as_deref())
            .flat_map(|id| stored_lineage(&self.folders, id))
            .collect()
    }
}

fn trim_js(value: &str) -> &str {
    value.trim_matches(is_js_trim_whitespace)
}

pub fn valid_custom_shelf_name(name: &str) -> bool {
    let count = name.chars().count();
    trim_js(name) == name && (1..=MAX_CUSTOM_SHELF_NAME_CODE_POINTS).contains(&count)
}

pub fn normalize_custom_shelf_name(raw: &str) -> Result<String, String> {
    let trimmed = trim_js(raw);
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_CUSTOM_SHELF_NAME_CODE_POINTS {
        return Err(format!(
            "invalid-shelf-name: 书架名称需为 1-{MAX_CUSTOM_SHELF_NAME_CODE_POINTS} 个字符"
        ));
    }
    Ok(trimmed.to_string())
}

fn clean_rule_strings(values: &[String], limit: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for value in values {
        let trimmed = trim_js(value);
        if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
            continue;
        }
        out.push(trimmed.to_string());
        if out.len() >= limit {
            break;
        }
    }
    out
}

pub fn normalize_smart_shelf_rule(rule: &SmartShelfRule) -> SmartShelfRule {
    let statuses = READING_STATUSES
        .iter()
        .filter(|status| rule.statuses.iter().any(|item| item == *status))
        .map(|status| (*status).to_string())
        .collect();
    let favorites_only = (rule.favorites_only == Some(true)).then_some(true);
    let tags = clean_rule_strings(&rule.tags, MAX_CUSTOM_SHELF_RULE_VALUES);
    let authors = clean_rule_strings(&rule.authors, MAX_CUSTOM_SHELF_RULE_VALUES);
    let languages = clean_rule_strings(&rule.languages, MAX_CUSTOM_SHELF_RULE_VALUES);
    let query = rule
        .query
        .as_deref()
        .map(trim_js)
        .filter(|q| !q.is_empty())
        .map(|q| {
            q.chars()
                .take(MAX_CUSTOM_SHELF_RULE_QUERY_CODE_POINTS)
                .collect::<String>()
        });
    SmartShelfRule {
        statuses,
        favorites_only,
        tags,
        authors,
        languages,
        query,
    }
}

fn validate_rule_strings(values: &[String], label: &str) -> Result<(), String> {
    if values.len() > MAX_CUSTOM_SHELF_RULE_VALUES {
        return Err(format!("自定义书架规则 {label} 数量超出上限"));
    }
    let mut seen = HashSet::with_capacity(values.len());
    for value in values {
        let trimmed = trim_js(value);
        if trimmed.is_empty() || trimmed != value {
            return Err(format!("自定义书架规则 {label} 包含无效项"));
        }
        if !seen.insert(value.as_str()) {
            return Err(format!("自定义书架规则 {label} 包含重复项"));
        }
    }
    Ok(())
}

pub(super) fn validate_smart_shelf_rule(rule: &SmartShelfRule) -> Result<(), String> {
    let mut seen_statuses = HashSet::new();
    for status in &rule.statuses {
        if !READING_STATUSES.contains(&status.as_str()) || !seen_statuses.insert(status.as_str()) {
            return Err("自定义书架规则包含无效或重复的阅读状态".into());
        }
    }
    if rule.favorites_only == Some(false) {
        return Err("自定义书架规则 favoritesOnly 不能为 false".into());
    }
    validate_rule_strings(&rule.tags, "tags")?;
    validate_rule_strings(&rule.authors, "authors")?;
    validate_rule_strings(&rule.languages, "languages")?;
    if let Some(query) = &rule.query {
        let trimmed = trim_js(query);
        if trimmed.is_empty()
            || trimmed != query
            || query.chars().count() > MAX_CUSTOM_SHELF_RULE_QUERY_CODE_POINTS
        {
            return Err("自定义书架规则 query 无效".into());
        }
    }
    Ok(())
}

pub(super) fn validate_custom_shelves(
    shelves: &BTreeMap<String, CustomShelfState>,
    allow_shelves: bool,
    allow_shelf_folders: bool,
) -> Result<(), String> {
    if !allow_shelves && !shelves.is_empty() {
        return Err("旧版本组织数据不能包含自定义书架".into());
    }
    if shelves.len() > MAX_STORED_CUSTOM_SHELVES {
        return Err("自定义书架数量超出安全上限".into());
    }
    for (shelf_id, shelf) in shelves {
        if !valid_canonical_uuid(shelf_id) {
            return Err("自定义书架含有无效的书架 ID".into());
        }
        if !valid_custom_shelf_name(&shelf.name.value) {
            return Err("自定义书架含有无效的名称".into());
        }
        if !valid_stamp(&shelf.name.stamp) || !valid_stamp(&shelf.kind.stamp) {
            return Err("自定义书架含有无效的逻辑时钟".into());
        }
        if let Some(rule_reg) = &shelf.rule {
            if !valid_stamp(&rule_reg.stamp) {
                return Err("自定义书架规则含有无效的逻辑时钟".into());
            }
            validate_smart_shelf_rule(&rule_reg.value)?;
        }
        if shelf.books.len() > MAX_CUSTOM_SHELF_BOOKS {
            return Err("自定义书架书籍数量超出上限".into());
        }
        for (book_hash, register) in &shelf.books {
            if !crate::linked_library::valid_content_hash(book_hash) {
                return Err("自定义书架含有无效的书籍内容指纹".into());
            }
            if !valid_stamp(&register.stamp) {
                return Err("自定义书架书籍成员含有无效的逻辑时钟".into());
            }
        }
        if !allow_shelf_folders && (!shelf.folders.is_empty() || !shelf.book_folders.is_empty()) {
            return Err("旧版本组织数据不能包含自定义书架文件夹".into());
        }
        validate_folders(&shelf.folders, false)?;
        for (hash, register) in &shelf.book_folders {
            if !crate::linked_library::valid_content_hash(hash) {
                return Err("自定义书架含有无效的书籍内容指纹".into());
            }
            validate_folder_reference(register)?;
        }
        if shelf.created_at_ms > MAX_SAFE_COUNTER {
            return Err("自定义书架创建时间超出范围".into());
        }
        if let Some(deleted) = &shelf.deleted {
            if !valid_stamp(deleted) {
                return Err("自定义书架含有无效的删除标记时钟".into());
            }
        }
    }
    Ok(())
}

fn compare_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn compare_rule(a: &SmartShelfRule, b: &SmartShelfRule) -> Ordering {
    let left = serde_json::to_string(a).unwrap_or_default();
    let right = serde_json::to_string(b).unwrap_or_default();
    compare_utf16(&left, &right)
}

fn merge_created_at(a: u64, b: u64) -> u64 {
    match (a, b) {
        (0, other) | (other, 0) => other,
        (left, right) => left.min(right),
    }
}

pub(super) fn merge_custom_shelf_state(
    a: &CustomShelfState,
    b: &CustomShelfState,
) -> CustomShelfState {
    CustomShelfState {
        name: winning_register(&a.name, &b.name, |l, r| compare_utf16(l, r)),
        kind: winning_register(&a.kind, &b.kind, |l, r| {
            compare_utf16(l.as_str(), r.as_str())
        }),
        rule: merge_register(a.rule.as_ref(), b.rule.as_ref(), compare_rule),
        books: merge_map(&a.books, &b.books, |l, r| winning_register(l, r, Ord::cmp)),
        folders: merge_map(&a.folders, &b.folders, merge_folder),
        book_folders: merge_map(&a.book_folders, &b.book_folders, |l, r| {
            winning_register(l, r, Ord::cmp)
        }),
        created_at_ms: merge_created_at(a.created_at_ms, b.created_at_ms),
        deleted: merge_deletion(a.deleted.as_ref(), b.deleted.as_ref()),
    }
}

pub(super) fn max_shelf_counter(shelves: &BTreeMap<String, CustomShelfState>) -> u64 {
    let mut maximum = 0u64;
    for shelf in shelves.values() {
        maximum = maximum.max(shelf.name.stamp.counter);
        maximum = maximum.max(shelf.kind.stamp.counter);
        if let Some(rule) = &shelf.rule {
            maximum = maximum.max(rule.stamp.counter);
        }
        for reg in shelf.books.values() {
            maximum = maximum.max(reg.stamp.counter);
        }
        maximum = maximum.max(max_folder_counter(&shelf.folders));
        for reg in shelf.book_folders.values() {
            maximum = maximum.max(reg.stamp.counter);
        }
        if let Some(deleted) = &shelf.deleted {
            maximum = maximum.max(deleted.counter);
        }
    }
    maximum
}

pub(super) fn live_custom_shelf_count(shelves: &BTreeMap<String, CustomShelfState>) -> usize {
    shelves.values().filter(|shelf| shelf.deleted.is_none()).count()
}
