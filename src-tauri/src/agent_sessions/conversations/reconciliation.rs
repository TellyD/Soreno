use super::sidecar::read_sidecar;
use super::{
    absolute_for_environment, forget_run, get, history_exists, parse_sidecar, put,
    reset_unmaterialized, verify_history, Activity, AgentConversation, AgentProject, AgentSession,
    ConversationRecord, Provider, Result, MISSING_HISTORY, MISSING_LINK,
};
use rusqlite::Connection;
use std::path::Path;

pub(super) const IDENTITY_ERROR: &str = "The open conversation does not match the requested one.";
// Persisted as the conversation error by earlier versions.
const LEGACY_IDENTITY_ERROR: &str = "La conversation ouverte ne correspond pas à celle demandée.";

fn set_error(
    db: &Connection,
    session_id: &str,
    mut record: ConversationRecord,
    error: String,
) -> Result<()> {
    record.conversation_error = Some(error);
    put(db, session_id, &record)
}

fn validate_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

pub(super) fn reconcile_with_remote_history(
    db: &Connection,
    session: &AgentSession,
    project: &AgentProject,
    process_active: bool,
    allow_remote_history: bool,
) -> Result<Activity> {
    if session.kind == "service" {
        return Ok(Activity::default());
    }
    let record = match get(db, &session.id) {
        Ok(Some(record)) => record,
        Ok(None) | Err(_) => return Ok(Activity::default()),
    };
    let Some(path) = record.metadata_path.as_deref() else {
        return Ok(Activity::default());
    };
    let data = match read_sidecar(Path::new(path)) {
        Ok(Some(data)) => data,
        Ok(None) if record.pending && !process_active => {
            let record_provider = Provider::from_name(&record.provider);
            let interrupted_first_claude = record_provider == Some(Provider::Claude)
                && record.resume == "new"
                && record.conversation.is_none()
                && record.requested_session_id.is_none();
            let exact_hook_resume = record_provider.is_some_and(Provider::uses_hooks)
                && record
                    .requested_session_id
                    .as_ref()
                    .zip(record.conversation.as_ref())
                    .is_some_and(|(requested, conversation)| requested == &conversation.session_id);
            if interrupted_first_claude || exact_hook_resume {
                forget_run(db, &session.id, record)?;
            } else {
                set_error(db, &session.id, record, MISSING_LINK.into())?;
            }
            return Ok(Activity::default());
        }
        Ok(None) => return Ok(Activity::default()),
        Err(error) => {
            set_error(db, &session.id, record, error)?;
            return Ok(Activity::default());
        }
    };
    let sidecar = match parse_sidecar(&data) {
        Ok(sidecar) => sidecar,
        Err(error) => {
            set_error(
                db,
                &session.id,
                record,
                format!("Invalid conversation metadata: {error}"),
            )?;
            return Ok(Activity::default());
        }
    };
    let parsed_provider = Provider::from_name(&sidecar.provider);
    let invalid = sidecar.version != 1
        || Some(sidecar.run_id.as_str()) != record.run_id.as_deref()
        || sidecar.provider != record.provider
        || parsed_provider.is_none()
        || sidecar.source.as_ref().is_some_and(|source| {
            !["startup", "resume", "clear", "compact", "fork"].contains(&source.as_str())
        })
        || parsed_provider.is_some_and(Provider::uses_hooks)
            && sidecar.cwd.as_ref().is_none_or(|cwd| {
                cwd.len() > 4096 || cwd.contains('\0') || !absolute_for_environment(cwd, project)
            })
        || sidecar
            .name
            .as_ref()
            .is_some_and(|name| name.chars().count() > 512 || name.chars().any(char::is_control))
        || sidecar
            .error
            .as_ref()
            .is_some_and(|error| error.len() > 4096);
    if invalid {
        set_error(
            db,
            &session.id,
            record,
            "Incompatible conversation metadata (version, run or provider).".into(),
        )?;
        return Ok(Activity::default());
    }
    let provider = parsed_provider.unwrap();
    if let Some(error) = sidecar.error {
        let mut record = record;
        record.pending = false;
        set_error(
            db,
            &session.id,
            record,
            format!("Conversation bridge: {error}"),
        )?;
        return Ok(Activity::default());
    }
    let Some(session_id) = sidecar.session_id else {
        let mut record = record;
        record.pending = false;
        set_error(
            db,
            &session.id,
            record,
            "Incomplete conversation metadata: missing identity.".into(),
        )?;
        return Ok(Activity::default());
    };
    let valid_file = sidecar.session_file.as_ref().is_none_or(|session_file| {
        session_file.len() <= 4096
            && !session_file.contains('\0')
            && absolute_for_environment(session_file, project)
    });
    if !validate_uuid(&session_id)
        || !valid_file
        || provider.requires_history() && sidecar.session_file.is_none()
    {
        let mut record = record;
        record.pending = false;
        set_error(
            db,
            &session.id,
            record,
            "Invalid conversation metadata: wrong identity or session path.".into(),
        )?;
        return Ok(Activity::default());
    }
    if provider.uses_hooks() {
        let identity_changed = record
            .conversation
            .as_ref()
            .is_some_and(|linked| linked.session_id != session_id);
        let unrequested_resume =
            sidecar.source.as_deref() == Some("resume") && record.requested_session_id.is_none();
        // Codex reports `/new` as `startup`; after a requested resume, only once that resume has linked.
        let new_thread = sidecar.source.as_deref() == Some("startup")
            && (record.requested_session_id.is_none()
                || !record.pending && record.conversation_error.is_none());
        if identity_changed
            && !unrequested_resume
            && !new_thread
            && !matches!(sidecar.source.as_deref(), Some("clear" | "fork"))
        {
            let mut record = record;
            record.pending = false;
            set_error(db, &session.id, record, IDENTITY_ERROR.into())?;
            return Ok(Activity::default());
        }
        if sidecar.source.is_none()
            && matches!(
                record.conversation_error.as_deref(),
                Some(IDENTITY_ERROR | LEGACY_IDENTITY_ERROR)
            )
        {
            return Ok(Activity::default());
        }
    }
    let activity = Activity {
        working: process_active.then_some(sidecar.working).flatten(),
        awaiting: process_active && sidecar.awaiting,
        turn: sidecar.turn.filter(|turn| valid_turn_id(&turn.id)),
        // shortcut: a `/model` switch inside the CLI keeps the model it started on; follow PostModelSwitch if users switch there.
        model: sidecar.model.filter(|model| {
            process_active && model.len() <= 256 && !model.chars().any(char::is_control)
        }),
    };
    let conversation = AgentConversation {
        provider: sidecar.provider,
        session_id,
        session_file: sidecar.session_file,
        name: sidecar.name,
    };
    let already_verified = record.history_verified
        && record.conversation.as_ref().is_some_and(|linked| {
            linked.provider == conversation.provider
                && linked.session_id == conversation.session_id
                && linked.session_file == conversation.session_file
        });
    if provider.requires_history() {
        if !sidecar.materialized {
            if already_verified {
                set_error(db, &session.id, record, MISSING_HISTORY.into())?;
            } else {
                reset_unmaterialized(db, &session.id, record, process_active)?;
            }
            return Ok(activity);
        }
        if !already_verified {
            if project.environment.kind == "ssh" && !allow_remote_history {
                let mut record = record;
                record.conversation = Some(conversation);
                record.resume = "linked".into();
                record.conversation_error = None;
                record.pending = false;
                record.history_verified = false;
                put(db, &session.id, &record)?;
                return Ok(activity);
            }
            let session_file = conversation.session_file.as_deref().unwrap();
            match history_exists(project, session_file) {
                Ok(true) => {}
                Ok(false) => {
                    reset_unmaterialized(db, &session.id, record, process_active)?;
                    return Ok(activity);
                }
                Err(error) => {
                    set_error(db, &session.id, record, error)?;
                    return Ok(activity);
                }
            }
            if let Err(error) = verify_history(project, &conversation) {
                set_error(db, &session.id, record, error)?;
                return Ok(activity);
            }
        }
    }
    let mut record = record;
    record.conversation = Some(conversation);
    record.resume = "linked".into();
    record.conversation_error = None;
    record.pending = false;
    record.history_verified = true;
    put(db, &session.id, &record)?;
    Ok(activity)
}

fn valid_turn_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}
