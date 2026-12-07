//! shortcut: dtach runs started by Soreno 1.6 or older stay attachable and stoppable with the
//! dtach already on their server, and nothing new starts under it; delete this module,
//! `RemoteHost::Legacy` and its callers in 1.9, two releases after soreno-host replaced dtach.
use super::{output::Segment, remote_host, Result};
use crate::ssh::{quote, SshConnection};

/// Whether `$pid`, read from `$d/pid` with `$token`, is the session's dtach master.
const VERIFY_RUN: &str = r#"is_run() {
  test -S "$d/socket" && kill -0 "$pid" 2>/dev/null || return 1
  case "$token" in ????????????????????????????????) ;; *) return 1;; esac
  case "$token" in *[!0-9a-f]*) return 1;; esac
  if info=$(LC_ALL=C ps -ww -p "$pid" -o pid=,comm=,args= 2>/dev/null); then :
  elif info=$(LC_ALL=C ps -o pid=,comm=,args= 2>/dev/null); then :
  else return 2
  fi
  record=$(printf '%s\n' "$info" | while read -r found_pid found_comm found_args; do
    test "$found_pid" = "$pid" || continue
    printf '%s %s\n' "$found_comm" "$found_args"
    break
  done)
  test -n "$record" || return 1
  comm=${record%% *}; comm=${comm##*/}; args=${record#* }
  test "$comm" = dtach || return 1
  printf '%s\n' "$args" | grep -F -- "$d/socket" >/dev/null 2>&1 || return 1
  printf '%s\n' "$args" | grep -F -- "$token" >/dev/null 2>&1
}"#;
const DTACH: &str = r#"dtach=
for c in "$HOME"/.cache/soreno/dtach/*/dtach; do [ -f "$c" ] && [ -x "$c" ] && { dtach=$c; break; }; done
[ -n "$dtach" ] || { printf 'dtach introuvable sur le serveur SSH.\n' >&2; exit 1; }"#;
// Shells and Node TUIs redraw only when the size really changes, so dtach's SIGWINCH at an
// unchanged size shows nothing: grow the detached PTY by a row first; attaching restores it.
const FORCE_REDRAW: &str = r#"t=$(cat "$d/tty" 2>/dev/null) || t=
case "$t" in /dev/*)
  size=$(stty size < "$t" 2>/dev/null) || size=
  case "$size" in [0-9]*' '[0-9]*)
    set -- $size
    stty rows "$(($1 + 1))" < "$t" 2>/dev/null && { sleep 0.3 2>/dev/null || sleep 1; };;
  esac;;
esac"#;
// The dtach client always exits 0 on EOF: report the session's own exit code.
const TAIL: &str = r#"code=$?
if [ -f "$d/status" ]; then code=$(cat "$d/status"); rm -rf -- "$d"; fi
exit "$code""#;
// dtach skips output for a client that cannot take it while another can: a client stranded by a
// dropped connection would make the new one lose JSON lines. SIGKILL: on SIGTERM a stranded client
// blocks for good writing to its dead terminal, and the master never serves the new attach.
const DETACH_OTHERS: &str = r#"m=; read m _ < "$d/pid" 2>/dev/null || m=; { ps -A -ww -o pid= -o args= 2>/dev/null || ps -o pid= -o args= 2>/dev/null; } | S="$d/socket" M="$m" awk '$2 ~ /\/dtach$/ && $4 == ENVIRON["S"] && ($3 == "-a" || $3 == "-c" && ENVIRON["M"] ~ /^[0-9]+$/ && $1 != ENVIRON["M"]) { print $1 }' | while read -r p; do kill -9 "$p" 2>/dev/null; done"#;
const CONVERSATION_TAIL: &str = r#"code=$?
if [ -f "$d/status" ]; then code=$(cat "$d/status"); tail -c 16384 "$d/stderr" 2>/dev/null; rm -rf -- "$d"; fi
exit "$code""#;

/// Prints `legacy`, `absent` or `inspection_error` for the dtach run of `$d`.
pub(super) fn probe_body() -> String {
    format!(
        r#"{VERIFY_RUN}
pid= token= extra=
read pid token extra < "$d/pid" 2>/dev/null || pid=
case "$pid" in ''|*[!0-9]*) printf absent; exit 0;; esac
if [ -n "$extra" ]; then printf absent; exit 0; fi
is_run; result=$?
case "$result" in 0) printf legacy;; 1) printf absent;; *) printf inspection_error;; esac"#
    )
}

/// TERM then KILL to the dtach masters among `keys` (`root/key` under `$base`); exits 2 when
/// they cannot be inspected.
pub(super) fn stop_body(keys: &str) -> String {
    let each = |action: &str| {
        format!(
            r#"for k in {keys}; do
  d="$base/$k"; pid= token= extra=
  read pid token extra < "$d/pid" 2>/dev/null || pid=
  case "$pid" in ''|*[!0-9]*) continue;; esac
  [ -z "$extra" ] || continue
  is_run; result=$?
  [ "$result" -ne 2 ] || exit 2
  [ "$result" -ne 0 ] || {action}
done"#
        )
    };
    format!(
        "{VERIFY_RUN}\n{}\ni=0\nwhile [ \"$i\" -lt 5 ]; do\n  alive=\n  {}\n  [ -z \"$alive\" ] && break; sleep 1; i=$((i+1))\ndone\n{}",
        each("kill -TERM \"$pid\" 2>/dev/null"),
        each("alive=1"),
        each("kill -KILL \"$pid\" 2>/dev/null"),
    )
}

fn ssh_tty(connection: &SshConnection, script: &str) -> Result<Vec<String>> {
    if script.contains('\0') {
        return Err("Commande SSH contenant un caractère nul.".into());
    }
    let mut args = crate::ssh::arguments(connection)?;
    // No escape character: no input sequence can act on the connection.
    args.extend([
        "-tt".into(),
        "-e".into(),
        "none".into(),
        "--".into(),
        connection.host.clone(),
        format!("sh -c {}", quote(script)),
    ]);
    Ok(args)
}

/// Attaches the terminal run through a remote terminal, as Soreno 1.6 did.
pub(super) fn terminal_command(
    connection: &SshConnection,
    session_id: &str,
    listing: &str,
    default_shell: bool,
) -> Result<portable_pty::CommandBuilder> {
    let (force_redraw, options) = if default_shell {
        ("", "-E -z -r ctrl_l")
    } else {
        (FORCE_REDRAW, "-E -z -r winch")
    };
    let script = format!(
        "d={}\n{listing}\n{DTACH}\n{force_redraw}\n\"$dtach\" -a \"$d/socket\" {options}\n{TAIL}",
        remote_host::session_dir(remote_host::TERMINALS, session_id),
    );
    let mut command = portable_pty::CommandBuilder::new("ssh");
    command.args(ssh_tty(connection, &script)?);
    command.env("TERM", "xterm-256color");
    Ok(command)
}

/// Attaches the Chat run's terminal, which carries OMP's JSON lines.
pub(super) fn conversation_command(
    connection: &SshConnection,
    session_id: &str,
) -> Result<std::process::Command> {
    let script = format!(
        "d={}\n{DETACH_OTHERS}\n{DTACH}\n\"$dtach\" -a \"$d/socket\" -E -z -r none\n{CONVERSATION_TAIL}",
        remote_host::session_dir(remote_host::CONVERSATIONS, session_id),
    );
    let mut command = std::process::Command::new("ssh");
    command.args(ssh_tty(connection, &script)?);
    Ok(command)
}

/// What the dtach client prints when its session ends.
const DTACH_EOF: &str = "[EOF - dtach terminating]";

/// Reads the terminal of `conversation_command` and gives each line to `record` with whether it
/// began in dtach's replay (backlog: the run's output while no client read it); `record` tells
/// whether it was one. `replayed` runs once the replay is over. Other live text (OMP's stderr
/// shares the terminal, the client's preamble tells why an attach failed) goes to `log`.
pub(super) fn read_conversation(
    mut terminal: impl std::io::Read,
    mut record: impl FnMut(&str, bool) -> bool,
    replayed: impl FnOnce(),
    mut log: impl FnMut(&str),
) {
    let mut text = |text: &str| {
        for line in crate::skills::strip_ansi(text).lines() {
            let line = line.trim();
            if !line.is_empty() && line != DTACH_EOF {
                log(line);
            }
        }
    };
    let mut take = |line: &[u8], backlog: bool| {
        let line = String::from_utf8_lossy(line);
        let line = line.trim_end_matches(['\n', '\r']);
        // The replay's first line may be cut: it fails to parse, and backlog is never logged.
        if !record(line, backlog) && !backlog {
            text(line);
        }
    };
    let mut framing = HistoryFraming::new();
    let mut replayed = Some(replayed);
    // The client's screen clearing, or why it could not attach.
    let mut preamble = Some(Vec::new());
    let mut line = Vec::new();
    // Whether `line` began in the replay.
    let mut line_backlog = false;
    let mut segment = |segment: Segment| {
        let (bytes, backlog) = match segment {
            Segment::History(bytes) => {
                preamble = None;
                (bytes, true)
            }
            Segment::Live(bytes) => {
                if let Some(preamble) = &mut preamble {
                    preamble.extend(bytes);
                    return false;
                }
                (bytes, false)
            }
        };
        for piece in bytes.split_inclusive(|byte| *byte == b'\n') {
            if line.is_empty() {
                line_backlog = backlog;
            }
            line.extend_from_slice(piece);
            if piece.ends_with(b"\n") {
                take(&std::mem::take(&mut line), line_backlog);
            }
        }
        // Whether a replayed line is still incomplete.
        line_backlog && !line.is_empty()
    };
    let mut pending = false;
    let mut buffer = vec![0; 64 * 1024];
    loop {
        let count = match terminal.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(count) => count,
        };
        for piece in framing.push(&buffer[..count]) {
            pending = segment(piece);
        }
        if framing.replayed() && !pending {
            if let Some(replayed) = replayed.take() {
                replayed();
            }
        }
    }
    for piece in framing.finish() {
        segment(piece);
    }
    if !line.is_empty() {
        take(&line, line_backlog);
    }
    if let Some(preamble) = preamble {
        text(&String::from_utf8_lossy(&preamble));
    }
}

const BEGIN: &[u8] = b"\x1b]5379;dtach-history-begin\x07";
const END: &[u8] = b"\x1b]5379;dtach-history-end\x07";
/// The replay precedes any program output; only the ssh/dtach preamble comes first.
const PREAMBLE_LIMIT: usize = 64 * 1024;
/// dtach retains 1 MiB plus a short mode sequence.
const HISTORY_LIMIT: usize = 1024 * 1024 + 64 * 1024;

enum State {
    Preamble { seen: usize },
    History(Vec<u8>),
    Done,
}

/// Separates the replay dtach frames on attach from the run's live output.
pub(super) struct HistoryFraming {
    state: State,
    /// Bytes that may begin the marker the current state waits for.
    pending: Vec<u8>,
}

impl HistoryFraming {
    pub(super) fn new() -> Self {
        Self {
            state: State::Preamble { seen: 0 },
            pending: Vec::new(),
        }
    }

    pub(super) fn push(&mut self, bytes: &[u8]) -> Vec<Segment> {
        let mut segments = Vec::new();
        let mut live = Vec::new();
        for (index, &byte) in bytes.iter().enumerate() {
            let mut ended = None;
            match &mut self.state {
                State::Done => {
                    live.extend_from_slice(&bytes[index..]);
                    break;
                }
                State::Preamble { seen } => {
                    self.pending.push(byte);
                    while !BEGIN.starts_with(&self.pending) {
                        live.push(self.pending.remove(0));
                        *seen += 1;
                    }
                    if self.pending == BEGIN {
                        self.pending.clear();
                        self.state = State::History(Vec::new());
                    } else if *seen > PREAMBLE_LIMIT {
                        live.append(&mut self.pending);
                        self.state = State::Done;
                    }
                }
                State::History(history) => {
                    self.pending.push(byte);
                    while !END.starts_with(&self.pending) {
                        history.push(self.pending.remove(0));
                    }
                    if self.pending == END || history.len() > HISTORY_LIMIT {
                        self.pending.clear();
                        ended = Some(std::mem::take(history));
                    }
                }
            }
            if let Some(history) = ended {
                self.state = State::Done;
                if !live.is_empty() {
                    segments.push(Segment::Live(std::mem::take(&mut live)));
                }
                segments.push(Segment::History(history));
            }
        }
        if !live.is_empty() {
            segments.push(Segment::Live(live));
        }
        segments
    }

    /// Releases held bytes when the stream ends.
    pub(super) fn finish(&mut self) -> Vec<Segment> {
        let pending = std::mem::take(&mut self.pending);
        match std::mem::replace(&mut self.state, State::Done) {
            State::History(mut history) => {
                history.extend(pending);
                vec![Segment::History(history)]
            }
            _ if pending.is_empty() => Vec::new(),
            _ => vec![Segment::Live(pending)],
        }
    }

    /// Whether the replay is over: what follows comes from the running program.
    pub(super) fn replayed(&self) -> bool {
        matches!(self.state, State::Done)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn merged(framing: &mut HistoryFraming, stream: &[u8], chunk: usize) -> Vec<Segment> {
        let mut segments: Vec<Segment> = Vec::new();
        let pushed: Vec<Segment> = stream
            .chunks(chunk)
            .flat_map(|bytes| framing.push(bytes))
            .collect();
        for segment in pushed.into_iter().chain(framing.finish()) {
            match (segments.last_mut(), segment) {
                (Some(Segment::Live(last)), Segment::Live(bytes))
                | (Some(Segment::History(last)), Segment::History(bytes)) => last.extend(bytes),
                (_, segment) => segments.push(segment),
            }
        }
        segments
    }

    #[test]
    fn attach_separates_split_history_markers_from_live_output() {
        let stream = [
            b"Warning\r\n\x1b[H\x1b[J",
            BEGIN,
            b"\x1b[?2004hold\x1b]0;t\x07",
            END,
            b"\x1b]5live",
        ]
        .concat();
        for chunk in [1, 3, stream.len()] {
            assert_eq!(
                merged(&mut HistoryFraming::new(), &stream, chunk),
                [
                    Segment::Live(b"Warning\r\n\x1b[H\x1b[J".to_vec()),
                    Segment::History(b"\x1b[?2004hold\x1b]0;t\x07".to_vec()),
                    Segment::Live(b"\x1b]5live".to_vec()),
                ],
                "chunk {chunk}"
            );
        }
    }

    #[test]
    fn a_stream_ending_inside_history_keeps_it_as_history() {
        let stream = [BEGIN, b"partial\x1b]53"].concat();
        assert_eq!(
            merged(&mut HistoryFraming::new(), &stream, 4),
            [Segment::History(b"partial\x1b]53".to_vec())]
        );
    }
}
