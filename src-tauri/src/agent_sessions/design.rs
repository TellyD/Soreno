//! Design boards: HTML frames that a hidden agent session writes with the `soreno` CLI.
mod cli_frames;
pub(super) mod frame_file;
mod frame_layout;
pub(super) mod launch_policy;

use super::{
    conversations, conversations::Provider, get, id, lock, new_id, put, require_project,
    require_session, runtime_status, text, validate_project, AgentEnvironment, AgentProject,
    AgentSession, AgentSessionMessage, AgentSessions, PromptAttachment, Result,
};
use crate::sqlite::table_column_exists;
use frame_file::{meta_after, meta_size, parse_frame};
use frame_layout::{place_after, reading_rows};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// Local project of the boards attached to no project.
pub(super) const PROJECT_ID: &str = "design";
pub(super) const FRAME_LIMIT: usize = 512 * 1024;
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
    /// Named by Soreno: the first prompt renames the board.
    pub auto_named: bool,
}

/// The CLI options a board's hidden session launches with; none keeps the CLI's own.
#[derive(Clone, Copy, Debug, Default)]
pub struct DesignLaunch<'a> {
    pub effort: Option<&'a str>,
    pub model: Option<&'a str>,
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
/// coding agent. No quote: a native Windows Codex launch passes it as a TOML literal string.
pub(super) fn instruction(directory: Option<&str>) -> String {
    let (draft, confined) = match directory {
        Some(directory) => (
            format!("a draft file in {directory}"),
            " Run no command but soreno design frame, and do not modify project files.",
        ),
        None => ("a temporary draft file".to_owned(), ""),
    };
    format!(
        "Soreno design board. You design UI as standalone HTML documents (inline CSS; optional lightweight inline JavaScript for interactive prototypes when helpful or asked, keeping the initial state rendered in HTML/CSS; no external resources: no remote fonts, images, scripts, network requests, storage or alert/confirm dialogs; use inline SVG or CSS for visuals; no meta http-equiv). Soreno renders the frames itself: do not render, screenshot or preview them, and do not run scripts or servers. Frames go through the soreno CLI: `soreno design frame list` lists them, `soreno design frame show -- <id>` prints the current HTML of one, `soreno design frame put --file <draft> -- <id>` saves a draft as that frame (id: letters, digits, . - _; an existing id replaces that frame, a new id creates one). `soreno design frame delete -- <id>` removes a frame from the linked board without undo. To change a frame, put its current HTML into {draft} (for example `soreno design frame show -- <id> > <draft>`), edit only what is asked with targeted edits and keep everything else identical, then put the draft. To create a frame, write the whole document into {draft}, then put it. Every frame is a whole document ending with </html>. Put the frame title in <title>; optionally <meta name=soreno-frame content=width=1440,height=900> for the frame size (120 to 4096). A new frame goes to the right of the others; to place a frame right after another one in its row, add after=<id of that frame> to that meta content (content=width=1440,height=900,after=home): Soreno shifts the next frames of the row. When a change no longer fits the frame, set that meta to a new size. Soreno resizes or moves an existing frame only when these values change.{confined}"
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
    Ok(())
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

/// The board and the requested frames in order, else all its frames in reading order.
fn selected_frames(
    db: &Connection,
    board_id: &str,
    frame_ids: Option<&[String]>,
) -> Result<(DesignBoard, Vec<DesignFrame>)> {
    id(board_id)?;
    let found = board(db, board_id)?;
    let frames = match frame_ids {
        Some(frame_ids) => frame_ids
            .iter()
            .map(|frame_id| {
                require_frame_id(frame_id)?;
                frame(db, board_id, frame_id)
            })
            .collect::<Result<Vec<_>>>()?,
        None => reading_rows(query_frames(db, board_id, None)?, |frame| {
            (frame.x, frame.y, frame.height)
        })
        .concat(),
    };
    Ok((found, frames))
}

fn screen_title(frame: &DesignFrame) -> &str {
    match frame.title.trim() {
        "" => &frame.id,
        title => title,
    }
}

const MOCKUPS: &str = "Its screens are self-contained HTML/CSS/JS mockups: reproduce their layout, styles, content and interactions with this project's stack and conventions; do not copy the HTML or prototype scripts into the project.";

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
    }
    touch_board(db, board_id)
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
            let (effort, model) = serde_json::from_str::<Vec<String>>(&args)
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

fn query_frames(
    db: &Connection,
    board_id: &str,
    frame_id: Option<&str>,
) -> Result<Vec<DesignFrame>> {
    let mut statement = db
        .prepare(
            "SELECT board_id, id, title, html, x, y, width, height, z, updated_at FROM design_frames
            WHERE board_id=?1 AND (?2 IS NULL OR id=?2) ORDER BY z, rowid",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![board_id, frame_id], |row| {
            Ok(DesignFrame {
                board_id: row.get(0)?,
                id: row.get(1)?,
                title: row.get(2)?,
                html: row.get(3)?,
                x: row.get(4)?,
                y: row.get(5)?,
                width: row.get(6)?,
                height: row.get(7)?,
                z: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|error| error.to_string())
}

fn frame(db: &Connection, board_id: &str, frame_id: &str) -> Result<DesignFrame> {
    query_frames(db, board_id, Some(frame_id))?
        .pop()
        .ok_or_else(|| FRAME_NOT_FOUND.into())
}

/// `~/.soreno/design`, created when missing.
fn design_directory() -> Result<String> {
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
        // Existing OMP and Pi boards still launch; new ones take the CLIs that resume with a new effort or model.
        let Some(provider @ (Provider::Claude | Provider::Codex)) =
            conversations::provider(executable)
        else {
            return Err("Choose Claude Code or Codex.".into());
        };
        let args = launch_policy::launch_args(provider, launch)?;
        let project_id = match project_id {
            Some(PROJECT_ID) => return Err("Project not found.".into()),
            Some(project_id) => {
                id(project_id)?;
                require_project(&*lock(&self.store)?, project_id)?.id
            }
            None => {
                let project = AgentProject {
                    id: PROJECT_ID.into(),
                    name: "Design".into(),
                    path: directory()?,
                    environment: AgentEnvironment {
                        kind: "local".into(),
                        distribution: None,
                        ssh: None,
                    },
                    icon_data_url: None,
                    icon: None,
                    color: None,
                };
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
            // Only the chosen effort and model, not the user's default agent arguments: they could undo
            // `restrict_launch` (e.g. bypass permissions).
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
        board(&store.db, board_id)?;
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
            require_session(&store, &board(&store.db, board_id)?.session_id)?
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
        let session_id = board(&lock(&self.store)?.db, board_id)?.session_id;
        self.delete_session(&session_id)
    }

    pub fn design_frames(&self, board_id: &str) -> Result<Vec<DesignFrame>> {
        id(board_id)?;
        let store = lock(&self.store)?;
        board(&store.db, board_id)?;
        query_frames(&store.db, board_id, None)
    }

    /// Delivered prompts and replies in order, then the prompts still queued.
    // shortcut: the whole conversation loads on each refresh; page it if long-lived boards get slow.
    pub fn design_conversation(&self, board_id: &str) -> Result<Vec<DesignConversationEntry>> {
        id(board_id)?;
        let store = lock(&self.store)?;
        let session_id = board(&store.db, board_id)?.session_id;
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

    pub fn update_design_frame(
        &self,
        board_id: &str,
        frame_id: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        z: i64,
    ) -> Result<DesignFrame> {
        id(board_id)?;
        require_frame_id(frame_id)?;
        validate_geometry(x, y, width, height)?;
        self.kanban(|db, _| {
            frame(db, board_id, frame_id)?;
            db.execute(
                "UPDATE design_frames SET x=?3, y=?4, width=?5, height=?6, z=?7 WHERE board_id=?1 AND id=?2",
                params![board_id, frame_id, x, y, width, height, z],
            )
            .map_err(|error| error.to_string())?;
            touch_board(db, board_id)?;
            frame(db, board_id, frame_id)
        })
    }

    /// Puts back a deleted frame exactly as it was, for undo.
    pub fn restore_design_frame(&self, frame: DesignFrame) -> Result<DesignFrame> {
        id(&frame.board_id)?;
        require_frame_id(&frame.id)?;
        validate_geometry(frame.x, frame.y, frame.width, frame.height)?;
        let title = frame.title.trim();
        if title.is_empty() || title.chars().count() > TITLE_LIMIT || title.contains('\0') {
            return Err("Frame title empty or too long (255 characters max).".into());
        }
        parse_frame(frame.html.as_bytes())?;
        let restored = self.kanban(|db, _| {
            board(db, &frame.board_id)?;
            if !query_frames(db, &frame.board_id, Some(&frame.id))?.is_empty() {
                return Err("A frame already has this ID.".into());
            }
            ensure_frame_capacity(db, &frame.board_id)?;
            db.execute(
                "INSERT INTO design_frames(board_id,id,title,html,x,y,width,height,z,updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                params![
                    frame.board_id,
                    frame.id,
                    title,
                    frame.html,
                    frame.x,
                    frame.y,
                    frame.width,
                    frame.height,
                    frame.z
                ],
            )
            .map_err(|error| error.to_string())?;
            touch_board(db, &frame.board_id)?;
            self::frame(db, &frame.board_id, &frame.id)
        })?;
        Ok(restored)
    }

    /// The copy is named `<id>-copy`, then `<id>-copy-2`…, offset and put on top.
    pub fn duplicate_design_frame(&self, board_id: &str, frame_id: &str) -> Result<DesignFrame> {
        id(board_id)?;
        require_frame_id(frame_id)?;
        let copy = self.kanban(|db, _| {
            let source = frame(db, board_id, frame_id)?;
            ensure_frame_capacity(db, board_id)?;
            let copy_id = (1..)
                .map(|index| {
                    let suffix = if index == 1 {
                        "-copy".to_owned()
                    } else {
                        format!("-copy-{index}")
                    };
                    let base = &frame_id[..frame_id.len().min(FRAME_ID_LIMIT - suffix.len())];
                    format!("{base}{suffix}")
                })
                .find(|candidate| {
                    !query_frames(db, board_id, Some(candidate)).is_ok_and(|found| !found.is_empty())
                })
                .expect("unbounded candidates");
            db.execute(
                "INSERT INTO design_frames(board_id,id,title,html,x,y,width,height,z,updated_at)
                SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, MAX(z)+1, strftime('%Y-%m-%dT%H:%M:%fZ','now')
                FROM design_frames WHERE board_id=?1",
                params![
                    board_id,
                    copy_id,
                    source.title,
                    source.html,
                    source.x + DUPLICATE_OFFSET,
                    source.y + DUPLICATE_OFFSET,
                    source.width,
                    source.height
                ],
            )
            .map_err(|error| error.to_string())?;
            touch_board(db, board_id)?;
            frame(db, board_id, &copy_id)
        })?;
        Ok(copy)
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
            let deleted = frame(db, board_id, frame_id)?;
            db.execute(
                "DELETE FROM design_frames WHERE board_id=?1 AND id=?2",
                params![board_id, frame_id],
            )
            .map_err(|error| error.to_string())?;
            touch_board(db, board_id)?;
            Ok(deleted)
        })
    }
}

pub(super) const NOT_RUNNING: &str = "[Design/notRunning] Start the agent to send it the design.";

impl AgentSessions {
    /// Replaces the session's previous board, if any.
    pub fn link_design_session(&self, session_id: &str, board_id: &str) -> Result<()> {
        id(session_id)?;
        id(board_id)?;
        self.kanban(|db, _| {
            let session: AgentSession =
                get(db, "agent_sessions", session_id)?.ok_or("Session not found.")?;
            if session.design || session.kind == "service" {
                return Err("Only a coding agent can be linked to a Design board.".into());
            }
            board(db, board_id).map(|_| ())
        })?;
        self.kanban(|db, _| {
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
        let store = lock(&self.store)?;
        let (found, frames) =
            selected_frames(&store.db, &selection.board_id, Some(&selection.frame_ids))?;
        if frames.is_empty() {
            return Err("This board has no frames.".into());
        }
        let screens = frames
            .iter()
            .map(|frame| {
                format!(
                    "- {} (`{}`, {:.0}×{:.0})\n",
                    screen_title(frame),
                    frame.id,
                    frame.width,
                    frame.height
                )
            })
            .collect::<String>();
        let instructions = instructions.map_or(String::new(), |instructions| {
            format!("\n## User instructions\n\n{instructions}\n")
        });
        let text = format!(
            "# Design board \"{}\"\n\nThe user picked these screens of the design board linked to this session. {MOCKUPS} Read one with `soreno design frame show -- <id>`; `soreno design frame list` lists every screen of the board.\n\n{screens}{instructions}\n## Changing the board\n\nOnly when the user asks to create or change screens, and after reading `soreno design guide`.\n",
            found.name,
        );
        Ok(vec![PromptAttachment {
            filename: INSTRUCTIONS_FILENAME.into(),
            bytes: text.into_bytes(),
        }])
    }

    /// Queues a message telling the running session to read the board with the CLI, naming the
    /// selected frames if any; `true` asks the caller to start the session's delivery worker.
    pub fn send_design_to_session(
        &self,
        session_id: &str,
        board_id: &str,
        frame_ids: Option<&[String]>,
        update: bool,
    ) -> Result<(AgentSessionMessage, bool)> {
        id(session_id)?;
        let (found, frames, message_id) = {
            let store = lock(&self.store)?;
            if require_session(&store, session_id)?.design {
                return Err("Only a coding agent can receive a Design board.".into());
            }
            if runtime_status(&store, session_id)?.state != "running" {
                return Err(NOT_RUNNING.into());
            }
            let (found, frames) = selected_frames(&store.db, board_id, frame_ids)?;
            let message_id = new_id(&store.db)?;
            (found, frames, message_id)
        };
        let picked = match frame_ids {
            Some(_) => format!(
                " (the user picked {})",
                frames
                    .iter()
                    .map(|frame| format!("`{}` {}", frame.id, screen_title(frame)))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None => String::new(),
        };
        let body = if update {
            format!(
                "Soreno: design board \"{}\" was updated{picked}; re-read the screens you need with `soreno design frame list` and `soreno design frame show -- <id>`, and do not change your work until the user asks.",
                found.name
            )
        } else {
            format!(
                "Soreno: this session is now linked to design board \"{}\"{picked}, context for your current work: do not implement it until the user asks; read its screens with `soreno design frame list` and `soreno design frame show -- <id>` when you need them.",
                found.name
            )
        };
        self.send_message(session_id, &message_id, &body, None)
    }
}
