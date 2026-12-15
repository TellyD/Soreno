use base64::{engine::general_purpose::STANDARD, Engine};
use soreno_cli::{
    args::{self, ArgError, Parsed, HELP},
    message::{Command, Request, Response, Status, MESSAGE_VERSION},
    transport,
};
use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf, MAIN_SEPARATOR},
};

const UNREACHABLE: i32 = 6;

fn main() {
    std::process::exit(run());
}

fn run() -> i32 {
    let args: Vec<String> = env::args().skip(1).collect();
    // The stdin lock must be released before `__relay` takes it again.
    let parsed = args::parse(&args, &mut io::stdin().lock());
    match parsed {
        Ok(Parsed::Help) => {
            print!("{HELP}");
            0
        }
        Ok(Parsed::Relay(pipe)) => match transport::relay(&pipe) {
            Ok(()) => 0,
            Err(message) => fail(UNREACHABLE, &message),
        },
        Ok(Parsed::Call { command, json }) => call(Job::Command(command), json),
        Ok(Parsed::Asset { path, json }) => call(Job::Asset(path), json),
        Err(ArgError::Usage(message)) => fail(2, &format!("{message}\nRun `soreno --help`.")),
        Err(ArgError::Input(message)) => fail(1, &message),
    }
}

fn fail(code: i32, message: &str) -> i32 {
    eprintln!("soreno: {}", message.trim_end());
    code
}

enum Job {
    Command(Command),
    /// The file to import into the linked board.
    Asset(String),
}

fn call(job: Job, json: bool) -> i32 {
    // Exact HTML: a newline added at 512 KiB would make `frame put` refuse the shown frame.
    let exact = !json && matches!(job, Job::Command(Command::FrameShow { .. }));
    let (Ok(socket), Ok(token)) = (env::var("SORENO_SOCKET"), env::var("SORENO_SESSION_TOKEN"))
    else {
        return fail(
            UNREACHABLE,
            "not running inside a Soreno agent session (SORENO_SOCKET or SORENO_SESSION_TOKEN is not set).",
        );
    };
    // Per user: the first user to create it would lock the others out.
    #[cfg(unix)]
    let name = format!("soreno-cli-{}", unsafe { libc::geteuid() });
    #[cfg(not(unix))]
    let name = "soreno-cli";
    // Created only for files: a sandboxed agent may not write outside its own directory.
    let dir = env::temp_dir().join(name);
    let mut files_dir = dir.to_string_lossy().into_owned();
    files_dir.push(MAIN_SEPARATOR);
    let command = match job {
        Job::Command(command) => command,
        Job::Asset(path) => {
            // Asked before reading the file and the transfer, slow over SSH: a link changed
            // meanwhile is then refused instead of importing into the newly linked board.
            let linked = Request {
                version: MESSAGE_VERSION,
                token: token.clone(),
                files_dir: files_dir.clone(),
                command: Command::LinkedBoard,
            };
            let board = match send(&socket, linked) {
                Ok(response) if response.status == Status::Ok => response.text,
                Ok(response) => return fail(exit_code(response.status), &response.text),
                Err(code) => return code,
            };
            match args::asset(&path, board) {
                Ok(command) => command,
                Err(message) => return fail(1, &message),
            }
        }
    };
    let request = Request {
        version: MESSAGE_VERSION,
        token,
        files_dir,
        command,
    };
    let response = match send(&socket, request) {
        Ok(response) => response,
        Err(code) => return code,
    };
    if !response.files.is_empty() {
        if let Err(error) = private_dir(&dir) {
            return fail(1, &format!("cannot use {}: {error}", dir.display()));
        }
    }
    for file in &response.files {
        if let Err(message) = write_file(&dir, &file.name, &file.data) {
            return fail(1, &message);
        }
    }
    let code = exit_code(response.status);
    if code != 0 {
        return fail(code, &response.text);
    }
    let text = printed(response, json, exact);
    let mut stdout = io::stdout().lock();
    match stdout
        .write_all(text.as_bytes())
        .and_then(|()| stdout.flush())
    {
        Ok(()) => 0,
        Err(error) => fail(1, &error.to_string()),
    }
}

/// Soreno's answer to `request`, or the exit code of a failure already printed.
fn send(socket: &str, request: Request) -> Result<Response, i32> {
    let payload = serde_json::to_vec(&request).expect("serializable request");
    // Frees an asset's base64 before the transport copies the payload.
    drop(request);
    let answer = transport::call(socket, payload).map_err(|message| fail(UNREACHABLE, &message))?;
    serde_json::from_slice(&answer)
        .map_err(|error| fail(1, &format!("invalid answer from Soreno: {error}")))
}

fn exit_code(status: Status) -> i32 {
    match status {
        Status::Ok => 0,
        Status::Error => 1,
        Status::Usage => 2,
        Status::Denied => 3,
        Status::NotFound => 4,
        Status::Conflict => 5,
    }
}

fn printed(response: Response, json: bool, exact: bool) -> String {
    let mut text = if json {
        serde_json::to_string_pretty(&response.json).expect("serializable JSON")
    } else {
        response.text
    };
    if !exact && !text.ends_with('\n') {
        text.push('\n');
    }
    text
}

/// Creates the user's temporary directory, refusing one another user owns or could write to.
fn private_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)?;
    let metadata = fs::symlink_metadata(dir)?;
    #[cfg(unix)]
    let shared = {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        metadata.uid() != unsafe { libc::geteuid() } || metadata.permissions().mode() & 0o022 != 0
    };
    #[cfg(not(unix))]
    let shared = false;
    if !metadata.is_dir() || shared {
        return Err(io::Error::other("not a private directory"));
    }
    Ok(())
}

/// Never follows a link planted at `name`: the content goes through a new file renamed over it.
fn write_file(dir: &Path, name: &str, data: &str) -> Result<(), String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
        return Err(format!("Soreno sent an invalid file name: {name}"));
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|error| format!("Soreno sent an invalid file {name}: {error}"))?;
    let path = dir.join(name);
    let temporary: PathBuf = dir.join(format!(".{name}.{}", std::process::id()));
    let written = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .and_then(|mut file| file.write_all(&bytes))
        .and_then(|()| fs::rename(&temporary, &path));
    written.map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("cannot write {}: {error}", path.display())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use soreno_cli::message::DESIGN_FRAME_LIMIT;

    fn ok(text: &str) -> Response {
        Response {
            status: Status::Ok,
            text: text.into(),
            json: serde_json::Value::Null,
            files: Vec::new(),
        }
    }

    #[test]
    fn a_shown_frame_at_the_limit_can_be_put_back() {
        let html = "a".repeat(DESIGN_FRAME_LIMIT);
        let shown = printed(ok(&html), false, true);
        assert_eq!(shown, html);
        let put = ["design", "frame", "put", "f1", "--file", "-"].map(str::to_owned);
        assert!(matches!(
            args::parse(&put, &mut shown.as_bytes()),
            Ok(Parsed::Call {
                command: Command::FramePut { .. },
                ..
            })
        ));
        assert_eq!(printed(ok("done"), false, false), "done\n");
    }
}
