use super::*;
use crate::agent_sessions::tests::{insert_project, memory_state};
use crate::agent_sessions::AgentEnvironment;

fn input() -> AgentAutomationInput {
    AgentAutomationInput {
        session_id: "session".into(),
        prompt: "/revue-du-matin".into(),
        weekdays: vec![1, 2, 3, 4, 5],
        time: "08:05".into(),
        time_zone: "Europe/Paris".into(),
        enabled: true,
    }
}

fn project(path: &str) -> AgentProject {
    AgentProject {
        id: "project".into(),
        name: "Projet".into(),
        path: path.into(),
        environment: AgentEnvironment {
            kind: "ssh".into(),
            distribution: None,
            ssh: Some(SshConnection {
                host: "automation.invalid".into(),
                user: None,
                port: None,
                identity_file: None,
                host_key: None,
            }),
        },
        icon_data_url: None,
        icon: None,
        color: None,
    }
}

fn scheduled(
    db: &Connection,
    project: &AgentProject,
    session: &AgentSession,
) -> Result<(AgentSession, bool)> {
    scheduled_session(session, "", automation_args(db, project, session)??)
}

fn session(id: &str, executable: &str, args: &[&str]) -> AgentSession {
    AgentSession {
        id: id.into(),
        project_id: "project".into(),
        name: "Revue".into(),
        custom_name: None,
        kind: "terminal".into(),
        service_id: None,
        working_directory: None,
        executable: executable.into(),
        args: args.iter().map(|arg| (*arg).into()).collect(),
        created_at: "2026-01-01T00:00:00Z".into(),
        favorite: true,
        design: false,
        env: Default::default(),
    }
}

#[test]
fn schedules_are_validated_then_written_for_systemd() {
    for (change, field) in [
        (
            AgentAutomationInput {
                prompt: "  ".into(),
                ..input()
            },
            "prompt",
        ),
        (
            AgentAutomationInput {
                weekdays: Vec::new(),
                ..input()
            },
            "no weekday",
        ),
        (
            AgentAutomationInput {
                weekdays: vec![0, 1],
                ..input()
            },
            "weekday 0",
        ),
        (
            AgentAutomationInput {
                weekdays: vec![1, 8],
                ..input()
            },
            "weekday 8",
        ),
        (
            AgentAutomationInput {
                weekdays: vec![1, 3, 3],
                ..input()
            },
            "duplicate weekday",
        ),
        (
            AgentAutomationInput {
                time: "24:00".into(),
                ..input()
            },
            "time",
        ),
        (
            AgentAutomationInput {
                time: "8:5".into(),
                ..input()
            },
            "short time",
        ),
        (
            AgentAutomationInput {
                time: "+8:05".into(),
                ..input()
            },
            "signed time",
        ),
        // The zone lands in a unit file: a line break would add a directive.
        (
            AgentAutomationInput {
                time_zone: "UTC\nOnCalendar=minutely".into(),
                ..input()
            },
            "zone",
        ),
        (
            AgentAutomationInput {
                time_zone: "../etc".into(),
                ..input()
            },
            "zone path",
        ),
    ] {
        assert!(validate(&change).is_err(), "{field} accepted");
    }
    assert!(validate(&input()).is_ok());

    for (weekdays, expected) in [
        (vec![1, 2, 3, 4, 5, 6, 7], "*-*-* 08:05:00 Europe/Paris"),
        (
            vec![1, 2, 3, 4, 5],
            "Mon,Tue,Wed,Thu,Fri *-*-* 08:05:00 Europe/Paris",
        ),
        (vec![1, 3, 5], "Mon,Wed,Fri *-*-* 08:05:00 Europe/Paris"),
        (vec![7], "Sun *-*-* 08:05:00 Europe/Paris"),
    ] {
        let schedule = AgentAutomationInput {
            weekdays,
            ..input()
        };
        assert_eq!(on_calendar(&schedule), expected);
    }
}

#[test]
fn a_scheduled_session_cannot_be_deleted_before_its_automation() {
    let state = memory_state();
    let project = project("/tmp");
    insert_project(&state, &project);
    state
        .save_session(AgentSession {
            favorite: false,
            ..session("session", "claude", &[])
        })
        .unwrap();
    // A row saved before multi-day schedules.
    lock(&state.store)
        .unwrap()
        .db
        .execute(
            "INSERT INTO agent_automations (id, data) VALUES ('session', ?1)",
            [r#"{"sessionId":"session","prompt":"/revue","frequency":"weekly","weekday":3,"time":"08:05","timeZone":"Europe/Paris","enabled":true,"lastRun":null,"seenRunAt":null}"#],
        )
        .unwrap();
    assert_eq!(state.automations().unwrap()[0].input.weekdays, [3]);

    assert_eq!(state.delete_session("session").unwrap_err(), HAS_AUTOMATION);
    assert_eq!(state.delete_project("project").unwrap_err(), HAS_AUTOMATION);

    assert!(state
        .delete_automation("session", true)
        .unwrap_err()
        .contains("[Automation/projectConnected]"));
    state
        .set_project_connected_with("project", false, |_, _| Ok(None))
        .unwrap();
    assert!(state
        .delete_automation("session", false)
        .unwrap_err()
        .contains("[SSH/projectDisconnected]"));
    assert_eq!(state.delete_session("session").unwrap_err(), HAS_AUTOMATION);
    // The automation keeps a session no favorite holds closed, until it is deleted.
    state.set_session_closed("session", true).unwrap();
    let workspace = state.workspace().unwrap();
    assert_eq!(workspace.closed_session_ids, ["session"]);
    assert_eq!(workspace.automation_session_ids, ["session"]);
    state.delete_automation("session", true).unwrap();
    assert!(state.automations().unwrap().is_empty());
    assert!(state.workspace().unwrap().closed_session_ids.is_empty());
    state.delete_session("session").unwrap();
}

#[test]
fn a_failed_creation_is_forgotten_only_once_its_timer_is_removed() {
    let state = memory_state();
    let project = project("/tmp");
    insert_project(&state, &project);
    state
        .save_session(session("session", "claude", &[]))
        .unwrap();
    let automation = AgentAutomation {
        input: input(),
        runs: Vec::new(),
        last_run: None,
        seen_run_at: None,
    };
    put(&lock(&state.store).unwrap().db, &automation).unwrap();

    assert!(state
        .forget_failed_creation("session", || Err("timeout".into()))
        .is_err());
    assert_eq!(state.automations().unwrap(), vec![automation]);
    assert_eq!(state.delete_session("session").unwrap_err(), HAS_AUTOMATION);

    state
        .forget_failed_creation("session", || Ok(Vec::new()))
        .unwrap();
    assert!(state.automations().unwrap().is_empty());
}

#[test]
fn a_group_overview_agent_is_scheduled_with_the_group_repositories() {
    let state = memory_state();
    let member = project("/srv/api");
    insert_project(&state, &member);
    state
        .save_group(super::super::AgentProjectGroupInput {
            id: "g1".into(),
            name: "Suite".into(),
            project_ids: vec![member.id.clone()],
            color: None,
        })
        .unwrap();
    let overview = state
        .prepare_group_project_with("g1", |_, id| Ok(format!("/srv/groups/{id}")))
        .unwrap();
    let agent = session("session", "claude", &["--model", "opus"]);
    let db = &lock(&state.store).unwrap().db;

    let (launch, group) = scheduled(db, &overview, &agent).unwrap();
    assert!(group);
    let command = launch_command(&overview, &launch, "/revue", &[]).unwrap();
    assert!(
        command.contains(r#""additionalDirectories":["/srv/api"]"#),
        "{command}"
    );
    assert!(!command.contains("--add-dir"), "{command}");
    assert!(command.contains("'--model' 'opus'"), "{command}");
    assert!(!scheduled(db, &member, &agent).unwrap().1);
}

#[test]
fn a_scheduled_agent_keeps_its_report_hook_and_the_users_arguments() {
    let state = memory_state();
    let project = project("/tmp");
    insert_project(&state, &project);
    let db = &lock(&state.store).unwrap().db;
    for (executable, args) in [
        ("codex", &["-c", "features.hooks=false"][..]),
        ("codex", &["--disable", "hooks"]),
        ("claude", &["--settings", "{}"]),
        ("claude", &["--bare"]),
        ("claude", &["--model", "opus", "--safe-mode"]),
    ] {
        assert!(
            scheduled(db, &project, &session("session", executable, args)).is_err(),
            "{executable} {args:?}"
        );
    }
    // As values or prompts, they do not reach Claude's options.
    assert!(scheduled(
        db,
        &project,
        &session(
            "session",
            "claude",
            &["--append-system-prompt", "--bare", "--", "--safe-mode"]
        ),
    )
    .is_ok());

    let (codex, _) = scheduled(
        db,
        &project,
        &session("session", "codex", &["--model", "gpt-5", "--", "extra"]),
    )
    .unwrap();
    // Codex trusts the exact definition: the interactive hooks' approval covers these, and no other is added.
    for hook in [
        r#"hooks.Stop=[{hooks=[{type="command",command="sh \"$SORENO_CONVERSATION_HOOK\" idle",timeout=5}]}]"#,
        r#"hooks.UserPromptSubmit=[{hooks=[{type="command",command="sh \"$SORENO_CONVERSATION_HOOK\" working",timeout=5}]}]"#,
    ] {
        assert!(codex.args.contains(&hook.to_owned()), "{:?}", codex.args);
    }
    assert_eq!(
        codex
            .args
            .iter()
            .filter(|arg| arg.starts_with("hooks."))
            .count(),
        2
    );
    assert!(codex
        .args
        .ends_with(&["--model", "gpt-5", "--", "extra"].map(String::from)));

    let (claude, _) = scheduled(db, &project, &session("session", "claude", &[])).unwrap();
    let settings: serde_json::Value = serde_json::from_str(&claude.args[1]).unwrap();
    for (event, argument) in [
        ("Stop", "idle"),
        ("StopFailure", "interrupt"),
        ("Interrupt", "interrupt"),
    ] {
        assert_eq!(
            settings["hooks"][event][0]["hooks"][0]["command"],
            format!(r#"sh "$SORENO_CONVERSATION_HOOK" {argument}"#)
        );
    }
}

#[test]
fn a_timer_with_refused_arguments_is_left_as_is_and_cannot_be_run() {
    let state = memory_state();
    insert_project(&state, &project("/tmp"));
    for (id, args) in [("old", &["--settings", "{}"][..]), ("valid", &[])] {
        state.save_session(session(id, "claude", args)).unwrap();
    }
    let input = |id: &str| AgentAutomationInput {
        session_id: id.into(),
        ..input()
    };
    let installed = std::cell::RefCell::new(Vec::new());
    state
        .migrate(vec![input("old"), input("valid")], |target, _, _| {
            installed.borrow_mut().push(target.session.id.clone());
            Ok(())
        })
        .unwrap();
    assert_eq!(installed.into_inner(), ["valid"]);
    assert_eq!(
        state.migrate(vec![input("old"), input("valid")], |_, _, _| Err(
            "unreachable".into()
        )),
        Err("unreachable".into())
    );

    put(
        &lock(&state.store).unwrap().db,
        &AgentAutomation {
            input: input("old"),
            runs: Vec::new(),
            last_run: None,
            seen_run_at: None,
        },
    )
    .unwrap();
    assert!(state
        .run_automation("old")
        .unwrap_err()
        .contains("[Session/managedSessionArgs]"));

    // Only refused arguments are skipped: an unknown agent or a broken group stops the migration.
    state
        .save_session(session("shell", "/bin/sh", &[]))
        .unwrap();
    assert_eq!(
        state.migrate(vec![input("shell")], |_, _, _| Ok(())),
        Err("Unsupported automation agent.".into())
    );
    state
        .save_group(super::super::AgentProjectGroupInput {
            id: "g1".into(),
            name: "Suite".into(),
            project_ids: vec!["project".into()],
            color: None,
        })
        .unwrap();
    let overview = state
        .prepare_group_project_with("g1", |_, id| Ok(format!("/srv/groups/{id}")))
        .unwrap();
    state
        .save_session(AgentSession {
            project_id: overview.id.clone(),
            ..session("grouped", "claude", &[])
        })
        .unwrap();
    lock(&state.store)
        .unwrap()
        .db
        .execute("UPDATE agent_project_groups SET data='{'", [])
        .unwrap();
    assert!(state
        .migrate(vec![input("grouped")], |_, _, _| Ok(()))
        .is_err());
}

#[test]
fn a_failed_report_read_is_retried_but_a_closed_run_is_not() {
    let run = |id: &str| AgentAutomationRun {
        at: 1,
        outcome: "started".into(),
        exit_code: None,
        running: false,
        reason: None,
        trigger: "timer".into(),
        summary: None,
        report_id: Some(id.into()),
    };
    let listed = || vec![run("1-1"), run("1-2"), run("1-3"), run("1-4")];
    let mut runs = listed();
    // `head` failed on the first; the output stops before the last.
    let output = format!(
        "\n{}\n{}\n",
        STANDARD.encode("{}"),
        STANDARD.encode(r#"{"last_assistant_message":"Done."}"#)
    );
    read_reports("key", &mut runs, &[], |_| Ok(output.into_bytes())).unwrap();
    assert_eq!(
        runs.iter()
            .map(|run| (run.report_id.as_deref(), run.summary.as_deref()))
            .collect::<Vec<_>>(),
        [
            (None, None),
            (Some("1-2"), None),
            (Some("1-3"), Some("Done.")),
            (None, None)
        ]
    );

    let mut next = listed();
    read_reports("key", &mut next, &runs, |script| {
        assert_eq!(script.lines().count(), 2, "{script}");
        assert!(script.contains("/runs/1-1/") && script.contains("/runs/1-4/"));
        let late = STANDARD.encode(r#"{"last_assistant_message":"Late."}"#);
        Ok(format!("\n{late}\n").into_bytes())
    })
    .unwrap();
    assert_eq!(next[2].summary.as_deref(), Some("Done."));
    assert_eq!(next[3].summary.as_deref(), Some("Late."));
}

#[test]
fn a_scheduled_codex_in_workspace_write_may_reach_the_soreno_cli() {
    let codex = session("session", "codex", &["--sandbox", "workspace-write"]);
    let command = launch_command(&project("/tmp"), &codex, "/revue", &[]).unwrap();
    assert!(
        command.contains("'-c' 'sandbox_workspace_write.network_access=true'"),
        "{command}"
    );
    // The user's own choice wins.
    let closed = session(
        "session",
        "codex",
        &["-c", "sandbox_workspace_write.network_access=false"],
    );
    let command = launch_command(&project("/tmp"), &closed, "/revue", &[]).unwrap();
    assert!(!command.contains("network_access=true"), "{command}");
}

#[test]
fn states_report_the_run_history_newest_first_with_the_code_from_soreno_host() {
    let run_id = "0123456789abcdef0123456789abcdef";
    let live = "{\"state\":\"live\",\"kind\":\"terminal\",\"run\":\"r\",\"clients\":0}";
    let output = [
        format!("live\t{live}\t\t100 started - timer\t101 skipped working manual\t102 skipped bogus timer"),
        format!("ended\t{{\"state\":\"exited\",\"kind\":\"terminal\",\"run\":\"{run_id}\",\"code\":3}}\t\t98 started 3 timer\t99 started - timer\t101 started - manual\t104 failed 127 timer"),
        // `last` of older run scripts: no reason nor trigger.
        "old\tabsent\tstale\t105 skipped".into(),
        "never\tabsent\t".into(),
        "garbled\tabsent\t\t106 exploded\tnope\t107 started - timer".into(),
    ]
    .join("\n");
    let run = |at, outcome: &str, exit_code, running, reason: Option<&str>, trigger: &str| {
        AgentAutomationRun {
            at,
            outcome: outcome.into(),
            exit_code,
            running,
            reason: reason.map(Into::into),
            trigger: trigger.into(),
            summary: None,
            report_id: None,
        }
    };
    assert_eq!(
        parse_state(output.as_bytes()),
        vec![
            (
                "live".into(),
                vec![
                    run(102, "skipped", None, false, None, "timer"),
                    run(101, "skipped", None, false, Some("working"), "manual"),
                    run(100, "started", None, true, None, "timer"),
                ],
                false
            ),
            (
                "ended".into(),
                vec![
                    run(104, "failed", Some(127), false, None, "timer"),
                    run(101, "started", Some(3), false, None, "manual"),
                    run(99, "started", None, false, None, "timer"),
                    run(98, "started", Some(3), false, None, "timer"),
                ],
                false
            ),
            (
                "old".into(),
                vec![run(105, "skipped", None, false, None, "timer")],
                true
            ),
            ("never".into(), Vec::new(), false),
            (
                "garbled".into(),
                vec![run(107, "started", None, false, None, "timer")],
                false
            ),
        ]
    );
}

#[cfg(target_os = "linux")]
mod server {
    use super::*;
    use std::{
        path::{Path, PathBuf},
        process::Command,
        time::Instant,
    };

    struct Server {
        home: PathBuf,
        host: String,
    }
    impl Server {
        fn new(name: &str) -> Self {
            let root = Path::new("/tmp").join(format!("soreno-au-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            let home = root.join("home");
            let automations = home.join(".config/soreno/automations");
            std::fs::create_dir_all(&automations).unwrap();
            let host = remote_host::tests::install_host(&home);
            std::fs::write(automations.join("host"), format!("{host}\n")).unwrap();
            Self { home, host }
        }
        fn sh(&self, script: &str) -> Vec<u8> {
            let output = Command::new("/bin/sh")
                .args(["-c", script])
                .env_clear()
                .env("HOME", &self.home)
                .env("PATH", "/usr/bin:/bin")
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            output.stdout
        }
        /// Writes the run script as installation does, then runs it as the timer would.
        fn fire(&self, session: &AgentSession) {
            self.fire_with(session, "/revue");
        }
        fn fire_with(&self, session: &AgentSession, prompt: &str) {
            let directory = self
                .home
                .join(".config/soreno/automations")
                .join(remote_host::key(&session.id));
            std::fs::create_dir_all(&directory).unwrap();
            let token = [("SORENO_SESSION_TOKEN".to_owned(), "token".to_owned())];
            let script = run_script(&project("/tmp"), session, prompt, &token).unwrap();
            std::fs::write(directory.join("run"), script).unwrap();
            self.sh(&format!("/bin/sh {}", directory.join("run").display()));
        }
        fn runs(&self, session_id: &str) -> Vec<AgentAutomationRun> {
            parse_state(&self.sh(&state_script(&[session_id])))
                .pop()
                .unwrap()
                .1
        }
        fn state(&self, session_id: &str) -> AgentAutomationRun {
            self.runs(session_id).remove(0)
        }
        fn wait_for(&self, session_id: &str, check: impl Fn(&AgentAutomationRun) -> bool) {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                let run = self.state(session_id);
                if check(&run) {
                    return;
                }
                assert!(Instant::now() < deadline, "{run:?}");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        /// Waits for the activity the session's program reported.
        fn wait_activity(&self, session_id: &str, activity: &str) {
            let deadline = Instant::now() + Duration::from_secs(10);
            let expected = format!("\"activity\":\"{activity}\"");
            loop {
                let status = String::from_utf8(self.sh(&format!(
                    "{} status \"$HOME/.cache/soreno/sessions/{}\"",
                    quote(&self.host),
                    remote_host::key(session_id)
                )))
                .unwrap();
                if status.contains(&expected) {
                    return;
                }
                assert!(Instant::now() < deadline, "{status}");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        fn stop(&self, session_id: &str) {
            self.sh(&format!(
                "{} stop \"$HOME/.cache/soreno/sessions/{}\"",
                quote(&self.host),
                remote_host::key(session_id)
            ));
        }
    }
    impl Drop for Server {
        fn drop(&mut self) {
            // A failed test must not leave its runs behind.
            let _ = Command::new("/bin/sh")
                .args([
                    "-c",
                    "for d in \"$HOME\"/.cache/soreno/sessions/*; do \"$0\" stop \"$d\"; done",
                    &self.host,
                ])
                .env("HOME", &self.home)
                .status();
            let _ = std::fs::remove_dir_all(self.home.parent().unwrap());
        }
    }

    #[test]
    fn a_detached_runs_first_reply_survives_attachment_and_a_skipped_run() {
        let server = Server::new("reports");
        let key = remote_host::key("report");
        let agent = session(
            "report",
            "/bin/sh",
            &[
                "-c",
                r#"
            printf '%s' '{"agent_id":"child","last_assistant_message":"draft"}' | sh "$SORENO_CONVERSATION_HOOK" idle
            printf '%s' '{"last_assistant_message":"OMP compatible.\nAucun changement."}' | sh "$SORENO_CONVERSATION_HOOK" idle
            printf '%s' '{"last_assistant_message":"follow-up"}' | sh "$SORENO_CONVERSATION_HOOK" idle
            printf '\033]7501;state=working\033\\'
            sleep 30
        "#,
            ],
        );
        server.sh(&format!(
            "a=\"$HOME/.config/soreno/automations/{key}\"\nmkdir -p \"$a\"\n{}",
            install_reporter(&agent),
        ));
        server.fire(&agent);
        server.wait_activity("report", "working");
        server.fire(&agent);
        let mut runs = server.runs("report");
        read_reports(&key, &mut runs, &[], |script| Ok(server.sh(script))).unwrap();
        assert_eq!(runs[0].outcome, "skipped");
        assert_eq!(runs[0].summary, None);
        assert!(runs[1].running);
        assert_eq!(
            runs[1].summary.as_deref(),
            Some("OMP compatible.\nAucun changement.")
        );

        let mut refreshed = server.runs("report");
        read_reports(&key, &mut refreshed, &runs, |_| panic!("already cached")).unwrap();
        assert_eq!(refreshed, runs);
    }

    #[test]
    fn an_interrupted_or_rotated_run_never_reports_a_later_reply() {
        let server = Server::new("closed");
        let failed = session(
            "failed",
            "/bin/sh",
            &[
                "-c",
                r#"
            printf '%s' '{"hook_event_name":"StopFailure","last_assistant_message":"API Error: Rate limit reached"}' | sh "$SORENO_CONVERSATION_HOOK" interrupt
            printf '%s' '{"last_assistant_message":"follow-up"}' | sh "$SORENO_CONVERSATION_HOOK" idle
            printf '\033]7501;state=working\033\\'
            sleep 30
        "#,
            ],
        );
        let key = remote_host::key("failed");
        let automations = server.home.join(".config/soreno/automations");
        server.sh(&format!(
            "a=\"$HOME/.config/soreno/automations/{key}\"\nmkdir -p \"$a\"\n{}",
            install_reporter(&failed),
        ));
        server.fire(&failed);
        server.wait_activity("failed", "working");
        let mut runs = server.runs("failed");
        read_reports(&key, &mut runs, &[], |script| Ok(server.sh(script))).unwrap();
        assert_eq!(runs[0].summary, None);
        assert!(runs[0].report_id.is_some());
        let mut refreshed = server.runs("failed");
        read_reports(&key, &mut refreshed, &runs, |_| panic!("already closed")).unwrap();

        // A reply after its record rotated out, 30 runs later, finds no directory to publish to.
        let go = server.home.join("go");
        let done = server.home.join("done");
        let rotated = session(
            "rotated",
            "/bin/sh",
            &[
                "-c",
                &format!(
                    r#"while [ ! -e {go} ]; do sleep 0.05; done
            printf '%s' '{{"last_assistant_message":"late"}}' | sh "$SORENO_CONVERSATION_HOOK" idle
            : > {done}
            sleep 30"#,
                    go = go.display(),
                    done = done.display()
                ),
            ],
        );
        let directory = automations.join(remote_host::key("rotated"));
        std::fs::create_dir_all(&directory).unwrap();
        server.sh(&format!(
            "a={}\n{}",
            quote(&directory.to_string_lossy()),
            install_reporter(&rotated),
        ));
        server.fire(&rotated);
        server.wait_for("rotated", |run| run.running);
        let mut history = std::fs::OpenOptions::new()
            .append(true)
            .open(directory.join("history"))
            .unwrap();
        let skipped = "1 skipped unknown timer\n".repeat(HISTORY_LIMIT - 1);
        std::io::Write::write_all(&mut history, skipped.as_bytes()).unwrap();
        // Skipped: the silent run lives on.
        server.fire(&rotated);
        std::fs::write(&go, "").unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done.exists() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(
            std::fs::read_dir(directory.join("runs")).unwrap().count(),
            0
        );
    }

    #[test]
    fn a_codex_run_reports_only_its_first_turn() {
        const PROMPT: &str = "Revue \"matin\"\nligne 2 \\ fin";
        let server = Server::new("turns");
        // As Codex's compact UserPromptSubmit payload.
        let submit = |turn: &str, prompt: &str| {
            let payload = serde_json::json!({"session_id": "s", "turn_id": turn, "hook_event_name": "UserPromptSubmit", "prompt": prompt, "model": "gpt-5"});
            format!(
                "printf '%s' {} | sh \"$SORENO_CONVERSATION_HOOK\" working\n",
                quote(&payload.to_string())
            )
        };
        let start = |id: &str, turns: String| {
            let agent = session(
                id,
                "/bin/sh",
                &[
                    "-c",
                    &format!("{turns}printf '\\033]7501;state=working\\033\\\\'\nsleep 30\n"),
                ],
            );
            let directory = server
                .home
                .join(".config/soreno/automations")
                .join(remote_host::key(id));
            server.sh(&format!(
                "a={}\nmkdir -p \"$a\"\n{}",
                quote(&directory.to_string_lossy()),
                install_reporter(&agent),
            ));
            server.fire_with(&agent, PROMPT);
            server.wait_activity(id, "working");
            assert_eq!(server.state(id).report_id, None);
            let run = std::fs::read_dir(directory.join("runs"))
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            (directory, run)
        };

        // Hooks approved after the launch turn first see a follow-up: no later turn reports,
        // even one repeating the request.
        let (_, late) = start(
            "late",
            format!(
                "{}{}{}{}",
                submit("t2", "suivi privé"),
                r#"printf '%s' '{"turn_id":"t2","last_assistant_message":"texte privé du suivi"}' | sh "$SORENO_CONVERSATION_HOOK" idle
"#,
                submit("t3", PROMPT),
                r#"printf '%s' '{"turn_id":"t3","last_assistant_message":"second suivi"}' | sh "$SORENO_CONVERSATION_HOOK" idle
"#,
            ),
        );
        assert_eq!(
            std::fs::read_to_string(late.join("report.turn")).unwrap(),
            "-"
        );
        assert!(!late.join("report").exists());

        // Codex ends a failed API turn without Stop: the user's next turns must not report.
        let key = remote_host::key("codex");
        let (directory, run) = start(
            "codex",
            format!(
                "{}{}{}",
                submit("t1", PROMPT),
                submit("t2", "retry"),
                r#"printf '%s' '{"turn_id":"t2","last_assistant_message":"later turn"}' | sh "$SORENO_CONVERSATION_HOOK" idle
printf '%s' '{"last_assistant_message":"uncorrelated"}' | sh "$SORENO_CONVERSATION_HOOK" idle
"#,
            ),
        );
        // The turn alone is kept, never the prompt.
        assert_eq!(
            std::fs::read_to_string(run.join("report.turn")).unwrap(),
            "t1"
        );
        for file in std::fs::read_dir(&directory)
            .unwrap()
            .chain(std::fs::read_dir(&run).unwrap())
        {
            let path = file.unwrap().path();
            if path.is_file() && !path.ends_with("run") {
                assert!(
                    !std::fs::read_to_string(&path).unwrap().contains("matin"),
                    "{path:?}"
                );
            }
        }

        server.sh(&format!(
            "printf '%s' '{{\"turn_id\":\"t1\",\"last_assistant_message\":\"first\"}}' | SORENO_AUTOMATION_REPORT={} sh {} idle",
            quote(&run.join("report").to_string_lossy()),
            quote(&directory.join("report.sh").to_string_lossy()),
        ));
        let mut runs = server.runs("codex");
        read_reports(&key, &mut runs, &[], |script| Ok(server.sh(script))).unwrap();
        assert_eq!(runs[0].summary.as_deref(), Some("first"));
    }

    #[test]
    fn a_batch_of_full_histories_fits_the_state_output_limit() {
        let server = Server::new("batch");
        let ids = (0..STATE_BATCH)
            .map(|index| format!("s{index}"))
            .collect::<Vec<_>>();
        let id = "1798761600-4194304";
        for session_id in &ids {
            let directory = server
                .home
                .join(".config/soreno/automations")
                .join(remote_host::key(session_id));
            std::fs::create_dir_all(directory.join("runs").join(id)).unwrap();
            std::fs::write(directory.join("runs").join(id).join("report"), "{}").unwrap();
            let pair =
                format!("1798761600 skipped attached manual\n1798761600 started 255 manual {id}\n");
            std::fs::write(directory.join("history"), pair.repeat(HISTORY_LIMIT / 2)).unwrap();
        }
        let ids = ids.iter().map(String::as_str).collect::<Vec<_>>();
        let output = server.sh(&state_script(&ids));
        assert_eq!(parse_state(&output).len(), STATE_BATCH);
        // Leaves room for a live probe, at most 256 bytes per session.
        assert!(
            output.len() + STATE_BATCH * 256 <= OUTPUT_LIMIT,
            "{}",
            output.len()
        );
    }

    #[test]
    fn an_idle_run_is_replaced_and_a_busy_or_silent_one_skipped() {
        let server = Server::new("idle");
        // Reports only once its OSC 7501 query is answered, as Claude Code does.
        let idle = session(
            "idle",
            "/bin/sh",
            &[
                "-c",
                r"stty raw -echo; printf '\033]7501;?\033\\'; dd bs=10 count=1 >/dev/null 2>&1; printf '\033]7501;state=idle\033\\'; sleep 30",
            ],
        );
        server.fire(&idle);
        server.wait_activity("idle", "idle");
        server.sh(&format!(
            ": > \"$HOME/.config/soreno/automations/{}/manual\"",
            remote_host::key("idle")
        ));
        server.fire(&idle);
        server.wait_for("idle", |run| run.running);
        let runs = server.runs("idle");
        assert_eq!(
            runs.iter()
                .map(|run| (
                    run.outcome.as_str(),
                    run.running,
                    run.exit_code,
                    run.trigger.as_str()
                ))
                .collect::<Vec<_>>(),
            // The replaced run was live when stopped: it has no exit code to keep.
            [
                ("started", true, None, "manual"),
                ("started", false, None, "timer")
            ]
        );
        assert!(runs[0].at >= runs[1].at);

        // As OMP's reporter does while no background agent runs.
        let done = session(
            "omp",
            "/bin/sh",
            &[
                "-c",
                r#": > "$SORENO_AUTOMATION_QUIET"; printf '\033]7501;state=done\033\\'; sleep 30"#,
            ],
        );
        server.fire(&done);
        server.wait_activity("omp", "done");
        server.fire(&done);
        assert_eq!(
            server
                .runs("omp")
                .iter()
                .map(|run| run.outcome.as_str())
                .collect::<Vec<_>>(),
            ["started", "started"]
        );

        for (state, reason) in [
            ("working", "working"),
            ("blocked", "blocked"),
            ("done", "done"),
        ] {
            let agent = session(
                state,
                "/bin/sh",
                &[
                    "-c",
                    &format!(r"printf '\033]7501;state={state}\033\\'; sleep 30"),
                ],
            );
            server.fire(&agent);
            server.wait_activity(state, state);
            server.fire(&agent);
            let skipped = server.state(state);
            assert_eq!(
                (skipped.outcome.as_str(), skipped.reason.as_deref()),
                ("skipped", Some(reason))
            );
            assert_eq!(server.runs(state).len(), 2);
        }
    }

    #[test]
    fn a_run_starts_detached_skips_while_silent_and_reports_a_missing_agent() {
        let server = Server::new("silent");
        let agent = session("agent", "/bin/sh", &["-c", "sleep 30"]);
        server.fire(&agent);
        server.wait_for("agent", |run| run.running);
        assert_eq!(server.state("agent").outcome, "started");

        // A program that never reported its activity may be working: it is never replaced.
        server.fire(&agent);
        let skipped = server.state("agent");
        assert_eq!(skipped.outcome, "skipped");
        assert_eq!(skipped.reason.as_deref(), Some("unknown"));
        assert!(!skipped.running);
        // Stopped from Soreno, the next run reports the signal that ended it.
        server.stop("agent");
        server.wait_for("agent", |run| !run.running);
        server.fire(&agent);
        server.wait_for("agent", |run| run.outcome == "started" && run.running);
        server.stop("agent");
        server.wait_for("agent", |run| !run.running && run.exit_code == Some(143));
        assert_eq!(
            server
                .runs("agent")
                .iter()
                .map(|run| (run.outcome.as_str(), run.exit_code))
                .collect::<Vec<_>>(),
            // The earlier run keeps its code once the next start removed its session.
            [
                ("started", Some(143)),
                ("skipped", None),
                ("started", Some(143))
            ]
        );

        let missing = session("missing", "soreno-missing-agent", &[]);
        server.fire(&missing);
        server.wait_for("missing", |run| run.exit_code == Some(209));
        assert_eq!(server.state("missing").outcome, "started");

        // Timers installed by older versions are flagged for their rewrite, even never run.
        let pre_host = "d=$(cat \"$HOME/.config/soreno/automations/dtach\")\n";
        let pre_cli = "exec claude -- /revue\n";
        // The version in its prompt does not make it current.
        let pre_done = format!("#!/bin/sh\na=\"$HOME\"\nexec omp -- 'Bump\n{RUN_VERSION}\n'\n");
        for (session_id, last, script) in [
            ("old", Some("100 started\n"), pre_host),
            ("unrun", None, pre_host),
            ("no-cli", None, pre_cli),
            ("pre-done", None, pre_done.as_str()),
        ] {
            let old = server
                .home
                .join(".config/soreno/automations")
                .join(remote_host::key(session_id));
            std::fs::create_dir_all(&old).unwrap();
            std::fs::write(old.join("run"), script).unwrap();
            if let Some(last) = last {
                std::fs::write(old.join("last"), last).unwrap();
            }
        }
        let states = parse_state(&server.sh(&state_script(&[
            "old", "unrun", "no-cli", "pre-done", "agent",
        ])));
        assert_eq!(
            states
                .iter()
                .map(|(_, _, stale)| *stale)
                .collect::<Vec<_>>(),
            [true, true, true, true, false]
        );
        assert_eq!(states[0].1.len(), 1);
        // The rewritten timer's first run keeps the older run's record.
        let old = session("old", "/bin/sh", &["-c", "exit 0"]);
        server.fire(&old);
        assert_eq!(
            server
                .runs("old")
                .iter()
                .map(|run| run.at == 100)
                .collect::<Vec<_>>(),
            [false, true]
        );
    }
}
