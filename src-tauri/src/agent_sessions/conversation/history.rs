use super::{
    clean_name,
    message::{has_role, message_text},
    ConversationHistoryEntry, HistoryFile, Result,
};
use serde_json::Value;
use std::path::Path;

/// `None` for a file without an OMP session header.
pub(super) fn history_entry(
    file: HistoryFile,
    current: Option<&str>,
) -> Option<ConversationHistoryEntry> {
    let mut session = false;
    let mut title = None;
    // The last line may be cut: it then fails to parse and is skipped.
    for line in file.head.split(|byte| *byte == b'\n') {
        let Ok(record) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        match record.get("type").and_then(Value::as_str) {
            Some("title") if !session => {
                title = record
                    .get("title")
                    .and_then(Value::as_str)
                    .and_then(clean_name);
            }
            // shortcut: older histories with their title in the session header (no `title` line) show their first message; read `session.title` if such files turn up.
            Some("session") => session = true,
            Some("message") if session => {
                let message = record.get("message").unwrap_or(&Value::Null);
                if has_role(message, "user") {
                    title = title.or_else(|| message_text(message).as_deref().and_then(clean_name));
                    break;
                }
            }
            _ => {}
        }
        if session && title.is_some() {
            break;
        }
    }
    session.then(|| ConversationHistoryEntry {
        current: current == Some(file.path.as_str()),
        path: file.path,
        title,
        modified: file.modified,
        used_by: None,
    })
}

/// OMP keeps every conversation of a directory in one folder: the view may only switch to or
/// delete a history beside the one OMP holds, never touch an arbitrary file.
pub(super) fn validate_history_path(path: Option<&str>, current: Option<&str>) -> Result<()> {
    let (current, directory) = current
        .and_then(|file| Some((file, Path::new(file).parent()?.to_str()?)))
        .filter(|(_, directory)| !directory.is_empty())
        .ok_or("La conversation OMP n’est pas encore identifiée.")?;
    // `directory` is a prefix slice of `current`: the listing joins entries with this same separator.
    let separator = current[directory.len()..]
        .chars()
        .next()
        .filter(|c| matches!(c, '/' | '\\'));
    let path = path.ok_or("Chemin de conversation OMP manquant.")?;
    // String match, not `Path` equality: `Path` normalizes `.`/`//`, and callers compare raw strings.
    let inside = path
        .strip_prefix(directory)
        .and_then(|rest| rest.strip_prefix(separator?))
        .filter(|name| !name.contains(['/', '\\']))
        .and_then(|name| name.strip_suffix(".jsonl"))
        // Windows trims a trailing `.`/space, so `x.` would name `x`'s artifacts dir (covers `.`, `..`).
        .is_some_and(|stem| !stem.is_empty() && !stem.ends_with(['.', ' ']));
    if inside {
        Ok(())
    } else {
        Err("Cette conversation n’appartient pas aux conversations OMP du projet.".into())
    }
}
