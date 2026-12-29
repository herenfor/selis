//! Strict IPC and archive decoding. Wire shape is checked here; domain limits live in validate.
use super::*;
use crate::portable_state::{PortableError, PortableResult};
use serde_json::{Map, Value};

pub fn parse_portable_state_json(raw: &str) -> PortableResult<PortableStateV3> {
    let state = serde_json::from_str(raw)
        .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))?;
    normalize_portable_state(state)
}

pub fn parse_portable_state_value(value: Value) -> PortableResult<PortableStateV3> {
    let state = serde_json::from_value(value)
        .map_err(|error| PortableError::invalid_data(format!("invalid-data：{error}")))?;
    normalize_portable_state(state)
}

fn expect_object<'a>(value: &'a Value, label: &str) -> PortableResult<&'a Map<String, Value>> {
    value.as_object().ok_or_else(|| PortableError::invalid_data(format!("invalid-data：{label} 必须是对象")))
}

fn reject_unknown_keys(object: &Map<String, Value>, allowed: &[&str]) -> PortableResult<()> {
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(PortableError::invalid_data(format!("invalid-data：未知字段 {key}")));
        }
    }
    Ok(())
}

fn validate_stamp_wire(value: &Value) -> PortableResult<()> {
    reject_unknown_keys(expect_object(value, "stamp")?, &["counter", "deviceId"])
}

fn validate_register_wire(value: &Value, label: &str) -> PortableResult<()> {
    let object = expect_object(value, label)?;
    reject_unknown_keys(object, &["value", "stamp"])?;
    if let Some(stamp) = object.get("stamp") {
        validate_stamp_wire(stamp)?;
    }
    Ok(())
}

pub(super) fn deserialize_organization_strict<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<LibraryOrganization, D::Error> {
    let value = Value::deserialize(deserializer)?;
    validate_organization_wire(&value).map_err(serde::de::Error::custom)?;
    serde_json::from_value(value).map_err(serde::de::Error::custom)
}

fn validate_folders_wire(folders: &Value, label: &str) -> PortableResult<()> {
    for (id, folder) in expect_object(folders, label)? {
        let folder = expect_object(folder, &format!("folder {id}"))?;
        reject_unknown_keys(folder, &["name", "parentId", "deleted"])?;
        if let Some(name) = folder.get("name") {
            validate_register_wire(name, "folder.name")?;
        }
        if let Some(parent) = folder.get("parentId").filter(|v| !v.is_null()) {
            validate_register_wire(parent, "folder.parentId")?;
        }
        if let Some(deleted) = folder.get("deleted").filter(|v| !v.is_null()) {
            validate_stamp_wire(deleted)?;
        }
    }
    Ok(())
}

fn validate_organization_wire(value: &Value) -> PortableResult<()> {
    let object = expect_object(value, "organization")?;
    reject_unknown_keys(object, &["schemaVersion", "folders", "books", "shelves"])?;
    let allow_shelf_folders = object
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .is_some_and(|v| v >= u64::from(crate::library_organization::ORGANIZATION_SCHEMA_VERSION));
    if let Some(folders) = object.get("folders") {
        validate_folders_wire(folders, "organization.folders")?;
    }
    if let Some(books) = object.get("books") {
        for (hash, book) in expect_object(books, "organization.books")? {
            let book = expect_object(book, &format!("book {hash}"))?;
            reject_unknown_keys(book, &["favorite", "folderId"])?;
            for (key, value) in book {
                if !value.is_null() { validate_register_wire(value, key)?; }
            }
        }
    }
    if let Some(shelves) = object.get("shelves") {
        let allowed_shelf_keys: &[&str] = if allow_shelf_folders {
            &[
                "name", "kind", "rule", "books", "folders", "bookFolders", "createdAtMs", "deleted",
            ]
        } else {
            &["name", "kind", "rule", "books", "createdAtMs", "deleted"]
        };
        for (id, shelf) in expect_object(shelves, "organization.shelves")? {
            let shelf = expect_object(shelf, &format!("shelf {id}"))?;
            reject_unknown_keys(shelf, allowed_shelf_keys)?;
            if let Some(name) = shelf.get("name") {
                validate_register_wire(name, "shelf.name")?;
            }
            if let Some(kind) = shelf.get("kind") {
                validate_register_wire(kind, "shelf.kind")?;
            }
            if let Some(rule) = shelf.get("rule").filter(|v| !v.is_null()) {
                validate_register_wire(rule, "shelf.rule")?;
            }
            if let Some(folders) = shelf.get("folders") {
                validate_folders_wire(folders, "shelf.folders")?;
            }
            for key in ["books", "bookFolders"] {
                if let Some(registers) = shelf.get(key) {
                    for (hash, register) in expect_object(registers, &format!("shelf.{key}"))? {
                        validate_register_wire(register, &format!("shelf.{key}.{hash}"))?;
                    }
                }
            }
            if let Some(deleted) = shelf.get("deleted").filter(|v| !v.is_null()) {
                validate_stamp_wire(deleted)?;
            }
        }
    }
    Ok(())
}

impl<'de> Deserialize<'de> for Locator {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        locator_from_value(&value).map_err(serde::de::Error::custom)
    }
}

fn required_string(object: &Map<String, Value>, key: &str) -> PortableResult<String> {
    object.get(key).and_then(Value::as_str).map(str::to_owned)
        .ok_or_else(|| PortableError::invalid_data(format!("invalid-data：字段 {key} 必须是字符串")))
}

fn required_u64(object: &Map<String, Value>, key: &str) -> PortableResult<u64> {
    object.get(key).and_then(Value::as_u64)
        .ok_or_else(|| PortableError::invalid_data(format!("invalid-data：字段 {key} 必须是非负整数")))
}

fn required_ratio(object: &Map<String, Value>) -> PortableResult<f64> {
    object.get("ratio").and_then(Value::as_f64)
        .ok_or_else(|| PortableError::invalid_data("invalid-data：ratio 必须是数字"))
}

fn locator_from_value(value: &Value) -> PortableResult<Locator> {
    let object = expect_object(value, "locator")?;
    let locator = match required_u64(object, "locatorVersion")? {
        1 => Locator::Modern(parse_modern_locator(object)?),
        0 => Locator::Legacy(parse_legacy_locator(object)?),
        _ => return Err(PortableError::invalid_data("invalid-data：未知 locatorVersion")),
    };
    validate_locator(&locator)?;
    Ok(locator)
}

fn parse_modern_locator(object: &Map<String, Value>) -> PortableResult<ModernLocator> {
    reject_unknown_keys(object, &["locatorVersion", "chapterPath", "spineIndexHint", "target"])?;
    let target = object.get("target")
        .ok_or_else(|| PortableError::invalid_data("invalid-data：locator 缺少 target"))?;
    Ok(ModernLocator {
        locator_version: 1,
        chapter_path: required_string(object, "chapterPath")?,
        spine_index_hint: required_u64(object, "spineIndexHint")?,
        target: locator_target_from_value(target)?,
    })
}

fn parse_legacy_locator(object: &Map<String, Value>) -> PortableResult<LegacyLocator> {
    reject_unknown_keys(object, &[
        "locatorVersion", "spineIndex", "pageHint", "anchorIndex", "anchorRatio",
        "anchorTextOffset", "anchorTextSnippet", "mediaAnchor",
    ])?;
    // The original anchor fields must be present, even when explicitly null.
    let anchor_index = match object.get("anchorIndex") {
        Some(Value::Null) => None,
        Some(_) => Some(required_u64(object, "anchorIndex")?),
        None => return Err(PortableError::invalid_data("invalid-data：legacy locator 缺少 anchorIndex")),
    };
    let anchor_ratio = match object.get("anchorRatio") {
        Some(Value::Null) => None,
        Some(value) => Some(value.as_f64().ok_or_else(|| {
            PortableError::invalid_data("invalid-data：anchorRatio 必须是数字或 null")
        })?),
        None => return Err(PortableError::invalid_data("invalid-data：legacy locator 缺少 anchorRatio")),
    };
    let anchor_text_offset = match object.get("anchorTextOffset") {
        Some(Value::Null) | None => None,
        Some(_) => Some(required_u64(object, "anchorTextOffset")?),
    };
    let anchor_text_snippet = match object.get("anchorTextSnippet") {
        Some(Value::Null) | None => None,
        Some(_) => Some(required_string(object, "anchorTextSnippet")?),
    };
    let media_anchor = match object.get("mediaAnchor") {
        Some(Value::Null) | None => None,
        Some(value) => Some(legacy_media_anchor_from_value(value)?),
    };
    Ok(LegacyLocator {
        locator_version: 0,
        spine_index: required_u64(object, "spineIndex")?,
        page_hint: required_u64(object, "pageHint")?,
        anchor_index,
        anchor_ratio,
        anchor_text_offset,
        anchor_text_snippet,
        media_anchor,
    })
}

fn locator_target_from_value(value: &Value) -> PortableResult<LocatorTarget> {
    let object = expect_object(value, "locator.target")?;
    match required_string(object, "kind")?.as_str() {
        "chapter-start" => {
            reject_unknown_keys(object, &["kind"])?;
            Ok(LocatorTarget::ChapterStart)
        }
        "text" => {
            reject_unknown_keys(object, &["kind", "textProfile", "offset", "snippet"])?;
            Ok(LocatorTarget::Text {
                text_profile: required_string(object, "textProfile")?,
                offset: required_u64(object, "offset")?,
                snippet: required_string(object, "snippet")?,
            })
        }
        "media" => {
            reject_unknown_keys(object, &["kind", "signature", "indexHint", "tag", "ratio"])?;
            let tag = match required_string(object, "tag")?.as_str() {
                "img" => MediaTag::Img,
                "svg" => MediaTag::Svg,
                "video" => MediaTag::Video,
                _ => return Err(PortableError::invalid_data("invalid-data：未知媒体 tag")),
            };
            Ok(LocatorTarget::Media {
                signature: required_string(object, "signature")?,
                index_hint: required_u64(object, "indexHint")?,
                tag,
                ratio: required_ratio(object)?,
            })
        }
        _ => Err(PortableError::invalid_data("invalid-data：未知 target kind")),
    }
}

fn legacy_media_anchor_from_value(value: &Value) -> PortableResult<LegacyMediaAnchor> {
    let object = expect_object(value, "mediaAnchor")?;
    reject_unknown_keys(object, &["index", "tag", "signature", "ratio"])?;
    Ok(LegacyMediaAnchor {
        index: required_u64(object, "index")?,
        tag: required_string(object, "tag")?,
        signature: required_string(object, "signature")?,
        ratio: required_ratio(object)?,
    })
}
