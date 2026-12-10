use super::{
    idle, lock, AgentConversation, AgentSessionStatus, ConversationProcess, Result, State,
    EXECUTABLE,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub(in crate::agent_sessions) fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_omp_conversations (session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id) ON DELETE CASCADE, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_omp_remote_runs (session_id TEXT PRIMARY KEY REFERENCES agent_sessions(id) ON DELETE CASCADE, data TEXT NOT NULL);",
    )
    .map_err(|error| error.to_string())
}

/// A session that stops being a conversation forgets the one it held.
pub(in crate::agent_sessions) fn forget(db: &Connection, session_id: &str) -> Result<()> {
    db.execute(
        "DELETE FROM agent_omp_conversations WHERE session_id=?1",
        [session_id],
    )
    .and_then(|_| {
        db.execute(
            "DELETE FROM agent_omp_remote_runs WHERE session_id=?1",
            [session_id],
        )
    })
    .map(|_| ())
    .map_err(|error| error.to_string())
}

/// Where Soreno left an SSH run under soreno-host: it resumes there when it attaches that run
/// again, without seeing a record twice.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(in crate::agent_sessions) struct Snapshot {
    pub(super) run: String,
    /// End of the last line applied to the state.
    pub(super) offset: u64,
    /// Pending dialog requests, by id.
    pub(super) dialogs: Vec<(String, String)>,
    pub(super) last_message: Option<String>,
    /// A turn in progress: shown at once, before OMP answers the reattach's `get_state`.
    #[serde(default)]
    pub(super) working: bool,
    /// The reply an `agent_end` without its messages falls back to.
    #[serde(default)]
    pub(super) last_assistant: Option<String>,
}

pub(in crate::agent_sessions) fn snapshot(
    db: &Connection,
    session_id: &str,
) -> Result<Option<Snapshot>> {
    let data = db
        .query_row(
            "SELECT data FROM agent_omp_remote_runs WHERE session_id=?1",
            [session_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    // An unreadable snapshot only costs an exact resume.
    Ok(data.and_then(|data| serde_json::from_str(&data).ok()))
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::agent_sessions) struct Conversation {
    pub(super) session_id: String,
    pub(super) session_file: Option<String>,
    pub(super) name: Option<String>,
}
impl Conversation {
    /// OMP is trusted, but its paths reach the next launch: keep them plausible.
    pub(super) fn validated(mut self) -> Option<Self> {
        let valid_id = !self.session_id.is_empty()
            && self.session_id.len() <= 128
            && !self.session_id.contains('\0');
        let valid_file = self.session_file.as_deref().is_none_or(|file| {
            file.len() <= 4096
                && !file.contains('\0')
                && (file.starts_with('/') || Path::new(file).is_absolute())
        });
        self.name = self.name.as_deref().and_then(clean_name);
        (valid_id && valid_file).then_some(self)
    }
}

/// First line, without control characters, of at most 512 characters.
pub(super) fn clean_name(text: &str) -> Option<String> {
    let name: String = text
        .trim()
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|character| !character.is_control())
        .take(512)
        .collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

fn stored(db: &Connection, session_id: &str) -> Result<Option<Conversation>> {
    db.query_row(
        "SELECT data FROM agent_omp_conversations WHERE session_id=?1",
        [session_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|error| error.to_string())?
    .map(|data| serde_json::from_str(&data).map_err(|error| error.to_string()))
    .transpose()
}

/// Persists the conversation the live run reports, and where a run under soreno-host stands,
/// then returns the latest known conversation.
pub(in crate::agent_sessions) fn reconcile(
    db: &Connection,
    session_id: &str,
    runtime: Option<&ConversationProcess>,
) -> Result<Option<Conversation>> {
    let saved = stored(db, session_id)?;
    let live = match runtime {
        Some(runtime) => {
            let mut state = lock(&runtime.state)?;
            save_snapshot(db, session_id, &mut state)?;
            state.conversation.clone()
        }
        None => None,
    };
    match live {
        Some(live) if saved.as_ref() != Some(&live) => {
            db.execute(
                "INSERT INTO agent_omp_conversations(session_id, data) VALUES (?1, ?2)
                ON CONFLICT(session_id) DO UPDATE SET data=excluded.data",
                params![
                    session_id,
                    serde_json::to_string(&live).map_err(|error| error.to_string())?
                ],
            )
            .map_err(|error| error.to_string())?;
            Ok(Some(live))
        }
        _ => Ok(saved),
    }
}

/// The other Soreno session that links `path` and resumes it later: OMP chats and Pi/OMP terminals.
pub(in crate::agent_sessions) fn history_user(
    db: &Connection,
    except: &str,
    path: &str,
) -> Result<Option<String>> {
    db.query_row(
        "SELECT session_id FROM agent_omp_conversations WHERE session_id<>?2 AND json_extract(data, '$.sessionFile')=?1
        UNION ALL SELECT session_id FROM agent_conversations WHERE session_id<>?2 AND json_extract(data, '$.conversation.sessionFile')=?1
        LIMIT 1",
        [path, except],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

/// Under the state's lock, so no line is applied between the snapshot and its write.
fn save_snapshot(db: &Connection, session_id: &str, state: &mut State) -> Result<()> {
    let Some(run) = state.host_run.clone().filter(|_| state.unsaved) else {
        return Ok(());
    };
    let snapshot = Snapshot {
        run,
        offset: state.offset,
        dialogs: state.dialogs.clone(),
        last_message: state.last_message.clone(),
        working: state.working,
        last_assistant: state.last_assistant.clone(),
    };
    db.execute(
        "INSERT INTO agent_omp_remote_runs(session_id, data) VALUES (?1, ?2)
        ON CONFLICT(session_id) DO UPDATE SET data=excluded.data",
        params![
            session_id,
            serde_json::to_string(&snapshot).map_err(|error| error.to_string())?
        ],
    )
    .map_err(|error| error.to_string())?;
    state.unsaved = false;
    Ok(())
}

pub(in crate::agent_sessions) fn status(
    db: &Connection,
    session_id: &str,
    runtime: Option<&ConversationProcess>,
) -> Result<AgentSessionStatus> {
    let conversation = reconcile(db, session_id, runtime)?;
    let mut status = match runtime {
        Some(runtime) => runtime.run_status(session_id)?,
        None => idle(session_id),
    };
    let linked = conversation
        .as_ref()
        .is_some_and(|conversation| conversation.session_file.is_some());
    status.resume = if linked { "linked" } else { "new" }.into();
    status.conversation = conversation.map(|conversation| AgentConversation {
        provider: EXECUTABLE.into(),
        session_id: conversation.session_id,
        session_file: conversation.session_file,
        name: conversation.name,
    });
    Ok(status)
}
