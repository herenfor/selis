//! Experimental AI-only transport and read-only indexed chapter access.
use super::{AiSearchHit, AiState};
use serde::Deserialize;
mod retrieval;
use std::{collections::HashMap, net::IpAddr};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager};
use tokio::sync::oneshot;

#[tauri::command]
pub(crate) async fn ai_chat_search(
    app: AppHandle,
    input: retrieval::SearchInput,
) -> Result<Vec<Vec<AiSearchHit>>, String> {
    development_only()?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<AiState>()
            .ensure(&app)?
            .with_connection(|connection| retrieval::search(connection, input))
    })
    .await
    .map_err(|error| error.to_string())?
}

static REQUESTS: LazyLock<Mutex<HashMap<String, oneshot::Sender<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn development_only() -> Result<(), String> {
    if cfg!(all(debug_assertions, windows)) {
        Ok(())
    } else {
        Err("阅读伙伴仅在 Windows AI 调试版开放".into())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatInput {
    request_id: String,
    endpoint: String,
    api_key: String,
    payload: serde_json::Value,
}

struct RequestLease(String);
impl Drop for RequestLease {
    fn drop(&mut self) {
        if let Ok(mut requests) = REQUESTS.lock() {
            requests.remove(&self.0);
        }
    }
}

fn allowed_destination(ip: IpAddr, loopback_only: bool) -> bool {
    let ip = ip.to_canonical();
    if loopback_only {
        return ip.is_loopback();
    }
    match ip {
        IpAddr::V4(ip) => !ip.is_link_local(),
        IpAddr::V6(ip) => !ip.is_unicast_link_local(),
    }
}

fn chat_endpoint(raw: &str, sends_key: bool) -> Result<reqwest::Url, String> {
    let endpoint = reqwest::Url::parse(raw).map_err(|_| "API 地址无效")?;
    if !matches!(endpoint.scheme(), "http" | "https")
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
    {
        return Err("API 地址必须为不含凭据的 HTTP(S) 地址".into());
    }
    let host = endpoint.host_str().ok_or("API 地址缺少主机")?;
    let ip = host.trim_matches(['[', ']']).parse::<IpAddr>().ok();
    if ip.is_some_and(|ip| !allowed_destination(ip, false)) {
        return Err("API 地址不能指向链路本地地址".into());
    }
    if sends_key && endpoint.scheme() == "http" && host != "localhost"
        && !ip.is_some_and(|ip| allowed_destination(ip, true))
    {
        return Err("发送 API 密钥必须使用 HTTPS，本机回环地址除外".into());
    }
    Ok(endpoint)
}

struct SafeResolver {
    loopback_only: bool,
}

impl reqwest::dns::Resolve for SafeResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_owned();
        let loopback_only = self.loopback_only;
        Box::pin(async move {
            let addrs: Vec<_> = tokio::net::lookup_host((host.as_str(), 0)).await?.collect();
            if addrs.is_empty()
                || addrs.iter().any(|addr| !allowed_destination(addr.ip(), loopback_only))
            {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "API 域名解析到不允许的地址",
                )
                .into());
            }
            let iter: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

fn is_loopback_endpoint(endpoint: &reqwest::Url) -> bool {
    endpoint.domain() == Some("localhost")
        || endpoint
            .host_str()
            .and_then(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().ok())
            .is_some_and(|ip| allowed_destination(ip, true))
}

fn chat_client(endpoint: &reqwest::Url) -> Result<reqwest::Client, String> {
    let loopback = is_loopback_endpoint(endpoint);
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(std::sync::Arc::new(SafeResolver { loopback_only: loopback }));
    if loopback {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|error| format!("无法创建 API 连接：{error}"))
}

#[tauri::command]
pub(crate) async fn ai_chat_stream(
    input: ChatInput,
    on_chunk: Channel<Vec<u8>>,
) -> Result<(), String> {
    development_only()?;
    let sends_key = !input.api_key.is_empty();
    let endpoint = chat_endpoint(&input.endpoint, sends_key)?;
    let body = serde_json::to_vec(&input.payload).map_err(|error| error.to_string())?;
    if body.len() > 1024 * 1024 || input.request_id.is_empty() {
        return Err("本次对话上下文过大，请新建对话或缩小检索范围".into());
    }
    let (tx, mut cancelled) = oneshot::channel();
    {
        let mut requests = REQUESTS.lock().map_err(|_| "对话状态不可用")?;
        if requests.contains_key(&input.request_id) {
            return Err("对话请求标识重复".into());
        }
        requests.insert(input.request_id.clone(), tx);
    }
    let _lease = RequestLease(input.request_id);
    // Admission acknowledgment also closes the cancel-before-admission race.
    on_chunk.send(Vec::new()).map_err(|_| "对话窗口已关闭")?;
    let client = chat_client(&endpoint)?;
    let request = client.post(endpoint).header("Content-Type", "application/json").body(body);
    let request = if sends_key { request.bearer_auth(input.api_key) } else { request };
    let send = async { request.send().await.map_err(|error| format!("API 连接失败：{error}")) };
    let mut response = tokio::select! {
        _ = &mut cancelled => return Err("对话已停止".into()),
        result = send => result?,
    };
    if !response.status().is_success() {
        // Do not copy provider response bodies: they can contain input text or credentials.
        return Err(format!(
            "API 请求失败（HTTP {}），请检查地址、模型和密钥",
            response.status().as_u16()
        ));
    }
    let mut received = 0usize;
    loop {
        let bytes = tokio::select! {
            _ = &mut cancelled => return Err("对话已停止".into()),
            result = response.chunk() => result.map_err(|error| format!("API 响应中断：{error}"))?,
        };
        let Some(bytes) = bytes else { break };
        received += bytes.len();
        if received > 8 * 1024 * 1024 {
            return Err("API 响应超过本次对话的大小限制".into());
        }
        for part in bytes.chunks(16 * 1024) {
            on_chunk.send(part.to_vec()).map_err(|_| "对话窗口已关闭")?;
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn ai_chat_cancel(request_id: String) -> Result<(), String> {
    development_only()?;
    if let Some(sender) = REQUESTS
        .lock()
        .map_err(|_| "对话状态不可用")?
        .remove(&request_id)
    {
        let _ = sender.send(());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn ai_chat_read_chapter(
    app: AppHandle,
    input: retrieval::ReadChapterInput,
) -> Result<retrieval::ChapterPage, String> {
    development_only()?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<AiState>()
            .ensure(&app)?
            .with_connection(|connection| retrieval::read(connection, input))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_key_requires_tls_except_on_loopback() {
        for host in ["127.0.0.1", "localhost", "[::1]"] {
            assert!(chat_endpoint(&format!("http://{host}:11434/v1/chat/completions"), true).is_ok());
        }
        assert!(chat_endpoint("http://api.example.com/v1/chat/completions", true).is_err());
        assert!(chat_endpoint("http://api.example.com/v1/chat/completions", false).is_ok());
        assert!(chat_endpoint("https://api.example.com/v1/chat/completions", true).is_ok());
        assert!(!allowed_destination("192.0.2.1".parse().unwrap(), true));
    }

    #[test]
    fn metadata_addresses_are_blocked_even_with_tls_or_without_a_key() {
        for (host, address) in [
            ("169.254.0.1", "169.254.0.1"),
            ("169.254.169.254", "169.254.169.254"),
            ("[fe80::1]", "fe80::1"),
            ("[febf::1]", "febf::1"),
            ("[::ffff:169.254.169.254]", "::ffff:169.254.169.254"),
        ] {
            assert!(!allowed_destination(address.parse().unwrap(), false));
            assert!(chat_endpoint(&format!("https://{host}/"), true).is_err());
            assert!(chat_endpoint(&format!("http://{host}/"), false).is_err());
        }
    }
}
