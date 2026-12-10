//! One `Call` to Soreno at `SORENO_SOCKET`, answered by `Reply` or `Error`.
use soreno_host::protocol::{self, Frame};
use std::io::{Read, Write};

/// Sends `payload` and returns the `Reply` payload; an error means Soreno is unreachable.
pub fn call(socket: &str, payload: Vec<u8>) -> Result<Vec<u8>, String> {
    let unreachable = |error: std::io::Error| format!("cannot reach Soreno at {socket}: {error}");
    if let Some(path) = socket.strip_prefix("unix:") {
        let stream = unix_connect(path).map_err(unreachable)?;
        exchange(&mut &stream, &mut &stream, payload, false)
    } else if let Some(path) = socket.strip_prefix("host:") {
        // shortcut: absolute socket path fails past the Unix limit (104 bytes macOS / 108 Linux) with a long $HOME, while the master uses a relative path; connect from the socket's directory if users report it.
        let stream = unix_connect(path).map_err(unreachable)?;
        exchange(&mut &stream, &mut &stream, payload, true)
    } else if let Some(name) = socket.strip_prefix("pipe:") {
        pipe_call(name, payload).map_err(unreachable)?
    } else {
        Err(format!("invalid SORENO_SOCKET: {socket}"))
    }
}

#[cfg(unix)]
fn unix_connect(path: &str) -> std::io::Result<std::os::unix::net::UnixStream> {
    std::os::unix::net::UnixStream::connect(path)
}

#[cfg(windows)]
fn unix_connect(_: &str) -> std::io::Result<std::fs::File> {
    Err(std::io::Error::other(
        "Unix sockets are not available on Windows",
    ))
}

fn exchange(
    reader: &mut impl Read,
    writer: &mut impl Write,
    payload: Vec<u8>,
    hello: bool,
) -> Result<Vec<u8>, String> {
    let failed = |error: std::io::Error| format!("connection to Soreno failed: {error}");
    if hello {
        match protocol::read_frame(reader).map_err(failed)? {
            Some(Frame::Hello { version, .. }) if version >= 2 => {}
            Some(Frame::Hello { .. }) => {
                return Err(
                    "the Soreno host of this session is too old for the CLI: restart the session."
                        .into(),
                )
            }
            _ => return Err("unexpected answer from the Soreno host.".into()),
        }
    }
    protocol::write_frame(writer, &Frame::Call(payload)).map_err(failed)?;
    match protocol::read_frame(reader).map_err(failed)? {
        Some(Frame::Reply(payload)) => Ok(payload),
        Some(Frame::Error(message)) => Err(message),
        Some(_) => Err("unexpected answer from Soreno.".into()),
        None => Err("Soreno closed the connection without answering.".into()),
    }
}

#[cfg(windows)]
fn open_pipe(name: &str) -> std::io::Result<std::fs::File> {
    use std::time::{Duration, Instant};
    const ERROR_PIPE_BUSY: i32 = 231;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(name)
        {
            Err(error)
                if error.raw_os_error() == Some(ERROR_PIPE_BUSY) && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(20));
            }
            result => return result,
        }
    }
}

#[cfg(windows)]
fn pipe_call(name: &str, payload: Vec<u8>) -> std::io::Result<Result<Vec<u8>, String>> {
    let pipe = open_pipe(name)?;
    Ok(exchange(&mut &pipe, &mut &pipe, payload, false))
}

/// Under WSL: the Windows CLI relays the bytes to the pipe.
#[cfg(not(windows))]
fn pipe_call(name: &str, payload: Vec<u8>) -> std::io::Result<Result<Vec<u8>, String>> {
    use std::process::{Command, Stdio};
    let relay = std::env::var_os("SORENO_RELAY")
        .ok_or_else(|| std::io::Error::other("SORENO_RELAY is not set"))?;
    let mut child = Command::new(relay)
        .args(["__relay", name])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let (Some(mut input), Some(mut output)) = (child.stdin.take(), child.stdout.take()) else {
        unreachable!("piped stdio")
    };
    let answer = exchange(&mut output, &mut input, payload, false);
    drop(input);
    child.wait()?;
    Ok(answer)
}

/// `__relay`: forwards the `Call` on stdin to the pipe, then the pipe to stdout until it closes.
#[cfg(windows)]
pub fn relay(name: &str) -> Result<(), String> {
    use std::io;
    let failed = |error: io::Error| format!("relay to {name} failed: {error}");
    let mut pipe = open_pipe(name).map_err(failed)?;
    // Not a two-way byte pump: I/O on a synchronous handle is serialized, so a pending read
    // of the pipe would block the write of the call.
    let call = protocol::read_frame(&mut io::stdin().lock())
        .map_err(failed)?
        .ok_or("relay: no call on stdin.")?;
    protocol::write_frame(&mut pipe, &call).map_err(failed)?;
    let mut stdout = io::stdout().lock();
    io::copy(&mut pipe, &mut stdout)
        .and_then(|_| stdout.flush())
        .map_err(failed)
}

#[cfg(not(windows))]
pub fn relay(_: &str) -> Result<(), String> {
    Err("__relay only runs on Windows.".into())
}
