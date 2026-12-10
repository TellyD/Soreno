use super::{
    responses::GraphqlResponse, Result, AUTH_ERROR_MESSAGE, FORBIDDEN_MESSAGE, LINEAR_GRAPHQL_URL,
    RATE_LIMIT_MESSAGE, UNAVAILABLE_MESSAGE,
};
use reqwest::header::{HeaderValue, AUTHORIZATION};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::time::Duration;

pub(super) fn linear_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(request_failed)
}

pub(super) async fn graphql<T: DeserializeOwned>(
    client: &reqwest::Client,
    api_key: &str,
    query: &str,
    variables: Value,
) -> Result<T> {
    let response = client
        .post(LINEAR_GRAPHQL_URL)
        .header(AUTHORIZATION, authorization_header(api_key)?)
        .json(&json!({ "query": query, "variables": variables }))
        .send()
        .await
        .map_err(|_| unavailable())?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(|_| unavailable())?;

    parse_graphql_response(status, &body)
}

pub(super) fn authorization_header(api_key: &str) -> Result<HeaderValue> {
    let mut authorization =
        HeaderValue::from_str(api_key).map_err(|_| AUTH_ERROR_MESSAGE.to_string())?;
    authorization.set_sensitive(true);
    Ok(authorization)
}

pub(super) fn parse_graphql_response<T: DeserializeOwned>(status: u16, body: &str) -> Result<T> {
    if let Some(error) = classify_response_error(status, body) {
        return Err(error);
    }

    serde_json::from_str::<GraphqlResponse<T>>(body)
        .map_err(|error| request_failed(format!("Unexpected response from Linear ({error}).")))?
        .data
        .ok_or_else(|| request_failed("Empty response from Linear."))
}

pub(super) fn classify_response_error(status: u16, body: &str) -> Option<String> {
    let payload = serde_json::from_str::<Value>(body).unwrap_or(Value::Null);
    let errors = payload
        .get("errors")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let has_code = |code: &str| {
        errors
            .iter()
            .any(|error| error.pointer("/extensions/code").and_then(Value::as_str) == Some(code))
    };

    if status == 401 || has_code("AUTHENTICATION_ERROR") {
        return Some(AUTH_ERROR_MESSAGE.into());
    }
    if status == 429 || has_code("RATELIMITED") {
        return Some(RATE_LIMIT_MESSAGE.into());
    }
    if status == 403 || has_code("FORBIDDEN") {
        return Some(FORBIDDEN_MESSAGE.into());
    }
    if (500..600).contains(&status) {
        return Some(unavailable());
    }
    if (200..300).contains(&status) && errors.is_empty() {
        return None;
    }

    let detail = errors
        .iter()
        .find_map(|error| error.get("message").and_then(Value::as_str))
        .map(str::to_string)
        .unwrap_or_else(|| format!("HTTP {status}"));
    Some(request_failed(detail))
}

/// The text after the tag is shown to the user as is.
// shortcut: Soreno-written details (e.g. "The issue update was not applied.") stay English in the French UI, Linear rarely answers success:false; give them their own codes if users report it.
pub(super) fn request_failed(detail: impl std::fmt::Display) -> String {
    format!("[Kanban/linearRequest] {detail}")
}

pub(super) fn unavailable() -> String {
    UNAVAILABLE_MESSAGE.into()
}
