//! JSON payloads of `Call`/`Reply` frames between the CLI and Soreno.
use serde::{Deserialize, Serialize};

pub const MESSAGE_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub version: u32,
    pub token: String,
    /// Absolute directory, ending with its path separator, where the CLI writes
    /// `Response::files`; Soreno names them `{files_dir}{name}` in its output.
    pub files_dir: String,
    pub command: Command,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "name",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum Command {
    IssueShow {
        id: Option<String>,
    },
    IssueList {
        status: Option<String>,
        project: Option<String>,
    },
    IssueCreate {
        title: String,
        description: Option<String>,
        linear: bool,
        project: Option<String>,
        /// A Linear team key, for `linear`.
        team: Option<String>,
    },
    IssueUpdate {
        id: Option<String>,
        title: Option<String>,
        description: Option<String>,
        /// A workflow state name of the issue's team.
        status: Option<String>,
        expect_revision: String,
    },
    IssueComment {
        id: Option<String>,
        body: String,
    },
    BoardList,
    /// How to write frames.
    DesignGuide,
    /// `board`: any board's id; none, the session's own board.
    FrameList {
        board: Option<String>,
    },
    FrameShow {
        id: String,
        board: Option<String>,
    },
    FramePut {
        id: String,
        html: String,
    },
    FrameDelete {
        id: String,
        board: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Ok,
    Error,
    Usage,
    Denied,
    NotFound,
    Conflict,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    pub status: Status,
    /// Human output on success; the message on failure.
    pub text: String,
    /// The same result for `--json`; `null` on failure.
    pub json: serde_json::Value,
    pub files: Vec<OutputFile>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputFile {
    /// A plain file name, without separator.
    pub name: String,
    /// Standard base64.
    pub data: String,
}

impl Response {
    pub fn failure(status: Status, text: impl Into<String>) -> Self {
        Self {
            status,
            text: text.into(),
            json: serde_json::Value::Null,
            files: Vec::new(),
        }
    }
}
