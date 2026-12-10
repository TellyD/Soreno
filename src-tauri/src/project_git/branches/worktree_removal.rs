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
                "Impossible de vérifier le dépôt du projet source.",
            )
        })?
        .ok_or_else(|| GitError::new("unavailable", "Le projet source n’est plus un dépôt Git."))?;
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
            "Impossible de vérifier complètement les projets associés à ce dépôt.",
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
                "Ce dépôt n’est plus associé au projet. Actualisez la liste.",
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
            "Git n’a pas permis d’identifier le worktree principal.",
        ));
    }
    if primary
        .as_ref()
        .is_some_and(|primary| same_worktree_path(&lease.project.environment, &primary.path, path))
    {
        return Err(GitError::new(
            "primaryWorktree",
            "Le worktree principal ne peut pas être supprimé depuis Soreno.",
        ));
    }
    let target = group
        .worktrees
        .into_iter()
        .find(|worktree| same_worktree_path(&lease.project.environment, &worktree.path, path))
        .ok_or_else(|| GitError::new("stale", "Ce worktree n’existe plus. Actualisez la liste."))?;
    if target.head != expected_head || target.branch.as_deref() != expected_branch {
        return Err(GitError::new(
            "stale",
            "Le worktree a changé. Actualisez la liste avant de le supprimer.",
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
            GitError::new(code, format!("Le worktree n’a pas été modifié : {message}"))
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
            format!("Le worktree a été supprimé, mais son retrait de Soreno a échoué : {message}"),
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
                "son état n’a pas pu être vérifié.",
            ));
        }
    };
    let Some(entry) = refs.iter().find(|entry| entry.reference == reference) else {
        return Some(format!(
            "Le worktree a été supprimé, mais la branche « {branch} » n’existe plus ; Soreno n’a supprimé aucune référence."
        ));
    };
    if entry.symbolic {
        return Some(branch_retained_warning(
            branch,
            "la référence est devenue symbolique.",
        ));
    }
    if entry.branch.oid != expected_oid {
        return Some(branch_retained_warning(
            branch,
            &format!(
                "la référence a changé (OID attendu {expected_oid}, OID actuel {}).",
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
                "elle est utilisée par un autre worktree.",
            ));
        }
        Ok(_) => {}
        Err(_) => {
            return Some(branch_retained_warning(
                branch,
                "ses autres checkouts n’ont pas pu être vérifiés.",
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
                    &format!("elle n’est pas intégrée dans « {base} »."),
                ));
            }
            Err(_) => {
                return Some(branch_retained_warning(
                    branch,
                    &format!("son intégration dans « {base} » n’a pas pu être vérifiée."),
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
            "la suppression conditionnelle a été refusée ; la référence a changé, disparu ou est devenue symbolique.",
        )
    })
}

fn branch_retained_warning(branch: &str, reason: &str) -> String {
    format!("Le worktree a été supprimé, mais la branche « {branch} » subsiste : {reason}")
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
    finish_worktree_removal(removal, &path, &expected_head, None, "Worktree supprimé.")
}
