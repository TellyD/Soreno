//! Launch instructions pointing agents to the `soreno` CLI, and the rules placing the issues
//! they create.
use super::{
    codex_overrides::{add_developer_instructions, add_network_access, add_writable_roots},
    conversation,
    conversations::{self, Provider},
    design, groups, AgentSession, AgentSessions, Result,
};
use crate::{
    kanban::{self, KanbanIssueCreateInput, KanbanSource},
    linear,
};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

const APPEND_SYSTEM_PROMPT: &str = "--append-system-prompt";

/// Launch-time pointer to the CLI; no quote: a native Windows Codex launch passes it as a TOML
/// literal string.
pub(super) const INSTRUCTION: &str = "Soreno: the soreno CLI reads and edits the Kanban issues and design boards of the Soreno app (run soreno --help). Without an ID, its issue commands use the issue linked to this session and its design frame commands the linked board, if any. It can also ask the user to approve a new agent session. Change issues and request sessions only when the user explicitly asks.";

pub(super) fn agent_instruction(design: bool, directory: &str) -> String {
    if design {
        design::instruction(Some(directory))
    } else {
        INSTRUCTION.to_owned()
    }
}

/// Adds the instruction to Claude and Codex launch `args`; the Pi/OMP bridge appends it itself.
/// A Kanban instruction is optional; a design session cannot work without its own, and its
/// agent is confined to its private directory.
pub(super) fn add_instruction(
    args: &mut Vec<String>,
    provider: Provider,
    directory: &str,
    design: bool,
    windows_local: bool,
) -> Result<()> {
    let text = match provider {
        // shortcut: long Windows group launches can exceed the command limit; use the file for Claude too if groups hit it.
        Provider::Codex if design && windows_local => design::instruction_file(directory)?,
        _ => agent_instruction(design, directory),
    };
    match provider {
        Provider::Claude => add_claude_instruction(args, text),
        Provider::Codex => {
            if add_developer_instructions(args, &text, windows_local) {
                add_writable_roots(args, [directory.to_owned()], windows_local);
            } else if design {
                return Err("Could not pass the Design instructions to Codex: the private folder path or a developer_instructions option contains an unsupported character.".into());
            }
            // The designer's permission profile opens its own network access.
            if !design {
                add_network_access(args);
            }
        }
        Provider::Pi | Provider::Omp => {}
    }
    if design {
        design::launch_policy::restrict_launch(args, provider, directory, windows_local)?;
    }
    Ok(())
}

/// Claude keeps only the last `--append-system-prompt`: the instruction joins that one.
pub(super) fn add_claude_instruction(args: &mut Vec<String>, text: String) {
    let options = args
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(args.len());
    let existing = args[..options].iter().rposition(|arg| {
        arg == APPEND_SYSTEM_PROMPT
            || arg
                .strip_prefix(APPEND_SYSTEM_PROMPT)
                .is_some_and(|rest| rest.starts_with('='))
    });
    let target = match existing {
        Some(index) if args[index] != APPEND_SYSTEM_PROMPT => Some(index),
        Some(index) if index + 1 < options => Some(index + 1),
        _ => None,
    };
    match target {
        Some(index) => args[index] = format!("{}\n\n{text}", args[index]),
        None => {
            args.splice(0..0, [APPEND_SYSTEM_PROMPT.to_owned(), text]);
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedIssue {
    pub id: String,
    pub identifier: String,
    pub source: KanbanSource,
}

/// A Linear issue to create next to the session's linked Linear issue, else in the Linear
/// project linked to the request's project.
#[derive(Debug, PartialEq)]
pub struct LinearIssueRequest {
    pub linked_issue_id: Option<String>,
    pub linear_project_id: Option<String>,
    pub title: String,
    pub description: Option<String>,
}

/// Returns the created issue.
pub type LinearIssueCreator<'a> = &'a dyn Fn(LinearIssueRequest) -> Result<CreatedIssue>;

pub(in crate::agent_sessions) struct IssueContent {
    pub(in crate::agent_sessions) title: String,
    pub(in crate::agent_sessions) description: Option<String>,
    pub(in crate::agent_sessions) linear: bool,
    /// The group member the issue concerns, as the group prompt names it.
    pub(in crate::agent_sessions) project: Option<String>,
}

/// An issue an agent session created, or edited when `updated`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanIssueRequestEvent {
    pub session_id: String,
    pub session_name: String,
    pub title: String,
    pub updated: bool,
    pub issue: CreatedIssue,
}

/// The project of the session's linked issue, else the session's own project unless it is a
/// group project, whose member is the one the agent `named`.
pub(super) fn request_project(
    db: &Connection,
    session_id: &str,
    project_id: &str,
    named: Option<&str>,
) -> Result<Option<String>> {
    let linked: Option<String> = db
        .query_row(
            "SELECT issue.project_id FROM agent_kanban_issue_sessions link
            JOIN kanban_issues issue ON issue.id=link.issue_id WHERE link.session_id=?1",
            [session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    if linked.is_some() {
        return Ok(linked);
    }
    let Some(group) = groups::group_by_group_project(db, project_id)? else {
        return Ok(Some(project_id.to_owned()));
    };
    let Some(named) = named else {
        return Ok(None);
    };
    let members = named_members(db, &group)?;
    // shortcut: members with the same name (case aside) resolve to the first one, which the agent cannot tell apart either; reject the ambiguity if groups with homonym projects show up.
    members
        .iter()
        .find(|(_, name)| name.trim().to_lowercase() == named.trim().to_lowercase())
        .map(|(id, _)| Some(id.clone()))
        .ok_or_else(|| project_choice(&members))
}

fn named_members(
    db: &Connection,
    group: &groups::AgentProjectGroup,
) -> Result<Vec<(String, String)>> {
    Ok(group
        .project_ids
        .iter()
        .cloned()
        .zip(
            groups::group_members(db, group)?
                .into_iter()
                .map(|(name, _)| name),
        )
        .collect())
}

fn project_choice(members: &[(String, String)]) -> String {
    let names = members
        .iter()
        .map(|(_, name)| name.as_str())
        .collect::<Vec<_>>();
    format!("[Kanban/requestProject] project: {}", names.join(", "))
}

fn linear_link(db: &Connection, project_id: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT linear_project_id FROM agent_project_linear_links WHERE project_id=?1",
        [project_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

/// A group session that named no member gets its only member linked to Linear; with several,
/// the agent must name one.
// shortcut: a worktree session reads its own project's link, which worktrees never have, so its Linear issue gets no project; resolve the repository project if worktree users report it.
pub(super) fn request_linear_project(
    db: &Connection,
    session_id: &str,
    project_id: &str,
    named: Option<&str>,
) -> Result<Option<String>> {
    if let Some(project) = request_project(db, session_id, project_id, named)? {
        return linear_link(db, &project);
    }
    let Some(group) = groups::group_by_group_project(db, project_id)? else {
        return Ok(None);
    };
    let mut linked = Vec::new();
    for (id, name) in named_members(db, &group)? {
        if let Some(link) = linear_link(db, &id)? {
            linked.push((link, name));
        }
    }
    match linked.as_slice() {
        [] => Ok(None),
        [(link, _)] => Ok(Some(link.clone())),
        _ => Err(project_choice(&linked)),
    }
}

/// Signs the agent's comments as the frontend reads them.
pub(super) fn agent_name(session: &AgentSession) -> &'static str {
    if session.kind == conversation::KIND {
        conversation::EXECUTABLE
    } else {
        conversations::provider(&session.executable).map_or("agent", Provider::as_str)
    }
}

/// The issue the session works on, local or Linear.
pub(super) fn linked_issue(db: &Connection, session_id: &str) -> Result<Option<CreatedIssue>> {
    db.query_row(
        "SELECT 0, link.issue_id, team.key || '-' || issue.number
        FROM agent_kanban_issue_sessions link
        JOIN kanban_issues issue ON issue.id=link.issue_id
        JOIN kanban_teams team ON team.id=issue.team_id
        WHERE link.session_id=?1
        UNION ALL
        SELECT 1, linear_issue_id, linear_issue_identifier
        FROM agent_linear_issue_sessions WHERE session_id=?1",
        [session_id],
        |row| {
            let linear: bool = row.get(0)?;
            Ok(CreatedIssue {
                id: row.get(1)?,
                identifier: row.get(2)?,
                source: if linear {
                    KanbanSource::Linear
                } else {
                    KanbanSource::Local
                },
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())
}

impl AgentSessions {
    /// Creates the issue an agent asks for: in Linear when asked or when the session works on a
    /// Linear issue, else locally.
    pub(super) fn create_requested_issue(
        &self,
        session_id: &str,
        project_id: &str,
        linked_linear_issue: Option<String>,
        content: IssueContent,
        create_linear: Result<Option<LinearIssueCreator<'_>>>,
    ) -> Result<CreatedIssue> {
        let linear = content.linear || linked_linear_issue.is_some();
        let named = content.project.as_deref();
        match create_linear {
            Ok(Some(create_linear)) if linear => create_linear(LinearIssueRequest {
                // Linear places an issue next to the linked one, whatever project this names.
                linear_project_id: match linked_linear_issue {
                    Some(_) => None,
                    None => self.kanban(|db, _| {
                        request_linear_project(db, session_id, project_id, named)
                    })?,
                },
                linked_issue_id: linked_linear_issue,
                title: content.title,
                description: content.description,
            }),
            Err(error) if linear => Err(error),
            // A linked session falls back to a local issue; an explicit Linear request does not.
            Ok(None) if content.linear => Err(linear::MISSING_API_KEY_MESSAGE.into()),
            _ => self.kanban(|db, _| {
                let issue = kanban::create_issue(
                    db,
                    KanbanIssueCreateInput {
                        team_id: kanban::default_team_id(db)?,
                        title: content.title,
                        description: content.description,
                        project_id: request_project(db, session_id, project_id, named)?,
                        ..KanbanIssueCreateInput::default()
                    },
                )?;
                Ok(CreatedIssue {
                    id: issue.id,
                    identifier: issue.identifier,
                    source: KanbanSource::Local,
                })
            }),
        }
    }
}
