//! In-flight BYOK AI request cancellation registry and pooled HTTP clients.

use reqwest::{redirect::Policy, Client, Url};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::sync::watch;

use super::protocol::url_is_local_network;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_EARLY_CANCELLED_IDS: usize = 128;

#[derive(Default)]
struct RequestsState {
    active: HashMap<String, watch::Sender<bool>>,
    /// Request IDs cancelled before `begin()` arrived (e.g. rapid task switching).
    early_cancelled: VecDeque<String>,
}

#[derive(Clone, Default)]
pub struct ByokAiRequests {
    inner: Arc<Mutex<RequestsState>>,
}

impl ByokAiRequests {
    pub(super) fn begin(self: &ByokAiRequests, request_id: &str) -> Result<ActiveRequest, &'static str> {
        let mut state = self.inner.lock().map_err(|_| "busy")?;
        if let Some(pos) = state.early_cancelled.iter().position(|id| id == request_id) {
            state.early_cancelled.remove(pos);
            return Err("cancelled");
        }
        if state.active.contains_key(request_id) {
            return Err("busy");
        }
        let (sender, receiver) = watch::channel(false);
        state.active.insert(request_id.to_string(), sender);
        Ok(ActiveRequest {
            requests: self.clone(),
            request_id: request_id.to_string(),
            receiver,
        })
    }

    pub(super) fn cancel(&self, request_id: &str) -> bool {
        let Ok(mut state) = self.inner.lock() else {
            return false;
        };
        if let Some(sender) = state.active.remove(request_id) {
            sender.send_replace(true);
            return true;
        }
        if valid_request_id(request_id)
            && !state.early_cancelled.iter().any(|id| id == request_id)
        {
            if state.early_cancelled.len() >= MAX_EARLY_CANCELLED_IDS {
                state.early_cancelled.pop_front();
            }
            state.early_cancelled.push_back(request_id.to_string());
        }
        false
    }

    #[cfg(test)]
    pub(super) fn pending_count(&self) -> usize {
        self.inner.lock().map(|state| state.active.len()).unwrap_or(0)
    }
}

pub(super) struct ActiveRequest {
    requests: ByokAiRequests,
    request_id: String,
    receiver: watch::Receiver<bool>,
}

impl ActiveRequest {
    pub(super) fn is_cancelled(&self) -> bool {
        *self.receiver.borrow()
    }

    pub(super) fn subscribe(&self) -> watch::Receiver<bool> {
        self.receiver.clone()
    }

    pub(super) async fn cancelled(&mut self) {
        if *self.receiver.borrow() {
            return;
        }
        let _ = self.receiver.wait_for(|cancelled| *cancelled).await;
    }
}

impl Drop for ActiveRequest {
    fn drop(&mut self) {
        if let Ok(mut state) = self.requests.inner.lock() {
            state.active.remove(&self.request_id);
        }
    }
}


pub(super) fn valid_request_id(request_id: &str) -> bool {
    !request_id.is_empty()
        && request_id.len() <= 128
        && request_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}


static PUBLIC_BYOK_CLIENT: OnceLock<Client> = OnceLock::new();
static LOCAL_BYOK_CLIENT: OnceLock<Client> = OnceLock::new();

fn build_byok_client(local_network: bool) -> Result<Client, &'static str> {
    let mut builder = Client::builder()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
        .user_agent("EPUBReader-BYOK/1");
    if local_network {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|_| "network")
}

pub(super) fn client(url: &Url) -> Result<Client, &'static str> {
    let local = url_is_local_network(url);
    let slot = if local {
        &LOCAL_BYOK_CLIENT
    } else {
        &PUBLIC_BYOK_CLIENT
    };
    if let Some(existing) = slot.get() {
        return Ok(existing.clone());
    }
    let created = build_byok_client(local)?;
    let _ = slot.set(created.clone());
    Ok(created)
}

pub(super) fn status_error(status: reqwest::StatusCode) -> String {
    if status.is_redirection() {
        "redirect-blocked".to_string()
    } else {
        format!("http-{}", status.as_u16())
    }
}

pub(super) fn transport_error(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else {
        "network"
    }
}

