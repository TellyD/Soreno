use super::{
    delete_worktree_branch, execute, list_rooted, merge_into_primary, missing_primary, repository,
    require_idle, require_idle_snapshot, same_worktree_path, setup, tracking_local_name,
    validate_oid, validate_ref_name, worktree_layout, AgentProject, AgentSessions, GitError,
    GitOperation, GitWorktree,
};
use crate::agent_sessions::{
    canonical_directory, remove_empty_task_folder, validate_project, validate_project_directory,
    AgentEnvironment, AgentTask, AgentTaskDeletion, AgentTaskInput, AgentTaskMemberStatus,
};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

struct CreatedWorktree {
    source_name: String,
    rooted: AgentProject,
    project: AgentProject,
    /// The commit a branch this call's `worktree add -b` created points to.
    created_branch: Option<String>,
}

/// Keeps the code across this `String` boundary so the interface can translate it.
fn coded(error: GitError) -> String {
    format!("[Git/{}] {}", error.code, error.message)
}

/// Creates the task folder, then one worktree per picked repository, one after another; on any
/// failure, undoes only what this call created.
pub(crate) fn create_task(
    sessions: &AgentSessions,
    input: AgentTaskInput,
) -> Result<AgentTask, String> {
    setup::validate_folder_name(&input.folder_name).map_err(coded)?;
    validate_ref_name(&input.branch).map_err(coded)?;
    let creation = sessions.begin_task_creation(&input)?;
    require_idle().map_err(coded)?;
    let environment = &creation.environment;
    validate_project_directory(environment, &input.parent_path)?;
    // Git lists worktrees by real path; SSH and WSL paths compare as text.
    let parent_path = canonical_directory(environment, &input.parent_path)?;
    let folder_path =
        setup::logical_destination(environment, &parent_path, &input.folder_name).map_err(coded)?;
    let native_folder =
        setup::native_destination(environment, &input.parent_path, &input.folder_name)
            .map_err(coded)?;
    let folder = AgentProject {
        id: creation.project_id.clone(),
        name: input.branch.clone(),
        path: folder_path.clone(),
        environment: environment.clone(),
        icon_data_url: None,
        icon: None,
        color: None,
    };
    validate_project(&folder)?;
    let mut members = Vec::with_capacity(creation.sources.len());
    let mut names = HashSet::new();
    for (source, project_id) in &creation.sources {
        let name = folder_name(&source.path);
        setup::validate_folder_name(name)
            .map_err(|error| format!("{}: {}", source.name, error.message))?;
        if !names.insert(name.to_lowercase()) {
            return Err(format!(
                "Two repositories in the worktree have the same folder name \"{name}\"."
            ));
        }
        let worktree = AgentProject {
            id: project_id.clone(),
            name: format!("{} · {}", source.name, input.branch),
            path: setup::logical_destination(environment, &folder_path, name).map_err(coded)?,
            environment: source.environment.clone(),
            icon_data_url: source.icon_data_url.clone(),
            icon: source.icon.clone(),
            color: source.color.clone(),
        };
        validate_project(&worktree)?;
        let (rooted, head) = rooted_source(source).map_err(|error| {
            // Coded so the interface names the repository in the user's language.
            if error.code == "taskNestedProject" {
                format!("[Git/taskNestedProject] {}", source.name)
            } else {
                format!("{}: {}", source.name, error.message)
            }
        })?;
        let native = native_folder.as_ref().map(|folder| folder.join(name));
        members.push((source, rooted, head, worktree, native));
    }
    let created_folder = create_task_folder(&folder, native_folder.as_deref()).map_err(coded)?;
    let fail = |created: &[CreatedWorktree], message: String| {
        let problems = roll_back(created, &input.branch);
        if created_folder {
            setup::remove_empty_destination(&folder, native_folder.as_deref());
        }
        if problems.is_empty() {
            message
        } else {
            format!("{message} Incomplete cleanup: {}.", problems.join("; "))
        }
    };
    let mut created = Vec::with_capacity(members.len());
    for (source, rooted, head, worktree, native) in members {
        match create_worktree(
            source,
            rooted,
            head,
            &input.branch,
            worktree,
            native.as_deref(),
        ) {
            Ok(worktree) => created.push(worktree),
            Err(error) => {
                return Err(fail(
                    &created,
                    format!("{}: {}", source.name, explain(error, &input.branch)),
                ))
            }
        }
    }
    let worktrees = created.iter().map(|worktree| worktree.project.clone());
    creation
        .finish(&input, folder.clone(), worktrees.collect())
        .map_err(|message| {
            fail(
                &created,
                format!("The worktrees were created, but registering the group worktree failed: {message}"),
            )
        })
}

fn folder_name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
}

// shortcut: on WSL an existing symlinked empty task folder is reused without canonicalizing it, so its deletion later fails as "no longer a worktree"; reject or resolve linked folders if WSL users hit it.
/// Whether this call created the folder; an existing empty folder is reused and kept.
fn create_task_folder(folder: &AgentProject, native: Option<&Path>) -> Result<bool, GitError> {
    match setup::create_destination(folder, native) {
        Ok(()) => Ok(true),
        Err(error) if error.code == "destinationExists" => {
            let empty = match native {
                Some(path) => {
                    std::fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_none())
                }
                None => {
                    let path = crate::ssh::quote(&folder.path);
                    super::super::ssh_connection(folder).is_ok_and(|connection| {
                        crate::ssh::run(
                            connection,
                            &format!("[ -d {path} ] && [ ! -L {path} ] && [ -z \"$(ls -A {path})\" ] && printf empty"),
                            None,
                            16,
                        )
                        .is_ok_and(|output| output == b"empty")
                    })
                }
            };
            if empty {
                Ok(false)
            } else {
                Err(GitError::new(
                    "destinationExists",
                    "The worktree folder already exists and is not empty.",
                ))
            }
        }
        Err(error) => Err(error),
    }
}

/// The source's repository root and HEAD; the source must be that root, since the worktree
/// checks out the whole repository under the source's folder name.
// shortcut: the full Git snapshot hashes changed files, so an unreadable untracked file blocks task creation as it blocks the Git panel; read only identity, HEAD and operation here if that bites.
fn rooted_source(source: &AgentProject) -> Result<(AgentProject, Option<String>), GitError> {
    let snapshot = repository(source)?;
    if snapshot.availability != "ready" {
        return Err(GitError::new(
            "unavailable",
            "this project is not a Git repository with a working tree.",
        ));
    }
    require_idle_snapshot(snapshot.operation.as_deref())?;
    let identity = snapshot
        .identity
        .ok_or_else(|| GitError::new("malformed", "Missing Git repository identity."))?;
    let environment = &source.environment;
    // Git reports the real root; SSH and WSL paths only compare as text once resolved.
    let path = canonical_directory(environment, &source.path)
        .map_err(|message| GitError::new("unavailable", message))?;
    if !same_worktree_path(environment, &identity.root, &path) {
        return Err(GitError::new(
            "taskNestedProject",
            "this project is a subfolder of its Git repository.",
        ));
    }
    let rooted = AgentProject {
        path: identity.root,
        ..source.clone()
    };
    Ok((rooted, snapshot.head))
}

/// An existing local branch is checked out, a same-named remote branch is tracked, otherwise
/// the branch starts at the source's HEAD, like `worktreeBranchSource` in the front end.
fn create_worktree(
    source: &AgentProject,
    rooted: AgentProject,
    head: Option<String>,
    branch: &str,
    worktree: AgentProject,
    native: Option<&Path>,
) -> Result<CreatedWorktree, GitError> {
    let refs = list_rooted(&rooted)?;
    let local = format!("refs/heads/{branch}");
    let origin = format!("origin/{branch}");
    let path = worktree.path.as_str();
    let (args, created_branch) = match refs.iter().find(|entry| entry.reference == local) {
        Some(entry) if entry.symbolic => {
            return Err(GitError::new(
                "invalidRef",
                "the local branch is a symbolic reference.",
            ))
        }
        Some(_) => (vec!["worktree", "add", path, branch], None),
        None => match refs
            .iter()
            .filter(|entry| {
                entry.branch.remote && tracking_local_name(&entry.branch.name).ok() == Some(branch)
            })
            .min_by_key(|entry| entry.branch.name != origin)
        {
            Some(remote) => (
                vec![
                    "worktree",
                    "add",
                    "--track",
                    "-b",
                    branch,
                    path,
                    remote.reference.as_str(),
                ],
                Some(remote.branch.oid.clone()),
            ),
            None => {
                let head = head.as_deref().ok_or_else(|| {
                    GitError::new(
                        "unborn",
                        "create a first commit before creating the worktree.",
                    )
                })?;
                (
                    vec!["worktree", "add", "-b", branch, path, head],
                    Some(head.to_owned()),
                )
            }
        },
    };
    setup::create_destination(&worktree, native)?;
    if let Err(mut error) = execute(&rooted, &args, GitOperation::LocalMutation, None) {
        // Git may fail after creating the branch and the worktree (a failing post-checkout
        // hook), and another process may have created the same branch: none is deleted.
        if let Some(problem) = remove_failed_worktree(&rooted, &worktree) {
            error.message = format!("{} {problem}", error.message);
        }
        setup::remove_empty_destination(&worktree, native);
        return Err(error);
    }
    Ok(CreatedWorktree {
        source_name: source.name.clone(),
        rooted,
        project: worktree,
        created_branch,
    })
}

fn explain(error: GitError, branch: &str) -> String {
    if ["is already checked out", "is already used by worktree"]
        .iter()
        .any(|phrase| error.message.contains(phrase))
    {
        format!("the branch \"{branch}\" is already checked out in another worktree.")
    } else {
        error.message
    }
}

/// Unregisters the worktree a failed `worktree add` may have left; describes what stays.
fn remove_failed_worktree(rooted: &AgentProject, worktree: &AgentProject) -> Option<String> {
    let environment = &worktree.environment;
    let registered = match worktree_layout(rooted) {
        Ok(layout) => layout
            .worktrees
            .iter()
            .any(|listed| same_worktree_path(environment, &listed.path, &worktree.path)),
        Err(error) => {
            return Some(format!(
                "Worktree possibly kept: {} ({}).",
                worktree.path, error.message
            ))
        }
    };
    if !registered {
        return None;
    }
    execute(
        rooted,
        &["worktree", "remove", "--", &worktree.path],
        GitOperation::LocalMutation,
        None,
    )
    .err()
    .map(|error| format!("Worktree kept: {} ({}).", worktree.path, error.message))
}

fn roll_back(created: &[CreatedWorktree], branch: &str) -> Vec<String> {
    let mut problems = Vec::new();
    for worktree in created.iter().rev() {
        // Without --force: a worktree that gained changes since stays on disk.
        if let Err(error) = execute(
            &worktree.rooted,
            &["worktree", "remove", "--", &worktree.project.path],
            GitOperation::LocalMutation,
            None,
        ) {
            problems.push(format!(
                "{}: worktree kept ({})",
                worktree.source_name, error.message
            ));
            continue;
        }
        if let Some(oid) = &worktree.created_branch {
            // Kept if it moved or another worktree checked it out meanwhile.
            if let Some(warning) = delete_worktree_branch(&worktree.rooted, branch, oid, None) {
                problems.push(format!("{}: {warning}", worktree.source_name));
            }
        }
    }
    problems
}

/// Checks every worktree before touching any, so a dirty one leaves the whole task intact.
/// `expected_heads` (worktree project id → HEAD, `None` when unborn) refuses a task that
/// moved since they were read, e.g. an agent committing until its session stopped.
pub(crate) fn delete_task(
    sessions: &AgentSessions,
    task_id: &str,
    delete_branches: bool,
    expected_heads: Option<&HashMap<String, Option<String>>>,
) -> Result<AgentTaskDeletion, String> {
    let mut deletion = sessions.begin_task_deletion(task_id)?;
    require_idle().map_err(coded)?;
    let members = deletion.member_sources()?;
    // Read before stopping too: a dirty worktree leaves the sessions running.
    removable_worktrees(&deletion.worktrees, &members)?;
    deletion.stop_sessions()?;
    // Agents worked until stopped: what they did since is read again.
    let targets = removable_worktrees(&deletion.worktrees, &members)?;
    if let Some(expected) = expected_heads {
        let changed = deletion
            .worktrees
            .iter()
            .zip(&members)
            .zip(&targets)
            .filter(|((worktree, _), (_, target))| {
                target.as_ref().is_some_and(|target| {
                    let head = Some(target.head.as_str())
                        .filter(|head| head.bytes().any(|byte| byte != b'0'));
                    expected
                        .get(&worktree.id)
                        .is_none_or(|expected| expected.as_deref() != head)
                })
            })
            .map(|((_, (name, _)), _)| name.as_str())
            .collect::<Vec<_>>();
        if !changed.is_empty() {
            // Coded so the interface names the repositories in the user's language.
            return Err(format!("[Git/taskChanged] {}", changed.join(", ")));
        }
    }
    let mut warnings = Vec::new();
    let mut removed = Vec::with_capacity(targets.len());
    let mut failure = None;
    let branch = &deletion.task.branch;
    for ((worktree, (name, source)), (rooted, target)) in
        deletion.worktrees.iter().zip(&members).zip(&targets)
    {
        let Some(target) = target else {
            removed.push(worktree.id.clone());
            // Its source may now point at another repository: never delete a branch there.
            warnings.push(if source.is_none() {
                format!("{name}: branch \"{branch}\" kept and worktree left untouched, its source repository is no longer registered in Soreno.")
            } else if delete_branches {
                format!("{name}: branch \"{branch}\" kept, the worktree had already been removed outside Soreno.")
            } else {
                format!("{name}: the worktree had already been removed outside Soreno.")
            });
            continue;
        };
        if let Err(error) = execute(
            rooted,
            &["worktree", "remove", "--", &target.path],
            GitOperation::LocalMutation,
            None,
        ) {
            failure = Some(format!("{name}: {}", error.message));
            break;
        }
        removed.push(worktree.id.clone());
        if delete_branches {
            // Only the task's branch: the user may have switched the worktree to another one.
            if target.branch.as_ref() == Some(branch) {
                warnings.extend(delete_worktree_branch(rooted, branch, &target.head, None));
            } else {
                warnings.push(format!(
                    "{name}: the worktree was no longer on \"{branch}\"; no branch was deleted."
                ));
            }
        }
    }
    let folder = deletion.folder().clone();
    if let Some(failure) = failure {
        // The registry follows the disk: only the removed worktrees leave the task.
        deletion.delete_projects(removed)?;
        // shortcut: the warnings of members kept so far are dropped here; add them to this error if a kept member's notice goes missing.
        return Err(format!("Worktree deletion stopped. {failure}"));
    }
    removed.push(folder.id.clone());
    deletion.delete_projects(removed)?;
    // shortcut: this warning is shown raw, so in English in a French UI; code it like errors if users report it.
    // shortcut: a kept member named like a skills folder (.claude, .agents) loses its skill links here; pass kept members to the cleanup if that shows up.
    if !remove_empty_task_folder(&folder.environment, &folder.path) {
        warnings.push(format!(
            "The worktree folder is not empty; it was kept: {}",
            folder.path
        ));
    }
    Ok(AgentTaskDeletion { warnings })
}

fn removable_worktrees(
    worktrees: &[AgentProject],
    members: &[(String, Option<AgentProject>)],
) -> Result<Vec<(AgentProject, Option<GitWorktree>)>, String> {
    worktrees
        .iter()
        .zip(members)
        .map(|(worktree, (name, source))| {
            removable_worktree(worktree, source.as_ref()).map_err(|error| {
                // Coded so the interface names the repository in the user's language.
                if error.code == "dirty" {
                    format!("[Git/taskWorktreeDirty] {name}")
                } else {
                    format!("{name}: {}", error.message)
                }
            })
        })
        .collect()
}

/// `None` when nothing is to be removed: the worktree was already removed outside Soreno (its
/// source no longer lists it), or its source is unregistered so it cannot be proven to be the task's.
fn removable_worktree(
    worktree: &AgentProject,
    source: Option<&AgentProject>,
) -> Result<(AgentProject, Option<GitWorktree>), GitError> {
    let Some(source) = source else {
        return Ok((worktree.clone(), None));
    };
    let layout = match worktree_layout(worktree) {
        Ok(layout) => layout,
        // Git cannot run inside a removed worktree: its source repository tells instead.
        Err(error) => return removed_worktree(worktree, source, error),
    };
    let environment = &worktree.environment;
    // Proves ownership: another repository's worktree may have replaced a removed member.
    // The source may still list that path as prunable, so its repository root is compared.
    if !same_worktree_path(
        environment,
        &worktree_layout(source)?.root_path,
        &layout.root_path,
    ) {
        return Err(GitError::new(
            "stale",
            "this folder is no longer a worktree of its source repository.",
        ));
    }
    if layout
        .primary
        .as_ref()
        .is_some_and(|primary| same_worktree_path(environment, &primary.path, &worktree.path))
    {
        return Err(GitError::new(
            "primaryWorktree",
            "this folder is the primary worktree of its repository.",
        ));
    }
    let target = layout
        .worktrees
        .into_iter()
        .find(|listed| same_worktree_path(environment, &listed.path, &worktree.path))
        .ok_or_else(|| {
            GitError::new(
                "stale",
                "this folder is no longer a worktree of its repository.",
            )
        })?;
    let status = execute(
        worktree,
        &["status", "--porcelain", "-z", "--untracked-files=normal"],
        GitOperation::Read,
        None,
    )?;
    if !status.stdout.is_empty() {
        return Err(GitError::new(
            "dirty",
            "the worktree has changes; commit or discard them before deleting the worktree.",
        ));
    }
    Ok((
        AgentProject {
            path: layout.root_path,
            ..worktree.clone()
        },
        Some(target),
    ))
}

fn removed_worktree(
    worktree: &AgentProject,
    source: &AgentProject,
    error: GitError,
) -> Result<(AgentProject, Option<GitWorktree>), GitError> {
    let unreachable = |reason: &str| {
        GitError::new(
            &error.code,
            format!("{} ({reason})", error.message.trim_end_matches('.')),
        )
    };
    let layout = worktree_layout(source).map_err(|source_error| {
        unreachable(&format!(
            "its source repository is unreachable: {}",
            source_error.message
        ))
    })?;
    if layout
        .worktrees
        .iter()
        .any(|listed| lists_missing(&worktree.environment, &listed.path, &worktree.path))
    {
        // Still registered: its folder may only be unreachable, so nothing is assumed removed.
        return Err(unreachable(
            "still registered in its repository; if its folder was deleted, run \"git worktree prune\" in the source repository",
        ));
    }
    Ok((
        AgentProject {
            path: layout.root_path,
            ..source.clone()
        },
        None,
    ))
}

/// One status per member, in member order.
pub(crate) fn task_finish_status(
    sessions: &AgentSessions,
    task_id: &str,
) -> Result<Vec<AgentTaskMemberStatus>, String> {
    sessions
        .task_members(task_id)?
        .iter()
        .map(|(source, worktree)| {
            member_status(source, worktree)
                .map_err(|error| format!("{}: {}", source.name, error.message))
        })
        .collect()
}

fn member_status(
    source: &AgentProject,
    worktree: &AgentProject,
) -> Result<AgentTaskMemberStatus, GitError> {
    let state = repository(worktree)?;
    // An unborn base branch has nothing to compare with: it is reported unknown.
    let primary = worktree_layout(source)?.primary.filter(|primary| {
        primary.branch.is_some() && primary.head.bytes().any(|byte| byte != b'0')
    });
    let base_head = primary.as_ref().map(|primary| primary.head.as_str());
    let ahead = match (base_head, &state.head) {
        (Some(base_head), Some(_)) => {
            let output = execute(
                worktree,
                &["rev-list", "--count", &format!("{base_head}..HEAD")],
                GitOperation::Read,
                None,
            )?;
            std::str::from_utf8(&output.stdout)
                .ok()
                .and_then(|count| count.trim().parse().ok())
                .ok_or_else(|| GitError::new("malformed", "Invalid Git commit count."))?
        }
        _ => 0,
    };
    Ok(AgentTaskMemberStatus {
        worktree_project_id: worktree.id.clone(),
        source_project_id: source.id.clone(),
        branch: state.branch,
        head: state.head,
        base: primary.and_then(|primary| primary.branch),
        ahead,
        changes: state.files.len(),
        operation: state.operation,
    })
}

/// Merges a member into its source's checked-out branch; the worktree and branch stay.
/// Returns the branch commit merged, `None` when the base already contained it.
pub(crate) fn merge_task_member(
    sessions: &AgentSessions,
    task_id: &str,
    worktree_project_id: &str,
    expected_head: &str,
    expected_base: &str,
) -> Result<Option<String>, GitError> {
    validate_oid(expected_head)?;
    validate_ref_name(expected_base)?;
    let (lease, worktree) = sessions
        .begin_task_member_merge(task_id, worktree_project_id)
        .map_err(|message| GitError::new("busy", message))?;
    require_idle()?;
    let layout = worktree_layout(&lease.project)?;
    let primary = layout.primary.ok_or_else(missing_primary)?;
    let environment = &lease.project.environment;
    // Also proves the member still belongs to its source repository.
    // shortcut: matched by path in the source's environment only; a source project moved to another SSH host or WSL distribution holding the same path and commit would be merged there. Compare environments if projects get re-hosted.
    let target = layout
        .worktrees
        .iter()
        .find(|listed| {
            same_worktree_path(environment, &listed.path, &worktree.path)
                && !same_worktree_path(environment, &listed.path, &primary.path)
        })
        .ok_or_else(|| {
            GitError::new("stale", "This worktree no longer exists. Refresh the list.")
        })?;
    let branch = target
        .branch
        .as_deref()
        .ok_or_else(|| GitError::new("stale", "The worktree is not on any branch."))?;
    let rooted = AgentProject {
        path: layout.root_path.clone(),
        ..lease.project.clone()
    };
    merge_into_primary(
        &rooted,
        primary.branch.as_deref(),
        &primary.head,
        &target.path,
        expected_head,
        branch,
        expected_base,
    )
}

/// Local paths only compare once canonicalized, which a missing folder cannot be: its parent can.
/// Erring towards a match only refuses the deletion.
fn lists_missing(environment: &AgentEnvironment, listed: &str, path: &str) -> bool {
    if listed == path || same_worktree_path(environment, listed, path) {
        return true;
    }
    let (listed, path) = (Path::new(listed), Path::new(path));
    listed.file_name() == path.file_name()
        && listed
            .parent()
            .zip(path.parent())
            .is_some_and(|(listed, path)| {
                same_worktree_path(
                    environment,
                    &listed.to_string_lossy(),
                    &path.to_string_lossy(),
                )
            })
}

#[cfg(test)]
#[path = "tasks_tests.rs"]
mod tests;
