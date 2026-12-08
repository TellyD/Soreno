//! Remote SSH sessions run under `soreno-host`, one master per session, so they outlive the
//! local `ssh` client; Soreno attaches through `ssh -T … soreno-host attach`.
use super::{host_install, remote_legacy, Result};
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
const WRAPPER: &str = concat!(
    r#"d=$1; case $(locale charmap 2>/dev/null) in UTF-8) ;; *) for l in C.UTF-8 en_US.UTF-8; do [ "$(LC_ALL=$l locale charmap 2>/dev/null)" = UTF-8 ] && { if [ -n "${LC_ALL:-}" ]; then export LC_ALL=$l; else export LC_CTYPE=$l; fi; break; }; done;; esac; "${SHELL:-/bin/bash}" -ilc "$2"; code=$?; "#,
    purge_prompt!(),
    r#"; exit "$code""#
);
const CONVERSATION_WRAPPER: &str = concat!(
    r#"d=$1; "${SHELL:-/bin/bash}" -ilc "$2"; code=$?; "#,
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
    /// A dtach run started before soreno-host.
    Legacy,
}

impl RemoteHost {
    pub(super) fn running(self) -> bool {
        self != RemoteHost::Absent
    }
}

pub(super) fn key(session_id: &str) -> String {
    let mut key = format!("{:x}", Sha256::digest(session_id.as_bytes()));
    key.truncate(32);
    key
}

pub(super) fn session_dir(root: &str, session_id: &str) -> String {
    format!("\"$HOME/.cache/soreno/{root}/{}\"", key(session_id))
}

/// Prints the session's `soreno-host status`, `legacy`, `absent` or `inspection_error`.
pub(super) fn probe_body(root: &str, session_id: &str) -> String {
    format!(
        r#"d={}
if [ -f "$d/host" ]; then
{SESSION_HOST}
  if [ -n "$exe" ]; then "$exe" status "$d" || printf absent; else printf absent; fi
  exit 0
fi
{}"#,
        session_dir(root, session_id),
        remote_legacy::probe_body()
    )
}

/// The run's state and, once it ended, its exit code.
pub(super) fn parse_probe(output: &[u8]) -> Result<(RemoteHost, Option<i32>)> {
    match output {
        b"absent" => Ok((RemoteHost::Absent, None)),
        b"legacy" => Ok((RemoteHost::Legacy, None)),
        b"inspection_error" => {
            Err("Impossible d’inspecter le processus dtach sur le serveur SSH.".into())
        }
        _ => {
            let status: serde_json::Value = serde_json::from_slice(output)
                .map_err(|_| "Réponse SSH inattendue lors de la détection de la session.")?;
            match status.get("state").and_then(serde_json::Value::as_str) {
                Some("live") => Ok((RemoteHost::Live, None)),
                Some("exited") => Ok((
                    RemoteHost::Absent,
                    status
                        .get("code")
                        .and_then(serde_json::Value::as_i64)
                        .and_then(|code| i32::try_from(code).ok()),
                )),
                Some("absent") => Ok((RemoteHost::Absent, None)),
                _ => Err("Réponse SSH inattendue lors de la détection de la session.".into()),
            }
        }
    }
}

/// An ended run counts as absent: the next start replaces it.
pub(super) fn probe(
    connection: &SshConnection,
    root: &str,
    session_id: &str,
) -> Result<RemoteHost> {
    let output = crate::ssh::run(connection, &probe_body(root, session_id), None, 4096)?;
    parse_probe(&output).map(|(host, _)| host)
}

/// The terminal sessions among `session_ids` whose run is live, in one SSH round trip.
pub(super) fn live(connection: &SshConnection, session_ids: &[String]) -> Result<Vec<String>> {
    let output = crate::ssh::run(connection, &live_script(session_ids), None, 64 * 1024)?;
    parse_live(&output, session_ids)
}

// `<index>\t<probe answer>` per session; a subshell each, since `probe_body` exits.
fn live_script(session_ids: &[String]) -> String {
    session_ids
        .iter()
        .enumerate()
        .map(|(index, session_id)| {
            format!(
                "printf '%s\\t' {index}\n(\n{}\n)\necho\n",
                probe_body(TERMINALS, session_id)
            )
        })
        .collect()
}

fn parse_live(output: &[u8], session_ids: &[String]) -> Result<Vec<String>> {
    let unexpected = || "Réponse SSH inattendue lors de la détection des services.".to_owned();
    let mut answered = vec![false; session_ids.len()];
    let mut live = Vec::new();
    for line in output.split(|byte| *byte == b'\n') {
        if line.is_empty() {
            continue;
        }
        let tab = line
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or_else(unexpected)?;
        let index = std::str::from_utf8(&line[..tab])
            .ok()
            .and_then(|index| index.parse::<usize>().ok())
            .filter(|index| *index < session_ids.len())
            .ok_or_else(unexpected)?;
        answered[index] = true;
        if parse_probe(&line[tab + 1..])?.0.running() {
            live.push(session_ids[index].clone());
        }
    }
    // A cut connection must not pass for runs that ended.
    if answered.contains(&false) {
        return Err(unexpected());
    }
    Ok(live)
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
        "d={}\n{listing}\n{SESSION_HOST}\n[ -n \"$exe\" ] || {{ printf 'soreno-host introuvable pour cette session.\\n' >&2; exit 1; }}\nexec \"$exe\" attach \"$d\"",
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
) -> Result<String> {
    let listing = listing_lines(label, agent);
    match state {
        RemoteHost::Absent => Ok(format!(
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
        )),
        RemoteHost::Live => Ok(attach_lines(TERMINALS, session_id, &listing)),
        RemoteHost::Legacy => Err("Une session dtach se rattache par son terminal.".into()),
    }
}

/// Starts or reattaches a Chat run; `inner` runs OMP on the run's pipes.
pub(super) fn conversation_script(
    host: &str,
    state: RemoteHost,
    session_id: &str,
    prompt: Option<&str>,
    inner: &str,
) -> Result<String> {
    match state {
        // Nothing lists Chat sessions on the server, so no label.
        RemoteHost::Absent => Ok(format!(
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
        )),
        RemoteHost::Live => Ok(attach_lines(CONVERSATIONS, session_id, "")),
        RemoteHost::Legacy => Err("Une session dtach se rattache par son terminal.".into()),
    }
}

/// Starts the terminal run detached with `"$h"`, where the desktop's next open attaches.
/// Exits 75 while a run of it still lives, 76 when that cannot be checked, else with spawn's status.
// shortcut: a desktop launch probed `Absent` just before the timer fires still recreates the directory
// between the check and the spawn; add a per-session remote lock if launches at the scheduled minute matter.
pub(super) fn scheduled_script(session_id: &str, label: &str, inner: &str) -> String {
    format!(
        "live=$( ( {} ) )\ncase \"$live\" in *'\"state\":\"live\"'*|legacy) exit 75;; inspection_error) exit 76;; esac\n{}",
        probe_body(TERMINALS, session_id),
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
    format!(
        r#"set -u
base="$HOME/.cache/soreno"
stopping=
for k in {keys}; do
  d="$base/$k"
  [ -f "$d/host" ] || continue
  {SESSION_HOST}
  [ -n "$exe" ] || continue
  "$exe" stop "$d" & stopping="$stopping $!"
done
for p in $stopping; do
  wait "$p" || {{ printf 'Une session soreno-host ne s’est pas arrêtée.\n' >&2; exit 1; }}
done
{}
for k in {keys}; do d="$base/$k"; {PURGE_PROMPT}; rm -rf -- "$d" || exit 1; done"#,
        remote_legacy::stop_body(&keys)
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

const ORPHANS_SCRIPT: &str = concat!(
    "exe=\n",
    any_host!(),
    "\n[ -n \"$exe\" ] || { printf '[]'; exit 0; }\n",
    r#"exec "$exe" list "$HOME/.cache/soreno/sessions""#
);

/// Live terminal runs on the server whose key is not in `owned`, in one SSH round trip.
pub(super) fn orphans(
    connection: &SshConnection,
    owned: &std::collections::HashSet<String>,
) -> Result<Vec<OrphanRun>> {
    let output = crate::ssh::run(connection, ORPHANS_SCRIPT, None, 1024 * 1024)?;
    parse_orphans(&output, owned)
}

fn parse_orphans(
    output: &[u8],
    owned: &std::collections::HashSet<String>,
) -> Result<Vec<OrphanRun>> {
    #[derive(serde::Deserialize)]
    struct Entry {
        key: String,
        state: String,
        label: String,
    }
    let entries: Vec<Entry> = serde_json::from_slice(output)
        .map_err(|_| "Réponse SSH inattendue lors de la recherche des sessions perdues.")?;
    Ok(entries
        .into_iter()
        .filter(|entry| {
            entry.state == "live" && valid_key(&entry.key) && !owned.contains(&entry.key)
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
    const INVALID: &str = "Chemin du presse-papiers distant invalide.";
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
