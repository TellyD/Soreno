use super::{
    branch_name, compare_names, label_row, sort_states, sql, team_labels, text_pull_requests,
    KanbanBoard, KanbanComment, KanbanIssue, KanbanIssueDetail, KanbanLabel, KanbanProjectRef,
    KanbanSource, KanbanTeam, KanbanWorkflowState, Result, ISSUE_NOT_FOUND, TEAM_NOT_FOUND,
};
use rusqlite::{Connection, OptionalExtension, Row};
use std::collections::HashMap;

fn default_team(db: &Connection) -> Result<KanbanTeam> {
    db.query_row(
        "SELECT id, key, name FROM kanban_teams ORDER BY rowid LIMIT 1",
        [],
        |row| {
            Ok(KanbanTeam {
                id: row.get(0)?,
                key: row.get(1)?,
                name: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(sql)?
    .ok_or_else(|| TEAM_NOT_FOUND.into())
}

pub(crate) fn default_team_id(db: &Connection) -> Result<String> {
    Ok(default_team(db)?.id)
}

/// The id and identifier of the local issue `identifier` names (`sor-12` too, or its id), and
/// whether a local team has its key.
pub(crate) fn find_issue(
    db: &Connection,
    identifier: &str,
) -> Result<(Option<(String, String)>, bool)> {
    let by_id = db
        .query_row(
            "SELECT i.id, t.key || '-' || i.number FROM kanban_issues i
            JOIN kanban_teams t ON t.id=i.team_id WHERE i.id=?1",
            [identifier],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(sql)?;
    if by_id.is_some() {
        return Ok((by_id, true));
    }
    let Some((key, number)) = identifier.rsplit_once('-') else {
        return Ok((None, false));
    };
    let team: Option<(String, String)> = db
        .query_row(
            "SELECT id, key FROM kanban_teams WHERE key=?1 COLLATE NOCASE",
            [key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(sql)?;
    let Some((team_id, key)) = team else {
        return Ok((None, false));
    };
    let Ok(number) = number.parse::<i64>() else {
        return Ok((None, true));
    };
    let issue: Option<String> = db
        .query_row(
            "SELECT id FROM kanban_issues WHERE team_id=?1 AND number=?2",
            rusqlite::params![team_id, number],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql)?;
    Ok((issue.map(|id| (id, format!("{key}-{number}"))), true))
}

/// The issue's `updated_at`, which versions it.
pub(crate) fn revision(db: &Connection, issue_id: &str) -> Result<String> {
    db.query_row(
        "SELECT updated_at FROM kanban_issues WHERE id=?1",
        [issue_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(sql)?
    .ok_or_else(|| ISSUE_NOT_FOUND.into())
}

pub(crate) fn state_name(db: &Connection, state_id: &str) -> Result<String> {
    db.query_row(
        "SELECT name FROM kanban_states WHERE id=?1",
        [state_id],
        |row| row.get(0),
    )
    .map_err(sql)
}

pub(super) fn team_states(db: &Connection, team_id: &str) -> Result<Vec<KanbanWorkflowState>> {
    let mut states = db
        .prepare("SELECT id, name, type, color, position FROM kanban_states WHERE team_id=?1")
        .map_err(sql)?
        .query_map([team_id], |row| {
            Ok(KanbanWorkflowState {
                id: row.get(0)?,
                name: row.get(1)?,
                r#type: row.get(2)?,
                color: row.get(3)?,
                position: row.get(4)?,
            })
        })
        .map_err(sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql)?;
    sort_states(&mut states);
    Ok(states)
}

/// Issues matching `filter` (an SQL condition on `i` with one parameter), latest updates first.
fn query_issues(db: &Connection, filter: &str, value: &str) -> Result<Vec<KanbanIssue>> {
    let mut labels: HashMap<String, Vec<KanbanLabel>> = HashMap::new();
    let mut statement = db
        .prepare(&format!(
            "SELECT l.id, l.name, l.color, il.issue_id FROM kanban_issue_labels il
            JOIN kanban_labels l ON l.id=il.label_id JOIN kanban_issues i ON i.id=il.issue_id
            WHERE {filter}"
        ))
        .map_err(sql)?;
    let mut rows = statement.query([value]).map_err(sql)?;
    while let Some(row) = rows.next().map_err(sql)? {
        let label = label_row(row).map_err(sql)?;
        labels
            .entry(row.get(3).map_err(sql)?)
            .or_default()
            .push(label);
    }
    let mut comments: HashMap<String, Vec<String>> = HashMap::new();
    let mut statement = db
        .prepare(&format!(
            "SELECT c.issue_id, c.body FROM kanban_comments c JOIN kanban_issues i ON i.id=c.issue_id
            WHERE {filter} ORDER BY c.created_at, c.rowid"
        ))
        .map_err(sql)?;
    let mut rows = statement.query([value]).map_err(sql)?;
    while let Some(row) = rows.next().map_err(sql)? {
        comments
            .entry(row.get(0).map_err(sql)?)
            .or_default()
            .push(row.get(1).map_err(sql)?);
    }
    let mut statement = db
        .prepare(&format!(
            "SELECT i.id, t.key || '-' || i.number, i.title, i.priority, i.state_id, i.created_at, i.updated_at,
                p.id, COALESCE(json_extract(p.data, '$.name'), ''), i.description
            FROM kanban_issues i JOIN kanban_teams t ON t.id=i.team_id
            LEFT JOIN agent_projects p ON p.id=i.project_id
            WHERE {filter} ORDER BY i.updated_at DESC, i.rowid DESC"
        ))
        .map_err(sql)?;
    let issues = statement
        .query_map([value], |row| {
            let project_id: Option<String> = row.get(7)?;
            let project = match project_id {
                Some(id) => Some(KanbanProjectRef {
                    id,
                    name: row.get(8)?,
                }),
                None => None,
            };
            let description: Option<String> = row.get(9)?;
            Ok((
                KanbanIssue {
                    source: KanbanSource::Local,
                    id: row.get(0)?,
                    identifier: row.get(1)?,
                    title: row.get(2)?,
                    priority: row.get(3)?,
                    state_id: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                    project,
                    labels: Vec::new(),
                    pull_requests: Vec::new(),
                    parent: None,
                    linear: None,
                },
                description,
            ))
        })
        .map_err(sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql)?;
    Ok(issues
        .into_iter()
        .map(|(mut issue, description)| {
            let issue_comments = comments.remove(&issue.id).unwrap_or_default();
            issue.pull_requests = text_pull_requests(
                description
                    .as_deref()
                    .into_iter()
                    .chain(issue_comments.iter().map(String::as_str)),
            );
            issue.labels = labels.remove(&issue.id).unwrap_or_default();
            issue
                .labels
                .sort_by(|left, right| compare_names(&left.name, &right.name));
            issue
        })
        .collect())
}

pub(super) fn load_summary(db: &Connection, issue_id: &str) -> Result<KanbanIssue> {
    query_issues(db, "i.id=?1", issue_id)?
        .pop()
        .ok_or_else(|| ISSUE_NOT_FOUND.into())
}

pub(crate) fn load_board(db: &Connection) -> Result<KanbanBoard> {
    let team = default_team(db)?;
    Ok(KanbanBoard {
        source: KanbanSource::Local,
        states: team_states(db, &team.id)?,
        labels: team_labels(db, &team.id)?,
        issues: query_issues(db, "i.team_id=?1", &team.id)?,
        team,
    })
}

fn issue_comments(db: &Connection, issue_id: &str) -> Result<Vec<KanbanComment>> {
    db.prepare(
        "SELECT id, body, created_at FROM kanban_comments WHERE issue_id=?1 ORDER BY created_at, rowid",
    )
    .map_err(sql)?
    .query_map([issue_id], comment_row)
    .map_err(sql)?
    .collect::<rusqlite::Result<_>>()
    .map_err(sql)
}

pub(super) fn comment_row(row: &Row<'_>) -> rusqlite::Result<KanbanComment> {
    Ok(KanbanComment {
        id: row.get(0)?,
        body: row.get(1)?,
        created_at: row.get(2)?,
        user: None,
    })
}

pub(crate) fn load_issue(db: &Connection, issue_id: &str) -> Result<KanbanIssueDetail> {
    let issue = load_summary(db, issue_id)?;
    let (key, number, description): (String, u64, Option<String>) = db
        .query_row(
            "SELECT t.key, i.number, i.description FROM kanban_issues i JOIN kanban_teams t ON t.id=i.team_id WHERE i.id=?1",
            [issue_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(sql)?;
    Ok(KanbanIssueDetail {
        source: KanbanSource::Local,
        branch_name: branch_name(&key, number, &issue.title),
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        description,
        priority: issue.priority,
        state_id: issue.state_id,
        created_at: issue.created_at,
        updated_at: issue.updated_at,
        project: issue.project,
        labels: issue.labels,
        comments: issue_comments(db, issue_id)?,
        pull_requests: issue.pull_requests,
        team_id: None,
        creator: None,
        parent: None,
        sub_issues: Vec::new(),
        linear: None,
    })
}
