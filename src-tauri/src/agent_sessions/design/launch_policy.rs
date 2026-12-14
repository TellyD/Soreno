use super::super::{
    codex_overrides, conversations::Provider, omp_update::design_skill_name, Result,
};
use super::DesignLaunch;

/// Reasoning levels all four design CLIs accept.
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// The designer's own launch arguments: `None` keeps the CLI's configured reasoning level or model.
pub(in crate::agent_sessions) fn launch_args(
    provider: Provider,
    launch: DesignLaunch,
) -> Result<Vec<String>> {
    let mut args = effort_args(provider, launch.effort)?;
    args.extend(model_args(provider, launch.model)?);
    if !launch.skills.is_empty() {
        // OMP treats commas and globs as patterns, not literal skill names.
        if provider != Provider::Omp || !launch.skills.iter().all(|name| design_skill_name(name)) {
            return Err("Invalid OMP Design skill selection.".into());
        }
        args.push(format!("--skills={}", launch.skills.join(",")));
    }
    Ok(args)
}

fn effort_args(provider: Provider, effort: Option<&str>) -> Result<Vec<String>> {
    let Some(effort) = effort else {
        return Ok(Vec::new());
    };
    if !EFFORTS.contains(&effort) {
        return Err("Unknown reasoning level.".into());
    }
    Ok(match provider {
        Provider::Claude => vec![format!("--effort={effort}")],
        // A TOML literal string: Windows PowerShell shims cannot pass `"`.
        Provider::Codex => vec!["-c".into(), format!("model_reasoning_effort='{effort}'")],
        Provider::Omp => vec![format!("--thinking={effort}")],
        Provider::Pi => vec!["--thinking".into(), effort.into()],
    })
}

fn model_args(provider: Provider, model: Option<&str>) -> Result<Vec<String>> {
    let Some(model) = model else {
        return Ok(Vec::new());
    };
    // Aliases, ids and provider ARNs; no quote or space a shim or TOML literal string could break on.
    if !(1..=256).contains(&model.len())
        || model.starts_with('-')
        || !model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._:/[]@".contains(&byte))
    {
        return Err("Invalid model name.".into());
    }
    Ok(match provider {
        Provider::Claude | Provider::Omp => vec![format!("--model={model}")],
        Provider::Codex => vec!["-c".into(), format!("model='{model}'")],
        Provider::Pi => vec!["--model".into(), model.into()],
    })
}

pub(in crate::agent_sessions) fn skill_filter(args: &[String]) -> Option<&str> {
    args.iter().find_map(|arg| arg.strip_prefix("--skills="))
}

pub(in crate::agent_sessions) fn launch_options_of(
    executable: &str,
    args: &[String],
) -> (Option<String>, Option<String>, Vec<String>) {
    let Some(provider) = super::super::conversations::provider(executable) else {
        return Default::default();
    };
    let (args, skills) = match args.split_last() {
        Some((last, rest)) if provider == Provider::Omp => match last.strip_prefix("--skills=") {
            Some(names) => (rest, names.split(',').map(str::to_owned).collect()),
            None => (args, Vec::new()),
        },
        _ => (args, Vec::new()),
    };
    let (effort, model) = std::iter::once(None)
        .chain(EFFORTS.map(Some))
        .find_map(|effort| {
            let rest = args.strip_prefix(effort_args(provider, effort).ok()?.as_slice())?;
            let model = match rest.last() {
                None => None,
                Some(last) => {
                    let model = last
                        .strip_prefix("--model=")
                        .or_else(|| last.strip_prefix("model='")?.strip_suffix('\''))
                        .unwrap_or(last);
                    if model_args(provider, Some(model)).ok()? != rest {
                        return None;
                    }
                    Some(model.to_owned())
                }
            };
            Some((effort.map(Into::into), model))
        })
        .unwrap_or_default();
    (effort, model, skills)
}

const RESTRICTION_FAILED: &str = "Could not restrict the Design agent to its private folder: the folder path contains an unsupported character.";

/// Confines a design agent: it reads anything, writes only in its private `directory`, runs no
/// command but `soreno design frame` (and read-only ones for Codex, which reads through its shell),
/// and is never stopped by a permission prompt. OMP and Pi get their tool list here; the Pi/OMP
/// bridge blocks their writes and commands outside it.
pub(in crate::agent_sessions) fn restrict_launch(
    args: &mut Vec<String>,
    provider: Provider,
    directory: &str,
    windows_local: bool,
) -> Result<()> {
    let restrictions = match provider {
        Provider::Claude => {
            // Claude matches absolute paths as `//path`, Windows ones as `//c/Users/…`.
            let path = match directory.as_bytes() {
                [drive, b':', b'\\' | b'/', ..] if windows_local => format!(
                    "{}/{}",
                    (*drive as char).to_ascii_lowercase(),
                    directory[3..].replace('\\', "/")
                ),
                _ => directory.trim_start_matches('/').to_owned(),
            };
            // Its rule list splits on commas and spaces outside parentheses only.
            if path.contains(['(', ')']) {
                return Err(RESTRICTION_FAILED.into());
            }
            // Rules match gitignore-style patterns: the folder's own name is taken literally.
            let path = path
                .trim_end_matches('/')
                .split('/')
                .map(|segment| {
                    segment
                        .chars()
                        .enumerate()
                        .fold(String::new(), |mut escaped, (index, ch)| {
                            if matches!(ch, '[' | ']' | '*' | '?' | '\\')
                                || (index == 0 && ch == '!')
                            {
                                escaped.push('\\');
                            }
                            escaped.push(ch);
                            escaped
                        })
                })
                .collect::<Vec<_>>()
                .join("/");
            vec![
                // shortcut: allow rules from the user's own Claude settings still apply; isolate
                // permissions without dropping their auth and env if users need a stricter designer.
                "--permission-mode".into(),
                "dontAsk".into(),
                format!(
                    "--allowedTools=Read,Glob,Grep,Edit(//{path}/**),Bash(soreno design frame *)"
                ),
            ]
        }
        Provider::Codex => {
            let encode = |text: &str| {
                codex_overrides::toml_string(text, windows_local)
                    .ok_or_else(|| RESTRICTION_FAILED.to_owned())
            };
            vec![
                "--ask-for-approval".into(),
                "never".into(),
                "-c".into(),
                format!("default_permissions={}", encode("soreno_design")?),
                "-c".into(),
                format!(
                    "permissions.soreno_design.filesystem={{{}={},{}={}}}",
                    encode(":root")?,
                    encode("read")?,
                    encode(directory)?,
                    encode("write")?
                ),
                // Codex blocks the CLI socket without network access.
                "-c".into(),
                "permissions.soreno_design.network.enabled=true".into(),
            ]
        }
        Provider::Omp => {
            let mut options = vec![
                "--tools=read,grep,glob,edit,write,bash".into(),
                "--approval-mode=yolo".into(),
            ];
            // An empty allowlist would enable every skill, including on older boards.
            if skill_filter(args).is_none() {
                options.push("--no-skills".into());
            }
            options
        }
        Provider::Pi => vec!["--tools".into(), "read,grep,find,ls,edit,write,bash".into()],
    };
    args.splice(0..0, restrictions);
    Ok(())
}
