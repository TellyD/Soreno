use super::*;
use crate::kanban;

const DIRECTORY: &str = "/tmp/soreno/session";
const WRITABLE_ROOTS: &str = "sandbox_workspace_write.writable_roots=";

const NETWORK_ACCESS: &str = "sandbox_workspace_write.network_access=true";

fn without_network_access(mut args: Vec<String>) -> Vec<String> {
    if let Some(index) = args
        .windows(2)
        .position(|pair| pair[0] == "-c" && pair[1] == NETWORK_ACCESS)
    {
        args.drain(index..index + 2);
    }
    args
}

fn instruction_args(
    provider: conversations::Provider,
    args: &[&str],
    windows_local: bool,
) -> Vec<String> {
    let mut args = args.iter().map(|arg| (*arg).to_owned()).collect();
    issue_requests::add_instruction(&mut args, provider, DIRECTORY, false, windows_local).unwrap();
    without_network_access(args)
}

fn codex_override(value: &str) -> String {
    value
        .strip_prefix("developer_instructions=")
        .expect("developer_instructions override")
        .to_owned()
}

fn without_writable_roots(mut args: Vec<String>) -> Vec<String> {
    assert_eq!(
        args[..2],
        [
            "-c".to_owned(),
            format!("{WRITABLE_ROOTS}[\"{DIRECTORY}\"]")
        ],
        "{args:?}"
    );
    args.drain(..2);
    args
}

#[test]
fn claude_receives_the_instruction_while_pi_and_omp_launch_flags_stay_untouched() {
    let instruction = issue_requests::INSTRUCTION.to_owned();
    assert_eq!(
        instruction_args(conversations::Provider::Claude, &["--model", "opus"], false),
        vec![
            "--append-system-prompt".to_owned(),
            instruction,
            "--model".into(),
            "opus".into()
        ]
    );
    for provider in [conversations::Provider::Omp, conversations::Provider::Pi] {
        let args = ["--append-system-prompt", "Groupe", "--model", "opus"];
        assert_eq!(instruction_args(provider, &args, false), args);
    }
}

#[test]
fn the_instruction_joins_the_last_claude_prompt_since_only_it_applies() {
    let instruction = issue_requests::INSTRUCTION;
    let args = instruction_args(
        conversations::Provider::Claude,
        &[
            "--append-system-prompt",
            "Groupe",
            "--append-system-prompt",
            "Utilisateur",
            "--add-dir",
            "/srv/api",
            "--",
            "--append-system-prompt",
        ],
        false,
    );
    assert_eq!(
        args,
        vec![
            "--append-system-prompt".to_owned(),
            "Groupe".into(),
            "--append-system-prompt".into(),
            format!("Utilisateur\n\n{instruction}"),
            "--add-dir".into(),
            "/srv/api".into(),
            "--".into(),
            "--append-system-prompt".into(),
        ]
    );
    assert_eq!(
        instruction_args(
            conversations::Provider::Claude,
            &[
                "--append-system-prompt",
                "Groupe",
                "--append-system-prompt=Utilisateur"
            ],
            false,
        ),
        vec![
            "--append-system-prompt".to_owned(),
            "Groupe".into(),
            format!("--append-system-prompt=Utilisateur\n\n{instruction}"),
        ]
    );
}

#[test]
fn codex_receives_an_escaped_instruction_and_write_access_to_the_directory() {
    let directory = "/tmp/a \"quoted\" \\ dir\nnext";
    let mut args = vec!["resume".to_owned()];
    issue_requests::add_instruction(
        &mut args,
        conversations::Provider::Codex,
        directory,
        false,
        false,
    )
    .unwrap();
    let args = without_network_access(args);
    assert_eq!(args[0], "-c");
    // TOML basic strings share JSON's escapes for these characters.
    let roots = args[1]
        .strip_prefix(WRITABLE_ROOTS)
        .expect("writable roots");
    assert_eq!(
        serde_json::from_str::<Vec<String>>(roots).unwrap(),
        [directory]
    );
    assert_eq!(args[2], "-c");
    assert_eq!(
        serde_json::from_str::<String>(&codex_override(&args[3])).unwrap(),
        issue_requests::INSTRUCTION
    );
    assert_eq!(args[4..], ["resume"]);
}

#[test]
fn codex_coding_sessions_reach_the_cli_unless_the_user_set_network_access() {
    let launch = |args: &[&str]| {
        let mut args = args.iter().map(|arg| (*arg).to_owned()).collect();
        issue_requests::add_instruction(
            &mut args,
            conversations::Provider::Codex,
            DIRECTORY,
            false,
            false,
        )
        .unwrap();
        args
    };
    let granted = NETWORK_ACCESS.to_owned();
    assert!(launch(&[]).contains(&granted));
    let own = ["-c", "sandbox_workspace_write.network_access=false"];
    assert!(!launch(&own).contains(&granted));
    assert!(!launch(&["-c", "sandbox_workspace_write={network_access=false}"]).contains(&granted));
    // A table override replaces the whole table: the access follows it.
    let table = "sandbox_workspace_write={exclude_slash_tmp=true}";
    let args = launch(&["-c", table]);
    let at = args.iter().position(|arg| arg == table).unwrap();
    assert_eq!(args[at + 1..at + 3], ["-c".to_owned(), granted]);
}

#[test]
fn codex_write_access_keeps_the_sandbox_mode_chosen_by_the_user() {
    let instruction = |args: &[&str]| instruction_args(conversations::Provider::Codex, args, false);
    // `--sandbox` would override the user's config, and `--add-dir` stops a read-only Codex.
    for chosen in [&[][..], &["--yolo"], &["-s", "read-only"]] {
        let args = without_writable_roots(instruction(chosen));
        assert_eq!(args[0], "-c");
        assert_eq!(args[2..], *chosen);
    }

    // Codex keeps only the last override: Soreno's directory joins it.
    let args = instruction(&[
        "-c",
        "sandbox_workspace_write.writable_roots=['/old']",
        "--config",
        "sandbox_workspace_write.writable_roots = [ '/srv/api' , \"/srv/web\", ]",
        "--",
        "-c",
        "sandbox_workspace_write.writable_roots=['/prompt']",
    ]);
    assert_eq!(args[0], "-c");
    assert_eq!(
        args[2..],
        [
            "-c",
            "sandbox_workspace_write.writable_roots=['/old']",
            "--config",
            "sandbox_workspace_write.writable_roots =[\"/srv/api\",\"/srv/web\",\"/tmp/soreno/session\"]",
            "--",
            "-c",
            "sandbox_workspace_write.writable_roots=['/prompt']",
        ]
    );

    let listed = [
        "-csandbox_workspace_write.writable_roots=[\"/tmp/soreno/session\"]",
        "resume",
    ];
    assert_eq!(instruction(&listed)[2..], listed);

    // The user's override stays as written: the agent asks before writing the request.
    let undecodable = [
        "-c",
        "sandbox_workspace_write.writable_roots=[\"/a\" \"/b\"]",
    ];
    let args = instruction(&undecodable);
    assert!(args[1].starts_with("developer_instructions="), "{args:?}");
    assert_eq!(args[2..], undecodable);

    // Codex replaces the whole table with a later override: Soreno's roots follow it.
    let roots = "sandbox_workspace_write.writable_roots=[\"/tmp/soreno/session\"]";
    let table = "sandbox_workspace_write={network_access=true}";
    let args = instruction(&["-s", "workspace-write", "-c", table]);
    assert_eq!(
        args[2..],
        ["-s", "workspace-write", "-c", table, "-c", roots]
    );

    let child = "sandbox_workspace_write.writable_roots=['/x']";
    let args = instruction(&["-c", child, "-c", table]);
    assert_eq!(args[2..], ["-c", child, "-c", table, "-c", roots]);

    let args = instruction(&["-c", table, "-c", child]);
    assert_eq!(
        args[2..],
        [
            "-c",
            table,
            "-c",
            "sandbox_workspace_write.writable_roots=[\"/x\",\"/tmp/soreno/session\"]",
        ]
    );

    // Soreno cannot merge into an inline table that already lists roots.
    let inline = ["-c", "sandbox_workspace_write={writable_roots=['/x']}"];
    assert_eq!(instruction(&inline)[2..], inline);
}

#[test]
fn windows_local_codex_gets_a_literal_string_or_no_instruction() {
    let args = instruction_args(conversations::Provider::Codex, &[], true);
    assert_eq!(
        args,
        vec![
            "-c".to_owned(),
            format!("{WRITABLE_ROOTS}['{DIRECTORY}']"),
            "-c".into(),
            format!("developer_instructions='{}'", issue_requests::INSTRUCTION),
        ]
    );
    assert!(args.iter().all(|arg| !arg.contains('"')));

    let quoted = |design| {
        let mut args = Vec::new();
        let result = issue_requests::add_instruction(
            &mut args,
            conversations::Provider::Codex,
            r"C:\Users\O'Brien\session",
            design,
            true,
        );
        (result.is_ok(), args)
    };
    // The instruction names no directory: a directory Windows cannot quote only stays unwritable.
    let (ok, args) = quoted(false);
    assert!(ok);
    assert!(
        args.iter()
            .any(|arg| arg.starts_with("developer_instructions="))
            && args.contains(&NETWORK_ACCESS.to_owned())
            && !args.iter().any(|arg| arg.starts_with(WRITABLE_ROOTS)),
        "{args:?}"
    );
    // A design agent without its protocol would only ignore the board: the launch is refused.
    assert_eq!(quoted(true), (false, Vec::new()));
}

#[test]
fn the_instruction_joins_the_last_codex_developer_instructions_override() {
    let instruction = issue_requests::INSTRUCTION;
    let args = without_writable_roots(instruction_args(
        conversations::Provider::Codex,
        &[
            "-c",
            "developer_instructions='ignored'",
            "--config=model=\"o3\"",
            "-c",
            r#"developer_instructions = "Réponds en \"français\"\n\u00e9tape""#,
            "--",
            "-c",
            "developer_instructions='prompt'",
        ],
        false,
    ));
    assert_eq!(
        args[..3],
        [
            "-c",
            "developer_instructions='ignored'",
            "--config=model=\"o3\""
        ]
    );
    assert_eq!(args[3], "-c");
    let value = args[4]
        .strip_prefix("developer_instructions =")
        .expect("the user's key is kept");
    assert_eq!(
        serde_json::from_str::<String>(value).unwrap(),
        format!("Réponds en \"français\"\nétape\n\n{instruction}")
    );
    assert_eq!(args[5..], ["--", "-c", "developer_instructions='prompt'"]);
    assert_eq!(args.len(), 8);

    for inline in [
        "-cdeveloper_instructions='Sois bref'",
        "--config=developer_instructions='Sois bref'",
    ] {
        let args = without_writable_roots(instruction_args(
            conversations::Provider::Codex,
            &[inline],
            false,
        ));
        let prefix = inline.strip_suffix("'Sois bref'").unwrap();
        let value = args[0].strip_prefix(prefix).expect("same override form");
        assert_eq!(
            serde_json::from_str::<String>(value).unwrap(),
            format!("Sois bref\n\n{instruction}")
        );
    }

    assert_eq!(
        instruction_args(
            conversations::Provider::Codex,
            &["-c=developer_instructions='Sois bref'"],
            true
        ),
        vec![
            "-c".to_owned(),
            format!("{WRITABLE_ROOTS}['{DIRECTORY}']"),
            format!("-c=developer_instructions='Sois bref {instruction}'"),
        ]
    );
}

#[test]
fn an_undecodable_codex_override_is_left_alone_without_the_instruction() {
    for value in [
        "developer_instructions=Sois bref",
        "developer_instructions=\"\"\"multi\"\"\"",
        "developer_instructions=\"bad \\q escape\"",
        "developer_instructions='it's'",
    ] {
        let args = ["--model", "o3", "-c", value];
        assert_eq!(
            instruction_args(conversations::Provider::Codex, &args, false),
            args,
            "{value}"
        );
    }
    // A literal string cannot carry the user's quote on Windows.
    let args = ["-c", r#"developer_instructions="Dis \"oui\"""#];
    assert_eq!(
        instruction_args(conversations::Provider::Codex, &args, true),
        args
    );
}

#[cfg(unix)]
struct FakeAgent {
    directory: PathBuf,
    executable: &'static str,
    state: AgentSessions,
}

#[cfg(unix)]
impl FakeAgent {
    fn start(name: &str) -> Self {
        Self::start_as("claude", name)
    }

    fn start_as(executable: &'static str, name: &str) -> Self {
        use std::os::unix::fs::PermissionsExt;

        let directory = unique_temp_path(&format!("soreno-issue-requests-{name}"));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join(executable);
        std::fs::write(
            &path,
            "#!/bin/sh\n: > \"$0.argv\"\nfor arg do printf '%s\\0' \"$arg\" >> \"$0.argv\"; done\n: > \"$0.ready\"\nexec sleep 30\n",
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        let state = memory_state();
        state.save_project(project()).unwrap();
        state
            .save_session(AgentSession {
                executable: path.to_str().unwrap().into(),
                args: Vec::new(),
                custom_name: Some("Agent login".into()),
                ..session()
            })
            .unwrap();
        state.start("session", 80, 24, None).unwrap();
        wait_for(|| directory.join(format!("{executable}.ready")).exists());
        Self {
            directory,
            executable,
            state,
        }
    }

    fn argv(&self) -> Vec<String> {
        std::fs::read_to_string(self.directory.join(format!("{}.argv", self.executable)))
            .unwrap()
            .split_terminator('\0')
            .map(str::to_owned)
            .collect()
    }

    fn private_directory(&self) -> PathBuf {
        let runtime = self.state.runtime("session").unwrap().unwrap();
        let directory = lock(&runtime.local_attachment_directory).unwrap().clone();
        directory.unwrap()
    }
}

#[cfg(unix)]
impl Drop for FakeAgent {
    fn drop(&mut self) {
        let _ = self.state.stop("session");
        self.state.shutdown();
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

#[cfg(unix)]
#[test]
fn an_agent_gets_write_access_to_its_private_directory_and_the_cli_instruction() {
    let agent = FakeAgent::start("launch");
    let argv = agent.argv();
    let value_of = |flag: &str| {
        argv.windows(2)
            .find(|pair| pair[0] == flag)
            .map(|pair| pair[1].clone())
            .unwrap_or_else(|| panic!("{flag} in {argv:?}"))
    };
    let settings: serde_json::Value = serde_json::from_str(&value_of("--settings")).unwrap();
    let granted = settings["permissions"]["additionalDirectories"][0]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(granted, agent.private_directory().to_str().unwrap());
    assert_eq!(
        value_of("--append-system-prompt"),
        issue_requests::INSTRUCTION
    );
}

#[test]
fn group_session_requests_go_to_the_member_the_agent_names() {
    let state = memory_state();
    insert_project(&state, &local_project("a"));
    insert_project(&state, &local_project("b"));
    state
        .save_group(AgentProjectGroupInput {
            id: "g1".into(),
            name: "Jinka".into(),
            project_ids: vec!["a".into(), "b".into()],
            color: None,
        })
        .unwrap();
    let root = unique_temp_path("soreno-issue-request-group");
    let group_project = state
        .prepare_group_project_with("g1", |_, id| {
            let path = root.join(id);
            std::fs::create_dir_all(&path).unwrap();
            Ok(path.to_string_lossy().into_owned())
        })
        .unwrap();
    let store = lock(&state.store).unwrap();
    let db = &store.db;
    let group = group_project.id.as_str();
    let project = |named| issue_requests::request_project(db, "session", group, named);
    let linear = |named| issue_requests::request_linear_project(db, "session", group, named);
    let link = |project: &str, linear: &str| {
        db.execute(
            "INSERT INTO agent_project_linear_links VALUES (?1, ?2)",
            [project, linear],
        )
        .unwrap();
    };

    assert_eq!(project(None).unwrap(), None);
    assert_eq!(project(Some(" projet B ")).unwrap(), Some("b".into()));
    assert_eq!(
        project(Some("c")).unwrap_err(),
        "[Kanban/requestProject] project: Projet a, Projet b"
    );
    // A session outside a group keeps its own project, whatever it names.
    assert_eq!(
        issue_requests::request_project(db, "session", "a", Some("Projet b")).unwrap(),
        Some("a".into())
    );

    assert_eq!(linear(None).unwrap(), None);
    link("b", "lin-b");
    assert_eq!(linear(None).unwrap(), Some("lin-b".into()));
    assert_eq!(linear(Some("Projet a")).unwrap(), None);
    link("a", "lin-a");
    assert_eq!(
        linear(None).unwrap_err(),
        "[Kanban/requestProject] project: Projet a, Projet b"
    );
    assert_eq!(linear(Some("Projet a")).unwrap(), Some("lin-a".into()));
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn every_agent_provider_is_told_about_the_cli() {
    for executable in ["pi", "omp"] {
        let agent = FakeAgent::start_as(executable, &format!("bridge-{executable}"));
        let argv = agent.argv();
        assert!(
            !argv
                .iter()
                .any(|arg| arg.starts_with("--append-system-prompt")),
            "{argv:?}"
        );
        let bridge = argv
            .windows(2)
            .find(|pair| pair[0] == "-e")
            .map(|pair| std::fs::read_to_string(&pair[1]).unwrap())
            .unwrap_or_else(|| panic!("bridge in {argv:?}"));
        let config = bridge
            .lines()
            .next()
            .and_then(|line| line.strip_prefix("const soreno = "))
            .and_then(|line| line.strip_suffix(';'))
            .unwrap();
        let config: serde_json::Value = serde_json::from_str(config).unwrap();
        assert_eq!(config["systemAppend"], issue_requests::INSTRUCTION);
    }
    let agent = FakeAgent::start_as("codex", "codex");
    let instruction = issue_requests::INSTRUCTION;
    let argv = agent.argv();
    assert!(
        argv.iter().any(|arg| arg
            .strip_prefix("developer_instructions=")
            .and_then(codex_overrides::decode_toml_string)
            .is_some_and(|value| value == instruction)),
        "{argv:?}"
    );
}

fn issue_state() -> AgentSessions {
    let state = memory_state();
    state.save_project(project()).unwrap();
    state.save_session(session()).unwrap();
    state
}

fn create_issue(
    state: &AgentSessions,
    linked_linear_issue: Option<&str>,
    linear: bool,
    create_linear: Result<Option<issue_requests::LinearIssueCreator<'_>>>,
) -> Result<issue_requests::CreatedIssue> {
    state.create_requested_issue(
        "session",
        "project",
        linked_linear_issue.map(Into::into),
        issue_requests::IssueContent {
            title: "Cache assets".into(),
            description: Some("Steps".into()),
            linear,
            project: None,
        },
        create_linear,
    )
}

fn local_issues(state: &AgentSessions) -> Vec<kanban::KanbanIssue> {
    state.kanban(|db, _| kanban::load_board(db)).unwrap().issues
}

fn linear_issue(id: &str, identifier: &str) -> issue_requests::CreatedIssue {
    issue_requests::CreatedIssue {
        id: id.into(),
        identifier: identifier.into(),
        source: kanban::KanbanSource::Linear,
    }
}

#[test]
fn issues_created_by_a_session_linked_to_an_issue_go_to_its_project() {
    let state = issue_state();
    insert_project(&state, &local_project("web"));
    let linked = state
        .kanban(|db, _| {
            kanban::create_issue(
                db,
                kanban::KanbanIssueCreateInput {
                    team_id: kanban::default_team_id(db)?,
                    title: "Linked".into(),
                    project_id: Some("web".into()),
                    ..kanban::KanbanIssueCreateInput::default()
                },
            )
        })
        .unwrap();
    state
        .link_session_kanban_issue("session", &linked.id)
        .unwrap();

    let created = create_issue(&state, None, false, Ok(None)).unwrap();
    assert_eq!(created.identifier, "SOR-2");
    let issue = local_issues(&state)
        .into_iter()
        .find(|issue| issue.id == created.id)
        .unwrap();
    assert_eq!(
        issue.project.map(|project| project.id).as_deref(),
        Some("web")
    );
}

#[test]
fn a_session_linked_to_a_linear_issue_creates_its_issues_next_to_that_issue() {
    let state = issue_state();
    let requests = std::cell::RefCell::new(Vec::new());
    let create = |request: issue_requests::LinearIssueRequest| {
        requests.borrow_mut().push(request);
        Ok(linear_issue("lin-8", "ENG-8"))
    };
    assert_eq!(
        create_issue(&state, Some("lin-7"), false, Ok(Some(&create))).unwrap(),
        linear_issue("lin-8", "ENG-8")
    );
    assert_eq!(
        requests.into_inner(),
        [issue_requests::LinearIssueRequest {
            linked_issue_id: Some("lin-7".into()),
            linear_project_id: None,
            title: "Cache assets".into(),
            description: Some("Steps".into()),
        }]
    );

    // A Linear failure or an unreadable key creates nothing locally.
    let failing = |_: issue_requests::LinearIssueRequest| -> Result<issue_requests::CreatedIssue> {
        Err("[Kanban/linearRateLimit] Limite atteinte.".into())
    };
    assert_eq!(
        create_issue(&state, Some("lin-7"), false, Ok(Some(&failing))).unwrap_err(),
        "[Kanban/linearRateLimit] Limite atteinte."
    );
    assert_eq!(
        create_issue(
            &state,
            Some("lin-7"),
            false,
            Err("Trousseau verrouillé.".into())
        )
        .unwrap_err(),
        "Trousseau verrouillé."
    );
    assert!(local_issues(&state).is_empty());

    // Without a Linear key, the linked session falls back to a local issue.
    let local = create_issue(&state, Some("lin-7"), false, Ok(None)).unwrap();
    assert_eq!(local.source, kanban::KanbanSource::Local);
    assert_eq!(local_issues(&state).len(), 1);
}

#[test]
fn an_unlinked_session_gets_linear_only_when_it_asks() {
    let state = issue_state();
    state
        .kanban(|db, _| {
            db.execute(
                "INSERT INTO agent_project_linear_links VALUES ('project', 'lin-project')",
                [],
            )
            .map_err(|error| error.to_string())
        })
        .unwrap();
    let requests = std::cell::RefCell::new(Vec::new());
    let create = |request: issue_requests::LinearIssueRequest| {
        requests.borrow_mut().push(request);
        Ok(linear_issue("lin-9", "ENG-9"))
    };

    let local = create_issue(&state, None, false, Ok(Some(&create))).unwrap();
    assert_eq!(local.source, kanban::KanbanSource::Local);
    assert!(requests.borrow().is_empty());

    create_issue(&state, None, true, Ok(Some(&create))).unwrap();
    assert_eq!(
        requests.into_inner(),
        [issue_requests::LinearIssueRequest {
            linked_issue_id: None,
            linear_project_id: Some("lin-project".into()),
            title: "Cache assets".into(),
            description: Some("Steps".into()),
        }]
    );
    // An explicit Linear request never falls back to a local issue.
    assert_eq!(
        create_issue(&state, None, true, Ok(None)).unwrap_err(),
        crate::linear::MISSING_API_KEY_MESSAGE
    );
    assert_eq!(local_issues(&state).len(), 1);
}
