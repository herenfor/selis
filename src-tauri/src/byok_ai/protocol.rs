//! Multi-protocol URL validation, request builders, and stream decoding for BYOK AI.

use reqwest::{
    header::{self, HeaderValue},
    Url,
};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use zeroize::Zeroizing;

use super::config::{MAX_BASE_URL_CHARS, MAX_MODEL_CHARS};

pub(super) const MAX_REQUEST_BYTES: usize = 512 * 1024;
const MAX_MODELS_RETURNED: usize = 500;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum ByokAiProtocol {
    #[default]
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "openai-chat")]
    OpenAiChat,
    #[serde(rename = "openai-responses")]
    OpenAiResponses,
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "gemini")]
    Gemini,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ResolvedProtocol {
    OpenAiChat,
    OpenAiResponses,
    Anthropic,
    Gemini,
}



#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ByokChatMessage {
    pub role: String,
    pub content: String,
}

fn ip_is_link_local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(addr) => addr.octets()[0] == 169 && addr.octets()[1] == 254,
        IpAddr::V6(addr) => {
            let first = addr.segments()[0];
            (first & 0xffc0) == 0xfe80
                || addr.to_ipv4_mapped().is_some_and(|v4| ip_is_link_local(IpAddr::V4(v4)))
        }
    }
}

fn ip_is_private_lan(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(addr) => {
            let [a, b, _, _] = addr.octets();
            a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168)
        }
        IpAddr::V6(addr) => {
            if let Some(v4) = addr.to_ipv4_mapped() {
                return ip_is_private_lan(IpAddr::V4(v4));
            }
            (addr.segments()[0] & 0xfe00) == 0xfc00
        }
    }
}

fn host_is_loopback(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let candidate = host.trim_start_matches('[').trim_end_matches(']');
    candidate.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

fn host_is_local_network(host: &str) -> bool {
    if host_is_loopback(host) {
        return true;
    }
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower.ends_with(".local") || lower.ends_with(".lan") {
        return true;
    }
    let candidate = host.trim_start_matches('[').trim_end_matches(']');
    candidate.parse::<IpAddr>().is_ok_and(ip_is_private_lan)
}

/// Validate a BYOK base URL. Public endpoints always require HTTPS; plain HTTP
/// and keyless access are allowed for loopback and private LAN gateways
/// (Ollama, vLLM, LM Studio, home LAN relays), while link-local and unspecified
/// addresses remain blocked.
pub(super) fn validate_base_url(base_url: &str) -> Result<Url, &'static str> {
    if base_url.is_empty()
        || base_url.len() > MAX_BASE_URL_CHARS
        || base_url.contains('\\')
        || base_url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("invalid-config");
    }
    let url = Url::parse(base_url).map_err(|_| "invalid-config")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid-config");
    }
    let host = url.host_str().ok_or("invalid-config")?;
    let host_ip = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
        .ok();
    if host_ip.is_some_and(|ip| ip_is_link_local(ip) || ip.is_unspecified()) {
        return Err("invalid-config");
    }
    if url.scheme() == "http" && !host_is_local_network(host) {
        return Err("https-required");
    }
    Ok(url)
}

pub(super) fn url_is_local_network(url: &Url) -> bool {
    url.host_str().is_some_and(host_is_local_network)
}


fn resolve_protocol(configured: ByokAiProtocol, url: &Url) -> ResolvedProtocol {
    match configured {
        ByokAiProtocol::OpenAiChat => ResolvedProtocol::OpenAiChat,
        ByokAiProtocol::OpenAiResponses => ResolvedProtocol::OpenAiResponses,
        ByokAiProtocol::Anthropic => ResolvedProtocol::Anthropic,
        ByokAiProtocol::Gemini => ResolvedProtocol::Gemini,
        ByokAiProtocol::Auto => {
            let path = url.path().trim_end_matches('/');
            let host = url.host_str().unwrap_or("").to_ascii_lowercase();
            if path.ends_with("/responses") {
                ResolvedProtocol::OpenAiResponses
            } else if path.ends_with("/messages") || host.contains("anthropic.com") {
                ResolvedProtocol::Anthropic
            } else if path.contains(":generateContent")
                || path.contains(":streamGenerateContent")
                || host.contains("generativelanguage.googleapis.com")
            {
                ResolvedProtocol::Gemini
            } else {
                ResolvedProtocol::OpenAiChat
            }
        }
    }
}

/// Resolve endpoint URL for OpenAI Chat, OpenAI Responses, Anthropic Messages,
/// or Google Gemini, accepting both a base URL like `.../v1` and a full path.
pub(super) fn protocol_endpoint_url(
    base_url: &str,
    configured: ByokAiProtocol,
    model: &str,
    stream: bool,
) -> Result<(ResolvedProtocol, Url), &'static str> {
    let mut url = validate_base_url(base_url)?;
    let protocol = resolve_protocol(configured, &url);
    let path = url.path().trim_end_matches('/').to_string();
    match protocol {
        ResolvedProtocol::OpenAiChat => {
            let normalized = if path.ends_with("/chat/completions") {
                path
            } else if path.is_empty() {
                "/chat/completions".to_string()
            } else {
                format!("{path}/chat/completions")
            };
            url.set_path(&normalized);
        }
        ResolvedProtocol::OpenAiResponses => {
            let normalized = if path.ends_with("/responses") {
                path
            } else if path.is_empty() {
                "/responses".to_string()
            } else {
                format!("{path}/responses")
            };
            url.set_path(&normalized);
        }
        ResolvedProtocol::Anthropic => {
            let normalized = if path.ends_with("/messages") {
                path
            } else if path.is_empty() {
                "/v1/messages".to_string()
            } else {
                format!("{path}/messages")
            };
            url.set_path(&normalized);
        }
        ResolvedProtocol::Gemini => {
            let action = if stream { "streamGenerateContent" } else { "generateContent" };
            let normalized = if path.contains(":generateContent") || path.contains(":streamGenerateContent") {
                path
            } else {
                let model_id = model.trim().trim_start_matches("models/");
                if path.is_empty() {
                    format!("/v1beta/models/{model_id}:{action}")
                } else {
                    format!("{path}/models/{model_id}:{action}")
                }
            };
            url.set_path(&normalized);
            if stream {
                url.set_query(Some("alt=sse"));
            }
        }
    }
    Ok((protocol, url))
}

pub(super) fn models_endpoint_url(
    base_url: &str,
    configured: ByokAiProtocol,
) -> Result<(ResolvedProtocol, Url), &'static str> {
    let mut url = validate_base_url(base_url)?;
    let protocol = resolve_protocol(configured, &url);
    let raw_path = url.path().trim_end_matches('/');
    let stripped = if let Some(prefix) = raw_path.strip_suffix("/chat/completions") {
        prefix
    } else if let Some(prefix) = raw_path.strip_suffix("/responses") {
        prefix
    } else if let Some(prefix) = raw_path.strip_suffix("/messages") {
        prefix
    } else if let Some(idx) = raw_path.find("/models/") {
        &raw_path[..idx]
    } else {
        raw_path
    }
    .trim_end_matches('/');

    let normalized = if stripped.ends_with("/models") {
        stripped.to_string()
    } else if stripped.is_empty() {
        match protocol {
            ResolvedProtocol::Gemini => "/v1beta/models".to_string(),
            _ => "/v1/models".to_string(),
        }
    } else {
        format!("{stripped}/models")
    };
    url.set_path(&normalized);
    url.set_query(None);
    Ok((protocol, url))
}

pub(super) fn parse_model_ids(bytes: &[u8]) -> Result<Vec<String>, &'static str> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| "invalid-response")?;
    let mut out = Vec::new();
    let mut push_id = |raw: &str| {
        if out.len() >= MAX_MODELS_RETURNED {
            return;
        }
        let cleaned = raw.trim().trim_start_matches("models/").trim();
        if cleaned.is_empty()
            || cleaned.chars().count() > MAX_MODEL_CHARS
            || cleaned.chars().any(char::is_control)
        {
            return;
        }
        if !out.iter().any(|existing: &String| existing == cleaned) {
            out.push(cleaned.to_string());
        }
    };

    let collect_items = |items: &[serde_json::Value], push: &mut dyn FnMut(&str)| {
        for item in items {
            if let Some(s) = item.as_str() {
                push(s);
            } else if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                push(id);
            } else if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                push(name);
            }
        }
    };

    if let Some(data) = value.get("data").and_then(|v| v.as_array()) {
        collect_items(data, &mut push_id);
    } else if let Some(models) = value.get("models").and_then(|v| v.as_array()) {
        collect_items(models, &mut push_id);
    } else if let Some(items) = value.as_array() {
        collect_items(items, &mut push_id);
    }
    Ok(out)
}


pub(super) fn validate_messages(messages: &[ByokChatMessage]) -> Result<(), &'static str> {
    if messages.is_empty() || messages.len() > 64 {
        return Err("invalid-request");
    }
    for message in messages {
        let role = message.role.as_str();
        if !matches!(role, "system" | "user" | "assistant" | "developer")
            || message.content.trim().is_empty()
            || message.content.len() > MAX_REQUEST_BYTES
        {
            return Err("invalid-request");
        }
    }
    Ok(())
}


fn split_system_and_dialogue(messages: &[ByokChatMessage]) -> (Option<String>, Vec<(&str, &str)>) {
    let mut system_parts = Vec::new();
    let mut dialogue = Vec::new();
    for msg in messages {
        if matches!(msg.role.as_str(), "system" | "developer") {
            system_parts.push(msg.content.as_str());
        } else {
            dialogue.push((msg.role.as_str(), msg.content.as_str()));
        }
    }
    let system = if system_parts.is_empty() {
        None
    } else {
        Some(system_parts.join("\n\n"))
    };
    (system, dialogue)
}

pub(super) fn protocol_request_body(
    protocol: ResolvedProtocol,
    model: &str,
    messages: &[ByokChatMessage],
    stream: bool,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
    reasoning_effort: Option<&str>,
) -> Result<Vec<u8>, &'static str> {
    let valid_temp = temperature.filter(|v| v.is_finite() && (0.0..=2.0).contains(v));
    let valid_max = max_tokens.filter(|v| *v > 0);
    let effort = reasoning_effort.map(str::trim).filter(|s| !s.is_empty());
    let mut body = serde_json::Map::new();

    match protocol {
        ResolvedProtocol::OpenAiChat => {
            body.insert("model".into(), serde_json::Value::String(model.to_string()));
            body.insert(
                "messages".into(),
                serde_json::to_value(messages).map_err(|_| "invalid-request")?,
            );
            body.insert("stream".into(), serde_json::Value::Bool(stream));
            if let Some(value) = valid_temp {
                body.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = valid_max {
                body.insert("max_tokens".into(), serde_json::json!(value));
            }
            if let Some(value) = effort {
                body.insert("reasoning_effort".into(), serde_json::Value::String(value.to_string()));
            }
        }
        ResolvedProtocol::OpenAiResponses => {
            let (instructions, dialogue) = split_system_and_dialogue(messages);
            body.insert("model".into(), serde_json::Value::String(model.to_string()));
            if let Some(inst) = instructions {
                body.insert("instructions".into(), serde_json::Value::String(inst));
            }
            let input: Vec<serde_json::Value> = dialogue
                .into_iter()
                .map(|(role, content)| serde_json::json!({ "role": role, "content": content }))
                .collect();
            body.insert("input".into(), serde_json::Value::Array(input));
            body.insert("stream".into(), serde_json::Value::Bool(stream));
            if let Some(value) = valid_temp {
                body.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = valid_max {
                // OpenAI Responses API enforces a minimum of 16 output tokens.
                body.insert("max_output_tokens".into(), serde_json::json!(value.max(16)));
            }
            if let Some(value) = effort {
                body.insert("reasoning".into(), serde_json::json!({ "effort": value }));
            }
        }
        ResolvedProtocol::Anthropic => {
            let (system, dialogue) = split_system_and_dialogue(messages);
            body.insert("model".into(), serde_json::Value::String(model.to_string()));
            if let Some(sys) = system {
                body.insert("system".into(), serde_json::Value::String(sys));
            }
            let mapped: Vec<serde_json::Value> = dialogue
                .into_iter()
                .map(|(role, content)| serde_json::json!({ "role": role, "content": content }))
                .collect();
            body.insert("messages".into(), serde_json::Value::Array(mapped));
            body.insert("max_tokens".into(), serde_json::json!(valid_max.unwrap_or(2048)));
            body.insert("stream".into(), serde_json::Value::Bool(stream));
            if let Some(value) = valid_temp {
                body.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = effort.filter(|v| *v != "none") {
                body.insert("output_config".into(), serde_json::json!({ "effort": value }));
            }
        }
        ResolvedProtocol::Gemini => {
            let (system, dialogue) = split_system_and_dialogue(messages);
            if let Some(sys) = system {
                body.insert(
                    "systemInstruction".into(),
                    serde_json::json!({ "parts": [{ "text": sys }] }),
                );
            }
            let contents: Vec<serde_json::Value> = dialogue
                .into_iter()
                .map(|(role, content)| {
                    let g_role = if role == "assistant" { "model" } else { "user" };
                    serde_json::json!({ "role": g_role, "parts": [{ "text": content }] })
                })
                .collect();
            body.insert("contents".into(), serde_json::Value::Array(contents));
            let mut gen_cfg = serde_json::Map::new();
            if let Some(value) = valid_temp {
                gen_cfg.insert("temperature".into(), serde_json::json!(value));
            }
            if let Some(value) = valid_max {
                gen_cfg.insert("maxOutputTokens".into(), serde_json::json!(value));
            }
            if let Some(value) = effort {
                if value == "none" {
                    gen_cfg.insert("thinkingConfig".into(), serde_json::json!({ "thinkingBudget": 0 }));
                } else {
                    gen_cfg.insert(
                        "thinkingConfig".into(),
                        serde_json::json!({ "thinkingLevel": value.to_ascii_uppercase() }),
                    );
                }
            }
            if !gen_cfg.is_empty() {
                body.insert("generationConfig".into(), serde_json::Value::Object(gen_cfg));
            }
        }
    }

    let bytes = serde_json::to_vec(&serde_json::Value::Object(body)).map_err(|_| "invalid-request")?;
    if bytes.len() > MAX_REQUEST_BYTES {
        return Err("request-too-large");
    }
    Ok(bytes)
}

pub(super) fn apply_protocol_headers(
    mut request: reqwest::RequestBuilder,
    protocol: ResolvedProtocol,
    key: Option<&Zeroizing<String>>,
) -> Result<reqwest::RequestBuilder, String> {
    match protocol {
        ResolvedProtocol::OpenAiChat | ResolvedProtocol::OpenAiResponses => {
            if let Some(secret) = key {
                let auth = Zeroizing::new(format!("Bearer {}", secret.as_str()));
                let header = HeaderValue::from_str(&auth).map_err(|_| "invalid-config".to_string())?;
                request = request.header(header::AUTHORIZATION, header);
            }
        }
        ResolvedProtocol::Anthropic => {
            request = request.header("anthropic-version", "2023-06-01");
            if let Some(secret) = key {
                let header = HeaderValue::from_str(secret.as_str()).map_err(|_| "invalid-config".to_string())?;
                request = request.header("x-api-key", header);
            }
        }
        ResolvedProtocol::Gemini => {
            if let Some(secret) = key {
                let header = HeaderValue::from_str(secret.as_str()).map_err(|_| "invalid-config".to_string())?;
                request = request.header("x-goog-api-key", header);
            }
        }
    }
    Ok(request)
}


pub(super) fn take_utf8_prefix(pending: &mut Vec<u8>) -> Option<String> {
    if pending.is_empty() {
        return None;
    }
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let result = text.to_string();
            pending.clear();
            Some(result)
        }
        Err(error) => {
            let valid = error.valid_up_to();
            if valid > 0 {
                let result = std::str::from_utf8(&pending[..valid])
                    .expect("validated UTF-8 prefix")
                    .to_string();
                pending.drain(..valid);
                Some(result)
            } else if error.error_len().is_some() {
                // A malformed sequence inside a chunk: drop one byte and keep
                // the replacement character instead of failing the stream.
                pending.remove(0);
                Some("\u{FFFD}".to_string())
            } else {
                None
            }
        }
    }
}
