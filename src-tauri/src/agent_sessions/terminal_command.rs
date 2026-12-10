#[cfg(windows)]
use super::windows_command;
use super::{
    remote_host, remote_legacy, validate_local_directory, AgentProject, AgentSession, RemoteHost,
    Result, SshConnection, MISSING_EXECUTABLE_EXIT_CODE,
};
use portable_pty::{CommandBuilder, PtySize};

/// `export`s for a posix launch, run after its login profile; `SORENO_BIN` leads its `PATH`.
pub(super) fn exports(environment: &[(String, String)]) -> String {
    // shortcut: a manifest env naming a readonly shell variable (UID, EUID, PPID under Bash) fails its export and the service keeps the shell's value; reject those names if a manifest needs them.
    let mut exports = environment
        .iter()
        .map(|(key, value)| format!("export {key}={}; ", crate::ssh::quote(value)))
        .collect::<String>();
    if environment.iter().any(|(key, _)| key == "SORENO_BIN") {
        exports.push_str("export PATH=\"$SORENO_BIN:$PATH\"; ");
    }
    exports
}
pub(super) fn posix_command_with_environment(
    session: &AgentSession,
    environment: &[(String, String)],
    keep_screen: bool,
) -> String {
    let exports = exports(environment);
    // Clear the startup display after login/cd hooks, before any CLI output; the grid moves a
    // cleared screen into history, so `3J` drops it too (no scrollbar while the CLI starts).
    // A restored history stays on screen above the new run instead.
    let clear = if keep_screen {
        ""
    } else {
        "printf '\\033[H\\033[2J\\033[3J'; "
    };
    if session.executable.is_empty() {
        // The zsh wrapper of shell_history restores the ZDOTDIR this login shell would export.
        let zdotdir = if environment.iter().any(|(key, _)| key == "ZDOTDIR") {
            "SORENO_ZDOTDIR=$(printenv ZDOTDIR || :); export SORENO_ZDOTDIR; "
        } else {
            ""
        };
        return format!("{clear}{zdotdir}{exports}exec \"${{SHELL:-/bin/bash}}\" -il");
    }
    let remote_conversation = environment
        .iter()
        .any(|(key, value)| key == "SORENO_CONVERSATION_REMOTE" && value == "1");
    let command = std::iter::once(&session.executable)
        .chain(&session.args)
        .map(|word| crate::ssh::quote(word))
        .collect::<Vec<_>>()
        .join(" ");
    // Exports first: a service's own `PATH` may be what finds its executable.
    format!(
        "{exports}command -v {} >/dev/null 2>&1 || exit {MISSING_EXECUTABLE_EXIT_CODE}; {clear}{}exec {command}",
        crate::ssh::quote(&session.executable),
        if remote_conversation {
            "SORENO_CONVERSATION_OUTPUT=$(tty) || exit; export SORENO_CONVERSATION_OUTPUT; "
        } else {
            ""
        }
    )
}
pub(super) fn posix_command_in_with_environment(
    directory: &str,
    session: &AgentSession,
    environment: &[(String, String)],
    keep_screen: bool,
) -> String {
    format!(
        "cd -- {} || exit; {}",
        crate::ssh::quote(directory),
        posix_command_with_environment(session, environment, keep_screen)
    )
}
fn terminal_label(project: &AgentProject, session: &AgentSession) -> String {
    format!("{} · {}", project.name, session.display_name())
}
/// The SSH attach of a terminal run under `soreno-host`, which starts it when `host` is absent.
#[allow(clippy::too_many_arguments)]
pub(super) fn host_terminal_command(
    project: &AgentProject,
    session: &AgentSession,
    environment: &[(String, String)],
    connection: &SshConnection,
    host: RemoteHost,
    binary: Option<&str>,
    remote_agent: Option<&str>,
    remote_prompt: Option<&str>,
    size: PtySize,
) -> Result<std::process::Command> {
    let directory = session
        .working_directory
        .as_deref()
        .unwrap_or(&project.path);
    crate::ssh::validate_path(directory)?;
    let script = remote_host::terminal_script(
        binary.ok_or("Chemin soreno-host distant inconnu.")?,
        host,
        &session.id,
        &terminal_label(project, session),
        remote_agent,
        remote_prompt,
        &posix_command_in_with_environment(directory, session, environment, false),
        (size.cols, size.rows),
    )?;
    crate::ssh::command(connection, &script)
}
pub(super) fn local_command_with_environment(
    project: &AgentProject,
    session: &AgentSession,
    environment: &[(String, String)],
    remote_agent: Option<&str>,
    keep_screen: bool,
) -> Result<CommandBuilder> {
    let directory = session
        .working_directory
        .as_deref()
        .unwrap_or(&project.path);
    // A live dtach run started before soreno-host: attached through a remote terminal.
    if project.environment.kind == "ssh" {
        let connection = project.environment.ssh_connection()?;
        return remote_legacy::terminal_command(
            connection,
            &session.id,
            &remote_host::listing_lines(&terminal_label(project, session), remote_agent),
            session.executable.is_empty(),
        );
    }
    validate_local_directory(directory)?;
    #[cfg(unix)]
    let mut command = {
        let mut command = CommandBuilder::new(local_shell());
        command.args([
            "-ilc",
            &posix_command_in_with_environment(directory, session, environment, keep_screen),
        ]);
        command.env("TERM", "xterm-256color");
        command
    };
    #[cfg(windows)]
    let mut command = windows_command(session)?;
    // The PowerShell shell starts without clearing the screen.
    #[cfg(windows)]
    let _ = keep_screen;
    #[cfg(windows)]
    for (key, value) in environment {
        command.env(key, value);
    }
    command.cwd(directory);
    Ok(command)
}
#[cfg(unix)]
pub(super) fn local_shell() -> std::ffi::OsString {
    CommandBuilder::new("/bin/bash")
        .get_env("SHELL")
        .unwrap_or_else(|| std::ffi::OsStr::new("/bin/bash"))
        .to_owned()
}
