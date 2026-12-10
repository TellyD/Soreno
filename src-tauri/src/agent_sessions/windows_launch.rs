#[cfg(all(windows, test))]
use super::lock;
#[cfg(windows)]
use super::posix_command_in_with_environment;
#[cfg(any(windows, test))]
use super::Result;
#[cfg(windows)]
use super::{
    host_wslenv, probe_output, require_wsl_distribution, validate_linux_path, AgentProject,
};
#[cfg(any(windows, test))]
use super::{AgentSession, MISSING_EXECUTABLE_EXIT_CODE};
use base64::{engine::general_purpose::STANDARD, Engine};
#[cfg(any(windows, test))]
use portable_pty::CommandBuilder;
#[cfg(all(windows, test))]
use std::{collections::VecDeque, sync::Mutex};

/// After `exec env [VAR=value…]`: records the run's pid in the control directory `$1`, then
/// runs `$2` in the login shell under the run token. A stopped run's gate refuses the launch.
#[cfg(windows)]
pub(super) const WSL_RUN_GATE: &str = r#""SORENO_AGENT_RUN=$1" sh -c 'printf "%s\n" "$$" > "$1/pid" || exit; exec "${SHELL:-/bin/bash}" -ilc "$2"' soreno "$1" "$2""#;
#[cfg(windows)]
pub(super) struct WslRun {
    pub(super) distribution: String,
    pub(super) directory: String,
    pub(super) stopped: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    pub(super) stop_results: Option<Mutex<VecDeque<Result<()>>>>,
}
#[cfg(windows)]
impl WslRun {
    pub(super) fn prepare(project: &AgentProject, directory: &str) -> Result<Self> {
        let distribution = project
            .environment
            .distribution
            .as_deref()
            .ok_or("Choisissez une distribution WSL.")?;
        require_wsl_distribution(distribution)?;
        validate_linux_path(directory)?;
        let mut probe = std::process::Command::new("wsl.exe");
        probe.args(["--distribution", distribution, "--cd", directory, "--exec", "sh", "-c",
            "test -d \"$1\" && test \"$(pwd -P)\" = \"$(cd -- \"$1\" && pwd -P)\" && test -x /bin/kill && mktemp -d /tmp/soreno-agent.XXXXXXXXXXXX", "soreno", directory]);
        let directory = String::from_utf8(probe_output(probe)?)
            .map_err(|e| e.to_string())?
            .trim()
            .to_owned();
        if !directory.starts_with("/tmp/soreno-agent.")
            || directory.chars().any(char::is_whitespace)
        {
            return Err(
                "WSL : création du répertoire de contrôle impossible. Vérifiez /bin/kill et /tmp."
                    .into(),
            );
        }
        Ok(Self {
            distribution: distribution.into(),
            directory,
            stopped: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            stop_results: None,
        })
    }
    pub(super) fn command(
        &self,
        project: &AgentProject,
        session: &AgentSession,
        environment: &[(String, String)],
        keep_screen: bool,
    ) -> CommandBuilder {
        let directory = session
            .working_directory
            .as_deref()
            .unwrap_or(&project.path);
        let mut command = CommandBuilder::new("wsl.exe");
        command.env("WSLENV", host_wslenv());
        command.env_remove("WSL_UTF8");
        // Keep WSL's controlling terminal; setsid would detach it. The private
        // run token identifies this CLI and its descendants across Linux groups.
        command.args([
            "--distribution",
            &self.distribution,
            "--cd",
            directory,
            "--exec",
            "sh",
            "-c",
            &format!("exec env TERM=xterm-256color {WSL_RUN_GATE}"),
            "soreno",
            &self.directory,
            &posix_command_in_with_environment(directory, session, environment, keep_screen),
        ]);
        command
    }
    pub(super) fn stop(&self) -> Result<()> {
        use std::sync::atomic::Ordering;
        if self.stopped.load(Ordering::Acquire) {
            return Ok(());
        }
        #[cfg(test)]
        if let Some(results) = &self.stop_results {
            lock(results)?.pop_front().unwrap_or(Ok(()))?;
            self.stopped.store(true, Ordering::Release);
            return Ok(());
        }
        let mut command = std::process::Command::new("wsl.exe");
        command.args(["--distribution", &self.distribution, "--exec", "sh", "-c", r#"
# Atomic rename closes the launch gate before looking for processes. A delayed
# launch cannot write its pidfile and must exit without executing the CLI.
if [ -d "$1" ]; then mv -- "$1" "$1.stopping" || exit 1; fi
[ -d "$1.stopping" ] || exit 0
if [ -s "$1.stopping/pid" ]; then
  read -r pid < "$1.stopping/pid"
  case "$pid" in ''|*[!0-9]*) exit 1;; esac
  # Verify identity before signaling: a naturally exited PID may be reused.
  if [ -r "/proc/$pid/environ" ] && tr '\000' '\n' < "/proc/$pid/environ" | grep -Fxq "SORENO_AGENT_RUN=$1"; then
    /bin/kill -KILL -- "$pid" 2>/dev/null || true
  fi
fi
# Catch remaining descendants even when the CLI already exited or a job changed
# process groups. Only processes inheriting this private run token are targeted.
for proc in /proc/[0-9]*; do
  if grep -zFxq "SORENO_AGENT_RUN=$1" "$proc/environ" 2>/dev/null; then
    /bin/kill -KILL -- "${proc##*/}" 2>/dev/null || true
  fi
done
rm -f -- "$1.stopping/pid"; rmdir -- "$1.stopping"
"#, "soreno", &self.directory]);
        probe_output(command)?;
        self.stopped.store(true, Ordering::Release);
        Ok(())
    }
}
#[cfg(windows)]
impl Drop for WslRun {
    fn drop(&mut self) {
        if let Err(error) = self.stop() {
            eprintln!("Nettoyage WSL : {error}");
        }
    }
}

#[cfg(any(windows, test))]
pub(super) fn windows_quote(word: &str) -> String {
    // Windows CRT argv encoding, including trailing slashes and literal quotes.
    let mut result = String::from("\"");
    let mut slashes = 0;
    for ch in word.chars() {
        if ch == '\\' {
            slashes += 1;
            continue;
        }
        result.extend(std::iter::repeat_n(
            '\\',
            if ch == '"' { slashes * 2 + 1 } else { slashes },
        ));
        slashes = 0;
        result.push(ch);
    }
    result.extend(std::iter::repeat_n('\\', slashes * 2));
    result.push('"');
    result
}
#[cfg(any(windows, test))]
pub(super) fn legacy_powershell_args_safe(args: &[String]) -> bool {
    // Windows PowerShell 5.1 shims re-serialize @args before calling a native CLI.
    // These values cannot round-trip reliably; the direct .exe path uses CRT quoting.
    args.iter().all(|arg| {
        !arg.is_empty()
            && !arg.contains('"')
            && !(arg.ends_with('\\') && arg.chars().any(char::is_whitespace))
    })
}
/// Reports the location as OSC 7 at each prompt, after the profile defined it: PowerShell's
/// process directory does not follow `Set-Location`.
#[cfg(any(windows, test))]
const POWERSHELL_DIRECTORY_PROMPT: &str = r#"$global:SorenoPrompt = $function:prompt
function global:prompt {
  $prompt = & $global:SorenoPrompt
  $location = $executionContext.SessionState.Path.CurrentLocation
  if ($location.Provider.Name -eq 'FileSystem') {
    [Console]::Write(([string][char]27) + ']7;' + ([Uri]$location.ProviderPath).AbsoluteUri + ([string][char]7))
  }
  $prompt
}"#;
#[cfg(any(windows, test))]
pub(super) fn windows_command(session: &AgentSession) -> Result<CommandBuilder> {
    if session.executable.is_empty() {
        let mut command = CommandBuilder::new("powershell.exe");
        command.args([
            "-NoLogo",
            "-NoExit",
            "-EncodedCommand",
            &powershell_encoded_command(POWERSHELL_DIRECTORY_PROMPT),
        ]);
        return Ok(command);
    }
    let mut command = CommandBuilder::new("powershell.exe");
    command.args([
        "-NoLogo",
        "-EncodedCommand",
        &windows_launcher(&session.executable, &session.args, false)?,
    ]);
    Ok(command)
}
/// `-EncodedCommand` resolving `executable` like a shell (.exe or .ps1), exiting 209 if absent.
/// `piped` keeps stdout clean and UTF-8 for a JSON stream instead of clearing a terminal.
#[cfg(any(windows, test))]
pub(crate) fn windows_launcher(executable: &str, args: &[String], piped: bool) -> Result<String> {
    let payload = STANDARD.encode(serde_json::to_vec(&serde_json::json!({ "executable": executable, "args": args, "ps1ArgsSafe": legacy_powershell_args_safe(args), "nativeArgs": args.iter().map(|s| windows_quote(s)).collect::<Vec<_>>().join(" ") })).map_err(|e| e.to_string())?);
    let prelude = if piped {
        "[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false"
    } else {
        "[Console]::Write(([string][char]27) + '[H' + ([string][char]27) + '[2J' + ([string][char]27) + '[3J')"
    };
    // Payload is base64, not PowerShell source. No execution-policy bypass.
    // .cmd/.bat require cmd's second parser: reject rather than risk injection.
    let script = format!(
        r#"$ErrorActionPreference='Stop'; try {{
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{payload}')) | ConvertFrom-Json
$c = Get-Command -Name ([Management.Automation.WildcardPattern]::Escape($p.executable)) -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $c) {{ exit {MISSING_EXECUTABLE_EXIT_CODE} }}
$ext = [IO.Path]::GetExtension($c.Path)
if ($ext -in '.cmd','.bat') {{ throw 'Utilisez le lanceur .ps1 ou .exe, pas .cmd/.bat (arguments non sûrs via cmd).' }}
{prelude}
if ($ext -eq '.ps1') {{
  if (-not $p.ps1ArgsSafe) {{ throw 'Arguments non représentables via .ps1 sous Windows PowerShell 5.1 (vide, guillemet double ou espace avec antislash final). Utilisez un exécutable .exe direct ou WSL.' }}
  $a = @($p.args); & $c.Path @a; if ($null -eq $LASTEXITCODE) {{ exit 0 }}; exit $LASTEXITCODE
}}
$i = New-Object Diagnostics.ProcessStartInfo
$i.FileName = $c.Path; $i.Arguments = $p.nativeArgs; $i.UseShellExecute = $false; $i.WorkingDirectory = (Get-Location).Path
$child = [Diagnostics.Process]::Start($i); $child.WaitForExit(); exit $child.ExitCode
}} catch {{ [Console]::Error.WriteLine($_); exit 1 }}"#
    );
    Ok(powershell_encoded_command(&script))
}
/// `-EncodedCommand` takes base64 of UTF-16LE.
pub(super) fn powershell_encoded_command(script: &str) -> String {
    STANDARD.encode(
        script
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>(),
    )
}
/// CreateProcessW rejects command lines above 32 767 UTF-16 units, terminator included.
#[cfg(any(windows, test))]
const WINDOWS_COMMAND_LINE_LIMIT: usize = 32_767;
#[cfg(any(windows, test))]
pub(super) fn ensure_windows_command_line(command: &CommandBuilder, group: bool) -> Result<()> {
    // The program is resolved to a full path at spawn: reserve MAX_PATH for it.
    let length = 260
        + command
            .get_argv()
            .iter()
            .skip(1)
            .map(|arg| windows_quote(&arg.to_string_lossy()).encode_utf16().count() + 1)
            .sum::<usize>();
    if length < WINDOWS_COMMAND_LINE_LIMIT {
        return Ok(());
    }
    Err(if group {
        "La commande de l’agent de groupe dépasse la limite de Windows (32 767 caractères). Retirez des dépôts du groupe ou raccourcissez leurs chemins."
    } else {
        "La commande de lancement dépasse la limite de Windows (32 767 caractères). Raccourcissez les arguments de la session."
    }
    .into())
}
