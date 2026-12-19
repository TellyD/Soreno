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

    let launch = scheduled_session(db, &overview, &agent).unwrap().unwrap();
    let command = launch_command(&overview, &launch, "/revue", &[]).unwrap();
    assert!(
        command
            .contains(r#"'--settings' '{"permissions":{"additionalDirectories":["/srv/api"]}}'"#),
        "{command}"
    );
    assert!(!command.contains("--add-dir"), "{command}");
    assert!(command.contains("'--model' 'opus'"), "{command}");
    assert!(scheduled_session(db, &member, &agent).unwrap().is_none());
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
            let directory = self
                .home
                .join(".config/soreno/automations")
                .join(remote_host::key(&session.id));
            std::fs::create_dir_all(&directory).unwrap();
            let token = [("SORENO_SESSION_TOKEN".to_owned(), "token".to_owned())];
            let script = run_script(&project("/tmp"), session, "/revue", &token).unwrap();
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

        for (state, reason) in [("working", "working"), ("blocked", "blocked")] {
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

        // Timers installed before soreno-host or the `soreno` CLI are flagged for their rewrite,
        // even never run.
        let pre_host = "d=$(cat \"$HOME/.config/soreno/automations/dtach\")\n";
        let pre_cli = "exec claude -- /revue\n";
        for (session_id, last, script) in [
            ("old", Some("100 started\n"), pre_host),
            ("unrun", None, pre_host),
            ("no-cli", None, pre_cli),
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
        let states = parse_state(&server.sh(&state_script(&["old", "unrun", "no-cli", "agent"])));
        assert_eq!(
            states
                .iter()
                .map(|(_, _, stale)| *stale)
                .collect::<Vec<_>>(),
            [true, true, true, false]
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
