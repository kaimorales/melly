//! Fixed cloud routes, bounded streaming, and credential-isolated transport.
//! No provider credentials or raw request/response bodies are logged or exposed in errors.
use crate::models::{Connection, ModelInfo, ProviderRequest, ProviderSink, Source, TutorOutput};
use anyhow::{Result, ensure};
use tokio_util::sync::CancellationToken;

mod catalog;
mod local;
pub(crate) use local::{TutorContextExceeded, tutor_prompt_fits};
mod mock;
mod network;
mod protocol;
mod reasoning;
mod sse;
mod transport;
pub(crate) use catalog::spec;
pub use catalog::{catalog, credential_id, supports_native_search, validate_connection};
pub mod compatible;
pub(crate) use network::client_builder as public_client_builder;
pub use network::public_url;

pub async fn list_models(
    connection: &Connection,
    credential: Option<&str>,
    cancel: CancellationToken,
) -> Result<Vec<ModelInfo>> {
    transport::check_cancel(&cancel)?;
    validate_connection(connection)?;
    if connection.provider_id == "mock" {
        return Ok(vec![ModelInfo {
            id: "melly-demo".into(),
            name: "Melly demo · Mock".into(),
            context_window: None,
            default_context_window: None,
        }]);
    }
    if connection.provider_id == "ollama-local" {
        return local::models(cancel).await;
    }
    let url = model_list_url(connection)?;
    let client = if compatible::is_custom(&connection.provider_id) {
        compatible::client(&url)?
    } else {
        network::client()?
    };
    let request = authenticated(client.get(url), &connection.provider_id, credential)?;
    let response = transport::send(request, &connection.provider_id, &cancel).await?;
    protocol::models(
        &connection.provider_id,
        transport::read_json(response, &connection.provider_id, &cancel).await?,
    )
}

fn model_list_url(connection: &Connection) -> Result<url::Url> {
    if compatible::is_custom(&connection.provider_id) {
        return compatible::endpoint(&connection.base_url, "models");
    }
    if connection.provider_id == "ollama" {
        return public_url("https://ollama.com/api/tags");
    }
    let mut url = public_url(&format!(
        "{}/models",
        catalog::normalized_base(&connection.base_url)
    ))?;
    // Both providers default to small pages; request the documented maximum
    // once while preserving the existing bounded response and model limits.
    match connection.provider_id.as_str() {
        "claude" => {
            url.query_pairs_mut().append_pair("limit", "1000");
        }
        "gemini" => {
            url.query_pairs_mut().append_pair("pageSize", "1000");
        }
        _ => {}
    }
    Ok(url)
}

pub async fn stream(
    request: ProviderRequest,
    credential: Option<String>,
    sink: ProviderSink,
    cancel: CancellationToken,
) -> Result<()> {
    stream_with_context(request, credential, sink, cancel, None, None).await
}

pub(crate) async fn stream_with_context(
    request: ProviderRequest,
    credential: Option<String>,
    sink: ProviderSink,
    cancel: CancellationToken,
    context: Option<usize>,
    tutor: Option<TutorOutput>,
) -> Result<()> {
    transport::check_cancel(&cancel)?;
    validate_connection(&request.connection)?;
    let observer_cancel = cancel.clone();
    let guarded: ProviderSink = std::sync::Arc::new(move |event| {
        if !observer_cancel.is_cancelled() {
            sink(event);
        }
    });
    let guarded = reasoning::display_sink(guarded);
    if request.connection.provider_id == "mock" {
        return mock::stream(request, guarded, cancel).await;
    }
    if request.connection.provider_id == "ollama-local" {
        return local::stream(request, guarded, cancel, context, tutor).await;
    }
    let (url, mut body, protocol) = protocol::request(&request)?;
    let provider = &request.connection.provider_id;
    let tutor_responses = tutor.is_some() && matches!(protocol, sse::Protocol::Responses);
    if tutor_responses && let Some(schema) = tutor.and_then(|output| output.schema) {
        body["text"] = serde_json::json!({"format": {
            "type": "json_schema", "name": "melly_lesson", "schema": schema, "strict": true
        }});
    }
    let client = if compatible::is_custom(provider) {
        compatible::client(&url)?
    } else {
        network::client()?
    };
    let loopback = compatible::is_custom(provider) && compatible::local(&url);
    let mut http = client.post(url).header("Accept", "text/event-stream");
    if let Some(tokens) = context
        && compatible::is_custom(provider)
    {
        body["max_tokens"] = serde_json::json!((tokens / 4).min(4096));
        if loopback {
            http = http.header("X-Melly-Context-Limit", tokens.to_string());
        }
    }
    let http = authenticated(http.json(&body), provider, credential.as_deref())?;
    let response = transport::send(http, provider, &cancel).await?;
    transport::read_stream(
        response,
        protocol,
        provider,
        guarded,
        &cancel,
        tutor_responses,
    )
    .await
}

fn authenticated(
    mut request: reqwest::RequestBuilder,
    provider: &str,
    credential: Option<&str>,
) -> Result<reqwest::RequestBuilder> {
    if provider != "custom" && !compatible::is_custom(provider) {
        ensure!(
            credential.is_some_and(|key| !key.trim().is_empty()),
            "{provider} credential is not configured"
        );
    }
    if let Some(key) = credential.filter(|key| !key.is_empty()) {
        request = match provider {
            "claude" => request.header("x-api-key", key),
            "gemini" => request.header("x-goog-api-key", key),
            _ => request.bearer_auth(key),
        };
    }
    if provider == "claude" {
        request = request.header("anthropic-version", "2026-10-21");
    }
    if provider == "gemini" {
        request = request.header("Api-Revision", "2026-05-20");
    }
    Ok(request)
}

/// Fixed Tavily search endpoint. This takes only the dedicated search credential.
pub async fn web_search(query: &str, key: &str, cancel: CancellationToken) -> Result<Vec<Source>> {
    transport::check_cancel(&cancel)?;
    ensure!(
        !key.trim().is_empty(),
        "Search credential is not configured"
    );
    ensure!(
        !query.trim().is_empty() && query.chars().count() <= 2000,
        "Search query must contain 1–2000 characters"
    );
    let body = serde_json::json!({"query":query,"search_depth":"basic","topic":"general","max_results":5,"include_answer":false,"include_raw_content":false,"include_images":false});
    let request = network::client()?
        .post("https://api.tavily.com/search")
        .bearer_auth(key)
        .json(&body);
    let response = transport::send(request, "Tavily search", &cancel).await?;
    let value = transport::read_json(response, "Tavily search", &cancel).await?;
    let results = value["results"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Tavily search returned invalid results"))?;
    Ok(results
        .iter()
        .take(5)
        .filter_map(|result| {
            sse::source(
                result["url"].as_str()?,
                result["title"].as_str().unwrap_or("Web source"),
                result["content"].as_str().unwrap_or(""),
            )
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ollama_cloud_model_discovery_uses_the_documented_catalog() {
        let spec = catalog()
            .into_iter()
            .find(|spec| spec.id == "ollama")
            .expect("Ollama Cloud provider");
        let connection = Connection {
            provider_id: spec.id,
            base_url: spec.base_url,
            model_id: spec.default_model,
        };
        assert_eq!(
            model_list_url(&connection).unwrap().as_str(),
            "https://ollama.com/api/tags"
        );
    }

    #[test]
    fn model_discovery_requests_documented_page_sizes_without_changing_other_routes() {
        for spec in catalog()
            .into_iter()
            .filter(|p| !matches!(p.id.as_str(), "mock" | "custom" | "ollama-local"))
        {
            let connection = Connection {
                provider_id: spec.id.clone(),
                base_url: spec.base_url.clone(),
                model_id: spec.default_model,
            };
            let url = model_list_url(&connection).unwrap();
            let expected = match spec.id.as_str() {
                "claude" => Some(("limit", "1000")),
                "gemini" => Some(("pageSize", "1000")),
                _ => None,
            };
            let pairs: Vec<_> = url
                .query_pairs()
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .collect();
            match expected {
                Some((key, value)) => assert_eq!(pairs, [(key.to_string(), value.to_string())]),
                None => assert!(pairs.is_empty(), "unexpected query for {}", spec.id),
            }
            if spec.id == "ollama" {
                assert_eq!(url.as_str(), "https://ollama.com/api/tags");
            } else {
                assert!(url.as_str().starts_with(&spec.base_url));
            }
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUsage {
    pub used_usd: f64,
    pub limit_usd: Option<f64>,
    pub remaining_usd: Option<f64>,
}
pub async fn account_usage(connection: &Connection, key: &str) -> Result<AccountUsage> {
    validate_connection(connection)?;
    ensure!(
        connection.provider_id == "openrouter",
        "This provider does not expose account usage to Melly"
    );
    let cancel = CancellationToken::new();
    let request = authenticated(
        network::client()?.get(public_url("https://openrouter.ai/api/v1/key")?),
        "openrouter",
        Some(key),
    )?;
    let response = transport::send(request, "openrouter", &cancel).await?;
    let value = transport::read_json(response, "openrouter", &cancel).await?;
    let amount = |name: &str| {
        value["data"][name]
            .as_f64()
            .filter(|v| v.is_finite() && *v >= 0.)
    };
    Ok(AccountUsage {
        used_usd: amount("usage")
            .ok_or_else(|| anyhow::anyhow!("OpenRouter did not report key usage"))?,
        limit_usd: amount("limit"),
        remaining_usd: amount("limit_remaining"),
    })
}
