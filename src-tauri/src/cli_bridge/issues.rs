//! `soreno issue …`: local Kanban and Linear issues.
use super::{sha256_hex, Caller, Failure, Outcome, Success};
use crate::agent_sessions::{AgentSessions, CreatedIssue, LinearIssueCreator, LinearIssueRequest};
use crate::commands::agents::ISSUE_REQUESTS_EVENT;
use crate::kanban::{self, KanbanIssueDetail, KanbanIssueInput, KanbanSource, KanbanWorkflowState};
use crate::linear::{self, images::upload_local_images, images::without_image_widths};
use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use serde_json::{json, Value};
use soreno_cli::message::{OutputFile, Status};
use std::{
    collections::HashMap,
    fmt::Write,
    path::Path,
    sync::{LazyLock, Mutex, PoisonError},
};
use tauri::async_runtime::block_on;

/// Raw image bytes a `show` reply holds: base64 grows them by 4/3, and the reply must stay under
/// the 64 MiB message limit with its text and JSON.
const IMAGE_BYTES: usize = 40 * 1024 * 1024;
const PROJECT_CHOICE: &str = "[Kanban/requestProject] project: ";

/// The original URL of each image path `show` handed out.
static IMAGE_TARGETS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

pub(super) struct NewIssue {
    pub(super) title: String,
    pub(super) description: Option<String>,
    pub(super) linear: bool,
    pub(super) project: Option<String>,
    pub(super) team: Option<String>,
}

pub(super) struct IssueEdit {
    pub(super) title: Option<String>,
    pub(super) description: Option<String>,
    pub(super) status: Option<String>,
    pub(super) expect_revision: String,
}

enum Target {
    Local { id: String, identifier: String },
    Linear(linear::LinearIssueHeader),
}

impl Target {
    fn identifier(&self) -> &str {
        match self {
            Target::Local { identifier, .. } => identifier,
            Target::Linear(header) => &header.identifier,
        }
    }

    fn created(&self) -> CreatedIssue {
        match self {
            Target::Local { id, identifier } => CreatedIssue {
                id: id.clone(),
                identifier: identifier.clone(),
                source: KanbanSource::Local,
            },
            Target::Linear(header) => CreatedIssue {
                id: header.id.clone(),
                identifier: header.identifier.clone(),
                source: KanbanSource::Linear,
            },
        }
    }
}

/// What the caller passes as ID to reach `issue` again: its identifier, unless that names
/// another issue (a local and a Linear team may share a key).
fn issue_handle(
    sessions: &AgentSessions,
    caller: &Caller,
    issue: &CreatedIssue,
) -> Result<String, Failure> {
    if let Some(linked) = &caller.linked_issue {
        if linked.source == issue.source && linked.id == issue.id {
            return Ok(issue.identifier.clone());
        }
        if linked.identifier.eq_ignore_ascii_case(&issue.identifier) {
            return Ok(issue.id.clone());
        }
    }
    // shortcut: an identifier present in two connected Linear workspaces leads back to the first one; hand out the UUID if such workspaces show up.
    if issue.source == KanbanSource::Linear {
        let (local, _) = sessions.kanban(|db, _| kanban::find_issue(db, &issue.identifier))?;
        if local.is_some() {
            return Ok(issue.id.clone());
        }
    }
    Ok(issue.identifier.clone())
}

fn not_found(id: &str) -> Failure {
    Failure::new(
        Status::NotFound,
        format!("No issue {id}: `soreno issue list` shows the issues Soreno reads."),
    )
}

/// The issue `id` names: the session's linked issue first, then a local one, else Linear;
/// without `id`, the linked issue.
fn resolve(sessions: &AgentSessions, caller: &Caller, id: Option<&str>) -> Result<Target, Failure> {
    let linked = caller.linked_issue.as_ref().filter(|linked| {
        kanban::trimmed(id)
            .is_none_or(|id| linked.identifier.eq_ignore_ascii_case(id) || linked.id == id)
    });
    if let Some(linked) = linked {
        return match linked.source {
            KanbanSource::Local => Ok(Target::Local {
                id: linked.id.clone(),
                identifier: linked.identifier.clone(),
            }),
            KanbanSource::Linear => linear_target(&linked.id, &linked.identifier),
        };
    }
    let Some(id) = kanban::trimmed(id) else {
        return Err(Failure::new(
            Status::Usage,
            "This session is linked to no issue: give the issue ID, as in `soreno issue show SOR-12`.",
        ));
    };
    let (local, local_key) = sessions.kanban(|db, _| kanban::find_issue(db, id))?;
    if let Some((id, identifier)) = local {
        return Ok(Target::Local { id, identifier });
    }
    // A local team key names a missing local issue even when the keychain cannot be read.
    match linear::has_api_key() {
        Ok(true) => linear_target(id, id),
        _ if local_key => Err(not_found(id)),
        Ok(false) => Err(linear::MISSING_API_KEY_MESSAGE.to_owned().into()),
        Err(error) => Err(error.into()),
    }
}

fn linear_target(id: &str, identifier: &str) -> Result<Target, Failure> {
    block_on(linear::find_issue(id))?
        .map(Target::Linear)
        .ok_or_else(|| not_found(identifier))
}

/// The revision a write left, for its reply: the write stands even when it cannot be read.
fn written_revision(revision: Result<String, Failure>, handle: &str) -> (String, Value) {
    match revision {
        Ok(revision) => (revision.clone(), Value::String(revision)),
        Err(failure) => (
            format!(
                "unknown ({}); run `soreno issue show {handle}` for it",
                failure.text
            ),
            Value::Null,
        ),
    }
}

fn linear_revision(id: &str) -> Result<String, Failure> {
    Ok(block_on(linear::find_issue(id))?
        .ok_or_else(|| not_found(id))?
        .updated_at)
}

/// The id and name of the state `name` names, ignoring case.
fn named_state(states: &[KanbanWorkflowState], name: &str) -> Result<(String, String), Failure> {
    let wanted = name.trim().to_lowercase();
    states
        .iter()
        .find(|state| state.name.to_lowercase() == wanted)
        .map(|state| (state.id.clone(), state.name.clone()))
        .ok_or_else(|| {
            let names = states
                .iter()
                .map(|state| state.name.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            Failure::new(
                Status::Usage,
                format!(
                    "No status \"{}\" in this issue's team; its statuses: {names}. Nothing was written.",
                    name.trim()
                ),
            )
        })
}

/// Puts back the original URL of every image path `show` handed out under `files_dir`.
fn restore_images(files_dir: &str, text: &str) -> Result<String, Failure> {
    if files_dir.is_empty() || !text.contains(files_dir) {
        return Ok(text.to_owned());
    }
    let path = Regex::new(&format!("{}[A-Za-z0-9._-]+", regex::escape(files_dir)))
        .map_err(|error| error.to_string())?;
    let targets = IMAGE_TARGETS.lock().unwrap_or_else(PoisonError::into_inner);
    let mut unknown = None;
    let restored = path.replace_all(text, |found: &regex::Captures| {
        match targets.get(&found[0]) {
            Some(target) => target.clone(),
            None => {
                unknown.get_or_insert_with(|| found[0].to_owned());
                found[0].to_owned()
            }
        }
    });
    match unknown {
        Some(unknown) => Err(Failure::new(
            Status::Error,
            format!("Unknown image path {unknown}: run `soreno issue show` again for the current image paths; nothing was written."),
        )),
        None => Ok(restored.into_owned()),
    }
}

/// Local Kanban images become Linear uploads: Linear cannot read local files.
async fn for_linear(directory: &Path, issue_id: &str, text: &str) -> Result<String, Failure> {
    Ok(upload_local_images(directory, issue_id, &without_image_widths(text)).await?)
}

fn signed(text: &str, caller: &Caller) -> String {
    format!("{}\n\n— {} via Soreno", text.trim(), caller.agent)
}

fn issue_event(
    caller: &Caller,
    title: &str,
    updated: bool,
    issue: CreatedIssue,
) -> (&'static str, Value) {
    (
        ISSUE_REQUESTS_EVENT,
        AgentSessions::cli_issue_event(caller, title, updated, issue),
    )
}

pub(super) fn show(
    sessions: &AgentSessions,
    caller: &Caller,
    id: Option<&str>,
    files_dir: &str,
) -> Outcome {
    let target = resolve(sessions, caller, id)?;
    let handle = issue_handle(sessions, caller, &target.created())?;
    let (mut detail, status, revision): (KanbanIssueDetail, String, String) = match target {
        Target::Local { id, .. } => sessions.kanban(|db, _| {
            let detail = kanban::load_issue(db, &id)?;
            let status = kanban::state_name(db, &detail.state_id)?;
            let revision = detail.updated_at.clone();
            Ok((detail, status, revision))
        })?,
        // The revision read with the status: a change after it then fails the next update.
        Target::Linear(header) => {
            let links = sessions.linear_project_links()?;
            (
                block_on(linear::load_issue(&header.id, &links))?,
                header.state,
                header.updated_at,
            )
        }
    };
    let mut description = detail.description.clone().unwrap_or_default();
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    let mut linked = description.clone();
    for comment in &detail.comments {
        linked.push('\n');
        linked.push_str(&comment.body);
    }
    let images = block_on(linear::images::issue_images(
        sessions.kanban_images_directory(),
        &linked,
        IMAGE_BYTES,
    ));
    {
        let mut targets = IMAGE_TARGETS.lock().unwrap_or_else(PoisonError::into_inner);
        for (url, image) in images {
            match image {
                Some(Ok((extension, bytes))) => {
                    let name = format!(
                        "{}-{}.{extension}",
                        detail.identifier,
                        &sha256_hex(&url)[..12]
                    );
                    let path = format!("{files_dir}{name}");
                    // shortcut: substring replace breaks an image URL that extends another one (`U` and `U?x`), Linear and Kanban URLs end in unique ids; map whole URLs if it shows up.
                    description = description.replace(&url, &path);
                    for comment in &mut detail.comments {
                        comment.body = comment.body.replace(&url, &path);
                    }
                    targets.insert(path, url);
                    files.push(OutputFile {
                        name,
                        data: STANDARD.encode(bytes),
                    });
                }
                Some(Err(error)) => {
                    skipped.push(format!("{url} ({})", kanban::untagged_error(&error)))
                }
                None => skipped.push(format!(
                    "{url} (over the {} MiB of images a reply holds)",
                    IMAGE_BYTES >> 20
                )),
            }
        }
    }
    let project = detail
        .project
        .as_ref()
        .map(|project| project.name.clone())
        .or_else(|| {
            detail
                .linear
                .as_ref()
                .and_then(|fields| fields.linear_project.as_ref())
                .map(|project| project.name.clone())
        });
    let source = match detail.source {
        KanbanSource::Local => "local",
        KanbanSource::Linear => "linear",
    };
    let revision = &revision;
    let mut text = format!(
        "{}: {}\nStatus: {status}\n",
        detail.identifier, detail.title
    );
    if let Some(project) = &project {
        let _ = writeln!(text, "Project: {project}");
    }
    let _ = writeln!(text, "Source: {source}");
    if let Some(fields) = &detail.linear {
        let _ = writeln!(text, "URL: {}", fields.url);
    }
    if let Some(parent) = &detail.parent {
        let _ = writeln!(text, "Parent: {} {}", parent.identifier, parent.title);
    }
    let _ = writeln!(text, "Revision: {revision}\n");
    text.push_str(if description.trim().is_empty() {
        "(no description)"
    } else {
        description.trim()
    });
    text.push('\n');
    if !skipped.is_empty() {
        let _ = writeln!(text, "\nImages not downloaded:\n{}", skipped.join("\n"));
    }
    let comments = detail
        .comments
        .iter()
        .map(|comment| {
            let author = comment.user.clone().flatten().map(|user| user.name);
            json!({ "id": comment.id, "author": author, "createdAt": comment.created_at, "body": comment.body })
        })
        .collect::<Vec<_>>();
    if !detail.comments.is_empty() {
        let _ = writeln!(text, "\nComments ({}):", detail.comments.len());
        for comment in &detail.comments {
            let author = comment.user.clone().flatten().map(|user| user.name);
            let _ = writeln!(
                text,
                "\n--- {}{}, id {}\n{}",
                author.map_or_else(String::new, |author| format!("{author}, ")),
                comment.created_at,
                comment.id,
                comment.body.trim()
            );
        }
    }
    let _ = write!(
        text,
        "\nRevision: {revision}\nEdit with: soreno issue update {handle} --expect-revision {revision} [--title T] [--description-file F]"
    );
    let json = json!({
        "id": detail.id,
        "identifier": detail.identifier,
        "title": detail.title,
        "status": status,
        "project": project,
        "source": source,
        "url": detail.linear.as_ref().map(|fields| &fields.url),
        "parent": detail.parent.as_ref().map(|parent| json!({ "identifier": parent.identifier, "title": parent.title })),
        "revision": revision,
        "description": detail.description.is_some().then_some(&description),
        "comments": comments,
        "skippedImages": skipped,
    });
    let mut success = Success::new(text, json);
    success.files = files;
    Ok(success)
}

pub(super) fn list(
    sessions: &AgentSessions,
    status: Option<&str>,
    project: Option<&str>,
) -> Outcome {
    let mut issues = Vec::new();
    let mut notes = Vec::new();
    let mut add = |board: &kanban::KanbanBoard, source: &str| {
        for issue in &board.issues {
            let status = board
                .states
                .iter()
                .find(|state| state.id == issue.state_id)
                .map_or("", |state| state.name.as_str());
            let project = issue
                .project
                .as_ref()
                .map(|project| project.name.as_str())
                .or_else(|| {
                    issue
                        .linear
                        .as_ref()
                        .and_then(|fields| fields.linear_project.as_ref())
                        .map(|project| project.name.as_str())
                });
            // shortcut: the text listing names a local issue shadowed by the linked Linear one with the same identifier only by identifier; print its id there if such collisions show up.
            issues.push(json!({
                "id": issue.id,
                "identifier": issue.identifier,
                "title": issue.title,
                "status": status,
                "project": project,
                "source": source,
            }));
        }
    };
    add(&sessions.kanban(|db, _| kanban::load_board(db))?, "local");
    match linear::has_api_key() {
        Ok(false) => {}
        Ok(true) => match linear_boards(sessions) {
            Ok(boards) => {
                for board in boards {
                    if board.truncated {
                        notes.push(format!(
                            "Only the latest issues of the Linear team {} are listed.",
                            board.board.team.name
                        ));
                    }
                    add(&board.board, "linear");
                }
            }
            Err(error) => notes.push(format!(
                "Linear issues are not listed: {}",
                kanban::untagged_error(&error)
            )),
        },
        Err(error) => notes.push(format!(
            "Linear issues are not listed: {}",
            kanban::untagged_error(&error)
        )),
    }
    let matches = |value: &Value, wanted: Option<&str>| {
        wanted.is_none_or(|wanted| {
            value
                .as_str()
                .is_some_and(|value| value.to_lowercase() == wanted.trim().to_lowercase())
        })
    };
    issues.retain(|issue| matches(&issue["status"], status) && matches(&issue["project"], project));
    let mut text = issues
        .iter()
        .map(|issue| {
            let project = issue["project"]
                .as_str()
                .map_or_else(String::new, |project| format!("  ({project})"));
            format!(
                "{}  [{}]  {}{project}",
                issue["identifier"].as_str().unwrap_or_default(),
                issue["status"].as_str().unwrap_or_default(),
                issue["title"].as_str().unwrap_or_default(),
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    if issues.is_empty() {
        text.push_str("No issue matches.");
    }
    for note in &notes {
        let _ = write!(text, "\n{note}");
    }
    Ok(Success::new(text, Value::Array(issues)))
}

/// Every Linear team's board the keys read.
// shortcut: loads each team's board in turn (up to 5 pages of issues each); query issues across teams if listing gets slow.
fn linear_boards(sessions: &AgentSessions) -> Result<Vec<linear::LinearKanbanBoard>, String> {
    let links = sessions.linear_project_links()?;
    block_on(async {
        let first = linear::load_board(None, &links).await?;
        let mut boards = Vec::with_capacity(first.teams.len());
        for team in &first.teams {
            if team.team.id != first.board.team.id {
                boards.push(linear::load_board(Some(team.team.id.clone()), &links).await?);
            }
        }
        boards.insert(0, first);
        Ok(boards)
    })
}

pub(super) fn create(
    sessions: &AgentSessions,
    caller: &Caller,
    issue: NewIssue,
    files_dir: &str,
) -> Outcome {
    let description = issue
        .description
        .as_deref()
        .map(|description| restore_images(files_dir, description))
        .transpose()?;
    // shortcut: local Kanban images restored into a new Linear issue are not uploaded, so Linear shows them broken; upload them once the issue exists if agents copy images across sources.
    let team = issue.team.as_deref();
    let create_linear = |request: LinearIssueRequest| {
        block_on(linear::create_requested_issue(
            request.linked_issue_id.as_deref(),
            request.linear_project_id.as_deref(),
            team,
            &request.title,
            request.description.as_deref(),
        ))
        .map(|created| CreatedIssue {
            id: created.id,
            identifier: created.identifier,
            source: KanbanSource::Linear,
        })
    };
    let linked_linear = caller
        .linked_issue
        .as_ref()
        .is_some_and(|linked| linked.source == KanbanSource::Linear);
    // The keychain read may prompt on macOS: only for an issue that may go to Linear.
    let linear = if issue.linear || linked_linear {
        linear::has_api_key().map(|has_key| has_key.then_some(&create_linear as LinearIssueCreator))
    } else {
        Ok(None)
    };
    let title = issue.title.trim().to_owned();
    let created = sessions
        .cli_create_issue(
            caller,
            issue.title,
            description,
            issue.linear,
            kanban::trimmed(issue.project.as_deref()).map(str::to_owned),
            linear,
        )
        .map_err(|error| {
            if let Some(names) = error.strip_prefix(PROJECT_CHOICE) {
                Failure::new(
                    Status::Usage,
                    format!(
                        "This group session must name the issue's project: --project with one of {names}."
                    ),
                )
            } else if let Some(teams) = error.strip_prefix(linear::TEAM_CHOICE) {
                Failure::new(
                    Status::Usage,
                    format!("Name the Linear team: --team with one of {teams}."),
                )
            } else {
                error.into()
            }
        })?;
    let handle =
        issue_handle(sessions, caller, &created).unwrap_or_else(|_| created.identifier.clone());
    let (source, revision) = match created.source {
        KanbanSource::Local => (
            "local",
            sessions
                .kanban(|db, _| kanban::revision(db, &created.id))
                .map_err(Failure::from),
        ),
        KanbanSource::Linear => ("linear", linear_revision(&created.id)),
    };
    let (revision, revision_json) = written_revision(revision, &handle);
    let mut success = Success::new(
        format!(
            "Created {} \"{title}\" ({source}).\nRevision: {revision}",
            created.identifier
        ),
        json!({
            "id": created.id,
            "identifier": created.identifier,
            "title": title,
            "source": source,
            "revision": revision_json,
        }),
    );
    success
        .events
        .push(issue_event(caller, &title, false, created));
    Ok(success)
}

pub(super) fn update(
    sessions: &AgentSessions,
    caller: &Caller,
    id: Option<&str>,
    edit: IssueEdit,
    files_dir: &str,
) -> Outcome {
    if edit.title.is_none() && edit.description.is_none() && edit.status.is_none() {
        return Err(Failure::new(
            Status::Usage,
            "Nothing to update: give --title, --description-file and/or --status.",
        ));
    }
    let description = edit
        .description
        .as_deref()
        .map(|description| restore_images(files_dir, description))
        .transpose()?;
    let target = resolve(sessions, caller, id)?;
    let identifier = target.identifier().to_owned();
    let handle = issue_handle(sessions, caller, &target.created())?;
    let state = match edit.status.as_deref() {
        None => None,
        Some(name) => {
            let states = match &target {
                Target::Local { .. } => sessions.kanban(|db, _| kanban::load_board(db))?.states,
                Target::Linear(header) => block_on(linear::issue_states(&header.id))?,
            };
            Some(named_state(&states, name)?)
        }
    };
    let conflict = |current: &str| {
        Failure::new(
            Status::Conflict,
            format!(
                "{identifier} changed since revision {} (now {current}): run `soreno issue show {handle}` and redo the edit on the current text. Nothing was written.",
                edit.expect_revision
            ),
        )
    };
    let (revision, revision_json) = match &target {
        Target::Local { id, .. } => sessions
            .kanban(|db, _| {
                let current = kanban::revision(db, id)?;
                if current != edit.expect_revision {
                    return Ok(Err(current));
                }
                if edit.title.is_some() || state.is_some() {
                    kanban::update_issue(
                        db,
                        id,
                        KanbanIssueInput {
                            title: edit.title.clone(),
                            state_id: state.as_ref().map(|(id, _)| id.clone()),
                            ..KanbanIssueInput::default()
                        },
                    )?;
                }
                if let Some(description) = &description {
                    kanban::update_description(db, id, description)?;
                }
                Ok(Ok(kanban::revision(db, id)?))
            })?
            .map_err(|current| conflict(&current))
            .map(|revision| written_revision(Ok(revision), &handle))?,
        Target::Linear(header) => {
            let directory = sessions.kanban_images_directory();
            let description = match &description {
                Some(description) => {
                    Some(block_on(for_linear(directory, &header.id, description))?)
                }
                None => None,
            };
            let current = linear_revision(&header.id)?;
            if current != edit.expect_revision {
                return Err(conflict(&current));
            }
            // shortcut: a Linear edit landing between this check and the update is overwritten, Linear has no conditional update; compare again after the update and report it if users lose edits.
            let revision = block_on(linear::update_requested_issue(
                &header.id,
                edit.title.as_deref(),
                description.as_deref(),
                state.as_ref().map(|(id, _)| id.as_str()),
            ))?;
            written_revision(Ok(revision), &handle)
        }
    };
    let status = state.map(|(_, name)| name);
    let status_line = status
        .as_deref()
        .map_or_else(String::new, |status| format!("\nStatus: {status}"));
    let mut success = Success::new(
        format!("Updated {identifier}.{status_line}\nRevision: {revision}"),
        json!({ "identifier": identifier, "status": status, "revision": revision_json }),
    );
    let title = edit.title.as_deref().unwrap_or(&identifier);
    success
        .events
        .push(issue_event(caller, title, true, target.created()));
    Ok(success)
}

pub(super) fn comment(
    sessions: &AgentSessions,
    caller: &Caller,
    id: Option<&str>,
    body: &str,
    files_dir: &str,
) -> Outcome {
    let body = restore_images(files_dir, body)?;
    if body.trim().is_empty() {
        return Err(Failure::new(Status::Usage, "The comment is empty."));
    }
    let body = signed(&body, caller);
    let target = resolve(sessions, caller, id)?;
    let identifier = target.identifier().to_owned();
    let handle = issue_handle(sessions, caller, &target.created())?;
    let (revision, revision_json) = match &target {
        Target::Local { id, .. } => written_revision(
            Ok(sessions.kanban(|db, _| {
                kanban::create_comment(db, id, &body)?;
                kanban::revision(db, id)
            })?),
            &handle,
        ),
        Target::Linear(header) => {
            let body = block_on(for_linear(
                sessions.kanban_images_directory(),
                &header.id,
                &body,
            ))?;
            block_on(linear::create_comment(&header.id, &body))?;
            written_revision(linear_revision(&header.id), &handle)
        }
    };
    let mut success = Success::new(
        format!("Commented on {identifier}.\nRevision: {revision}"),
        json!({ "identifier": identifier, "revision": revision_json }),
    );
    success
        .events
        .push(issue_event(caller, &identifier, true, target.created()));
    Ok(success)
}

/// Deletes comment `only` of the issue, or all its comments without `only`.
pub(super) fn delete_comments(
    sessions: &AgentSessions,
    caller: &Caller,
    id: Option<&str>,
    only: Option<&str>,
) -> Outcome {
    let target = resolve(sessions, caller, id)?;
    let identifier = target.identifier().to_owned();
    let handle = issue_handle(sessions, caller, &target.created())?;
    let wanted = |comment_id: &str| only.is_none_or(|only| only == comment_id);
    let (deleted, (revision, revision_json)) = match &target {
        Target::Local { id, .. } => {
            let (deleted, revision) = sessions.kanban(|db, _| {
                let mut deleted = Vec::new();
                for comment in kanban::load_issue(db, id)?.comments {
                    if wanted(&comment.id) && kanban::delete_comment(db, id, &comment.id)? {
                        deleted.push(comment.id);
                    }
                }
                Ok((deleted, kanban::revision(db, id)?))
            })?;
            (deleted, written_revision(Ok(revision), &handle))
        }
        // Linear deletes any comment by id: only those of this issue may go.
        // shortcut: `load_issue` reads at most 2,000 comments, `--all` leaves the rest; page to the end if issues get that long.
        Target::Linear(header) => {
            let links = sessions.linear_project_links()?;
            let detail = block_on(linear::load_issue(&header.id, &links))?;
            let mut deleted = Vec::new();
            for comment in detail.comments {
                if wanted(&comment.id) {
                    if let Err(error) = block_on(linear::delete_comment(&comment.id)) {
                        let mut failure = Failure::from(error);
                        if !deleted.is_empty() {
                            failure.text +=
                                &format!(" ({} comment(s) deleted before)", deleted.len());
                            failure.events.push(issue_event(
                                caller,
                                &identifier,
                                true,
                                target.created(),
                            ));
                        }
                        return Err(failure);
                    }
                    deleted.push(comment.id);
                }
            }
            (
                deleted,
                written_revision(linear_revision(&header.id), &handle),
            )
        }
    };
    if let (Some(only), true) = (only, deleted.is_empty()) {
        return Err(Failure::new(
            Status::NotFound,
            format!("No comment {only} on {identifier}: `soreno issue show {handle}` prints the comment ids."),
        ));
    }
    let mut success = Success::new(
        format!(
            "Deleted {} comment(s) from {identifier}.\nRevision: {revision}",
            deleted.len()
        ),
        json!({ "identifier": identifier, "deleted": deleted, "revision": revision_json }),
    );
    if !deleted.is_empty() {
        success
            .events
            .push(issue_event(caller, &identifier, true, target.created()));
    }
    Ok(success)
}
