//! Multi-repository tasks: one worktree per picked group member, under a task folder that
//! Soreno registers as an overview project (`task-<id>`), like a group folder.
use super::{
    ensure_stopped, get, groups, id, lock, project_disconnected, project_sessions, require_project,
    require_project_connected, same_agent_environment, validate_project, wake_environment,
    AgentEnvironment, AgentProject, AgentSessions, GitOperationLease, Result, SessionEnd,
    StoppedProjects,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const TASK_MEMBER_LIMIT: usize = 32;
const EXCLUDED_SERVICE_LIMIT: usize = 256;
const PROJECT_LIMIT: i64 = 128;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentTask {
    pub id: String,
    pub group_id: String,
    pub project_id: String,
    pub branch: String,
    pub port_offset: u16,
    pub excluded_services: Vec<String>,
    pub members: Vec<AgentTaskMember>,
    pub created_at: String,
}
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskMember {
    pub source_project_id: String,
    pub worktree_project_id: String,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentTaskInput {
    pub id: String,
    pub group_id: String,
    pub branch: String,
    pub parent_path: String,
    pub folder_name: String,
    pub source_project_ids: Vec<String>,
    pub excluded_services: Vec<String>,
}
#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskDeletion {
    pub warnings: Vec<String>,
}
/// What finishing a task needs to know about one member worktree.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskMemberStatus {
    pub worktree_project_id: String,
    pub source_project_id: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    /// The branch of the source repository's main checkout, where a local merge lands.
    pub base: Option<String>,
    pub ahead: u32,
    pub changes: usize,
    pub operation: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskData {
    branch: String,
    port_offset: u16,
    excluded_services: Vec<String>,
    created_at: String,
}

pub(super) fn initialize(db: &Connection) -> Result<()> {
    // Project deletions cascade only through `delete_task`: other paths refuse task projects.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_tasks (id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES agent_project_groups(id) ON DELETE CASCADE, project_id TEXT NOT NULL UNIQUE REFERENCES agent_projects(id) ON DELETE CASCADE, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agent_task_members (task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE, source_project_id TEXT NOT NULL, worktree_project_id TEXT NOT NULL UNIQUE REFERENCES agent_projects(id) ON DELETE CASCADE, position INTEGER NOT NULL, PRIMARY KEY (task_id, source_project_id));",
    )
    .map_err(|e| e.to_string())
}

pub(super) fn task_project_id(task_id: &str) -> String {
    format!("task-{task_id}")
}
fn worktree_project_id(task_id: &str, position: usize) -> String {
    format!("task-{task_id}-{}", position + 1)
}

fn query_tasks(db: &Connection, condition: &str, parameter: &str) -> Result<Vec<AgentTask>> {
    let mut stmt = db
        .prepare(&format!(
            "SELECT id, group_id, project_id, data FROM agent_tasks {condition} ORDER BY rowid"
        ))
        .map_err(|e| e.to_string())?;
    let read = |row: &rusqlite::Row<'_>| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    };
    let rows = if condition.is_empty() {
        stmt.query_map([], read)
    } else {
        stmt.query_map([parameter], read)
    }
    .map_err(|e| e.to_string())?
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(|e| e.to_string())?;
    let mut members = db
        .prepare("SELECT source_project_id, worktree_project_id FROM agent_task_members WHERE task_id=?1 ORDER BY position")
        .map_err(|e| e.to_string())?;
    rows.into_iter()
        .map(|(id, group_id, project_id, data)| {
            let data: TaskData = serde_json::from_str(&data).map_err(|e| e.to_string())?;
            let members = members
                .query_map([&id], |row| {
                    Ok(AgentTaskMember {
                        source_project_id: row.get(0)?,
                        worktree_project_id: row.get(1)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<_>>()
                .map_err(|e| e.to_string())?;
            Ok(AgentTask {
                id,
                group_id,
                project_id,
                branch: data.branch,
                port_offset: data.port_offset,
                excluded_services: data.excluded_services,
                members,
                created_at: data.created_at,
            })
        })
        .collect()
}
pub(super) fn list_tasks(db: &Connection) -> Result<Vec<AgentTask>> {
    query_tasks(db, "", "")
}
fn get_task(db: &Connection, task_id: &str) -> Result<Option<AgentTask>> {
    Ok(query_tasks(db, "WHERE id=?1", task_id)?.pop())
}
pub(super) fn task_project_ids(db: &Connection) -> Result<HashSet<String>> {
    let mut stmt = db
        .prepare("SELECT project_id FROM agent_tasks")
        .map_err(|e| e.to_string())?;
    let ids = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<_>>()
        .map_err(|e| e.to_string())?;
    Ok(ids)
}
pub(super) fn group_has_tasks(db: &Connection, group_id: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM agent_tasks WHERE group_id=?1)",
        [group_id],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}
/// The branch of the task owning this folder or worktree project.
pub(super) fn owning_task_branch(db: &Connection, project_id: &str) -> Result<Option<String>> {
    let data: Option<String> = db
        .query_row(
            "SELECT data FROM agent_tasks WHERE project_id=?1
            OR id IN (SELECT task_id FROM agent_task_members WHERE worktree_project_id=?1)",
            [project_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    data.map(|data| {
        serde_json::from_str::<TaskData>(&data)
            .map(|data| data.branch)
            .map_err(|e| e.to_string())
    })
    .transpose()
}
/// A task's folder and worktree projects leave only with their task.
pub(super) fn ensure_not_task_owned(db: &Connection, project_ids: &[String]) -> Result<()> {
    for project_id in project_ids {
        if let Some(branch) = owning_task_branch(db, project_id)? {
            return Err(format!(
                "Ce projet appartient au worktree « {branch} ». Supprimez ce worktree pour le retirer."
            ));
        }
    }
    Ok(())
}
/// The overview of a task folder: aliases are the source repositories' names.
// shortcut: Kanban requests from a task session name source repositories that only groups resolve, so their issue lands on the task project; map aliases to sources if task users report it.
pub(super) fn overview(db: &Connection, project_id: &str) -> Result<Option<groups::Overview>> {
    let Some(task) = query_tasks(db, "WHERE project_id=?1", project_id)?.pop() else {
        return Ok(None);
    };
    let group = groups::get_group(db, &task.group_id)?.ok_or("Groupe introuvable.")?;
    let members = task
        .members
        .iter()
        .map(|member| {
            let worktree: AgentProject = get(db, "agent_projects", &member.worktree_project_id)?
                .ok_or("Projet introuvable.")?;
            let source: Option<AgentProject> =
                get(db, "agent_projects", &member.source_project_id)?;
            Ok((
                source.map_or(worktree.name, |source| source.name),
                worktree.path,
            ))
        })
        .collect::<Result<_>>()?;
    Ok(Some((
        format!("{} · {}", group.name, task.branch),
        members,
        Some((task.branch, task.port_offset)),
    )))
}
fn next_port_offset(db: &Connection, group_id: &str) -> Result<u16> {
    let used = query_tasks(db, "WHERE group_id=?1", group_id)?
        .into_iter()
        .map(|task| task.port_offset)
        .collect::<HashSet<_>>();
    (1..=u16::MAX / 100)
        .map(|step| step * 100)
        .find(|offset| !used.contains(offset))
        .ok_or_else(|| "Plus aucun décalage de ports libre pour ce groupe.".into())
}
fn validate_excluded_services(services: &[String]) -> Result<()> {
    if services.len() > EXCLUDED_SERVICE_LIMIT {
        return Err("Trop de services exclus.".into());
    }
    services.iter().try_for_each(|service| id(service))
}
fn project_count(db: &Connection) -> Result<i64> {
    db.query_row("SELECT count(*) FROM agent_projects", [], |row| row.get(0))
        .map_err(|e| e.to_string())
}

/// Holds the Git lease while a task's worktrees are created; nothing is registered before `finish`.
pub(crate) struct TaskCreation<'a> {
    owner: &'a AgentSessions,
    pub(crate) project_id: String,
    /// The picked members in group order, with the project id each worktree gets.
    pub(crate) sources: Vec<(AgentProject, String)>,
    pub(crate) environment: AgentEnvironment,
    port_offset: u16,
}
impl Drop for TaskCreation<'_> {
    fn drop(&mut self) {
        if let Ok(mut store) = self.owner.store.lock() {
            store.git_busy = false;
        }
    }
}
impl TaskCreation<'_> {
    /// Registers the worktrees, the task folder and the task in one transaction.
    pub(crate) fn finish(
        &self,
        input: &AgentTaskInput,
        folder: AgentProject,
        worktrees: Vec<AgentProject>,
    ) -> Result<AgentTask> {
        if folder.id != self.project_id
            || worktrees.len() != self.sources.len()
            || worktrees
                .iter()
                .zip(&self.sources)
                .any(|(worktree, (_, project_id))| &worktree.id != project_id)
        {
            return Err("Les projets ne correspondent pas à la réservation du worktree.".into());
        }
        for project in worktrees.iter().chain([&folder]) {
            validate_project(project)?;
        }
        let task = AgentTask {
            id: input.id.clone(),
            group_id: input.group_id.clone(),
            project_id: folder.id.clone(),
            branch: input.branch.clone(),
            port_offset: self.port_offset,
            excluded_services: input.excluded_services.clone(),
            members: self
                .sources
                .iter()
                .map(|(source, project_id)| AgentTaskMember {
                    source_project_id: source.id.clone(),
                    worktree_project_id: project_id.clone(),
                })
                .collect(),
            created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        };
        let data = serde_json::to_string(&TaskData {
            branch: task.branch.clone(),
            port_offset: task.port_offset,
            excluded_services: task.excluded_services.clone(),
            created_at: task.created_at.clone(),
        })
        .map_err(|e| e.to_string())?;
        let mut store = lock(&self.owner.store)?;
        if !store.git_busy {
            return Err("La réservation Git du worktree a expiré.".into());
        }
        if project_count(&store.db)? + worktrees.len() as i64 + 1 > PROJECT_LIMIT {
            return Err(format!("Limite de {PROJECT_LIMIT} projets atteinte."));
        }
        let tx = store.db.transaction().map_err(|e| e.to_string())?;
        for project in worktrees.iter().chain([&folder]) {
            tx.execute(
                "INSERT INTO agent_projects(id,data) VALUES (?1,?2)",
                params![
                    project.id,
                    serde_json::to_string(project).map_err(|e| e.to_string())?
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "INSERT INTO agent_tasks(id,group_id,project_id,data) VALUES (?1,?2,?3,?4)",
            params![task.id, task.group_id, task.project_id, data],
        )
        .map_err(|e| e.to_string())?;
        for (position, member) in task.members.iter().enumerate() {
            tx.execute(
                "INSERT INTO agent_task_members(task_id,source_project_id,worktree_project_id,position) VALUES (?1,?2,?3,?4)",
                params![task.id, member.source_project_id, member.worktree_project_id, position as i64],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(task)
    }
}

/// Holds the Git lease of a task deletion.
pub(crate) struct TaskDeletion<'a> {
    lease: GitOperationLease<'a>,
    stopped: Option<StoppedProjects>,
    pub(crate) task: AgentTask,
    /// One per task member, in member order.
    pub(crate) worktrees: Vec<AgentProject>,
}
impl TaskDeletion<'_> {
    pub(crate) fn folder(&self) -> &AgentProject {
        &self.lease.project
    }
    /// Each member's name and source project; the worktree's name once the source is gone.
    pub(crate) fn member_sources(&self) -> Result<Vec<(String, Option<AgentProject>)>> {
        let store = lock(&self.lease.owner.store)?;
        self.task
            .members
            .iter()
            .zip(&self.worktrees)
            .map(|(member, worktree)| {
                let source =
                    get::<AgentProject>(&store.db, "agent_projects", &member.source_project_id)?;
                let name = source
                    .as_ref()
                    .map_or_else(|| worktree.name.clone(), |source| source.name.clone());
                Ok((name, source))
            })
            .collect()
    }
    fn project_ids(&self) -> Vec<String> {
        self.worktrees
            .iter()
            .map(|project| project.id.clone())
            .chain([self.task.project_id.clone()])
            .collect()
    }
    /// Stops detached SSH runs too; sessions cannot start again until the lease drops.
    pub(crate) fn stop_sessions(&mut self) -> Result<()> {
        self.stopped = Some(self.lease.stop_project_sessions(&self.project_ids())?);
        Ok(())
    }
    /// Unregisters these projects and their sessions; the task goes with its folder project.
    pub(crate) fn delete_projects(self, project_ids: Vec<String>) -> Result<()> {
        let stopped = self
            .stopped
            .as_ref()
            .ok_or("Arrêtez les sessions du worktree avant de le supprimer.")?;
        if project_ids
            .iter()
            .any(|project_id| !stopped.project_ids.contains(project_id))
        {
            return Err("Ce projet n’appartient pas au worktree.".into());
        }
        self.lease
            .delete_projects(StoppedProjects { project_ids }, SessionEnd::Worktree)
    }
}
/// Rmdirs a task folder once empty, after dropping the skill links Soreno added there.
pub(crate) fn remove_empty_task_folder(environment: &AgentEnvironment, path: &str) -> bool {
    groups::remove_empty_group_directory(environment, path, false)
}

impl AgentSessions {
    pub(crate) fn ensure_not_task_projects(&self, project_ids: &[String]) -> Result<()> {
        ensure_not_task_owned(&lock(&self.store)?.db, project_ids)
    }
    pub(crate) fn begin_task_creation(&self, input: &AgentTaskInput) -> Result<TaskCreation<'_>> {
        if !groups::valid_group_id(&input.id) {
            return Err("Identifiant de worktree invalide.".into());
        }
        if !groups::valid_group_id(&input.group_id) {
            return Err("Identifiant de groupe invalide.".into());
        }
        if input.source_project_ids.is_empty() || input.source_project_ids.len() > TASK_MEMBER_LIMIT
        {
            return Err("Choisissez entre 1 et 32 dépôts pour le worktree.".into());
        }
        let mut unique = HashSet::new();
        for project_id in &input.source_project_ids {
            id(project_id)?;
            if !unique.insert(project_id.as_str()) {
                return Err("Un dépôt apparaît deux fois dans le worktree.".into());
            }
        }
        validate_excluded_services(&input.excluded_services)?;
        let _connection_change = lock(&self.connection_changes)?;
        let mut store = lock(&self.store)?;
        if store.closing {
            return Err("L’application est en cours de fermeture.".into());
        }
        if store.git_busy {
            return Err("Une opération Git est déjà en cours.".into());
        }
        if get_task(&store.db, &input.id)?.is_some() {
            return Err("Un worktree avec cet identifiant existe déjà.".into());
        }
        let group = groups::get_group(&store.db, &input.group_id)?.ok_or("Groupe introuvable.")?;
        let project_id = task_project_id(&input.id);
        let mut sources = Vec::with_capacity(input.source_project_ids.len());
        for source_id in group
            .project_ids
            .iter()
            .filter(|member| unique.contains(member.as_str()))
        {
            let source = require_project(&store, source_id)?;
            if project_disconnected(&store.db, source_id)? {
                return Err(format!(
                    "{} : ce projet SSH est déconnecté. Reconnectez-le avant de créer le worktree.",
                    source.name
                ));
            }
            sources.push((source, worktree_project_id(&input.id, sources.len())));
        }
        if sources.len() != input.source_project_ids.len() {
            return Err("Chaque dépôt du worktree doit appartenir au groupe.".into());
        }
        let environment = sources[0].0.environment.clone();
        if sources
            .iter()
            .any(|(source, _)| !same_agent_environment(&source.environment, &environment))
        {
            return Err(
                "Les dépôts d’un worktree de groupe doivent être sur la même machine.".into(),
            );
        }
        for candidate in sources
            .iter()
            .map(|(_, project_id)| project_id)
            .chain([&project_id])
        {
            if get::<AgentProject>(&store.db, "agent_projects", candidate)?.is_some() {
                return Err("Un projet avec cet identifiant existe déjà.".into());
            }
        }
        if project_count(&store.db)? + sources.len() as i64 + 1 > PROJECT_LIMIT {
            return Err(format!("Limite de {PROJECT_LIMIT} projets atteinte."));
        }
        let port_offset = next_port_offset(&store.db, &input.group_id)?;
        // Creating a task is an explicit action that may reach, and start, the server.
        wake_environment(&mut store, &environment);
        store.git_busy = true;
        Ok(TaskCreation {
            owner: self,
            project_id,
            sources,
            environment,
            port_offset,
        })
    }

    pub(crate) fn begin_task_deletion(&self, task_id: &str) -> Result<TaskDeletion<'_>> {
        if !groups::valid_group_id(task_id) {
            return Err("Identifiant de worktree invalide.".into());
        }
        let mut store = lock(&self.store)?;
        if store.closing {
            return Err("L’application est en cours de fermeture.".into());
        }
        if store.git_busy {
            return Err("Une opération Git est déjà en cours.".into());
        }
        let task = get_task(&store.db, task_id)?.ok_or("Worktree introuvable.")?;
        let folder = require_project(&store, &task.project_id)?;
        if project_disconnected(&store.db, &folder.id)? {
            return Err(
                "Ce projet SSH est déconnecté. Reconnectez-le avant de supprimer le worktree."
                    .into(),
            );
        }
        let worktrees = task
            .members
            .iter()
            .map(|member| require_project(&store, &member.worktree_project_id))
            .collect::<Result<Vec<_>>>()?;
        let project_ids = worktrees
            .iter()
            .map(|project| project.id.clone())
            .chain([folder.id.clone()])
            .collect::<Vec<_>>();
        // shortcut: projects registered inside a task worktree are not checked before deletion, reuse worktree association discovery if users register them
        // Refused before any Git read: a running session would see its folder disappear.
        for session in project_sessions(&store, &project_ids)? {
            ensure_stopped(&store, &session.id)?;
        }
        wake_environment(&mut store, &folder.environment);
        store.git_busy = true;
        Ok(TaskDeletion {
            lease: GitOperationLease {
                owner: self,
                project: folder,
            },
            stopped: None,
            task,
            worktrees,
        })
    }
    /// Each member's source and worktree projects, in member order.
    pub(crate) fn task_members(&self, task_id: &str) -> Result<Vec<(AgentProject, AgentProject)>> {
        if !groups::valid_group_id(task_id) {
            return Err("Identifiant de worktree invalide.".into());
        }
        let store = lock(&self.store)?;
        let task = get_task(&store.db, task_id)?.ok_or("Worktree introuvable.")?;
        // shortcut: a source project removed from Soreno while its task remains makes Finish fail for the whole task (deletion still works); read the layout through the member worktree if users remove sources first.
        task.members
            .iter()
            .map(|member| {
                Ok((
                    require_project_connected(&store, &member.source_project_id)?,
                    require_project_connected(&store, &member.worktree_project_id)?,
                ))
            })
            .collect()
    }
    /// Leases the member's source repository; returns the member worktree project.
    pub(crate) fn begin_task_member_merge(
        &self,
        task_id: &str,
        worktree_project_id: &str,
    ) -> Result<(GitOperationLease<'_>, AgentProject)> {
        if !groups::valid_group_id(task_id) {
            return Err("Identifiant de worktree invalide.".into());
        }
        let mut store = lock(&self.store)?;
        let task = get_task(&store.db, task_id)?.ok_or("Worktree introuvable.")?;
        let member = task
            .members
            .iter()
            .find(|member| member.worktree_project_id == worktree_project_id)
            .ok_or("Ce projet n’appartient pas au worktree.")?;
        let worktree = require_project_connected(&store, worktree_project_id)?;
        let lease = self.lease_git_operation(&mut store, &member.source_project_id)?;
        Ok((lease, worktree))
    }
}
