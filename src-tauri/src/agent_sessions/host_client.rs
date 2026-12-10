//! Soreno's side of the `soreno-host` protocol, spoken over the stdio of `ssh -T … attach`.
use super::Result;
use soreno_host::protocol::{self, Frame, Kind, CHUNK, SUPPORTED};
use std::{
    io::{Read, Write},
    sync::{Arc, Mutex},
};

/// The session as the host described it on attach.
#[derive(Debug)]
pub(super) struct Attached {
    pub(super) kind: Kind,
    /// New for each spawn of the session.
    pub(super) run: String,
    pub(super) start: u64,
    /// Output before this offset was produced before this client attached.
    pub(super) end: u64,
    /// Restores the terminal modes and program status that precede `start`.
    pub(super) prelude: Vec<u8>,
}

/// Input side of an attached session, shared by its writers. What they send before the
/// handshake waits for it: the host takes nothing before `Attach`.
pub(super) struct HostInput {
    inner: Mutex<Input>,
}

struct Input {
    stdin: Box<dyn Write + Send>,
    queued: Option<Vec<u8>>,
}

impl HostInput {
    pub(super) fn new(stdin: impl Write + Send + 'static) -> Self {
        Self {
            inner: Mutex::new(Input {
                stdin: Box::new(stdin),
                queued: Some(Vec::new()),
            }),
        }
    }

    fn lock(&self) -> std::io::Result<std::sync::MutexGuard<'_, Input>> {
        self.inner
            .lock()
            .map_err(|_| std::io::Error::other("entrée verrouillée"))
    }

    fn send(&self, frame: &Frame) -> std::io::Result<()> {
        let mut input = self.lock()?;
        match &mut input.queued {
            Some(queued) => {
                queued.extend(protocol::encode(frame));
                Ok(())
            }
            None => protocol::write_frame(&mut input.stdin, frame),
        }
    }

    fn attach(&self, frame: &Frame) -> std::io::Result<()> {
        let mut input = self.lock()?;
        let queued = input.queued.take().unwrap_or_default();
        input.stdin.write_all(&protocol::encode(frame))?;
        input.stdin.write_all(&queued)?;
        input.stdin.flush()
    }

    pub(super) fn input(&self, bytes: &[u8]) -> std::io::Result<()> {
        bytes
            .chunks(CHUNK)
            .try_for_each(|chunk| self.send(&Frame::Input(chunk.to_vec())))
    }

    pub(super) fn resize(&self, cols: u16, rows: u16) -> std::io::Result<()> {
        self.send(&Frame::Resize { cols, rows })
    }

    /// Drops ssh's stdin so the attach ends; later input goes nowhere.
    pub(super) fn close(&self) {
        if let Ok(mut input) = self.lock() {
            input.stdin = Box::new(std::io::sink());
            input.queued = None;
        }
    }

    /// Answers a `soreno` CLI request off the reader thread: it may wait on Linear.
    pub(super) fn respond(self: &Arc<Self>, id: u64, payload: Vec<u8>) {
        let input = Arc::clone(self);
        std::thread::spawn(move || {
            let payload = crate::cli_bridge::respond(&payload);
            let _ = input.send(&Frame::Response { id, payload });
        });
    }
}

/// A `Write` over the session's input, for the terminal runtime.
pub(super) struct InputWriter(pub(super) Arc<HostInput>);

impl Write for InputWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.input(bytes)?;
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub(super) fn read(output: &mut impl Read) -> Result<Option<Frame>> {
    protocol::read_frame(output).map_err(|error| format!("Flux de soreno-host invalide : {error}"))
}

/// Joins the session: `offset` picks where its output resumes from the run the host names;
/// `size` (columns, rows) becomes the terminal's. `None` when the attach ended before the host
/// answered (the connection failed), so the caller reports the transport's error.
pub(super) fn handshake(
    input: &HostInput,
    output: &mut impl Read,
    size: Option<(u16, u16)>,
    offset: impl FnOnce(&str) -> u64,
) -> Result<Option<Attached>> {
    let (version, kind, run) = match read(output)? {
        None => return Ok(None),
        Some(Frame::Hello { version, kind, run }) => (version, kind, run),
        Some(Frame::Error(message)) => return Err(message),
        Some(_) => return Err("Réponse inattendue de soreno-host.".into()),
    };
    if !SUPPORTED.contains(&version) {
        return Err(format!(
            "Cette session SSH tourne sous une version de soreno-host (protocole {version}) que cette version de Soreno ne sait pas reprendre. Arrêtez-la puis relancez-la."
        ));
    }
    let (cols, rows) = size.unwrap_or_default();
    input
        .attach(&Frame::Attach {
            version,
            offset: offset(&run),
            cols,
            rows,
        })
        .map_err(|error| format!("Rattachement à soreno-host impossible : {error}"))?;
    let attached = match read(output)? {
        None => return Ok(None),
        Some(Frame::Attached {
            start,
            end,
            prelude,
            ..
        }) => Attached {
            kind,
            run,
            start,
            end,
            prelude,
        },
        Some(Frame::Error(message)) => return Err(message),
        Some(_) => return Err("Réponse inattendue de soreno-host.".into()),
    };
    // Version 1 masters know no `soreno` CLI requests.
    if version >= 2 {
        input
            .send(&Frame::Serve)
            .map_err(|error| format!("Rattachement à soreno-host impossible : {error}"))?;
    }
    Ok(Some(attached))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Sink(Arc<Mutex<Vec<u8>>>);
    impl Write for Sink {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn stream(frames: &[Frame]) -> Vec<u8> {
        frames.iter().flat_map(protocol::encode).collect()
    }

    const RUN: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn handshake_resumes_the_named_run_and_reports_the_replay_boundary() {
        let sink = Sink::default();
        let input = HostInput::new(sink.clone());
        input.input(b"early").unwrap();
        assert!(sink.0.lock().unwrap().is_empty());
        let host = stream(&[
            Frame::Hello {
                version: protocol::VERSION,
                kind: Kind::Pipes,
                run: RUN.into(),
            },
            Frame::Attached {
                start: 5,
                end: 9,
                cols: 0,
                rows: 0,
                prelude: Vec::new(),
            },
        ]);
        let attached = handshake(&input, &mut host.as_slice(), None, |run| {
            if run == RUN {
                5
            } else {
                0
            }
        })
        .unwrap()
        .unwrap();
        assert_eq!((attached.start, attached.end), (5, 9));
        let sent = sink.0.lock().unwrap().clone();
        let mut sent = sent.as_slice();
        assert_eq!(
            protocol::read_frame(&mut sent).unwrap(),
            Some(Frame::Attach {
                version: protocol::VERSION,
                offset: 5,
                cols: 0,
                rows: 0,
            })
        );
        assert_eq!(
            protocol::read_frame(&mut sent).unwrap(),
            Some(Frame::Input(b"early".to_vec()))
        );
        // Serves the `soreno` CLI of the session once attached.
        assert_eq!(protocol::read_frame(&mut sent).unwrap(), Some(Frame::Serve));
        assert_eq!(protocol::read_frame(&mut sent).unwrap(), None);
    }

    #[test]
    fn handshake_with_a_version_1_master_serves_no_cli_requests() {
        let sink = Sink::default();
        let input = HostInput::new(sink.clone());
        let host = stream(&[
            Frame::Hello {
                version: 1,
                kind: Kind::Terminal,
                run: RUN.into(),
            },
            Frame::Attached {
                start: 0,
                end: 0,
                cols: 0,
                rows: 0,
                prelude: Vec::new(),
            },
        ]);
        assert!(handshake(&input, &mut host.as_slice(), None, |_| 0)
            .unwrap()
            .is_some());
        let sent = sink.0.lock().unwrap().clone();
        let mut sent = sent.as_slice();
        assert!(matches!(
            protocol::read_frame(&mut sent).unwrap(),
            Some(Frame::Attach { version: 1, .. })
        ));
        assert_eq!(protocol::read_frame(&mut sent).unwrap(), None);
    }

    #[test]
    fn handshake_refuses_an_unknown_version_and_reports_host_errors() {
        let input = HostInput::new(Sink::default());
        let newer = stream(&[Frame::Hello {
            version: protocol::VERSION + 1,
            kind: Kind::Terminal,
            run: RUN.into(),
        }]);
        let error = handshake(&input, &mut newer.as_slice(), None, |_| 0).unwrap_err();
        assert!(error.contains("relancez"), "{error}");
        let refused = stream(&[Frame::Error("Session absente.".into())]);
        assert_eq!(
            handshake(&input, &mut refused.as_slice(), None, |_| 0).unwrap_err(),
            "Session absente."
        );
        assert!(handshake(&input, &mut [].as_slice(), None, |_| 0)
            .unwrap()
            .is_none());
        let sink = Sink::default();
        let input = HostInput::new(sink.clone());
        input.close();
        assert_eq!(Arc::strong_count(&sink.0), 1, "ssh's stdin stays open");
        input.input(b"late").unwrap();
    }
}
