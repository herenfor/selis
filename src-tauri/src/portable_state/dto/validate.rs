//! Domain checks shared by wire decoding and locally constructed records.
use super::*;
use crate::portable_state::{PortableError, PortableResult};

fn lower_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
}

pub fn valid_canonical_uuid(value: &str) -> bool {
    value.len() == 36 && value.bytes().enumerate().all(|(index, byte)| {
        if matches!(index, 8 | 13 | 18 | 23) { byte == b'-' } else { lower_hex(byte) }
    })
}

pub fn valid_content_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(lower_hex)
}

pub fn safe_counter(value: u64) -> bool {
    (1..=MAX_SAFE_COUNTER).contains(&value)
}

pub fn safe_time(value: u64) -> bool {
    value <= MAX_SAFE_COUNTER
}

pub fn validate_stamp(stamp: &Stamp) -> PortableResult<()> {
    if !valid_canonical_uuid(&stamp.device_id) {
        return Err(PortableError::invalid_data("invalid-event-clock：设备 ID 不是规范 UUID"));
    }
    if !safe_counter(stamp.counter) {
        return Err(PortableError::invalid_data("invalid-event-clock：逻辑时钟必须在 1 到 MAX_SAFE_INTEGER 之间"));
    }
    Ok(())
}

pub fn validate_clock(stamp: &Stamp, clock: &BTreeMap<String, u64>) -> PortableResult<()> {
    validate_stamp(stamp)?;
    if clock.get(&stamp.device_id) != Some(&stamp.counter) {
        return Err(PortableError::invalid_data("invalid-event-clock：clock 必须包含自身 stamp"));
    }
    for (device_id, counter) in clock {
        if device_id == &stamp.device_id { continue; }
        if !valid_canonical_uuid(device_id) {
            return Err(PortableError::invalid_data("invalid-event-clock：clock 含有非规范设备 UUID"));
        }
        if !safe_counter(*counter) {
            return Err(PortableError::invalid_data("invalid-event-clock：clock 计数超出安全范围"));
        }
        if *counter >= stamp.counter {
            return Err(PortableError::invalid_data("invalid-event-clock：本机事件必须晚于全部已见事件"));
        }
    }
    Ok(())
}

pub fn validate_version_shape<T>(version: &Version<T>) -> PortableResult<()> {
    validate_clock(&version.stamp, &version.clock)?;
    if !safe_time(version.updated_at_ms) {
        return Err(PortableError::invalid_data("invalid-data：updatedAtMs 必须是非负安全整数"));
    }
    Ok(())
}

pub fn code_point_count(value: &str) -> usize {
    value.chars().count()
}

pub fn normalized_code_point_count(value: &str) -> usize {
    value.chars().filter(|character| !character.is_whitespace()).count()
}

pub fn valid_anchor_snippet(value: &str) -> bool {
    !value.is_empty() && !value.contains(char::is_whitespace)
        && code_point_count(value) <= MAX_ANCHOR_SNIPPET_CODE_POINTS
}

fn valid_ratio(value: f64) -> bool {
    (0.0..=1.0).contains(&value)
}

/// A decoded ZIP identity, not an href or a host filesystem path.
pub fn valid_chapter_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    let drive_path = bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1..3] == *b":/";
    !drive_path && !value.contains(['\0', '\\'])
        && value.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

pub fn validate_book_metadata(metadata: &BookMetadata) -> PortableResult<()> {
    let name = &metadata.file_name;
    if name.is_empty() || name.contains(['/', '\\']) || name.to_ascii_lowercase().starts_with("file:") {
        return Err(PortableError::invalid_data("invalid-data：fileName 不能是绝对路径、file: URI 或目录路径"));
    }
    if !safe_time(metadata.added_at_ms) {
        return Err(PortableError::invalid_data("invalid-data：addedAtMs 必须是非负安全整数"));
    }
    if metadata.language.as_ref().is_some_and(|language| language.contains('\0')) {
        return Err(PortableError::invalid_data("invalid-data：language 含有 NUL"));
    }
    Ok(())
}

fn validate_chapter_path(path: &str) -> PortableResult<()> {
    if !valid_chapter_path(path) {
        return Err(PortableError::invalid_data("invalid-data：chapterPath 不是 EPUB 内部相对路径"));
    }
    Ok(())
}

pub fn validate_locator(locator: &Locator) -> PortableResult<()> {
    match locator {
        Locator::Modern(modern) => {
            if modern.locator_version != 1 {
                return Err(PortableError::invalid_data("invalid-data：modern locatorVersion 必须为 1"));
            }
            validate_chapter_path(&modern.chapter_path)?;
            if modern.spine_index_hint > MAX_SAFE_COUNTER {
                return Err(PortableError::invalid_data("invalid-data：spineIndexHint 超出安全范围"));
            }
            match &modern.target {
                LocatorTarget::ChapterStart => {}
                LocatorTarget::Text { text_profile, offset, snippet } => {
                    if text_profile != TEXT_PROFILE {
                        return Err(PortableError::invalid_data("invalid-data：未知 textProfile"));
                    }
                    if *offset > MAX_SAFE_COUNTER {
                        return Err(PortableError::invalid_data("invalid-data：text offset 超出安全范围"));
                    }
                    if !valid_anchor_snippet(snippet) {
                        return Err(PortableError::invalid_data("invalid-data：snippet 必须是少于等于 32 个无空白码点"));
                    }
                }
                LocatorTarget::Media { signature, index_hint, ratio, .. } => {
                    if signature.is_empty() {
                        return Err(PortableError::invalid_data("invalid-data：媒体签名不能为空"));
                    }
                    if *index_hint > MAX_SAFE_COUNTER {
                        return Err(PortableError::invalid_data("invalid-data：媒体 indexHint 超出安全范围"));
                    }
                    if !valid_ratio(*ratio) {
                        return Err(PortableError::invalid_data("invalid-data：媒体 ratio 必须在 0 到 1 之间"));
                    }
                }
            }
        }
        Locator::Legacy(legacy) => {
            if legacy.locator_version != 0 {
                return Err(PortableError::invalid_data("invalid-data：legacy locatorVersion 必须为 0"));
            }
            if legacy.spine_index > MAX_SAFE_COUNTER || legacy.page_hint > MAX_SAFE_COUNTER {
                return Err(PortableError::invalid_data("invalid-data：legacy 定位器整数超出安全范围"));
            }
            if legacy.anchor_text_offset.is_some_and(|offset| offset > MAX_SAFE_COUNTER) {
                return Err(PortableError::invalid_data("invalid-data：anchorTextOffset 超出安全范围"));
            }
            if let Some(snippet) = &legacy.anchor_text_snippet {
                if !valid_anchor_snippet(snippet) {
                    return Err(PortableError::invalid_data("invalid-data：anchorTextSnippet 不是合法片段"));
                }
                if legacy.anchor_text_offset.is_none() {
                    return Err(PortableError::invalid_data("invalid-data：anchorTextSnippet 缺少 anchorTextOffset"));
                }
            }
            if legacy.anchor_index.is_some_and(|index| index > MAX_SAFE_COUNTER) {
                return Err(PortableError::invalid_data("invalid-data：anchorIndex 超出安全范围"));
            }
            if legacy.anchor_ratio.is_some_and(|ratio| !valid_ratio(ratio)) {
                return Err(PortableError::invalid_data("invalid-data：anchorRatio 必须在 0 到 1 之间"));
            }
            if let Some(media) = &legacy.media_anchor {
                if media.index > MAX_SAFE_COUNTER || media.tag.is_empty()
                    || media.signature.is_empty() || !valid_ratio(media.ratio)
                {
                    return Err(PortableError::invalid_data("invalid-data：legacy 媒体锚点不合法"));
                }
            }
        }
    }
    Ok(())
}

pub fn validate_progress(value: &ProgressValue) -> PortableResult<()> {
    if let Some(progress) = value {
        validate_locator(&progress.locator)?;
        if progress.progress_pct_hint > 100 {
            return Err(PortableError::invalid_data("invalid-data：progressPctHint 必须在 0 到 100 之间"));
        }
    }
    Ok(())
}

pub fn validate_progress_version(version: &Version<ProgressValue>) -> PortableResult<()> {
    validate_version_shape(version)?;
    validate_progress(&version.value)
}

fn validate_created_at(value: u64) -> PortableResult<()> {
    if !safe_time(value) {
        return Err(PortableError::invalid_data("invalid-data：createdAtMs 必须是非负安全整数"));
    }
    Ok(())
}

pub fn validate_bookmark(value: &BookmarkValue) -> PortableResult<()> {
    validate_locator(&value.locator)?;
    validate_created_at(value.created_at_ms)
}

pub fn validate_bookmark_version(version: &Version<BookmarkValue>) -> PortableResult<()> {
    validate_version_shape(version)?;
    validate_bookmark(&version.value)
}

pub fn validate_note(value: &NoteValue) -> PortableResult<()> {
    validate_chapter_path(&value.chapter_path)?;
    if value.spine_index_hint > MAX_SAFE_COUNTER || value.end_text_offset > MAX_SAFE_COUNTER
        || value.end_text_offset <= value.start_text_offset
    {
        return Err(PortableError::invalid_data("invalid-data：笔记文本范围不合法"));
    }
    if value.text_profile != TEXT_PROFILE {
        return Err(PortableError::invalid_data("invalid-data：未知 textProfile"));
    }
    if !valid_anchor_snippet(&value.start_text_snippet) || !valid_anchor_snippet(&value.end_text_snippet) {
        return Err(PortableError::invalid_data("invalid-data：笔记片段必须是少于等于 32 个无空白码点"));
    }
    if code_point_count(&value.selected_text) > MAX_NOTE_SELECTED_CODE_POINTS
        || normalized_code_point_count(&value.selected_text) as u64 != value.end_text_offset - value.start_text_offset
    {
        return Err(PortableError::invalid_data("invalid-data：selectedText 与文本范围不一致"));
    }
    if code_point_count(&value.content) > MAX_NOTE_CONTENT_CODE_POINTS {
        return Err(PortableError::invalid_data("invalid-data：content 不合法"));
    }
    if value.color.as_deref().is_some_and(|color| normalize_note_color(color).is_none()) {
        return Err(PortableError::invalid_data("invalid-data：笔记颜色不合法"));
    }
    validate_created_at(value.created_at_ms)
}

pub fn validate_note_version(version: &Version<NoteValue>) -> PortableResult<()> {
    validate_version_shape(version)?;
    validate_note(&version.value)
}

pub fn validate_annotation<T>(
    annotation: &Annotation<T>,
    validate_value: impl Fn(&Version<T>) -> PortableResult<()>,
) -> PortableResult<()> {
    if let Some(deleted) = &annotation.deleted {
        validate_stamp(deleted)?;
    }
    annotation.versions.iter().try_for_each(validate_value)
}

pub fn validate_organization(organization: &LibraryOrganization) -> PortableResult<()> {
    crate::library_organization::validate_organization(organization).map_err(PortableError::invalid_data)
}

pub fn validate_preferences(preferences: &PortablePreferences) -> PortableResult<()> {
    if preferences.font_size_px.is_some_and(|v| !(12.0..=32.0).contains(&v)) {
        return Err(PortableError::invalid_data("invalid-data：fontSizePx 必须在 12 到 32 之间"));
    }
    if preferences.line_height.is_some_and(|v| !(1.2..=2.4).contains(&v)) {
        return Err(PortableError::invalid_data("invalid-data：lineHeight 必须在 1.2 到 2.4 之间"));
    }
    if preferences.font_weight.is_some_and(|v| !(300..=700).contains(&v) || v % 100 != 0) {
        return Err(PortableError::invalid_data("invalid-data：fontWeight 必须是 300 到 700 的整百值"));
    }
    if preferences.letter_spacing_px.is_some_and(|v| !(0.0..=8.0).contains(&v)) {
        return Err(PortableError::invalid_data("invalid-data：letterSpacingPx 必须在 0 到 8 之间"));
    }
    if preferences.word_spacing_px.is_some_and(|v| !(0.0..=16.0).contains(&v)) {
        return Err(PortableError::invalid_data("invalid-data：wordSpacingPx 必须在 0 到 16 之间"));
    }
    Ok(())
}

pub fn validate_book_review(review: &BookReviewValue) -> PortableResult<()> {
    if review.rating.is_some_and(|score| !(1..=10).contains(&score)) {
        return Err(PortableError::invalid_data("invalid-data：书籍评分必须在 1 到 10 之间"));
    }
    if code_point_count(&review.comment) > MAX_REVIEW_COMMENT_CODE_POINTS {
        return Err(PortableError::invalid_data("invalid-data：书评内容超出长度上限"));
    }
    if !review.dimensions.is_empty()
        && !(MIN_REVIEW_DIMENSIONS..=MAX_REVIEW_DIMENSIONS).contains(&review.dimensions.len())
    {
        return Err(PortableError::invalid_data("invalid-data：多维评分维度数量须为空或 3 到 6 项"));
    }
    let mut seen_dim_ids = std::collections::BTreeSet::new();
    for dim in &review.dimensions {
        if dim.id.trim().is_empty()
            || code_point_count(&dim.id) > 40
            || dim.id.chars().any(char::is_control)
            || !seen_dim_ids.insert(dim.id.as_str())
        {
            return Err(PortableError::invalid_data("invalid-data：多维评分维度 ID 无效或重复"));
        }
        if dim.label.trim().is_empty()
            || code_point_count(&dim.label) > 24
            || dim.label.chars().any(char::is_control)
        {
            return Err(PortableError::invalid_data("invalid-data：多维评分维度名称无效"));
        }
        if !(1..=10).contains(&dim.score) {
            return Err(PortableError::invalid_data("invalid-data：多维评分项分数必须在 1 到 10 之间"));
        }
    }
    if review.dimension_preset.as_deref().is_some_and(|preset| {
        preset.trim().is_empty() || code_point_count(preset) > 40 || preset.chars().any(char::is_control)
    }) {
        return Err(PortableError::invalid_data("invalid-data：评分维度预设 ID 无效"));
    }
    if review.tags.len() > MAX_REVIEW_TAGS {
        return Err(PortableError::invalid_data("invalid-data：书评标签数量超出上限"));
    }
    for tag in &review.tags {
        if tag.trim().is_empty() || code_point_count(tag) > 32 || tag.chars().any(char::is_control) {
            return Err(PortableError::invalid_data("invalid-data：书评标签无效"));
        }
    }
    if review.featured_note_id.as_deref().is_some_and(|id| id.trim().is_empty() || code_point_count(id) > 128) {
        return Err(PortableError::invalid_data("invalid-data：featuredNoteId 无效"));
    }
    if review.featured_quote.as_deref().is_some_and(|quote| code_point_count(quote) > MAX_REVIEW_QUOTE_CODE_POINTS) {
        return Err(PortableError::invalid_data("invalid-data：featuredQuote 超出长度上限"));
    }
    if let Some(bangumi) = &review.bangumi {
        if !(1..=MAX_SAFE_COUNTER).contains(&bangumi.subject_id) {
            return Err(PortableError::invalid_data("invalid-data：Bangumi 条目 ID 无效"));
        }
        if bangumi.subject_name.trim().is_empty() || code_point_count(&bangumi.subject_name) > 256 {
            return Err(PortableError::invalid_data("invalid-data：Bangumi 条目名称无效"));
        }
        if bangumi.subject_name_cn.as_deref().is_some_and(|name| code_point_count(name) > 256) {
            return Err(PortableError::invalid_data("invalid-data：Bangumi 中文名称超出长度上限"));
        }
        if bangumi.collection_type.is_some_and(|kind| !(1..=5).contains(&kind)) {
            return Err(PortableError::invalid_data("invalid-data：Bangumi 收藏状态无效"));
        }
        if bangumi.last_synced_at_ms.is_some_and(|ts| !safe_time(ts)) {
            return Err(PortableError::invalid_data("invalid-data：Bangumi 同步时间超出安全范围"));
        }
    }
    if !safe_time(review.updated_at_ms) {
        return Err(PortableError::invalid_data("invalid-data：书评 updatedAtMs 必须是非负安全整数"));
    }
    Ok(())
}

pub fn validate_portable_book(book: &PortableBook) -> PortableResult<()> {
    validate_book_metadata(&book.metadata.value)?;
    validate_stamp(&book.metadata.stamp)?;
    for version in &book.progress.versions {
        validate_progress_version(version)?;
    }
    for (id, annotation) in &book.bookmarks {
        if id.is_empty() { return Err(PortableError::invalid_data("invalid-data：书签 ID 不能为空")); }
        validate_annotation(annotation, validate_bookmark_version)?;
    }
    for (id, annotation) in &book.notes {
        if id.is_empty() { return Err(PortableError::invalid_data("invalid-data：笔记 ID 不能为空")); }
        validate_annotation(annotation, validate_note_version)?;
    }
    if let Some(review_reg) = &book.review {
        validate_stamp(&review_reg.stamp)?;
        if let Some(review) = &review_reg.value {
            validate_book_review(review)?;
        }
    }
    Ok(())
}

pub(in crate::portable_state) fn source_schema_version(books: &BTreeMap<String, PortableBook>) -> u64 {
    use crate::document_formats;
    // Include every concurrent version, not just the visible winner.
    if books.values().any(|book| document_formats::pdf(&book.metadata.value.file_name)) { return 9; }
    if books.values().any(|book| document_formats::kindle(&book.metadata.value.file_name)) { return 7; }
    if books.values().any(|book| book.notes.values().any(|annotation| {
        annotation.versions.iter().any(|version| {
            version.value.content.trim().is_empty() || version.value.style.is_some() || version.value.color.is_some()
        })
    })) { return 6; }
    if books.values().any(|book| document_formats::fictionbook(&book.metadata.value.file_name)) { return 5; }
    if books.values().any(|book| matches!(document_formats::extension(&book.metadata.value.file_name).to_ascii_lowercase().as_str(), "txt" | "cbz" | "zip")) { 4 } else { 3 }
}

pub(crate) fn valid_date_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-'
        || !bytes.iter().enumerate().all(|(i, b)| matches!(i, 4 | 7) || b.is_ascii_digit())
    {
        return false;
    }
    matches!(value[5..7].parse::<u8>(), Ok(1..=12)) && matches!(value[8..10].parse::<u8>(), Ok(1..=31))
}

pub(in crate::portable_state) fn validate_reading_activity(activity: &PortableReadingActivity) -> PortableResult<()> {
    let mut bucket_count = 0;
    for (device_id, by_date) in activity {
        if !valid_canonical_uuid(device_id) {
            return Err(PortableError::invalid_data("invalid-data：readingActivity 设备 ID 必须是规范 UUID"));
        }
        for (date_key, by_book) in by_date {
            if !valid_date_key(date_key) {
                return Err(PortableError::invalid_data("invalid-data：readingActivity 日期键必须为 YYYY-MM-DD"));
            }
            for (book_hash, bucket) in by_book {
                if !valid_content_hash(book_hash) {
                    return Err(PortableError::invalid_data("invalid-data：readingActivity 书籍键必须是 64 位小写内容指纹"));
                }
                bucket_count += 1;
                if bucket_count > MAX_READING_ACTIVITY_BUCKETS {
                    return Err(PortableError::invalid_data("invalid-data：readingActivity 记录条数超出上限"));
                }
                validate_bucket(bucket)?;
            }
        }
    }
    Ok(())
}

fn validate_bucket(bucket: &ReadingActivityBucket) -> PortableResult<()> {
    if !(1..=MAX_READING_ACTIVITY_DAY_SECONDS).contains(&bucket.seconds) {
        return Err(PortableError::invalid_data("invalid-data：readingActivity 单日时长超出合法范围"));
    }
    for (hour_key, sec) in &bucket.hours {
        let hour = hour_key.parse::<u8>().map_err(|_| PortableError::invalid_data("invalid-data：readingActivity 小时键无效"))?;
        if hour > 23 || hour.to_string() != *hour_key || !(1..=MAX_READING_ACTIVITY_DAY_SECONDS).contains(sec) {
            return Err(PortableError::invalid_data("invalid-data：readingActivity 小时分布超出合法范围"));
        }
    }
    if bucket.first_minute.is_some_and(|first| first > 1439) {
        return Err(PortableError::invalid_data("invalid-data：readingActivity firstMinute 超出范围"));
    }
    if bucket.last_minute.is_some_and(|last| last > 1439) {
        return Err(PortableError::invalid_data("invalid-data：readingActivity lastMinute 超出范围"));
    }
    if bucket.first_minute.zip(bucket.last_minute).is_some_and(|(first, last)| first > last) {
        return Err(PortableError::invalid_data("invalid-data：readingActivity firstMinute 不能大于 lastMinute"));
    }
    Ok(())
}

pub(crate) fn portable_schema_version(
    books: &BTreeMap<String, PortableBook>, organization: &LibraryOrganization, reading_activity: &PortableReadingActivity,
) -> u64 {
    if organization.schema_version == crate::library_organization::ORGANIZATION_SCHEMA_VERSION
        || organization.has_custom_shelf_folders()
    {
        return 12;
    }
    if books.values().any(|book| book.review.is_some()) {
        return 11;
    }
    if organization.schema_version == crate::library_organization::ORGANIZATION_V3_SCHEMA_VERSION
        || !organization.shelves.is_empty() || !reading_activity.is_empty()
    {
        return 10;
    }
    let version = source_schema_version(books);
    if organization.schema_version == crate::library_organization::ORGANIZATION_V2_SCHEMA_VERSION {
        version.max(8)
    } else { version }
}

pub fn validate_portable_state(state: &PortableStateV3) -> PortableResult<()> {
    if !(3..=12).contains(&state.schema_version) {
        return Err(PortableError::invalid_data("invalid-data：不支持的 portable schemaVersion"));
    }
    if state.schema_version < source_schema_version(&state.books) {
        return Err(PortableError::invalid_data("原书格式或笔记数据需要较新的 portable schemaVersion"));
    }
    if state.schema_version < 10 && (!state.organization.shelves.is_empty() || !state.reading_activity.is_empty()) {
        return Err(PortableError::invalid_data("自定义书架或跨设备阅读时长需要 portable schemaVersion 10"));
    }
    if state.schema_version < 11 && state.books.values().any(|book| book.review.is_some()) {
        return Err(PortableError::invalid_data("书籍评价数据需要 portable schemaVersion 11"));
    }
    if state.schema_version < 12 && state.organization.has_custom_shelf_folders() {
        return Err(PortableError::invalid_data("自定义书架文件夹数据需要 portable schemaVersion 12"));
    }
    for (book_hash, book) in &state.books {
        if !valid_content_hash(book_hash) {
            return Err(PortableError::invalid_data("invalid-data：books 键必须是 64 位小写内容指纹"));
        }
        validate_portable_book(book)?;
    }
    validate_organization(&state.organization)?;
    validate_reading_activity(&state.reading_activity)?;
    if let Some(preferences) = &state.preferences { validate_preferences(preferences)?; }
    Ok(())
}

pub fn normalize_portable_state(mut state: PortableStateV3) -> PortableResult<PortableStateV3> {
    state.organization = crate::library_organization::normalize_organization(state.organization)
        .map_err(PortableError::invalid_data)?;
    validate_portable_state(&state)?;
    Ok(state)
}
