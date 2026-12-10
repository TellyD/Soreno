//! `soreno-host <command>`: exit 0 on success, 1 with a message on stderr otherwise.
use crate::{
    attach,
    protocol::{self, Frame, Kind, VERSION},
    server::{self, Spawn},
    session::{self, ACTIVITY, CLIENTS},
};
use std::{
    ffi::OsString,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const USAGE: &str = "usage : soreno-host spawn <D> <terminal|pipes> <cols> <rows> -- <programme> \
[args…] | attach [--tty] <D> | status <D> | list <racine> | stop <D>… | gc <base> | --version";
const STOP_WAIT: Duration = Duration::from_secs(10);

pub fn main() -> ! {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let code = run(&args).unwrap_or_else(|message| {
        eprintln!("soreno-host : {message}");
        1
    });
    std::process::exit(code)
}

fn run(args: &[OsString]) -> Result<i32, String> {
    let cwd = std::env::current_dir().map_err(|error| error.to_string())?;
    let path = |index: usize| -> Result<PathBuf, String> {
        args.get(index)
            .map(|arg| cwd.join(arg))
            .ok_or_else(|| USAGE.to_owned())
    };
    match args.first().and_then(|command| command.to_str()) {
        Some("--version") => {
            println!(
                "soreno-host {} protocol {VERSION}",
                env!("CARGO_PKG_VERSION")
            );
            Ok(0)
        }
        Some("spawn") => {
            let text = |index: usize| args.get(index).and_then(|arg| arg.to_str());
            let kind = text(2).and_then(Kind::parse);
            let size = |index| text(index).and_then(|value| value.parse::<u16>().ok());
            let (Some(kind), Some(cols), Some(rows), Some("--")) =
                (kind, size(3), size(4), text(5))
            else {
                return Err(USAGE.into());
            };
            let program = args[6..].to_vec();
            if program.is_empty() {
                return Err(USAGE.into());
            }
            server::spawn(Spawn {
                dir: path(1)?,
                kind,
                cols,
                rows,
                program,
            })?;
            Ok(0)
        }
        Some("attach") if args.get(1).is_some_and(|arg| arg == "--tty") => attach::tty(&path(2)?),
        Some("attach") => attach::proxy(&path(1)?).map_err(|error| error.to_string()),
        Some("status") => {
            println!("{{{}}}", probe(&path(1)?).json());
            Ok(0)
        }
        Some("list") => {
            println!("{}", list(&path(1)?));
            Ok(0)
        }
        Some("stop") if args.len() > 1 => Ok(stop(
            &args[1..]
                .iter()
                .map(|dir| cwd.join(dir))
                .collect::<Vec<_>>(),
        )),
        Some("gc") => {
            gc(&path(1)?);
            Ok(0)
        }
        _ => Err(USAGE.into()),
    }
}

enum Status {
    Live {
        kind: Kind,
        run: String,
        clients: u64,
        activity: Option<String>,
    },
    Exited {
        kind: Kind,
        run: String,
        code: i32,
    },
    Absent,
}

/// Leaves the current directory in `dir` when it is a session directory.
fn probe(dir: &Path) -> Status {
    if session::enter(dir).is_err() {
        return Status::Absent;
    }
    if let Some((_, Frame::Hello { kind, run, .. })) = session::connect() {
        let clients = fs::read_to_string(CLIENTS)
            .ok()
            .and_then(|count| count.trim().parse().ok())
            .unwrap_or(0);
        let activity = fs::read_to_string(ACTIVITY)
            .ok()
            .map(|text| text.trim().to_owned())
            .filter(|text| matches!(text.as_str(), "working" | "blocked" | "idle"));
        return Status::Live {
            kind,
            run,
            clients,
            activity,
        };
    }
    match (session::read_code(), session::read_host()) {
        (Some(code), Some(host)) => Status::Exited {
            kind: host.kind,
            run: host.run,
            code,
        },
        _ => Status::Absent,
    }
}

fn json_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

impl Status {
    /// The fields of its JSON object, compact: scripts grep `"state":"live"`.
    fn json(&self) -> String {
        match self {
            Status::Live {
                kind,
                run,
                clients,
                activity,
            } => {
                let mut fields = format!(
                    "\"state\":\"live\",\"kind\":\"{}\",\"run\":{},\"clients\":{clients}",
                    kind.name(),
                    json_string(run)
                );
                if let Some(activity) = activity {
                    fields.push_str(&format!(",\"activity\":\"{activity}\""));
                }
                fields
            }
            Status::Exited { kind, run, code } => format!(
                "\"state\":\"exited\",\"kind\":\"{}\",\"run\":{},\"code\":{code}",
                kind.name(),
                json_string(run)
            ),
            Status::Absent => "\"state\":\"absent\"".into(),
        }
    }
}

fn list(root: &Path) -> String {
    let mut entries: Vec<_> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .filter(|dir| dir.join(session::HOST).is_file())
        .collect();
    entries.sort();
    let objects: Vec<String> = entries
        .iter()
        .map(|dir| {
            let key = dir.file_name().unwrap_or_default().to_string_lossy();
            let label: String =
                String::from_utf8_lossy(&fs::read(dir.join("label")).unwrap_or_default())
                    .chars()
                    .filter(|c| !c.is_control())
                    .collect();
            format!(
                "{{\"key\":{},{},\"label\":{}}}",
                json_string(&key),
                probe(dir).json(),
                json_string(&label)
            )
        })
        .collect();
    format!("[{}]", objects.join(","))
}

fn stop(dirs: &[PathBuf]) -> i32 {
    let mut code = 0;
    for dir in dirs {
        if session::enter(dir).is_err() {
            continue;
        }
        let Some((mut stream, _)) = session::connect() else {
            continue;
        };
        if protocol::write_frame(&mut stream, &Frame::Stop).is_err() {
            continue;
        }
        let deadline = Instant::now() + STOP_WAIT;
        let mut buffer = [0; 4096];
        // The master closes the connection when it exits.
        let closed = loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
                break false;
            }
            match stream.read(&mut buffer) {
                Ok(0) => break true,
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    ) =>
                {
                    break false
                }
                Err(_) => break true,
            }
        };
        if !closed {
            eprintln!("soreno-host : {} ne s'est pas arrêtée.", dir.display());
            code = 1;
        }
    }
    code
}

/// Removes installed binaries no live session runs, except this one, and the old dtach ones
/// once no unmigrated automation still launches them.
fn gc(base: &Path) {
    let automations = std::env::var_os("HOME")
        .map(|home| Path::new(&home).join(".config/soreno/automations/dtach"));
    if automations.is_some_and(|path| {
        fs::symlink_metadata(path).is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
    }) {
        let dtach = base.join("dtach");
        match fs::symlink_metadata(&dtach) {
            Ok(metadata) if metadata.is_dir() => drop(fs::remove_dir_all(&dtach)),
            Ok(_) => drop(fs::remove_file(&dtach)),
            Err(_) => {}
        }
    }
    let canonical = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let Some(own) = session::exe_path() else {
        return;
    };
    let mut keep: Vec<PathBuf> = own.parent().map(canonical).into_iter().collect();
    for group in ["sessions", "conversations"] {
        for entry in fs::read_dir(base.join(group))
            .into_iter()
            .flatten()
            .flatten()
        {
            if !matches!(probe(&entry.path()), Status::Live { .. }) {
                continue;
            }
            if let Some(dir) =
                session::read_host().and_then(|host| host.exe.parent().map(canonical))
            {
                keep.push(dir);
            }
        }
    }
    for entry in fs::read_dir(base.join("host"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = entry.file_name();
        let hash = name.to_str().is_some_and(|name| {
            name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit())
        });
        let path = entry.path();
        if hash
            && entry.file_type().is_ok_and(|kind| kind.is_dir())
            && !keep.contains(&canonical(&path))
        {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::json_string;

    #[test]
    fn json_strings_escape_quotes_backslashes_and_controls() {
        assert_eq!(json_string("a\"b\\c\u{1}é"), "\"a\\\"b\\\\c\\u0001é\"");
    }
}
