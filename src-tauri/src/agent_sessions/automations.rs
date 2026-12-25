//! Agent runs scheduled on an SSH server by a systemd user timer; the desktop attaches later.
use super::{
    cli_install, closed_sessions, conversations, environment_dormant, get, groups, host_install,
    id, list, lock, posix_command_in_with_environment, project_disconnected, remote_host,
    require_project, require_session, wake_project, AgentProject, AgentSession, AgentSessions,
    Result, Store,
};
use crate::ssh::{quote, SshConnection};
use base64::{engine::general_purpose::STANDARD, Engine};
use conversations::Provider;
use rusqlite::Connection;
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(30);
const OUTPUT_LIMIT: usize = 64 * 1024;
const PROMPT_LIMIT: usize = 16 * 1024;
const HISTORY_LIMIT: usize = 30;
const REPORT_LIMIT: usize = 64 * 1024;
const REPORT_INSTRUCTION: &str = "Soreno displays your final reply to the initial automation request as its report. Unless the request or skill specifies a different format, begin with a brief outcome in the user's language: what you checked or did, what changed (if anything), and any problems or action needed. Distinguish unchecked items from successful checks.";
/// Called as `working` on Codex's UserPromptSubmit, `idle` on Stop, `interrupt` on Claude's Interrupt
/// and StopFailure. Never creates the run's directory, which rotation removes: a later interactive
/// reply of a rotated run publishes nothing.
/// Codex ends a failed API turn without Stop: only a Stop of the first prompt's `turn_id` publishes,
/// if that prompt is the launch request. Hooks approved after the launch turn first see a follow-up:
/// `-` then disarms the run. Claude sends no `turn_id` nor `working`, so both sides stay empty.
const STOP_SCRIPT: &str = r#"umask 077
exec 2>/dev/null
r=$SORENO_AUTOMATION_REPORT
[ -n "$r" ] && [ ! -e "$r" ] && [ -z "${CLAUDE_JOB_DIR-}" ] || exit 0
p=$(head -c 65536) || exit 0
if printf '%s' "$p" | grep -Eq '"agent_id"[[:space:]]*:[[:space:]]*"[^"]+"'; then exit 0; fi
turn=$(printf '%s' "$p" | sed -n 's/.*"turn_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
case ${1-} in
working)
  # Codex's compact JSON string of the prompt, matched by its SHA-256 so the prompt is never kept.
  v=$(printf '%s' "$p" | sed -nE 's/.*"prompt":("([^"\\]|\\.)*").*/\1/p' | head -n 1)
  h=$(printf '%s' "$v" | sha256sum); h=${h%% *}
  [ -n "$turn" ] && [ "$h" = "${SORENO_AUTOMATION_PROMPT-}" ] || turn=-
  # `set -C` keeps the first observed prompt's decision.
  (set -C; printf '%s' "$turn" > "$r.turn"); exit 0 ;;
idle)
  if printf '%s' "$p" | grep -Eq '"type"[[:space:]]*:[[:space:]]*"(subagent|workflow|cloud session)"'; then exit 0; fi
  [ "$turn" = "$(cat -- "$r.turn" 2>/dev/null)" ] || exit 0 ;;
*)
  # Closes the capture without a reply: the text of a failed turn is an error, not a report.
  p='{}' ;;
esac
tmp="$r.tmp.$$"
trap 'rm -f -- "$tmp"' EXIT
printf '%s' "$p" > "$tmp" || exit 0
ln -- "$tmp" "$r"
exit 0
"#;
/// Bounds the state output: a session line holds at most `HISTORY_LIMIT` short records.
const STATE_BATCH: usize = 16;
const DAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
pub(crate) const HAS_AUTOMATION: &str =
    "[Session/hasAutomation]\nDelete this session's automation first.";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentAutomationInput {
    pub session_id: String,
    pub prompt: String,
    /// 1 (Monday) to 7 (Sunday), ascending, without duplicates.
    pub weekdays: Vec<u8>,
    /// `HH:MM`, in `time_zone`.
    pub time: String,
    /// IANA name, appended to systemd's `OnCalendar`.
    pub time_zone: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAutomationRun {
    /// Unix seconds, on the server's clock.
    pub at: u64,
    /// `started`, `skipped` (a run of the session still lived) or `failed` (not launched).
    pub outcome: String,
    pub exit_code: Option<i32>,
    /// The started run still lives on the server.
    pub running: bool,
    /// Why a run was skipped: `working`, `blocked`, `attached`, `done` or `unknown`; none in older records.
    #[serde(default)]
    pub reason: Option<String>,
    /// `timer` or `manual`.
    #[serde(default = "timer")]
    pub trigger: String,
    /// The detached agent's first final reply, not later interactive turns.
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    report_id: Option<String>,
}

fn timer() -> String {
    "timer".into()
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAutomation {
    #[serde(flatten, deserialize_with = "stored_input")]
    pub input: AgentAutomationInput,
    /// The server's latest runs, newest first, as last read.
    #[serde(default)]
    pub runs: Vec<AgentAutomationRun>,
    /// The first of `runs`.
    pub last_run: Option<AgentAutomationRun>,
    pub seen_run_at: Option<u64>,
}

/// Rows saved before multi-day schedules hold `frequency` and `weekday` instead of `weekdays`.
fn stored_input<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<AgentAutomationInput, D::Error> {
    let mut row = serde_json::Map::deserialize(deserializer)?;
    if let Some(frequency) = row.remove("frequency") {
        let weekday = row.remove("weekday");
        let weekdays = match frequency.as_str() {
            Some("daily") => (1..=7).map(serde_json::Value::from).collect(),
            Some("weekdays") => (1..=5).map(serde_json::Value::from).collect(),
            _ => vec![weekday.unwrap_or_default()],
        };
        row.insert("weekdays".into(), serde_json::Value::Array(weekdays));
    }
    AgentAutomationInput::deserialize(serde_json::Value::Object(row))
        .map_err(serde::de::Error::custom)
}

pub(super) fn initialize(db: &Connection) -> Result<()> {
    db.execute(
        "CREATE TABLE IF NOT EXISTS agent_automations (id TEXT PRIMARY KEY REFERENCES agent_sessions(id), data TEXT NOT NULL)",
        [],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn has(db: &Connection, session_id: &str) -> Result<bool> {
    Ok(get::<AgentAutomation>(db, "agent_automations", session_id)?.is_some())
}

/// Deleting a session must not orphan its timer on the server.
pub(super) fn ensure_none(db: &Connection, session_ids: &[&str]) -> Result<()> {
    for session_id in session_ids {
        if has(db, session_id)? {
            return Err(HAS_AUTOMATION.into());
        }
    }
    Ok(())
}

fn put(db: &Connection, automation: &AgentAutomation) -> Result<()> {
    super::put(
        db,
        "agent_automations",
        &automation.input.session_id,
        automation,
    )
}

fn require(db: &Connection, session_id: &str) -> Result<AgentAutomation> {
    get(db, "agent_automations", session_id)?.ok_or("Automation not found.".into())
}

fn validate(input: &AgentAutomationInput) -> Result<()> {
    id(&input.session_id)?;
    let prompt = input.prompt.trim();
    // shortcut: the UI caps 16384 UTF-16 units, not bytes, so a long accented prompt hits this untranslated English error; tag it if users write prompts that long.
    if prompt.is_empty() || input.prompt.len() > PROMPT_LIMIT || input.prompt.contains('\0') {
        return Err("The prompt is required (16 KiB max, no NUL character).".into());
    }
    if input.weekdays.is_empty()
        || !input.weekdays.windows(2).all(|pair| pair[0] < pair[1])
        || !input.weekdays.iter().all(|day| (1..=7).contains(day))
    {
        return Err("Invalid weekdays.".into());
    }
    let time = input.time.as_bytes();
    let valid_time = time.len() == 5
        && time[2] == b':'
        && input.time[..2].parse::<u8>().is_ok_and(|hour| hour < 24)
        && input.time[3..]
            .parse::<u8>()
            .is_ok_and(|minute| minute < 60)
        && time
            .iter()
            .enumerate()
            .all(|(i, byte)| i == 2 || byte.is_ascii_digit());
    if !valid_time {
        return Err("Invalid time (HH:MM).".into());
    }
    let zone = &input.time_zone;
    if zone.is_empty()
        || zone.len() > 64
        || zone.starts_with('/')
        || zone.contains("..")
        || !zone
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_+-/".contains(&byte))
    {
        return Err("Invalid time zone.".into());
    }
    Ok(())
}

fn on_calendar(input: &AgentAutomationInput) -> String {
    let days = if input.weekdays.len() == DAYS.len() {
        String::new()
    } else {
        let names = input.weekdays.iter().map(|day| DAYS[usize::from(day - 1)]);
        format!("{} ", names.collect::<Vec<_>>().join(","))
    };
    format!("{days}*-*-* {}:00 {}", input.time, input.time_zone)
}

/// systemd expands `%` specifiers and stops a value at a line break.
fn unit_text(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect::<String>()
        .replace('%', "%%")
}

/// The agent's own command with the prompt as its first message, as `PreparedLaunch` sends it,
/// with the `soreno` CLI's `environment`.
fn launch_command(
    project: &AgentProject,
    session: &AgentSession,
    prompt: &str,
    environment: &[(String, String)],
) -> Result<String> {
    let directory = session
        .working_directory
        .as_deref()
        .unwrap_or(&project.path);
    crate::ssh::validate_path(directory)?;
    let mut launch = session.clone();
    // As interactive launches: workspace-write commands reach the `soreno` CLI socket.
    if conversations::provider(&launch.executable) == Some(conversations::Provider::Codex)
        && !launch.design
    {
        super::codex_overrides::add_network_access(&mut launch.args);
    }
    if !launch.args.iter().any(|arg| arg == "--") {
        launch.args.push("--".into());
    }
    launch.args.push(prompt.into());
    super::validate_launch_args(launch.args.iter().map(String::as_str))?;
    let mut environment = environment.to_vec();
    // As `prepare_launch`: Pi reports its activity, which the next scheduled start reads, only with it.
    if conversations::provider(&launch.executable) == Some(conversations::Provider::Pi) {
        environment.push(("PI_PROGRAM_STATUS".into(), "1".into()));
    }
    Ok(posix_command_in_with_environment(
        directory,
        &launch,
        &environment,
        false,
    ))
}

type AutomationArgs = (Provider, Option<groups::Overview>);

/// The inner error refuses the arguments: a user's `-c features.hooks=false`, `--settings` or `--bare`
/// would silence the report hook. The outer one is a real failure.
fn automation_args(
    db: &Connection,
    project: &AgentProject,
    session: &AgentSession,
) -> Result<Result<AutomationArgs>> {
    let provider =
        conversations::provider(&session.executable).ok_or("Unsupported automation agent.")?;
    let group = groups::overview(db, &project.id)?;
    Ok(
        conversations::validate_automation_args(&session.args, provider)
            .and_then(|()| match group {
                Some(_) => conversations::validate_group_args(&session.args),
                None => Ok(()),
            })
            .map(|()| (provider, group)),
    )
}

// shortcut: members are read at save, so a later group change reaches the timer once the automation is saved again.
fn scheduled_session(
    session: &AgentSession,
    host: &str,
    (provider, group): AutomationArgs,
) -> Result<(AgentSession, bool)> {
    let mut launch = session.clone();
    if let Some((name, members, task)) = &group {
        groups::add_launch_args(
            &mut launch.args,
            provider,
            name,
            members,
            task.as_ref(),
            false,
        );
    }
    let stop = conversations::posix_hook_command("idle");
    let interrupt = conversations::posix_hook_command("interrupt");
    let args = match provider {
        Provider::Claude => {
            super::issue_requests::add_claude_instruction(
                &mut launch.args,
                REPORT_INSTRUCTION.into(),
            );
            let hook = |command: &str| serde_json::json!([{"hooks": [{"type": "command", "command": command, "timeout": conversations::HOOK_TIMEOUT}]}]);
            let mut settings = serde_json::json!({
                "hooks": {"Stop": hook(&stop), "StopFailure": hook(&interrupt), "Interrupt": hook(&interrupt)}
            });
            if let Some((_, members, _)) = &group {
                let directories = members.iter().map(|(_, path)| path).collect::<Vec<_>>();
                settings["permissions"]["additionalDirectories"] = serde_json::json!(directories);
            }
            vec!["--settings".into(), settings.to_string()]
        }
        Provider::Codex => {
            super::codex_overrides::add_developer_instructions(
                &mut launch.args,
                REPORT_INSTRUCTION,
                false,
            );
            // The interactive hooks keep their approval; the turn they share closes an interrupted run.
            let working = conversations::posix_hook_command("working");
            conversations::codex_hooks(
                [
                    (
                        "UserPromptSubmit",
                        working.as_str(),
                        conversations::HOOK_TIMEOUT,
                    ),
                    ("Stop", stop.as_str(), conversations::HOOK_TIMEOUT),
                ],
                false,
            )
        }
        Provider::Pi | Provider::Omp => {
            let (home, _) = host
                .rsplit_once("/.cache/soreno/host/")
                .ok_or("Invalid host path.")?;
            let key = remote_host::key(&session.id);
            vec![
                "-e".into(),
                format!("{home}/.config/soreno/automations/{key}/report.ts"),
            ]
        }
    };
    launch.args.splice(0..0, args);
    Ok((launch, group.is_some()))
}

fn install_reporter(session: &AgentSession) -> String {
    let (name, body) = match conversations::provider(&session.executable) {
        Some(provider @ (Provider::Pi | Provider::Omp)) => (
            "report.ts",
            format!(
                "const soreno = {};\n{}",
                serde_json::json!({"automation": true, "provider": provider.as_str(), "systemAppend": REPORT_INSTRUCTION}),
                conversations::BRIDGE,
            ),
        ),
        _ => ("report.sh", STOP_SCRIPT.into()),
    };
    format!(
        "printf '%s' {} > \"$a/{name}.tmp\" && mv -f -- \"$a/{name}.tmp\" \"$a/{name}\" || exit 32\n",
        quote(&body)
    )
}

fn label(project: &AgentProject, session: &AgentSession) -> String {
    format!("{} · {}", project.name, session.display_name())
}

fn names(session_id: &str) -> (String, String) {
    let key = remote_host::key(session_id);
    (format!("soreno-automation-{key}"), key)
}

/// Exits 31 without a systemd user manager, 32 on files, 33 without lingering, 34 on systemd.
const SYSTEMD: &str = r#"[ -d /run/systemd/system ] || exit 31
case "$(systemctl --user show -p Version 2>/dev/null)" in Version=?*) ;; *) exit 31 ;; esac
base="$HOME/.config/soreno/automations"
units="$HOME/.config/systemd/user"
(umask 077 && mkdir -p -- "$base" "$units") || exit 32
"#;

/// The `soreno-host` the desktop last ensured: scheduled runs follow its updates.
fn host_line(host: &str) -> String {
    format!(
        "printf '%s\\n' {} > \"$base/host.tmp\" && mv -f -- \"$base/host.tmp\" \"$base/host\" || exit 32\n",
        quote(host)
    )
}

/// Second line of every `run` script. Bump it when installed scripts or their reporter must be rewritten.
const RUN_VERSION: &str = "# soreno-run 2";

fn run_script(
    project: &AgentProject,
    session: &AgentSession,
    prompt: &str,
    environment: &[(String, String)],
) -> Result<String> {
    let (_, key) = names(&session.id);
    let inner = launch_command(project, session, prompt, environment)?;
    // As the JSON string Codex's UserPromptSubmit holds.
    let prompt_hash = format!(
        "{:x}",
        Sha256::digest(serde_json::json!(prompt).to_string())
    );
    let skips: String = remote_host::SKIPS
        .iter()
        .map(|(code, reason)| format!("  {code}) record skipped {reason} ;;\n"))
        .collect();
    // The TUI gets a terminal type as over SSH; the login shell of the wrapper sets PATH.
    // `history`: one `<at> <outcome> <code|reason|-> <trigger> [report]` line per run, oldest first; it
    // starts from the `last` line older run scripts wrote. The next run writes the exit code of
    // a `started` run before its spawn removes the session directory.
    // `runs/<report>`: the private directory of a started run, holding its `report`, removed with its record.
    // shortcut: a `started` line copied from an older `last` has no detail field, so the code of that
    // run is not written and it shows as finished; match `NF == 2` too if such failures go unnoticed.
    Ok(format!(
        r#"#!/bin/sh
{RUN_VERSION}
a="$HOME/.config/soreno/automations/{key}"
now=$(date +%s)
t=timer
if [ -e "$a/manual" ]; then rm -f -- "$a/manual"; t=manual; fi
[ -f "$a/history" ] || [ ! -f "$a/last" ] || cp -- "$a/last" "$a/history"
record() {{
  printf '%s %s %s %s%s\n' "$now" "$1" "$2" "$t" "${{3-}}" >> "$a/history"
  old=$(awk 'NR == 1 {{ r=$5 }} END {{ if (NR > {HISTORY_LIMIT}) print r }}' "$a/history")
  tail -n {HISTORY_LIMIT} -- "$a/history" > "$a/history.tmp" && mv -f -- "$a/history.tmp" "$a/history"
  case $old in *[!0-9-]*) ;; [0-9]*-[0-9]*) rm -rf -- "$a/runs/$old" ;; esac
}}
h=
IFS= read -r h 2>/dev/null < "$HOME/.config/soreno/automations/host"
if [ ! -x "$h" ]; then record failed 127; exit 1; fi
s=$("$h" status {} 2>/dev/null)
case $s in *'"state":"exited"'*)
  c=${{s#*'"code":'}}; c=${{c%%[!0-9-]*}}
  case $c in ''|-|*[!0-9-]*) ;; *)
    awk -v c="$c" 'NR == FNR {{ if ($2 == "started" && $3 == "-") n = FNR; next }} FNR == n {{ $3 = c }} 1' "$a/history" "$a/history" > "$a/history.tmp" && mv -f -- "$a/history.tmp" "$a/history" ;;
  esac ;;
esac
report="$now-$$"
mkdir -p -m 700 -- "$a/runs/$report"
export SORENO_AUTOMATION_REPORT="$a/runs/$report/report" SORENO_CONVERSATION_HOOK="$a/report.sh" SORENO_AUTOMATION_PROMPT={prompt_hash}
( {} )
code=$?
[ "$code" = 0 ] || rm -rf -- "$a/runs/$report"
case "$code" in
  0) record started - " $report" ;;
{skips}  *) record failed "$code" ;;
esac
exit 0
"#,
        remote_host::session_dir(remote_host::TERMINALS, &session.id),
        remote_host::scheduled_script(&session.id, &label(project, session), &inner)
    ))
}

fn install_script(
    project: &AgentProject,
    session: &AgentSession,
    input: &AgentAutomationInput,
    host: &str,
) -> Result<String> {
    let (unit, key) = names(&session.id);
    let description = unit_text(&format!("Soreno · {}", label(project, session)));
    let service = format!(
        "[Unit]\nDescription={description}\n\n[Service]\nType=oneshot\nExecStart=/bin/sh %h/.config/soreno/automations/{key}/run\n# The detached session outlives this oneshot run.\nKillMode=process\n"
    );
    let timer = format!(
        "[Unit]\nDescription={description}\n\n[Timer]\nOnCalendar={}\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n",
        on_calendar(input)
    );
    let activation = if input.enabled {
        format!("systemctl --user enable {unit}.timer >/dev/null 2>&1 && systemctl --user restart {unit}.timer >/dev/null 2>&1 || exit 34")
    } else {
        format!("systemctl --user disable --now {unit}.timer >/dev/null 2>&1 || exit 34")
    };
    Ok(format!(
        r#"set -u
{SYSTEMD}a="$base/{key}"
(umask 077 && mkdir -p -- "$a") || exit 32
{}{}printf '%s' {} > "$a/run.tmp" && chmod 700 "$a/run.tmp" && mv -f -- "$a/run.tmp" "$a/run" || exit 32
grep -l 'automations/dtach' "$base"/*/run >/dev/null 2>&1 || rm -f -- "$base/dtach"
printf '%s' {} > "$units/{unit}.service" || exit 32
printf '%s' {} > "$units/{unit}.timer" || exit 32
if [ "$(loginctl show-user "$(id -u)" -p Linger 2>/dev/null)" != Linger=yes ]; then
  command -v loginctl >/dev/null 2>&1 && loginctl enable-linger >/dev/null 2>&1 || exit 33
fi
systemctl --user daemon-reload >/dev/null 2>&1 || exit 34
{activation}
"#,
        host_line(host),
        install_reporter(session),
        quote(&run_script(
            project,
            session,
            &input.prompt,
            &cli_install::environment(project, &session.id, Some(host))?,
        )?),
        quote(&service),
        quote(&timer),
    ))
}

// Leaves a live run alone: it is the user's session, which they stop from Soreno.
fn remove_script(session_id: &str) -> String {
    let (unit, key) = names(session_id);
    format!(
        r#"units="$HOME/.config/systemd/user"
if [ -f "$units/{unit}.timer" ] && command -v systemctl >/dev/null 2>&1; then
  systemctl --user disable --now {unit}.timer >/dev/null 2>&1 || exit 34
fi
rm -f -- "$units/{unit}.timer" "$units/{unit}.service" && rm -rf -- "$HOME/.config/soreno/automations/{key}" || exit 32
command -v systemctl >/dev/null 2>&1 && systemctl --user daemon-reload >/dev/null 2>&1
exit 0
"#
    )
}

// The `manual` marker tells the run it was not the timer.
fn run_now_script(session_id: &str, host: &str) -> String {
    let (unit, key) = names(session_id);
    format!(
        r#"set -u
{SYSTEMD}[ -f "$units/{unit}.service" ] || exit 35
{}: > "$base/{key}/manual" || exit 32
systemctl --user start {unit}.service >/dev/null 2>&1; c=$?
# A start joining a run already activating leaves the marker to the next one.
rm -f -- "$base/{key}/manual"
[ "$c" = 0 ] || exit 34
"#,
        host_line(host)
    )
}

/// One line per session: key, probe, `stale` while its `run` script is not at `RUN_VERSION`,
/// then its runs, oldest first: `history`, else the `last` line of older run scripts.
fn state_script(session_ids: &[&str]) -> String {
    let mut script = String::new();
    for session_id in session_ids {
        let key = remote_host::key(session_id);
        script.push_str(&format!(
            r#"a="$HOME/.config/soreno/automations/{key}"
m=; [ ! -f "$a/run" ] || [ "$(sed -n 2p "$a/run" 2>/dev/null)" = '{RUN_VERSION}' ] || m=stale
printf '%s\t%s\t%s' {key} "$( ( {} ) )" "$m"
f="$a/history"; [ -f "$f" ] || f="$a/last"
[ ! -f "$f" ] || tail -n {HISTORY_LIMIT} -- "$f" 2>/dev/null | while read -r at outcome detail trigger report; do
  printf '\t%s %s %s %s' "$at" "$outcome" "$detail" "$trigger"
  case $report in ''|*[!0-9-]*) ;; *) [ ! -s "$a/runs/$report/report" ] || printf ' %s' "$report" ;; esac
done
printf '\n'
"#,
            remote_host::probe_body(remote_host::TERMINALS, session_id)
        ));
    }
    script
}

/// The runs of each session, newest first, and whether its timer needs its `run` rewritten.
fn parse_state(output: &[u8]) -> Vec<(String, Vec<AgentAutomationRun>, bool)> {
    String::from_utf8_lossy(output)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            let key = fields.next()?.to_owned();
            let probe = fields.next()?;
            let stale = fields.next()? == "stale";
            let host = remote_host::parse_probe(probe.as_bytes())
                .unwrap_or(remote_host::RemoteHost::Absent);
            let mut runs = fields.rev().filter_map(parse_run).collect::<Vec<_>>();
            // Only the latest start can be the session's current run.
            if let Some(run) = runs.iter_mut().find(|run| run.outcome == "started") {
                match host {
                    remote_host::RemoteHost::Live => run.running = true,
                    remote_host::RemoteHost::Exited { code, .. } => run.exit_code = Some(code),
                    remote_host::RemoteHost::Absent => {}
                }
            }
            Some((key, runs, stale))
        })
        .collect()
}

/// Older scripts wrote no report, reason or trigger.
fn parse_run(record: &str) -> Option<AgentAutomationRun> {
    let mut fields = record.split_whitespace();
    let at = fields.next()?.parse::<u64>().ok()?;
    let outcome = fields.next()?;
    let detail = fields.next();
    let (exit_code, reason) = match outcome {
        "started" => (detail.and_then(|code| code.parse::<i32>().ok()), None),
        "failed" => (detail.and_then(|code| code.parse::<i32>().ok()), None),
        "skipped" => (
            None,
            detail
                .filter(|reason| remote_host::SKIPS.iter().any(|(_, known)| known == reason))
                .map(str::to_owned),
        ),
        _ => return None,
    };
    Some(AgentAutomationRun {
        at,
        outcome: outcome.into(),
        exit_code,
        running: false,
        reason,
        trigger: if fields.next() == Some("manual") {
            "manual"
        } else {
            "timer"
        }
        .into(),
        summary: None,
        report_id: fields
            .next()
            .filter(|id| {
                outcome == "started" && id.bytes().all(|b| b.is_ascii_digit() || b == b'-')
            })
            .map(str::to_owned),
    })
}

/// Fetch only newly published replies. No SSH call while a turn is pending or already cached;
/// a failed read is retried at the next refresh.
fn read_reports(
    key: &str,
    runs: &mut [AgentAutomationRun],
    previous: &[AgentAutomationRun],
    fetch: impl FnOnce(&str) -> Result<Vec<u8>>,
) -> Result<()> {
    let mut pending = Vec::new();
    let mut script = String::new();
    for run in runs {
        let Some(id) = &run.report_id else { continue };
        if let Some(saved) = previous
            .iter()
            .find(|saved| saved.report_id == run.report_id)
        {
            run.summary.clone_from(&saved.summary);
            continue;
        }
        script.push_str(&format!(
            "head -c {REPORT_LIMIT} -- \"$HOME/.config/soreno/automations/{key}/runs/{id}/report\" 2>/dev/null | base64 -w0; printf '\\n'\n"
        ));
        pending.push(run);
    }
    if !pending.is_empty() {
        #[derive(Deserialize)]
        struct Report {
            last_assistant_message: String,
        }
        let output = fetch(&script)?;
        let mut lines = output.split(|byte| *byte == b'\n');
        for run in pending {
            // Only published, so non-empty, reports are listed: an empty line is a failed read.
            let Some(line) = lines.next().filter(|line| !line.is_empty()) else {
                run.report_id = None;
                continue;
            };
            // `{}` closes a run without a reply.
            run.summary = STANDARD
                .decode(line)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Report>(&bytes).ok())
                .map(|report| report.last_assistant_message)
                .filter(|text| !text.trim().is_empty());
        }
    }
    Ok(())
}

/// The automated sessions of the projects `include` accepts.
pub(super) fn session_ids(store: &Store, include: impl Fn(&str) -> bool) -> Result<Vec<String>> {
    Ok(list::<AgentAutomation>(&store.db, "agent_automations")?
        .into_iter()
        .map(|automation| automation.input.session_id)
        .filter(|session_id| {
            require_session(store, session_id).is_ok_and(|session| include(&session.project_id))
        })
        .collect())
}

fn failure(status: u8, stderr: &[u8]) -> String {
    match status {
        31 => "[Automation/systemdUnavailable] User systemd is unavailable for this account: automations need a Linux server running systemd as init, with a working `systemctl --user`.".into(),
        32 => "[Automation/writeFailed] Could not write the automation files on the server (`~/.config/soreno/automations`, `~/.config/systemd/user`).".into(),
        33 => "[Automation/lingerRequired] Timers cannot keep running after logout: ask an administrator to run `sudo loginctl enable-linger $USER` on the server.".into(),
        34 => "[Automation/timerRejected] systemd rejected the automation timer: check `systemctl --user status 'soreno-automation-*'` on the server.".into(),
        35 => "[Automation/missingOnServer] This automation is missing from the server: save it again.".into(),
        _ => crate::ssh::failure_message(stderr),
    }
}

fn run(connection: &SshConnection, script: &str) -> Result<Vec<u8>> {
    let output =
        crate::ssh::run_output_with_timeout(connection, script, None, OUTPUT_LIMIT, TIMEOUT)?;
    if output.status == 0 {
        Ok(output.stdout)
    } else {
        Err(failure(output.status, &output.stderr))
    }
}

/// The scheduled session's project, its SSH server reached even when dormant: the user asked.
struct Target {
    project: AgentProject,
    session: AgentSession,
    connection: SshConnection,
}

impl AgentSessions {
    pub fn automations(&self) -> Result<Vec<AgentAutomation>> {
        list(&lock(&self.store)?.db, "agent_automations")
    }

    // shortcut: no `git_busy` check, so a save during a worktree removal targets the removed folder and
    // keeps its project; refuse while a Git lease is held if that removal flow grows common.
    fn automation_target(&self, session_id: &str) -> Result<Target> {
        let mut store = lock(&self.store)?;
        let session = require_session(&store, session_id)?;
        let project = require_project(&store, &session.project_id)?;
        if project_disconnected(&store.db, &project.id)? {
            return Err(
                "[SSH/projectDisconnected] This SSH project is disconnected. Reconnect it first."
                    .into(),
            );
        }
        let connection = project
            .environment
            .ssh
            .clone()
            .filter(|_| project.environment.kind == "ssh")
            .ok_or("Automations are only available for SSH projects.")?;
        wake_project(&mut store, &project.id)?;
        Ok(Target {
            project,
            session,
            connection,
        })
    }

    pub fn save_automation(&self, mut input: AgentAutomationInput) -> Result<AgentAutomation> {
        input.weekdays.sort_unstable();
        validate(&input)?;
        let _connection_change = lock(&self.connection_changes)?;
        let target = self.automation_target(&input.session_id)?;
        if target.session.kind != "terminal"
            || conversations::provider(&target.session.executable).is_none()
        {
            return Err("An automation runs a built-in agent (Claude Code, Codex, Pi or OMP) in a terminal.".into());
        }
        let args = automation_args(&lock(&self.store)?.db, &target.project, &target.session)??;
        let script = self.install_script(&target, &input, args)?;
        let (automation, created) = {
            let store = lock(&self.store)?;
            let previous =
                get::<AgentAutomation>(&store.db, "agent_automations", &input.session_id)?;
            let created = previous.is_none();
            let automation = match previous {
                Some(previous) => AgentAutomation { input, ..previous },
                None => AgentAutomation {
                    input,
                    runs: Vec::new(),
                    last_run: None,
                    seen_run_at: None,
                },
            };
            // Written before the timer is enabled: a lost SSH reply must not leave it invisible.
            if created {
                put(&store.db, &automation)?;
            }
            (automation, created)
        };
        let session_id = &automation.input.session_id;
        // shortcut: a kept row after a failed install and removal only returns the error, so the open view
        // lists it once reloaded; return the kept automation if such creations must show at once.
        if let Err(error) = run(&target.connection, &script) {
            if created {
                let _ = self.forget_failed_creation(session_id, || {
                    run(&target.connection, &remove_script(session_id))
                });
            }
            return Err(error);
        }
        // shortcut: an edit rewrites the `seen_run_at` read before the SSH call, so a run marked seen meanwhile
        // turns unread again; the panel disables opening while saving, re-read it here if another caller marks runs.
        if !created {
            put(&lock(&self.store)?.db, &automation)?;
        }
        Ok(automation)
    }

    fn install_script(
        &self,
        target: &Target,
        input: &AgentAutomationInput,
        args: AutomationArgs,
    ) -> Result<String> {
        let host = host_install::ensure(&target.connection)?;
        let (launch, group) = scheduled_session(&target.session, &host, args)?;
        if group {
            groups::create_group_directory(&target.project.environment, &target.project.path)?;
        }
        install_script(&target.project, &launch, input, &host)
    }

    /// Keeps the row, so the timer stays deletable from Soreno, unless its removal succeeded.
    fn forget_failed_creation(
        &self,
        session_id: &str,
        remove: impl FnOnce() -> Result<Vec<u8>>,
    ) -> Result<()> {
        remove()?;
        lock(&self.store)?
            .db
            .execute("DELETE FROM agent_automations WHERE id=?1", [session_id])
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn delete_automation(&self, session_id: &str, forget_locally: bool) -> Result<()> {
        id(session_id)?;
        let _connection_change = lock(&self.connection_changes)?;
        {
            let store = lock(&self.store)?;
            require(&store.db, session_id)?;
            if forget_locally {
                let session = require_session(&store, session_id)?;
                if !project_disconnected(&store.db, &session.project_id)? {
                    return Err("[Automation/projectConnected] The project is connected. Delete the automation to remove its timer from the server.".into());
                }
            }
        }
        if !forget_locally {
            let target = self.automation_target(session_id)?;
            run(&target.connection, &remove_script(session_id))?;
        }
        let store = lock(&self.store)?;
        store
            .db
            .execute("DELETE FROM agent_automations WHERE id=?1", [session_id])
            .map_err(|error| error.to_string())?;
        closed_sessions::reopen_unkept_sessions(&store.db)
    }

    pub fn run_automation(&self, session_id: &str) -> Result<AgentAutomation> {
        id(session_id)?;
        let _connection_change = lock(&self.connection_changes)?;
        require(&lock(&self.store)?.db, session_id)?;
        let target = self.automation_target(session_id)?;
        // Its timer may predate the refusal of its arguments.
        automation_args(&lock(&self.store)?.db, &target.project, &target.session)??;
        // Upgrade older timers before firing them manually.
        self.read_states(&target.connection, &[session_id])?;
        let host = host_install::ensure(&target.connection)?;
        run(&target.connection, &run_now_script(session_id, &host))?;
        self.read_states(&target.connection, &[session_id])?;
        require(&lock(&self.store)?.db, session_id)
    }

    /// Reads the last runs of the project's automations; a dormant server is never reached.
    pub fn refresh_automations(&self, project_id: &str) -> Result<Vec<AgentAutomation>> {
        id(project_id)?;
        let _connection_change = lock(&self.connection_changes)?;
        let (connection, session_ids) = {
            let store = lock(&self.store)?;
            let project = require_project(&store, project_id)?;
            let connection = project.environment.ssh.clone().filter(|_| {
                project.environment.kind == "ssh"
                    && !environment_dormant(&store, &project.environment)
            });
            let session_ids = session_ids(&store, |found| found == project_id)?;
            let connection = match connection {
                Some(connection) if !project_disconnected(&store.db, project_id)? => {
                    Some(connection)
                }
                _ => None,
            };
            (connection, session_ids)
        };
        if let Some(connection) = connection.filter(|_| !session_ids.is_empty()) {
            let ids = session_ids.iter().map(String::as_str).collect::<Vec<_>>();
            self.read_states(&connection, &ids)?;
        }
        self.automations()
    }

    /// Also upgrades timers installed by older versions.
    pub(super) fn read_states(
        &self,
        connection: &SshConnection,
        session_ids: &[&str],
    ) -> Result<()> {
        let mut states = Vec::new();
        for batch in session_ids.chunks(STATE_BATCH) {
            states.extend(parse_state(&run(connection, &state_script(batch))?));
        }
        let mut migrations = Vec::new();
        for session_id in session_ids {
            let key = remote_host::key(session_id);
            let Some(index) = states.iter().position(|(found, _, _)| *found == key) else {
                continue;
            };
            let (_, mut runs, stale) = states.swap_remove(index);
            let Some(automation) =
                get::<AgentAutomation>(&lock(&self.store)?.db, "agent_automations", session_id)?
            else {
                continue;
            };
            read_reports(&key, &mut runs, &automation.runs, |script| {
                crate::ssh::run(connection, script, None, HISTORY_LIMIT * REPORT_LIMIT * 2)
            })?;
            if automation.runs != runs {
                // A reply may have been marked seen during the SSH read.
                let store = lock(&self.store)?;
                let mut current = require(&store.db, session_id)?;
                current.last_run = runs.first().cloned();
                current.runs = runs;
                put(&store.db, &current)?;
            }
            if stale {
                migrations.push(automation.input);
            }
        }
        self.migrate(migrations, |target, input, args| {
            run(
                &target.connection,
                &self.install_script(target, input, args)?,
            )
            .map(drop)
        })
    }

    /// A timer whose arguments are refused since its install keeps its script and history:
    /// saving or running it reports the refusal.
    fn migrate(
        &self,
        inputs: Vec<AgentAutomationInput>,
        install: impl Fn(&Target, &AgentAutomationInput, AutomationArgs) -> Result<()>,
    ) -> Result<()> {
        for input in inputs {
            let target = self.automation_target(&input.session_id)?;
            let args = automation_args(&lock(&self.store)?.db, &target.project, &target.session)?;
            if let Ok(args) = args {
                install(&target, &input, args)?;
            }
        }
        Ok(())
    }

    pub fn mark_automation_seen(&self, session_id: &str) -> Result<AgentAutomation> {
        id(session_id)?;
        let store = lock(&self.store)?;
        let mut automation = require(&store.db, session_id)?;
        automation.seen_run_at = automation.last_run.as_ref().map(|run| run.at);
        put(&store.db, &automation)?;
        Ok(automation)
    }
}

#[cfg(test)]
impl AgentSessions {
    /// The SSH fixture has no systemd: installs the run script alone and returns the command
    /// that fires it as the timer would.
    pub(crate) fn install_unscheduled_automation(
        &self,
        input: AgentAutomationInput,
    ) -> Result<String> {
        let target = self.automation_target(&input.session_id)?;
        let host = host_install::ensure(&target.connection)?;
        let (_, key) = names(&input.session_id);
        let args = automation_args(&lock(&self.store)?.db, &target.project, &target.session)??;
        let (launch, _) = scheduled_session(&target.session, &host, args)?;
        let script = format!(
            "set -u\nbase=\"$HOME/.config/soreno/automations\"\na=\"$base/{key}\"\n(umask 077 && mkdir -p -- \"$a\") || exit 32\n{}{}printf '%s' {} > \"$a/run\" || exit 32",
            host_line(&host),
            install_reporter(&launch),
            quote(&run_script(
                &target.project,
                &launch,
                &input.prompt,
                &cli_install::environment(&target.project, &target.session.id, Some(&host))?,
            )?)
        );
        run(&target.connection, &script)?;
        put(
            &lock(&self.store)?.db,
            &AgentAutomation {
                input,
                runs: Vec::new(),
                last_run: None,
                seen_run_at: None,
            },
        )?;
        Ok(format!("sh \"$HOME/.config/soreno/automations/{key}/run\""))
    }
}

#[cfg(test)]
#[path = "automations_tests.rs"]
mod tests;
