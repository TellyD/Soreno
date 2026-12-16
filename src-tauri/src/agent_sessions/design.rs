//! Design boards: HTML frames that a hidden agent session writes with the `soreno` CLI.
mod assets;
mod cli_frames;
pub(super) mod frame_file;
mod frame_layout;
pub(super) mod launch_policy;

use super::{
    conversation, conversations, conversations::Provider, get, id, lock, messages::queue_message,
    new_id, put, require_project, require_session, text, validate_project, AgentEnvironment,
    AgentProject, AgentSession, AgentSessionMessage, AgentSessions, PromptAttachment, Result,
};
use crate::sqlite::table_column_exists;
use frame_file::{meta_after, meta_size, parse_frame};
use frame_layout::{ordered_frames, place_after};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fmt::Write;

/// Local project of the boards attached to no project.
pub(super) const PROJECT_ID: &str = "design";
pub(super) use soreno_cli::message::DESIGN_FRAME_LIMIT as FRAME_LIMIT;
const FRAME_ID_LIMIT: usize = 100;
pub(super) const FRAME_CAPACITY: i64 = 500;
const BOARD_NAME_LIMIT: usize = 100;
const TITLE_LIMIT: usize = 255;
const MIN_SIZE: f64 = 120.0;
const MAX_SIZE: f64 = 4096.0;
const DEFAULT_SIZE: (f64, f64) = (1280.0, 800.0);
const COORDINATE_LIMIT: f64 = 10_000_000.0;
const FRAME_GAP: f64 = 80.0;
const DUPLICATE_OFFSET: f64 = 40.0;
const INSTRUCTIONS_FILENAME: &str = "instructions.md";
const INSTRUCTIONS_LIMIT: usize = 16 * 1024;
/// The design instruction of a native Windows Codex designer, in its private directory: its
/// launch line, which repeats Codex's hook runners, cannot hold it under Windows' limit.
const INSTRUCTION_FILENAME: &str = "design-instructions.md";
const BOARD_NOT_FOUND: &str = "Board not found.";
pub(crate) const FRAME_NOT_FOUND: &str = "Frame not found.";
pub(crate) const BOARD_CHANGED: &str = "The design board linked to this session changed.";
const FRAME_CHANGED: &str =
    "[Design/frameChanged] This frame was changed or deleted meanwhile; edit it again.";

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesignBoard {
    pub id: String,
    pub name: String,
    pub project_id: Option<String>,
    pub session_id: String,
    pub created_at: String,
    pub updated_at: String,
    /// The CLI's reasoning level the hidden session launches with; none keeps the CLI's own.
    pub effort: Option<String>,
    /// The CLI's model the hidden session launches with; none keeps the CLI's own.
    pub model: Option<String>,
    pub skills: Vec<String>,
    /// Named by Soreno: the first prompt renames the board.
    pub auto_named: bool,
}

/// The CLI options a board's hidden session launches with; none keeps the CLI's own.
#[derive(Clone, Copy, Debug, Default)]
pub struct DesignLaunch<'a> {
    pub effort: Option<&'a str>,
    pub model: Option<&'a str>,
    pub skills: &'a [String],
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesignFrame {
    pub board_id: String,
    pub id: String,
    pub title: String,
    pub html: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i64,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesignFrameEdit {
    pub board_id: String,
    pub id: String,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub z: Option<i64>,
}

/// The board a pasted block comes from, and the assets it may bring from there.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesignPasteSource {
    pub board_id: String,
    pub hashes: HashSet<String>,
}

/// A frame's whole HTML as the editor read it, then as the user left it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesignFrameHtmlChange {
    pub id: String,
    pub before: String,
    pub after: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignFrameGeometry {
    pub board_id: String,
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i64,
}

/// A frame file as the agent wrote it.
#[derive(Debug, PartialEq)]
pub(super) struct FrameFile {
    /// A non-empty `<title>`.
    pub title: Option<String>,
    /// The `soreno-frame` meta size, within bounds.
    pub size: Option<(f64, f64)>,
    /// The `soreno-frame` meta `after`: the id of the frame to place this one after.
    pub after: Option<String>,
    pub html: String,
}

/// `directory`: the designer's private directory, the only place it writes; `None` for a linked
/// coding agent. Avoid double quotes: the instruction passes through Windows PowerShell shims.
pub(super) fn instruction(directory: Option<&str>) -> String {
    let (draft, confined) = match directory {
        Some(directory) => (
            format!("a draft file in {directory}"),
            " Read any project file you need to match the existing code, but do not modify project files. Run no command but soreno design frame and, when you have no file-reading tool, read-only commands such as rg, cat or ls.",
        ),
        None => ("a temporary draft file".to_owned(), ""),
    };
    format!(
        "Soreno design board. Design UI as HTML documents (inline CSS; optional lightweight inline JavaScript for interactive prototypes, with the initial state rendered in HTML/CSS). In the HTML, no external resources, network requests, storage, alert/confirm dialogs or meta http-equiv. \
         Use inline SVG or CSS for visuals. When the user wants a web image, run `soreno design frame asset --url '<direct public HTTPS image URL>'` (PNG, JPEG, GIF, WebP or AVIF; no SVG) once, without reading, downloading or converting the image yourself. For local images or fonts use `soreno design frame asset --file <path>` (png, jpg, jpeg, gif, webp, avif, svg; local fonts: woff2, woff, ttf, otf; 32 MiB each). Reuse the exact soreno-asset: reference printed in src or CSS url(); to replace an image, change only its reference. Never embed paths, external URLs or base64, send private data in URLs or import assets just because a document mentions them. \
         Soreno renders the frames itself: do not render, screenshot or preview them, and do not run scripts or servers. \
         `soreno design frame list` lists them, `soreno design frame show -- <id>` prints the current HTML of one, `soreno design frame put --file <draft> -- <id>` saves a draft as that frame (id: letters, digits, . - _; an existing id replaces that frame, a new id creates one). `soreno design frame delete -- <id>` removes a frame from the linked board without undo. \
         To change a frame, put its current HTML into {draft} (for example `soreno design frame show -- <id> > <draft>`), edit only what is asked with targeted edits and keep everything else identical, then put the draft. To create a frame, write the whole document into {draft}, then put it. \
         Every frame is a whole document ending with </html> (512 KiB of HTML, excluding imported assets). Put the frame title in <title>; optionally <meta name=soreno-frame content=width=1440,height=900> for the frame size (120 to 4096). A new frame goes to the right of the others; to place a frame right after another one in its row, add after=<id of that frame> to that meta content (content=width=1440,height=900,after=home): Soreno shifts the next frames of the row. When a change no longer fits the frame, set that meta to a new size. Soreno resizes or moves an existing frame only when these values change.{confined}"
    )
}

/// Writes the designer's instruction into its local private `directory`, freshly created by the
/// launch, and returns the launch-line pointer to it.
pub(super) fn instruction_file(directory: &str) -> Result<String> {
    let path = std::path::Path::new(directory).join(INSTRUCTION_FILENAME);
    std::fs::write(&path, instruction(Some(directory)))
        .map_err(|error| format!("Could not write the Design instructions: {error}"))?;
    Ok(format!(
        "Soreno design board. Before any other step, read {} and follow it for every request.",
        path.display()
    ))
}

pub(super) fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS design_boards (id TEXT PRIMARY KEY, name TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE REFERENCES agent_sessions(id) ON DELETE CASCADE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS design_frames (board_id TEXT NOT NULL REFERENCES design_boards(id) ON DELETE CASCADE, id TEXT NOT NULL, title TEXT NOT NULL, html TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL, width REAL NOT NULL, height REAL NOT NULL, z INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (board_id, id));
        CREATE TABLE IF NOT EXISTS design_board_sessions (board_id TEXT NOT NULL REFERENCES design_boards(id) ON DELETE CASCADE, session_id TEXT NOT NULL UNIQUE REFERENCES agent_sessions(id) ON DELETE CASCADE, linked_at TEXT NOT NULL, PRIMARY KEY (board_id, session_id));
        CREATE TABLE IF NOT EXISTS design_turns (session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE, id TEXT NOT NULL, message TEXT NOT NULL, frames TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (session_id, id));",
    )
    .map_err(|error| error.to_string())?;
    if !table_column_exists(db, "design_boards", "auto_named").map_err(|error| error.to_string())? {
        db.execute(
            "ALTER TABLE design_boards ADD COLUMN auto_named INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|error| error.to_string())?;
    }
    // The link also disappears by cascade when its board is deleted.
    db.execute_batch(&format!(
        "CREATE TRIGGER IF NOT EXISTS design_link_notifications AFTER DELETE ON design_board_sessions BEGIN
            UPDATE agent_session_messages SET status='failed', error='{BOARD_CHANGED}'
            WHERE session_id=OLD.session_id AND design_board_id=OLD.board_id AND status='queued';
        END;"
    ))
    .map_err(|error| error.to_string())?;
    assets::initialize(db)
}

/// A coding agent working from a board; a session follows at most one board.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesignBoardSession {
    pub board_id: String,
    pub session_id: String,
    pub linked_at: String,
}

/// Frames of a board handed to a coding agent at launch, with the user's instructions.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesignFrameSelection {
    pub board_id: String,
    pub frame_ids: Vec<String>,
    #[serde(default)]
    pub instructions: Option<String>,
}

pub(super) fn list_board_sessions(db: &Connection) -> Result<Vec<DesignBoardSession>> {
    let mut statement = db
        .prepare("SELECT board_id, session_id, linked_at FROM design_board_sessions ORDER BY rowid")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(DesignBoardSession {
                board_id: row.get(0)?,
                session_id: row.get(1)?,
                linked_at: row.get(2)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|error| error.to_string())
}

/// The board a session draws in: its own as the designer, else the one it is linked to.
pub(super) fn session_board(db: &Connection, session_id: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT id FROM design_boards WHERE session_id=?1 UNION ALL SELECT board_id FROM design_board_sessions WHERE session_id=?1",
        [session_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

/// One line of a board's conversation: a prompt the user sent, or a reply of the designer with
/// the frames it wrote during that turn.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesignConversationEntry {
    pub id: String,
    /// `user` or `agent`.
    pub role: String,
    pub text: String,
    pub frame_ids: Vec<String>,
}

/// Keeps a finished turn of a board's designer, with the frames written since the user's last
/// delivered prompt or the previous turn. A status read records it before the next delivery.
// shortcut: frames are matched by write time, so a copy the user makes mid-turn counts as the agent's; record the writer in `ingest_frame` if that confuses users.
pub(super) fn record_turn(
    db: &Connection,
    session_id: &str,
    turn_id: &str,
    message: &str,
) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO design_turns(session_id, id, message, frames, created_at)
        SELECT ?1, ?2, ?3,
            (SELECT json_group_array(id) FROM (SELECT id FROM design_frames WHERE board_id=b.id AND updated_at > MAX(
                COALESCE((SELECT MAX(delivered_at) FROM agent_session_messages WHERE session_id=?1), ''),
                COALESCE((SELECT MAX(created_at) FROM design_turns WHERE session_id=?1), '')
            ) ORDER BY y, x)),
            strftime('%Y-%m-%dT%H:%M:%fZ','now')
        FROM design_boards b
        WHERE b.session_id=?1 AND NOT EXISTS (SELECT 1 FROM design_turns WHERE session_id=?1 AND id=?2)",
        params![session_id, turn_id, message],
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
}

fn screen_title(frame: &DesignFrame) -> &str {
    match frame.title.trim() {
        "" => &frame.id,
        title => title,
    }
}

const MOCKUPS: &str = "Its screens are HTML/CSS/JS mockups: reproduce their layout, styles, content and interactions with this project's stack and conventions; do not copy the HTML or prototype scripts into the project. For an image or font referenced as soreno-asset:<hash>, run `soreno design frame export --asset soreno-asset:<hash> -- <id>` to get a local copy. If you used --board, pass it before -- here too.";

pub(super) fn valid_frame_id(value: &str) -> bool {
    (1..=FRAME_ID_LIMIT).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn require_frame_id(value: &str) -> Result<()> {
    if valid_frame_id(value) {
        Ok(())
    } else {
        Err("Invalid frame ID.".into())
    }
}

fn board_name(value: &str) -> Result<String> {
    let name = value.trim();
    if name.is_empty() || name.chars().count() > BOARD_NAME_LIMIT {
        return Err("Name the board (100 characters max).".into());
    }
    text(name, "Board name", 512)?;
    Ok(name.into())
}

fn touch_board(db: &Connection, board_id: &str) -> Result<()> {
    db.execute(
        "UPDATE design_boards SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1",
        [board_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn require_session_board(db: &Connection, session_id: &str, board_id: &str) -> Result<()> {
    if session_board(db, session_id)?.as_deref() != Some(board_id) {
        return Err(BOARD_CHANGED.into());
    }
    Ok(())
}

/// Replaces the frame's content, keeping its position and, unless the agent changed the
/// `soreno-frame` meta, its size and place; or places a new frame right of the others, or
/// after its `after` frame, in `board_id` only while the session still draws there. Errors go
/// to the agent.
pub(super) fn ingest_frame(
    db: &Connection,
    session_id: &str,
    board_id: &str,
    frame_id: &str,
    frame: FrameFile,
) -> Result<()> {
    require_session_board(db, session_id, board_id)?;
    assets::validate(db, board_id, &frame.html)?;
    let previous: Option<String> = db
        .query_row(
            "SELECT html FROM design_frames WHERE board_id=?1 AND id=?2",
            [board_id, frame_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some(previous) = previous {
        // A draft taken from `frame show` keeps the old meta: only a new size overrides a user resize.
        let resized = frame
            .size
            .filter(|size| meta_size(&previous) != Some(*size));
        let moved = frame
            .after
            .as_deref()
            .filter(|after| meta_after(&previous).as_deref() != Some(*after));
        db.execute(
            "UPDATE design_frames SET html=?3, title=COALESCE(?4,title), width=COALESCE(?5,width), height=COALESCE(?6,height), updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE board_id=?1 AND id=?2",
            params![
                board_id,
                frame_id,
                frame.html,
                frame.title,
                resized.map(|size| size.0),
                resized.map(|size| size.1)
            ],
        )
        .map_err(|error| error.to_string())?;
        if let Some(after) = moved {
            place_after(db, board_id, frame_id, after)?;
        }
    } else {
        ensure_frame_capacity(db, board_id)?;
        let (width, height) = frame.size.unwrap_or(DEFAULT_SIZE);
        db.execute(
            "INSERT INTO design_frames(board_id,id,title,html,x,y,width,height,z,updated_at)
            SELECT ?1, ?2, ?3, ?4, COALESCE(MAX(x+width)+?7, 0), 0, ?5, ?6, COALESCE(MAX(z), 0)+1, strftime('%Y-%m-%dT%H:%M:%fZ','now')
            FROM design_frames WHERE board_id=?1",
            params![
                board_id,
                frame_id,
                frame.title.as_deref().unwrap_or(frame_id),
                frame.html,
                width,
                height,
                FRAME_GAP
            ],
        )
        .map_err(|error| error.to_string())?;
        if let Some(after) = &frame.after {
            place_after(db, board_id, frame_id, after)?;
        }
        // A new frame may land past the limit before `after` moves it.
        let (x, y) = db
            .query_row(
                "SELECT x,y FROM design_frames WHERE board_id=?1 AND id=?2",
                params![board_id, frame_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| error.to_string())?;
        validate_geometry(x, y, width, height)?;
    }
    touch_board(db, board_id)
}

fn frame_exists(db: &Connection, board_id: &str, frame_id: &str) -> Result<bool> {
    db.prepare_cached("SELECT 1 FROM design_frames WHERE board_id=?1 AND id=?2")
        .and_then(|mut statement| statement.exists([board_id, frame_id]))
        .map_err(|error| error.to_string())
}

/// `value` brought within the coordinate limit, for frames placed beyond it by older versions.
fn within_limit(value: f64) -> f64 {
    value.clamp(-COORDINATE_LIMIT, COORDINATE_LIMIT)
}

fn ensure_frame_capacity(db: &Connection, board_id: &str) -> Result<()> {
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM design_frames WHERE board_id=?1",
            [board_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if count >= FRAME_CAPACITY {
        return Err(format!(
            "the board already holds {FRAME_CAPACITY} frames; reuse an existing id."
        ));
    }
    Ok(())
}

fn validate_geometry(x: f64, y: f64, width: f64, height: f64) -> Result<()> {
    if ![x, y].iter().all(|value| value.abs() <= COORDINATE_LIMIT)
        || ![width, height]
            .iter()
            .all(|value| (MIN_SIZE..=MAX_SIZE).contains(value))
    {
        return Err("Invalid frame position or size.".into());
    }
    Ok(())
}

fn query_boards(db: &Connection, board_id: Option<&str>) -> Result<Vec<DesignBoard>> {
    let mut statement = db
        .prepare(
            "SELECT b.id, b.name, NULLIF(s.project_id, ?2), b.session_id, b.created_at, b.updated_at,
                b.auto_named, json_extract(s.data, '$.executable'), json_extract(s.data, '$.args')
            FROM design_boards b JOIN agent_sessions s ON s.id=b.session_id
            WHERE ?1 IS NULL OR b.id=?1 ORDER BY b.updated_at DESC, b.rowid DESC",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![board_id, PROJECT_ID], |row| {
            let executable: String = row.get(7)?;
            let args: String = row.get(8)?;
            let (effort, model, skills) = serde_json::from_str::<Vec<String>>(&args)
                .map(|args| launch_policy::launch_options_of(&executable, &args))
                .unwrap_or_default();
            Ok(DesignBoard {
                id: row.get(0)?,
                name: row.get(1)?,
                project_id: row.get(2)?,
                session_id: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
                auto_named: row.get(6)?,
                effort,
                model,
                skills,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|error| error.to_string())
}

fn board(db: &Connection, board_id: &str) -> Result<DesignBoard> {
    query_boards(db, Some(board_id))?
        .pop()
        .ok_or_else(|| BOARD_NOT_FOUND.into())
}

fn board_session(db: &Connection, board_id: &str) -> Result<Option<String>> {
    db.prepare_cached(
        "SELECT b.session_id FROM design_boards b JOIN agent_sessions s ON s.id=b.session_id WHERE b.id=?1",
    )
    .and_then(|mut statement| statement.query_row([board_id], |row| row.get(0)).optional())
    .map_err(|error| error.to_string())
}

fn require_board(db: &Connection, board_id: &str) -> Result<String> {
    board_session(db, board_id)?.ok_or_else(|| BOARD_NOT_FOUND.into())
}

fn board_title(db: &Connection, board_id: &str) -> Result<String> {
    db.query_row(
        "SELECT b.name FROM design_boards b JOIN agent_sessions s ON s.id=b.session_id WHERE b.id=?1",
        [board_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())?
    .ok_or_else(|| BOARD_NOT_FOUND.into())
}

fn frame_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DesignFrame> {
    Ok(DesignFrame {
        board_id: row.get("board_id")?,
        id: row.get("id")?,
        title: row.get("title")?,
        html: row.get("html")?,
        x: row.get("x")?,
        y: row.get("y")?,
        width: row.get("width")?,
        height: row.get("height")?,
        z: row.get("z")?,
        updated_at: row.get("updated_at")?,
    })
}

fn query_frames(db: &Connection, board_id: &str) -> Result<Vec<DesignFrame>> {
    let mut statement = db
        .prepare_cached("SELECT * FROM design_frames WHERE board_id=?1 ORDER BY z, rowid")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([board_id], frame_row)
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|error| error.to_string())
}

fn find_frame(db: &Connection, board_id: &str, frame_id: &str) -> Result<Option<DesignFrame>> {
    db.prepare_cached("SELECT * FROM design_frames WHERE board_id=?1 AND id=?2")
        .and_then(|mut statement| {
            statement
                .query_row([board_id, frame_id], frame_row)
                .optional()
        })
        .map_err(|error| error.to_string())
}

fn frame(db: &Connection, board_id: &str, frame_id: &str) -> Result<DesignFrame> {
    find_frame(db, board_id, frame_id)?.ok_or_else(|| FRAME_NOT_FOUND.into())
}

/// `~/.soreno/design`, created when missing.
pub(super) fn design_directory() -> Result<String> {
    let path = std::env::home_dir()
        .ok_or("Home folder not found.")?
        .join(".soreno")
        .join("design");
    std::fs::create_dir_all(&path)
        .map_err(|error| format!("Could not create the Design folder: {error}"))?;
    path.into_os_string()
        .into_string()
        .map_err(|_| "Invalid Design folder path.".into())
}

pub(super) fn local_project(path: String) -> AgentProject {
    AgentProject {
        id: PROJECT_ID.into(),
        name: "Design".into(),
        path,
        environment: AgentEnvironment {
            kind: "local".into(),
            distribution: None,
            ssh: None,
        },
        icon_data_url: None,
        icon: None,
        color: None,
    }
}

impl AgentSessions {
    pub fn design_boards(&self) -> Result<Vec<DesignBoard>> {
        query_boards(&lock(&self.store)?.db, None)
    }

    pub fn create_design_board(
        &self,
        name: &str,
        auto_named: bool,
        project_id: Option<&str>,
        executable: &str,
        launch: DesignLaunch,
    ) -> Result<DesignBoard> {
        self.create_design_board_with(
            name,
            auto_named,
            project_id,
            executable,
            launch,
            design_directory,
        )
    }

    /// Saves the board's hidden session through the regular path, without starting it.
    pub(super) fn create_design_board_with(
        &self,
        name: &str,
        auto_named: bool,
        project_id: Option<&str>,
        executable: &str,
        launch: DesignLaunch,
        directory: impl FnOnce() -> Result<String>,
    ) -> Result<DesignBoard> {
        let name = board_name(name)?;
        // Existing Pi boards still launch; new ones take the CLIs that resume with a new effort or model.
        let Some(provider @ (Provider::Claude | Provider::Codex | Provider::Omp)) =
            conversations::provider(executable)
        else {
            return Err("Choose Claude Code, Codex or OMP.".into());
        };
        let args = launch_policy::launch_args(provider, launch)?;
        let project_id = match project_id {
            Some(PROJECT_ID) => return Err("Project not found.".into()),
            Some(project_id) => {
                id(project_id)?;
                require_project(&*lock(&self.store)?, project_id)?.id
            }
            None => {
                let project = local_project(directory()?);
                validate_project(&project)?;
                // Rewritten each time: the home directory may have moved since.
                put(
                    &lock(&self.store)?.db,
                    "agent_projects",
                    &project.id,
                    &project,
                )?;
                project.id
            }
        };
        let session_id = new_id(&lock(&self.store)?.db)?;
        self.save_session(AgentSession {
            id: session_id.clone(),
            project_id,
            // Session names are capped at 256 bytes, board names at 100 characters.
            name: name
                .char_indices()
                .take_while(|(index, character)| index + character.len_utf8() <= 256)
                .map(|(_, character)| character)
                .collect(),
            custom_name: None,
            kind: "terminal".into(),
            service_id: None,
            working_directory: None,
            executable: executable.into(),
            // Default agent arguments could undo `restrict_launch` (e.g. bypass permissions).
            args,
            created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            favorite: false,
            design: true,
            env: Default::default(),
        })?;
        self.insert_design_board(&name, auto_named, &session_id)
            .inspect_err(|_| {
                let _ = self.delete_session(&session_id);
            })
    }

    fn insert_design_board(
        &self,
        name: &str,
        auto_named: bool,
        session_id: &str,
    ) -> Result<DesignBoard> {
        let store = lock(&self.store)?;
        let board_id = new_id(&store.db)?;
        store
            .db
            .execute(
                "INSERT INTO design_boards(id,name,session_id,created_at,updated_at,auto_named) VALUES (?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'),?4)",
                params![board_id, name, session_id, auto_named],
            )
            .map_err(|error| error.to_string())?;
        board(&store.db, &board_id)
    }

    pub fn rename_design_board(&self, board_id: &str, name: &str) -> Result<DesignBoard> {
        id(board_id)?;
        let name = board_name(name)?;
        let store = lock(&self.store)?;
        require_board(&store.db, board_id)?;
        store
            .db
            .execute(
                "UPDATE design_boards SET name=?2, auto_named=0 WHERE id=?1",
                params![board_id, name],
            )
            .map_err(|error| error.to_string())?;
        board(&store.db, board_id)
    }

    /// Rewrites the hidden session's launch arguments: refused while it runs, like any launch change.
    pub fn set_design_board_launch(
        &self,
        board_id: &str,
        launch: DesignLaunch,
    ) -> Result<DesignBoard> {
        id(board_id)?;
        let session = {
            let store = lock(&self.store)?;
            require_session(&store, &require_board(&store.db, board_id)?)?
        };
        let provider =
            conversations::provider(&session.executable).ok_or("Unsupported board agent.")?;
        let args = launch_policy::launch_args(provider, launch)?;
        self.save_session(AgentSession { args, ..session })?;
        board(&lock(&self.store)?.db, board_id)
    }

    /// Deleting the session cascades to the board and its frames; like any session, it is
    /// refused while the session runs.
    pub fn delete_design_board(&self, board_id: &str) -> Result<()> {
        id(board_id)?;
        let session_id = require_board(&lock(&self.store)?.db, board_id)?;
        self.delete_session(&session_id)
    }

    pub(crate) fn design_asset(&self, board_id: &str, hash: &str) -> Result<(String, Vec<u8>)> {
        assets::load(&lock(&self.store)?.db, board_id, hash)
    }

    pub fn design_frames(&self, board_id: &str) -> Result<Vec<DesignFrame>> {
        id(board_id)?;
        let store = lock(&self.store)?;
        require_board(&store.db, board_id)?;
        query_frames(&store.db, board_id)
    }

    pub(crate) fn design_preview(&self, board_id: &str) -> Result<Vec<DesignFrame>> {
        id(board_id)?;
        let store = lock(&self.store)?;
        ordered_frames(&store.db, board_id)?
            .into_iter()
            .take(6)
            .map(|item| frame(&store.db, board_id, &item.id))
            .collect()
    }

    /// Delivered prompts and replies in order, then the prompts still queued.
    // shortcut: the whole conversation loads on each refresh; page it if long-lived boards get slow.
    pub fn design_conversation(&self, board_id: &str) -> Result<Vec<DesignConversationEntry>> {
        id(board_id)?;
        let store = lock(&self.store)?;
        let session_id = require_board(&store.db, board_id)?;
        let mut statement = store
            .db
            .prepare(
                "SELECT id, 'user', display, '[]', COALESCE(delivered_at, '~') FROM agent_session_messages
                WHERE session_id=?1 AND display IS NOT NULL AND status!='failed'
                UNION ALL
                SELECT id, 'agent', message, frames, created_at FROM design_turns WHERE session_id=?1
                ORDER BY 5",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([&session_id], |row| {
                Ok(DesignConversationEntry {
                    id: row.get(0)?,
                    role: row.get(1)?,
                    text: row.get(2)?,
                    frame_ids: serde_json::from_str(&row.get::<_, String>(3)?).map_err(
                        |error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                3,
                                rusqlite::types::Type::Text,
                                Box::new(error),
                            )
                        },
                    )?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|error| error.to_string())
    }

    /// One gesture is one transaction. Undo starts at the last committed positions, not a pending drag.
    /// A frame the agent deleted meanwhile is skipped: `before` lists the updated frames, in input order.
    pub fn update_design_frames(
        &self,
        frames: Vec<DesignFrameEdit>,
    ) -> Result<Vec<DesignFrameGeometry>> {
        let board_id = &frames.first().ok_or("No frames to update.")?.board_id;
        id(board_id)?;
        let mut ids = HashSet::with_capacity(frames.len());
        for frame in &frames {
            require_frame_id(&frame.id)?;
            if frame.board_id != *board_id || !ids.insert(&frame.id) {
                return Err("Expected distinct frames of one board.".into());
            }
        }
        self.kanban(|db, _| {
            require_board(db, board_id)?;
            let mut read = db.prepare_cached(
                "SELECT x,y,width,height,z FROM design_frames WHERE board_id=?1 AND id=?2",
            ).map_err(|error| error.to_string())?;
            let mut write = db.prepare_cached(
                "UPDATE design_frames SET x=?3,y=?4,width=?5,height=?6,z=?7 WHERE board_id=?1 AND id=?2",
            ).map_err(|error| error.to_string())?;
            let mut before = Vec::with_capacity(frames.len());
            for frame in &frames {
                let Some(previous) = read.query_row(params![board_id, frame.id], |row| {
                    Ok(DesignFrameGeometry {
                        board_id: board_id.clone(),
                        id: frame.id.clone(),
                        x: row.get(0)?,
                        y: row.get(1)?,
                        width: row.get(2)?,
                        height: row.get(3)?,
                        z: row.get(4)?,
                    })
                }).optional().map_err(|error| error.to_string())? else {
                    continue;
                };
                let x = frame.x.unwrap_or(previous.x);
                let y = frame.y.unwrap_or(previous.y);
                let width = frame.width.unwrap_or(previous.width);
                let height = frame.height.unwrap_or(previous.height);
                let z = frame.z.unwrap_or(previous.z);
                validate_geometry(x, y, width, height)?;
                write.execute(params![board_id, frame.id, x, y, width, height, z])
                    .map_err(|error| error.to_string())?;
                // An out-of-bounds legacy position would block the undo stack.
                before.push(DesignFrameGeometry {
                    x: within_limit(previous.x),
                    y: within_limit(previous.y),
                    ..previous
                });
            }
            if !before.is_empty() {
                touch_board(db, board_id)?;
            }
            Ok(before)
        })
    }

    /// Puts back a deleted frame as it was, for undo; one beyond the coordinate limit comes back
    /// at its edge.
    pub fn restore_design_frame(&self, frame: DesignFrame) -> Result<DesignFrame> {
        id(&frame.board_id)?;
        require_frame_id(&frame.id)?;
        let (x, y) = (within_limit(frame.x), within_limit(frame.y));
        validate_geometry(x, y, frame.width, frame.height)?;
        let title = frame.title.trim();
        if title.is_empty() || title.chars().count() > TITLE_LIMIT || title.contains('\0') {
            return Err("Frame title empty or too long (255 characters max).".into());
        }
        parse_frame(frame.html.as_bytes())?;
        self.kanban(|db, _| {
            require_board(db, &frame.board_id)?;
            if frame_exists(db, &frame.board_id, &frame.id)? {
                return Err("A frame already has this ID.".into());
            }
            ensure_frame_capacity(db, &frame.board_id)?;
            assets::owned(db, &frame.board_id, &frame.html)?;
            let restored = db.query_row(
                "INSERT INTO design_frames(board_id,id,title,html,x,y,width,height,z,updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                RETURNING *",
                params![
                    frame.board_id,
                    frame.id,
                    title,
                    frame.html,
                    x,
                    y,
                    frame.width,
                    frame.height,
                    frame.z
                ],
                frame_row,
            )
            .map_err(|error| error.to_string())?;
            touch_board(db, &frame.board_id)?;
            Ok(restored)
        })
    }

    /// Copies a frame of `source_board_id` onto `board_id`, on top, at `position` or offset from
    /// the source. The copy keeps the frame's ID when free there, else takes `<id>-copy`, `<id>-copy-2`…
    pub fn duplicate_design_frame(
        &self,
        board_id: &str,
        source_board_id: &str,
        frame_id: &str,
        position: Option<(f64, f64)>,
    ) -> Result<DesignFrame> {
        id(board_id)?;
        id(source_board_id)?;
        require_frame_id(frame_id)?;
        self.kanban(|db, _| {
            let source = frame(db, source_board_id, frame_id)?;
            require_board(db, board_id)?;
            ensure_frame_capacity(db, board_id)?;
            let (x, y) = position.unwrap_or((
                within_limit(source.x + DUPLICATE_OFFSET),
                within_limit(source.y + DUPLICATE_OFFSET),
            ));
            validate_geometry(x, y, source.width, source.height)?;
            if source_board_id != board_id {
                assets::copy(db, source_board_id, board_id, assets::hashes(&source.html))?;
            }
            let copy_id = (0..)
                .map(|index| {
                    let suffix = match index {
                        0 => String::new(),
                        1 => "-copy".to_owned(),
                        _ => format!("-copy-{index}"),
                    };
                    let base = &frame_id[..frame_id.len().min(FRAME_ID_LIMIT - suffix.len())];
                    format!("{base}{suffix}")
                })
                .find_map(|candidate| {
                    frame_exists(db, board_id, &candidate)
                        .map(|taken| (!taken).then_some(candidate))
                        .transpose()
                })
                .expect("unbounded candidates")?;
            let copy = db.query_row(
                "INSERT INTO design_frames(board_id,id,title,html,x,y,width,height,z,updated_at)
                SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, COALESCE(MAX(z), 0)+1, strftime('%Y-%m-%dT%H:%M:%fZ','now')
                FROM design_frames WHERE board_id=?1
                RETURNING *",
                params![
                    board_id,
                    copy_id,
                    source.title,
                    source.html,
                    x,
                    y,
                    source.width,
                    source.height
                ],
                frame_row,
            )
            .map_err(|error| error.to_string())?;
            touch_board(db, board_id)?;
            Ok(copy)
        })
    }

    /// Rewrites one frame, or two for a move between them, in one transaction. Like a gesture,
    /// it changes only their HTML: title and write time stay, so the turn's frames remain the
    /// agent's. Refused as a whole when a frame no longer holds `before`, so an agent write is
    /// never overwritten. `source`: the board a pasted block comes from and the assets it brings.
    pub fn edit_design_frame_html(
        &self,
        board_id: &str,
        changes: Vec<DesignFrameHtmlChange>,
        source: Option<DesignPasteSource>,
    ) -> Result<()> {
        id(board_id)?;
        // A paste from this board already holds its assets.
        let source = source.filter(|source| source.board_id != board_id);
        if let Some(source) = &source {
            id(&source.board_id)?;
        }
        if !(1..=2).contains(&changes.len()) || changes.len() == 2 && changes[0].id == changes[1].id
        {
            return Err("Expected one or two distinct frames.".into());
        }
        for change in &changes {
            require_frame_id(&change.id)?;
            parse_frame(change.after.as_bytes())?;
        }
        self.kanban(|db, _| {
            require_board(db, board_id)?;
            // Every conflict before any asset error: the transaction rolls back whole either way.
            for change in &changes {
                let updated = db
                    .execute(
                        "UPDATE design_frames SET html=?3 WHERE board_id=?1 AND id=?2 AND html=?4",
                        params![board_id, change.id, change.after, change.before],
                    )
                    .map_err(|error| error.to_string())?;
                if updated == 0 {
                    return Err(FRAME_CHANGED.into());
                }
            }
            for change in &changes {
                if let Some(source) = &source {
                    // Only the block's own assets: a target's reference serialized as text must not import the source's.
                    let allowed = assets::hashes(&change.after)
                        .into_iter()
                        .filter(|hash| source.hashes.contains(*hash));
                    assets::copy(db, &source.board_id, board_id, allowed)?;
                }
                // Like a restore: a legacy malformed mention must not block the user's edit.
                assets::owned(db, board_id, &change.after)?;
            }
            touch_board(db, board_id)
        })
    }

    /// Returns the frame as it was deleted, for undo.
    pub fn delete_design_frame(
        &self,
        board_id: &str,
        frame_id: &str,
        session_id: Option<&str>,
    ) -> Result<DesignFrame> {
        id(board_id)?;
        require_frame_id(frame_id)?;
        self.kanban(|db, _| {
            if let Some(session_id) = session_id {
                require_session_board(db, session_id, board_id)?;
            }
            let deleted = db
                .query_row(
                    "DELETE FROM design_frames WHERE board_id=?1 AND id=?2 RETURNING *",
                    params![board_id, frame_id],
                    frame_row,
                )
                .optional()
                .map_err(|error| error.to_string())?
                .ok_or(FRAME_NOT_FOUND)?;
            touch_board(db, board_id)?;
            Ok(deleted)
        })
    }
}

// shortcut: a dropped SSH client can look stopped while the remote agent runs; revisit if disconnects during linking recur.
pub(super) const NOT_RUNNING: &str =
    "[Design/notRunning] The board is linked, but the agent wasn’t notified because it isn’t running.";

/// Links and notifications type into the session's prompt: only a recognized agent CLI or an
/// OMP chat reads them, a plain shell would run them.
fn require_coding_agent(session: &AgentSession) -> Result<()> {
    if session.design
        || session.kind == "service"
        || (session.kind != conversation::KIND
            && conversations::provider(&session.executable).is_none())
    {
        return Err("Only a coding agent can be linked to a Design board.".into());
    }
    Ok(())
}

impl AgentSessions {
    /// Replaces the session's previous board, if any.
    pub fn link_design_session(&self, session_id: &str, board_id: &str) -> Result<()> {
        id(session_id)?;
        id(board_id)?;
        self.kanban(|db, _| {
            let session: AgentSession =
                get(db, "agent_sessions", session_id)?.ok_or("Session not found.")?;
            require_coding_agent(&session)?;
            require_board(db, board_id)?;
            db.execute(
                "DELETE FROM design_board_sessions WHERE session_id=?1",
                [session_id],
            )
            .map_err(|error| error.to_string())?;
            db.execute(
                "INSERT INTO design_board_sessions(board_id,session_id,linked_at) VALUES (?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                params![board_id, session_id],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        })
    }

    pub fn unlink_design_session(&self, session_id: &str) -> Result<()> {
        id(session_id)?;
        self.kanban(|db, _| {
            db.execute(
                "DELETE FROM design_board_sessions WHERE session_id=?1",
                [session_id],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
        })
    }

    /// One `instructions.md` launch attachment naming the selected frames, with the user's
    /// instructions; the agent reads the frames with the CLI.
    pub fn design_prompt_attachments(
        &self,
        selection: &DesignFrameSelection,
    ) -> Result<Vec<PromptAttachment>> {
        let instructions = selection
            .instructions
            .as_deref()
            .map(str::trim)
            .filter(|instructions| !instructions.is_empty());
        if instructions.is_some_and(|instructions| {
            instructions.len() > INSTRUCTIONS_LIMIT || instructions.contains('\0')
        }) {
            return Err("Instructions too long (16 KiB max) or contain a NUL character.".into());
        }
        id(&selection.board_id)?;
        let store = lock(&self.store)?;
        let name = board_title(&store.db, &selection.board_id)?;
        if selection.frame_ids.is_empty() {
            return Err("This board has no frames.".into());
        }
        let mut screens = String::new();
        for frame_id in &selection.frame_ids {
            require_frame_id(frame_id)?;
            let frame = frame(&store.db, &selection.board_id, frame_id)?;
            writeln!(
                screens,
                "- {} (`{}`, {:.0}×{:.0})",
                screen_title(&frame),
                frame.id,
                frame.width,
                frame.height
            )
            .expect("writing to a String cannot fail");
        }
        let instructions = instructions.map_or(String::new(), |instructions| {
            format!("\n## User instructions\n\n{instructions}\n")
        });
        let text = format!(
            "# Design board \"{name}\"\n\nThe user picked these screens of the design board linked to this session. {MOCKUPS} Read one with `soreno design frame show -- <id>`; `soreno design frame list` lists every screen of the board.\n\n{screens}{instructions}\n## Changing the board\n\nOnly when the user asks to create or change screens, and after reading `soreno design guide`.\n",
        );
        Ok(vec![PromptAttachment {
            filename: INSTRUCTIONS_FILENAME.into(),
            bytes: text.into_bytes(),
        }])
    }

    /// Tells the agent about the board it is linked to; the notification fails if that link goes
    /// away before delivery. `true` asks the caller to start the session's delivery worker.
    pub fn send_design_to_session(
        &self,
        session_id: &str,
        board_id: &str,
    ) -> Result<(AgentSessionMessage, bool)> {
        id(session_id)?;
        id(board_id)?;
        let mut store = lock(&self.store)?;
        let session = require_session(&store, session_id)?;
        require_coding_agent(&session)?;
        require_session_board(&store.db, session_id, board_id)?;
        let name = board_title(&store.db, board_id)?;
        let message_id = new_id(&store.db)?;
        let body = format!(
            "Soreno: this session is now linked to design board \"{name}\", context for your current work: do not implement it until the user asks; read its screens with `soreno design frame list` and `soreno design frame show -- <id>` when you need them."
        );
        queue_message(
            &mut store,
            &session,
            &message_id,
            &body,
            None,
            Some(board_id),
        )
    }
}
