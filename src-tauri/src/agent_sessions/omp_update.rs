//! Runs the `omp` of a project's conversations in its environment: updates, model and skill lists.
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

fn parse_models(output: &str) -> Result<serde_json::Value> {
    json_field(output, "models")
        .filter(serde_json::Value::is_array)
        .ok_or_else(|| "Unreadable OMP model list.".into())
}

/// Names of the model presets the project's OMP config defines, global and project layers merged.
pub(super) fn model_presets(project: &AgentProject) -> Result<Vec<String>> {
    parse_model_presets(&run(
        project,
        &["config", "get", "modelPresets", "--json"],
        Some(project.path.as_str()),
        CHECK_TIMEOUT,
    )?)
}

fn parse_model_presets(output: &str) -> Result<Vec<String>> {
    match json_field(output, "value") {
        Some(serde_json::Value::Object(presets)) => {
            Ok(presets.into_iter().map(|(name, _)| name).collect())
        }
        _ => Err("Unreadable OMP model preset list.".into()),
    }
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub(crate) struct DesignSkill {
    pub name: String,
    pub description: Option<String>,
}

/// The skills `omp skill list --json` finds in the project, for a designer to pick.
pub(super) fn design_skills(project: &AgentProject) -> Result<Vec<DesignSkill>> {
    parse_skills(&run(
        project,
        &["skill", "list", "--json"],
        Some(project.path.as_str()),
        CHECK_TIMEOUT,
    )?)
}

/// Visible skills whose name `--skills=` takes literally; the first of a repeated name wins.
fn parse_skills(output: &str) -> Result<Vec<DesignSkill>> {
    let serde_json::Value::Array(entries) =
        json_field(output, "skills").ok_or("Unreadable OMP skill list.")?
    else {
        return Err("Unreadable OMP skill list.".into());
    };
    let mut skills: Vec<DesignSkill> = Vec::new();
    for entry in entries {
        let Some(name) = entry.get("name").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if entry.get("hide").and_then(serde_json::Value::as_bool) == Some(true)
            || !design_skill_name(name)
            || skills.iter().any(|skill| skill.name == name)
        {
            continue;
        }
        skills.push(DesignSkill {
            name: name.into(),
            description: entry
                .get("description")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|description| !description.is_empty())
                .map(Into::into),
        });
    }
    Ok(skills)
}

/// A skill name usable as an exact `--skills=` glob: no wildcard, separator or shell character.
pub(crate) fn design_skill_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 256
        && name.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'_' | b'-' | b'/' | b'@' | b'~' | b':' | b'+')
        })
}

/// `field` of the first JSON object starting a line, possibly spanning several; a shell
/// profile's banner may precede it.
fn json_field(output: &str, field: &str) -> Option<serde_json::Value> {
    let mut start = 0;
    output.split_inclusive('\n').find_map(|line| {
        let offset = start + line.len() - line.trim_start().len();
        start += line.len();
        if !line.trim_start().starts_with('{') {
            return None;
        }
        serde_json::Deserializer::from_str(&output[offset..])
            .into_iter::<serde_json::Value>()
            .next()?
            .ok()?
            .get_mut(field)
            .map(serde_json::Value::take)
    })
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
            CommandFailure::Timeout => "OMP did not respond in time.".into(),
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
                .ok_or("Missing WSL distribution.")?,
            script,
        ));
        #[cfg(not(windows))]
        return Err(super::WSL_UNAVAILABLE.into());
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
    use super::{
        design_skill_name, newer_version, parse_model_presets, parse_models, parse_skills,
        DesignSkill,
    };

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
        assert!(parse_models("{\"models\":null}").is_err());
        assert!(parse_models("{\"models\":{}}").is_err());
        assert_eq!(
            parse_models("{\"models\":[]}").unwrap(),
            serde_json::json!([])
        );
    }

    #[test]
    fn reads_the_model_preset_names() {
        assert_eq!(
            parse_model_presets("Welcome\n{\n  \"key\": \"modelPresets\",\n  \"value\": {\"Opus\": {\"modelRoles\": {}}, \"fast\": {}}\n}\n").unwrap(),
            ["Opus", "fast"]
        );
        assert_eq!(
            parse_model_presets("{\"key\":\"modelPresets\",\"value\":{}}").unwrap(),
            Vec::<String>::new()
        );
        assert!(parse_model_presets("Unknown setting: modelPresets\n").is_err());
    }

    #[test]
    fn reads_pickable_skills_from_multiline_json_after_a_banner() {
        let output = "Welcome {user}\n{\n  \"skills\": [\n    {\"name\": \"frontend-design\", \"description\": \"Design.\\n\", \"hide\": false},\n    {\"name\": \"hidden\", \"description\": \"x\", \"hide\": true},\n    {\"name\": \"bad*glob\", \"description\": \"x\"},\n    {\"name\": \"frontend-design\", \"description\": \"duplicate\"},\n    {\"name\": \"@scope/pkg:skill\", \"description\": \"  \"}\n  ],\n  \"warnings\": []\n}\n";
        assert_eq!(
            parse_skills(output).unwrap(),
            vec![
                DesignSkill {
                    name: "frontend-design".into(),
                    description: Some("Design.".into()),
                },
                DesignSkill {
                    name: "@scope/pkg:skill".into(),
                    description: None,
                },
            ]
        );
        assert!(parse_skills("Welcome\n{\"skills\":{}}\n").is_err());
        assert!(parse_skills("Welcome\n").is_err());
    }

    #[test]
    fn accepts_only_literal_skill_names() {
        assert!(design_skill_name("a.b_c-d/e@f~g:h+1"));
        assert!(design_skill_name(&"a".repeat(256)));
        assert!(!design_skill_name(&"a".repeat(257)));
        for name in ["", "a*", "a?", "a b", "a,b", "[a]", "{a}", "a;b", "é"] {
            assert!(!design_skill_name(name), "{name}");
        }
    }
}
