//! Linear issues of one team at a time, read and written through Linear's GraphQL API and
//! serialized in the local Kanban shapes. Each connected workspace has its own API key; nothing is
//! stored locally but those keys and the agent links.
use crate::kanban::{
    self, KanbanBoard, KanbanComment, KanbanIssue, KanbanIssueCreateInput,
    KanbanIssueDescriptionUpdate, KanbanIssueDetail, KanbanIssueInput, KanbanIssueUpdate,
    KanbanLabel, KanbanLinearProjectRef, KanbanProjectRef, KanbanSource, KanbanTeam, KanbanUserRef,
    KanbanWorkflowState,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    sync::{LazyLock, Mutex, PoisonError},
};

type Result<T, E = String> = std::result::Result<T, E>;

const LINEAR_GRAPHQL_URL: &str = "https://api.linear.app/graphql";
const MAX_ISSUE_PAGES: usize = 5;
const MAX_PAGES: usize = 20;
const LABEL_BATCH_SIZE: usize = 250;
/// The workspace id holding each issue, team, project, comment or upload URL met so far.
static OWNERS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

pub(crate) const MISSING_API_KEY_MESSAGE: &str =
    "[Kanban/linearMissingKey] Aucune clé d’API Linear n’est configurée.";
const AUTH_ERROR_MESSAGE: &str = "[Kanban/linearAuth] Linear a refusé la clé d’API.";
pub(crate) const FORBIDDEN_MESSAGE: &str =
    "[Kanban/linearForbidden] La clé d’API Linear n’a pas le droit de faire cette modification.";
const RATE_LIMIT_MESSAGE: &str =
    "[Kanban/linearRateLimit] Limite de requêtes Linear atteinte. Réessayez plus tard.";
const UNAVAILABLE_MESSAGE: &str =
    "[Kanban/linearUnavailable] Linear est injoignable. Réessayez plus tard.";
const NO_TEAM_MESSAGE: &str =
    "[Kanban/linearNoTeam] Aucune équipe Linear n’est accessible avec cette clé.";
const PROJECT_NOT_LINKED_MESSAGE: &str =
    "[Kanban/linearProjectNotLinked] Ce projet n’est lié à aucun projet Linear.";
pub(crate) const NOT_FOUND_MESSAGE: &str =
    "[Kanban/linearNotFound] Aucun workspace Linear connecté ne contient cet élément.";
/// Prefixes the teams an agent's Linear issue can go to, when it must name one.
pub(crate) const TEAM_CHOICE: &str = "[Kanban/linearTeamChoice] Linear team: ";

/// A connected workspace as the frontend lists it; its key never leaves the backend.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinearWorkspace {
    pub id: String,
    pub name: String,
}

/// No `Debug`: it holds the API key.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredWorkspace {
    /// Empty for the single key older versions stored, until another workspace is added.
    id: String,
    name: String,
    api_key: String,
}

impl StoredWorkspace {
    fn label(&self) -> &str {
        if self.name.is_empty() {
            "Linear"
        } else {
            &self.name
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinearProjectSummary {
    pub id: String,
    pub name: String,
    pub teams: Vec<String>,
    pub workspace: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinearTeam {
    #[serde(flatten)]
    pub team: KanbanTeam,
    pub workspace: String,
    #[serde(skip)]
    workspace_id: String,
}

/// One Linear team's board in the local board shape; `teams` lists every team the keys read.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinearKanbanBoard {
    #[serde(flatten)]
    pub board: KanbanBoard,
    pub teams: Vec<LinearTeam>,
    pub truncated: bool,
    /// The Soreno projects linked to a Linear project of the board's workspace.
    pub linked_project_ids: Vec<String>,
    /// Active members of the board's team, by name: who its issues can be assigned to.
    pub members: Vec<KanbanUserRef>,
    /// The Linear projects of the board's team, by name: where its issues can be filed.
    pub linear_projects: Vec<KanbanLinearProjectRef>,
}

/// Soreno projects linked to Linear projects, keyed by Linear project id.
#[derive(Debug, Default)]
pub struct ProjectLinks(Vec<(String, KanbanProjectRef)>);

impl ProjectLinks {
    pub fn new(links: Vec<(String, KanbanProjectRef)>) -> Self {
        Self(links)
    }

    fn project(&self, linear_project: Option<&KanbanLinearProjectRef>) -> Option<KanbanProjectRef> {
        let linear_project = linear_project?;
        self.0
            .iter()
            .find(|(linear_id, _)| *linear_id == linear_project.id)
            .map(|(_, project)| project.clone())
    }

    fn linear_project_id(&self, project_id: &str) -> Result<String> {
        self.0
            .iter()
            .find(|(_, project)| project.id == project_id)
            .map(|(linear_id, _)| linear_id.clone())
            .ok_or_else(|| PROJECT_NOT_LINKED_MESSAGE.into())
    }

    fn linear_project_ids(&self) -> Vec<&str> {
        self.0
            .iter()
            .map(|(linear_id, _)| linear_id.as_str())
            .collect()
    }

    /// The Soreno projects whose Linear project is among `held`.
    fn project_ids_in(&self, held: &[&str]) -> Vec<String> {
        self.0
            .iter()
            .filter(|(linear_id, _)| held.contains(&linear_id.as_str()))
            .map(|(_, project)| project.id.clone())
            .collect()
    }
}

pub fn has_api_key() -> Result<bool> {
    Ok(!stored_workspaces()?.is_empty())
}

pub fn workspaces() -> Result<Vec<LinearWorkspace>> {
    Ok(stored_workspaces()?
        .into_iter()
        .map(|workspace| LinearWorkspace {
            id: workspace.id,
            name: workspace.name,
        })
        .collect())
}

/// Adds the key's workspace, or replaces the key a workspace already had.
pub async fn set_api_key(api_key: &str) -> Result<()> {
    let api_key = api_key.trim();
    if api_key.is_empty() {
        return Err(MISSING_API_KEY_MESSAGE.into());
    }

    let client = linear_client()?;
    let organization = graphql::<OrganizationData>(&client, api_key, ORGANIZATION_QUERY, json!({}))
        .await?
        .organization;
    let mut workspaces = stored_workspaces()?;
    // An older single key is named first, so the same workspace is never listed twice.
    for workspace in workspaces
        .iter_mut()
        .filter(|workspace| workspace.id.is_empty())
    {
        match graphql::<OrganizationData>(
            &client,
            &workspace.api_key,
            ORGANIZATION_QUERY,
            json!({}),
        )
        .await
        {
            Ok(data) => {
                workspace.id = data.organization.id;
                workspace.name = data.organization.name;
            }
            // A revoked key is dropped, as connecting a key used to replace it; other failures keep it.
            Err(error) if error == AUTH_ERROR_MESSAGE => workspace.api_key.clear(),
            Err(_) => {}
        }
    }
    workspaces.retain(|workspace| !workspace.api_key.is_empty() && workspace.id != organization.id);
    workspaces.push(StoredWorkspace {
        id: organization.id,
        name: organization.name,
        api_key: api_key.to_owned(),
    });
    store_workspaces(&mut cached_workspaces(), workspaces)
}

pub fn clear_api_key(workspace_id: &str) -> Result<()> {
    let mut cached = cached_workspaces();
    let mut workspaces = load_workspaces(&mut cached)?;
    workspaces.retain(|workspace| workspace.id != workspace_id);
    store_workspaces(&mut cached, workspaces)
}

pub async fn load_board(
    team_id: Option<String>,
    links: &ProjectLinks,
) -> Result<LinearKanbanBoard> {
    let workspaces = stored_workspaces()?;
    let client = linear_client()?;
    let teams = workspace_teams(&client, &workspaces).await?;
    let selected = select_team(&teams, team_id.as_deref()).ok_or(NO_TEAM_MESSAGE)?;
    let team = selected.team.clone();
    let api_key = workspaces
        .iter()
        .find(|workspace| workspace.id == selected.workspace_id)
        .map(|workspace| workspace.api_key.clone())
        .ok_or(NO_TEAM_MESSAGE)?;

    let mut first_page = None;
    let mut raw_issues = Vec::new();
    let mut after: Option<String> = None;
    let mut truncated = false;
    for page in 1..=MAX_ISSUE_PAGES {
        let variables = json!({ "id": team.id, "after": after });
        let board = graphql::<TeamBoardData>(&client, &api_key, TEAM_BOARD_QUERY, variables)
            .await?
            .team;
        if first_page.is_none() {
            first_page = Some((
                board.states.nodes,
                board.members.nodes,
                board.projects.nodes,
            ));
        }
        raw_issues.extend(board.issues.nodes);

        let page_info = board.issues.page_info;
        if !page_info.has_next_page {
            break;
        }
        match page_info.end_cursor {
            Some(cursor) if page < MAX_ISSUE_PAGES => after = Some(cursor),
            _ => {
                truncated = true;
                break;
            }
        }
    }

    let (mut states, mut members, mut linear_projects) = first_page.unwrap_or_default();
    kanban::sort_states(&mut states);
    members.sort_by_key(|member| member.name.to_lowercase());
    linear_projects.sort_by_key(|project| project.name.to_lowercase());
    let labels = team_labels(&client, &api_key, &team.id).await?;
    complete_labels(
        &client,
        &api_key,
        raw_issues
            .iter_mut()
            .map(|raw| (raw.label_ids.as_slice(), &mut raw.labels.nodes))
            .collect(),
    )
    .await?;
    // Spares a probe request on the first action on each card.
    if workspaces.len() > 1 {
        remember(
            raw_issues.iter().map(|raw| raw.id.as_str()),
            &selected.workspace_id,
        );
    }
    let ids = links.linear_project_ids();
    // Links outlive a disconnected workspace, so even a single one is asked which it holds.
    let linked_project_ids = if ids.is_empty() {
        Vec::new()
    } else {
        let variables = json!({ "ids": ids });
        let held = graphql::<ProjectIdsData>(&client, &api_key, PROJECT_IDS_QUERY, variables)
            .await?
            .projects
            .nodes;
        links.project_ids_in(
            &held
                .iter()
                .map(|project| project.id.as_str())
                .collect::<Vec<_>>(),
        )
    };

    Ok(LinearKanbanBoard {
        board: KanbanBoard {
            source: KanbanSource::Linear,
            team,
            states,
            labels,
            issues: raw_issues
                .into_iter()
                .map(|raw| map_issue(raw, links))
                .collect(),
        },
        teams,
        truncated,
        linked_project_ids,
        members,
        linear_projects,
    })
}

pub async fn update_issue(
    issue_id: &str,
    patch: KanbanIssueInput,
    links: &ProjectLinks,
) -> Result<KanbanIssueUpdate> {
    let input = issue_update_input(patch, links)?;
    let client = linear_client()?;
    let api_key = api_key_for(&client, issue_id).await?;
    let variables = json!({ "id": issue_id, "input": input });
    let mut update =
        graphql::<IssueUpdateData>(&client, &api_key, UPDATE_ISSUE_MUTATION, variables)
            .await?
            .issue_update;
    if let Some(issue) = update.issue.as_mut().filter(|_| update.success) {
        let labels = vec![(issue.label_ids.as_slice(), &mut issue.labels.nodes)];
        // The mutation is already applied: an error here would make the caller revert a saved change.
        let _ = complete_labels(&client, &api_key, labels).await;
    }
    applied_issue_update(update, links)
}

pub async fn update_issue_description(
    issue_id: &str,
    description: &str,
) -> Result<KanbanIssueDescriptionUpdate> {
    let client = linear_client()?;
    let api_key = api_key_for(&client, issue_id).await?;
    // Sent as a GraphQL variable, never interpolated into the query.
    let variables = json!({ "id": issue_id, "description": description.trim() });
    let payload = graphql::<IssueDescriptionUpdateData>(
        &client,
        &api_key,
        UPDATE_ISSUE_DESCRIPTION_MUTATION,
        variables,
    )
    .await?
    .issue_update;
    applied_description_update(payload)
}

pub async fn create_issue(
    input: KanbanIssueCreateInput,
    links: &ProjectLinks,
) -> Result<KanbanIssue> {
    let team_id = input.team_id.clone();
    let input = issue_create_input(input, links)?;
    let client = linear_client()?;
    let api_key = api_key_for(&client, &team_id).await?;
    create(&client, &api_key, input, links).await
}

/// Creates an agent's issue in the team and Linear project of `linked_issue_id`, else in the team
/// keyed `team_key`, with `linear_project_id` when that project spans the team, else in
/// `linear_project_id` and one of its teams, else in the first team of the only connected workspace.
pub async fn create_requested_issue(
    linked_issue_id: Option<&str>,
    linear_project_id: Option<&str>,
    team_key: Option<&str>,
    title: &str,
    description: Option<&str>,
) -> Result<KanbanIssue> {
    let title = kanban::required_title(title)?;
    let client = linear_client()?;
    let (api_key, team_id, project_id) = match (linked_issue_id, linear_project_id) {
        (Some(id), _) => {
            let api_key = api_key_for(&client, id).await?;
            let placement = graphql::<IssuePlacementData>(
                &client,
                &api_key,
                ISSUE_PLACEMENT_QUERY,
                json!({ "id": id }),
            )
            .await?
            .issue;
            (
                api_key,
                placement.team.id,
                placement.project.map(|project| project.id),
            )
        }
        (None, Some(id)) => {
            let api_key = api_key_for(&client, id).await?;
            let teams = graphql::<ProjectTeamsData>(
                &client,
                &api_key,
                PROJECT_TEAMS_QUERY,
                json!({ "id": id }),
            )
            .await?
            .project
            .teams
            .nodes;
            // shortcut: a `Workspace/KEY` team never matches here, so its issue loses the linked project; match the project's workspace too if agents need both.
            // shortcut: only the project's first 50 teams are read, so a team beyond them is filed without the project; page them if projects that wide appear.
            let team = teams
                .into_iter()
                .find(|team| team_key.is_none_or(|key| team.key.eq_ignore_ascii_case(key.trim())));
            match team {
                Some(team) => (api_key, team.id, Some(id.to_owned())),
                None if team_key.is_some() => {
                    let (api_key, team_id) = keyed_team(&client, team_key).await?;
                    (api_key, team_id, None)
                }
                None => return Err(NO_TEAM_MESSAGE.into()),
            }
        }
        (None, None) => {
            let (api_key, team_id) = keyed_team(&client, team_key).await?;
            (api_key, team_id, None)
        }
    };
    let mut input = json!({ "teamId": team_id, "title": title });
    if let Some(description) = kanban::trimmed(description) {
        input["description"] = json!(description);
    }
    if let Some(project_id) = project_id {
        input["projectId"] = json!(project_id);
    }
    create(&client, &api_key, input, &ProjectLinks::default()).await
}

/// Every team the keys read, grouped by workspace.
async fn workspace_teams(
    client: &reqwest::Client,
    workspaces: &[StoredWorkspace],
) -> Result<Vec<LinearTeam>> {
    if workspaces.is_empty() {
        return Err(MISSING_API_KEY_MESSAGE.into());
    }
    let mut teams = Vec::new();
    for workspace in workspaces {
        let nodes = graphql::<TeamsData>(client, &workspace.api_key, TEAMS_QUERY, json!({}))
            .await
            .map_err(|error| in_workspace(error, workspace.label()))?
            .teams
            .nodes;
        if workspaces.len() > 1 {
            remember(nodes.iter().map(|team| team.id.as_str()), &workspace.id);
        }
        teams.extend(nodes.into_iter().map(|team| LinearTeam {
            team,
            workspace: workspace.name.clone(),
            workspace_id: workspace.id.clone(),
        }));
    }
    sort_teams(&mut teams);
    Ok(teams)
}

/// The API key and id of the team an agent's issue goes to.
// shortcut: ignores the team picked on the board (a front-end preference), pass it here if several teams prove common.
async fn keyed_team(client: &reqwest::Client, team_key: Option<&str>) -> Result<(String, String)> {
    let workspaces = stored_workspaces()?;
    // shortcut: only each workspace's first 250 teams are read, so a key shared with a team beyond them looks unique; query the key per workspace if workspaces that large appear.
    // shortcut: one workspace with a revoked key fails every lookup, even `Workspace/KEY` in another, as the board does; fetch only the named workspace if stale keys prove common.
    let teams = workspace_teams(client, &workspaces).await?;
    let team = agent_team(&teams, team_key, workspaces.len())?;
    let api_key = workspaces
        .iter()
        .find(|workspace| workspace.id == team.workspace_id)
        .map(|workspace| workspace.api_key.clone())
        .ok_or(NO_TEAM_MESSAGE)?;
    Ok((api_key, team.team.id.clone()))
}

/// The team keyed `team_key` (`KEY` or `Workspace/KEY`, since keys are only unique per
/// workspace), else the first team of the only workspace; otherwise the error lists the keys to
/// choose from.
fn agent_team<'a>(
    teams: &'a [LinearTeam],
    team_key: Option<&str>,
    workspaces: usize,
) -> Result<&'a LinearTeam> {
    if teams.is_empty() {
        return Err(NO_TEAM_MESSAGE.into());
    }
    let team = match team_key {
        Some(key) => {
            // Keys contain no `/`; workspace names may.
            let (workspace, key) = key
                .rsplit_once('/')
                .map_or((None, key), |(workspace, key)| {
                    (Some(workspace.trim().to_lowercase()), key)
                });
            let mut found = teams.iter().filter(|team| {
                team.team.key.eq_ignore_ascii_case(key.trim())
                    && workspace
                        .as_ref()
                        .is_none_or(|workspace| team.workspace.to_lowercase() == *workspace)
            });
            found.next().filter(|_| found.next().is_none())
        }
        None if workspaces == 1 => teams.first(),
        None => None,
    };
    team.ok_or_else(|| {
        let shared = |key: &str| {
            teams
                .iter()
                .filter(|team| team.team.key.eq_ignore_ascii_case(key))
                .nth(1)
                .is_some()
        };
        let choices = teams
            .iter()
            .map(|team| {
                let (key, name) = (&team.team.key, &team.team.name);
                match team.workspace.as_str() {
                    workspace if shared(key) => format!("{workspace}/{key} ({name})"),
                    "" => format!("{key} ({name})"),
                    workspace => format!("{key} ({name}, {workspace})"),
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        format!("{TEAM_CHOICE}{choices}")
    })
}

/// Applies a new title, description and/or state to an issue in one mutation.
pub async fn update_requested_issue(
    issue_id: &str,
    title: Option<&str>,
    description: Option<&str>,
    state_id: Option<&str>,
) -> Result<()> {
    let mut input = json!({});
    if let Some(title) = title {
        input["title"] = json!(kanban::required_title(title)?);
    }
    if let Some(description) = description {
        input["description"] = json!(description.trim());
    }
    if let Some(state_id) = state_id {
        input["stateId"] = json!(state_id);
    }
    let client = linear_client()?;
    let api_key = api_key_for(&client, issue_id).await?;
    let variables = json!({ "id": issue_id, "input": input });
    let update = graphql::<IssueUpdateData>(&client, &api_key, UPDATE_ISSUE_MUTATION, variables)
        .await?
        .issue_update;
    applied_issue_update(update, &ProjectLinks::default()).map(drop)
}

/// The workflow states of the issue's team, in board order.
pub async fn issue_states(issue_id: &str) -> Result<Vec<KanbanWorkflowState>> {
    let client = linear_client()?;
    let api_key = api_key_for(&client, issue_id).await?;
    let variables = json!({ "id": issue_id });
    let mut states =
        graphql::<IssueTeamStatesData>(&client, &api_key, ISSUE_TEAM_STATES_QUERY, variables)
            .await?
            .issue
            .team
            .states
            .nodes;
    kanban::sort_states(&mut states);
    Ok(states)
}

async fn create(
    client: &reqwest::Client,
    api_key: &str,
    input: Value,
    links: &ProjectLinks,
) -> Result<KanbanIssue> {
    let mut payload = graphql::<IssueCreateData>(
        client,
        api_key,
        CREATE_ISSUE_MUTATION,
        json!({ "input": input }),
    )
    .await?
    .issue_create;
    if let Some(issue) = payload.issue.as_mut().filter(|_| payload.success) {
        let labels = vec![(issue.label_ids.as_slice(), &mut issue.labels.nodes)];
        // The issue already exists: an error here would invite a retry that creates a duplicate.
        let _ = complete_labels(client, api_key, labels).await;
    }
    created_issue(payload, links)
}

pub async fn create_comment(issue_id: &str, body: &str) -> Result<KanbanComment> {
    let input = comment_create_input(issue_id, body)?;
    let client = linear_client()?;
    let api_key = api_key_for(&client, issue_id).await?;
    let payload = graphql::<CommentCreateData>(
        &client,
        &api_key,
        CREATE_COMMENT_MUTATION,
        json!({ "input": input }),
    )
    .await?
    .comment_create;
    created_comment(payload)
}

pub async fn delete_comment(comment_id: &str) -> Result<()> {
    let client = linear_client()?;
    let api_key = api_key_for(&client, comment_id).await?;
    let payload = graphql::<CommentDeleteData>(
        &client,
        &api_key,
        DELETE_COMMENT_MUTATION,
        json!({ "id": comment_id }),
    )
    .await?
    .comment_delete;
    confirmed(payload, "Le commentaire n’a pas été supprimé.")
}

pub async fn delete_issue(issue_id: &str) -> Result<()> {
    let client = linear_client()?;
    let api_key = api_key_for(&client, issue_id).await?;
    let payload = graphql::<IssueDeleteData>(
        &client,
        &api_key,
        DELETE_ISSUE_MUTATION,
        json!({ "id": issue_id }),
    )
    .await?
    .issue_delete;
    confirmed(payload, "L’issue n’a pas été supprimée.")
}

/// Reuses a team label of the same name, ignoring case, instead of creating a duplicate.
pub async fn create_label(team_id: &str, name: &str) -> Result<KanbanLabel> {
    let name = kanban::required_label_name(name)?;
    let client = linear_client()?;
    let api_key = api_key_for(&client, team_id).await?;
    let folded = name.to_lowercase();
    if let Some(label) = team_labels(&client, &api_key, team_id)
        .await?
        .into_iter()
        .find(|label| label.name.to_lowercase() == folded)
    {
        return Ok(label);
    }
    let payload = graphql::<LabelCreateData>(
        &client,
        &api_key,
        CREATE_LABEL_MUTATION,
        json!({ "input": { "teamId": team_id, "name": name } }),
    )
    .await?
    .issue_label_create;
    created_label(payload)
}

pub async fn load_issue(issue_id: &str, links: &ProjectLinks) -> Result<KanbanIssueDetail> {
    let client = linear_client()?;
    let api_key = api_key_for(&client, issue_id).await?;
    let variables = json!({ "id": issue_id });
    let mut raw = graphql::<IssueDetailData>(&client, &api_key, ISSUE_DETAIL_QUERY, variables)
        .await?
        .issue;

    let mut comments_after = raw.comments.page_info.take_next_cursor();
    let mut more_comments = Vec::new();
    for _ in 1..MAX_PAGES {
        let Some(after) = comments_after.take() else {
            break;
        };
        let variables = json!({ "id": issue_id, "after": after });
        let mut page = graphql::<IssueConnectionData<RawIssueComments>>(
            &client,
            &api_key,
            ISSUE_COMMENTS_QUERY,
            variables,
        )
        .await?
        .issue
        .comments;
        more_comments.extend(page.nodes);
        comments_after = page.page_info.take_next_cursor();
    }

    let labels = vec![(raw.label_ids.as_slice(), &mut raw.labels.nodes)];
    complete_labels(&client, &api_key, labels).await?;
    Ok(map_issue_detail(raw, more_comments, links))
}

/// An issue as the CLI names and versions it.
#[derive(Debug, Clone, PartialEq)]
pub struct LinearIssueHeader {
    pub id: String,
    pub identifier: String,
    pub title: String,
    pub state: String,
    /// Its revision.
    pub updated_at: String,
}

/// The issue named by its id or identifier (`ENG-123`) in whichever connected workspace holds it;
/// `None` when none does.
pub async fn find_issue(id: &str) -> Result<Option<LinearIssueHeader>> {
    // A UUID also splits on `-`: only a key of letters and digits makes an identifier.
    let identifier = id.rsplit_once('-').and_then(|(key, number)| {
        let key_like = !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric());
        Some((key, number.parse::<u64>().ok().filter(|_| key_like)?))
    });
    let filter = match identifier {
        Some((key, number)) => json!({
            "team": { "key": { "eq": key.to_uppercase() } },
            "number": { "eq": number },
        }),
        None => json!({ "id": { "eq": id } }),
    };
    let client = linear_client()?;
    let (workspaces, _) = workspaces_for(id)?;
    let found = try_workspaces(id, workspaces, |workspace| {
        let (client, filter) = (&client, &filter);
        async move {
            let raw = graphql::<IssueHeaderData>(
                client,
                &workspace.api_key,
                ISSUE_HEADER_QUERY,
                json!({ "filter": filter }),
            )
            .await?
            .issues
            .nodes
            .pop();
            if let Some(raw) = &raw {
                remember([raw.id.as_str()], &workspace.id);
            }
            Ok(raw)
        }
    })
    .await;
    match found {
        Ok(raw) => Ok(Some(LinearIssueHeader {
            id: raw.id,
            identifier: raw.identifier,
            title: raw.title,
            state: raw.state.name,
            updated_at: raw.updated_at,
        })),
        Err(error) if error == NOT_FOUND_MESSAGE => Ok(None),
        Err(error) => Err(error),
    }
}

/// The projects of every connected workspace, each named with its workspace.
pub async fn list_projects() -> Result<Vec<LinearProjectSummary>> {
    let workspaces = stored_workspaces()?;
    if workspaces.is_empty() {
        return Err(MISSING_API_KEY_MESSAGE.into());
    }
    let client = linear_client()?;
    let mut pages = Vec::new();

    for workspace in &workspaces {
        let mut after: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let variables = json!({ "after": after });
            let mut page =
                graphql::<ProjectsData>(&client, &workspace.api_key, PROJECTS_QUERY, variables)
                    .await
                    .map_err(|error| in_workspace(error, workspace.label()))?
                    .projects;
            let next_cursor = page.page_info.take_next_cursor();
            if workspaces.len() > 1 {
                remember(page.nodes.iter().map(|raw| raw.id.as_str()), &workspace.id);
            }
            pages.push(
                page.nodes
                    .into_iter()
                    .map(|raw| raw.summary(&workspace.name))
                    .collect(),
            );
            match next_cursor {
                Some(cursor) => after = Some(cursor),
                None => break,
            }
        }
    }

    Ok(sorted_projects(pages))
}

/// The team's labels and the workspace ones, without label groups, sorted by name.
async fn team_labels(
    client: &reqwest::Client,
    api_key: &str,
    team_id: &str,
) -> Result<Vec<KanbanLabel>> {
    let mut variables = json!({ "teamId": team_id });
    let mut raw_labels = Vec::new();
    for _ in 0..MAX_PAGES {
        let mut page =
            graphql::<IssueLabelsData>(client, api_key, TEAM_LABELS_QUERY, variables.clone())
                .await?
                .issue_labels;
        raw_labels.extend(page.nodes);
        match page.page_info.take_next_cursor() {
            Some(cursor) => variables["after"] = json!(cursor),
            None => break,
        }
    }
    Ok(plain_labels(raw_labels))
}

fn plain_labels(raw_labels: Vec<RawLabel>) -> Vec<KanbanLabel> {
    let mut labels: Vec<_> = raw_labels
        .into_iter()
        .filter(|label| !label.is_group)
        .map(|label| KanbanLabel {
            id: label.id,
            name: label.name,
            color: label.color,
        })
        .collect();
    labels.sort_by(|left, right| kanban::compare_names(&left.name, &right.name));
    labels
}

/// Label connections are windowed while `labelIds` is exhaustive, so absent labels are fetched by id.
async fn complete_labels(
    client: &reqwest::Client,
    api_key: &str,
    issues: Vec<(&[String], &mut Vec<KanbanLabel>)>,
) -> Result<()> {
    let missing = missing_label_ids(issues.iter().map(|(ids, labels)| (*ids, labels.as_slice())));
    if missing.is_empty() {
        return Ok(());
    }
    let mut fetched = Vec::with_capacity(missing.len());
    for ids in missing.chunks(LABEL_BATCH_SIZE) {
        let variables = json!({ "ids": ids, "first": LABEL_BATCH_SIZE });
        let data =
            graphql::<LabelNodesData>(client, api_key, LABELS_BY_ID_QUERY, variables).await?;
        fetched.extend(data.issue_labels.nodes);
    }
    add_fetched_labels(issues, &fetched);
    Ok(())
}

fn missing_label_ids<'a>(
    issues: impl IntoIterator<Item = (&'a [String], &'a [KanbanLabel])>,
) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut missing = Vec::new();
    for (ids, labels) in issues {
        for id in ids {
            if !labels.iter().any(|label| &label.id == id) && seen.insert(id.as_str()) {
                missing.push(id.clone());
            }
        }
    }
    missing
}

fn add_fetched_labels(issues: Vec<(&[String], &mut Vec<KanbanLabel>)>, fetched: &[KanbanLabel]) {
    let fetched: HashMap<&str, &KanbanLabel> = fetched
        .iter()
        .map(|label| (label.id.as_str(), label))
        .collect();
    for (ids, labels) in issues {
        for id in ids {
            if labels.iter().any(|label| &label.id == id) {
                continue;
            }
            if let Some(label) = fetched.get(id.as_str()) {
                labels.push((*label).clone());
            }
        }
    }
}

fn sorted_projects(pages: Vec<Vec<LinearProjectSummary>>) -> Vec<LinearProjectSummary> {
    let mut projects: Vec<_> = pages.into_iter().flatten().collect();
    projects.sort_by(|left, right| kanban::compare_names(&left.name, &right.name));
    projects
}

/// Grouped by workspace, so the board's team picker lists each workspace's teams together.
fn sort_teams(teams: &mut [LinearTeam]) {
    teams.sort_by(|left, right| {
        kanban::compare_names(&left.workspace, &right.workspace)
            .then_with(|| kanban::compare_names(&left.team.name, &right.team.name))
    });
}

fn select_team<'a>(teams: &'a [LinearTeam], team_id: Option<&str>) -> Option<&'a LinearTeam> {
    team_id
        .and_then(|team_id| teams.iter().find(|team| team.team.id == team_id))
        .or_else(|| teams.first())
}

/// Older versions stored a single bare key.
fn parse_stored_workspaces(stored: &str) -> Vec<StoredWorkspace> {
    serde_json::from_str(stored).unwrap_or_else(|_| {
        vec![StoredWorkspace {
            id: String::new(),
            name: String::new(),
            api_key: stored.to_owned(),
        }]
    })
}

/// The key of the workspace holding `id`: an issue, team, project or comment.
async fn api_key_for(client: &reqwest::Client, id: &str) -> Result<String> {
    let (workspaces, known) = workspaces_for(id)?;
    if known || workspaces.len() == 1 {
        return Ok(workspaces[0].api_key.clone());
    }
    try_workspaces(id, workspaces, |workspace| async move {
        let data =
            graphql::<OwnerData>(client, &workspace.api_key, OWNER_QUERY, json!({ "id": id }))
                .await?;
        Ok(data.holds().then_some(workspace.api_key))
    })
    .await
}

/// The connected workspaces, the one remembered for `id` first; `true` when one is.
fn workspaces_for(id: &str) -> Result<(Vec<StoredWorkspace>, bool)> {
    let mut workspaces = stored_workspaces()?;
    if workspaces.is_empty() {
        return Err(MISSING_API_KEY_MESSAGE.into());
    }
    let known = remembered_first(id, &mut workspaces);
    Ok((workspaces, known))
}

fn remembered_first(id: &str, workspaces: &mut [StoredWorkspace]) -> bool {
    let owners = OWNERS.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(index) = owners.get(id).and_then(|owner| {
        workspaces
            .iter()
            .position(|workspace| &workspace.id == owner)
    }) else {
        return false;
    };
    workspaces[..=index].rotate_right(1);
    true
}

fn remember<'a>(ids: impl IntoIterator<Item = &'a str>, workspace_id: &str) {
    let mut owners = OWNERS.lock().unwrap_or_else(PoisonError::into_inner);
    for id in ids {
        if owners.get(id).map(String::as_str) != Some(workspace_id) {
            owners.insert(id.to_owned(), workspace_id.to_owned());
        }
    }
}

/// Tries each workspace in turn until one holds `id`, and remembers it. A failing workspace does
/// not hide the others; its error is returned when none holds `id`.
async fn try_workspaces<T, F, Fut>(
    id: &str,
    workspaces: Vec<StoredWorkspace>,
    mut attempt: F,
) -> Result<T>
where
    F: FnMut(StoredWorkspace) -> Fut,
    Fut: Future<Output = Result<Option<T>>>,
{
    let mut failure = None;
    for workspace in workspaces {
        let (workspace_id, label) = (workspace.id.clone(), workspace.label().to_owned());
        match attempt(workspace).await {
            Ok(Some(found)) => {
                remember([id], &workspace_id);
                return Ok(found);
            }
            Ok(None) => {}
            Err(error) => {
                failure.get_or_insert_with(|| in_workspace(error, &label));
            }
        }
    }
    Err(failure.unwrap_or_else(|| NOT_FOUND_MESSAGE.into()))
}

/// Names the workspace whose key Linear refused, so the user knows which one to replace.
fn in_workspace(error: String, workspace: &str) -> String {
    if error == AUTH_ERROR_MESSAGE {
        format!("[Kanban/linearWorkspaceAuth] {workspace}")
    } else {
        error
    }
}

#[path = "linear/images.rs"]
pub(crate) mod images;
#[path = "linear/mapping.rs"]
mod mapping;
#[path = "linear/mutations.rs"]
mod mutations;
#[path = "linear/queries.rs"]
mod queries;
#[path = "linear/responses.rs"]
mod responses;
#[path = "linear/storage.rs"]
mod storage;
#[path = "linear/transport.rs"]
mod transport;

use mapping::{map_issue, map_issue_detail, map_update};
use mutations::{
    applied_description_update, applied_issue_update, comment_create_input, confirmed,
    created_comment, created_issue, created_label, issue_create_input, issue_update_input,
};
use queries::{
    CREATE_COMMENT_MUTATION, CREATE_ISSUE_MUTATION, CREATE_LABEL_MUTATION, DELETE_COMMENT_MUTATION,
    DELETE_ISSUE_MUTATION, ISSUE_COMMENTS_QUERY, ISSUE_DETAIL_QUERY, ISSUE_HEADER_QUERY,
    ISSUE_PLACEMENT_QUERY, ISSUE_TEAM_STATES_QUERY, LABELS_BY_ID_QUERY, ORGANIZATION_QUERY,
    OWNER_QUERY, PROJECTS_QUERY, PROJECT_IDS_QUERY, PROJECT_TEAMS_QUERY, TEAMS_QUERY,
    TEAM_BOARD_QUERY, TEAM_LABELS_QUERY, UPDATE_ISSUE_DESCRIPTION_MUTATION, UPDATE_ISSUE_MUTATION,
};
use responses::{
    CommentCreateData, CommentDeleteData, IssueConnectionData, IssueCreateData, IssueDeleteData,
    IssueDescriptionUpdateData, IssueDetailData, IssueHeaderData, IssueLabelsData,
    IssuePlacementData, IssueTeamStatesData, IssueUpdateData, LabelCreateData, LabelNodesData,
    OrganizationData, OwnerData, ProjectIdsData, ProjectTeamsData, ProjectsData, RawIssueComments,
    RawLabel, TeamBoardData, TeamsData,
};
use storage::{cached_workspaces, load_workspaces, store_workspaces, stored_workspaces};
use transport::{authorization_header, graphql, linear_client, request_failed, unavailable};

#[cfg(test)]
#[path = "linear_tests.rs"]
mod tests;
