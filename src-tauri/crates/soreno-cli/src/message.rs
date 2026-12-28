//! JSON payloads of `Call`/`Reply` frames between the CLI and Soreno.
use serde::{Deserialize, Serialize};

pub const MESSAGE_VERSION: u32 = 1;

/// Largest frame HTML Soreno accepts, in bytes.
pub const DESIGN_FRAME_LIMIT: usize = 512 * 1024;
/// Largest image or font Soreno imports for frames, in bytes before base64.
pub const DESIGN_ASSET_LIMIT: usize = 32 * 1024 * 1024;
/// Largest first prompt of a requested session, in bytes: it travels as a launch argument.
pub const SESSION_PROMPT_LIMIT: usize = 16 * 1024;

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
    IssueDeleteComment {
        id: Option<String>,
        /// None: every comment of the issue.
        comment: Option<String>,
    },
    /// Soreno asks the user, whose approval alone creates the session.
    SessionCreate {
        /// None: the caller's own agent.
        agent: Option<String>,
        /// A project name or id; none, the caller's own project.
        project: Option<String>,
        prompt: Option<String>,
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
    /// Imports an image or font; Soreno answers its `soreno-asset:<SHA-256>` reference.
    FrameAsset {
        /// The file's, lowercase and without dot; may be empty.
        extension: String,
        /// Standard base64.
        data: String,
        /// The linked board the CLI read before sending `data`: refused once the link changed.
        board: Option<String>,
    },
    /// Soreno downloads the image directly into the linked board.
    FrameImage {
        url: String,
    },
    /// Soreno answers the id of the board this session's frame commands change.
    LinkedBoard,
    /// Writes an image or font a frame references as `Response::files`, for a coding agent.
    FrameExport {
        id: String,
        /// `soreno-asset:<SHA-256>`.
        asset: String,
        board: Option<String>,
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
