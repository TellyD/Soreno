use super::*;
use std::{
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    time::{Duration, Instant},
};

/// Installs this machine's embedded `soreno-host` in `home` as `host_install` does.
#[cfg(target_os = "linux")]
pub(in crate::agent_sessions) fn install_host(home: &Path) -> String {
    let bytes = std::fs::read(format!(
        "{}/host/bin/linux-{}/soreno-host",
        env!("CARGO_MANIFEST_DIR"),
        std::env::consts::ARCH
    ))
    .unwrap();
    let path = home
        .join(".cache/soreno/host")
        .join(format!("{:x}", Sha256::digest(&bytes)))
        .join("soreno-host");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    path.to_str().unwrap().into()
}

fn wait_until(what: &str, mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !check() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

struct Sandbox {
    home: PathBuf,
    shell: PathBuf,
}
impl Sandbox {
    fn new(name: &str) -> Self {
        let root = Path::new("/tmp").join(format!("soreno-rh-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let home = root.join("home");
        std::fs::create_dir_all(&home).unwrap();
        // Skips the login profiles of a real shell, which may print or set LANG.
        let shell = root.join("shell");
        std::fs::write(&shell, "#!/bin/sh\nshift\nexec /bin/sh -c \"$1\"\n").unwrap();
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).unwrap();
        Self { home, shell }
    }
    fn dir(&self, root: &str, session_id: &str) -> PathBuf {
        self.home
            .join(".cache/soreno")
            .join(root)
            .join(key(session_id))
    }
    /// The script as `crate::ssh::command` runs it on the server.
    fn command(&self, script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", script])
            .env_clear()
            .env("HOME", &self.home)
            .env("PATH", "/usr/bin:/bin")
            .env("SHELL", &self.shell);
        command
    }
    fn run(&self, script: &str) -> Output {
        self.command(script).stdin(Stdio::null()).output().unwrap()
    }
    fn probe(&self, root: &str, session_id: &str) -> RemoteHost {
        let output = self.run(&probe_body(root, session_id));
        assert!(output.status.success(), "{output:?}");
        parse_probe(&output.stdout).unwrap()
    }
    #[cfg(target_os = "linux")]
    fn host_path(&self) -> String {
        install_host(&self.home)
    }
    #[cfg(target_os = "linux")]
    #[allow(clippy::too_many_arguments)]
    fn spawn(
        &self,
        host: &str,
        kind: &str,
        root: &str,
        session_id: &str,
        listing: &str,
        prompt: Option<&str>,
        inner: &str,
    ) {
        let output = self.run(&spawn_lines(
            &quote(host),
            kind,
            root,
            session_id,
            listing,
            prompt,
            inner,
            DETACHED_SIZE,
        ));
        assert!(output.status.success(), "{output:?}");
    }
    #[cfg(target_os = "linux")]
    fn wait_ended(&self, root: &str, session_id: &str) -> Option<i32> {
        let mut code = None;
        wait_until("run ended", || match self.probe(root, session_id) {
            RemoteHost::Live => false,
            RemoteHost::Exited { code: ended, .. } => {
                code = Some(ended);
                true
            }
            RemoteHost::Absent => true,
        });
        code
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        // A failed test must not leave its masters running.
        let _ = self.run(
            r#"for d in "$HOME"/.cache/soreno/*/*; do read -r v k r e < "$d/host" 2>/dev/null && "$e" stop "$d"; done"#,
        );
        let _ = std::fs::remove_dir_all(self.home.parent().unwrap());
    }
}

#[test]
fn probe_answers_are_parsed_into_a_state_and_an_exit_code() {
    assert_eq!(parse_probe(b"absent").unwrap(), RemoteHost::Absent);
    assert_eq!(
        parse_probe(br#"{"state":"live","kind":"terminal","run":"r","clients":2}"#).unwrap(),
        RemoteHost::Live
    );
    let ended = parse_probe(
        br#"{"state":"exited","kind":"pipes","run":"0123456789abcdef0123456789abcdef","code":143}"#,
    )
    .unwrap();
    assert_eq!(
        ended,
        RemoteHost::Exited {
            run: 0x0123456789abcdef0123456789abcdef,
            code: 143
        }
    );
    assert!(!ended.running());
    assert_eq!(
        parse_probe(br#"{"state":"absent"}"#).unwrap(),
        RemoteHost::Absent
    );
    assert!(parse_probe(br#"{"state":"exited","run":"r","code":1}"#).is_err());
    assert!(parse_probe(br#"{"state":"dormant"}"#).is_err());
    assert!(parse_probe(b"Welcome to the server\nabsent").is_err());
}

#[test]
fn listed_runs_carry_their_state_code_and_activity() {
    let run = "0123456789abcdef0123456789abcdef";
    let output = format!(
        r#"[{{"key":"a","state":"live","kind":"terminal","run":"{run}","clients":0,"activity":"blocked","label":""}},
{{"key":"b","state":"live","kind":"terminal","run":"{run}","clients":1,"label":"older host"}},
{{"key":"c","state":"exited","kind":"terminal","run":"{run}","code":137,"label":""}},
{{"key":"d","state":"exited","kind":"terminal","run":"r","code":1,"label":""}}]"#
    );
    let runs = runs_of(parse_list(output.as_bytes()).unwrap());
    assert_eq!(
        runs["a"],
        RemoteRun {
            host: RemoteHost::Live,
            activity: Some("blocked".into())
        }
    );
    assert_eq!(runs["b"].activity, None);
    assert_eq!(
        runs["c"].host,
        RemoteHost::Exited {
            run: 0x0123456789abcdef0123456789abcdef,
            code: 137
        }
    );
    assert!(!runs.contains_key("d"));
    assert!(parse_list(b"Welcome\n[]").is_err());
}

#[test]
fn orphan_runs_are_the_live_runs_no_session_of_this_soreno_owns() {
    let owned = std::collections::HashSet::from([key("mine")]);
    let (lost, ended) = (key("lost"), key("ended"));
    let output = format!(
        r#"[{{"key":"{}","state":"live","kind":"terminal","run":"r","clients":0,"label":"devbox · Pro"}},
{{"key":"{lost}","state":"live","kind":"terminal","run":"r","clients":1,"label":"devbox · API"}},
{{"key":"{ended}","state":"exited","kind":"terminal","run":"r","code":0,"label":"devbox · Web"}},
{{"key":"../x","state":"live","kind":"terminal","run":"r","clients":0,"label":"x"}}]
"#,
        key("mine")
    );
    assert_eq!(
        parse_orphans(output.as_bytes(), &owned).unwrap(),
        [OrphanRun {
            key: lost,
            label: "devbox · API".into()
        }]
    );
    assert!(parse_orphans(b"[]", &owned).unwrap().is_empty());
    assert!(parse_orphans(b"Welcome\n[]", &owned).is_err());
    assert!(parse_orphans(br#"[{"key":"a","state":"live"}]"#, &owned).is_err());
    assert!(parse_orphans(b"[", &owned).is_err());
}

#[cfg(target_os = "linux")]
#[test]
fn orphan_runs_are_listed_from_the_server_and_stopped_by_key() {
    let sandbox = Sandbox::new("orphans");
    let none = sandbox.run(&list_script());
    assert!(none.status.success(), "{none:?}");
    assert!(parse_orphans(&none.stdout, &Default::default())
        .unwrap()
        .is_empty());
    let host = sandbox.host_path();
    for (id, label) in [("mine", "devbox · Pro"), ("lost", "devbox · API")] {
        let listing = listing_lines(label, None);
        sandbox.spawn(
            &host,
            "terminal",
            TERMINALS,
            id,
            &listing,
            None,
            "exec sleep 60",
        );
    }
    let owned = std::collections::HashSet::from([key("mine")]);
    let output = sandbox.run(&list_script());
    assert!(output.status.success(), "{output:?}");
    let orphans = parse_orphans(&output.stdout, &owned).unwrap();
    assert_eq!(
        orphans,
        [OrphanRun {
            key: key("lost"),
            label: "devbox · API".into()
        }]
    );
    let stopped = sandbox.run(&stop_keys_script(&[key("lost")]));
    assert!(stopped.status.success(), "{stopped:?}");
    assert!(!sandbox.dir(TERMINALS, "lost").exists());
    assert_eq!(sandbox.probe(TERMINALS, "mine"), RemoteHost::Live);
}

#[cfg(target_os = "linux")]
#[test]
fn the_server_list_reports_each_run_and_its_activity_in_one_script() {
    let sandbox = Sandbox::new("list");
    let host = sandbox.host_path();
    sandbox.spawn(
        &host,
        "terminal",
        TERMINALS,
        "web",
        "",
        None,
        "exec sleep 60",
    );
    let output = sandbox.run(&list_script());
    assert!(output.status.success(), "{output:?}");
    let runs = runs_of(parse_list(&output.stdout).unwrap());
    assert_eq!(
        runs[&key("web")],
        // A program that never reported has no activity, not `idle`.
        RemoteRun {
            host: RemoteHost::Live,
            activity: None
        }
    );
    assert!(!runs.contains_key(&key("never started")));
}

#[test]
fn a_directory_without_a_host_is_absent_without_any_command() {
    let sandbox = Sandbox::new("hostless");
    std::fs::create_dir_all(sandbox.dir(TERMINALS, "s")).unwrap();
    std::fs::write(sandbox.dir(TERMINALS, "s").join("label"), "Ancien\n").unwrap();
    // No `ps`, nor anything else: only shell builtins may answer.
    let empty = sandbox.home.join("empty");
    std::fs::create_dir(&empty).unwrap();
    for session_id in ["s", "never started"] {
        let output = sandbox
            .command(&probe_body(TERMINALS, session_id))
            .env("PATH", &empty)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(output.stdout, b"absent");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_started_run_is_attached_and_blocks_a_second_start_until_it_ends() {
    use soreno_host::protocol::{Frame, Kind};
    let sandbox = Sandbox::new("run");
    let host = sandbox.host_path();
    let granted = sandbox.run(&clipboard_directory_script(TERMINALS, "s"));
    let clipboard = PathBuf::from(clipboard_directory(granted.stdout, TERMINALS, "s").unwrap());
    std::fs::write(clipboard.join("stale"), "old").unwrap();
    let agent = "/home/u/.cache/soreno/agent.AbCd12345678";
    let start = |state| {
        terminal_script(
            &host,
            state,
            "s",
            "Soreno · \u{1b}[31mrevue\n",
            Some(agent),
            None,
            r#"printf 'taille %s\n' "$(stty size)"; read -r line; exit 7"#,
            (100, 30),
        )
    };

    let mut attach = sandbox
        .command(&start(RemoteHost::Absent))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    use crate::agent_sessions::host_client::{handshake, read, HostInput};
    let input = std::sync::Arc::new(HostInput::new(attach.stdin.take().unwrap()));
    let mut stdout = attach.stdout.take().unwrap();
    // The client side runs apart, so a silent host fails the test instead of hanging it.
    let (sender, frames) = std::sync::mpsc::channel();
    let (joined, attached) = std::sync::mpsc::channel();
    let client = input.clone();
    std::thread::spawn(move || {
        let _ = joined.send(handshake(&client, &mut stdout, Some((100, 30)), |_| 0));
        while let Ok(Some(frame)) = read(&mut stdout) {
            let _ = sender.send(frame);
        }
    });
    let attached = attached
        .recv_timeout(Duration::from_secs(10))
        .expect("no answer from soreno-host")
        .unwrap()
        .unwrap();
    assert_eq!(attached.kind, Kind::Terminal);
    let mut output = Vec::new();
    let next = || frames.recv_timeout(Duration::from_secs(10)).unwrap();
    while !String::from_utf8_lossy(&output).contains("taille 30 100") {
        if let Frame::Output { bytes, .. } = next() {
            output.extend(bytes);
        }
    }

    let directory = sandbox.dir(TERMINALS, "s");
    assert_eq!(
        std::fs::read_to_string(directory.join("label")).unwrap(),
        "Soreno · [31mrevue\n"
    );
    assert_eq!(
        std::fs::read_to_string(directory.join("agent")).unwrap(),
        format!("{agent}\n")
    );
    assert!(!clipboard.join("stale").exists());
    assert_eq!(
        std::fs::metadata(&clipboard).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(sandbox.probe(TERMINALS, "s"), RemoteHost::Live);
    // A second desktop, or the timer, never replaces the open run.
    assert_eq!(
        sandbox.run(&start(RemoteHost::Absent)).status.code(),
        Some(75)
    );
    let scheduled = format!(
        "h={}\n{}",
        quote(&host),
        scheduled_script("s", "Soreno", "true")
    );
    // Watched by its client, even a run that never reported is left alone.
    assert_eq!(sandbox.run(&scheduled).status.code(), Some(78));

    input.input(b"fin\r").unwrap();
    loop {
        match next() {
            Frame::Exit(code) => break assert_eq!(code, 7),
            Frame::Error(message) => panic!("{message}"),
            _ => {}
        }
    }
    attach.wait().unwrap();
    assert!(matches!(
        sandbox.probe(TERMINALS, "s"),
        RemoteHost::Exited { code: 7, .. }
    ));
}

#[cfg(target_os = "linux")]
#[test]
fn stop_kills_the_whole_run_and_removes_its_directory() {
    let sandbox = Sandbox::new("stop");
    let host = sandbox.host_path();
    // A live run whose binary another installation's gc removed stops with any installed one.
    let gone = sandbox.home.join(".cache/soreno/host").join("1".repeat(64));
    std::fs::create_dir_all(&gone).unwrap();
    std::fs::copy(&host, gone.join("soreno-host")).unwrap();
    let scheduled = format!(
        "h={}\n{}",
        quote(gone.join("soreno-host").to_str().unwrap()),
        scheduled_script(
            "s",
            "Soreno",
            r#"sleep 60 & printf '%s' $! > "$HOME/child"; wait"#
        )
    );
    let started = sandbox.run(&scheduled);
    assert!(started.status.success(), "{started:?}");
    assert_eq!(sandbox.probe(TERMINALS, "s"), RemoteHost::Live);
    let child = sandbox.home.join("child");
    wait_until("child started", || {
        std::fs::read_to_string(&child).is_ok_and(|pid| !pid.is_empty())
    });
    let child: libc::pid_t = std::fs::read_to_string(&child).unwrap().parse().unwrap();
    std::fs::remove_dir_all(&gone).unwrap();

    // With no installed copy left, the live run keeps the directory it is stopped through.
    let installed = sandbox.home.join(".cache/soreno/host");
    let aside = sandbox.home.join("host-aside");
    std::fs::rename(&installed, &aside).unwrap();
    let unstoppable = sandbox.run(&stop_script(&["s"]));
    assert!(!unstoppable.status.success(), "{unstoppable:?}");
    assert!(sandbox.dir(TERMINALS, "s").join("socket").exists());
    std::fs::rename(&aside, &installed).unwrap();
    assert_eq!(sandbox.probe(TERMINALS, "s"), RemoteHost::Live);

    // A Chat run lives under its own root, and an ended run's binary may be gone.
    sandbox.spawn(
        &host,
        "pipes",
        CONVERSATIONS,
        "chat",
        "",
        None,
        "exec sleep 60",
    );
    let stale = sandbox.dir(TERMINALS, "stale");
    std::fs::create_dir_all(&stale).unwrap();
    std::fs::write(
        stale.join("host"),
        format!(
            "1 terminal 0123456789abcdef0123456789abcdef {}/.cache/soreno/host/{}/soreno-host\n",
            sandbox.home.display(),
            "0".repeat(64)
        ),
    )
    .unwrap();
    std::fs::write(stale.join("code"), "0\n").unwrap();

    let stopped = sandbox.run(&stop_script(&["s", "chat", "stale", "never started"]));
    assert!(stopped.status.success(), "{stopped:?}");
    for directory in [
        sandbox.dir(TERMINALS, "s"),
        sandbox.dir(CONVERSATIONS, "chat"),
        stale,
    ] {
        assert!(!directory.exists(), "{directory:?} left behind");
    }
    // The program's own child went with its process group.
    wait_until("child killed", || unsafe { libc::kill(child, 0) } != 0);
}

#[cfg(target_os = "linux")]
#[test]
fn stop_lets_the_program_finish_its_term_handler() {
    let sandbox = Sandbox::new("stop-grace");
    let host = sandbox.host_path();
    let fifo = sandbox.home.join("fifo");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    // Read-write: neither end blocks on opening, even once the program is killed.
    let mut release = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&fifo)
        .unwrap();
    sandbox.spawn(
        &host,
        "pipes",
        CONVERSATIONS,
        "chat",
        "",
        None,
        r#"trap ': > "$HOME/term"; read x < "$HOME/fifo"; : > "$HOME/saved"; exit 0' TERM; : > "$HOME/ready"; while :; do sleep 1; done"#,
    );
    wait_until("program ready", || sandbox.home.join("ready").exists());
    let mut stop = sandbox.command(&stop_script(&["chat"])).spawn().unwrap();
    wait_until("program got TERM", || sandbox.home.join("term").exists());
    release.write_all(b"\n").unwrap();
    assert!(stop.wait().unwrap().success());
    assert!(sandbox.home.join("saved").exists());
}

#[cfg(target_os = "linux")]
#[test]
fn an_ended_run_reports_its_code_once_its_binary_was_removed() {
    let sandbox = Sandbox::new("gc-ended");
    let stale = sandbox.dir(TERMINALS, "s");
    std::fs::create_dir_all(&stale).unwrap();
    std::fs::write(
        stale.join("host"),
        format!(
            "1 terminal 0123456789abcdef0123456789abcdef {}/.cache/soreno/host/{}/soreno-host\n",
            sandbox.home.display(),
            "0".repeat(64)
        ),
    )
    .unwrap();
    std::fs::write(stale.join("code"), "3\n").unwrap();
    assert_eq!(sandbox.probe(TERMINALS, "s"), RemoteHost::Absent);
    sandbox.host_path();
    assert_eq!(
        sandbox.probe(TERMINALS, "s"),
        RemoteHost::Exited {
            run: 0x0123456789abcdef0123456789abcdef,
            code: 3
        }
    );
}

#[cfg(target_os = "linux")]
#[test]
fn a_new_chat_session_has_no_label_and_no_agent_pointer() {
    let sandbox = Sandbox::new("chat-label");
    let host = sandbox.host_path();
    let directory = sandbox.dir(CONVERSATIONS, "c");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("label"), "Ancien\n").unwrap();
    std::fs::write(directory.join("agent"), "/stale\n").unwrap();
    // Without a client the attach ends at once: only the started run matters here.
    sandbox.run(&conversation_script(
        &host,
        RemoteHost::Absent,
        "c",
        None,
        "true",
    ));
    assert!(directory.join("host").exists());
    assert!(!directory.join("label").exists());
    assert!(!directory.join("agent").exists());
}

#[test]
fn attaching_relabels_the_session_even_when_its_host_is_gone() {
    let sandbox = Sandbox::new("relabel");
    let directory = sandbox.dir(TERMINALS, "s");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("agent"), "/stale\n").unwrap();
    let output = sandbox.run(&terminal_script(
        "h",
        RemoteHost::Live,
        "s",
        "Renommée",
        None,
        None,
        "true",
        (80, 24),
    ));
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("soreno-host not found"));
    assert_eq!(
        std::fs::read_to_string(directory.join("label")).unwrap(),
        "Renommée\n"
    );
    assert!(!directory.join("agent").exists());
}

#[test]
fn renaming_replaces_the_label_only_in_an_existing_session_directory() {
    let sandbox = Sandbox::new("rename");
    assert!(sandbox
        .run(&label_script("s", "Soreno · revue"))
        .status
        .success());
    assert!(!sandbox.dir(TERMINALS, "s").exists());

    let label = sandbox.dir(TERMINALS, "s").join("label");
    std::fs::create_dir_all(sandbox.dir(TERMINALS, "s")).unwrap();
    std::fs::write(&label, "Ancien\n").unwrap();
    let renamed = sandbox.run(&label_script("s", "Soreno · \u{1b}[31mrevue\n"));
    assert!(renamed.status.success());
    assert_eq!(
        std::fs::read_to_string(&label).unwrap(),
        "Soreno · [31mrevue\n"
    );
}

#[cfg(target_os = "linux")]
#[test]
fn launches_run_the_shell_with_a_utf8_charset_under_a_posix_locale() {
    for (case, lc_all) in [None, Some("C")].into_iter().enumerate() {
        let sandbox = Sandbox::new(&format!("locale{case}"));
        let host = sandbox.host_path();
        std::fs::write(
            &sandbox.shell,
            "#!/bin/sh\nexec /bin/bash --noprofile --norc \"$@\"\n",
        )
        .unwrap();
        let mut command = sandbox.command(&spawn_lines(
            &quote(&host),
            "terminal",
            TERMINALS,
            "s",
            "",
            None,
            "locale charmap > \"$HOME/charmap\"",
            DETACHED_SIZE,
        ));
        if let Some(lc_all) = lc_all {
            command.env("LC_ALL", lc_all);
        }
        assert!(command.output().unwrap().status.success());
        sandbox.wait_ended(TERMINALS, "s");
        let charmap = std::fs::read_to_string(sandbox.home.join("charmap")).unwrap();
        assert_eq!(charmap, "UTF-8\n", "LC_ALL={lc_all:?}");
    }
}

fn prompt_directory(sandbox: &Sandbox) -> PathBuf {
    let output = sandbox.run("umask 077; mktemp -d /tmp/soreno-agent-XXXXXXXXXX");
    assert!(output.status.success());
    let directory = PathBuf::from(String::from_utf8(output.stdout).unwrap().trim_end());
    std::fs::write(directory.join("issue.md"), "# Issue").unwrap();
    directory
}

#[cfg(target_os = "linux")]
#[test]
fn a_run_removes_its_prompt_directory_when_it_ends_even_unattached() {
    for (kind, root) in [("terminal", TERMINALS), ("pipes", CONVERSATIONS)] {
        let sandbox = Sandbox::new(kind);
        let host = sandbox.host_path();
        let prompt = prompt_directory(&sandbox);
        let path = prompt.to_str().unwrap();
        let inner = format!("test -f {}/issue.md && : > \"$HOME/seen\"", quote(path));
        sandbox.spawn(&host, kind, root, "s", "", Some(path), &inner);
        assert_eq!(sandbox.wait_ended(root, "s"), Some(0));
        assert!(!prompt.exists(), "{path} left behind");
        assert!(
            sandbox.home.join("seen").exists(),
            "run saw no prompt files"
        );
    }
}

#[cfg(target_os = "linux")]
#[test]
fn stopping_or_relaunching_removes_a_killed_run_prompt_directory_only() {
    let sandbox = Sandbox::new("prompt-stale");
    let host = sandbox.host_path();
    let record = |path: &Path| {
        std::fs::create_dir_all(sandbox.dir(TERMINALS, "s")).unwrap();
        std::fs::write(
            sandbox.dir(TERMINALS, "s").join("prompt"),
            format!("{}\n", path.display()),
        )
        .unwrap();
    };
    let stopped = prompt_directory(&sandbox);
    record(&stopped);
    assert!(sandbox.run(&stop_script(&["s"])).status.success());
    assert!(!stopped.exists());

    let killed = prompt_directory(&sandbox);
    record(&killed);
    sandbox.spawn(&host, "terminal", TERMINALS, "s", "", None, "true");
    assert!(!killed.exists());

    // Only a directory named like `upload_prompt_files`' is ever removed.
    let foreign = sandbox.home.join("soreno-agent-AbCd123456");
    std::fs::create_dir_all(&foreign).unwrap();
    record(&foreign);
    assert!(sandbox.run(&stop_script(&["s"])).status.success());
    assert!(foreign.exists());
}

#[test]
fn attach_command_targets_the_session_from_any_local_shell() {
    let mut connection = SshConnection {
        host: "devbox".into(),
        user: None,
        port: None,
        identity_file: Some("/home/me/.ssh/id_ed25519".into()),
        host_key: None,
    };
    assert_eq!(
        attach_command(&connection, "s"),
        format!("ssh -t devbox .cache/soreno/bin/soreno-attach {}", key("s"))
    );
    connection.user = Some("CORP\\dev".into());
    connection.port = Some(2222);
    assert_eq!(
        attach_command(&connection, "s"),
        format!(
            "ssh -t -p 2222 -l \"CORP\\dev\" devbox .cache/soreno/bin/soreno-attach {}",
            key("s")
        )
    );
}

#[test]
fn clipboard_directory_must_belong_to_the_session() {
    let expected = format!("/home/u/.cache/soreno/sessions/{}/clipboard", key("s"));
    assert_eq!(
        clipboard_directory(expected.clone().into_bytes(), TERMINALS, "s").unwrap(),
        expected
    );
    let other = format!("/home/u/.cache/soreno/sessions/{}/clipboard", key("t"));
    assert!(clipboard_directory(other.into_bytes(), TERMINALS, "s").is_err());
    let chat = format!("/home/u/.cache/soreno/conversations/{}/clipboard", key("s"));
    assert!(clipboard_directory(chat.into_bytes(), TERMINALS, "s").is_err());
    assert!(clipboard_directory(expected.as_bytes()[1..].to_vec(), TERMINALS, "s").is_err());
    let control = format!("/home/u\n/.cache/soreno/sessions/{}/clipboard", key("s"));
    assert!(clipboard_directory(control.into_bytes(), TERMINALS, "s").is_err());
}

#[test]
fn the_clipboard_directory_is_never_created_through_a_link() {
    let sandbox = Sandbox::new("clipboard");
    let directory = sandbox.dir(TERMINALS, "s");
    std::fs::create_dir_all(&directory).unwrap();
    let elsewhere = sandbox.home.join("elsewhere");
    std::fs::create_dir(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, directory.join("clipboard")).unwrap();
    assert!(!sandbox
        .run(&clipboard_directory_script(TERMINALS, "s"))
        .status
        .success());
}

const ATTACH_HELPER: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/src/agent_sessions/remote_attach.sh"
);

#[test]
fn soreno_attach_needs_a_terminal() {
    let sandbox = Sandbox::new("attach-notty");
    for args in [&[][..], &[key("s").as_str()]] {
        let output = sandbox
            .command("exec /bin/sh \"$0\" \"$@\"")
            .arg(ATTACH_HELPER)
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(
            String::from_utf8(output.stderr).unwrap(),
            "soreno-attach: a terminal is required (ssh -t).\n"
        );
    }
}

/// `soreno-attach` in a terminal, as `ssh -t` runs it.
struct Terminal {
    child: Box<dyn portable_pty::Child + Send + Sync>,
    writer: Box<dyn std::io::Write + Send>,
    screen: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
}
impl Terminal {
    fn new(sandbox: &Sandbox, args: &[&str], own: Option<&Path>) -> Self {
        use portable_pty::{native_pty_system, CommandBuilder, PtySize};
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut command = CommandBuilder::new("/bin/sh");
        command.arg(ATTACH_HELPER);
        command.args(args);
        command.env_clear();
        command.env("HOME", &sandbox.home);
        command.env("PATH", "/usr/bin:/bin");
        if let Some(own) = own {
            command.env("SORENO_HOST_SESSION", own);
        }
        let child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let writer = pair.master.take_writer().unwrap();
        let screen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let shared = screen.clone();
        let master = pair.master;
        std::thread::spawn(move || {
            // Keeps the terminal open until its last output is read.
            let _master = master;
            let mut chunk = [0; 4096];
            while let Ok(count @ 1..) = std::io::Read::read(&mut reader, &mut chunk) {
                shared.lock().unwrap().extend_from_slice(&chunk[..count]);
            }
        });
        Self {
            child,
            writer,
            screen,
        }
    }
    fn screen(&self) -> String {
        String::from_utf8_lossy(&self.screen.lock().unwrap()).into_owned()
    }
    fn shows(&self, text: &str) {
        wait_until(&format!("{text:?} in {:?}", self.screen()), || {
            self.screen().contains(text)
        });
    }
    fn send(&mut self, bytes: &[u8]) {
        self.writer.write_all(bytes).unwrap();
        self.writer.flush().unwrap();
    }
    fn exit_code(&mut self) -> u32 {
        let mut status = None;
        wait_until("soreno-attach exited", || {
            status = self.child.try_wait().unwrap();
            status.is_some()
        });
        status.unwrap().exit_code()
    }
}

#[test]
fn soreno_attach_refuses_an_invalid_session_key() {
    let sandbox = Sandbox::new("attach-key");
    let upper = key("s").to_uppercase();
    for argument in ["../../etc", "0123", upper.as_str()] {
        let mut terminal = Terminal::new(&sandbox, &[argument], None);
        terminal.shows("soreno-attach: invalid session.");
        assert_eq!(terminal.exit_code(), 1);
    }
    let mut terminal = Terminal::new(&sandbox, &[&key("s")], None);
    terminal.shows("soreno-attach: session not found or stopped.");
    assert_eq!(terminal.exit_code(), 1);
}

#[cfg(target_os = "linux")]
#[test]
fn soreno_attach_lists_live_runs_but_its_own_and_attaches_the_chosen_one() {
    let sandbox = Sandbox::new("attach-menu");
    let host = sandbox.host_path();
    let mut terminal = Terminal::new(&sandbox, &[], None);
    terminal.shows("soreno-attach: no active Soreno session on this server.");
    assert_eq!(terminal.exit_code(), 1);

    sandbox.spawn(
        &host,
        "terminal",
        TERMINALS,
        "s",
        &listing_lines("Revue", None),
        None,
        "printf 'prêt\\n'; exec cat",
    );
    sandbox.spawn(
        &host,
        "terminal",
        TERMINALS,
        "own",
        &listing_lines("Ici", None),
        None,
        "exec cat",
    );
    sandbox.spawn(
        &host,
        "terminal",
        TERMINALS,
        "ended",
        &listing_lines("Finie", None),
        None,
        "true",
    );
    sandbox.wait_ended(TERMINALS, "ended");
    // Chat runs are not listed: nothing a terminal can show.
    sandbox.spawn(&host, "pipes", CONVERSATIONS, "chat", "", None, "exec cat");

    let own = sandbox.dir(TERMINALS, "own");
    let mut terminal = Terminal::new(&sandbox, &[], Some(&own));
    terminal.shows("Session to attach (1-1, q to quit): ");
    let screen = terminal.screen();
    assert!(screen.contains(" 1  Revue\r\n"), "{screen}");
    assert!(
        !screen.contains("Ici") && !screen.contains("Finie"),
        "{screen}"
    );
    terminal.send(b"1\r");
    terminal.shows("Ctrl+\\ to detach without stopping the session.");
    terminal.shows("prêt");
    terminal.send(b"\x1c");
    assert_eq!(terminal.exit_code(), 0);
    assert_eq!(sandbox.probe(TERMINALS, "s"), RemoteHost::Live);
}
