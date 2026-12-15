use super::*;
use crate::agent_sessions::{tests::unique_temp_path, AgentProjectGroupInput};
use crate::project_git::test_fixtures::{git_with_config_identity, local_project};
use std::path::PathBuf;

struct Fixture {
    root: PathBuf,
    sessions: AgentSessions,
}

impl Fixture {
    /// A group of two local repositories, `Api` and `Web`, each with one commit.
    fn new() -> Self {
        let root = unique_temp_path("soreno-tasks");
        std::fs::create_dir_all(root.join("tasks")).unwrap();
        // Git reports worktrees by real path; macOS temp_dir() goes through the /var symlink.
        let root = std::fs::canonicalize(root).unwrap();
        let fixture = Self {
            sessions: AgentSessions::open(&root.join("app-data")).unwrap(),
            root,
        };
        for (id, name) in [("api", "Api"), ("web", "Web")] {
            let repository = fixture.repository(id);
            std::fs::create_dir_all(&repository).unwrap();
            fixture.git(id, &["init", "-q"]);
            std::fs::write(repository.join("tracked"), "base\n").unwrap();
            fixture.git(id, &["add", "tracked"]);
            fixture.git(id, &["commit", "-qm", "initial"]);
            fixture
                .sessions
                .save_project(local_project(id, name, &repository))
                .unwrap();
        }
        fixture
            .sessions
            .save_group(AgentProjectGroupInput {
                id: "group".into(),
                name: "Group".into(),
                project_ids: vec!["api".into(), "web".into()],
                color: None,
            })
            .unwrap();
        fixture
    }

    fn repository(&self, id: &str) -> PathBuf {
        self.root.join("repositories").join(id)
    }

    fn git(&self, id: &str, args: &[&str]) -> String {
        git_with_config_identity(&self.root, &self.repository(id), args)
    }

    fn create(&self, id: &str, branch: &str) -> Result<AgentTask, String> {
        create_task(
            &self.sessions,
            AgentTaskInput {
                id: id.into(),
                group_id: "group".into(),
                branch: branch.into(),
                parent_path: self.root.join("tasks").to_string_lossy().into(),
                folder_name: id.into(),
                source_project_ids: vec!["web".into(), "api".into()],
                excluded_services: Vec::new(),
            },
        )
    }

    fn folder(&self, id: &str) -> PathBuf {
        self.root.join("tasks").join(id)
    }

    fn project_ids(&self) -> Vec<String> {
        let mut ids = self
            .sessions
            .workspace()
            .unwrap()
            .projects
            .into_iter()
            .map(|project| project.id)
            .collect::<Vec<_>>();
        ids.sort();
        ids
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.sessions.shutdown();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn creates_worktrees_on_a_new_branch_with_free_port_offsets_then_deletes_them() {
    let fixture = Fixture::new();
    let task = fixture.create("one", "feat/one").unwrap();

    assert_eq!(task.project_id, "task-one");
    assert_eq!(task.port_offset, 100);
    // Group order, not pick order.
    assert_eq!(
        task.members
            .iter()
            .map(|member| member.source_project_id.as_str())
            .collect::<Vec<_>>(),
        ["api", "web"]
    );
    for id in ["api", "web"] {
        let worktree = fixture.folder("one").join(id);
        assert_eq!(
            git_with_config_identity(&fixture.root, &worktree, &["branch", "--show-current"]),
            "feat/one"
        );
    }
    let projects = fixture.sessions.workspace().unwrap().projects;
    let api = projects
        .iter()
        .find(|project| project.id == task.members[0].worktree_project_id)
        .unwrap();
    assert_eq!(api.name, "Api · feat/one");
    assert_eq!(
        api.path,
        fixture.folder("one").join("api").to_string_lossy()
    );

    assert_eq!(fixture.create("two", "feat/two").unwrap().port_offset, 200);
    assert!(fixture
        .sessions
        .delete_project(&task.members[0].worktree_project_id)
        .is_err());
    assert!(fixture.sessions.delete_project("task-one").is_err());

    let deletion = delete_task(&fixture.sessions, "one", true, None).unwrap();
    assert_eq!(deletion.warnings, Vec::<String>::new());
    assert!(!fixture.folder("one").exists());
    assert!(fixture
        .git("api", &["branch", "--list", "feat/one"])
        .is_empty());
    assert!(!fixture
        .project_ids()
        .iter()
        .any(|id| id.starts_with("task-one")));
    // The freed offset is the smallest one again.
    assert_eq!(
        fixture.create("three", "feat/three").unwrap().port_offset,
        100
    );
}

#[test]
fn rolls_back_only_what_the_run_created_when_a_later_repository_fails() {
    let fixture = Fixture::new();
    let projects = fixture.project_ids();
    // Checked out in Web's main worktree: Git refuses a second checkout there.
    fixture.git("web", &["switch", "-q", "-c", "feat/busy"]);

    let error = fixture.create("one", "feat/busy").unwrap_err();
    assert!(error.contains("Web"), "{error}");
    assert!(!fixture.folder("one").exists());
    assert!(fixture
        .git("api", &["branch", "--list", "feat/busy"])
        .is_empty());
    assert_eq!(fixture.git("api", &["worktree", "list"]).lines().count(), 1);
    assert_eq!(fixture.project_ids(), projects);
    assert!(fixture.sessions.workspace().unwrap().tasks.is_empty());

    fixture.git("api", &["branch", "feat/busy"]);
    let kept = fixture.git("api", &["rev-parse", "feat/busy"]);
    assert!(fixture.create("two", "feat/busy").is_err());
    assert_eq!(fixture.git("api", &["rev-parse", "feat/busy"]), kept);
    assert!(!fixture.folder("two").exists());
    assert_eq!(fixture.project_ids(), projects);
}

#[test]
fn keeps_the_git_code_of_an_invalid_branch() {
    let fixture = Fixture::new();
    let error = fixture.create("one", "feature test").unwrap_err();
    assert!(error.starts_with("[Git/invalidRef] "), "{error}");
    assert!(!fixture.folder("one").exists());
}

#[test]
fn refuses_a_project_registered_in_a_repository_subfolder_before_creating_anything() {
    let fixture = Fixture::new();
    let nested = fixture.repository("web").join("app");
    std::fs::create_dir_all(&nested).unwrap();
    fixture
        .sessions
        .save_project(local_project("web", "Web", &nested))
        .unwrap();
    let projects = fixture.project_ids();

    let error = fixture.create("one", "feat/one").unwrap_err();
    assert_eq!(error, "[Git/taskNestedProject] Web");
    assert!(!fixture.folder("one").exists());
    for id in ["api", "web"] {
        assert!(fixture
            .git(id, &["branch", "--list", "feat/one"])
            .is_empty());
        assert_eq!(fixture.git(id, &["worktree", "list"]).lines().count(), 1);
    }
    assert_eq!(fixture.project_ids(), projects);
    assert!(fixture.sessions.workspace().unwrap().tasks.is_empty());
}

#[test]
fn refuses_to_delete_a_task_with_a_dirty_worktree_without_touching_the_others() {
    let fixture = Fixture::new();
    fixture.create("one", "feat/one").unwrap();
    let dirty = fixture.folder("one").join("web").join("draft");
    std::fs::write(&dirty, "unsaved\n").unwrap();
    let projects = fixture.project_ids();

    let error = delete_task(&fixture.sessions, "one", true, None).unwrap_err();
    assert_eq!(error, "[Git/taskWorktreeDirty] Web");
    assert!(fixture.folder("one").join("api").join("tracked").exists());
    assert!(dirty.exists());
    assert_eq!(fixture.project_ids(), projects);
    assert_eq!(fixture.sessions.workspace().unwrap().tasks.len(), 1);
    assert_eq!(
        fixture.git(
            "api",
            &["branch", "--list", "--format=%(refname:short)", "feat/one"]
        ),
        "feat/one"
    );

    std::fs::remove_file(&dirty).unwrap();
    delete_task(&fixture.sessions, "one", false, None).unwrap();
    assert!(!fixture.folder("one").exists());
    // Kept on request.
    assert_eq!(
        fixture.git(
            "api",
            &["branch", "--list", "--format=%(refname:short)", "feat/one"]
        ),
        "feat/one"
    );
}

#[test]
fn deleting_branches_never_touches_a_branch_the_worktree_switched_to() {
    let fixture = Fixture::new();
    fixture.create("one", "feat/one").unwrap();
    let web = fixture.folder("one").join("web");
    git_with_config_identity(&fixture.root, &web, &["switch", "-q", "-c", "release"]);

    let deletion = delete_task(&fixture.sessions, "one", true, None).unwrap();
    assert_eq!(deletion.warnings.len(), 1, "{:?}", deletion.warnings);
    assert!(deletion.warnings[0].contains("Web"));
    for branch in ["feat/one", "release"] {
        assert_eq!(
            fixture.git(
                "web",
                &["branch", "--list", "--format=%(refname:short)", branch]
            ),
            branch
        );
    }
    assert!(fixture
        .git("api", &["branch", "--list", "feat/one"])
        .is_empty());
}

#[test]
fn deletes_a_task_whose_worktree_was_removed_outside_soreno() {
    let fixture = Fixture::new();
    fixture.create("one", "feat/one").unwrap();
    let web = fixture.folder("one").join("web");
    fixture.git("web", &["worktree", "remove", "--", web.to_str().unwrap()]);

    let deletion = delete_task(&fixture.sessions, "one", true, None).unwrap();
    assert_eq!(deletion.warnings.len(), 1, "{:?}", deletion.warnings);
    assert!(
        deletion.warnings[0].starts_with("Web: branch \"feat/one\" kept"),
        "{:?}",
        deletion.warnings
    );
    assert!(!fixture.folder("one").exists());
    assert!(!fixture
        .project_ids()
        .iter()
        .any(|id| id.starts_with("task-one")));
    assert!(fixture.sessions.workspace().unwrap().tasks.is_empty());
    assert!(fixture
        .git("api", &["branch", "--list", "feat/one"])
        .is_empty());
    assert!(!fixture
        .git("web", &["branch", "--list", "feat/one"])
        .is_empty());
    for id in ["api", "web"] {
        assert_eq!(fixture.git(id, &["worktree", "list"]).lines().count(), 1);
    }
}

#[test]
fn refuses_to_delete_a_task_whose_missing_worktree_is_still_registered() {
    let fixture = Fixture::new();
    fixture.create("one", "feat/one").unwrap();
    std::fs::remove_dir_all(fixture.folder("one").join("web")).unwrap();
    let projects = fixture.project_ids();

    let error = delete_task(&fixture.sessions, "one", true, None).unwrap_err();
    assert!(error.starts_with("Web: "), "{error}");
    assert!(error.contains("git worktree prune"), "{error}");
    assert!(fixture.folder("one").join("api").join("tracked").exists());
    assert_eq!(fixture.project_ids(), projects);

    fixture.git("web", &["worktree", "prune"]);
    delete_task(&fixture.sessions, "one", true, None).unwrap();
    assert!(!fixture.folder("one").exists());
}

#[test]
fn refuses_to_delete_a_member_replaced_by_another_repository_worktree() {
    let fixture = Fixture::new();
    fixture.create("one", "feat/one").unwrap();
    let web = fixture.folder("one").join("web");
    // Not pruned: Web still lists this path, now held by another repository.
    std::fs::remove_dir_all(&web).unwrap();
    let other = fixture.repository("other");
    std::fs::create_dir_all(&other).unwrap();
    fixture.git("other", &["init", "-q"]);
    fixture.git("other", &["commit", "-q", "--allow-empty", "-m", "other"]);
    fixture.git(
        "other",
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "feat/one",
            web.to_str().unwrap(),
        ],
    );
    let other_head = fixture.git("other", &["rev-parse", "feat/one"]);
    let projects = fixture.project_ids();

    let error = delete_task(&fixture.sessions, "one", true, None).unwrap_err();
    assert!(error.starts_with("Web: "), "{error}");
    assert!(web.join(".git").exists());
    assert_eq!(fixture.git("other", &["rev-parse", "feat/one"]), other_head);
    assert!(fixture.folder("one").join("api").join("tracked").exists());
    assert!(!fixture
        .git("api", &["branch", "--list", "feat/one"])
        .is_empty());
    assert_eq!(fixture.project_ids(), projects);
}

#[test]
fn keeps_the_worktree_and_branch_of_a_member_whose_source_is_no_longer_registered() {
    for removed_outside in [false, true] {
        let fixture = Fixture::new();
        fixture.create("one", "feat/one").unwrap();
        fixture
            .sessions
            .save_group(AgentProjectGroupInput {
                id: "group".into(),
                name: "Group".into(),
                project_ids: vec!["api".into()],
                color: None,
            })
            .unwrap();
        fixture.sessions.delete_project("web").unwrap();
        let web = fixture.folder("one").join("web");
        if removed_outside {
            std::fs::remove_dir_all(&web).unwrap();
        } else {
            // Dirty: nothing is removed there, so it must not refuse the deletion.
            std::fs::write(web.join("draft"), "unsaved\n").unwrap();
        }

        let deletion = delete_task(&fixture.sessions, "one", true, None).unwrap();
        let kept = deletion
            .warnings
            .iter()
            .filter(|warning| warning.contains("branch \"feat/one\" kept"))
            .count();
        assert_eq!(kept, 1, "{:?}", deletion.warnings);
        assert_eq!(web.join("draft").exists(), !removed_outside);
        assert_eq!(fixture.git("web", &["worktree", "list"]).lines().count(), 2);
        assert!(!fixture
            .git("web", &["branch", "--list", "feat/one"])
            .is_empty());
        assert!(!fixture
            .project_ids()
            .iter()
            .any(|id| id.starts_with("task-one")));
        assert!(fixture.sessions.workspace().unwrap().tasks.is_empty());
        assert!(fixture
            .git("api", &["branch", "--list", "feat/one"])
            .is_empty());
    }
}

#[test]
fn rollback_keeps_a_created_branch_another_worktree_checked_out_meanwhile() {
    let fixture = Fixture::new();
    let task = fixture.create("one", "feat/one").unwrap();
    let projects = fixture.sessions.workspace().unwrap().projects;
    let project = |id: &str| projects.iter().find(|p| p.id == id).unwrap().clone();
    let api = &task.members[0];
    let worktree = fixture.folder("one").join("api");
    let oid = git_with_config_identity(&fixture.root, &worktree, &["rev-parse", "HEAD"]);
    // Another process moves the branch to the main worktree before rollback runs.
    git_with_config_identity(&fixture.root, &worktree, &["switch", "-q", "--detach"]);
    fixture.git("api", &["switch", "-q", "feat/one"]);

    let problems = roll_back(
        &[CreatedWorktree {
            source_name: "Api".into(),
            rooted: project(&api.source_project_id),
            project: project(&api.worktree_project_id),
            created_branch: Some(oid),
        }],
        "feat/one",
    );
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(!worktree.exists());
    assert_eq!(
        fixture.git("api", &["branch", "--show-current"]),
        "feat/one"
    );
}

#[cfg(unix)]
#[test]
fn a_failing_checkout_hook_unregisters_the_worktree_and_keeps_the_branch() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new();
    let projects = fixture.project_ids();
    let hook = fixture.repository("web").join(".git/hooks/post-checkout");
    std::fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();

    let error = fixture.create("one", "feat/hook").unwrap_err();
    assert!(error.contains("Web"), "{error}");
    assert!(!error.contains("kept"), "{error}");
    assert!(!fixture.folder("one").exists());
    assert_eq!(fixture.git("web", &["worktree", "list"]).lines().count(), 1);
    // The add created it, but failed: it may be another process's, so it stays.
    assert_eq!(
        fixture.git(
            "web",
            &["branch", "--list", "--format=%(refname:short)", "feat/hook"]
        ),
        "feat/hook"
    );
    // Api's add succeeded: its branch is this call's and goes.
    assert!(fixture
        .git("api", &["branch", "--list", "feat/hook"])
        .is_empty());
    assert_eq!(fixture.project_ids(), projects);
}

#[test]
fn task_projects_cannot_join_or_leave_with_a_group() {
    let fixture = Fixture::new();
    let task = fixture.create("one", "feat/one").unwrap();
    let worktree = task.members[0].worktree_project_id.clone();
    let error = fixture
        .sessions
        .save_group(AgentProjectGroupInput {
            id: "other".into(),
            name: "Other".into(),
            project_ids: vec![worktree],
            color: None,
        })
        .unwrap_err();
    assert!(error.contains("feat/one"), "{error}");
    assert!(fixture
        .sessions
        .save_group(AgentProjectGroupInput {
            id: "other".into(),
            name: "Other".into(),
            project_ids: vec!["task-one".into()],
            color: None,
        })
        .unwrap_err()
        .contains("feat/one"));
}

impl Fixture {
    fn commit(&self, path: &std::path::Path, file: &str) -> String {
        std::fs::write(path.join(file), format!("{file}\n")).unwrap();
        git_with_config_identity(&self.root, path, &["add", file]);
        git_with_config_identity(&self.root, path, &["commit", "-qm", file]);
        git_with_config_identity(&self.root, path, &["rev-parse", "HEAD"])
    }

    fn merge(
        &self,
        task: &AgentTask,
        member: usize,
        head: &str,
    ) -> Result<Option<String>, GitError> {
        let base = self.git(
            &task.members[member].source_project_id,
            &["branch", "--show-current"],
        );
        merge_task_member(
            &self.sessions,
            &task.id,
            &task.members[member].worktree_project_id,
            head,
            &base,
        )
    }
}

#[test]
fn finish_status_reports_commits_ahead_and_uncommitted_changes_per_member() {
    let fixture = Fixture::new();
    let task = fixture.create("one", "feat/one").unwrap();
    let api = fixture.folder("one").join("api");
    fixture.commit(&api, "first");
    let head = fixture.commit(&api, "second");
    let web = fixture.folder("one").join("web");
    std::fs::write(web.join("tracked"), "edited\n").unwrap();
    std::fs::write(web.join("draft"), "new\n").unwrap();

    let status = task_finish_status(&fixture.sessions, "one").unwrap();
    let base = fixture.git("api", &["branch", "--show-current"]);
    assert_eq!(
        status[0],
        AgentTaskMemberStatus {
            worktree_project_id: task.members[0].worktree_project_id.clone(),
            source_project_id: "api".into(),
            branch: Some("feat/one".into()),
            head: Some(head),
            base: Some(base.clone()),
            ahead: 2,
            changes: 0,
            operation: None,
        }
    );
    assert_eq!(status[1].source_project_id, "web");
    assert_eq!(status[1].base, Some(base));
    assert_eq!((status[1].ahead, status[1].changes), (0, 2));
}

#[test]
fn finish_status_reports_an_unborn_base_branch_as_unknown() {
    let fixture = Fixture::new();
    fixture.create("one", "feat/one").unwrap();
    fixture.commit(&fixture.folder("one").join("api"), "feature");
    fixture.git("api", &["switch", "-q", "--orphan", "fresh"]);

    let status = task_finish_status(&fixture.sessions, "one").unwrap();
    assert_eq!((status[0].base.as_deref(), status[0].ahead), (None, 0));
    assert!(status[1].base.is_some());
}

#[test]
fn deleting_with_expected_heads_refuses_a_task_that_moved_since() {
    let fixture = Fixture::new();
    let task = fixture.create("one", "feat/one").unwrap();
    let api = fixture.folder("one").join("api");
    let web = fixture.folder("one").join("web");
    let head = |path: &std::path::Path| {
        Some(git_with_config_identity(
            &fixture.root,
            path,
            &["rev-parse", "HEAD"],
        ))
    };
    let mut expected = std::collections::HashMap::from([
        (task.members[0].worktree_project_id.clone(), head(&api)),
        (task.members[1].worktree_project_id.clone(), head(&web)),
    ]);
    fixture.commit(&web, "late");
    let projects = fixture.project_ids();

    let error = delete_task(&fixture.sessions, "one", true, Some(&expected)).unwrap_err();
    assert_eq!(error, "[Git/taskChanged] Web");
    assert!(api.join("tracked").exists());
    assert!(web.join("late").exists());
    assert_eq!(fixture.project_ids(), projects);
    assert!(!fixture
        .git("web", &["branch", "--list", "feat/one"])
        .is_empty());

    expected.insert(task.members[1].worktree_project_id.clone(), head(&web));
    delete_task(&fixture.sessions, "one", true, Some(&expected)).unwrap();
    assert!(!fixture.folder("one").exists());
    assert!(fixture
        .git("web", &["branch", "--list", "feat/one"])
        .is_empty());
}

#[test]
fn merging_a_member_lands_in_its_base_and_keeps_the_worktree_and_branch() {
    let fixture = Fixture::new();
    let task = fixture.create("one", "feat/one").unwrap();
    let api = fixture.folder("one").join("api");
    let head = fixture.commit(&api, "feature");

    assert_eq!(fixture.merge(&task, 0, &head).unwrap(), Some(head.clone()));
    assert_eq!(fixture.git("api", &["rev-parse", "HEAD"]), head);
    assert!(api.join("feature").exists());
    assert_eq!(fixture.git("api", &["rev-parse", "feat/one"]), head);
    assert_eq!(fixture.sessions.workspace().unwrap().tasks.len(), 1);
    assert_eq!(
        task_finish_status(&fixture.sessions, "one").unwrap()[0].ahead,
        0
    );
}

#[test]
fn merging_refuses_a_project_outside_the_task_and_a_dirty_member() {
    let fixture = Fixture::new();
    let task = fixture.create("one", "feat/one").unwrap();
    let api = fixture.folder("one").join("api");
    let head = fixture.commit(&api, "feature");
    let base = fixture.git("api", &["rev-parse", "HEAD"]);

    let error = merge_task_member(&fixture.sessions, "one", "api", &head, "main").unwrap_err();
    assert_eq!(
        error.message,
        "This project does not belong to the worktree."
    );
    std::fs::write(api.join("draft"), "unsaved\n").unwrap();
    assert_eq!(
        fixture.merge(&task, 0, &head).unwrap_err().code,
        "worktreeDirty"
    );
    assert_eq!(fixture.git("api", &["rev-parse", "HEAD"]), base);
}

#[test]
fn merging_a_member_behind_its_base_merges_the_base_into_the_worktree_first() {
    let fixture = Fixture::new();
    for (key, value) in [
        ("user.name", "Soreno Test"),
        ("user.email", "test@soreno.invalid"),
        ("commit.gpgSign", "false"),
    ] {
        fixture.git("api", &["config", "--local", key, value]);
    }
    let task = fixture.create("one", "feat/one").unwrap();
    let api = fixture.folder("one").join("api");
    let head = fixture.commit(&api, "feature");
    let advanced = fixture.commit(&fixture.repository("api"), "upstream");

    let merged = fixture.merge(&task, 0, &head).unwrap();
    let branch = fixture.git("api", &["rev-parse", "feat/one"]);
    assert_ne!(branch, head);
    // The new branch commit: what the worktree is now expected to hold.
    assert_eq!(merged, Some(branch.clone()));
    for ancestor in [&head, &advanced, &branch] {
        fixture.git("api", &["merge-base", "--is-ancestor", ancestor, "HEAD"]);
    }
    assert!(api.join("upstream").exists());
    assert!(fixture.repository("api").join("feature").exists());
}
