//! A session directory: its checks and the files the host keeps in it. Every function but
//! `enter` works on the current directory, which `enter` sets to the session's.
use crate::protocol::{self, Frame, Kind};
use std::{
    fs,
    io::{self, Read},
    os::unix::{ffi::OsStrExt, fs::MetadataExt, net::UnixStream},
    path::{Path, PathBuf},
    time::Duration,
};

pub const SOCKET: &str = "socket";
pub const HOST: &str = "host";
pub const CODE: &str = "code";
pub const JOURNAL: &str = "journal";
pub const STDERR: &str = "stderr";
pub const CLIENTS: &str = "clients";
/// `working`, `blocked`, `done` or `idle` once the program reported it, terminal sessions only. Not
/// `activity`, where older masters wrote `idle` at spawn before any report.
pub const ACTIVITY: &str = "program-state";
/// Written by Soreno's shell for the run only.
pub const AGENT: &str = "agent";
pub const CLIPBOARD: &str = "clipboard";
pub const STDERR_LIMIT: usize = 16 * 1024;

fn euid() -> u32 {
    unsafe { libc::geteuid() }
}

/// Moves into `dir`, refusing a symlink, a non-directory or another user's directory.
pub fn enter(dir: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(dir)?;
    if !metadata.is_dir() || metadata.uid() != euid() {
        return Err(io::Error::other(format!(
            "{} is not a valid session directory.",
            dir.display()
        )));
    }
    std::env::set_current_dir(dir)
}

pub struct Host {
    pub kind: Kind,
    pub run: String,
    pub exe: PathBuf,
}

pub fn host_line(kind: Kind, run: &str, exe: &Path) -> Vec<u8> {
    let mut line = format!("{} {} {run} ", protocol::VERSION, kind.name()).into_bytes();
    line.extend(exe.as_os_str().as_bytes());
    line.push(b'\n');
    line
}

pub fn read_host() -> Option<Host> {
    let bytes = fs::read(HOST).ok()?;
    let line = bytes.strip_suffix(b"\n")?;
    let mut fields = line.splitn(4, |&byte| byte == b' ');
    let _version = fields.next()?;
    let kind = Kind::parse(std::str::from_utf8(fields.next()?).ok()?)?;
    let run = String::from_utf8(fields.next()?.to_vec()).ok()?;
    let exe = PathBuf::from(std::ffi::OsStr::from_bytes(fields.next()?));
    Some(Host { kind, run, exe })
}

pub fn read_code() -> Option<i32> {
    fs::read_to_string(CODE).ok()?.trim().parse().ok()
}

pub fn write_atomic(name: &str, bytes: &[u8]) -> io::Result<()> {
    let temporary = format!("{name}.tmp");
    fs::write(&temporary, bytes)?;
    fs::rename(temporary, name)
}

/// The session's master, once it accepted and greeted this client.
pub fn connect() -> Option<(UnixStream, Frame)> {
    let mut stream = UnixStream::connect(SOCKET).ok()?;
    // A master always greets at once; a stuck one counts as gone.
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let hello = protocol::read_frame(&mut stream).ok()??;
    stream.set_read_timeout(None).ok()?;
    matches!(hello, Frame::Hello { .. }).then_some((stream, hello))
}

#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
    use std::os::fd::AsRawFd;
    let mut credentials: libc::ucred = unsafe { std::mem::zeroed() };
    let mut length = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut credentials as *mut libc::ucred).cast(),
            &mut length,
        )
    };
    if result != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(credentials.uid)
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
pub fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
    use std::os::fd::AsRawFd;
    let (mut uid, mut gid) = (0, 0);
    if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(uid)
}

pub fn same_user(stream: &UnixStream) -> bool {
    peer_uid(stream).is_ok_and(|uid| uid == euid())
}

pub fn new_run() -> io::Result<String> {
    let mut bytes = [0u8; protocol::RUN_LENGTH / 2];
    fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// This binary's absolute path as it was run: Soreno runs it by a path under `$HOME`, which
/// `current_exe` would resolve past a symlinked home; that also needs /proc on Linux.
pub fn exe_path() -> Option<PathBuf> {
    std::env::args_os()
        .next()
        .map(PathBuf::from)
        .filter(|argv0| argv0.is_absolute())
        .or_else(|| std::env::current_exe().ok())
}
