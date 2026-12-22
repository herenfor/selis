use std::time::Duration;
use super::config::{mask_key_hint, normalize_reasoning_effort, StoredConfig};
use super::protocol::{
    models_endpoint_url, parse_model_ids, protocol_endpoint_url, protocol_request_body,
    take_utf8_prefix, validate_base_url, validate_messages, ByokAiProtocol, ResolvedProtocol,
};
use super::requests::valid_request_id;
use super::*;

#[test]
fn endpoint_requires_https_except_loopback_and_private_lan_gateways() {
    assert!(validate_base_url("https://api.openai.com/v1").is_ok());
    assert!(validate_base_url("https://api.deepseek.com/v1").is_ok());
    assert_eq!(
        validate_base_url("http://api.openai.com/v1").unwrap_err(),
        "https-required"
    );
    assert_eq!(
        validate_base_url("http://8.8.8.8:8080/v1").unwrap_err(),
        "https-required"
    );
    assert_eq!(
        validate_base_url("http://172.32.0.1:8080/v1").unwrap_err(),
        "https-required"
    );
    for local in [
        "http://localhost:11434/v1",
        "http://127.0.0.1:1234/v1",
        "http://[::1]:8080/v1",
        "http://192.168.1.50:11434/v1",
        "http://10.0.0.8:1234/v1",
        "http://172.16.5.2:8080/v1",
        "http://[fd00::1]:11434/v1",
        "http://nas.local:11434/v1",
    ] {
        let parsed = validate_base_url(local).unwrap_or_else(|e| panic!("{local}: {e}"));
        assert!(url_is_local_network(&parsed), "{local}");
    }
    assert_eq!(
        validate_base_url("http://0.0.0.0:11434/v1").unwrap_err(),
        "invalid-config"
    );
    assert_eq!(
        validate_base_url("ftp://example.com/v1").unwrap_err(),
        "invalid-config"
    );
}

#[test]
fn endpoint_blocks_link_local_credentials_query_and_fragment() {
    for denied in [
        "https://169.254.169.254/v1",
        "http://169.254.169.254/v1",
        "https://[fe80::1]/v1",
        "https://[::ffff:169.254.1.2]/v1",
        "https://user:pass@example.com/v1",
        "https://user@example.com/v1",
        "https://example.com/v1?key=abc",
        "https://example.com/v1#fragment",
        "https://example.com\\v1",
    ] {
        assert_eq!(
            validate_base_url(denied).unwrap_err(),
            "invalid-config",
            "{denied}"
        );
    }
}

#[test]
fn protocol_endpoints_normalize_chat_responses_anthropic_and_gemini() {
    let cases = [
        (
            "https://api.openai.com/v1",
            ByokAiProtocol::Auto,
            "gpt-4o-mini",
            true,
            ResolvedProtocol::OpenAiChat,
            "https://api.openai.com/v1/chat/completions",
        ),
        (
            "http://127.0.0.1:3425/v1",
            ByokAiProtocol::OpenAiResponses,
            "neartoken/deepseek-flash",
            true,
            ResolvedProtocol::OpenAiResponses,
            "http://127.0.0.1:3425/v1/responses",
        ),
        (
            "http://127.0.0.1:3425/v1/responses",
            ByokAiProtocol::Auto,
            "auto/deepseek-flash",
            true,
            ResolvedProtocol::OpenAiResponses,
            "http://127.0.0.1:3425/v1/responses",
        ),
        (
            "https://api.anthropic.com/v1",
            ByokAiProtocol::Auto,
            "claude-sonnet-4",
            true,
            ResolvedProtocol::Anthropic,
            "https://api.anthropic.com/v1/messages",
        ),
        (
            "https://generativelanguage.googleapis.com/v1beta",
            ByokAiProtocol::Auto,
            "gemini-2.5-flash",
            true,
            ResolvedProtocol::Gemini,
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
        ),
        (
            "https://generativelanguage.googleapis.com/v1beta",
            ByokAiProtocol::Gemini,
            "gemini-2.5-flash",
            false,
            ResolvedProtocol::Gemini,
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        ),
    ];
    for (input, proto, model, stream, expected_proto, expected_url) in cases {
        let (resolved, url) = protocol_endpoint_url(input, proto, model, stream).unwrap();
        assert_eq!(resolved, expected_proto, "{input}");
        assert_eq!(url.as_str(), expected_url, "{input}");
    }
}

#[test]
fn protocol_bodies_format_reasoning_effort_and_messages_per_api() {
    let msgs = vec![
        ByokChatMessage { role: "system".into(), content: "You are SeLis.".into() },
        ByokChatMessage { role: "user".into(), content: "Explain this.".into() },
    ];
    let resp: serde_json::Value = serde_json::from_slice(
        &protocol_request_body(
            ResolvedProtocol::OpenAiResponses,
            "neartoken/deepseek-flash",
            &msgs,
            true,
            None,
            Some(12),
            Some("low"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(resp["instructions"], "You are SeLis.");
    assert_eq!(resp["input"][0]["role"], "user");
    assert_eq!(resp["reasoning"]["effort"], "low");
    assert_eq!(resp["max_output_tokens"], 16);

    let anth: serde_json::Value = serde_json::from_slice(
        &protocol_request_body(
            ResolvedProtocol::Anthropic,
            "claude-sonnet-4",
            &msgs,
            true,
            None,
            None,
            Some("low"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(anth["system"], "You are SeLis.");
    assert_eq!(anth["max_tokens"], 2048);
    assert_eq!(anth["output_config"]["effort"], "low");

    let gem: serde_json::Value = serde_json::from_slice(
        &protocol_request_body(
            ResolvedProtocol::Gemini,
            "gemini-2.5-flash",
            &msgs,
            true,
            None,
            Some(256),
            Some("low"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(gem["systemInstruction"]["parts"][0]["text"], "You are SeLis.");
    assert_eq!(gem["generationConfig"]["thinkingConfig"]["thinkingLevel"], "LOW");
}

#[test]
fn loopback_allows_keyless_gateway_while_remote_requires_api_key() {
    let remote = StoredConfig {
        enabled: true,
        protocol: ByokAiProtocol::Auto,
        base_url: "https://api.openai.com/v1".into(),
        model: "gpt-4o-mini".into(),
        reasoning_effort: None,
        key_hint: None,
    };
    assert_eq!(ready_request_settings(&remote, true).unwrap_err(), "no-api-key");

    let local = StoredConfig {
        base_url: "http://127.0.0.1:3425/v1".into(),
        protocol: ByokAiProtocol::OpenAiResponses,
        ..remote
    };
    let (proto, url, has_key) = ready_request_settings(&local, true).unwrap();
    assert_eq!(proto, ResolvedProtocol::OpenAiResponses);
    assert_eq!(url.as_str(), "http://127.0.0.1:3425/v1/responses");
    assert!(!has_key);
}

#[test]
fn models_endpoint_and_parser_cover_openai_anthropic_and_gemini() {
    let (_, u1) = models_endpoint_url("http://127.0.0.1:3425/v1", ByokAiProtocol::OpenAiResponses).unwrap();
    assert_eq!(u1.as_str(), "http://127.0.0.1:3425/v1/models");
    let (_, u2) = models_endpoint_url("https://api.openai.com/v1/chat/completions", ByokAiProtocol::Auto).unwrap();
    assert_eq!(u2.as_str(), "https://api.openai.com/v1/models");
    let (_, u3) = models_endpoint_url("https://api.anthropic.com/v1/messages", ByokAiProtocol::Auto).unwrap();
    assert_eq!(u3.as_str(), "https://api.anthropic.com/v1/models");
    let (_, u4) = models_endpoint_url("https://generativelanguage.googleapis.com/v1beta", ByokAiProtocol::Gemini).unwrap();
    assert_eq!(u4.as_str(), "https://generativelanguage.googleapis.com/v1beta/models");

    let openai = parse_model_ids(br#"{"data":[{"id":"auto/deepseek-flash"},{"id":"auto/deepseek-flash"},{"id":"gpt-4o-mini"}]}"#).unwrap();
    assert_eq!(openai, vec!["auto/deepseek-flash", "gpt-4o-mini"]);

    let gemini = parse_model_ids(br#"{"models":[{"name":"models/gemini-2.5-flash"},{"name":"models/gemini-2.5-pro"}]}"#).unwrap();
    assert_eq!(gemini, vec!["gemini-2.5-flash", "gemini-2.5-pro"]);
}

#[test]
fn key_hint_never_contains_the_full_secret() {
    let hint = mask_key_hint("sk-1234567890abcdef");
    assert_eq!(hint, "sk-...cdef");
    assert!(!hint.contains("1234567890"));
    assert_eq!(mask_key_hint("short"), "••••");
}

#[test]
fn request_validation_keeps_roles_and_size_bounded() {
    assert!(valid_request_id("a1b2-c3d4_e5"));
    assert!(!valid_request_id(""));
    assert!(!valid_request_id("bad id"));
    assert!(validate_messages(&[ByokChatMessage {
        role: "user".into(),
        content: "hello".into()
    }])
    .is_ok());
    assert!(validate_messages(&[]).is_err());
    assert!(validate_messages(&[ByokChatMessage {
        role: "tool".into(),
        content: "hello".into()
    }])
    .is_err());
}

#[tokio::test]
async fn cancel_registry_cleans_up_on_cancel_and_drop() {
    let requests = ByokAiRequests::default();
    let mut first = requests.begin("request-1").unwrap();
    assert_eq!(requests.pending_count(), 1);
    assert!(requests.begin("request-1").is_err());
    assert!(requests.cancel("request-1"));
    assert_eq!(requests.pending_count(), 0);
    assert!(!requests.cancel("request-1"));
    tokio::time::timeout(Duration::from_millis(100), first.cancelled())
        .await
        .expect("cancel must wake the waiting stream");
    drop(first);

    let second = requests.begin("request-2").unwrap();
    assert_eq!(requests.pending_count(), 1);
    drop(second);
    assert_eq!(requests.pending_count(), 0);
    assert!(!requests.cancel("request-2"));

    // Early cancellation before begin() must prevent a late-starting stream from running.
    assert!(!requests.cancel("early-request-3"));
    assert_eq!(requests.begin("early-request-3").err(), Some("cancelled"));
    assert_eq!(requests.pending_count(), 0);
}

#[test]
fn utf8_decoder_splits_chunks_without_corrupting_multibyte_text() {
    let bytes = "data: 你好\n\n".as_bytes();
    let split = 8; // inside the three-byte sequence
    let mut pending = bytes[..split].to_vec();
    let first = take_utf8_prefix(&mut pending).unwrap();
    assert_eq!(first, "data: ");
    pending.extend_from_slice(&bytes[split..]);
    let rest = take_utf8_prefix(&mut pending).unwrap();
    assert_eq!(rest, "你好\n\n");
    assert!(pending.is_empty());
}
