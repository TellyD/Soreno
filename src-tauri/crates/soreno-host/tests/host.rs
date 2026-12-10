#![cfg(unix)]
//! The binary end to end, with a temporary session directory under /tmp.
use soreno_host::protocol::{self, Frame, Kind, VERSION};
use std::{
    fs,
    io::Write,
    os::unix::{fs::PermissionsExt, net::UnixStream},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    time::{Duration, Instant},
};

const BIN: &str = env!("CARGO_BIN_EXE_soreno-host");
const DEADLINE: Duration = Duration::from_secs(30);

struct Session(PathBuf);

impl Session {
    fn new(name: &str) -> Self {
        let path = PathBuf::from(format!("/tmp/sh-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir(&path).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        // What Soreno's shell writes before `spawn`.
        fs::write(path.join("label"), b"Session").unwrap();
        fs::write(path.join("agent"), b"claude").unwrap();
        fs::create_dir(path.join("clipboard")).unwrap();
        fs::write(path.join("clipboard/image.png"), b"png").unwrap();
        Session(path)
    }

    fn entries(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn spawn(&self, kind: &str, script: &str) {
        let output = host(&[
            "spawn",
            self.path(),
            kind,
            "80",
            "24",
            "--",
            "sh",
            "-c",
            script,
        ]);
        assert!(output.status.success(), "{output:?}");
    }

    fn path(&self) -> &str {
        self.0.to_str().unwrap()
    }

    fn status(&self) -> String {
        String::from_utf8(host(&["status", self.path()]).stdout).unwrap()
    }

    fn attach(&self, offset: u64, cols: u16, rows: u16) -> (UnixStream, Frame) {
        let mut stream = UnixStream::connect(self.0.join("socket")).unwrap();
        stream.set_read_timeout(Some(DEADLINE)).unwrap();
        assert!(matches!(
            next(&mut stream),
            Frame::Hello {
                version: VERSION,
                ..
            }
        ));
        let attach = Frame::Attach {
            version: VERSION,
            offset,
            cols,
            rows,
        };
        protocol::write_frame(&mut stream, &attach).unwrap();
        let attached = next(&mut stream);
        (stream, attached)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        host(&["stop", self.path()]);
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn host(args: &[&str]) -> Output {
    Command::new(BIN).args(args).output().unwrap()
}

fn next(stream: &mut UnixStream) -> Frame {
    protocol::read_frame(stream).unwrap().expect("frame")
}

/// Output bytes (checked contiguous from `from`) and stderr until `Exit`, or until the
/// connection ends when it never comes.
fn collect(stream: &mut UnixStream, from: u64) -> (Vec<u8>, Vec<u8>, Option<i32>) {
    let (mut output, mut errors) = (Vec::new(), Vec::new());
    loop {
        match protocol::read_frame(stream) {
            Ok(Some(Frame::Output { offset, bytes })) => {
                assert_eq!(offset, from + output.len() as u64);
                output.extend(bytes);
            }
            Ok(Some(Frame::Stderr(bytes))) => errors.extend(bytes),
            Ok(Some(Frame::Exit(code))) => return (output, errors, Some(code)),
            Ok(Some(frame)) => panic!("unexpected {frame:?}"),
            Ok(None) | Err(_) => return (output, errors, None),
        }
    }
}

fn read_until(stream: &mut UnixStream, output: &mut Vec<u8>, needle: &[u8]) {
    while !output.windows(needle.len()).any(|window| window == needle) {
        match next(stream) {
            Frame::Output { offset, bytes } => {
                assert_eq!(offset, output.len() as u64);
                output.extend(bytes);
            }
            frame => panic!("unexpected {frame:?}"),
        }
    }
}

fn eventually(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + DEADLINE;
    while !condition() {
        assert!(Instant::now() < deadline, "timed out");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn terminal_session_replays_then_streams_to_every_client() {
    let session = Session::new("term");
    session.spawn(
        "terminal",
        "printf ready; read line; printf \"got:%s\" \"$line\"; exit 7",
    );
    let (mut first, attached) = session.attach(0, 100, 30);
    let Frame::Attached {
        start: 0,
        cols: 80,
        rows: 24,
        ..
    } = attached
    else {
        panic!("{attached:?}")
    };
    let mut output = Vec::new();
    read_until(&mut first, &mut output, b"ready");
    assert!(session
        .status()
        .contains("\"state\":\"live\",\"kind\":\"terminal\""));

    // A later client is replayed what came before, at the size the first one set.
    let (mut second, attached) = session.attach(0, 0, 0);
    let Frame::Attached {
        start: 0,
        end,
        cols: 100,
        rows: 30,
        ..
    } = attached
    else {
        panic!("{attached:?}")
    };
    assert!(end >= 5);
    assert!(session.status().contains("\"clients\":2"));

    protocol::write_frame(&mut first, &Frame::Input(b"abc\r".to_vec())).unwrap();
    let (rest, _, code) = collect(&mut first, output.len() as u64);
    output.extend(rest);
    assert_eq!(code, Some(7));
    let (replayed, _, code) = collect(&mut second, 0);
    assert_eq!(code, Some(7));
    assert_eq!(replayed, output);
    assert!(String::from_utf8_lossy(&output).contains("got:abc"));
    assert!(session
        .status()
        .contains("\"state\":\"exited\",\"kind\":\"terminal\""));
    assert!(session.status().contains("\"code\":7"));
    // An ended run that was read keeps only what `status` and the label need.
    assert_eq!(session.entries(), ["code", "host", "label"]);
}

#[test]
fn stalled_client_is_cut_without_affecting_the_others() {
    const CHUNK: usize = 256 * 1024;
    const CHUNKS: usize = 16;
    let session = Session::new("slow");
    session.spawn(
        "terminal",
        &format!(
            "for i in $(seq {CHUNKS}); do read x; head -c {CHUNK} /dev/zero | tr '\\000' a; done; read x; exit 3"
        ),
    );
    let (mut reader, _) = session.attach(0, 0, 0);
    let (mut stalled, _) = session.attach(0, 0, 0);
    let (mut output, mut count) = (Vec::new(), 0);
    // Each chunk waits for the reader, which so never falls behind the host's buffer.
    for chunk in 1..=CHUNKS {
        protocol::write_frame(&mut reader, &Frame::Input(b"\r".to_vec())).unwrap();
        while count < chunk * CHUNK {
            match next(&mut reader) {
                Frame::Output { offset, bytes } => {
                    assert_eq!(offset, output.len() as u64);
                    count += bytes.iter().filter(|&&byte| byte == b'a').count();
                    output.extend(bytes);
                }
                frame => panic!("unexpected {frame:?}"),
            }
        }
    }
    // Never read while the program runs: the host disconnects it once its output is evicted.
    eventually(|| fs::read_to_string(session.0.join("clients")).is_ok_and(|n| n == "1\n"));
    protocol::write_frame(&mut reader, &Frame::Input(b"\r".to_vec())).unwrap();
    let (rest, _, code) = collect(&mut reader, output.len() as u64);
    assert_eq!(code, Some(3));
    assert_eq!(
        count + rest.iter().filter(|&&byte| byte == b'a').count(),
        CHUNKS * CHUNK
    );
    // What was queued before the cut, then the end; `Error` when its writer got to send it.
    loop {
        match protocol::read_frame(&mut stalled) {
            Ok(Some(Frame::Output { .. })) => {}
            Ok(Some(Frame::Error(message))) => assert!(message.contains("too slow"), "{message}"),
            Ok(Some(frame)) => panic!("unexpected {frame:?}"),
            Ok(None) | Err(_) => break,
        }
    }
}

#[test]
fn terminal_output_reaches_a_client_attaching_after_a_quick_exit() {
    let session = Session::new("quick");
    session.spawn("terminal", "printf diagnostic; exit 7");
    // `code` is written once the program ended, while nobody attached yet.
    eventually(|| session.0.join("code").exists());
    let (mut stream, attached) = session.attach(0, 0, 0);
    assert!(
        matches!(attached, Frame::Attached { start: 0, .. }),
        "{attached:?}"
    );
    let (output, _, code) = collect(&mut stream, 0);
    assert_eq!(code, Some(7));
    assert!(String::from_utf8_lossy(&output).contains("diagnostic"));
}

#[test]
fn pipes_session_journals_while_detached_and_replays_after_exit() {
    let session = Session::new("pipes");
    session.spawn(
        "pipes",
        "printf one; read x; printf err >&2; i=0; while [ $i -lt 2000 ]; do echo line$i; \
         i=$((i+1)); done; while [ ! -e \"$SORENO_HOST_SESSION/end\" ]; do sleep 0.05; done; \
         exit 5",
    );
    let mut expected = b"one".to_vec();
    for index in 0..2000 {
        expected.extend(format!("line{index}\n").as_bytes());
    }
    let (mut first, _) = session.attach(0, 0, 0);
    read_until(&mut first, &mut Vec::new(), b"one");
    protocol::write_frame(&mut first, &Frame::Input(b"go\n".to_vec())).unwrap();
    drop(first);
    let journal = session.0.join("journal");
    eventually(|| fs::metadata(&journal).unwrap().len() == expected.len() as u64);

    let (mut second, attached) = session.attach(3, 0, 0);
    assert_eq!(
        attached,
        Frame::Attached {
            start: 3,
            end: expected.len() as u64,
            cols: 0,
            rows: 0,
            prelude: Vec::new(),
        }
    );
    let (mut output, mut errors) = (Vec::new(), Vec::new());
    while output.len() < expected.len() - 3 || errors.is_empty() {
        match next(&mut second) {
            Frame::Output { offset, bytes } => {
                assert_eq!(offset, 3 + output.len() as u64);
                output.extend(bytes);
            }
            Frame::Stderr(bytes) => errors.extend(bytes),
            frame => panic!("unexpected {frame:?}"),
        }
    }
    assert_eq!((&output[..], &errors[..]), (&expected[3..], &b"err"[..]));

    // Ended while detached: the output stays for every later replay.
    drop(second);
    fs::write(session.0.join("end"), b"").unwrap();
    eventually(|| {
        session
            .status()
            .contains("\"state\":\"exited\",\"kind\":\"pipes\"")
    });
    assert!(session.status().contains("\"code\":5"));
    assert_eq!(fs::read(session.0.join("stderr")).unwrap(), b"err");
    assert_eq!(
        fs::metadata(session.0.join("journal")).unwrap().len(),
        expected.len() as u64
    );

    // The socket is gone: `attach` replays the ended run from the files.
    let mut attach = Command::new(BIN)
        .args(["attach", session.path()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let request = Frame::Attach {
        version: VERSION,
        offset: 2,
        cols: 0,
        rows: 0,
    };
    attach
        .stdin
        .take()
        .unwrap()
        .write_all(&protocol::encode(&request))
        .unwrap();
    let replay = attach.wait_with_output().unwrap();
    assert!(replay.status.success());
    let mut frames = replay.stdout.as_slice();
    assert!(matches!(
        protocol::read_frame(&mut frames).unwrap(),
        Some(Frame::Hello {
            kind: Kind::Pipes,
            ..
        })
    ));
    assert!(matches!(
        protocol::read_frame(&mut frames).unwrap(),
        Some(Frame::Attached { start: 2, end, .. }) if end == expected.len() as u64
    ));
    let (mut output, mut errors) = (Vec::new(), Vec::new());
    let code = loop {
        match protocol::read_frame(&mut frames).unwrap().unwrap() {
            Frame::Output { offset, bytes } => {
                assert_eq!(offset, 2 + output.len() as u64);
                output.extend(bytes);
            }
            Frame::Stderr(bytes) => errors.extend(bytes),
            Frame::Exit(code) => break code,
            frame => panic!("unexpected {frame:?}"),
        }
    };
    assert_eq!(
        (output.as_slice(), errors.as_slice(), code),
        (&expected[2..], &b"err"[..], 5)
    );
    assert_eq!(
        session.entries(),
        ["code", "end", "host", "journal", "label", "stderr"]
    );
    assert!(session.status().contains("\"code\":5"));
}

#[test]
fn stop_returns_while_another_client_stalls() {
    let session = Session::new("stopstall");
    session.spawn(
        "terminal",
        "head -c 600000 /dev/zero | tr '\\000' a; touch \"$SORENO_HOST_SESSION/out\"; sleep 1000",
    );
    // Attached but never reading: its delivery blocks on a full socket.
    let (_stalled, _) = session.attach(0, 0, 0);
    eventually(|| session.0.join("out").exists());
    let started = Instant::now();
    assert!(host(&["stop", session.path()]).status.success());
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(session.status().contains("\"state\":\"exited\""));
}

#[test]
fn stop_kills_the_whole_process_group() {
    let session = Session::new("stop");
    session.spawn(
        "pipes",
        "sh -c 'sleep 1000 & echo $! > \"$SORENO_HOST_SESSION/inner\"; wait'; exit 0",
    );
    let inner = session.0.join("inner");
    let mut pid = 0;
    eventually(|| {
        pid = fs::read_to_string(&inner)
            .ok()
            .and_then(|text| text.trim().parse().ok())
            .unwrap_or(0);
        pid > 0
    });
    assert!(host(&["stop", session.path()]).status.success());
    assert!(session.status().contains("\"state\":\"exited\""));
    // Orphaned once its shell is killed, the grandchild is reaped by init.
    eventually(|| unsafe { libc::kill(pid, 0) } != 0);
    // Stopping a session that is not live is a no-op.
    assert!(host(&["stop", session.path()]).status.success());
}

#[test]
fn attach_proxy_relays_both_ways_while_stdin_stays_open() {
    let session = Session::new("proxy");
    session.spawn("terminal", "printf ready; sleep 30");
    let mut proxy = Command::new(BIN)
        .args(["attach", session.path()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = proxy.stdin.take().unwrap();
    let mut output = proxy.stdout.take().unwrap();
    let request = Frame::Attach {
        version: VERSION,
        offset: 0,
        cols: 80,
        rows: 24,
    };
    input.write_all(&protocol::encode(&request)).unwrap();
    let mut frame = || protocol::read_frame(&mut output).unwrap().unwrap();
    assert!(matches!(frame(), Frame::Hello { .. }));
    assert!(matches!(frame(), Frame::Attached { start: 0, .. }));
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"ready") {
        let Frame::Output { bytes: more, .. } = frame() else {
            panic!("output expected")
        };
        bytes.extend(more);
    }
    drop(input);
    assert!(proxy.wait().unwrap().success());
}

#[test]
fn spawn_reports_a_program_that_cannot_start_and_status_absent() {
    let session = Session::new("fail");
    let output = host(&[
        "spawn",
        session.path(),
        "pipes",
        "80",
        "24",
        "--",
        "/nonexistent/x",
    ]);
    assert_eq!(output.status.code(), Some(1));
    assert!(!output.stderr.is_empty());
    assert_eq!(session.status(), "{\"state\":\"absent\"}\n");
    let missing = Path::new("/tmp/sh-missing-session");
    let absent = host(&["attach", missing.to_str().unwrap()]);
    assert_eq!(absent.status.code(), Some(1));
    assert_eq!(
        protocol::read_frame(&mut absent.stdout.as_slice()).unwrap(),
        Some(Frame::Error("Session not found.".into()))
    );
}

#[test]
fn cli_call_reaches_the_serving_client_and_fails_without_one() {
    let session = Session::new("call");
    session.spawn("pipes", "printf '%s' \"$SORENO_SOCKET\"; sleep 1000");
    let call = |payload: &[u8]| {
        let mut cli = UnixStream::connect(session.0.join("socket")).unwrap();
        cli.set_read_timeout(Some(DEADLINE)).unwrap();
        assert!(matches!(
            next(&mut cli),
            Frame::Hello {
                version: VERSION,
                ..
            }
        ));
        protocol::write_frame(&mut cli, &Frame::Call(payload.to_vec())).unwrap();
        next(&mut cli)
    };
    let (mut app, _) = session.attach(0, 0, 0);
    let socket = format!("host:{}/socket", session.path());
    read_until(&mut app, &mut Vec::new(), socket.as_bytes());
    // Attached without `Serve`, like the tty client.
    let refused = Frame::Error("Soreno is not connected to this session.".into());
    assert_eq!(call(b"ping"), refused);

    protocol::write_frame(&mut app, &Frame::Serve).unwrap();
    std::thread::scope(|scope| {
        let cli = scope.spawn(|| {
            // `Serve` is read concurrently with the call's connection.
            let deadline = Instant::now() + DEADLINE;
            loop {
                match call(b"ping") {
                    frame if frame == refused && Instant::now() < deadline => {}
                    frame => return frame,
                }
            }
        });
        let id = match next(&mut app) {
            Frame::Request { id, payload } if payload == b"ping" => id,
            frame => panic!("unexpected {frame:?}"),
        };
        let response = Frame::Response {
            id,
            payload: b"pong".to_vec(),
        };
        protocol::write_frame(&mut app, &response).unwrap();
        assert_eq!(cli.join().unwrap(), Frame::Reply(b"pong".to_vec()));
    });
}
