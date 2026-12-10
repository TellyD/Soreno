use super::{
    appearance, conversation, conversations, id, text, validate_environment, validate_linux_path,
    AgentProject, AgentSession, RemoteHost, Result,
};
use std::path::Path;

pub(crate) fn validate_project(project: &AgentProject) -> Result<()> {
    id(&project.id)?;
    text(&project.name, "Project name", 256)?;
    text(&project.path, "Folder", 4096)?;
    validate_environment(&project.environment)?;
    appearance::validate_appearance(
        project.icon.as_deref(),
        project.color.as_deref(),
        project.icon_data_url.as_deref(),
    )?;
    match project.environment.kind.as_str() {
        "local" if Path::new(&project.path).is_absolute() => Ok(()),
        "local" => Err("A local project requires an absolute path.".into()),
        "wsl" => validate_linux_path(&project.path),
        "ssh" => crate::ssh::validate_path(&project.path),
        _ => Err("Unknown environment.".into()),
    }
}

pub(super) fn validate_session(session: &AgentSession) -> Result<()> {
    id(&session.id)?;
    id(&session.project_id)?;
    text(&session.name, "Session name", 256)?;
    if (session.kind == conversation::KIND) != (session.executable == conversation::EXECUTABLE) {
        return Err("Only an OMP conversation launches omp-conversation.".into());
    }
    if let Some(custom_name) = &session.custom_name {
        text(custom_name, "Session name", 256)?;
    }
    if session.design && session.kind != "terminal" {
        return Err("Only a terminal session can hold a Design board.".into());
    }
    match session.kind.as_str() {
        "terminal" if session.service_id.is_none() && session.working_directory.is_none() => {}
        "terminal" => {
            return Err("A terminal session cannot define a service or a working folder.".into())
        }
        "service" => {
            id(session.service_id.as_deref().ok_or("Missing service ID.")?)?;
            text(
                session
                    .working_directory
                    .as_deref()
                    .ok_or("Missing service working folder.")?,
                "Service working folder",
                4096,
            )?;
            if session.executable.is_empty() {
                return Err("A service requires an executable.".into());
            }
        }
        conversation::KIND
            if session.args.is_empty()
                && session.service_id.is_none()
                && session.working_directory.is_none() => {}
        conversation::KIND => {
            return Err(
                "An OMP conversation accepts no argument, service or working folder.".into(),
            )
        }
        _ => return Err("Unknown session kind.".into()),
    }
    if session.executable.is_empty() {
        if !session.args.is_empty() {
            return Err("The default terminal accepts no arguments.".into());
        }
    } else {
        text(&session.executable, "Executable", 4096)?;
        if session.executable.starts_with('-') || session.executable.contains(['\r', '\n']) {
            return Err("Enter a single executable name or path, without options.".into());
        }
    }
    validate_launch_args(session.args.iter().map(String::as_str))?;
    validate_service_env(session)?;
    text(&session.created_at, "Creation date", 64)?;
    chrono::DateTime::parse_from_rfc3339(&session.created_at)
        .map_err(|_| "Invalid creation date (RFC3339 expected).")?;
    Ok(())
}
pub(super) fn validate_launch_args<'a>(args: impl IntoIterator<Item = &'a str>) -> Result<()> {
    let (mut count, mut bytes) = (0, 0);
    for arg in args {
        count += 1;
        bytes += arg.len();
        if count > 256 || bytes > 64 * 1024 || arg.contains('\0') {
            return Err(
                "Invalid arguments (256 arguments and 64 KiB at most, no NUL character).".into(),
            );
        }
    }
    Ok(())
}
fn validate_service_env(session: &AgentSession) -> Result<()> {
    if session.env.is_empty() {
        return Ok(());
    }
    if session.kind != "service" {
        return Err("Only a service defines environment variables.".into());
    }
    let bytes: usize = session
        .env
        .iter()
        .map(|(name, value)| name.len() + value.len())
        .sum();
    if session.env.len() > 64 || bytes > 32 * 1024 {
        return Err("Too many environment variables (64 and 32 KiB at most).".into());
    }
    for (name, value) in &session.env {
        let mut bytes = name.bytes();
        let valid = bytes
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic() || first == b'_')
            && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
        if !valid || value.contains('\0') {
            return Err(format!("Invalid environment variable: {name}"));
        }
        if name.starts_with("SORENO_") {
            return Err(format!("The variable {name} is reserved for Soreno."));
        }
    }
    Ok(())
}
pub(super) fn validate_initial_prompt(
    session: &AgentSession,
    prompt: &str,
    remote_host: Option<RemoteHost>,
) -> Result<()> {
    if session.kind == "service"
        || remote_host.is_some_and(RemoteHost::running)
        || conversations::provider(&session.executable).is_none()
    {
        return Err(conversations::INITIAL_PROMPT_MESSAGE.into());
    }
    validate_launch_args(
        session
            .args
            .iter()
            .map(String::as_str)
            .chain(["--", prompt]),
    )
}
