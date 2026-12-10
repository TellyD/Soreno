use super::{
    execute, is_ancestor, list_rooted, plausible_worktree_alias, reference_oid,
    repository_identity, require_idle, validate_oid, validate_ref_name, worktree_layout, GitError,
    GitMutationResult, GitOperation,
};
use crate::agent_sessions::{
    same_agent_environment, same_worktree_path, validate_project_directory, AgentProject,
    AgentProjectWorktree, AgentSessions, GitOperationLease, SessionEnd, StoppedProjects,
    WorktreeDiscoveryFailure, HAS_AUTOMATION,
};

pub(super) struct WorktreeRemoval<'a> {
    lease: GitOperationLease<'a>,
    pub(super) rooted: AgentProject,
    pub(super) primary: Option<AgentProjectWorktree>,
    pub(super) target: AgentProjectWorktree,
    stopped: StoppedProjects,
}

pub(super) fn prepare_worktree_removal<'a>(
    sessions: &'a AgentSessions,
    source_project_id: &str,
    path: &str,
    expected_head: &str,
    expected_branch: Option<&str>,
) -> Result<WorktreeRemoval<'a>, GitError> {
    validate_oid(expected_head)?;
    if let Some(branch) = expected_branch {
        validate_ref_name(branch)?;
    }
    let lease = sessions
        .begin_git_operation(source_project_id)
        .map_err(|message| GitError::new("busy", message))?;
    require_idle()?;
    validate_project_directory(&lease.project.environment, path)
        .map_err(|message| GitError::new("invalidProject", message))?;
    let source_identity = repository_identity(&lease.project)
        .map_err(|_| {
            GitError::new(
                "unavailable",
                "Could not verify the source project's repository.",
            )
        })?
        .ok_or_else(|| {
            GitError::new(
                "unavailable",
                "The source project is no longer a Git repository.",
            )
        })?;
    let layout = worktree_layout(&lease.project)?;
    let source_common_dir = source_identity.1.clone();
    // Only projects of the source repository can own the target worktree; probing the
    // others (possibly over SSH or WSL) would only slow the confirmation down.
    let snapshot = sessions
        .worktree_groups_with(
            |project| {
                if project.id == lease.project.id {
                    return Ok(Some(source_identity.clone()));
                }
                if !same_agent_environment(&project.environment, &lease.project.environment) {
                    return Ok(None);
                }
                match repository_identity(project) {
                    Ok(Some(identity)) if identity.1 == source_common_dir => Ok(Some(identity)),
                    Ok(_) => Ok(None),
                    Err(())
                        if plausible_worktree_alias(
                            &lease.project.environment,
                            &project.path,
                            &layout,
                        ) =>
                    {
                        Err(WorktreeDiscoveryFailure::Unknown)
                    }
                    Err(()) => Ok(None),
                }
            },
            |project| super::super::discover_worktrees(project).map_err(|_| ()),
        )
        .map_err(|message| GitError::new("project", message))?;
    if !snapshot.complete {
        return Err(GitError::new(
            "worktreeAssociationUnknown",
            "Could not fully verify the projects associated with this repository.",
        ));
    }
    let group = snapshot
        .groups
        .into_iter()
        .find(|group| {
            group.repository_project_id == source_project_id
                || group.project_ids.iter().any(|id| id == source_project_id)
                || group.worktrees.iter().any(|worktree| {
                    same_worktree_path(&lease.project.environment, &worktree.path, path)
                })
        })
        .ok_or_else(|| {
            GitError::new(
                "stale",
                "This repository is no longer associated with the project. Refresh the list.",
            )
        })?;
    let primary = layout.primary.as_ref().and_then(|listed| {
        group
            .worktrees
            .iter()
            .find(|worktree| {
                same_worktree_path(&lease.project.environment, &worktree.path, &listed.path)
            })
            .cloned()
    });
    if layout.primary.is_some() && primary.is_none() {
        return Err(GitError::new(
            "malformed",
            "Git could not identify the primary worktree.",
        ));
    }
    if primary
        .as_ref()
        .is_some_and(|primary| same_worktree_path(&lease.project.environment, &primary.path, path))
    {
        return Err(GitError::new(
            "primaryWorktree",
            "The primary worktree cannot be deleted from Soreno.",
        ));
    }
    let target = group
        .worktrees
        .into_iter()
        .find(|worktree| same_worktree_path(&lease.project.environment, &worktree.path, path))
        .ok_or_else(|| {
            GitError::new("stale", "This worktree no longer exists. Refresh the list.")
        })?;
    if target.head != expected_head || target.branch.as_deref() != expected_branch {
        return Err(GitError::new(
            "stale",
            "The worktree has changed. Refresh the list before deleting it.",
        ));
    }
    let rooted = AgentProject {
        path: layout.root_path,
        ..lease.project.clone()
    };
    sessions
        .ensure_not_task_projects(&target.project_ids)
        .map_err(|message| GitError::new("taskWorktree", message))?;
    // Stopping afterwards could fail once the folder is gone, leaving an orphan project.
    let stopped = lease
        .stop_project_sessions(&target.project_ids)
        .map_err(|message| {
            let code = if message == HAS_AUTOMATION {
                "sessionHasAutomation"
            } else {
                "worktreeSessionsRunning"
            };
            GitError::new(code, format!("The worktree was not modified: {message}"))
        })?;
    Ok(WorktreeRemoval {
        lease,
        rooted,
        primary,
        target,
        stopped,
    })
}

pub(super) fn finish_worktree_removal(
    removal: WorktreeRemoval<'_>,
    path: &str,
    expected_branch_oid: &str,
    merged_into: Option<&str>,
    message: &str,
) -> Result<GitMutationResult, GitError> {
    let WorktreeRemoval {
        lease,
        rooted,
        target,
        stopped,
        ..
    } = removal;
    execute(
        &rooted,
        &["worktree", "remove", "--", &target.path],
        GitOperation::LocalMutation,
        None,
    )?;
    let warning = target.branch.as_deref().and_then(|branch| {
        delete_worktree_branch(&rooted, branch, expected_branch_oid, merged_into)
    });
    let end = merged_into.map_or(SessionEnd::Worktree, SessionEnd::Merged);
    lease.delete_projects(stopped, end).map_err(|message| {
        GitError::new(
            "registrationFailed",
            format!("The worktree was deleted, but removing it from Soreno failed: {message}"),
        )
        .with_path(path)
    })?;
    Ok(GitMutationResult {
        oid: None,
        message: message.into(),
        warning,
    })
}

pub(super) fn delete_worktree_branch(
    project: &AgentProject,
    branch: &str,
    expected_oid: &str,
    merged_into: Option<&str>,
) -> Option<String> {
    let reference = format!("refs/heads/{branch}");
    let refs = match list_rooted(project) {
        Ok(refs) => refs,
        Err(_) => {
            return Some(branch_retained_warning(
                branch,
                "its state could not be verified.",
            ));
        }
    };
    let Some(entry) = refs.iter().find(|entry| entry.reference == reference) else {
        return Some(format!(
            "The worktree was deleted, but the branch \"{branch}\" no longer exists; Soreno did not delete any reference."
        ));
    };
    if entry.symbolic {
        return Some(branch_retained_warning(
            branch,
            "the reference became symbolic.",
        ));
    }
    if entry.branch.oid != expected_oid {
        return Some(branch_retained_warning(
            branch,
            &format!(
                "the reference changed (expected OID {expected_oid}, current OID {}).",
                entry.branch.oid
            ),
        ));
    }
    match worktree_layout(project) {
        Ok(layout)
            if layout
                .worktrees
                .iter()
                .any(|worktree| worktree.branch.as_deref() == Some(branch)) =>
        {
            return Some(branch_retained_warning(
                branch,
                "it is used by another worktree.",
            ));
        }
        Ok(_) => {}
        Err(_) => {
            return Some(branch_retained_warning(
                branch,
                "its other checkouts could not be verified.",
            ));
        }
    }
    if let Some(base) = merged_into {
        let integrated = reference_oid(project, &format!("refs/heads/{base}"))
            .and_then(|base_oid| is_ancestor(project, expected_oid, &base_oid));
        match integrated {
            Ok(true) => {}
            Ok(false) => {
                return Some(branch_retained_warning(
                    branch,
                    &format!("it is not integrated into \"{base}\"."),
                ));
            }
            Err(_) => {
                return Some(branch_retained_warning(
                    branch,
                    &format!("its integration into \"{base}\" could not be verified."),
                ));
            }
        }
    }
    execute(
        project,
        &["update-ref", "--no-deref", "-d", &reference, expected_oid],
        GitOperation::LocalMutation,
        None,
    )
    .err()
    .map(|_| {
        branch_retained_warning(
            branch,
            "the conditional deletion was refused; the reference changed, disappeared or became symbolic.",
        )
    })
}

// shortcut: retained-branch warnings are shown raw, so in English in a French UI; code them like errors if these races show up.
fn branch_retained_warning(branch: &str, reason: &str) -> String {
    format!("The worktree was deleted, but the branch \"{branch}\" remains: {reason}")
}

pub(crate) fn remove_worktree(
    sessions: &AgentSessions,
    source_project_id: &str,
    path: String,
    expected_head: String,
    expected_branch: Option<String>,
) -> Result<GitMutationResult, GitError> {
    let removal = prepare_worktree_removal(
        sessions,
        source_project_id,
        &path,
        &expected_head,
        expected_branch.as_deref(),
    )?;
    finish_worktree_removal(removal, &path, &expected_head, None, "Worktree deleted.")
}
