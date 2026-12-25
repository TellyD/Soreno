//! Remote SSH sessions run under `soreno-host`, one master per session, so they outlive the
//! local `ssh` client; Soreno attaches through `ssh -T … soreno-host attach`.
use super::{host_install, Result};
use crate::ssh::{quote, SshConnection};
use sha2::{Digest, Sha256};

/// Terminal sessions, which `soreno-attach` lists.
pub(super) const TERMINALS: &str = "sessions";
/// OMP Chat sessions: RPC JSON lines over pipes.
pub(super) const CONVERSATIONS: &str = "conversations";
// Removes the run's prompt directory (`upload_prompt_files`) named in `$d/prompt`, read from `$d`.
macro_rules! purge_prompt {
    () => {
        r#"p=; IFS= read -r p 2>/dev/null < "$d/prompt"; case ${p#/tmp/soreno-agent-} in "$p"|*[!A-Za-z0-9]*) ;; ??????????) rm -rf -- "$p";; esac"#
    };
}
const PURGE_PROMPT: &str = purge_prompt!();
// The grid decodes UTF-8 only: under a POSIX locale (no LANG from a macOS GUI app) readline
// misreads U+00A0 and non-ASCII prompts. A set LC_ALL overrides LC_CTYPE, so it is the one replaced.
// Without a terminal, `trap : TERM` (reset by exec) keeps the wrapper, the group leader, until its
// program ends on Stop. shortcut: a terminal run's foreground job gets only the hangup, no TERM
// grace, and a HUP-tolerant one survives Stop; terminate run-owned, identity-checked processes if
// users hit it.
const WRAPPER: &str = concat!(
    r#"[ -t 0 ] || trap : TERM; d=$1; case $(locale charmap 2>/dev/null) in UTF-8) ;; *) for l in C.UTF-8 en_US.UTF-8; do [ "$(LC_ALL=$l locale charmap 2>/dev/null)" = UTF-8 ] && { if [ -n "${LC_ALL:-}" ]; then export LC_ALL=$l; else export LC_CTYPE=$l; fi; break; }; done;; esac; "${SHELL:-/bin/bash}" -ilc "$2"; code=$?; "#,
    purge_prompt!(),
    r#"; exit "$code""#
);
const CONVERSATION_WRAPPER: &str = concat!(
    r#"[ -t 0 ] || trap : TERM; d=$1; "${SHELL:-/bin/bash}" -ilc "$2"; code=$?; "#,
    purge_prompt!(),
    r#"; exit "$code""#
);
// Sets `$exe` to any installed `soreno-host`, empty if none.
macro_rules! any_host {
    () => {
        r#"for exe in "$HOME"/.cache/soreno/host/*/soreno-host; do [ -f "$exe" ] && [ ! -L "$exe" ] && [ -x "$exe" ] && break; exe=; done"#
    };
}
/// `$exe`: the `soreno-host` of the session's master, else any installed one: another installation's
/// gc may remove a run's binary, and every version speaks the socket protocol; empty if none.
const SESSION_HOST: &str = concat!(
    r#"exe= v= k= r=; read -r v k r exe < "$d/host" 2>/dev/null || exe=
case $exe in "$HOME"/.cache/soreno/host/*/soreno-host) [ -x "$exe" ] || exe= ;; *) exe= ;; esac
[ -n "$exe" ] || "#,
    any_host!()
);
/// Size of a run started without a client; the first attach sets its own.
const DETACHED_SIZE: (u16, u16) = (80, 24);
const LABEL_LIMIT: usize = 120;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum RemoteHost {
    Absent,
    Live,
    /// Ended with `code`; the next start replaces it. `run` tells it from the runs after it.
    Exited {
        run: u128,
        code: i32,
    },
}

impl RemoteHost {
    pub(super) fn running(self) -> bool {
        self == RemoteHost::Live
    }
}

/// A terminal run as the server's `soreno-host list` reports it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct RemoteRun {
    pub(super) host: RemoteHost,
    /// `working`, `blocked` or `idle` while live, when its `soreno-host` reports it.
    pub(super) activity: Option<String>,
}

pub(super) fn key(session_id: &str) -> String {
    let mut key = format!("{:x}", Sha256::digest(session_id.as_bytes()));
    key.truncate(32);
    key
}

pub(super) fn session_dir(root: &str, session_id: &str) -> String {
    format!("\"$HOME/.cache/soreno/{root}/{}\"", key(session_id))
}

/// Prints the session's `soreno-host status`, or `absent`.
// shortcut: a dtach run of Soreno 1.6.0 or older still alive reads `absent`, so opening it starts a second agent and Stop leaves the old one running (1.6.7 notes give the manual `pkill`); detect and stop its dtach master again if users report one.
pub(super) fn probe_body(root: &str, session_id: &str) -> String {
    format!(
        r#"d={}
[ -f "$d/host" ] || {{ printf absent; exit 0; }}
{SESSION_HOST}
if [ -n "$exe" ]; then "$exe" status "$d" || printf absent; else printf absent; fi"#,
        session_dir(root, session_id),
    )
}

/// The JSON of `soreno-host status`, or of an entry of `soreno-host list`.
#[derive(serde::Deserialize)]
struct HostStatus {
    state: String,
    #[serde(default)]
    run: String,
    code: Option<i32>,
    activity: Option<String>,
}

impl HostStatus {
    fn host(&self) -> Option<RemoteHost> {
        match self.state.as_str() {
            "live" => Some(RemoteHost::Live),
            "exited" => Some(RemoteHost::Exited {
                run: u128::from_str_radix(&self.run, 16).ok()?,
                code: self.code?,
            }),
            "absent" => Some(RemoteHost::Absent),
            _ => None,
        }
    }
}

pub(super) fn parse_probe(output: &[u8]) -> Result<RemoteHost> {
    if output == b"absent" {
        return Ok(RemoteHost::Absent);
    }
    serde_json::from_slice::<HostStatus>(output)
        .ok()
        .and_then(|status| status.host())
        .ok_or_else(|| "Unexpected SSH response while detecting the session.".into())
}

pub(super) fn probe(
    connection: &SshConnection,
    root: &str,
    session_id: &str,
) -> Result<RemoteHost> {
    let output = crate::ssh::run(connection, &probe_body(root, session_id), None, 4096)?;
    parse_probe(&output)
}

#[derive(serde::Deserialize)]
struct Entry {
    key: String,
    label: String,
    #[serde(flatten)]
    status: HostStatus,
}

// This version's `soreno-host` first: an older one, kept by its live runs, reports no activity.
fn list_script() -> String {
    format!(
        r#"for exe in {} "$HOME"/.cache/soreno/host/*/soreno-host; do [ -f "$exe" ] && [ ! -L "$exe" ] && [ -x "$exe" ] && break; exe=; done
[ -n "$exe" ] || {{ printf '[]'; exit 0; }}
exec "$exe" list "$HOME/.cache/soreno/sessions""#,
        host_install::embedded_paths()
    )
}

fn parse_list(output: &[u8]) -> Result<Vec<Entry>> {
    serde_json::from_slice(output)
        .map_err(|_| "Unexpected SSH response while reading the server's sessions.".into())
}

fn runs_of(entries: Vec<Entry>) -> std::collections::HashMap<String, RemoteRun> {
    entries
        .into_iter()
        .filter_map(|Entry { key, status, .. }| {
            let host = status.host()?;
            Some((
                key,
                RemoteRun {
                    host,
                    activity: status.activity,
                },
            ))
        })
        .collect()
}

/// The server's terminal runs by session key, in one SSH round trip.
pub(super) fn runs(
    connection: &SshConnection,
) -> Result<std::collections::HashMap<String, RemoteRun>> {
    let output = crate::ssh::run(connection, &list_script(), None, 1024 * 1024)?;
    Ok(runs_of(parse_list(&output)?))
}

/// The terminal sessions among `session_ids` whose run is live, in one SSH round trip.
pub(super) fn live(connection: &SshConnection, session_ids: &[String]) -> Result<Vec<String>> {
    let runs = runs(connection)?;
    Ok(session_ids
        .iter()
        .filter(|session_id| {
            runs.get(&key(session_id))
                .is_some_and(|run| run.host.running())
        })
        .cloned()
        .collect())
}

/// The terminal run's state, and the `soreno-host` a new run starts with.
pub(super) fn prepare(
    kind: &str,
    connection: Option<&SshConnection>,
    session_id: &str,
) -> Result<(Option<RemoteHost>, Option<String>)> {
    match (kind, connection) {
        ("ssh", Some(connection)) => {
            let host = probe(connection, TERMINALS, session_id)?;
            let path = host_install::ensure(connection)?;
            Ok((Some(host), Some(path)))
        }
        _ => Ok((None, None)),
    }
}

// Lists the session in `soreno-attach`; best effort, it must never block the launch.
fn label_line(label: &str) -> String {
    let label: String = label
        .chars()
        .filter(|c| !c.is_control())
        .take(LABEL_LIMIT)
        .collect();
    format!(
        "printf '%s\\n' {} > \"$d/label\" 2>/dev/null || :",
        quote(&label)
    )
}

pub(super) fn listing_lines(label: &str, agent: Option<&str>) -> String {
    let agent = match agent {
        // Renamed into place: the launch purge must never read a half-written pointer.
        Some(directory) => format!(
            "printf '%s\\n' {} > \"$d/agent.tmp\" 2>/dev/null && mv -f -- \"$d/agent.tmp\" \"$d/agent\" 2>/dev/null || :",
            quote(directory)
        ),
        None => "rm -f -- \"$d/agent\" 2>/dev/null || :".into(),
    };
    format!("{}\n{agent}", label_line(label))
}

// Renames a running terminal session; a missing directory means it is not running.
fn label_script(session_id: &str, label: &str) -> String {
    format!(
        "d={}\n[ -d \"$d\" ] || exit 0\n{}",
        session_dir(TERMINALS, session_id),
        label_line(label)
    )
}

pub(super) fn set_label(connection: &SshConnection, session_id: &str, label: &str) -> Result<()> {
    crate::ssh::run(connection, &label_script(session_id, label), None, 64).map(|_| ())
}

/// Starts a run with `host`, a shell word naming the binary. Exits 75 when another start made
/// the session live meanwhile. `prompt` is the run's prompt directory, which the run removes.
#[allow(clippy::too_many_arguments)]
fn spawn_lines(
    host: &str,
    kind: &str,
    root: &str,
    session_id: &str,
    listing: &str,
    prompt: Option<&str>,
    inner: &str,
    (cols, rows): (u16, u16),
) -> String {
    let wrapper = if root == CONVERSATIONS {
        CONVERSATION_WRAPPER
    } else {
        WRAPPER
    };
    let prompt = prompt
        .map(|prompt| format!("printf '%s\\n' {} > \"$d/prompt\" || exit\n", quote(prompt)))
        .unwrap_or_default();
    // The previous run's prompt directory outlives it when that run was killed.
    format!(
        "d={}\nh={host}\n[ ! -S \"$d/socket\" ] || ! \"$h\" status \"$d\" 2>/dev/null | grep -q '\"state\":\"live\"' || exit 75\n{PURGE_PROMPT}\nrm -rf -- \"$d\" && (umask 077 && mkdir -p -- \"$d\" \"$d/clipboard\") || exit\n{prompt}{listing}\n\"$h\" spawn \"$d\" {kind} {cols} {rows} -- sh -c {} soreno \"$d\" {} || exit",
        session_dir(root, session_id),
        quote(wrapper),
        quote(inner),
    )
}

fn attach_lines(root: &str, session_id: &str, listing: &str) -> String {
    format!(
        "d={}\n{listing}\n{SESSION_HOST}\n[ -n \"$exe\" ] || {{ printf 'soreno-host not found for this session.\\n' >&2; exit 1; }}\nexec \"$exe\" attach \"$d\"",
        session_dir(root, session_id)
    )
}

/// For `crate::ssh::command`: starts the terminal run with `host` when absent, then attaches it.
/// `agent` is the remote launch directory of a conversation-integrated agent; `prompt` see
/// `spawn_lines`.
#[allow(clippy::too_many_arguments)]
pub(super) fn terminal_script(
    host: &str,
    state: RemoteHost,
    session_id: &str,
    label: &str,
    agent: Option<&str>,
    prompt: Option<&str>,
    inner: &str,
    size: (u16, u16),
) -> String {
    let listing = listing_lines(label, agent);
    if state.running() {
        return attach_lines(TERMINALS, session_id, &listing);
    }
    format!(
        "{}\nexec \"$h\" attach \"$d\"",
        spawn_lines(
            &quote(host),
            "terminal",
            TERMINALS,
            session_id,
            &listing,
            prompt,
            inner,
            size
        )
    )
}

/// Starts or reattaches a Chat run; `inner` runs OMP on the run's pipes.
pub(super) fn conversation_script(
    host: &str,
    state: RemoteHost,
    session_id: &str,
    prompt: Option<&str>,
    inner: &str,
) -> String {
    if state.running() {
        return attach_lines(CONVERSATIONS, session_id, "");
    }
    // Nothing lists Chat sessions on the server, so no label.
    format!(
        "{}\nexec \"$h\" attach \"$d\"",
        spawn_lines(
            &quote(host),
            "pipes",
            CONVERSATIONS,
            session_id,
            "",
            prompt,
            inner,
            DETACHED_SIZE
        )
    )
}

/// Exit codes of a scheduled start skipped because the previous run still lives.
pub(super) const SKIPS: [(i32, &str); 5] = [
    (75, "unknown"),
    (76, "working"),
    (77, "blocked"),
    (78, "attached"),
    (79, "done"),
];

/// Starts the terminal run detached with `"$h"`, where the desktop's next open attaches. A previous
/// run that reported `idle` with no client is stopped first, as is a `done` one whose agent keeps
/// `SORENO_AUTOMATION_QUIET` present: no background agent runs. Any other live one is left alone and
/// the start exits with its `SKIPS` code. Else exits with spawn's status.
// The marker lives in the session directory: every spawn, the desktop's included, removes it first.
// `"$h" status`: an older session host reports `idle` for a program that never reported anything.
// shortcut: a desktop launch probed `Absent` just before the timer fires still recreates the directory
// between the check and the spawn; add a per-session remote lock if launches at the scheduled minute matter.
// shortcut: a client attaching between the status read and the stop sees its idle run replaced; lock the
// session in soreno-host if users open runs at the scheduled minute.
// shortcut: a run that ended without any client keeps its master live for soreno-host's 5 s `FIRST_ATTACH`, so a timer firing then is skipped; have `status` report `exited` once the code is written if back-to-back runs need it.
pub(super) fn scheduled_script(session_id: &str, label: &str, inner: &str) -> String {
    format!(
        r#"d={}
s=$("$h" status "$d" 2>/dev/null)
case $s in *'"state":"live"'*)
  case $s in *'"activity":"working"'*) exit 76;; *'"activity":"blocked"'*) exit 77;; esac
  case $s in *'"clients":0,'*|*'"clients":0}}'*) ;; *) exit 78;; esac
  case $s in
    *'"activity":"idle"'*) ;;
    *'"activity":"done"'*) [ -e "$d/quiet" ] || exit 79;;
    *) exit 75;;
  esac
  "$h" stop "$d" >/dev/null || exit
esac
export SORENO_HOST_ANSWER_STATUS=1 SORENO_AUTOMATION_QUIET="$d/quiet"
{}"#,
        session_dir(TERMINALS, session_id),
        spawn_lines(
            "\"$h\"",
            "terminal",
            TERMINALS,
            session_id,
            &listing_lines(label, None),
            None,
            inner,
            DETACHED_SIZE,
        )
    )
}

pub(super) fn attach_command(connection: &SshConnection, session_id: &str) -> String {
    let mut command = String::from("ssh -t");
    if let Some(port) = connection.port {
        command.push_str(&format!(" -p {port}"));
    }
    if let Some(user) = &connection.user {
        command.push_str(" -l ");
        // Validated users only need quoting for a Windows domain backslash; double
        // quotes are stripped by cmd.exe, PowerShell and POSIX shells alike.
        if user.contains('\\') {
            command.push_str(&format!("\"{user}\""));
        } else {
            command.push_str(user);
        }
    }
    // Relative to the remote home: a local shell would expand `~` itself.
    command.push_str(&format!(
        " {} {} {}",
        connection.host,
        host_install::ATTACH_HELPER_PATH,
        key(session_id)
    ));
    command
}

// Covers both roots: callers end sessions without knowing their kind. Masters stop in parallel.
fn stop_script(session_ids: &[&str]) -> String {
    stop_keys_script(&session_ids.iter().map(|id| key(id)).collect::<Vec<_>>())
}

fn stop_keys_script(keys: &[String]) -> String {
    let keys = keys
        .iter()
        .flat_map(|key| [TERMINALS, CONVERSATIONS].map(|root| format!("{root}/{key}")))
        .collect::<Vec<_>>()
        .join(" ");
    // shortcut: a stale socket (master SIGKILLed) with no host installed blocks deletion until a
    // launch reinstalls soreno-host, as stopping never calls `ensure`; reinstall first if users hit it.
    format!(
        r#"set -u
base="$HOME/.cache/soreno"
stopping= unstoppable=
for k in {keys}; do
  d="$base/$k"
  [ -f "$d/host" ] || continue
  {SESSION_HOST}
  # A master removes its socket on exit: without one the run is dead, else it must stay findable.
  [ -n "$exe" ] || {{ [ -S "$d/socket" ] && unstoppable=1; continue; }}
  "$exe" stop "$d" & stopping="$stopping $!"
done
for p in $stopping; do
  wait "$p" || {{ printf 'A soreno-host session did not stop.\n' >&2; exit 1; }}
done
[ -z "$unstoppable" ] || {{ printf 'No soreno-host can stop a running session.\n' >&2; exit 1; }}
for k in {keys}; do d="$base/$k"; {PURGE_PROMPT}; rm -rf -- "$d" || exit 1; done"#
    )
}

pub(super) fn stop(connection: &SshConnection, session_ids: &[&str]) -> Result<()> {
    if session_ids.is_empty() {
        return Ok(());
    }
    crate::ssh::run(connection, &stop_script(session_ids), None, 64).map(|_| ())
}

/// Stops runs by session directory key; callers validate the keys.
pub(super) fn stop_keys(connection: &SshConnection, keys: &[String]) -> Result<()> {
    if keys.is_empty() {
        return Ok(());
    }
    crate::ssh::run(connection, &stop_keys_script(keys), None, 64).map(|_| ())
}

pub(super) fn valid_key(key: &str) -> bool {
    key.len() == 32
        && key
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// A live terminal run whose session this Soreno does not know.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub(crate) struct OrphanRun {
    pub(crate) key: String,
    pub(crate) label: String,
}

/// Live terminal runs on the server whose key is not in `owned`, in one SSH round trip.
pub(super) fn orphans(
    connection: &SshConnection,
    owned: &std::collections::HashSet<String>,
) -> Result<Vec<OrphanRun>> {
    let output = crate::ssh::run(connection, &list_script(), None, 1024 * 1024)?;
    parse_orphans(&output, owned)
}

fn parse_orphans(
    output: &[u8],
    owned: &std::collections::HashSet<String>,
) -> Result<Vec<OrphanRun>> {
    Ok(parse_list(output)?
        .into_iter()
        .filter(|entry| {
            entry.status.state == "live" && valid_key(&entry.key) && !owned.contains(&entry.key)
        })
        .map(|Entry { key, label, .. }| OrphanRun { key, label })
        .collect())
}

pub(super) fn clipboard_directory_script(root: &str, session_id: &str) -> String {
    format!(
        "set -eu; umask 077; dir={}/clipboard; mkdir -p -- \"$dir\"; test ! -L \"$dir\"; printf '%s' \"$dir\"",
        session_dir(root, session_id)
    )
}

pub(super) fn clipboard_directory(output: Vec<u8>, root: &str, session_id: &str) -> Result<String> {
    const INVALID: &str = "Invalid remote clipboard path.";
    let path = String::from_utf8(output).map_err(|_| INVALID.to_string())?;
    let suffix = format!("/.cache/soreno/{root}/{}/clipboard", key(session_id));
    if !path.starts_with('/') || path.chars().any(char::is_control) || !path.ends_with(&suffix) {
        return Err(INVALID.into());
    }
    Ok(path)
}

#[cfg(all(test, unix))]
#[path = "remote_host_tests.rs"]
pub(super) mod tests;
