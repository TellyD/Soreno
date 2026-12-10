//! `attach`: the stdio proxy Soreno talks through, its replay of an ended run, and the
//! interactive client of `soreno-attach`.
use crate::{
    modes,
    protocol::{self, Frame, Kind, CHUNK, SUPPORTED, VERSION},
    session::{self, JOURNAL, SOCKET, STDERR},
};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    mem::ManuallyDrop,
    os::{
        fd::FromRawFd,
        unix::{fs::FileExt, net::UnixStream},
    },
    path::Path,
    sync::{Arc, Mutex},
    thread,
};

const DETACH: u8 = 0x1c;

/// Unbuffered stdout: frames must not wait for a newline.
fn stdout() -> ManuallyDrop<File> {
    ManuallyDrop::new(unsafe { File::from_raw_fd(1) })
}

/// `io::copy` would splice between pipes and the socket, and a splice blocked on an empty
/// stdin stalls the other direction.
fn pump(from: &mut impl Read, to: &mut impl Write) {
    let mut buffer = vec![0; CHUNK];
    loop {
        match from.read(&mut buffer) {
            Ok(0) => return,
            Ok(count) => {
                if to.write_all(&buffer[..count]).is_err() {
                    return;
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return,
        }
    }
}

pub fn proxy(dir: &Path) -> io::Result<i32> {
    let mut out = stdout();
    if session::enter(dir).is_ok() {
        if let Ok(stream) = UnixStream::connect(SOCKET) {
            let mut upstream = stream.try_clone()?;
            thread::spawn(move || {
                pump(&mut io::stdin().lock(), &mut upstream);
                std::process::exit(0)
            });
            pump(&mut &stream, &mut *out);
            // Like an ssh cut: a normal end already sent `Exit`, whose code Soreno keeps.
            return Ok(255);
        }
        if let (Some(code), Some(host)) = (session::read_code(), session::read_host()) {
            return replay(&mut out, host.kind, host.run, code);
        }
    }
    protocol::write_frame(&mut *out, &Frame::Error("Session absente.".into()))?;
    Ok(1)
}

/// Acts as the host of a run whose master is gone, from the files it left.
fn replay(out: &mut File, kind: Kind, run: String, code: i32) -> io::Result<i32> {
    protocol::write_frame(
        out,
        &Frame::Hello {
            version: VERSION,
            kind,
            run,
        },
    )?;
    let mut input = io::stdin().lock();
    let offset = loop {
        match protocol::read_frame(&mut input)? {
            Some(Frame::Attach {
                version, offset, ..
            }) => {
                if !SUPPORTED.contains(&version) {
                    let refused =
                        format!("Version du protocole {version} non prise en charge par l'hôte.");
                    protocol::write_frame(out, &Frame::Error(refused))?;
                    return Ok(1);
                }
                break offset;
            }
            Some(_) => {}
            None => return Ok(0),
        }
    };
    let journal = File::open(JOURNAL).ok();
    let end = match &journal {
        Some(journal) => journal.metadata()?.len(),
        None => 0,
    };
    let start = offset.min(end);
    let attached = Frame::Attached {
        start,
        end,
        cols: 0,
        rows: 0,
        prelude: Vec::new(),
    };
    protocol::write_frame(out, &attached)?;
    if let Some(journal) = journal {
        let mut offset = start;
        while offset < end {
            let mut bytes = vec![0; (end - offset).min(CHUNK as u64) as usize];
            journal.read_exact_at(&mut bytes, offset)?;
            let length = bytes.len() as u64;
            protocol::write_frame(out, &Frame::Output { offset, bytes })?;
            offset += length;
        }
    }
    let tail = fs::read(STDERR).unwrap_or_default();
    if !tail.is_empty() {
        protocol::write_frame(out, &Frame::Stderr(tail))?;
    }
    protocol::write_frame(out, &Frame::Exit(code))?;
    Ok(0)
}

static SAVED: Mutex<Option<libc::termios>> = Mutex::new(None);

/// Restores the terminal once, whichever thread leaves first; the others block until it exits.
fn leave(code: i32, message: Option<&str>) -> ! {
    let mut saved = SAVED.lock().unwrap_or_else(|poison| poison.into_inner());
    if let Some(saved) = saved.take() {
        let _ = stdout().write_all(modes::RESET);
        unsafe { libc::tcsetattr(0, libc::TCSANOW, &saved) };
    }
    if let Some(message) = message {
        eprintln!("{message}");
    }
    std::process::exit(code)
}

fn window_size() -> (u16, u16) {
    let mut size: libc::winsize = unsafe { std::mem::zeroed() };
    if unsafe { libc::ioctl(1, libc::TIOCGWINSZ, &mut size) } != 0 {
        return (0, 0);
    }
    (size.ws_col, size.ws_row)
}

fn send(writer: &Mutex<UnixStream>, frame: &Frame) {
    let mut writer = writer.lock().unwrap_or_else(|poison| poison.into_inner());
    if protocol::write_frame(&mut *writer, frame).is_err() {
        leave(1, Some("Connexion à la session perdue."));
    }
}

pub fn tty(dir: &Path) -> Result<i32, String> {
    if unsafe { libc::isatty(0) == 0 || libc::isatty(1) == 0 } {
        return Err("attach --tty demande un terminal.".into());
    }
    session::enter(dir).map_err(|error| error.to_string())?;
    let Some((stream, Frame::Hello { version, kind, .. })) = session::connect() else {
        return Err(match session::read_code() {
            Some(code) => format!("La session est terminée (code {code})."),
            None => "Session absente.".into(),
        });
    };
    if !SUPPORTED.contains(&version) {
        return Err(format!(
            "Version du protocole {version} de la session non prise en charge."
        ));
    }
    if kind != Kind::Terminal {
        return Err("Cette session n'est pas un terminal.".into());
    }
    // Before any thread: they all inherit the mask, the signal thread takes them.
    let mut signals: libc::sigset_t = unsafe { std::mem::zeroed() };
    unsafe {
        libc::sigemptyset(&mut signals);
        for signal in [
            libc::SIGHUP,
            libc::SIGTERM,
            libc::SIGINT,
            libc::SIGQUIT,
            libc::SIGWINCH,
        ] {
            libc::sigaddset(&mut signals, signal);
        }
        libc::pthread_sigmask(libc::SIG_BLOCK, &signals, std::ptr::null_mut());
        let mut saved: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(0, &mut saved) != 0 {
            return Err(io::Error::last_os_error().to_string());
        }
        let mut raw = saved;
        libc::cfmakeraw(&mut raw);
        *SAVED.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(saved);
        libc::tcsetattr(0, libc::TCSANOW, &raw);
    }
    let writer = Arc::new(Mutex::new(
        stream.try_clone().map_err(|error| error.to_string())?,
    ));
    let (cols, rows) = window_size();
    send(
        &writer,
        &Frame::Attach {
            version,
            offset: 0,
            cols,
            rows,
        },
    );
    let resizer = writer.clone();
    thread::spawn(move || loop {
        let mut signal = 0;
        if unsafe { libc::sigwait(&signals, &mut signal) } != 0 {
            continue;
        }
        if signal != libc::SIGWINCH {
            leave(128 + signal, None);
        }
        let (cols, rows) = window_size();
        send(&resizer, &Frame::Resize { cols, rows });
    });
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        let mut buffer = vec![0; CHUNK];
        loop {
            let count = match input.read(&mut buffer) {
                Ok(0) => leave(0, None),
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => leave(0, None),
            };
            let bytes = &buffer[..count];
            let detach = bytes.iter().position(|&byte| byte == DETACH);
            let typed = &bytes[..detach.unwrap_or(count)];
            if !typed.is_empty() {
                send(&writer, &Frame::Input(typed.to_vec()));
            }
            if detach.is_some() {
                leave(0, None);
            }
        }
    });
    let mut out = stdout();
    loop {
        let bytes = match protocol::read_frame(&mut &stream) {
            Ok(Some(Frame::Attached { prelude, .. })) => prelude,
            Ok(Some(Frame::Output { bytes, .. })) => bytes,
            Ok(Some(Frame::Exit(code))) => leave(code, None),
            Ok(Some(Frame::Error(message))) => leave(1, Some(&message)),
            Ok(Some(_)) => continue,
            Ok(None) | Err(_) => leave(1, Some("Connexion à la session perdue.")),
        };
        if out.write_all(&bytes).is_err() {
            leave(1, None);
        }
    }
}
