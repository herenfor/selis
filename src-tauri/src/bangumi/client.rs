//! Official Bangumi API v0 (`https://api.bgm.tv`) HTTP client.
//!
//! Bangumi requires a descriptive `User-Agent` header and enforces strict caps
//! on collection comments (`<= 380` Unicode characters) and tags (`<= 10`).

use reqwest::{header, redirect::Policy, Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;

const BANGUMI_API_ORIGIN: &str = "https://api.bgm.tv";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_BANGUMI_COMMENT_CHARS: usize = 380;
const MAX_BANGUMI_TAGS: usize = 10;

static BANGUMI_CLIENT: OnceLock<Client> = OnceLock::new();

fn user_agent() -> String {
    format!(
        "herenfor/selis/{} (https://github.com/HeRenFor/selis)",
        env!("CARGO_PKG_VERSION")
    )
}

fn client() -> Result<Client, String> {
    if let Some(existing) = BANGUMI_CLIENT.get() {
        return Ok(existing.clone());
    }
    let created = Client::builder()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .user_agent(user_agent())
        .build()
        .map_err(|_| "network".to_string())?;
    let _ = BANGUMI_CLIENT.set(created.clone());
    Ok(created)
}

fn map_status(status: StatusCode) -> String {
    match status.as_u16() {
        401 | 403 => "unauthorized".to_string(),
        404 => "not-found".to_string(),
        429 => "rate-limited".to_string(),
        code if status.is_redirection() => format!("redirect-blocked-{code}"),
        code => format!("http-{code}"),
    }
}

fn map_transport(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "timeout".to_string()
    } else {
        "network".to_string()
    }
}

async fn read_bounded_bytes(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|err| map_transport(&err))? {
        if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err("response-too-large".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn bearer_header(token: &str) -> Result<header::HeaderValue, String> {
    header::HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|_| "invalid-token".to_string())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BangumiUserProfile {
    pub id: u64,
    pub username: String,
    pub nickname: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BangumiBookItem {
    pub id: u64,
    pub name: String,
    pub name_cn: String,
    pub date: Option<String>,
    pub image: Option<String>,
    pub score: Option<f64>,
    pub score_total: Option<u64>,
    pub rank: Option<u64>,
    pub summary: Option<String>,
    pub volumes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BangumiUserCollection {
    pub subject_id: u64,
    pub collection_type: u8,
    pub rate: u8,
    pub comment: String,
    pub tags: Vec<String>,
    pub vol_status: Option<u64>,
    pub private: bool,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BangumiSubjectCollectionDto {
    pub subject: BangumiBookItem,
    pub collection: Option<BangumiUserCollection>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushBangumiCollectionInput {
    pub subject_id: u64,
    pub collection_type: u8,
    pub rate: u8,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub vol_status: Option<u64>,
    #[serde(default)]
    pub private: bool,
}

#[derive(Deserialize)]
struct RawAvatar {
    #[serde(default)]
    medium: Option<String>,
    #[serde(default)]
    large: Option<String>,
    #[serde(default)]
    small: Option<String>,
}

#[derive(Deserialize)]
struct RawMe {
    id: u64,
    username: String,
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    avatar: Option<RawAvatar>,
}

#[derive(Deserialize)]
struct RawImages {
    #[serde(default)]
    common: Option<String>,
    #[serde(default)]
    medium: Option<String>,
    #[serde(default)]
    large: Option<String>,
    #[serde(default)]
    small: Option<String>,
}

#[derive(Deserialize)]
struct RawRating {
    #[serde(default)]
    score: Option<f64>,
    #[serde(default)]
    total: Option<u64>,
    #[serde(default)]
    rank: Option<u64>,
}

#[derive(Deserialize)]
struct RawSearchItem {
    id: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    name_cn: String,
    #[serde(default)]
    date: Option<String>,
    #[serde(default)]
    image: Option<String>,
    #[serde(default)]
    images: Option<RawImages>,
    #[serde(default)]
    score: Option<f64>,
    #[serde(default)]
    rating: Option<RawRating>,
    #[serde(default)]
    rank: Option<u64>,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    volumes: Option<u64>,
}

#[derive(Deserialize)]
struct RawSearchResponse {
    #[serde(default)]
    data: Vec<RawSearchItem>,
}

#[derive(Deserialize)]
struct RawCollectionResponse {
    subject_id: u64,
    #[serde(rename = "type")]
    collection_type: u8,
    #[serde(default)]
    rate: u8,
    #[serde(default)]
    comment: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    vol_status: Option<u64>,
    #[serde(default)]
    private: bool,
    #[serde(default)]
    updated_at: Option<String>,
}

fn pick_image(direct: Option<String>, images: Option<RawImages>) -> Option<String> {
    let from_images = images.and_then(|imgs| {
        imgs.common
            .filter(|s| !s.is_empty())
            .or_else(|| imgs.medium.filter(|s| !s.is_empty()))
            .or_else(|| imgs.large.filter(|s| !s.is_empty()))
            .or_else(|| imgs.small.filter(|s| !s.is_empty()))
    });
    direct.filter(|s| !s.is_empty()).or(from_images)
}

fn map_raw_book(item: RawSearchItem) -> BangumiBookItem {
    let score = item
        .score
        .or_else(|| item.rating.as_ref().and_then(|r| r.score))
        .filter(|value| value.is_finite() && *value > 0.0);
    let score_total = item.rating.as_ref().and_then(|r| r.total);
    let rank = item
        .rank
        .or_else(|| item.rating.as_ref().and_then(|r| r.rank))
        .filter(|value| *value > 0);
    BangumiBookItem {
        id: item.id,
        name: item.name,
        name_cn: item.name_cn,
        date: item.date.filter(|d| !d.trim().is_empty()),
        image: pick_image(item.image, item.images),
        score,
        score_total,
        rank,
        summary: item.summary.filter(|s| !s.trim().is_empty()),
        volumes: item.volumes.filter(|v| *v > 0),
    }
}

pub(super) async fn fetch_me(token: &str) -> Result<BangumiUserProfile, String> {
    let response = client()?
        .get(format!("{BANGUMI_API_ORIGIN}/v0/me"))
        .header(header::ACCEPT, "application/json")
        .header(header::AUTHORIZATION, bearer_header(token)?)
        .send()
        .await
        .map_err(|err| map_transport(&err))?;
    if !response.status().is_success() {
        return Err(map_status(response.status()));
    }
    let bytes = read_bounded_bytes(response).await?;
    let raw: RawMe = serde_json::from_slice(&bytes).map_err(|_| "invalid-response".to_string())?;
    let avatar_url = raw.avatar.and_then(|avatar| {
        avatar
            .medium
            .filter(|s| !s.is_empty())
            .or_else(|| avatar.large.filter(|s| !s.is_empty()))
            .or_else(|| avatar.small.filter(|s| !s.is_empty()))
    });
    let nickname = if raw.nickname.trim().is_empty() {
        raw.username.clone()
    } else {
        raw.nickname
    };
    Ok(BangumiUserProfile {
        id: raw.id,
        username: raw.username,
        nickname,
        avatar_url,
    })
}

pub(super) async fn search_books(
    token: Option<&str>,
    keyword: &str,
    limit: u8,
) -> Result<Vec<BangumiBookItem>, String> {
    let trimmed = keyword.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 128 {
        return Err("invalid-query".to_string());
    }
    let clamped_limit = limit.clamp(1, 20);
    let payload = serde_json::to_vec(&serde_json::json!({
        "keyword": trimmed,
        "sort": "match",
        "filter": {
            "type": [1]
        }
    }))
    .map_err(|_| "invalid-request".to_string())?;

    let mut req = client()?
        .post(format!(
            "{BANGUMI_API_ORIGIN}/v0/search/subjects?limit={clamped_limit}&offset=0"
        ))
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .body(payload);
    if let Some(token) = token {
        req = req.header(header::AUTHORIZATION, bearer_header(token)?);
    }
    let response = req.send().await.map_err(|err| map_transport(&err))?;
    if !response.status().is_success() {
        return Err(map_status(response.status()));
    }
    let bytes = read_bounded_bytes(response).await?;
    let parsed: RawSearchResponse =
        serde_json::from_slice(&bytes).map_err(|_| "invalid-response".to_string())?;
    Ok(parsed.data.into_iter().map(map_raw_book).collect())
}

pub(super) async fn fetch_subject_collection(
    token: Option<&str>,
    username: Option<&str>,
    subject_id: u64,
) -> Result<BangumiSubjectCollectionDto, String> {
    if subject_id == 0 {
        return Err("invalid-subject-id".to_string());
    }
    let http = client()?;
    let mut subject_req = http
        .get(format!("{BANGUMI_API_ORIGIN}/v0/subjects/{subject_id}"))
        .header(header::ACCEPT, "application/json");
    if let Some(token) = token {
        subject_req = subject_req.header(header::AUTHORIZATION, bearer_header(token)?);
    }
    let subject_res = subject_req
        .send()
        .await
        .map_err(|err| map_transport(&err))?;
    if !subject_res.status().is_success() {
        return Err(map_status(subject_res.status()));
    }
    let subject_bytes = read_bounded_bytes(subject_res).await?;
    let raw_subject: RawSearchItem =
        serde_json::from_slice(&subject_bytes).map_err(|_| "invalid-response".to_string())?;
    let subject = map_raw_book(raw_subject);

    let collection = if let (Some(token), Some(username)) = (token, username) {
        let encoded_user: String = username
            .bytes()
            .flat_map(|b| {
                if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                    vec![b as char]
                } else {
                    format!("%{b:02X}").chars().collect()
                }
            })
            .collect();
        let col_res = http
            .get(format!(
                "{BANGUMI_API_ORIGIN}/v0/users/{encoded_user}/collections/{subject_id}"
            ))
            .header(header::ACCEPT, "application/json")
            .header(header::AUTHORIZATION, bearer_header(token)?)
            .send()
            .await
            .map_err(|err| map_transport(&err))?;
        if col_res.status() == StatusCode::NOT_FOUND {
            None
        } else if !col_res.status().is_success() {
            return Err(map_status(col_res.status()));
        } else {
            let col_bytes = read_bounded_bytes(col_res).await?;
            let raw: RawCollectionResponse =
                serde_json::from_slice(&col_bytes).map_err(|_| "invalid-response".to_string())?;
            Some(BangumiUserCollection {
                subject_id: raw.subject_id,
                collection_type: raw.collection_type,
                rate: raw.rate,
                comment: raw.comment.unwrap_or_default(),
                tags: raw.tags,
                vol_status: raw.vol_status,
                private: raw.private,
                updated_at: raw.updated_at,
            })
        }
    } else {
        None
    };

    Ok(BangumiSubjectCollectionDto {
        subject,
        collection,
    })
}

pub(super) fn build_push_payload(input: &PushBangumiCollectionInput) -> Result<Vec<u8>, String> {
    if input.subject_id == 0 {
        return Err("invalid-subject-id".to_string());
    }
    if !(1..=5).contains(&input.collection_type) {
        return Err("invalid-collection-type".to_string());
    }
    if input.rate > 10 {
        return Err("invalid-rate".to_string());
    }
    let comment = input.comment.trim();
    if comment.chars().count() > MAX_BANGUMI_COMMENT_CHARS {
        return Err("comment-too-long".to_string());
    }
    let mut tags: Vec<String> = Vec::new();
    for tag in &input.tags {
        let cleaned = tag.trim();
        if !cleaned.is_empty() && !tags.iter().any(|existing| existing == cleaned) {
            tags.push(cleaned.to_string());
            if tags.len() >= MAX_BANGUMI_TAGS {
                break;
            }
        }
    }
    let mut obj = serde_json::Map::new();
    obj.insert(
        "type".to_string(),
        serde_json::Value::from(input.collection_type),
    );
    obj.insert("rate".to_string(), serde_json::Value::from(input.rate));
    obj.insert("comment".to_string(), serde_json::Value::from(comment));
    obj.insert("tags".to_string(), serde_json::Value::from(tags));
    obj.insert(
        "private".to_string(),
        serde_json::Value::from(input.private),
    );
    if let Some(vol) = input.vol_status {
        obj.insert("vol_status".to_string(), serde_json::Value::from(vol));
    }
    serde_json::to_vec(&serde_json::Value::Object(obj)).map_err(|_| "invalid-request".to_string())
}

pub(super) async fn push_collection(
    token: &str,
    input: &PushBangumiCollectionInput,
) -> Result<(), String> {
    let payload = build_push_payload(input)?;
    let response = client()?
        .post(format!(
            "{BANGUMI_API_ORIGIN}/v0/users/-/collections/{}",
            input.subject_id
        ))
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .header(header::AUTHORIZATION, bearer_header(token)?)
        .body(payload)
        .send()
        .await
        .map_err(|err| map_transport(&err))?;
    if !response.status().is_success() {
        return Err(map_status(response.status()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn push_payload_enforces_bangumi_limits_and_deduplicates_tags() {
        let valid = PushBangumiCollectionInput {
            subject_id: 12345,
            collection_type: 2,
            rate: 9,
            comment: "  很好的轻小说  ".into(),
            tags: vec!["轻小说".into(), "轻小说".into(), " 治愈 ".into(), "".into()],
            vol_status: Some(3),
            private: false,
        };
        let bytes = build_push_payload(&valid).unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(parsed["type"], 2);
        assert_eq!(parsed["rate"], 9);
        assert_eq!(parsed["comment"], "很好的轻小说");
        assert_eq!(parsed["tags"], serde_json::json!(["轻小说", "治愈"]));
        assert_eq!(parsed["vol_status"], 3);
        assert_eq!(parsed["private"], false);

        let too_long = PushBangumiCollectionInput {
            comment: "评".repeat(381),
            ..valid.clone()
        };
        assert_eq!(build_push_payload(&too_long).unwrap_err(), "comment-too-long");

        let bad_rate = PushBangumiCollectionInput {
            rate: 11,
            ..valid
        };
        assert_eq!(build_push_payload(&bad_rate).unwrap_err(), "invalid-rate");
    }

    #[test]
    fn maps_search_response_item_fallback_fields() {
        let raw: RawSearchItem = serde_json::from_value(serde_json::json!({
            "id": 999,
            "name": "Original Title",
            "name_cn": "中文标题",
            "date": "2024-05-01",
            "images": { "common": "https://lain.bgm.tv/cover.jpg" },
            "rating": { "score": 8.4, "total": 1200, "rank": 88 },
            "volumes": 4
        }))
        .unwrap();
        let mapped = map_raw_book(raw);
        assert_eq!(mapped.id, 999);
        assert_eq!(mapped.name_cn, "中文标题");
        assert_eq!(mapped.image.as_deref(), Some("https://lain.bgm.tv/cover.jpg"));
        assert_eq!(mapped.score, Some(8.4));
        assert_eq!(mapped.score_total, Some(1200));
        assert_eq!(mapped.rank, Some(88));
        assert_eq!(mapped.volumes, Some(4));
    }
}
