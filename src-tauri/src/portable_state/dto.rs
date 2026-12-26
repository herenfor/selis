//! Portable reading data and its wire representation.

mod validate;
mod wire;
#[cfg(test)]
mod tests;

pub use validate::{
    code_point_count, normalize_portable_state, normalized_code_point_count, safe_counter,
    safe_time, valid_anchor_snippet, valid_canonical_uuid, valid_chapter_path, valid_content_hash,
    validate_annotation, validate_book_metadata, validate_book_review, validate_bookmark,
    validate_bookmark_version, validate_clock, validate_locator, validate_note,
    validate_note_version, validate_organization, validate_portable_book, validate_portable_state,
    validate_preferences, validate_progress, validate_progress_version, validate_stamp,
    validate_version_shape,
};
pub(crate) use validate::{portable_schema_version, valid_date_key};
pub(super) use validate::{source_schema_version, validate_reading_activity};
pub use wire::{parse_portable_state_json, parse_portable_state_value};

use crate::library_organization::LibraryOrganization;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;

pub const MAX_SAFE_COUNTER: u64 = 9_007_199_254_740_991;
pub const MAX_ANCHOR_SNIPPET_CODE_POINTS: usize = 32;
pub const MAX_NOTE_SELECTED_CODE_POINTS: usize = 4096;
pub const MAX_NOTE_CONTENT_CODE_POINTS: usize = 10_000;
pub const MAX_REVIEW_COMMENT_CODE_POINTS: usize = 4_000;
pub const MAX_REVIEW_QUOTE_CODE_POINTS: usize = 600;
pub const MAX_REVIEW_DIMENSIONS: usize = 6;
pub const MIN_REVIEW_DIMENSIONS: usize = 3;
pub const MAX_REVIEW_TAGS: usize = 10;
pub const TEXT_PROFILE: &str = "visible-codepoints-no-whitespace-v1";

/// A missing key is None; an explicit null is invalid.
pub(crate) fn deserialize_present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

/// Require the key even for values like progress where explicit null is valid.
pub(crate) fn deserialize_required<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Stamp {
    pub device_id: String,
    pub counter: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, bound(deserialize = "T: Deserialize<'de>"))]
pub struct Version<T> {
    pub stamp: Stamp,
    pub clock: BTreeMap<String, u64>,
    #[serde(deserialize_with = "deserialize_required")]
    pub value: T,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Annotation<T> {
    pub versions: Vec<Version<T>>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub deleted: Option<Stamp>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Register<T> {
    pub value: T,
    pub stamp: Stamp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    Dark,
    Sepia,
    Gray,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortablePreferences {
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub theme: Option<Theme>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub font_size_px: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub line_height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_font_weight")]
    pub font_weight: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub letter_spacing_px: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub word_spacing_px: Option<f64>,
}

fn deserialize_font_weight<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<u16>, D::Error> {
    let weight = f64::deserialize(deserializer)?;
    if !(300.0..=700.0).contains(&weight) || weight % 100.0 != 0.0 {
        return Err(serde::de::Error::custom("fontWeight must be 300–700 in increments of 100"));
    }
    Ok(Some(weight as u16))
}

impl PortablePreferences {
    pub(super) fn overlay(self, incoming: &Self) -> Self {
        Self {
            theme: incoming.theme.clone().or(self.theme),
            font_size_px: incoming.font_size_px.or(self.font_size_px),
            line_height: incoming.line_height.or(self.line_height),
            font_weight: incoming.font_weight.or(self.font_weight),
            letter_spacing_px: incoming.letter_spacing_px.or(self.letter_spacing_px),
            word_spacing_px: incoming.word_spacing_px.or(self.word_spacing_px),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModernLocator {
    pub locator_version: u8,
    pub chapter_path: String,
    pub spine_index_hint: u64,
    pub target: LocatorTarget,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LocatorTarget {
    #[serde(rename = "chapter-start")]
    ChapterStart,
    Text {
        #[serde(rename = "textProfile")]
        text_profile: String,
        offset: u64,
        snippet: String,
    },
    Media {
        signature: String,
        #[serde(rename = "indexHint")]
        index_hint: u64,
        tag: MediaTag,
        ratio: f64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaTag {
    Img,
    Svg,
    Video,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMediaAnchor {
    pub index: u64,
    pub tag: String,
    pub signature: String,
    pub ratio: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyLocator {
    pub locator_version: u8,
    pub spine_index: u64,
    pub page_hint: u64,
    pub anchor_index: Option<u64>,
    pub anchor_ratio: Option<f64>,
    pub anchor_text_offset: Option<u64>,
    pub anchor_text_snippet: Option<String>,
    pub media_anchor: Option<LegacyMediaAnchor>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Locator {
    Modern(ModernLocator),
    Legacy(LegacyLocator),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Progress {
    pub locator: Locator,
    #[serde(deserialize_with = "deserialize_progress_pct")]
    pub progress_pct_hint: u64,
}

fn deserialize_progress_pct<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    let value = f64::deserialize(deserializer)?;
    if !(0.0..=100.0).contains(&value) {
        return Err(serde::de::Error::custom("progressPctHint must be between 0 and 100"));
    }
    Ok(value.round() as u64)
}

/// The frozen wire uses explicit `null` for progress reset.
pub type ProgressValue = Option<Progress>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookmarkValue {
    pub locator: Locator,
    pub text: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NoteStyle {
    Highlight,
    Underline,
    Squiggly,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteValue {
    pub chapter_path: String,
    pub spine_index_hint: u64,
    pub text_profile: String,
    pub start_text_offset: u64,
    pub end_text_offset: u64,
    pub start_text_snippet: String,
    pub end_text_snippet: String,
    pub selected_text: String,
    /// Empty means a pure highlight; whitespace-only becomes empty.
    #[serde(deserialize_with = "deserialize_note_content")]
    pub content: String,
    /// Missing style/color is a pre-highlight note drawn with the theme default.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub style: Option<NoteStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_optional_note_color")]
    pub color: Option<String>,
    pub created_at_ms: u64,
}

pub(crate) fn normalize_note_content(content: String) -> String {
    if content.trim().is_empty() { String::new() } else { content }
}

fn deserialize_note_content<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let content = String::deserialize(deserializer)?;
    if code_point_count(&content) > MAX_NOTE_CONTENT_CODE_POINTS {
        return Err(serde::de::Error::custom("note content exceeds the code-point limit"));
    }
    Ok(normalize_note_content(content))
}

/// Palette names are canonical lowercase; hex accepts either case on input.
pub(crate) fn normalize_note_color(value: &str) -> Option<String> {
    if matches!(value, "red" | "yellow" | "green" | "blue" | "violet") {
        return Some(value.to_string());
    }
    let hex = value.strip_prefix('#')?;
    (hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| value.to_ascii_lowercase())
}

fn deserialize_optional_note_color<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    let raw = String::deserialize(deserializer)?;
    normalize_note_color(&raw).map(Some).ok_or_else(|| serde::de::Error::custom("invalid note color"))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookMetadata {
    pub title: String,
    pub creator: String,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub language: Option<String>,
    pub file_name: String,
    pub added_at_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProgressState {
    pub versions: Vec<Version<ProgressValue>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookReviewDimension {
    pub id: String,
    pub label: String,
    pub score: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookReviewBangumiLink {
    pub subject_id: u64,
    pub subject_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub subject_name_cn: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub collection_type: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub last_synced_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookReviewValue {
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub rating: Option<u8>,
    pub comment: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dimensions: Vec<BookReviewDimension>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub dimension_preset: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub featured_note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub featured_quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub bangumi: Option<BookReviewBangumiLink>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortableBook {
    pub metadata: Register<BookMetadata>,
    pub progress: ProgressState,
    pub bookmarks: BTreeMap<String, Annotation<BookmarkValue>>,
    pub notes: BTreeMap<String, Annotation<NoteValue>>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub review: Option<Register<Option<BookReviewValue>>>,
}

pub const MAX_READING_ACTIVITY_BUCKETS: usize = 50_000;
const MAX_READING_ACTIVITY_DAY_SECONDS: u64 = 86_400;

/// Only the owning device increments this bucket; cross-device merges take max/min.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadingActivityBucket {
    pub seconds: u64,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hours: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub first_minute: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub last_minute: Option<u16>,
}

/// Map: deviceId (canonical UUID) -> dateKey ("YYYY-MM-DD") -> bookHash (64-hex) -> bucket.
pub type PortableReadingActivity =
    BTreeMap<String, BTreeMap<String, BTreeMap<String, ReadingActivityBucket>>>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortableStateV3 {
    pub schema_version: u64,
    pub books: BTreeMap<String, PortableBook>,
    #[serde(deserialize_with = "wire::deserialize_organization_strict")]
    pub organization: LibraryOrganization,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_present")]
    pub preferences: Option<PortablePreferences>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reading_activity: PortableReadingActivity,
}
