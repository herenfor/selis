use crate::portable_state::{
    ensure_installation_id_on_connection, valid_canonical_uuid, valid_content_hash, valid_date_key,
    PortableError, PortableReadingActivity, PortableResult, ReadingActivityBucket,
};
use crate::portable_state_commands::{with_store, PortableStateManager};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tauri::{AppHandle, Manager};

const KEY_LETTER_META: &str = "readingLetter:meta";
const KEY_LETTER_STATE: &str = "readingLetter:state";
const KEY_LETTER_PREVIEW: &str = "readingLetter:preview";
const MAX_DELTA_SECONDS: i64 = 180;
const MIN_DELTA_SECONDS: i64 = 5;
const MAX_DEVICE_DAY_SECONDS: i64 = 86_400;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DayReadingRecord {
    pub books: BTreeMap<String, i64>,
    pub hours: BTreeMap<String, i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_minute: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_minute: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookReadingSnapshot {
    pub title: String,
    pub creator: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_month: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LongestSessionRecord {
    pub day: i64,
    pub book_key: String,
    pub seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReadingLogData {
    pub version: u8,
    pub days: BTreeMap<String, DayReadingRecord>,
    pub book_meta: BTreeMap<String, BookReadingSnapshot>,
    pub longest_by_month: BTreeMap<String, LongestSessionRecord>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct LetterMetaBlob {
    #[serde(default)]
    book_meta: BTreeMap<String, BookReadingSnapshot>,
    #[serde(default)]
    longest_by_month: BTreeMap<String, LongestSessionRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnnualChoice {
    pub book_key: String,
    pub epigraph: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReadingLetterState {
    pub version: u8,
    #[serde(default)]
    pub opened_on_day_by_period: BTreeMap<String, String>,
    #[serde(default)]
    pub annual_choices: BTreeMap<String, AnnualChoice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paper_tone: Option<String>,
}

impl Default for ReadingLetterState {
    fn default() -> Self {
        Self {
            version: 1,
            opened_on_day_by_period: BTreeMap::new(),
            annual_choices: BTreeMap::new(),
            paper_tone: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReadingLetterSnapshot {
    pub log: ReadingLogData,
    pub state: ReadingLetterState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_mode: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordDeltaInput {
    pub date_key: String,
    pub month_key: String,
    pub hour_key: String,
    pub minute_of_day: i64,
    pub day_of_month: i64,
    pub book_key: String,
    pub title: String,
    pub creator: String,
    pub seconds: i64,
    pub session_seconds: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkFinishedInput {
    pub book_key: String,
    pub title: String,
    pub creator: String,
    pub month_key: String,
}

fn load_meta_opt<T: serde::de::DeserializeOwned>(
    conn: &Connection,
    key: &str,
) -> PortableResult<Option<T>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT json FROM local_meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()?;
    match raw {
        Some(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|e| PortableError::invalid_data(format!("无法读取 {key}：{e}"))),
        None => Ok(None),
    }
}

fn save_meta<T: Serialize>(conn: &Connection, key: &str, value: &T) -> PortableResult<()> {
    let raw = serde_json::to_string(value)
        .map_err(|e| PortableError::storage_error(format!("无法序列化 {key}：{e}")))?;
    conn.execute(
        "INSERT INTO local_meta(key, json) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET json = excluded.json",
        params![key, raw],
    )?;
    Ok(())
}

pub(crate) fn purge_books(conn: &Connection, removed: &BTreeSet<&str>) -> PortableResult<()> {
    let mut delete_devices =
        conn.prepare("DELETE FROM reading_activity_devices WHERE book_hash = ?1")?;
    let mut delete_legacy = conn.prepare("DELETE FROM reading_activity WHERE book_hash = ?1")?;
    for hash in removed {
        delete_devices.execute([hash])?;
        delete_legacy.execute([hash])?;
    }
    if let Some(mut meta) = load_meta_opt::<LetterMetaBlob>(conn, KEY_LETTER_META)? {
        meta.book_meta.retain(|hash, _| !removed.contains(hash.as_str()));
        meta.longest_by_month.retain(|_, session| !removed.contains(session.book_key.as_str()));
        save_meta(conn, KEY_LETTER_META, &meta)?;
    }
    if let Some(mut state) = load_meta_opt::<ReadingLetterState>(conn, KEY_LETTER_STATE)? {
        state.annual_choices.retain(|_, choice| !removed.contains(choice.book_key.as_str()));
        save_state(conn, &state)?;
    }
    Ok(())
}

/// Export all valid per-device reading-activity buckets for portable snapshots (`.epubsave`, cloud sync, LAN).
pub(crate) fn export_portable_reading_activity(
    conn: &Connection,
) -> PortableResult<PortableReadingActivity> {
    let mut out: PortableReadingActivity = BTreeMap::new();
    let mut stmt = conn.prepare(
        "SELECT device_id, date_key, book_hash, seconds, hours_json, first_minute, last_minute
         FROM reading_activity_devices",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, Option<i64>>(5)?,
            row.get::<_, Option<i64>>(6)?,
        ))
    })?;
    for row in rows {
        let (device_id, date_key, book_hash, seconds, hours_raw, first_min, last_min) = row?;
        if !valid_canonical_uuid(&device_id)
            || !valid_content_hash(&book_hash)
            || seconds <= 0
            || !valid_date_key(&date_key)
        {
            continue;
        }
        let raw_hours: BTreeMap<String, i64> = serde_json::from_str(&hours_raw).unwrap_or_default();
        let mut hours = BTreeMap::new();
        for (h, s) in raw_hours {
            if let Ok(parsed_h) = h.parse::<u8>() {
                if parsed_h <= 23 && s > 0 {
                    hours.insert(parsed_h.to_string(), (s.min(MAX_DEVICE_DAY_SECONDS)) as u64);
                }
            }
        }
        let first_minute = first_min
            .filter(|m| (0..=1439).contains(m))
            .map(|m| m as u16);
        let last_minute = last_min
            .filter(|m| (0..=1439).contains(m))
            .map(|m| m as u16);
        let (first_minute, last_minute) = match (first_minute, last_minute) {
            (Some(f), Some(l)) if f > l => (Some(l), Some(f)),
            pair => pair,
        };
        let bucket = ReadingActivityBucket {
            seconds: (seconds.min(MAX_DEVICE_DAY_SECONDS)) as u64,
            hours,
            first_minute,
            last_minute,
        };
        out.entry(device_id)
            .or_default()
            .entry(date_key)
            .or_default()
            .insert(book_hash, bucket);
    }
    Ok(out)
}

/// Merge incoming per-device G-Counter buckets into SQLite idempotently (element-wise max/min).
pub(crate) fn merge_portable_reading_activity(
    conn: &Connection,
    incoming: &PortableReadingActivity,
) -> PortableResult<()> {
    if incoming.is_empty() {
        return Ok(());
    }
    for (device_id, by_date) in incoming {
        for (date_key, by_book) in by_date {
            for (book_hash, inc) in by_book {
                if inc.seconds == 0 {
                    continue;
                }
                let existing: Option<(i64, String, Option<i64>, Option<i64>)> = conn
                    .query_row(
                        "SELECT seconds, hours_json, first_minute, last_minute
                         FROM reading_activity_devices
                         WHERE device_id = ?1 AND date_key = ?2 AND book_hash = ?3",
                        params![device_id, date_key, book_hash],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                    .optional()?;
                let (prev_sec, mut hours, prev_first, prev_last) = match existing {
                    Some((s, h_raw, fm, lm)) => (
                        s.max(0) as u64,
                        serde_json::from_str::<BTreeMap<String, u64>>(&h_raw).unwrap_or_default(),
                        fm.filter(|m| (0..=1439).contains(m)).map(|m| m as u16),
                        lm.filter(|m| (0..=1439).contains(m)).map(|m| m as u16),
                    ),
                    None => (0, BTreeMap::new(), None, None),
                };
                for (hr, h_sec) in &inc.hours {
                    if *h_sec > 0 {
                        let slot = hours.entry(hr.clone()).or_insert(0);
                        *slot = (*slot).max(*h_sec).min(MAX_DEVICE_DAY_SECONDS as u64);
                    }
                }
                let merged_sec = prev_sec.max(inc.seconds).min(MAX_DEVICE_DAY_SECONDS as u64);
                let merged_first = match (prev_first, inc.first_minute) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (Some(a), None) | (None, Some(a)) => Some(a),
                    (None, None) => None,
                };
                let merged_last = match (prev_last, inc.last_minute) {
                    (Some(a), Some(b)) => Some(a.max(b)),
                    (Some(a), None) | (None, Some(a)) => Some(a),
                    (None, None) => None,
                };
                let hours_json = serde_json::to_string(&hours)
                    .map_err(|e| PortableError::storage_error(format!("无法序列化小时分布：{e}")))?;
                conn.execute(
                    "INSERT INTO reading_activity_devices(
                         device_id, date_key, book_hash, seconds, hours_json, first_minute, last_minute
                     )
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(device_id, date_key, book_hash) DO UPDATE SET
                       seconds = excluded.seconds,
                       hours_json = excluded.hours_json,
                       first_minute = excluded.first_minute,
                       last_minute = excluded.last_minute",
                    params![
                        device_id,
                        date_key,
                        book_hash,
                        merged_sec as i64,
                        hours_json,
                        merged_first.map(i64::from),
                        merged_last.map(i64::from),
                    ],
                )?;
            }
        }
    }
    Ok(())
}

pub fn load_snapshot(conn: &Connection) -> PortableResult<ReadingLetterSnapshot> {
    let mut days: BTreeMap<String, DayReadingRecord> = BTreeMap::new();
    let mut stmt = conn.prepare(
        "SELECT date_key, book_hash, seconds, hours_json, first_minute, last_minute
         FROM reading_activity_devices",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<i64>>(4)?,
            row.get::<_, Option<i64>>(5)?,
        ))
    })?;

    for row in rows {
        let (dk, bh, sec, hours_raw, first_min, last_min) = row?;
        let hours: BTreeMap<String, i64> = serde_json::from_str(&hours_raw).unwrap_or_default();
        let entry = days.entry(dk).or_default();
        if sec > 0 {
            *entry.books.entry(bh).or_insert(0) += sec;
        }
        for (hr, h_sec) in hours {
            if h_sec > 0 {
                *entry.hours.entry(hr).or_insert(0) += h_sec;
            }
        }
        if let Some(fm) = first_min {
            entry.first_minute = Some(entry.first_minute.map_or(fm, |v| v.min(fm)));
        }
        if let Some(lm) = last_min {
            entry.last_minute = Some(entry.last_minute.map_or(lm, |v| v.max(lm)));
        }
    }

    let meta = load_meta_opt::<LetterMetaBlob>(conn, KEY_LETTER_META)?.unwrap_or_default();
    let state = load_meta_opt::<ReadingLetterState>(conn, KEY_LETTER_STATE)?.unwrap_or_default();
    let preview_mode = load_meta_opt::<String>(conn, KEY_LETTER_PREVIEW)?
        .filter(|s| matches!(s.as_str(), "monthly" | "annual" | "empty"));

    Ok(ReadingLetterSnapshot {
        log: ReadingLogData {
            version: 1,
            days,
            book_meta: meta.book_meta,
            longest_by_month: meta.longest_by_month,
        },
        state,
        preview_mode,
    })
}

pub fn record_delta(conn: &mut Connection, input: &RecordDeltaInput) -> PortableResult<()> {
    let sec = input.seconds.min(MAX_DELTA_SECONDS);
    if input.book_key.trim().is_empty() || sec < MIN_DELTA_SECONDS {
        return Ok(());
    }
    let tx = conn.transaction()?;
    let device_id = ensure_installation_id_on_connection(&tx)?;

    let existing: Option<(i64, String, Option<i64>, Option<i64>)> = tx
        .query_row(
            "SELECT seconds, hours_json, first_minute, last_minute
             FROM reading_activity_devices
             WHERE device_id = ?1 AND date_key = ?2 AND book_hash = ?3",
            params![&device_id, &input.date_key, &input.book_key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;

    let (prev_sec, mut hours, prev_first, prev_last) = match existing {
        Some((s, h_raw, fm, lm)) => (
            s,
            serde_json::from_str::<BTreeMap<String, i64>>(&h_raw).unwrap_or_default(),
            fm,
            lm,
        ),
        None => (0, BTreeMap::new(), None, None),
    };

    let next_sec = (prev_sec + sec).min(MAX_DEVICE_DAY_SECONDS);
    let slot = hours.entry(input.hour_key.clone()).or_insert(0);
    *slot = (*slot + sec).min(MAX_DEVICE_DAY_SECONDS);
    let hours_json = serde_json::to_string(&hours)
        .map_err(|e| PortableError::storage_error(format!("无法序列化小时分布：{e}")))?;
    let next_first = Some(prev_first.map_or(input.minute_of_day, |v| v.min(input.minute_of_day)));
    let next_last = Some(prev_last.map_or(input.minute_of_day, |v| v.max(input.minute_of_day)));

    tx.execute(
        "INSERT INTO reading_activity_devices(
             device_id, date_key, book_hash, seconds, hours_json, first_minute, last_minute
         )
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(device_id, date_key, book_hash) DO UPDATE SET
           seconds = excluded.seconds,
           hours_json = excluded.hours_json,
           first_minute = excluded.first_minute,
           last_minute = excluded.last_minute",
        params![
            device_id,
            input.date_key,
            input.book_key,
            next_sec,
            hours_json,
            next_first,
            next_last,
        ],
    )?;

    let mut meta = load_meta_opt::<LetterMetaBlob>(&tx, KEY_LETTER_META)?.unwrap_or_default();
    let snap = meta.book_meta.entry(input.book_key.clone()).or_default();
    if !input.title.is_empty() {
        snap.title = input.title.clone();
    }
    if !input.creator.is_empty() {
        snap.creator = input.creator.clone();
    }
    let cand_session = input.session_seconds.max(sec);
    let replace_longest = meta
        .longest_by_month
        .get(&input.month_key)
        .is_none_or(|prev| cand_session > prev.seconds);
    if replace_longest {
        meta.longest_by_month.insert(
            input.month_key.clone(),
            LongestSessionRecord {
                day: input.day_of_month,
                book_key: input.book_key.clone(),
                seconds: cand_session,
            },
        );
    }
    save_meta(&tx, KEY_LETTER_META, &meta)?;
    tx.commit()?;
    Ok(())
}

pub fn mark_finished(conn: &mut Connection, input: &MarkFinishedInput) -> PortableResult<()> {
    if input.book_key.trim().is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    let mut meta = load_meta_opt::<LetterMetaBlob>(&tx, KEY_LETTER_META)?.unwrap_or_default();
    let snap = meta.book_meta.entry(input.book_key.clone()).or_default();
    if snap.finished_month.is_none() {
        if !input.title.is_empty() {
            snap.title = input.title.clone();
        }
        if !input.creator.is_empty() {
            snap.creator = input.creator.clone();
        }
        snap.finished_month = Some(input.month_key.clone());
        save_meta(&tx, KEY_LETTER_META, &meta)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn save_state(conn: &Connection, state: &ReadingLetterState) -> PortableResult<()> {
    save_meta(conn, KEY_LETTER_STATE, state)
}

#[tauri::command]
pub async fn reading_letter_load(app: AppHandle) -> PortableResult<ReadingLetterSnapshot> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<PortableStateManager>();
        with_store(&app, &manager, |store| store.with_connection_mut(|c| load_snapshot(c)))
    })
    .await
    .map_err(|e| PortableError::storage_error(format!("读取阅读来信任务失败：{e}")))?
}

#[tauri::command]
pub async fn reading_letter_record_delta(
    app: AppHandle,
    input: RecordDeltaInput,
) -> PortableResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<PortableStateManager>();
        with_store(&app, &manager, |store| {
            // A queued flush must not recreate activity after a move or deletion.
            if store.binding_raw(&input.book_key)?.is_none() { return Ok(()); }
            store.with_connection_mut(|c| record_delta(c, &input))
        })
    })
    .await
    .map_err(|e| PortableError::storage_error(format!("记录阅读时长任务失败：{e}")))?
}

#[tauri::command]
pub async fn reading_letter_mark_finished(
    app: AppHandle,
    input: MarkFinishedInput,
) -> PortableResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<PortableStateManager>();
        with_store(&app, &manager, |store| {
            if store.binding_raw(&input.book_key)?.is_none() { return Ok(()); }
            store.with_connection_mut(|c| mark_finished(c, &input))
        })
    })
    .await
    .map_err(|e| PortableError::storage_error(format!("标记读完任务失败：{e}")))?
}

#[tauri::command]
pub async fn reading_letter_save_state(
    app: AppHandle,
    state: ReadingLetterState,
) -> PortableResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<PortableStateManager>();
        with_store(&app, &manager, |store| {
            let bound = store.locally_bound_hashes()?;
            let mut state = state;
            state.annual_choices.retain(|_, choice| choice.book_key.is_empty() || bound.contains(&choice.book_key));
            store.with_connection_mut(|c| save_state(c, &state))
        })
    })
    .await
    .map_err(|e| PortableError::storage_error(format!("保存来信状态任务失败：{e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable_state::PortableStore;

    #[test]
    fn private_shelf_move_and_delete_scrub_public_reading_letters() {
        let dir = tempfile::tempdir().unwrap();
        let mut public = PortableStore::open(&dir.path().join("public.sqlite3")).unwrap();
        let mut private = PortableStore::open(&dir.path().join("private.sqlite3")).unwrap();
        let secret = "a".repeat(64);
        let other = "b".repeat(64);
        for hash in [&secret, &other] {
            public.publish_linked_imports(
                vec![serde_json::json!({
                    "contentHash": hash, "title": "Book", "creator": "Author", "fileName": "book.epub",
                    "addedAtMs": 1, "lastReadAtMs": 0, "spineIndex": 0, "page": 0, "progressPct": 0, "isNew": true,
                })],
                vec![(hash.clone(), "{}".into())], vec![hash.clone()], vec![], &[],
            ).unwrap();
        }
        public.with_connection_mut(|conn| {
            for (hash, month, hour) in [(&secret, "2026-10", "21"), (&other, "2026-11", "22")] {
                record_delta(conn, &RecordDeltaInput {
                    date_key: format!("{month}-01"), month_key: month.into(), hour_key: hour.into(),
                    minute_of_day: 123, day_of_month: 1, book_key: hash.clone(), title: hash.clone(), creator: "Author".into(),
                    seconds: 30, session_seconds: 30,
                })?;
            }
            let mut state = ReadingLetterState::default();
            state.paper_tone = Some("sepia".into());
            state.annual_choices.insert("2026".into(), AnnualChoice { book_key: secret.clone(), epigraph: "Secret quote".into() });
            save_state(conn, &state)
        }).unwrap();

        public.move_local_book(&mut private, &secret, "{}", || true).unwrap();
        let snapshot = public.with_connection_mut(|conn| load_snapshot(conn)).unwrap();
        assert!(!snapshot.log.days.contains_key("2026-10-01"));
        assert_eq!(snapshot.log.days["2026-11-01"].books[&other], 30);
        assert!(!snapshot.log.book_meta.contains_key(&secret));
        assert!(!snapshot.log.longest_by_month.contains_key("2026-10"));
        assert!(snapshot.state.annual_choices.is_empty());
        assert_eq!(snapshot.state.paper_tone.as_deref(), Some("sepia"));

        public.hide_linked_record(&other).unwrap();
        let snapshot = public.with_connection_mut(|conn| load_snapshot(conn)).unwrap();
        assert!(snapshot.log.days.is_empty());
        assert!(snapshot.log.book_meta.is_empty());
        assert!(snapshot.log.longest_by_month.is_empty());
    }

    #[test]
    fn reading_activity_and_letter_state_round_trip() {
        let mut store = PortableStore::open_in_memory().unwrap();
        store
            .with_connection_mut(|conn| {
                // Ignores sub-threshold delta; clamps > 180s delta.
                record_delta(
                    conn,
                    &RecordDeltaInput {
                        date_key: "2026-10-12".into(),
                        month_key: "2026-10".into(),
                        hour_key: "21".into(),
                        minute_of_day: 21 * 60 + 35,
                        day_of_month: 12,
                        book_key: "hash-a".into(),
                        title: "白鲸".into(),
                        creator: "梅尔维尔".into(),
                        seconds: 3,
                        session_seconds: 3,
                    },
                )?;
                record_delta(
                    conn,
                    &RecordDeltaInput {
                        date_key: "2026-10-12".into(),
                        month_key: "2026-10".into(),
                        hour_key: "21".into(),
                        minute_of_day: 21 * 60 + 40,
                        day_of_month: 12,
                        book_key: "hash-a".into(),
                        title: "白鲸".into(),
                        creator: "梅尔维尔".into(),
                        seconds: 500,
                        session_seconds: 1200,
                    },
                )?;
                mark_finished(
                    conn,
                    &MarkFinishedInput {
                        book_key: "hash-a".into(),
                        title: "白鲸".into(),
                        creator: "梅尔维尔".into(),
                        month_key: "2026-10".into(),
                    },
                )?;
                let mut state = ReadingLetterState::default();
                state.opened_on_day_by_period.insert("2026-10".into(), "2026-11-01".into());
                state.paper_tone = Some("sepia".into());
                save_state(conn, &state)?;
                save_meta(conn, KEY_LETTER_PREVIEW, &"monthly".to_string())?;

                let snap = load_snapshot(conn)?;
                assert_eq!(snap.log.days["2026-10-12"].books["hash-a"], MAX_DELTA_SECONDS);
                assert_eq!(snap.log.days["2026-10-12"].hours["21"], MAX_DELTA_SECONDS);
                assert_eq!(snap.log.longest_by_month["2026-10"].seconds, 1200);
                assert_eq!(snap.log.book_meta["hash-a"].finished_month.as_deref(), Some("2026-10"));
                assert_eq!(snap.state.paper_tone.as_deref(), Some("sepia"));
                assert_eq!(snap.preview_mode.as_deref(), Some("monthly"));
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn multi_device_reading_activity_g_counter_sums_across_devices_and_is_idempotent() {
        let mut store = PortableStore::open_in_memory().unwrap();
        let hash = "a".repeat(64);
        let dev_a = "00000000-0000-4000-8000-000000000001";
        let dev_b = "00000000-0000-4000-8000-000000000002";

        let incoming_a = BTreeMap::from([(
            dev_a.to_string(),
            BTreeMap::from([(
                "2026-10-12".to_string(),
                BTreeMap::from([(
                    hash.clone(),
                    ReadingActivityBucket {
                        seconds: 300,
                        hours: BTreeMap::from([("20".into(), 300)]),
                        first_minute: Some(1200),
                        last_minute: Some(1205),
                    },
                )]),
            )]),
        )]);
        let incoming_b = BTreeMap::from([(
            dev_b.to_string(),
            BTreeMap::from([(
                "2026-10-12".to_string(),
                BTreeMap::from([(
                    hash.clone(),
                    ReadingActivityBucket {
                        seconds: 450,
                        hours: BTreeMap::from([("20".into(), 150), ("21".into(), 300)]),
                        first_minute: Some(1240),
                        last_minute: Some(1270),
                    },
                )]),
            )]),
        )]);

        store
            .with_connection_mut(|conn| {
                merge_portable_reading_activity(conn, &incoming_a)?;
                merge_portable_reading_activity(conn, &incoming_b)?;
                // Repeating the exact same merge is idempotent (must not double-count!).
                merge_portable_reading_activity(conn, &incoming_a)?;

                let snap = load_snapshot(conn)?;
                let day = &snap.log.days["2026-10-12"];
                assert_eq!(day.books[&hash], 750);
                assert_eq!(day.hours["20"], 450);
                assert_eq!(day.hours["21"], 300);
                assert_eq!(day.first_minute, Some(1200));
                assert_eq!(day.last_minute, Some(1270));

                let exported = export_portable_reading_activity(conn)?;
                assert_eq!(exported[dev_a]["2026-10-12"][&hash].seconds, 300);
                assert_eq!(exported[dev_b]["2026-10-12"][&hash].seconds, 450);
                Ok(())
            })
            .unwrap();
    }
}
