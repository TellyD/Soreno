use super::{Result, REQUEST_LIMIT};
use crate::kanban;
use regex::Regex;
use serde::Deserialize;
use std::sync::LazyLock;

const MISSING_SUMMARY: &str = "[Kanban/requestSummary] Une modification de description demande summary, une phrase courte sur ce qui a changé : rien n’a été modifié.";
pub(super) const IMAGE_PLACEHOLDER_REFUSED: &str = "[Kanban/requestImagePlaceholder] La description garde une image « image-N » de l’ancien protocole : rien n’a été modifié. Relisez le ticket avec `soreno issue show` puis modifiez-le avec `soreno issue update`.";
// `![alt](image-N)`, `![alt](image-N.ext)` or `![alt](<image-N>)`, as the old launch prompt named
// the issue's images; the alt text may hold escaped brackets.
static IMAGE_PLACEHOLDER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!\[(?:\\.|[^\\\]])*\]\((?:<image-\d+(?:\.\w+)?>|image-\d+(?:\.\w+)?)[\s)]")
        .unwrap()
});

#[derive(Deserialize)]
struct RequestFile {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    linear: bool,
    #[serde(default)]
    update: bool,
    #[serde(default)]
    project: Option<String>,
    #[serde(default)]
    summary: Option<String>,
}

pub(in crate::agent_sessions) struct IssueContent {
    pub(in crate::agent_sessions) title: String,
    pub(in crate::agent_sessions) description: Option<String>,
    pub(in crate::agent_sessions) linear: bool,
    /// The group member the issue concerns, as the group prompt names it.
    pub(in crate::agent_sessions) project: Option<String>,
}

/// New title and/or description of the session's linked issue; an empty description clears it.
/// `summary` says what the description change does.
pub(super) struct IssueEdit {
    pub(super) title: Option<String>,
    pub(super) description: Option<String>,
    pub(super) summary: String,
}

pub(super) enum Request {
    Create(IssueContent),
    Update(IssueEdit),
}

pub(super) fn parse_request(bytes: &[u8]) -> Result<Request> {
    if bytes.len() > REQUEST_LIMIT {
        return Err("[Kanban/requestTooLarge] Demande trop volumineuse (64 Kio maximum).".into());
    }
    let file: RequestFile = serde_json::from_slice(bytes)
        .map_err(|error| format!("[Kanban/requestInvalidJson] JSON invalide ({error})."))?;
    let description = file
        .description
        .map(|description| description.trim().to_owned());
    if file.update {
        if file.title.is_none() && description.is_none() {
            return Err(kanban::EMPTY_UPDATE_MESSAGE.into());
        }
        let summary = file.summary.as_deref().map(str::trim).unwrap_or_default();
        if description.is_some() && summary.is_empty() {
            return Err(MISSING_SUMMARY.into());
        }
        return Ok(Request::Update(IssueEdit {
            title: file
                .title
                .as_deref()
                .map(kanban::required_title)
                .transpose()?
                .map(str::to_owned),
            description,
            summary: summary.to_owned(),
        }));
    }
    Ok(Request::Create(IssueContent {
        title: kanban::required_title(file.title.as_deref().unwrap_or_default())?.to_owned(),
        description: description.filter(|description| !description.is_empty()),
        linear: file.linear,
        project: file.project,
    }))
}

/// A placeholder of the old launch prompt, whose image targets Soreno no longer keeps.
pub(super) fn has_image_placeholder(text: &str) -> bool {
    IMAGE_PLACEHOLDER.is_match(text)
}
