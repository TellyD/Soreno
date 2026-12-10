use super::*;

#[test]
fn buffer_evicts_bytes_beyond_the_limit() {
    let mut output = Output::default();
    output.append(b"evicted");
    output.append(&vec![b'x'; BUFFER_LIMIT]);
    assert_eq!(output.bytes.len(), BUFFER_LIMIT);
    assert_eq!(output.end, BUFFER_LIMIT as u64 + 7);
    assert!(output.bytes.iter().all(|&byte| byte == b'x'));
}

#[test]
fn reattached_history_keeps_its_mode_prefix_through_the_following_redraw() {
    let mut output = Output::default();
    let preamble = b"ssh preamble\r\n";
    let prefix = b"\x1b[?2004h";
    let mut history = prefix.to_vec();
    history.extend(vec![b'h'; 1024 * 1024]);
    output.append(preamble);
    output.append_history(&history);
    output.append(&vec![b'x'; 200 * 1024]);

    let data: Vec<u8> = output.bytes.iter().copied().collect();
    let base = output.end - data.len() as u64;
    let prefix_start = preamble.len() as u64;
    assert!(base <= prefix_start, "the mode-restore prefix was evicted");
    assert!(data[(prefix_start - base) as usize..].starts_with(prefix));
    assert_eq!(output.restored_end, prefix_start + history.len() as u64);
}

fn full_redraw(screen: &[u8]) -> Vec<u8> {
    [
        b"\x1b[?2026h\x1b[?7l\x1b[H\x1b[2J\x1b[3J".as_slice(),
        screen,
        b"\x1b[?7h\x1b[?2026l",
    ]
    .concat()
}

#[test]
fn the_last_full_redraw_is_retained_beyond_the_buffer_limit() {
    let mut output = Output::default();
    let painted = b"frames painted before the redraw";
    output.append(painted);
    let redraw = full_redraw(&vec![b'h'; BUFFER_LIMIT]);
    for piece in redraw.chunks(7) {
        output.append(piece);
    }
    let diffs = vec![b'd'; BUFFER_LIMIT];
    output.append(&diffs);

    assert_eq!(output.keyframe, Some(painted.len() as u64));
    let retained: Vec<u8> = output.bytes.iter().copied().collect();
    assert_eq!(retained, [redraw, diffs].concat());
}

#[test]
fn full_redraw_beyond_the_keyframe_limit_is_evicted() {
    let mut output = Output::default();
    output.append(&full_redraw(b"screen"));
    output.append(&vec![b'd'; KEYFRAME_LIMIT]);
    assert_eq!(output.bytes.len(), BUFFER_LIMIT);
    assert_eq!(output.keyframe, None);
}

#[test]
fn only_a_truncated_replay_without_keyframe_repaints() {
    assert!(repaints_after_replay(false, 10, None));
    assert!(!repaints_after_replay(false, 10, Some(0)));
    assert!(!repaints_after_replay(false, 0, None));
    assert!(!repaints_after_replay(true, 10, None));
}

#[test]
fn program_status_comes_before_hooks_and_flags_clis_too_old_to_report_it() {
    use crate::agent_sessions::program_status::ProgramState::{
        Blocked, Done, Error, Idle, Working,
    };
    let (claude, pi) = (
        Some(conversations::Provider::Claude),
        Some(conversations::Provider::Pi),
    );
    let reported = |working, awaiting| conversations::Activity {
        working,
        awaiting,
        turn: None,
        model: None,
    };
    for (provider, state, seen, reported, expected) in [
        (
            claude,
            None,
            false,
            reported(None, false),
            (None, false, false),
        ),
        (
            claude,
            None,
            false,
            reported(Some(true), true),
            (None, false, true),
        ),
        // Escape interrupts the turn without a Stop hook.
        (
            claude,
            Some(Idle),
            true,
            reported(Some(true), false),
            (Some(false), false, false),
        ),
        // The prompt was answered without a hook.
        (
            claude,
            Some(Working),
            true,
            reported(Some(true), true),
            (Some(true), false, false),
        ),
        (
            claude,
            Some(Blocked(None)),
            true,
            reported(Some(true), false),
            (Some(true), true, false),
        ),
        // Background agents still run after `done`.
        (
            claude,
            Some(Done),
            true,
            reported(Some(true), false),
            (Some(true), false, false),
        ),
        (
            claude,
            None,
            true,
            reported(Some(true), false),
            (None, false, false),
        ),
        (
            pi,
            None,
            false,
            reported(Some(true), true),
            (Some(true), true, false),
        ),
        (
            pi,
            Some(Idle),
            true,
            reported(Some(true), true),
            (Some(false), true, false),
        ),
        // Any other program has only its program status.
        (
            None,
            Some(Blocked(None)),
            true,
            reported(None, false),
            (Some(true), true, false),
        ),
        (
            None,
            Some(Error),
            true,
            reported(None, false),
            (Some(false), false, false),
        ),
    ] {
        let output = Output {
            program_state: state,
            reports_program_status: seen,
            ..Output::default()
        };
        let mut status = output.status("session");
        output.report_activity(provider, &reported, &mut status);
        assert_eq!(
            (status.working, status.awaiting, status.outdated_cli),
            expected,
            "{provider:?} {state:?} {reported:?}"
        );
    }
}

#[test]
fn program_status_names_the_wait_and_how_the_turn_ended() {
    use crate::agent_sessions::program_status::ProgramState::{Blocked, Done, Error, Idle};
    use conversations::Provider::{Claude, Codex, Pi};
    for (provider, state, message, expected) in [
        (
            Some(Claude),
            Blocked(Some("permission")),
            Some("approve Bash: touch x"),
            (
                Some("permission"),
                Some("approve Bash: touch x"),
                None,
                None,
            ),
        ),
        // Escape: these agents end a finished turn with `done`.
        (
            Some(Claude),
            Idle,
            None,
            (None, None, Some("interrupted"), None),
        ),
        (Some(Pi), Done, None, (None, None, None, None)),
        // Codex and unknown programs end every turn with `idle`.
        (Some(Codex), Idle, None, (None, None, None, None)),
        (None, Idle, None, (None, None, None, None)),
        (
            Some(Pi),
            Error,
            Some("401 invalid key"),
            (None, None, Some("failed"), Some("401 invalid key")),
        ),
        (None, Error, None, (None, None, Some("failed"), None)),
    ] {
        let output = Output {
            program_state: Some(state),
            program_message: message.map(Into::into),
            reports_program_status: true,
            ..Output::default()
        };
        let mut status = output.status("session");
        let reported = conversations::Activity {
            working: None,
            awaiting: false,
            turn: None,
            model: None,
        };
        output.report_activity(provider, &reported, &mut status);
        assert_eq!(
            (
                status.awaiting_kind.as_deref(),
                status.awaiting_message.as_deref(),
                status.turn_end.as_deref(),
                status.failure_message.as_deref(),
            ),
            expected,
            "{provider:?} {state:?}"
        );
    }
}

#[test]
fn message_previews_fit_one_notification_line() {
    let long = "a".repeat(250);
    for (message, preview) in [
        (
            "  Done.\n\n\tAll   tests\u{7}pass ",
            Some("Done. All testspass".to_string()),
        ),
        (" \n\u{1b}\t", None),
        (long.as_str(), Some(format!("{}…", "a".repeat(199)))),
        (&long[..200], Some("a".repeat(200))),
    ] {
        assert_eq!(message_preview(message), preview, "{message:?}");
    }
}

#[test]
fn wsl_utf16_names_are_clean() {
    let bytes: Vec<u8> = "\u{feff}Ubuntu\r\nDebian\r\nUbuntu\r\n\0"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    assert_eq!(parse_wsl(&bytes).unwrap(), ["Ubuntu", "Debian"]);
    assert!(parse_wsl(&[1]).is_err());
    assert!(parse_wsl(&[0, 0xd8]).is_err());
    assert!(parse_wsl(&[]).unwrap().is_empty());
}
#[test]
fn wslenv_filters_only_linux_owned_paths() {
    assert_eq!(filtered_wslenv("PATH/lp:TEMP/p:TMP/p"), "");
    assert_eq!(
        filtered_wslenv("Token/u:paTh/lp:HOME/p:tmpDir/p:Keep/lw:home:temp:tmp"),
        "Token/u:Keep/lw"
    );
    assert_eq!(filtered_wslenv(""), "");
    assert_eq!(
        filtered_wslenv("MY_PATH/p:API_KEY:PATHNAME/l"),
        "MY_PATH/p:API_KEY:PATHNAME/l"
    );
}
#[test]
fn ps1_rejects_arguments_legacy_powershell_cannot_forward() {
    for arg in ["", "a\"b", "a b\\", "a\tb\\"] {
        assert!(!legacy_powershell_args_safe(&[arg.into()]), "{arg:?}");
    }
    assert!(legacy_powershell_args_safe(&[]));
    assert!(legacy_powershell_args_safe(&[
        "--version".into(),
        "a b".into(),
        "a\\".into(),
        "a'b".into(),
        "$() & ;".into()
    ]));
}
#[test]
fn windows_arguments_are_crt_quoted() {
    assert_eq!(windows_quote(""), "\"\"");
    assert_eq!(windows_quote("a b\\"), "\"a b\\\\\"");
    assert_eq!(windows_quote("a\"b"), "\"a\\\"b\"");
    assert_eq!(windows_quote("& %PATH% $()"), "\"& %PATH% $()\"");
}
#[cfg(unix)]
#[test]
fn conversation_environment_reaches_posix_cli_children() {
    let mut agent = session();
    agent.executable = "sh".into();
    agent.args = vec![
        "-c".into(),
        "printf '%s' \"$SORENO_CONVERSATION_METADATA\"".into(),
    ];
    let command = posix_command_with_environment(
        &agent,
        &[(
            "SORENO_CONVERSATION_METADATA".into(),
            "/tmp/sidecar with ' quote.json".into(),
        )],
        false,
    );
    let output = std::process::Command::new("sh")
        .args(["-c", &command])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8(output.stdout)
        .unwrap()
        .ends_with("/tmp/sidecar with ' quote.json"));
}
#[cfg(unix)]
#[test]
fn posix_environment_executes_paths_containing_equals() {
    use std::os::unix::fs::PermissionsExt;

    let root = unique_temp_path("soreno-posix-executable");
    let executable = root.join("cli=stable");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(
        &executable,
        "#!/bin/sh\nprintf '%s' \"$SORENO_TEST_VALUE\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();

    let mut agent = session();
    agent.executable = executable.to_string_lossy().into_owned();
    agent.args.clear();
    let command = posix_command_with_environment(
        &agent,
        &[("SORENO_TEST_VALUE".into(), "value with ' apostrophe".into())],
        false,
    );
    let output = std::process::Command::new("sh")
        .args(["-c", &command])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8(output.stdout)
        .unwrap()
        .ends_with("value with ' apostrophe"));
    // A service's own PATH finds its executable.
    agent.executable = "cli=stable".into();
    let command = posix_command_with_environment(
        &agent,
        &[
            ("PATH".into(), format!("{}:/usr/bin:/bin", root.display())),
            ("SORENO_TEST_VALUE".into(), "from path".into()),
        ],
        false,
    );
    let output = std::process::Command::new("sh")
        .args(["-c", &command])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8(output.stdout)
        .unwrap()
        .ends_with("from path"));
    // The `soreno` CLI's directory leads the PATH of an agent launch.
    let command = posix_command_with_environment(
        &agent,
        &[
            ("SORENO_BIN".into(), root.to_string_lossy().into_owned()),
            ("SORENO_TEST_VALUE".into(), "from soreno bin".into()),
        ],
        false,
    );
    let output = std::process::Command::new("sh")
        .args(["-c", &command])
        .env("PATH", "/usr/bin:/bin")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8(output.stdout)
        .unwrap()
        .ends_with("from soreno bin"));
    std::fs::remove_dir_all(root).unwrap();
}
#[cfg(unix)]
#[test]
fn conversation_tty_path_survives_closed_fds_and_setsid() {
    let mut agent = session();
    agent.executable = "sh".into();
    agent.args = vec![
            "-c".into(),
            "exec 3>&-; \"$1\" --ignored --exact agent_sessions::tests::conversation_detached_writer_helper --nocapture".into(),
            "soreno".into(),
            std::env::current_exe().unwrap().to_string_lossy().into_owned(),
        ];
    let command = posix_command_with_environment(
        &agent,
        &[
            ("SORENO_CONVERSATION_REMOTE".into(), "1".into()),
            ("SORENO_TEST_DETACHED_WRITER".into(), "1".into()),
        ],
        false,
    );
    let pair = native_pty_system().openpty(size(80, 24).unwrap()).unwrap();
    let mut reader = pair.master.try_clone_reader().unwrap();
    let mut pty_command = CommandBuilder::new("sh");
    pty_command.args(["-c", &command]);
    let mut child = pair.slave.spawn_command(pty_command).unwrap();
    // An exiting macOS session leader waits until its output is read, and unread output is lost
    // without EOF once the last slave closes: read while it runs and keep our slave open.
    let master = pair.master.as_raw_fd().unwrap();
    assert_ne!(
        unsafe {
            libc::fcntl(
                master,
                libc::F_SETFL,
                libc::fcntl(master, libc::F_GETFL) | libc::O_NONBLOCK,
            )
        },
        -1
    );
    let mut output = Vec::new();
    let mut buffer = [0; 4096];
    let status = loop {
        let exited = child.try_wait().unwrap();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => output.extend_from_slice(&buffer[..read]),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(error) => panic!("{error}"),
            }
        }
        if let Some(status) = exited {
            break status;
        }
        let mut readable = libc::pollfd {
            fd: master,
            events: libc::POLLIN,
            revents: 0,
        };
        unsafe { libc::poll(&mut readable, 1, 100) };
    };
    drop(pair.slave);
    assert!(status.success());
    assert!(output
        .windows(b"private-osc-bytes".len())
        .any(|window| window == b"private-osc-bytes"));
}
#[cfg(unix)]
#[test]
fn commands_use_and_validate_the_session_working_directory() {
    let root = unique_temp_path("soreno-service-cwd");
    let project_directory = root.join("project");
    let service_directory = root.join("service with ' quote");
    std::fs::create_dir_all(&project_directory).unwrap();
    std::fs::create_dir(&service_directory).unwrap();
    let mut saved_project = project();
    saved_project.path = project_directory.to_string_lossy().into();
    let mut service = session();
    service.kind = "service".into();
    service.service_id = Some("web".into());
    service.working_directory = Some(service_directory.to_string_lossy().into());

    let command =
        local_command_with_environment(&saved_project, &service, &[], None, false).unwrap();
    let argv = command
        .get_argv()
        .iter()
        .map(|arg| arg.to_string_lossy())
        .collect::<Vec<_>>();
    assert!(
        argv.iter().any(|arg| arg.contains("service with")),
        "{argv:?}"
    );

    service.working_directory = Some(root.join("missing").to_string_lossy().into());
    assert!(local_command_with_environment(&saved_project, &service, &[], None, false).is_err());

    let mut remote = ssh_project("remote");
    remote.path = "/srv/project".into();
    service.working_directory = Some("/srv/service dir's".into());
    let remote_command = |service: &AgentSession| {
        host_terminal_command(
            &remote,
            service,
            &[],
            remote.environment.ssh.as_ref().unwrap(),
            RemoteHost::Absent,
            Some("/home/u/.cache/soreno/host/0/soreno-host"),
            None,
            None,
            size(80, 24).unwrap(),
        )
    };
    let remote_argv = remote_command(&service)
        .unwrap()
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert!(
        remote_argv
            .last()
            .is_some_and(|arg| arg.contains("/srv/service dir") && !arg.contains("/srv/project")),
        "{remote_argv:?}"
    );
    service.working_directory = Some("relative".into());
    assert!(remote_command(&service).is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn missing_posix_working_directory_does_not_launch_service() {
    let root = unique_temp_path("soreno-missing-service-cwd");
    let marker = root.join("launched");
    std::fs::create_dir(&root).unwrap();
    let mut service = session();
    service.kind = "service".into();
    service.service_id = Some("web".into());
    service.working_directory = Some(root.join("missing").to_string_lossy().into());
    service.args = vec![
        "-c".into(),
        "printf launched > \"$1\"".into(),
        "soreno-service".into(),
        marker.to_string_lossy().into(),
    ];

    let output = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            &posix_command_in_with_environment(
                service.working_directory.as_deref().unwrap(),
                &service,
                &[],
                false,
            ),
        ])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(!marker.exists());
    std::fs::remove_dir(root).unwrap();
}

#[cfg(unix)]
#[test]
fn local_shells_write_the_project_history_file() {
    use std::io::Write;
    let mut terminal = session();
    terminal.executable.clear();
    terminal.args.clear();
    // macOS CI covers zsh behind the system zshrc that reassigns HISTFILE.
    for shell in ["/bin/bash", "/bin/zsh"] {
        if !Path::new(shell).exists() {
            continue;
        }
        let home = unique_temp_path("soreno-shell-history");
        std::fs::create_dir(&home).unwrap();
        // Some system zshrc leave SAVEHIST at 0; the zsh wrapper must reach an inherited ZDOTDIR.
        std::fs::create_dir(home.join("zdotdir")).unwrap();
        std::fs::write(home.join("zdotdir/.zshrc"), "SAVEHIST=100\n").unwrap();
        let environment =
            shell_history::prepare(&home.join("history"), "project", shell.ends_with("zsh"))
                .unwrap();
        let mut child = std::process::Command::new(shell)
            .args([
                "-ilc",
                &posix_command_in_with_environment(
                    home.to_str().unwrap(),
                    &terminal,
                    &environment,
                    false,
                ),
            ])
            .env_clear()
            .env("HOME", &home)
            .env("ZDOTDIR", home.join("zdotdir"))
            .env("SHELL", shell)
            .env("PATH", "/usr/bin:/bin")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"echo soreno-history\nexit\n")
            .unwrap();
        assert!(child.wait().unwrap().success(), "{shell}");
        let history = std::fs::read_to_string(&environment[0].1).unwrap_or_default();
        assert!(
            history.contains("echo soreno-history"),
            "{shell}: {history:?}"
        );
        std::fs::remove_dir_all(home).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn hostile_posix_arguments_are_data() {
    let args = [
        "",
        "a'b",
        "$(touch /never-created)",
        "x;exit 99",
        "\"quoted\"",
        "a\nb",
        "\\",
        "`id`",
    ];
    let mut session = session();
    session.executable = "/usr/bin/printf".into();
    session.args = std::iter::once("%s\\0")
        .chain(args)
        .map(str::to_owned)
        .collect();
    let output = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            &format!(
                "printf 'shell startup\\n'; {}",
                posix_command_with_environment(&session, &[], false)
            ),
        ])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        output.stdout,
        b"shell startup\n\x1b[H\x1b[2J\x1b[3J"
            .iter()
            .copied()
            .chain(args.iter().flat_map(|s| s.bytes().chain([0])))
            .collect::<Vec<_>>()
    );
}
#[cfg(unix)]
#[test]
fn default_shell_is_interactive_in_the_project_directory() {
    let root = unique_temp_path("soreno-terminal-io");
    let directory = root.join("project with ' quote");
    std::fs::create_dir_all(&directory).unwrap();
    let state = memory_state();
    let mut saved_project = project();
    saved_project.path = directory.to_string_lossy().into();
    state.save_project(saved_project).unwrap();
    let mut shell = session();
    shell.executable.clear();
    shell.args.clear();
    state.save_session(shell).unwrap();
    state.start("session", 80, 24, None).unwrap();
    state
        .write("session", "printf 'terminal-cwd:%s\\n' \"$PWD\"\n")
        .unwrap();
    let output = || terminal(&state, "session").unwrap().text();
    wait_for(|| output().contains(&format!("terminal-cwd:{}", directory.display())));
    state.write("session", "exit\n").unwrap();
    wait_for(|| state.statuses().unwrap()[0].state == "exited");
    assert_eq!(state.statuses().unwrap()[0].exit_code, Some(0));
    std::fs::remove_dir_all(root).unwrap();
}
#[cfg(unix)]
#[test]
fn a_restarted_shell_resumes_its_output_and_directory_unless_deleted() {
    // Canonical, as the shell's process reports it (macOS links /var to /private/var).
    let root = unique_temp_path("soreno-terminal-history");
    std::fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let project_directory = root.join("project");
    let moved = root.join("moved ' there");
    std::fs::create_dir(&project_directory).unwrap();
    std::fs::create_dir(&moved).unwrap();
    let database = root.join("agents.sqlite");
    let open = || AgentSessions::from_connection(Connection::open(&database).unwrap()).unwrap();
    let output = |state: &AgentSessions| terminal(state, "session").unwrap();
    let cwd = |state: &AgentSessions, directory: &Path| {
        state
            .write("session", "printf 'cwd:%s:\\n' \"$PWD\"\n")
            .unwrap();
        let expected = format!("cwd:{}:", directory.display());
        wait_for(|| {
            let terminal = output(state);
            terminal.text()[terminal.restored_end as usize..].contains(&expected)
        });
    };

    let state = open();
    let mut saved_project = project();
    saved_project.path = project_directory.to_string_lossy().into();
    state.save_project(saved_project).unwrap();
    let mut shell = session();
    shell.executable.clear();
    shell.args.clear();
    state.save_session(shell).unwrap();
    state.start("session", 80, 24, None).unwrap();
    state
        .write(
            "session",
            &format!(
                "cd {} && printf 'before-%s\\n' restart\n",
                crate::ssh::quote(&moved.to_string_lossy())
            ),
        )
        .unwrap();
    wait_for(|| output(&state).text().contains("before-restart"));
    drop(state);

    let state = open();
    state.start("session", 80, 24, None).unwrap();
    cwd(&state, &moved);
    let terminal = output(&state);
    let text = terminal.text();
    let (history, live) = text.split_at(terminal.restored_end as usize);
    assert!(history.contains("before-restart"), "{history:?}");
    assert!(
        !live.contains("\x1b[3J"),
        "the new run cleared the history: {live:?}"
    );

    state.write("session", "exit\n").unwrap();
    wait_for(|| state.statuses().unwrap()[0].state == "exited");
    state.start("session", 80, 24, None).unwrap();
    cwd(&state, &moved);

    state.stop("session").unwrap();
    wait_for(|| state.statuses().unwrap()[0].state == "exited");
    std::fs::remove_dir(&moved).unwrap();
    state.start("session", 80, 24, None).unwrap();
    cwd(&state, &project_directory);
    drop(state);
    std::fs::remove_dir_all(root).unwrap();
}
#[cfg(unix)]
#[test]
fn stopping_a_shell_keeps_its_command_history() {
    let root = unique_temp_path("soreno-shell-history");
    std::fs::create_dir_all(&root).unwrap();
    let history = root.join("history");
    let state = memory_state();
    let mut saved_project = project();
    saved_project.path = root.to_string_lossy().into();
    state.save_project(saved_project).unwrap();
    let mut shell = session();
    shell.executable.clear();
    shell.args.clear();
    state.save_session(shell).unwrap();
    state.start("session", 80, 24, None).unwrap();
    // Set after startup, so the user's rc files cannot redirect this history.
    state
        .write(
            "session",
            &format!(
                "HISTFILE={} HISTSIZE=100 SAVEHIST=100 HISTFILESIZE=100 HISTCONTROL= HISTIGNORE= PS1='history-ready> '\n\
                 unset PROMPT_COMMAND; [ -z \"$ZSH_VERSION\" ] || unsetopt inc_append_history share_history inc_append_history_time\n\
                 printf 'typed-%s\\n' command\n",
                crate::ssh::quote(&history.to_string_lossy())
            ),
        )
        .unwrap();
    // Waits for the prompt after the output, so SIGHUP does not land while the shell prepares it.
    wait_for(|| {
        terminal(&state, "session")
            .unwrap()
            .text()
            .split_once("typed-command")
            .is_some_and(|(_, after)| after.contains("history-ready>"))
    });
    let command = "printf 'typed-%s\\n' command";
    let unsaved = std::fs::read_to_string(&history).unwrap_or_default();
    assert!(!unsaved.contains(command), "{unsaved:?}");

    state.stop("session").unwrap();
    let saved = std::fs::read_to_string(&history).unwrap_or_default();
    assert!(saved.contains(command), "{saved:?}");
    drop(state);
    std::fs::remove_dir_all(root).unwrap();
}
#[cfg(unix)]
#[test]
fn launch_reports_a_missing_agent_executable_apart_from_agent_failures() {
    let root = unique_temp_path("soreno-missing-agent");
    std::fs::create_dir_all(&root).unwrap();
    let state = memory_state();
    let mut saved_project = project();
    saved_project.path = root.to_string_lossy().into();
    state.save_project(saved_project).unwrap();
    let mut agent = session();
    agent.executable = "soreno-agent-that-is-not-installed".into();
    agent.args.clear();
    state.save_session(agent.clone()).unwrap();

    state.start("session", 80, 24, None).unwrap();
    wait_for(|| state.statuses().unwrap()[0].state == "exited");
    assert!(state.statuses().unwrap()[0].missing_executable);

    agent.executable = "/bin/sh".into();
    agent.args = vec!["-c".into(), "exit 7".into()];
    state.save_session(agent).unwrap();
    state.start("session", 80, 24, None).unwrap();
    wait_for(|| state.statuses().unwrap()[0].exit_code == Some(7));
    assert!(!state.statuses().unwrap()[0].missing_executable);
    std::fs::remove_dir_all(root).unwrap();
}
