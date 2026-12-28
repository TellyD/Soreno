//! The `soreno` CLI's adapter, like `commands/`: answers the agents' JSON requests with the same
//! domain calls as the interface.
mod issues;
mod listener;
mod token;
mod web_image;

use crate::agent_sessions::{AgentSessions, CreatedIssue, BOARD_CHANGED, FRAME_NOT_FOUND};
use crate::commands::agents::{DESIGN_FRAMES_EVENT, SESSION_CREATE_EVENT};
use crate::{kanban, linear};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use soreno_cli::message::{
    Command, OutputFile, Request, Response, Status, DESIGN_ASSET_LIMIT, MESSAGE_VERSION,
    SESSION_PROMPT_LIMIT,
};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};

/// The agents a session can be requested with, as the interface's presets name them; never a
/// plain terminal.
const SESSION_AGENTS: [&str; 5] = ["pi", "omp", "codex", "claude", "omp-conversation"];

static APP: OnceLock<AppHandle> = OnceLock::new();
static ADDRESS: OnceLock<String> = OnceLock::new();

/// The session a CLI token names.
pub(crate) struct Caller {
    pub(crate) session_id: String,
    pub(crate) session_name: String,
    pub(crate) project_id: String,
    /// A design board's own session, confined to its frames.
    pub(crate) designer: bool,
    /// The agent name signing its comments.
    pub(crate) agent: &'static str,
    /// The board its frame commands work on.
    pub(crate) board_id: Option<String>,
    pub(crate) linked_issue: Option<CreatedIssue>,
}

/// A failed command: the CLI prints `text` and exits per `status`.
#[derive(Debug)]
struct Failure {
    status: Status,
    text: String,
    /// Interface events to emit despite the failure, for changes made before it.
    events: Vec<(&'static str, Value)>,
}

impl Failure {
    fn new(status: Status, text: impl Into<String>) -> Self {
        Self {
            status,
            text: text.into(),
            events: Vec::new(),
        }
    }
}

/// A domain error: its localization tag is useless to the agent, but some tell the exit status.
/// A refused key (`linearAuth`) is a broken connection, not denied rights: it stays an error.
impl From<String> for Failure {
    fn from(error: String) -> Self {
        let status = match error.as_str() {
            linear::FORBIDDEN_MESSAGE | BOARD_CHANGED => Status::Denied,
            kanban::ISSUE_NOT_FOUND | linear::NOT_FOUND_MESSAGE => Status::NotFound,
            _ => Status::Error,
        };
        Self::new(status, kanban::untagged_error(&error))
    }
}

struct Success {
    text: String,
    json: Value,
    files: Vec<OutputFile>,
    /// Interface events to emit: name and payload.
    events: Vec<(&'static str, Value)>,
}

impl Success {
    fn new(text: String, json: Value) -> Self {
        Self {
            text,
            json,
            files: Vec::new(),
            events: Vec::new(),
        }
    }
}

type Outcome = Result<Success, Failure>;

/// HMAC-SHA256 token of the session: `<session_id>.<hex>`; never touches `AgentSessions` locks.
pub(crate) fn session_token(session_id: &str) -> String {
    token::session_token(session_id)
}

/// `unix:...` / `pipe:...` of the running local listener; `None` before `start` or when it failed.
pub(crate) fn socket_address() -> Option<String> {
    ADDRESS.get().cloned()
}

/// Blocking: answers one JSON `Request` payload with a JSON `Response` payload.
pub(crate) fn respond(payload: &[u8]) -> Vec<u8> {
    let response = match APP.get() {
        Some(app) => {
            let (response, events) = handle(&app.state::<AgentSessions>(), payload);
            for (event, value) in events {
                let _ = app.emit(event, value);
            }
            response
        }
        None => Response::failure(Status::Error, "Soreno is still starting: try again."),
    };
    serde_json::to_vec(&response).expect("a response serializes")
}

/// Called once from setup, once `AgentSessions` is managed.
pub(crate) fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let directory = match app.path().app_data_dir() {
        Ok(directory) => directory,
        Err(error) => {
            eprintln!("soreno CLI: {error}");
            return;
        }
    };
    if let Err(error) = token::load(&directory) {
        eprintln!("soreno CLI secret: {error}");
    }
    match listener::listen(&directory) {
        Ok(address) => {
            let _ = ADDRESS.set(address);
        }
        Err(error) => eprintln!("soreno CLI listener: {error}"),
    }
}

fn handle(sessions: &AgentSessions, payload: &[u8]) -> (Response, Vec<(&'static str, Value)>) {
    let outcome = serde_json::from_slice::<Request>(payload)
        .map_err(|error| Failure::new(Status::Usage, format!("Invalid request: {error}.")))
        .and_then(|request| run(sessions, request));
    match outcome {
        Ok(success) => (
            Response {
                status: Status::Ok,
                text: success.text,
                json: success.json,
                files: success.files,
            },
            success.events,
        ),
        Err(failure) => (
            Response::failure(failure.status, failure.text),
            failure.events,
        ),
    }
}

fn run(sessions: &AgentSessions, request: Request) -> Outcome {
    if request.version != MESSAGE_VERSION {
        return Err(Failure::new(
            Status::Usage,
            format!(
                "This soreno CLI speaks message version {}, Soreno version {MESSAGE_VERSION}: run the soreno CLI Soreno installs.",
                request.version
            ),
        ));
    }
    let caller = match token::verify(&request.token) {
        Some(session_id) => sessions.cli_caller(session_id)?,
        None => None,
    }
    .ok_or_else(|| {
        Failure::new(
            Status::Denied,
            "Invalid session token: run soreno from a Soreno agent session.",
        )
    })?;
    if let Some(reason) = refusal(&caller, &request.command) {
        return Err(Failure::new(Status::Denied, reason));
    }
    let files_dir = request.files_dir.as_str();
    match request.command {
        Command::IssueShow { id } => issues::show(sessions, &caller, id.as_deref(), files_dir),
        Command::IssueList { status, project } => {
            issues::list(sessions, status.as_deref(), project.as_deref())
        }
        Command::IssueCreate {
            title,
            description,
            linear,
            project,
            team,
        } => issues::create(
            sessions,
            &caller,
            issues::NewIssue {
                title,
                description,
                linear,
                project,
                team,
            },
            files_dir,
        ),
        Command::IssueUpdate {
            id,
            title,
            description,
            status,
            expect_revision,
        } => issues::update(
            sessions,
            &caller,
            id.as_deref(),
            issues::IssueEdit {
                title,
                description,
                status,
                expect_revision,
            },
            files_dir,
        ),
        Command::IssueComment { id, body } => {
            issues::comment(sessions, &caller, id.as_deref(), &body, files_dir)
        }
        Command::IssueDeleteComment { id, comment } => {
            issues::delete_comments(sessions, &caller, id.as_deref(), comment.as_deref())
        }
        Command::SessionCreate {
            agent,
            project,
            prompt,
        } => session_create(
            sessions,
            &caller,
            agent.as_deref(),
            project.as_deref(),
            prompt,
        ),
        Command::BoardList => board_list(sessions, &caller),
        Command::DesignGuide => {
            let guide = AgentSessions::cli_design_guide();
            Ok(Success::new(guide.clone(), Value::String(guide)))
        }
        Command::FrameList { board } => {
            let board_id = read_board(sessions, &caller, board.as_deref())?;
            frame_list(sessions, &board_id, board.is_some(), !caller.designer)
        }
        Command::FrameShow { id, board } => frame_show(
            sessions,
            &read_board(sessions, &caller, board.as_deref())?,
            &id,
        ),
        Command::LinkedBoard => {
            let board_id = board(&caller)?.to_owned();
            Ok(Success::new(board_id.clone(), Value::String(board_id)))
        }
        Command::FrameExport { id, asset, board } => frame_export(
            sessions,
            &read_board(sessions, &caller, board.as_deref())?,
            &id,
            &asset,
            files_dir,
        ),
        Command::FrameAsset {
            extension,
            data,
            board: expected,
        } => {
            // Rechecked with the import, under the lock: a link changed since the CLI read it is refused.
            let board_id = expected.as_deref().unwrap_or(board(&caller)?);
            if data.len() > DESIGN_ASSET_LIMIT.div_ceil(3) * 4 {
                return Err(Failure::new(
                    Status::Error,
                    "Design assets are limited to 32 MiB.",
                ));
            }
            let bytes = STANDARD
                .decode(&data)
                .map_err(|_| Failure::new(Status::Error, "Invalid base64 asset."))?;
            drop(data);
            let reference = sessions.cli_import_asset(
                &caller.session_id,
                board_id,
                Some(&extension),
                &bytes,
            )?;
            Ok(Success::new(reference.clone(), Value::String(reference)))
        }
        Command::FrameImage { url } => {
            let board_id = board(&caller)?;
            let bytes = tauri::async_runtime::block_on(web_image::download(&url))?;
            let reference =
                sessions.cli_import_asset(&caller.session_id, board_id, None, &bytes)?;
            Ok(Success::new(reference.clone(), Value::String(reference)))
        }
        Command::FramePut { id, html } => {
            let board_id = board(&caller)?;
            sessions.cli_put_frame(&caller.session_id, board_id, &id, &html)?;
            frame_changed(board_id, &id, "saved to")
        }
        Command::FrameDelete {
            id,
            board: expected,
        } => {
            let board_id = board(&caller)?;
            if expected.as_deref().is_some_and(|id| id != board_id) {
                return Err(Failure::new(
                    Status::Denied,
                    "This session can only delete frames on its own board.",
                ));
            }
            sessions
                .delete_design_frame(board_id, &id, Some(&caller.session_id))
                .map_err(|error| match error.as_str() {
                    FRAME_NOT_FOUND => frame_not_found(&id),
                    _ => error.into(),
                })?;
            frame_changed(board_id, &id, "deleted from")
        }
    }
}

/// Why `caller` may not run `command`: a designer only reaches its board's frames.
fn refusal(caller: &Caller, command: &Command) -> Option<&'static str> {
    let frames = matches!(
        command,
        Command::DesignGuide
            | Command::FrameList { .. }
            | Command::FrameShow { .. }
            | Command::FrameAsset { .. }
            | Command::FrameImage { .. }
            | Command::LinkedBoard
            | Command::FramePut { .. }
            | Command::FrameDelete { .. }
    );
    (caller.designer && !frames)
        .then_some("A design session can only read and write its board's frames.")
}

/// Only hands the request to the interface: the session starts with the user's own options,
/// maybe less confined than the caller, so nothing is created before the user approves.
fn session_create(
    sessions: &AgentSessions,
    caller: &Caller,
    agent: Option<&str>,
    project: Option<&str>,
    prompt: Option<String>,
) -> Outcome {
    let usage = |text: String| Err(Failure::new(Status::Usage, text));
    let agent = agent.unwrap_or(caller.agent);
    if !SESSION_AGENTS.contains(&agent) {
        return usage(format!(
            "No agent \"{agent}\": give --agent with one of {}.",
            SESSION_AGENTS.join(", ")
        ));
    }
    let prompt = prompt.filter(|prompt| !prompt.trim().is_empty());
    if prompt
        .as_ref()
        .is_some_and(|prompt| prompt.len() > SESSION_PROMPT_LIMIT || prompt.contains('\0'))
    {
        return usage(format!(
            "The prompt is limited to {} KiB, without NUL character.",
            SESSION_PROMPT_LIMIT / 1024
        ));
    }
    let projects = sessions.cli_projects()?;
    let wanted = project.map(|name| name.trim().to_lowercase());
    let found = projects
        .iter()
        .filter(|candidate| match (project, &wanted) {
            (Some(id), Some(name)) => {
                candidate.id == id || candidate.name.trim().to_lowercase() == *name
            }
            _ => candidate.id == caller.project_id,
        })
        .collect::<Vec<_>>();
    let project = match found.as_slice() {
        [project] => project,
        [] => {
            let names = projects
                .iter()
                .map(|project| project.name.as_str())
                .collect::<Vec<_>>();
            return Err(Failure::new(
                Status::NotFound,
                format!("No such project; the projects: {}.", names.join(", ")),
            ));
        }
        several => {
            let choices = several
                .iter()
                .map(|project| format!("{}  {}", project.id, project.path))
                .collect::<Vec<_>>();
            return usage(format!(
                "Several projects have this name: give --project one of these ids.\n{}",
                choices.join("\n")
            ));
        }
    };
    let mut success = Success::new(
        format!(
            "Asked the user to approve a new {agent} session in {}. Soreno opens it only if they accept; their answer is not reported here.",
            project.name
        ),
        json!({
            "status": "awaiting-approval",
            "agent": agent,
            "projectId": project.id,
            "project": project.name,
        }),
    );
    success.events.push((
        SESSION_CREATE_EVENT,
        json!({
            "sessionId": caller.session_id,
            "sessionName": caller.session_name,
            "projectId": project.id,
            "projectName": project.name,
            "executable": agent,
            "prompt": prompt,
        }),
    ));
    Ok(success)
}

fn board(caller: &Caller) -> Result<&str, Failure> {
    caller.board_id.as_deref().ok_or_else(|| {
        Failure::new(
            Status::Denied,
            "This session is linked to no design board: read any board with `soreno design board list` and `--board <id>`; only the user can link one, from the Design view, to let you change frames.",
        )
    })
}

/// The board a frame read works on: `board` when given, else the session's own; any session
/// but a designer reads every board.
fn read_board(
    sessions: &AgentSessions,
    caller: &Caller,
    board_id: Option<&str>,
) -> Result<String, Failure> {
    let Some(board_id) = board_id else {
        return board(caller).map(str::to_owned);
    };
    if caller.designer && caller.board_id.as_deref() != Some(board_id) {
        return Err(Failure::new(
            Status::Denied,
            "A design session only reads its own board.",
        ));
    }
    if !sessions.cli_board_exists(board_id)? {
        return Err(Failure::new(
            Status::NotFound,
            format!("No design board {board_id}: `soreno design board list` names them."),
        ));
    }
    Ok(board_id.to_owned())
}

fn board_list(sessions: &AgentSessions, caller: &Caller) -> Outcome {
    let boards = sessions.design_boards()?;
    let linked = |id: &str| caller.board_id.as_deref() == Some(id);
    let text = if boards.is_empty() {
        "No design board yet.".to_owned()
    } else {
        let lines = boards
            .iter()
            .map(|board| {
                let mark = if linked(&board.id) {
                    "  (linked to this session)"
                } else {
                    ""
                };
                format!(
                    "{}  {}  updated {}{mark}",
                    board.id, board.name, board.updated_at
                )
            })
            .collect::<Vec<_>>();
        format!(
            "{}\n\nList a board's frames with `soreno design frame list --board <id>`.",
            lines.join("\n")
        )
    };
    let json = boards
        .iter()
        .map(|board| {
            json!({
                "id": board.id,
                "name": board.name,
                "projectId": board.project_id,
                "updatedAt": board.updated_at,
                "linked": linked(&board.id),
            })
        })
        .collect();
    Ok(Success::new(text, json))
}

/// `named`: the board came from `--board`, which reading one of its frames needs again.
/// `implementing`: a coding agent, told how to use the mockups; not on `frame show`, whose
/// output goes into drafts.
fn frame_list(
    sessions: &AgentSessions,
    board_id: &str,
    named: bool,
    implementing: bool,
) -> Outcome {
    let frames = sessions.cli_frames(board_id)?;
    let text = if frames.is_empty() {
        "The board has no frame yet. Add one with `soreno design frame put --file frame.html -- <id>`."
            .to_owned()
    } else {
        let lines = frames
            .iter()
            .map(|frame| {
                format!(
                    "{}  {}  {}x{}  updated {}",
                    frame.id, frame.title, frame.width, frame.height, frame.updated_at
                )
            })
            .collect::<Vec<_>>();
        let board = if named {
            format!(" --board {board_id}")
        } else {
            String::new()
        };
        let mockups = if implementing {
            format!(" {}", AgentSessions::cli_mockups_note())
        } else {
            String::new()
        };
        format!(
            "{}\n\nRead one with `soreno design frame show{board} -- <id>`.{mockups}",
            lines.join("\n")
        )
    };
    let json = frames
        .iter()
        .map(|frame| {
            json!({
                "id": frame.id,
                "title": frame.title,
                "width": frame.width,
                "height": frame.height,
                "updatedAt": frame.updated_at,
            })
        })
        .collect();
    Ok(Success::new(text, json))
}

fn frame_not_found(frame_id: &str) -> Failure {
    Failure::new(
        Status::NotFound,
        format!("No frame \"{frame_id}\" on this board: `soreno design frame list` names them."),
    )
}

fn frame_show(sessions: &AgentSessions, board_id: &str, frame_id: &str) -> Outcome {
    let frame = sessions
        .cli_frame(board_id, frame_id)?
        .ok_or_else(|| frame_not_found(frame_id))?;
    Ok(Success::new(
        frame.html.clone(),
        serde_json::to_value(frame).unwrap_or_default(),
    ))
}

/// Hands a coding agent a local copy of an image or font the frame uses, to add to its project.
fn frame_export(
    sessions: &AgentSessions,
    board_id: &str,
    frame_id: &str,
    asset: &str,
    files_dir: &str,
) -> Outcome {
    let found = match asset.strip_prefix("soreno-asset:") {
        Some(hash) => sessions
            .cli_frame_asset(board_id, frame_id, hash)?
            .map(|found| (hash, found)),
        None => None,
    };
    let Some((hash, (mime, bytes))) = found else {
        return Err(Failure::new(
            Status::NotFound,
            format!("No frame \"{frame_id}\" using {asset} on this board: `soreno design frame show -- <id>` prints the soreno-asset: references of a frame."),
        ));
    };
    let extension = match mime.as_str() {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        "image/svg+xml" => "svg",
        "font/woff2" => "woff2",
        "font/woff" => "woff",
        "font/ttf" => "ttf",
        "font/otf" => "otf",
        _ => {
            return Err(Failure::new(
                Status::Error,
                format!("Unknown asset type {mime}."),
            ))
        }
    };
    let name = format!("{hash}.{extension}");
    let path = format!("{files_dir}{name}");
    let mut success = Success::new(
        path.clone(),
        json!({ "path": path, "mime": mime, "asset": asset }),
    );
    success.files.push(OutputFile {
        name,
        data: STANDARD.encode(bytes),
    });
    Ok(success)
}

fn frame_changed(board_id: &str, frame_id: &str, action: &str) -> Outcome {
    let mut success = Success::new(
        format!("Frame \"{frame_id}\" {action} the design board."),
        json!({ "id": frame_id, "boardId": board_id }),
    );
    success
        .events
        .push((DESIGN_FRAMES_EVENT, json!({ "boardId": board_id })));
    Ok(success)
}

fn sha256_hex(text: &str) -> String {
    hex(&Sha256::digest(text))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
#[path = "cli_bridge_tests.rs"]
mod tests;
