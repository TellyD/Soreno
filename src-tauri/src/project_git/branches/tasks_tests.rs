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

    let deletion = delete_task(&fixture.sessions, "one", true).unwrap();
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

    let error = delete_task(&fixture.sessions, "one", true).unwrap_err();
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
    delete_task(&fixture.sessions, "one", false).unwrap();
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

    let deletion = delete_task(&fixture.sessions, "one", true).unwrap();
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

    let deletion = delete_task(&fixture.sessions, "one", true).unwrap();
    assert_eq!(deletion.warnings.len(), 1, "{:?}", deletion.warnings);
    assert!(
        deletion.warnings[0].starts_with("Web : branche « feat/one » conservée"),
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

    let error = delete_task(&fixture.sessions, "one", true).unwrap_err();
    assert!(error.starts_with("Web : "), "{error}");
    assert!(error.contains("git worktree prune"), "{error}");
    assert!(fixture.folder("one").join("api").join("tracked").exists());
    assert_eq!(fixture.project_ids(), projects);

    fixture.git("web", &["worktree", "prune"]);
    delete_task(&fixture.sessions, "one", true).unwrap();
    assert!(!fixture.folder("one").exists());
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
    assert!(!error.contains("conservé"), "{error}");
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
