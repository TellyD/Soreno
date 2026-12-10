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
        Ok(Parsed::Call { command, json }) => call(command, json),
        Err(ArgError::Usage(message)) => fail(2, &format!("{message}\nRun `soreno --help`.")),
        Err(ArgError::Input(message)) => fail(1, &message),
    }
}

fn fail(code: i32, message: &str) -> i32 {
    eprintln!("soreno: {}", message.trim_end());
    code
}

fn call(command: Command, json: bool) -> i32 {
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
    let request = Request {
        version: MESSAGE_VERSION,
        token,
        files_dir,
        command,
    };
    let payload = serde_json::to_vec(&request).expect("serializable request");
    let answer = match transport::call(&socket, payload) {
        Ok(answer) => answer,
        Err(message) => return fail(UNREACHABLE, &message),
    };
    let response: Response = match serde_json::from_slice(&answer) {
        Ok(response) => response,
        Err(error) => return fail(1, &format!("invalid answer from Soreno: {error}")),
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
    let code = match response.status {
        Status::Ok => 0,
        Status::Error => 1,
        Status::Usage => 2,
        Status::Denied => 3,
        Status::NotFound => 4,
        Status::Conflict => 5,
    };
    if code != 0 {
        return fail(code, &response.text);
    }
    let mut stdout = io::stdout().lock();
    let mut text = if json {
        serde_json::to_string_pretty(&response.json).expect("serializable JSON")
    } else {
        response.text
    };
    if !text.ends_with('\n') {
        text.push('\n');
    }
    match stdout
        .write_all(text.as_bytes())
        .and_then(|()| stdout.flush())
    {
        Ok(()) => 0,
        Err(error) => fail(1, &error.to_string()),
    }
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
