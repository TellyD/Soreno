use super::{
    conversation, conversations, design, lock, require_project, AgentProject, AgentSession,
    AgentSessionStatus, RemoteHost, RemoteRun, Result, Store, MISSING_EXECUTABLE_EXIT_CODE,
};
use std::sync::Arc;

pub(super) fn session_status(
    store: &Store,
    session: &AgentSession,
    disconnected: bool,
) -> Result<AgentSessionStatus> {
    if session.kind == conversation::KIND {
        let runtime = store.omp_conversations.get(&session.id).map(Arc::as_ref);
        return conversation::status(&store.db, &session.id, runtime);
    }
    let mut activity = if disconnected {
        conversations::Activity::default()
    } else {
        let project = require_project(store, &session.project_id)?;
        let process_active = process_may_be_active(store, session, &project)?;
        if !process_active {
            forget_codex_update_run(store, session)?;
        }
        conversations::reconcile_cached(&store.db, session, &project, process_active)?
    };
    // shortcut: a turn the agent starts on its own before the next status read (typed in its terminal, or self-continued) replaces this one unrecorded; persist turns from the hook events if replies go missing.
    // Only a board's designer has turns to keep: skip the write for every other agent.
    if let Some(conversations::AgentTurn {
        id,
        message: Some(message),
    }) = activity.turn.as_ref().filter(|_| session.design)
    {
        design::record_turn(&store.db, &session.id, id, message)?;
    }
    let mut status = status(store, session)?;
    let last_message = activity
        .turn
        .as_ref()
        .and_then(|turn| turn.message.as_deref())
        .and_then(message_preview);
    // shortcut: an `error` then an exit, without `clear`, before the next poll reads as a finished
    // turn; keep the turn end of exited sessions if programs that exit on error show up.
    if status.state == "running" {
        status.last_message = last_message;
        status.model = activity.model.take();
        if let Some(runtime) = store.runtimes.get(&session.id) {
            if let Ok(output) = lock(&runtime.output) {
                let provider = conversations::provider(&session.executable);
                output.report_activity(provider, &activity, &mut status);
            }
        }
    }
    if !disconnected && !store.runtimes.contains_key(&session.id) {
        if let Some(run) = store.remote_runs.get(&session.id) {
            detached(&mut status, run);
        }
    }
    Ok(status)
}
fn detached(status: &mut AgentSessionStatus, run: &RemoteRun) {
    match run.host {
        RemoteHost::Live => {
            status.detached = true;
            let activity = run.activity.as_deref();
            status.working = match activity {
                Some("working") => Some(true),
                Some("blocked" | "idle") => Some(false),
                _ => None,
            };
            status.awaiting = activity == Some("blocked");
        }
        RemoteHost::Exited { code, .. } => {
            status.detached = true;
            status.state = "exited".into();
            status.exit_code = u32::try_from(code).ok();
        }
        RemoteHost::Absent => {}
    }
}
/// One line of at most 200 characters, for notifications.
pub(super) fn message_preview(message: &str) -> Option<String> {
    const LIMIT: usize = 200;
    let mut chars = message
        .split(char::is_whitespace)
        .map(|word| word.chars().filter(|c| !c.is_control()).peekable())
        .filter_map(|mut word| word.peek().is_some().then_some(word))
        .enumerate()
        .flat_map(|(index, word)| (index > 0).then_some(' ').into_iter().chain(word));
    let mut preview: String = chars.by_ref().take(LIMIT).collect();
    if chars.next().is_some() {
        preview = preview.chars().take(LIMIT - 1).collect();
        preview.truncate(preview.trim_end().len());
        preview.push('…');
    }
    (!preview.is_empty()).then_some(preview)
}
pub(super) fn idle(session_id: &str) -> AgentSessionStatus {
    AgentSessionStatus {
        session_id: session_id.into(),
        state: "idle".into(),
        exit_code: None,
        working: None,
        awaiting: false,
        conversation: None,
        resume: "unsupported".into(),
        conversation_error: None,
        last_message: None,
        missing_executable: false,
        reattached: false,
        detached: false,
        outdated_cli: false,
        awaiting_message: None,
        awaiting_kind: None,
        turn_end: None,
        failure_message: None,
        model: None,
    }
}
pub(super) fn process_may_be_active(
    store: &Store,
    session: &AgentSession,
    project: &AgentProject,
) -> Result<bool> {
    if store
        .runtimes
        .get(&session.id)
        .is_some_and(|runtime| lock(&runtime.output).map_or(true, |output| !output.exited))
    {
        return Ok(true);
    }
    if project.environment.kind != "ssh" || !conversations::has_run(&store.db, &session.id)? {
        return Ok(false);
    }
    // Workspace/status refreshes must never wait on SSH while holding the store.
    Ok(true)
}
pub(super) fn runtime_status(store: &Store, session_id: &str) -> Result<AgentSessionStatus> {
    if let Some(omp) = store.omp_conversations.get(session_id) {
        return omp.run_status(session_id);
    }
    match store.runtimes.get(session_id) {
        Some(runtime) => Ok(lock(&runtime.output)?.status(session_id)),
        None => Ok(idle(session_id)),
    }
}
pub(super) fn forget_codex_update_run(store: &Store, session: &AgentSession) -> Result<()> {
    const TAIL: usize = 16 * 1024;
    let Some(runtime) = store.runtimes.get(&session.id) else {
        return Ok(());
    };
    let output = lock(&runtime.output)?;
    if !output.exited {
        return Ok(());
    }
    conversations::forget_codex_update_run(&store.db, session, || {
        let start = output.bytes.len().saturating_sub(TAIL);
        conversations::codex_requested_restart(output.bytes.range(start..).copied())
    })
}
fn status(store: &Store, session: &AgentSession) -> Result<AgentSessionStatus> {
    let mut status = runtime_status(store, &session.id)?;
    let fields = conversations::fields(&store.db, session)?;
    status.conversation = fields.conversation;
    status.resume = fields.resume;
    status.conversation_error = fields.error;
    status.missing_executable = !session.executable.is_empty()
        && status.state == "exited"
        && status.exit_code == Some(MISSING_EXECUTABLE_EXIT_CODE);
    Ok(status)
}
