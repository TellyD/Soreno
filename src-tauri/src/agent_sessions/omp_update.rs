//! Runs the `omp` of a project's conversations in its environment: updates, model list.
use super::{AgentProject, Result};
use crate::codex_cli::process::{run_command_output, CommandFailure};
use std::time::Duration;

const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
const UPDATE_TIMEOUT: Duration = Duration::from_secs(300);
// `omp models --json` lists every model of every configured provider.
const OUTPUT_LIMIT: usize = 4 * 1024 * 1024;

/// The newer version `omp update --check` reports; none when up to date or managed elsewhere.
pub(super) fn available(project: &AgentProject) -> Result<Option<String>> {
    Ok(newer_version(&run(
        project,
        &["update", "--check"],
        None,
        CHECK_TIMEOUT,
    )?))
}

/// `omp update` exits 0 without updating a Nix install: a version still pending fails with its output.
pub(super) fn install(project: &AgentProject) -> Result<()> {
    let output = run(project, &["update"], None, UPDATE_TIMEOUT)?;
    match available(project)? {
        None => Ok(()),
        Some(_) => Err(output.trim().into()),
    }
}

/// The chat models `omp models --json` lists, run in the project for its own OMP config.
pub(super) fn models(project: &AgentProject) -> Result<serde_json::Value> {
    parse_models(&run(
        project,
        &["models", "--json"],
        Some(project.path.as_str()),
        CHECK_TIMEOUT,
    )?)
}

/// The JSON line holding `models`; a shell profile's banner may precede it.
fn parse_models(output: &str) -> Result<serde_json::Value> {
    output
        .lines()
        .rev()
        .find_map(|line| {
            serde_json::from_str::<serde_json::Value>(line.trim())
                .ok()?
                .get_mut("models")
                .map(serde_json::Value::take)
        })
        .ok_or_else(|| "Liste des modèles d’OMP illisible.".into())
}

/// `omp`'s stdout, or its error output when it fails; `directory` is entered first.
fn run(
    project: &AgentProject,
    args: &[&str],
    directory: Option<&str>,
    timeout: Duration,
) -> Result<String> {
    let cd = directory
        .map(|directory| format!("cd -- {} && ", crate::ssh::quote(directory)))
        .unwrap_or_default();
    let script = crate::ssh::login_shell_script(&format!("{cd}exec omp {}", args.join(" ")));
    let (success, stdout, stderr) = if project.environment.kind == "ssh" {
        let connection = project.environment.ssh_connection()?;
        let _access = crate::ssh::begin_access(connection)?;
        let output =
            crate::ssh::run_output_with_timeout(connection, &script, None, OUTPUT_LIMIT, timeout)?;
        (
            output.status == 0,
            String::from_utf8_lossy(&output.stdout).into_owned(),
            String::from_utf8_lossy(&output.stderr).into_owned(),
        )
    } else {
        let output = run_command_output(
            &mut command(project, args, directory, &script)?,
            timeout,
            true,
            OUTPUT_LIMIT as u64,
        )
        .map_err(|failure| match failure {
            CommandFailure::Io(error) => error,
            CommandFailure::Timeout => "OMP n’a pas répondu à temps.".into(),
        })?;
        (output.status.success(), output.stdout, output.stderr)
    };
    if success {
        Ok(stdout)
    } else if stderr.trim().is_empty() {
        Err(stdout.trim().into())
    } else {
        Err(stderr.trim().into())
    }
}

fn command(
    project: &AgentProject,
    args: &[&str],
    directory: Option<&str>,
    script: &str,
) -> Result<std::process::Command> {
    if project.environment.kind == "wsl" {
        #[cfg(windows)]
        return Ok(crate::subscription_usage::wsl_command(
            project
                .environment
                .distribution
                .as_deref()
                .ok_or("Distribution WSL manquante.")?,
            script,
        ));
        #[cfg(not(windows))]
        return Err("WSL n’est disponible que sous Windows.".into());
    }
    #[cfg(unix)]
    {
        let _ = (args, directory);
        let mut command = std::process::Command::new("/bin/sh");
        command.args(["-c", script]);
        Ok(command)
    }
    #[cfg(windows)]
    {
        let _ = script;
        let args: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
        let mut command = std::process::Command::new("powershell.exe");
        command.args([
            "-NoLogo",
            "-EncodedCommand",
            &super::windows_launcher("omp", &args, true)?,
        ]);
        if let Some(directory) = directory {
            command.current_dir(directory);
        }
        Ok(command)
    }
}

fn newer_version(output: &str) -> Option<String> {
    let (_, rest) = output.split_once("New version available: ")?;
    let version: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        .collect();
    (!version.is_empty()).then_some(version)
}

#[cfg(test)]
mod tests {
    use super::{newer_version, parse_models};

    #[test]
    fn reads_the_newer_version_omp_reports() {
        assert_eq!(
            newer_version("Current version: 18.11.1\n\u{1b}[36mNew version available: 18.12.0-rc.1\u{1b}[39m\n"),
            Some("18.12.0-rc.1".into())
        );
        assert_eq!(
            newer_version("Current version: 18.11.1\n✔ Already up to date\n"),
            None
        );
        assert_eq!(
            newer_version("omp is installed and kept up to date by brew; update it from brew.\n"),
            None
        );
    }

    #[test]
    fn reads_the_models_after_a_shell_banner() {
        assert_eq!(
            parse_models("Welcome\n{\"models\":[{\"id\":\"a\"}]}\n").unwrap(),
            serde_json::json!([{ "id": "a" }])
        );
        assert!(parse_models("Welcome\n").is_err());
        assert!(parse_models("Welcome\n{\"other\":1}\n").is_err());
    }
}
