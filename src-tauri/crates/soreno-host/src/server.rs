//! `spawn` and the master it daemonizes: one process per session that runs the program and
//! delivers its output to each client from that client's own cursor.
use crate::{
    journal::Terminal,
    protocol::{self, Frame, Kind, CHUNK, SUPPORTED, VERSION},
    session::{
        self, ACTIVITY, AGENT, CLIENTS, CLIPBOARD, CODE, HOST, JOURNAL, SOCKET, STDERR,
        STDERR_LIMIT,
    },
    HOST_BUFFER_LIMIT, KEYFRAME_LIMIT,
};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::HashMap,
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    net::Shutdown,
    os::unix::{
        fs::{FileExt, PermissionsExt},
        net::{UnixListener, UnixStream},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{ChildStderr, Command, Stdio},
    sync::{Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

/// Output a program's background processes still write after it exited is not waited for.
const DRAIN: Duration = Duration::from_secs(2);
const STOP_GRACE: Duration = Duration::from_secs(5);
const LINGER: Duration = Duration::from_secs(30);
/// How long an ended terminal run nobody attached to keeps its in-memory output for a first client.
const FIRST_ATTACH: Duration = Duration::from_secs(5);
/// `siginfo_t::si_code` of a normal exit: 1 on Linux and macOS, missing from `libc` on Apple.
const CLD_EXITED: libc::c_int = 1;
/// How long a CLI call waits for the serving client's answer.
const CALL_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// How often a waiting call checks that its CLI is still connected.
const CALLER_CHECK: Duration = Duration::from_secs(1);
const DISCONNECTED: &str = "Soreno is not connected to this session.";
const TOO_SLOW: &str =
    "Connection too slow to keep up with the output: reopen the session, the program keeps running.";

pub struct Spawn {
    pub dir: PathBuf,
    pub kind: Kind,
    pub cols: u16,
    pub rows: u16,
    pub program: Vec<OsString>,
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Set on `spawn` for a run started without a client: the master then replies to the program's
/// OSC 7501 query, as Soreno does once attached, so agents that probe first still report.
const ANSWER_STATUS: &str = "SORENO_HOST_ANSWER_STATUS";
/// Same reply as Soreno's `program_status::QUERY_REPLY`.
const STATUS_REPLY: &[u8] = b"\x1b]7501;?\x1b\\";

/// Starts the master and its program; returns once the socket accepts clients.
pub fn spawn(request: Spawn) -> Result<(), String> {
    let answer_status = std::env::var_os(ANSWER_STATUS).is_some();
    let cwd = std::env::current_dir().map_err(message)?;
    let dir = cwd.join(&request.dir);
    let exe = session::exe_path().ok_or("soreno-host path not found.")?;
    session::enter(&dir).map_err(message)?;
    if session::connect().is_some() {
        return Err("The session is already running.".into());
    }
    for name in [SOCKET, HOST, CODE, JOURNAL, STDERR, CLIENTS, ACTIVITY] {
        let _ = fs::remove_file(name);
    }
    let run = session::new_run().map_err(message)?;
    let listener = UnixListener::bind(SOCKET).map_err(message)?;
    fs::set_permissions(SOCKET, fs::Permissions::from_mode(0o600)).map_err(message)?;
    let (mut ready, report) = UnixStream::pair().map_err(message)?;
    // Still single-threaded: forking is safe.
    match unsafe { libc::fork() } {
        -1 => Err(message(io::Error::last_os_error())),
        0 => {
            drop(ready);
            unsafe {
                libc::setsid();
                // The master must not be a session leader, which could acquire a terminal.
                match libc::fork() {
                    0 => {}
                    -1 => libc::_exit(1),
                    _ => libc::_exit(0),
                }
            }
            let launch = Launch {
                kind: request.kind,
                run,
                exe,
                cwd,
                dir,
                cols: request.cols,
                rows: request.rows,
                program: request.program,
                answer_status,
            };
            daemon(listener, report, launch)
        }
        child => {
            drop(report);
            drop(listener);
            unsafe { libc::waitpid(child, std::ptr::null_mut(), 0) };
            let mut answer = Vec::new();
            let _ = ready.read_to_end(&mut answer);
            match answer.split_first() {
                Some((b'+', _)) => Ok(()),
                Some((_, reason)) => Err(String::from_utf8_lossy(reason).into_owned()),
                None => Err("The host stopped during startup.".into()),
            }
        }
    }
}

struct Launch {
    kind: Kind,
    run: String,
    exe: PathBuf,
    cwd: PathBuf,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    program: Vec<OsString>,
    answer_status: bool,
}

fn daemon(listener: UnixListener, mut report: UnixStream, launch: Launch) -> ! {
    unsafe {
        let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
        for fd in 0..3 {
            libc::dup2(null, fd);
        }
        if null > 2 {
            libc::close(null);
        }
        libc::signal(libc::SIGHUP, libc::SIG_IGN);
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }
    // Before the program: it never runs without a master Soreno can find.
    let host = session::host_line(launch.kind, &launch.run, &launch.exe);
    let program = match session::write_atomic(HOST, &host).and_then(|()| start(&launch)) {
        Ok(program) => program,
        Err(error) => {
            let _ = fs::remove_file(SOCKET);
            let _ = fs::remove_file(HOST);
            let _ = report.write_all(format!("-{error}").as_bytes());
            std::process::exit(1);
        }
    };
    // SIGTERM stops the program like a `Stop` request; every thread inherits the mask.
    let mut terminate: libc::sigset_t = unsafe { std::mem::zeroed() };
    unsafe {
        libc::sigemptyset(&mut terminate);
        libc::sigaddset(&mut terminate, libc::SIGTERM);
        libc::pthread_sigmask(libc::SIG_BLOCK, &terminate, std::ptr::null_mut());
    }
    let Program {
        pid,
        input,
        output,
        errors,
        pty,
        journal,
    } = program;
    let state = State {
        terminal: pty
            .is_some()
            .then(|| Terminal::new(HOST_BUFFER_LIMIT, KEYFRAME_LIMIT)),
        written: 0,
        stderr: Vec::new(),
        clients: HashMap::new(),
        next_id: 0,
        calls: HashMap::new(),
        next_call: 0,
        sizes: Sizes::default(),
        size: (launch.cols, launch.rows),
        leader: None,
        open: 1 + usize::from(errors.is_some()),
        exit: None,
        stop: StopState::None,
    };
    let master = Arc::new(Master {
        kind: launch.kind,
        run: launch.run,
        pgid: pid,
        state: Mutex::new(state),
        changed: Condvar::new(),
        input: Mutex::new(input),
        pty: pty.map(Mutex::new),
        journal,
        answer_status: launch.answer_status,
    });
    let spawn = |work: Box<dyn FnOnce(&Master) + Send>| {
        let master = master.clone();
        thread::spawn(move || work(&master));
    };
    spawn(Box::new(move |master| master.read_output(output)));
    if let Some(errors) = errors {
        spawn(Box::new(move |master| master.read_errors(errors)));
    }
    spawn(Box::new(move |master| master.watch(pid)));
    spawn(Box::new(move |master| {
        let mut signal = 0;
        while unsafe { libc::sigwait(&terminate, &mut signal) } == 0 {
            master.stop();
        }
    }));
    let accepting = master.clone();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let master = accepting.clone();
            thread::spawn(move || master.serve(stream));
        }
    });
    let _ = report.write_all(b"+");
    drop(report);
    master.run()
}

struct Program {
    pid: libc::pid_t,
    input: Box<dyn Write + Send>,
    output: Box<dyn Read + Send>,
    errors: Option<ChildStderr>,
    pty: Option<Box<dyn MasterPty + Send>>,
    journal: Option<File>,
}

fn start(launch: &Launch) -> io::Result<Program> {
    let (program, args) = launch
        .program
        .split_first()
        .ok_or_else(|| io::Error::other("Missing program."))?;
    // The `soreno` CLI the program runs reaches Soreno through this master.
    let mut socket = OsString::from("host:");
    socket.push(launch.dir.join(SOCKET));
    let failed = |error: &dyn std::fmt::Display| {
        io::Error::other(format!(
            "Cannot start {}: {error}",
            Path::new(program).display()
        ))
    };
    match launch.kind {
        Kind::Terminal => {
            let pair = native_pty_system()
                .openpty(PtySize {
                    rows: launch.rows,
                    cols: launch.cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|error| failed(&error))?;
            let mut command = CommandBuilder::new(program);
            command.args(args);
            command.cwd(&launch.cwd);
            command.env("SORENO_HOST_SESSION", &launch.dir);
            command.env("SORENO_SOCKET", &socket);
            command.env("TERM", "xterm-256color");
            command.env_remove(ANSWER_STATUS);
            let child = pair
                .slave
                .spawn_command(command)
                .map_err(|error| failed(&error))?;
            drop(pair.slave);
            let pid = child
                .process_id()
                .ok_or_else(|| failed(&"process not found"))?;
            let output = pair
                .master
                .try_clone_reader()
                .map_err(|error| failed(&error))?;
            let input = pair.master.take_writer().map_err(|error| failed(&error))?;
            Ok(Program {
                pid: pid as libc::pid_t,
                input,
                output,
                errors: None,
                pty: Some(pair.master),
                journal: None,
            })
        }
        Kind::Pipes => {
            let journal = OpenOptions::new()
                .read(true)
                .append(true)
                .create(true)
                .open(JOURNAL)?;
            let mut command = Command::new(program);
            command
                .args(args)
                .current_dir(&launch.cwd)
                .env("SORENO_HOST_SESSION", &launch.dir)
                .env("SORENO_SOCKET", &socket)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            unsafe {
                command.pre_exec(|| {
                    if libc::setsid() == -1 {
                        return Err(io::Error::last_os_error());
                    }
                    libc::signal(libc::SIGHUP, libc::SIG_DFL);
                    Ok(())
                });
            }
            let mut child = command.spawn().map_err(|error| failed(&error))?;
            let (Some(input), Some(output), errors) =
                (child.stdin.take(), child.stdout.take(), child.stderr.take())
            else {
                unreachable!("piped stdio")
            };
            Ok(Program {
                pid: child.id() as libc::pid_t,
                input: Box::new(input),
                output: Box::new(output),
                errors,
                pty: None,
                journal: Some(journal),
            })
        }
    }
}

struct Client {
    cursor: u64,
    /// Stderr not sent yet.
    stderr: Vec<u8>,
    /// Its writer sends `Error` when it can, but a client that stopped reading blocks it.
    stream: UnixStream,
    /// It was sent `Exit`.
    finished: bool,
    /// It answers CLI calls.
    serving: bool,
    /// `Request`s not sent yet.
    requests: Vec<(u64, Vec<u8>)>,
}

/// A CLI call waiting for the `Response` of `client`.
struct Pending {
    client: u64,
    response: Option<Vec<u8>>,
}

struct State {
    terminal: Option<Terminal>,
    /// Length of the pipes journal.
    written: u64,
    stderr: Vec<u8>,
    clients: HashMap<u64, Client>,
    next_id: u64,
    calls: HashMap<u64, Pending>,
    next_call: u64,
    sizes: Sizes,
    size: (u16, u16),
    /// Exit code of the program and when it ended.
    leader: Option<(i32, Instant)>,
    /// Output streams not at their end yet.
    open: usize,
    exit: Option<i32>,
    stop: StopState,
}

#[derive(PartialEq)]
enum StopState {
    None,
    Running,
    /// The group got its last SIGKILL, or the leader was reaped: no signal targets it anymore.
    Done,
}

impl State {
    fn end(&self) -> u64 {
        self.terminal.as_ref().map_or(self.written, Terminal::end)
    }
}

struct Master {
    kind: Kind,
    run: String,
    pgid: libc::pid_t,
    state: Mutex<State>,
    changed: Condvar,
    input: Mutex<Box<dyn Write + Send>>,
    pty: Option<Mutex<Box<dyn MasterPty + Send>>>,
    journal: Option<File>,
    /// Replies to the program's OSC 7501 query while no client is attached to reply.
    answer_status: bool,
}

fn shutdown(stream: &UnixStream) {
    let _ = stream.shutdown(Shutdown::Both);
}

/// The peer closed its end: a CLI that gave up on its call.
fn closed(stream: &UnixStream) -> bool {
    use std::os::fd::AsRawFd;
    let mut byte = 0u8;
    let flags = libc::MSG_PEEK | libc::MSG_DONTWAIT;
    let read = unsafe { libc::recv(stream.as_raw_fd(), (&mut byte as *mut u8).cast(), 1, flags) };
    read == 0 || (read < 0 && io::Error::last_os_error().kind() != io::ErrorKind::WouldBlock)
}

fn keep_tail(buffer: &mut Vec<u8>, bytes: &[u8]) {
    buffer.extend_from_slice(bytes);
    if buffer.len() > STDERR_LIMIT {
        buffer.drain(..buffer.len() - STDERR_LIMIT);
    }
}

enum Next {
    Frame(Frame),
    File(u64, usize),
}

impl Master {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    fn wait<'a>(&self, state: MutexGuard<'a, State>) -> MutexGuard<'a, State> {
        self.changed
            .wait(state)
            .unwrap_or_else(|poison| poison.into_inner())
    }

    fn read_output(&self, mut output: Box<dyn Read + Send>) {
        let mut buffer = vec![0; CHUNK];
        loop {
            let count = match output.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            let bytes = &buffer[..count];
            if let Some(mut journal) = self.journal.as_ref() {
                // shortcut: a failed write (disk or quota full) silently ends collection and the
                // run may exit 0 without its last lines, report it to clients if full disks are seen.
                if journal.write_all(bytes).is_err() {
                    break;
                }
            }
            let mut state = self.lock();
            if state.exit.is_some() {
                break;
            }
            let State {
                terminal,
                clients,
                written,
                ..
            } = &mut *state;
            let mut answer = false;
            match terminal {
                Some(terminal) => {
                    let activity = terminal.activity();
                    terminal.append(bytes);
                    if let Some(now) = terminal.activity().filter(|now| Some(*now) != activity) {
                        // Under the lock: once `exit` is set, `run` has removed the file for good.
                        // A stale `idle` could get a working agent relaunched; missing reads as unknown.
                        // shortcut: if the removal fails too (read-only filesystem), the stale state stays, mark it if seen.
                        if session::write_atomic(ACTIVITY, format!("{now}\n").as_bytes()).is_err() {
                            let _ = fs::remove_file(ACTIVITY);
                        }
                    }
                    answer = terminal.take_query() && self.answer_status && clients.is_empty();
                    let start = terminal.start();
                    // Too slow: unblock its writer, the others go on.
                    for client in clients.values().filter(|client| client.cursor < start) {
                        shutdown(&client.stream);
                    }
                }
                None => *written += count as u64,
            }
            self.changed.notify_all();
            drop(state);
            if answer {
                let mut input = self
                    .input
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner());
                let _ = input.write_all(STATUS_REPLY).and_then(|()| input.flush());
            }
        }
        self.lock().open -= 1;
        self.changed.notify_all();
    }

    fn read_errors(&self, mut errors: ChildStderr) {
        let mut buffer = vec![0; STDERR_LIMIT];
        loop {
            let count = match errors.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            let mut state = self.lock();
            if state.exit.is_some() {
                break;
            }
            keep_tail(&mut state.stderr, &buffer[..count]);
            // shortcut: a client that reads slower than stderr comes loses its oldest part
            // beyond 16 KiB, raise the limit if a program needs its whole stderr live.
            for client in state.clients.values_mut() {
                keep_tail(&mut client.stderr, &buffer[..count]);
            }
            self.changed.notify_all();
        }
        self.lock().open -= 1;
        self.changed.notify_all();
    }

    /// Observes the leader's end without reaping it: its zombie keeps the group's PGID from being
    /// reused while a stop may still signal the group.
    fn watch(&self, pid: libc::pid_t) {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let code = loop {
            let options = libc::WEXITED | libc::WNOWAIT;
            match unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, options) } {
                -1 if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted => {}
                -1 => break 1,
                _ if info.si_code == CLD_EXITED => break unsafe { info.si_status() },
                _ => break 128 + unsafe { info.si_status() },
            }
        };
        self.lock().leader = Some((code, Instant::now()));
        self.changed.notify_all();
    }

    fn run(&self) -> ! {
        let code = {
            let mut state = self.lock();
            loop {
                match state.leader {
                    Some((code, _)) if state.open == 0 => break code,
                    Some((code, at)) => {
                        let Some(left) = DRAIN.checked_sub(at.elapsed()) else {
                            break code;
                        };
                        state = self
                            .changed
                            .wait_timeout(state, left)
                            .unwrap_or_else(|poison| poison.into_inner())
                            .0;
                    }
                    None => state = self.wait(state),
                }
            }
        };
        let _ = session::write_atomic(CODE, format!("{code}\n").as_bytes());
        if self.kind == Kind::Pipes {
            let tail = self.lock().stderr.clone();
            let _ = session::write_atomic(STDERR, &tail);
        } else {
            // `attach` right after `spawn` must still get what a quick failure printed.
            drop(
                self.changed
                    .wait_timeout_while(self.lock(), FIRST_ATTACH, |state| {
                        state.next_id == 0 && state.stop == StopState::None
                    })
                    .unwrap_or_else(|poison| poison.into_inner()),
            );
        }
        let _ = fs::remove_file(SOCKET);
        let mut state = self.lock();
        state.exit = Some(code);
        // Under the lock: a client leaving after this no longer rewrites `clients`.
        let _ = fs::remove_file(CLIENTS);
        let _ = fs::remove_file(ACTIVITY);
        let _ = fs::remove_file(AGENT);
        // Never follows symlinks.
        let _ = fs::remove_dir_all(CLIPBOARD);
        self.changed.notify_all();
        let (state, _) = self
            .changed
            .wait_timeout_while(state, LINGER, |state| {
                !state.clients.values().all(|client| client.finished)
            })
            .unwrap_or_else(|poison| poison.into_inner());
        // A requested stop ends with its last SIGKILL to the group; none follows the reaping.
        let mut state = self.wait_stopped(state);
        state.stop = StopState::Done;
        unsafe { libc::waitpid(self.pgid, std::ptr::null_mut(), 0) };
        std::process::exit(0)
    }

    fn write_clients(&self, state: &State) {
        if state.exit.is_none() {
            let _ = session::write_atomic(CLIENTS, format!("{}\n", state.clients.len()).as_bytes());
        }
    }

    fn apply_size(&self, state: &mut State, (cols, rows): (u16, u16)) {
        if state.size == (cols, rows) {
            return;
        }
        if let Some(pty) = &self.pty {
            let pty = pty.lock().unwrap_or_else(|poison| poison.into_inner());
            if pty
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .is_ok()
            {
                state.size = (cols, rows);
            }
        }
    }

    fn serve(self: Arc<Self>, stream: UnixStream) {
        if !session::same_user(&stream) {
            return;
        }
        let hello = Frame::Hello {
            version: VERSION,
            kind: self.kind,
            run: self.run.clone(),
        };
        let mut id = None;
        let mut can_serve = false;
        if protocol::write_frame(&mut &stream, &hello).is_ok() {
            while let Ok(Some(frame)) = protocol::read_frame(&mut &stream) {
                match frame {
                    Frame::Attach {
                        version,
                        offset,
                        cols,
                        rows,
                    } if id.is_none() => {
                        if !SUPPORTED.contains(&version) {
                            let refused = Frame::Error(format!(
                                "Protocol version {version} is not supported by the host."
                            ));
                            let _ = protocol::write_frame(&mut &stream, &refused);
                            break;
                        }
                        let Some(attached) = self.clone().attach(&stream, offset, (cols, rows))
                        else {
                            break;
                        };
                        id = Some(attached);
                        can_serve = version >= 2;
                    }
                    Frame::Call(payload) if id.is_none() => {
                        let answer = self.call(&stream, payload);
                        let _ = protocol::write_frame(&mut &stream, &answer);
                        break;
                    }
                    Frame::Serve if can_serve => {
                        let mut state = self.lock();
                        if let Some(client) = id.and_then(|id| state.clients.get_mut(&id)) {
                            client.serving = true;
                        }
                    }
                    Frame::Response { id: call, payload } => {
                        let mut state = self.lock();
                        if let Some(pending) = state
                            .calls
                            .get_mut(&call)
                            .filter(|pending| Some(pending.client) == id)
                        {
                            pending.response = Some(payload);
                            self.changed.notify_all();
                        }
                    }
                    Frame::Input(bytes) if id.is_some() => {
                        // shortcut: a write the program does not read blocks here, so a client leaving meanwhile keeps its slot and size until the program reads; make it interruptible if seen.
                        let mut input = self.input.lock().unwrap_or_else(|p| p.into_inner());
                        let _ = input.write_all(&bytes).and_then(|()| input.flush());
                    }
                    Frame::Resize { cols, rows } => {
                        if let Some(id) = id.filter(|_| cols > 0 && rows > 0 && self.pty.is_some())
                        {
                            let mut state = self.lock();
                            state.sizes.set(id, (cols, rows));
                            self.apply_size(&mut state, (cols, rows));
                        }
                    }
                    // Answered by closing the connection once the run has ended.
                    Frame::Stop => {
                        self.stop();
                        let mut state = self.lock();
                        while state.exit.is_none() {
                            state = self.wait(state);
                        }
                        break;
                    }
                    _ => {}
                }
            }
        }
        if let Some(id) = id {
            let mut state = self.lock();
            state.clients.remove(&id);
            if let Some(size) = state.sizes.remove(id) {
                self.apply_size(&mut state, size);
            }
            self.write_clients(&state);
            self.changed.notify_all();
        }
        shutdown(&stream);
    }

    /// Forwards a CLI call to the most recently attached serving client and waits for its answer.
    fn call(&self, caller: &UnixStream, payload: Vec<u8>) -> Frame {
        let mut state = self.lock();
        let call = state.next_call;
        state.next_call += 1;
        let Some((&client, target)) = state
            .clients
            .iter_mut()
            .filter(|(_, client)| client.serving)
            .max_by_key(|(&id, _)| id)
        else {
            return Frame::Error(DISCONNECTED.into());
        };
        target.requests.push((call, payload));
        state.calls.insert(
            call,
            Pending {
                client,
                response: None,
            },
        );
        self.changed.notify_all();
        let deadline = Instant::now() + CALL_TIMEOUT;
        let answer = loop {
            if let Some(payload) = state
                .calls
                .get_mut(&call)
                .and_then(|pending| pending.response.take())
            {
                break Frame::Reply(payload);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() || !state.clients.contains_key(&client) || closed(caller) {
                break Frame::Error(DISCONNECTED.into());
            }
            state = self
                .changed
                .wait_timeout(state, left.min(CALLER_CHECK))
                .unwrap_or_else(|poison| poison.into_inner())
                .0;
        };
        state.calls.remove(&call);
        // Never delivered after the CLI was told it failed: a retry would run it twice.
        if let Some(target) = state.clients.get_mut(&client) {
            target.requests.retain(|&(id, _)| id != call);
        }
        answer
    }

    /// Registers the client and answers `Attached` before anything else reaches it.
    fn attach(self: Arc<Self>, stream: &UnixStream, offset: u64, size: (u16, u16)) -> Option<u64> {
        let writer = stream.try_clone().ok()?;
        let (id, attached, tail) = {
            let mut state = self.lock();
            let id = state.next_id;
            state.next_id += 1;
            let (cols, rows) = state.size;
            let end = state.end();
            let (attached, tail) = match &state.terminal {
                Some(terminal) => {
                    let (start, prelude) = terminal.attach(offset);
                    let attached = Frame::Attached {
                        start,
                        end,
                        cols,
                        rows,
                        prelude,
                    };
                    (attached, Vec::new())
                }
                None => {
                    let attached = Frame::Attached {
                        start: offset.min(end),
                        end,
                        cols: 0,
                        rows: 0,
                        prelude: Vec::new(),
                    };
                    (attached, state.stderr.clone())
                }
            };
            let Frame::Attached { start, .. } = attached else {
                unreachable!()
            };
            let client = Client {
                cursor: start,
                stderr: Vec::new(),
                stream: stream.try_clone().ok()?,
                finished: false,
                serving: false,
                requests: Vec::new(),
            };
            state.clients.insert(id, client);
            if self.pty.is_some() && size.0 > 0 && size.1 > 0 {
                state.sizes.set(id, size);
                self.apply_size(&mut state, size);
            }
            self.write_clients(&state);
            self.changed.notify_all();
            (id, attached, tail)
        };
        let mut writer = writer;
        let sent = protocol::write_frame(&mut writer, &attached).and_then(|()| {
            if tail.is_empty() {
                Ok(())
            } else {
                protocol::write_frame(&mut writer, &Frame::Stderr(tail))
            }
        });
        if sent.is_ok() {
            thread::spawn(move || self.deliver(id, writer));
        } else {
            shutdown(stream);
        }
        Some(id)
    }

    fn next(&self, id: u64) -> Option<Next> {
        let mut state = self.lock();
        loop {
            let end = state.end();
            let exit = state.exit;
            let State {
                terminal, clients, ..
            } = &mut *state;
            let client = clients.get_mut(&id)?;
            if !client.requests.is_empty() {
                let (id, payload) = client.requests.remove(0);
                return Some(Next::Frame(Frame::Request { id, payload }));
            }
            if !client.stderr.is_empty() {
                return Some(Next::Frame(Frame::Stderr(std::mem::take(
                    &mut client.stderr,
                ))));
            }
            if client.cursor < end {
                let offset = client.cursor;
                let Some(terminal) = terminal else {
                    let length = (end - offset).min(CHUNK as u64) as usize;
                    client.cursor += length as u64;
                    return Some(Next::File(offset, length));
                };
                // Too slow: what it still needs is gone.
                let Some(bytes) = terminal.read(offset, CHUNK) else {
                    return Some(Next::Frame(Frame::Error(TOO_SLOW.into())));
                };
                client.cursor += bytes.len() as u64;
                return Some(Next::Frame(Frame::Output { offset, bytes }));
            }
            if let Some(code) = exit {
                return Some(Next::Frame(Frame::Exit(code)));
            }
            state = self.wait(state);
        }
    }

    fn deliver(&self, id: u64, mut stream: UnixStream) {
        while let Some(next) = self.next(id) {
            let frame = match next {
                Next::Frame(frame) => frame,
                Next::File(offset, length) => {
                    let mut bytes = vec![0; length];
                    let Some(journal) = &self.journal else { break };
                    if journal.read_exact_at(&mut bytes, offset).is_err() {
                        break;
                    }
                    Frame::Output { offset, bytes }
                }
            };
            let end = matches!(frame, Frame::Exit(_) | Frame::Error(_));
            let exit = matches!(frame, Frame::Exit(_));
            // shortcut: no write timeout, so a pipes client that stops reading without closing (dead network) keeps its threads until ssh drops it; time writes out if they pile up.
            if protocol::write_frame(&mut stream, &frame).is_err() {
                break;
            }
            if exit {
                if let Some(client) = self.lock().clients.get_mut(&id) {
                    client.finished = true;
                }
                self.changed.notify_all();
            }
            if end {
                break;
            }
        }
        shutdown(&stream);
    }

    fn wait_stopped<'a>(&self, mut state: MutexGuard<'a, State>) -> MutexGuard<'a, State> {
        while state.stop == StopState::Running {
            state = self.wait(state);
        }
        state
    }

    /// Returns once the group got its last SIGKILL, whichever request started the stop; the
    /// leader is not reaped before.
    fn stop(&self) {
        let mut state = self.lock();
        if state.stop != StopState::None {
            drop(self.wait_stopped(state));
            return;
        }
        state.stop = StopState::Running;
        drop(state);
        unsafe { libc::kill(-self.pgid, libc::SIGTERM) };
        let state = self.lock();
        let (mut state, _) = self
            .changed
            .wait_timeout_while(state, STOP_GRACE, |state| state.leader.is_none())
            .unwrap_or_else(|poison| poison.into_inner());
        if state.leader.is_none() {
            unsafe { libc::kill(-self.pgid, libc::SIGKILL) };
            while state.leader.is_none() {
                state = self.wait(state);
            }
        }
        // Stragglers of the group.
        unsafe { libc::kill(-self.pgid, libc::SIGKILL) };
        state.stop = StopState::Done;
        self.changed.notify_all();
    }
}

/// Sizes clients asked for, the most recent last: it owns the PTY size.
#[derive(Default)]
struct Sizes(Vec<(u64, (u16, u16))>);

impl Sizes {
    fn set(&mut self, id: u64, size: (u16, u16)) {
        self.0.retain(|&(other, _)| other != id);
        self.0.push((id, size));
    }

    /// The size to apply when `id` owned it and another client sent one.
    fn remove(&mut self, id: u64) -> Option<(u16, u16)> {
        let owner = self.0.last().is_some_and(|&(owner, _)| owner == id);
        self.0.retain(|&(other, _)| other != id);
        self.0.last().filter(|_| owner).map(|&(_, size)| size)
    }
}

#[cfg(test)]
mod tests {
    use super::Sizes;

    #[test]
    fn size_returns_to_the_most_recent_remaining_client() {
        let mut sizes = Sizes::default();
        sizes.set(1, (80, 24));
        sizes.set(2, (100, 30));
        sizes.set(3, (120, 40));
        sizes.set(2, (90, 30));
        assert_eq!(sizes.remove(3), None);
        assert_eq!(sizes.remove(2), Some((80, 24)));
        assert_eq!(sizes.remove(1), None);
        assert_eq!(sizes.remove(1), None);
    }
}
