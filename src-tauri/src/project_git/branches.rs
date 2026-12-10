use super::{
    execute, mutations, oid_output, repository_state as repository, require_idle, setup,
    validate_oid, validate_ref_name, GitBranch, GitError, GitMutationResult, GitOperation,
    GitWorktree,
};
use crate::agent_sessions::{
    same_worktree_path, validate_project, validate_project_directory, AgentProject, AgentSessions,
};
use serde::Deserialize;

#[derive(Debug)]
struct BranchRef {
    branch: GitBranch,
    reference: String,
    symbolic: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitWorktreeRequest {
    pub id: String,
    pub name: String,
    pub parent_path: String,
    pub folder_name: String,
    pub branch: String,
    pub remote: bool,
    #[serde(default)]
    pub create_branch: bool,
    pub version: String,
}

pub(crate) fn branches(project: &AgentProject) -> Result<Vec<GitBranch>, GitError> {
    super::version(project)?;
    Ok(list_rooted(project)?
        .into_iter()
        .filter(|entry| !entry.symbolic)
        .map(|entry| entry.branch)
        .collect())
}

pub(crate) fn worktrees(project: &AgentProject) -> Result<Vec<GitWorktree>, GitError> {
    Ok(worktree_layout(project)?.worktrees)
}

pub(crate) fn create_worktree(
    sessions: &AgentSessions,
    source_project_id: &str,
    request: GitWorktreeRequest,
) -> Result<AgentProject, GitError> {
    setup::validate_folder_name(&request.folder_name)?;
    validate_ref_name(&request.branch)?;
    validate_oid(&request.version)?;
    let (lease, source) = sessions
        .begin_git_operation_for_new_project_from(&request.id, source_project_id)
        .map_err(|message| GitError::new("busy", message))?;
    require_idle()?;
    validate_project_directory(&source.environment, &request.parent_path)
        .map_err(|message| GitError::new("invalidProject", message))?;
    let snapshot = repository(&source)?;
    if snapshot.availability != "ready" {
        return Err(GitError::new(
            "unavailable",
            "This operation requires a Git repository with a working tree.",
        ));
    }
    if snapshot.version != request.version {
        return Err(GitError::new(
            "stale",
            "The Git state has changed. Refresh the panel before trying again.",
        ));
    }
    require_idle_snapshot(snapshot.operation.as_deref())?;
    let identity = snapshot
        .identity
        .ok_or_else(|| GitError::new("malformed", "Missing Git repository identity."))?;
    let path = setup::logical_destination(
        &source.environment,
        &request.parent_path,
        &request.folder_name,
    )?;
    let project = AgentProject {
        id: request.id,
        name: request.name,
        path: path.clone(),
        environment: source.environment.clone(),
        icon_data_url: source.icon_data_url.clone(),
        icon: source.icon.clone(),
        color: source.color.clone(),
    };
    validate_project(&project).map_err(|message| GitError::new("invalidProject", message))?;
    let native_destination = setup::native_destination(
        &project.environment,
        &request.parent_path,
        &request.folder_name,
    )?;
    let rooted = AgentProject {
        path: identity.root,
        ..source
    };
    let refs = list_rooted(&rooted)?;
    let may_create_branch = request.create_branch || request.remote;
    let mut owned_args = vec!["worktree".to_owned(), "add".to_owned()];
    if request.create_branch {
        if request.remote {
            return Err(GitError::new(
                "invalidRef",
                "A new worktree branch must be local.",
            ));
        }
        let reference = format!("refs/heads/{}", request.branch);
        if is_symbolic_ref(&rooted, &reference)?
            || refs.iter().any(|entry| entry.reference == reference)
        {
            return Err(GitError::new(
                "branchExists",
                "This local branch already exists.",
            ));
        }
        owned_args.extend(["-b".to_owned(), request.branch.clone(), path.clone()]);
    } else if request.remote {
        let reference = format!("refs/remotes/{}", request.branch);
        if !refs
            .iter()
            .any(|entry| entry.reference == reference && !entry.symbolic)
        {
            return Err(GitError::new(
                "missingBranch",
                "This remote branch no longer exists.",
            ));
        }
        let local = tracking_local_name(&request.branch)?;
        let local_reference = format!("refs/heads/{local}");
        if is_symbolic_ref(&rooted, &local_reference)?
            || refs.iter().any(|entry| entry.reference == local_reference)
        {
            return Err(GitError::new(
                "branchExists",
                "The local tracking branch already exists.",
            ));
        }
        owned_args.extend([
            "--track".to_owned(),
            "-b".to_owned(),
            local.to_owned(),
            path.clone(),
            reference,
        ]);
    } else {
        let reference = format!("refs/heads/{}", request.branch);
        if !refs
            .iter()
            .any(|entry| entry.reference == reference && !entry.symbolic)
        {
            return Err(GitError::new(
                "missingBranch",
                "This local branch no longer exists.",
            ));
        }
        owned_args.extend([path.clone(), request.branch.clone()]);
    }
    let args = owned_args.iter().map(String::as_str).collect::<Vec<_>>();
    setup::create_destination(&project, native_destination.as_deref())
        .map_err(|error| error.with_path(&path))?;
    if let Err(mut error) = execute(&rooted, &args, GitOperation::LocalMutation, None) {
        setup::remove_empty_destination(&project, native_destination.as_deref());
        if may_create_branch {
            error.message.push_str(
                " The local branch may remain. Refresh the panel, then try again from that branch.",
            );
        }
        return Err(error.with_path(&path));
    }
    lease.insert_project(project.clone()).map_err(|message| {
        GitError::new(
            "registrationFailed",
            format!("The worktree was created, but registering it failed: {message}"),
        )
        .with_path(&path)
    })?;
    Ok(project)
}

pub(crate) fn merge_worktree(
    sessions: &AgentSessions,
    source_project_id: &str,
    path: String,
    expected_head: String,
    expected_branch: String,
    expected_base: String,
) -> Result<GitMutationResult, GitError> {
    validate_ref_name(&expected_base)?;
    let removal = prepare_worktree_removal(
        sessions,
        source_project_id,
        &path,
        &expected_head,
        Some(&expected_branch),
    )?;
    let base = expected_base;
    let primary = removal.primary.as_ref().ok_or_else(missing_primary)?;
    let merged = merge_into_primary(
        &removal.rooted,
        primary.branch.as_deref(),
        &primary.head,
        &removal.target.path,
        &expected_head,
        &expected_branch,
        &base,
    )?;
    finish_worktree_removal(
        removal,
        &path,
        merged.as_deref().unwrap_or(&expected_head),
        Some(&base),
        "Worktree merged and removed.",
    )
    .map_err(|mut error| {
            if merged.is_some() && error.code != "registrationFailed" {
                error.message = format!(
                    "\"{expected_branch}\" was merged into \"{base}\", but the worktree was not removed: {}",
                    error.message
                );
            }
            error
        })
}

fn repository_identity(project: &AgentProject) -> Result<Option<(String, String)>, ()> {
    let repository = super::discover_repository(project).map_err(|_| ())?;
    if repository.availability != "ready" && repository.availability != "bare" {
        return Ok(None);
    }
    repository
        .identity
        .map(|identity| Some((identity.root, identity.common_dir)))
        .ok_or(())
}

fn reference_oid(project: &AgentProject, reference: &str) -> Result<String, GitError> {
    let output = execute(
        project,
        &["rev-parse", "--verify", &format!("{reference}^{{commit}}")],
        GitOperation::Read,
        None,
    )?;
    oid_output(&output.stdout, "Git reference")
}

fn commit_parents(project: &AgentProject, commit: &str) -> Result<Vec<String>, GitError> {
    let output = execute(
        project,
        &["show", "--no-show-signature", "-s", "--format=%P", commit],
        GitOperation::Read,
        None,
    )?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| GitError::new("malformed", "Git parents are not UTF-8."))?;
    text.split_whitespace()
        .map(|oid| {
            validate_oid(oid)?;
            Ok(oid.to_owned())
        })
        .collect()
}

pub(super) fn is_ancestor(
    project: &AgentProject,
    ancestor: &str,
    descendant: &str,
) -> Result<bool, GitError> {
    match execute(
        project,
        &["merge-base", "--is-ancestor", ancestor, descendant],
        GitOperation::Read,
        None,
    ) {
        Ok(_) => Ok(true),
        Err(error) if error.code == "failed" => Ok(false),
        Err(error) => Err(error),
    }
}

pub(crate) fn create_branch(
    sessions: &AgentSessions,
    project_id: &str,
    name: String,
    version: &str,
) -> Result<GitMutationResult, GitError> {
    validate_ref_name(&name)?;
    mutations::with_mutation(sessions, project_id, version, move |project, snapshot| {
        require_idle_snapshot(snapshot.operation.as_deref())?;
        let oid = snapshot.head.clone().ok_or_else(|| {
            GitError::new("unborn", "Create a first commit before creating a branch.")
        })?;
        if list_rooted(project)?
            .iter()
            .any(|entry| entry.reference == format!("refs/heads/{name}"))
        {
            return Err(GitError::new(
                "branchExists",
                "This local branch already exists.",
            ));
        }
        execute(
            project,
            &["branch", &name, "HEAD"],
            GitOperation::LocalMutation,
            None,
        )?;
        Ok(result("Branch created.", Some(oid)))
    })
}

pub(crate) fn remove_branch(
    sessions: &AgentSessions,
    project_id: &str,
    name: String,
    expected_oid: &str,
    version: &str,
) -> Result<GitMutationResult, GitError> {
    validate_ref_name(&name)?;
    validate_oid(expected_oid)?;
    mutations::with_mutation(sessions, project_id, version, move |project, snapshot| {
        require_idle_snapshot(snapshot.operation.as_deref())?;
        let reference = format!("refs/heads/{name}");
        let branch = list_rooted(project)?
            .into_iter()
            .find(|entry| entry.reference == reference && !entry.symbolic)
            .ok_or_else(|| {
                GitError::new(
                    "missingBranch",
                    "This local branch no longer exists. Refresh the list.",
                )
            })?;
        if branch.branch.current {
            return Err(GitError::new(
                "currentBranch",
                "The current branch cannot be deleted.",
            ));
        }
        if branch.branch.oid != expected_oid {
            return Err(GitError::new(
                "stale",
                "The branch has changed. Refresh the list before deleting it.",
            ));
        }
        if let Err(error) = execute(
            project,
            &["branch", "-d", "--", &name],
            GitOperation::LocalMutation,
            None,
        ) {
            // Git refuses before touching the ref; the read-back proves nothing changed.
            let refused_unmerged = error.code == "failed"
                && error.message.contains("not fully merged")
                && list_rooted(project).is_ok_and(|refs| {
                    refs.iter().any(|entry| {
                        entry.reference == reference && entry.branch.oid == expected_oid
                    })
                });
            return Err(if refused_unmerged {
                GitError::new(
                    "notMerged",
                    "Git refuses to delete a branch whose commits are not merged.",
                )
            } else {
                error
            });
        }
        Ok(result("Branch deleted.", None))
    })
}

pub(crate) fn switch_branch(
    sessions: &AgentSessions,
    project_id: &str,
    name: String,
    remote: bool,
    version: &str,
) -> Result<GitMutationResult, GitError> {
    validate_ref_name(&name)?;
    mutations::with_branch_switch_mutation(
        sessions,
        project_id,
        version,
        move |project, snapshot| {
            require_idle_snapshot(snapshot.operation.as_deref())?;
            // Without --force/--merge, Git itself refuses to overwrite local changes.
            // shortcut: over SSH, a refusal listing more than ~64 KiB of paths exceeds the relay's stderr cap and locks mutations until restart; keep bounded SSH stderr if large conflicting switches are reported.
            let switched = if remote {
                let refs = list_rooted(project)?;
                let reference = format!("refs/remotes/{name}");
                if !refs
                    .iter()
                    .any(|entry| entry.reference == reference && !entry.symbolic)
                {
                    return Err(GitError::new(
                        "missingBranch",
                        "This remote branch no longer exists.",
                    ));
                }
                let local = tracking_local_name(&name)?;
                if refs
                    .iter()
                    .any(|entry| entry.reference == format!("refs/heads/{local}"))
                {
                    return Err(GitError::new(
                        "branchExists",
                        "The local tracking branch already exists.",
                    ));
                }
                execute(
                    project,
                    &[
                        "switch",
                        "--no-overwrite-ignore",
                        "--track",
                        "-c",
                        local,
                        &reference,
                    ],
                    GitOperation::LocalMutation,
                    None,
                )
            } else {
                // Git validates the ref and natively refuses a branch already checked out
                // in another worktree, without a redundant preliminary read.
                execute(
                    project,
                    &["switch", "--no-overwrite-ignore", "--no-guess", &name],
                    GitOperation::LocalMutation,
                    None,
                )
            };
            if let Err(error) = switched {
                return Err(
                    if error.code == "failed"
                        && [
                            "would be overwritten by checkout",
                            "would be removed by checkout",
                            "would lose untracked files",
                        ]
                        .iter()
                        .any(|phrase| error.message.contains(phrase))
                    {
                        GitError::new(
                            "switchDirty",
                            "Local changes would be overwritten by switching branches.",
                        )
                    } else {
                        error
                    },
                );
            }
            Ok(result("Active branch switched.", None))
        },
    )
}

fn is_symbolic_ref(project: &AgentProject, reference: &str) -> Result<bool, GitError> {
    match execute(
        project,
        &["symbolic-ref", "--quiet", reference],
        GitOperation::Read,
        None,
    ) {
        Ok(_) => Ok(true),
        Err(error) if error.code == "failed" => Ok(false),
        Err(error) => Err(error),
    }
}

fn tracking_local_name(remote_branch: &str) -> Result<&str, GitError> {
    let local = remote_branch
        .split_once('/')
        .map(|(_, local)| local)
        .filter(|local| !local.is_empty())
        .ok_or_else(|| GitError::new("invalidRef", "Invalid remote branch."))?;
    validate_ref_name(local)?;
    Ok(local)
}

fn list_rooted(project: &AgentProject) -> Result<Vec<BranchRef>, GitError> {
    let output = execute(
        project,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(HEAD)%00%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
        GitOperation::Read,
        None,
    )?;
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| GitError::new("malformed", "Branch list is not UTF-8."))?;
    let mut result = Vec::new();
    for line in text.lines().filter(|line| !line.is_empty()) {
        let fields = line.split('\0').collect::<Vec<_>>();
        if fields.len() != 5 {
            return Err(GitError::new(
                "malformed",
                "Git returned an invalid branch list.",
            ));
        }
        let (name, remote) = if let Some(name) = fields[0].strip_prefix("refs/heads/") {
            (name, false)
        } else if let Some(name) = fields[0].strip_prefix("refs/remotes/") {
            (name, true)
        } else {
            return Err(GitError::new("malformed", "Invalid branch reference."));
        };
        validate_ref_name(name)?;
        let symbolic = !fields[4].is_empty();
        if remote && symbolic {
            continue;
        }
        validate_oid(fields[1])?;
        let upstream = (!fields[2].is_empty()).then(|| fields[2].to_owned());
        if let Some(upstream) = &upstream {
            validate_ref_name(upstream)?;
        }
        result.push(BranchRef {
            branch: GitBranch {
                name: name.into(),
                oid: fields[1].into(),
                remote,
                current: !remote && fields[3] == "*",
                upstream,
            },
            reference: fields[0].into(),
            symbolic,
        });
    }
    Ok(result)
}

fn require_idle_snapshot(operation: Option<&str>) -> Result<(), GitError> {
    if operation.is_some() {
        return Err(GitError::new(
            "operation",
            "Finish or abort the ongoing Git operation before changing branches.",
        ));
    }
    Ok(())
}

fn result(message: &str, oid: Option<String>) -> GitMutationResult {
    GitMutationResult {
        oid,
        message: message.into(),
        warning: None,
    }
}

#[path = "branches/tasks.rs"]
mod tasks;
#[path = "branches/worktree_layout.rs"]
mod worktree_layout;
pub(crate) use tasks::{create_task, delete_task, merge_task_member, task_finish_status};
#[cfg(test)]
use worktree_layout::{parse_worktree_layout, require_worktree_list_version};
use worktree_layout::{plausible_worktree_alias, worktree_layout};
#[path = "branches/merge.rs"]
mod merge;
use merge::{merge_into_primary, missing_primary};
#[path = "branches/worktree_removal.rs"]
mod worktree_removal;
pub(crate) use worktree_removal::remove_worktree;
use worktree_removal::{delete_worktree_branch, finish_worktree_removal, prepare_worktree_removal};

#[cfg(test)]
#[path = "branches_tests.rs"]
mod tests;
