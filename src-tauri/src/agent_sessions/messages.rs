use super::{
    attach_file_to, conversation, conversations, id, lock, project_disconnected,
    require_project_connected, require_session, runtime_status, session_status, text,
    validate_project, AgentEnvironment, AgentSessions, Result, Runtime, Store,
    AGENT_ATTACHMENT_LIMIT,
};
use crate::linear::images::LinkedImage;
use crate::sqlite::table_column_exists;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{
    borrow::Cow,
    io::Write,
    ops::ControlFlow,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

pub(super) const MESSAGE_LIMIT: usize = 64 * 1024;
const MESSAGE_FILENAME: &str = "soreno-message.md";
/// Leaves time for hooks and the Pi/OMP bridge to report the turn a nudge started.
const DELIVERY_SETTLE: Duration = Duration::from_secs(5);
/// Codex and other TUIs treat an Enter arriving right after fast input as a pasted newline.
const SUBMIT_DELAY: Duration = Duration::from_millis(500);
const STOPPED_BEFORE_DELIVERY: &str =
    "[Session/stoppedBeforeDelivery] Session stopped before delivery.";
const CLOSED_BEFORE_DELIVERY: &str =
    "[Session/closedBeforeDelivery] Soreno was closed before delivery.";
/// Shown on queued messages while the user's text in the agent's prompt holds them back.
const DRAFT_PENDING: &str = "[Session/draftPending] text being typed in the agent's terminal";
/// Marks messages sent to a stopped session, kept for its next start.
const START_PENDING: &str = "[Session/startPending] next start of the session";
const MESSAGE_SEPARATOR: &str = "\n\n---\n\n";
/// Longest text typed as is into the agent's prompt; longer ones go through a file.
const DIRECT_LIMIT: usize = 1024;
const IMAGE_COPIES_NOTE: &str =
    "Readable copies of the images linked above (keep their URLs in any text you write back):";

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionMessage {
    pub id: String,
    pub session_id: String,
    pub body: String,
    pub status: String,
    pub error: Option<String>,
    pub created_at: String,
    pub delivered_at: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum MessageDelivery {
    /// Messages remain queued until the agent finishes its turn.
    Waiting,
    /// Statuses changed; queued messages may remain.
    Changed,
    /// No queued message remains; the delivery worker must stop.
    Finished { changed: bool },
}

pub(super) fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_session_messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE, body TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, delivered_at TEXT);
        CREATE INDEX IF NOT EXISTS agent_session_messages_session ON agent_session_messages(session_id, created_at);",
    )
    .map_err(|error| error.to_string())?;
    // What the user typed, when the body wraps it for the agent; shown in Design's conversation.
    if !table_column_exists(db, "agent_session_messages", "display")
        .map_err(|error| error.to_string())?
    {
        db.execute(
            "ALTER TABLE agent_session_messages ADD COLUMN display TEXT",
            [],
        )
        .map_err(|error| error.to_string())?;
    }
    // The board a Design link notification announces; it fails when that link goes away.
    if !table_column_exists(db, "agent_session_messages", "design_board_id")
        .map_err(|error| error.to_string())?
    {
        db.execute(
            "ALTER TABLE agent_session_messages ADD COLUMN design_board_id TEXT",
            [],
        )
        .map_err(|error| error.to_string())?;
    }
    // Versions with French texts marked messages kept for the next start with this reason.
    db.execute(
        "UPDATE agent_session_messages SET error=?1 WHERE status='queued' AND error='prochain démarrage de la session'",
        [START_PENDING],
    )
    .map_err(|error| error.to_string())?;
    // Delivery workers do not survive the app: nothing would ever deliver these. Messages
    // waiting for a start get a worker from that start.
    db.execute(
        "UPDATE agent_session_messages SET status='failed', error=?1 WHERE status='queued' AND error IS NOT ?2",
        params![CLOSED_BEFORE_DELIVERY, START_PENDING],
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
}

fn list(db: &Connection, session_id: &str, queued_only: bool) -> Result<Vec<AgentSessionMessage>> {
    let mut statement = db
        .prepare(
            "SELECT id, session_id, body, status, error, created_at, delivered_at FROM agent_session_messages
            WHERE session_id=?1 AND (?2=0 OR status='queued') ORDER BY created_at, rowid",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![session_id, queued_only], |row| {
            Ok(AgentSessionMessage {
                id: row.get(0)?,
                session_id: row.get(1)?,
                body: row.get(2)?,
                status: row.get(3)?,
                error: row.get(4)?,
                created_at: row.get(5)?,
                delivered_at: row.get(6)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<std::result::Result<_, _>>()
        .map_err(|error| error.to_string())
}

/// Spares messages sent while the session was stopped: they wait for its next start.
fn fail_queued(db: &Connection, session_id: &str, error: &str) -> Result<usize> {
    db.execute(
        "UPDATE agent_session_messages SET status='failed', error=?2 WHERE session_id=?1 AND status='queued' AND error IS NOT ?3",
        params![session_id, error, START_PENDING],
    )
    .map_err(|error| error.to_string())
}

/// Messages sent during a run and still queued when the next one starts belong to the stopped
/// run; the session's worker then reports the change.
pub(super) fn fail_previous_run_messages(store: &mut Store, session_id: &str) -> Result<()> {
    if fail_queued(&store.db, session_id, STOPPED_BEFORE_DELIVERY)? > 0 {
        store.messages_failed_at_start.insert(session_id.into());
    }
    Ok(())
}

/// Releases the session's worker; whether a start failed messages it had not reported yet.
fn end_worker(store: &mut Store, session_id: &str) -> bool {
    store.message_workers.remove(session_id);
    store.messages_failed_at_start.remove(session_id)
}

fn message_file(messages: &[AgentSessionMessage]) -> String {
    messages
        .iter()
        .map(|message| message.body.trim())
        .collect::<Vec<_>>()
        .join(MESSAGE_SEPARATOR)
}

struct Batch {
    queued: Vec<AgentSessionMessage>,
    target: Result<(Arc<Runtime>, AgentEnvironment)>,
    omp: Option<Result<(Arc<conversation::ConversationProcess>, AgentEnvironment)>>,
}

/// Neither Kanban asset URLs nor Linear uploads resolve for the agent: it gets a copy of each image.
fn with_image_copies(
    queued: &[AgentSessionMessage],
    images: Vec<LinkedImage>,
    attach: impl Fn(&str, &[u8]) -> Result<String>,
) -> String {
    let text = message_file(queued);
    let copies: Vec<String> = images
        .into_iter()
        .enumerate()
        .filter_map(|(index, (url, image))| {
            let copy = image.and_then(|(extension, bytes)| {
                attach(&format!("message-image-{}.{extension}", index + 1), &bytes)
            });
            match copy {
                Ok(path) => Some(format!("- {url}: {path}")),
                Err(error) => {
                    eprintln!("Message image {} skipped: {error}", index + 1);
                    None
                }
            }
        })
        .collect();
    if copies.is_empty() {
        return text;
    }
    format!("{text}\n\n{IMAGE_COPIES_NOTE}\n{}", copies.join("\n"))
}

/// Length of the oldest queued prefix whose `message_file` fits `limit`; never zero.
fn batch_len(messages: &[AgentSessionMessage], limit: usize) -> usize {
    let mut size = 0;
    for (index, message) in messages.iter().enumerate() {
        if index > 0 {
            size += MESSAGE_SEPARATOR.len();
        }
        size += message.body.trim().len();
        if index > 0 && size > limit {
            return index;
        }
    }
    messages.len()
}

fn nudge(path: &str) -> String {
    format!("Soreno: new message for you in {path} — read it and act on it.")
}

/// A short single line typed as is reads like any prompt; a leading `/`, `!` or `#` would
/// trigger a CLI command instead.
fn typed_as_is(text: &str) -> bool {
    text.len() <= DIRECT_LIMIT
        && text.chars().next().is_some_and(char::is_alphanumeric)
        && !text.chars().any(char::is_control)
}

/// Whether the agent's prompt still holds the user's text after their terminal `input`: Enter
/// and Ctrl+C empty it, key and mouse sequences leave it as is.
/// shortcut: text erased with Backspace still counts until the next Enter; count the
/// characters typed and erased if that blocks messages too often.
pub(super) fn holds_draft(mut draft: bool, input: &str) -> bool {
    let mut chars = input.chars();
    // shortcut: a bracketed paste over 64 KiB spans several writes, so a line break ending it
    // reads as Enter; keep `pasting` in `Output` if such pastes reach a queued message.
    let mut pasting = false;
    while let Some(ch) = chars.next() {
        match ch {
            '\x1b' => match chars.next() {
                Some('[') => {
                    let rest = chars.as_str();
                    let end = rest
                        .find(|ch: char| ('@'..='~').contains(&ch))
                        .map_or(rest.len(), |index| index + 1);
                    chars = rest[end..].chars();
                    match &rest[..end] {
                        "200~" => pasting = true,
                        "201~" => pasting = false,
                        // X10 mouse report: three raw characters follow, printable ones included.
                        "M" => {
                            chars.nth(2);
                        }
                        _ => {}
                    }
                }
                Some('O') => {
                    chars.next();
                }
                // Pi's image paste on Windows and WSL.
                Some('v') => draft = true,
                // Other Alt+key, including Alt+Enter, which inserts a line break.
                _ => {}
            },
            '\r' | '\x03' if !pasting => draft = false,
            // Ctrl+V pastes an image into the prompt.
            '\x16' => draft = true,
            ch if pasting || !ch.is_control() => draft = true,
            _ => {}
        }
    }
    draft
}

/// Sets or clears the reason queued messages wait; `true` when it changed.
fn hold_queued(db: &Connection, session_id: &str, reason: Option<&str>) -> Result<bool> {
    db.execute(
        "UPDATE agent_session_messages SET error=?2 WHERE session_id=?1 AND status='queued' AND error IS NOT ?2",
        params![session_id, reason],
    )
    .map(|changed| changed > 0)
    .map_err(|error| error.to_string())
}

fn write_terminal(runtime: &Runtime, writer: &mut dyn Write, data: &str) -> Result<()> {
    if lock(&runtime.output)?.exited {
        return Err("[Session/ended] This session has ended.".into());
    }
    writer
        .write_all(data.as_bytes())
        .and_then(|_| writer.flush())
        .map_err(|error| error.to_string())
}

/// Holds the writer throughout so user keystrokes cannot join the line before its Enter;
/// `false` when the user's text is already in the prompt.
fn submit_line(runtime: &Runtime, line: &str) -> Result<bool> {
    let mut writer = lock(&runtime.writer)?;
    let writer = writer.as_mut().ok_or("Terminal closed.")?;
    if lock(&runtime.output)?.draft {
        return Ok(false);
    }
    write_terminal(runtime, &mut **writer, line)?;
    thread::sleep(SUBMIT_DELAY);
    write_terminal(runtime, &mut **writer, "\r")?;
    Ok(true)
}

/// Queues a message, for the next start if the session is stopped; `true` asks the caller to
/// start the session's delivery worker. `design_board_id` marks a Design link notification.
pub(super) fn queue_message(
    store: &mut Store,
    session: &super::AgentSession,
    message_id: &str,
    body: &str,
    display: Option<&str>,
    design_board_id: Option<&str>,
) -> Result<(AgentSessionMessage, bool)> {
    let session_id = session.id.as_str();
    let running = runtime_status(store, session_id)?.state == "running";
    if !running {
        if session.design {
            return Err(STOPPED_BEFORE_DELIVERY.into());
        }
        if design_board_id.is_some() {
            return Err(super::design::NOT_RUNNING.into());
        }
    }
    store
        .db
        .execute(
            "INSERT INTO agent_session_messages(id, session_id, body, status, error, created_at, display, design_board_id)
            VALUES (?1, ?2, ?3, 'queued', ?4, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?5, ?6)",
            params![
                message_id,
                session_id,
                body,
                (!running).then_some(START_PENDING),
                display,
                design_board_id
            ],
        )
        .map_err(|error| error.to_string())?;
    let message = list(&store.db, session_id, true)?
        .into_iter()
        .find(|message| message.id == message_id)
        .ok_or("Message not found after saving.")?;
    let start_worker = running && store.message_workers.insert(session_id.into());
    Ok((message, start_worker))
}

fn is_current_run(store: &Store, session_id: &str, runtime: &Arc<Runtime>) -> Result<bool> {
    Ok(store
        .runtimes
        .get(session_id)
        .is_some_and(|current| Arc::ptr_eq(current, runtime))
        && !lock(&runtime.output)?.exited)
}

impl AgentSessions {
    pub fn session_messages(&self, session_id: &str) -> Result<Vec<AgentSessionMessage>> {
        id(session_id)?;
        let store = lock(&self.store)?;
        require_session(&store, session_id)?;
        list(&store.db, session_id, false)
    }

    /// Queues a message, for the next start if the session is stopped, except for a designer:
    /// its attachments are deleted at the end of the run they were uploaded to.
    pub fn send_message(
        &self,
        session_id: &str,
        message_id: &str,
        body: &str,
        display: Option<&str>,
    ) -> Result<(AgentSessionMessage, bool)> {
        id(session_id)?;
        id(message_id)?;
        text(body, "Message", MESSAGE_LIMIT)?;
        if let Some(display) = display {
            text(display, "Message", MESSAGE_LIMIT)?;
        }
        let mut store = lock(&self.store)?;
        let session = require_session(&store, session_id)?;
        queue_message(&mut store, &session, message_id, body, display, None)
    }

    /// After a start, hands the messages sent while the session was stopped to this run;
    /// `true` asks the caller to start the session's delivery worker.
    pub fn release_start_messages(&self, session_id: &str) -> Result<bool> {
        let mut store = lock(&self.store)?;
        let released = hold_queued(&store.db, session_id, None)?;
        Ok(released && store.message_workers.insert(session_id.into()))
    }

    /// Delivers the oldest queued messages that fit one file when the agent is neither working
    /// nor waiting for a reply: typed into a permission prompt, a message would answer it.
    /// Messages also stay queued until Claude Code or Codex reports its first state, and while
    /// the user's text is in the prompt: the line and its Enter would send it along. A new OMP run
    /// holds input until it opens: a message unlinked meanwhile would still be sent.
    pub fn deliver_messages(&self, session_id: &str) -> Result<MessageDelivery> {
        let batch = match self.ready_batch(session_id)? {
            ControlFlow::Continue(batch) => batch,
            ControlFlow::Break(delivery) => return Ok(delivery),
        };
        let images = tauri::async_runtime::block_on(crate::linear::images::linked_images(
            self.kanban_images_directory(),
            &message_file(&batch.queued),
        ));
        let has_images = !images.is_empty();
        let text = match (&batch.omp, &batch.target) {
            (Some(Ok((omp, environment))), _) => {
                with_image_copies(&batch.queued, images, |name, bytes| {
                    omp.attach_file(environment, name, bytes)
                })
            }
            (None, Ok((runtime, environment))) => {
                with_image_copies(&batch.queued, images, |name, bytes| {
                    attach_file_to(runtime, environment, name, bytes)
                })
            }
            _ => message_file(&batch.queued),
        };
        // Downloads and SSH uploads take time: the agent may have started a turn or a prompt meanwhile.
        // shortcut: images are fetched and copied again after each such wait, earlier copies staying until the next launch; keep them if agents busy for long make it costly.
        if has_images {
            match self.ready_batch(session_id)? {
                ControlFlow::Continue(ready)
                    if ready
                        .queued
                        .iter()
                        .map(|message| &message.id)
                        .eq(batch.queued.iter().map(|message| &message.id)) => {}
                ControlFlow::Continue(_) => return Ok(MessageDelivery::Waiting),
                ControlFlow::Break(delivery) => return Ok(delivery),
            }
        }
        if let Some(omp) = batch.omp {
            if !self.still_queued(session_id, &batch.queued)? {
                return Ok(MessageDelivery::Changed);
            }
            let delivered = omp.and_then(|(omp, _)| omp.deliver(&text));
            let mut store = lock(&self.store)?;
            return record_batch(&mut store, session_id, &batch.queued, &delivered);
        }
        self.deliver_batch(session_id, &batch.queued, batch.target, &text)
    }

    /// The batch `deliver_messages` would send now, or why it sends none.
    fn ready_batch(&self, session_id: &str) -> Result<ControlFlow<MessageDelivery, Batch>> {
        let mut store = lock(&self.store)?;
        let mut queued = list(&store.db, session_id, true)?;
        if queued.is_empty() {
            let changed = end_worker(&mut store, session_id);
            return Ok(ControlFlow::Break(MessageDelivery::Finished { changed }));
        }
        let session = require_session(&store, session_id)?;
        let disconnected = project_disconnected(&store.db, &session.project_id)?;
        let status = session_status(&store, &session, disconnected)?;
        if status.state != "running" {
            fail_queued(&store.db, session_id, STOPPED_BEFORE_DELIVERY)?;
            end_worker(&mut store, session_id);
            return Ok(ControlFlow::Break(MessageDelivery::Finished {
                changed: true,
            }));
        }
        let (drafting, starting) = match store.runtimes.get(session_id) {
            Some(runtime) => {
                let output = lock(&runtime.output)?;
                // Claude Code and Codex report no state while their trust or hooks screen,
                // which typed keys and Enter would answer, is shown; an outdated one never does.
                let starting = !output.reports_program_status
                    && conversations::provider(&session.executable)
                        .is_some_and(conversations::Provider::uses_hooks);
                (output.draft, starting)
            }
            None => (false, false),
        };
        if hold_queued(&store.db, session_id, drafting.then_some(DRAFT_PENDING))? {
            return Ok(ControlFlow::Break(MessageDelivery::Changed));
        }
        let settling = store
            .message_deliveries
            .get(session_id)
            .is_some_and(|delivered| delivered.elapsed() < DELIVERY_SETTLE);
        let omp = store.omp_conversations.get(session_id);
        if status.working == Some(true)
            || status.awaiting
            || starting
            || settling
            || drafting
            || omp.is_some_and(|process| !process.takes_input())
        {
            return Ok(ControlFlow::Break(MessageDelivery::Waiting));
        }
        let ready = require_project_connected(&store, &session.project_id)
            .and_then(|project| validate_project(&project).map(|()| project.environment));
        let omp = omp
            .cloned()
            .map(|omp| ready.clone().map(|environment| (omp, environment)));
        let limit = if omp.is_some() {
            conversation::DELIVERY_LIMIT
        } else {
            AGENT_ATTACHMENT_LIMIT
        };
        // shortcut: the image-copy note is not budgeted, so a batch filling the limit plus a note fails whole; budget the note if batches near 32 MiB appear.
        queued.truncate(batch_len(&queued, limit));
        let target = ready.and_then(|environment| {
            store
                .runtimes
                .get(session_id)
                .cloned()
                .map(|runtime| (runtime, environment))
                .ok_or_else(|| STOPPED_BEFORE_DELIVERY.to_string())
        });
        Ok(ControlFlow::Continue(Batch {
            queued,
            target,
            omp,
        }))
    }

    /// Writes the file and nudge to `target`'s run only; they fail if another run replaced it.
    pub(super) fn deliver_batch(
        &self,
        session_id: &str,
        queued: &[AgentSessionMessage],
        target: Result<(Arc<Runtime>, AgentEnvironment)>,
        text: &str,
    ) -> Result<MessageDelivery> {
        let line = target
            .as_ref()
            .map_err(Clone::clone)
            .and_then(|(runtime, environment)| {
                if typed_as_is(text) {
                    return Ok((runtime, Cow::Borrowed(text)));
                }
                attach_file_to(runtime, environment, MESSAGE_FILENAME, text.as_bytes())
                    .map(|path| (runtime, Cow::Owned(nudge(&path))))
            });
        if !self.still_queued(session_id, queued)? {
            return Ok(MessageDelivery::Changed);
        }
        let delivered = line.and_then(|(runtime, line)| submit_line(runtime, &line));
        let mut store = lock(&self.store)?;
        let delivered = match (&target, delivered) {
            (Ok((runtime, _)), _) if !is_current_run(&store, session_id, runtime)? => {
                Err(STOPPED_BEFORE_DELIVERY.to_string())
            }
            // The user started typing since `deliver_messages` checked.
            (_, Ok(false)) => {
                hold_queued(&store.db, session_id, Some(DRAFT_PENDING))?;
                return Ok(MessageDelivery::Changed);
            }
            (_, delivered) => delivered.map(|_| ()),
        };
        record_batch(&mut store, session_id, queued, &delivered)
    }

    // A Design link can disappear during a transfer. Retry the rest of the batch without its notification.
    fn still_queued(&self, session_id: &str, queued: &[AgentSessionMessage]) -> Result<bool> {
        let store = lock(&self.store)?;
        let mut pending = store.db.prepare_cached(
            "SELECT 1 FROM agent_session_messages WHERE id=?1 AND session_id=?2 AND status='queued'"
        ).map_err(|error| error.to_string())?;
        for message in queued {
            if !pending
                .exists(params![message.id, session_id])
                .map_err(|error| error.to_string())?
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Releases the delivery worker after an unexpected error without leaving messages queued.
    pub fn abandon_message_delivery(&self, session_id: &str, error: &str) -> Result<()> {
        let mut store = lock(&self.store)?;
        fail_queued(&store.db, session_id, error)?;
        end_worker(&mut store, session_id);
        Ok(())
    }
}

/// Leaves final statuses alone: a link removed during the send already failed its notification.
fn record_batch(
    store: &mut Store,
    session_id: &str,
    queued: &[AgentSessionMessage],
    delivered: &Result<()>,
) -> Result<MessageDelivery> {
    for message in queued {
        match delivered {
            Ok(()) => store.db.execute(
                "UPDATE agent_session_messages SET status='delivered', error=NULL, delivered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 AND status='queued'",
                [&message.id],
            ),
            Err(error) => store.db.execute(
                "UPDATE agent_session_messages SET status='failed', error=?2 WHERE id=?1 AND status='queued'",
                params![message.id, error],
            ),
        }
        .map_err(|error| error.to_string())?;
    }
    store
        .message_deliveries
        .insert(session_id.into(), Instant::now());
    Ok(MessageDelivery::Changed)
}
