//! Frames between `soreno-host` and its clients: `[tag u8][length u32 BE][payload]`.
//! `Hello` keeps its layout in every version, so any client can read the master's version.
use std::io::{self, Read, Write};

pub const VERSION: u16 = 2;
/// Versions a client talks to: the current one and the one before.
pub const SUPPORTED: &[u16] = &[VERSION, 1];
pub const PAYLOAD_LIMIT: usize = 1024 * 1024;
/// Largest `Call`, `Reply`, `Request` or `Response` payload: a Design frame or an issue with images.
pub const MESSAGE_LIMIT: usize = 64 * 1024 * 1024;
/// Largest `Input` or `Output` payload a sender emits.
pub const CHUNK: usize = 64 * 1024;
pub const RUN_LENGTH: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A program in a pseudo-terminal, replayed to rebuild the screen.
    Terminal,
    /// A program on pipes whose stdout is journaled without loss.
    Pipes,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Terminal => "terminal",
            Kind::Pipes => "pipes",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "terminal" => Some(Kind::Terminal),
            "pipes" => Some(Kind::Pipes),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Frame {
    /// Host, on connect. `run` is 32 lowercase hex digits, new for each spawn.
    Hello {
        version: u16,
        kind: Kind,
        run: String,
    },
    /// Host, answering `Attach`: output from `start` follows; what precedes `end` was produced
    /// before this client attached. `prelude` restores, before that output, the terminal modes
    /// and the program status that precede `start`; `cols`×`rows` is the size the output was
    /// last drawn at.
    Attached {
        start: u64,
        end: u64,
        cols: u16,
        rows: u16,
        prelude: Vec<u8>,
    },
    /// Host: program output at its absolute offset.
    Output {
        offset: u64,
        bytes: Vec<u8>,
    },
    /// Host: a `Pipes` program's stderr; on attach, its recent tail.
    Stderr(Vec<u8>),
    /// Host: the program ended with this code, 128 + the signal when killed; the last frame.
    Exit(i32),
    /// Host: the request is refused; the connection closes.
    Error(String),
    /// Client: joins the session at `offset`; a 0 size leaves the size unchanged.
    Attach {
        version: u16,
        offset: u64,
        cols: u16,
        rows: u16,
    },
    Input(Vec<u8>),
    Resize {
        cols: u16,
        rows: u16,
    },
    /// Client: terminates the program's process group, TERM then KILL.
    Stop,
    /// CLI: a JSON request of `soreno-cli`, answered by `Reply` or `Error`.
    Call(Vec<u8>),
    /// Listener: the JSON response to a `Call`; the last frame.
    Reply(Vec<u8>),
    /// Client, version 2 and later: after `Attached`, it answers the `Request`s of CLI calls.
    Serve,
    /// Host: a CLI call for a serving client.
    Request {
        id: u64,
        payload: Vec<u8>,
    },
    /// Serving client: the answer to `Request` `id`.
    Response {
        id: u64,
        payload: Vec<u8>,
    },
}

mod tag {
    pub const HELLO: u8 = 1;
    pub const ATTACHED: u8 = 2;
    pub const OUTPUT: u8 = 3;
    pub const STDERR: u8 = 4;
    pub const EXIT: u8 = 5;
    pub const ERROR: u8 = 6;
    pub const REPLY: u8 = 7;
    pub const REQUEST: u8 = 8;
    pub const ATTACH: u8 = 0x11;
    pub const INPUT: u8 = 0x12;
    pub const RESIZE: u8 = 0x13;
    pub const STOP: u8 = 0x14;
    pub const CALL: u8 = 0x15;
    pub const SERVE: u8 = 0x16;
    pub const RESPONSE: u8 = 0x17;
}

pub fn encode(frame: &Frame) -> Vec<u8> {
    // Header placeholder: tag and length are filled once the payload is written.
    let mut payload = vec![0; 5];
    let tag = match frame {
        Frame::Hello { version, kind, run } => {
            payload.extend(version.to_be_bytes());
            payload.push(match kind {
                Kind::Terminal => 0,
                Kind::Pipes => 1,
            });
            payload.extend(run.as_bytes());
            tag::HELLO
        }
        Frame::Attached {
            start,
            end,
            cols,
            rows,
            prelude,
        } => {
            payload.extend(start.to_be_bytes());
            payload.extend(end.to_be_bytes());
            payload.extend(cols.to_be_bytes());
            payload.extend(rows.to_be_bytes());
            payload.extend(prelude);
            tag::ATTACHED
        }
        Frame::Output { offset, bytes } => {
            payload.extend(offset.to_be_bytes());
            payload.extend(bytes);
            tag::OUTPUT
        }
        Frame::Stderr(bytes) => {
            payload.extend(bytes);
            tag::STDERR
        }
        Frame::Exit(code) => {
            payload.extend(code.to_be_bytes());
            tag::EXIT
        }
        Frame::Error(message) => {
            payload.extend(message.as_bytes());
            tag::ERROR
        }
        Frame::Attach {
            version,
            offset,
            cols,
            rows,
        } => {
            payload.extend(version.to_be_bytes());
            payload.extend(offset.to_be_bytes());
            payload.extend(cols.to_be_bytes());
            payload.extend(rows.to_be_bytes());
            tag::ATTACH
        }
        Frame::Input(bytes) => {
            payload.extend(bytes);
            tag::INPUT
        }
        Frame::Resize { cols, rows } => {
            payload.extend(cols.to_be_bytes());
            payload.extend(rows.to_be_bytes());
            tag::RESIZE
        }
        Frame::Stop => tag::STOP,
        Frame::Call(bytes) => {
            payload.extend(bytes);
            tag::CALL
        }
        Frame::Reply(bytes) => {
            payload.extend(bytes);
            tag::REPLY
        }
        Frame::Serve => tag::SERVE,
        Frame::Request { id, payload: bytes } => {
            payload.extend(id.to_be_bytes());
            payload.extend(bytes);
            tag::REQUEST
        }
        Frame::Response { id, payload: bytes } => {
            payload.extend(id.to_be_bytes());
            payload.extend(bytes);
            tag::RESPONSE
        }
    };
    let length = (payload.len() - 5) as u32;
    payload[0] = tag;
    payload[1..5].copy_from_slice(&length.to_be_bytes());
    payload
}

pub fn write_frame(writer: &mut impl Write, frame: &Frame) -> io::Result<()> {
    writer.write_all(&encode(frame))?;
    writer.flush()
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_owned())
}

struct Payload<'a>(&'a [u8]);

impl Payload<'_> {
    fn take<const N: usize>(&mut self) -> io::Result<[u8; N]> {
        let (head, rest) = self
            .0
            .split_first_chunk::<N>()
            .ok_or_else(|| invalid("truncated frame"))?;
        self.0 = rest;
        Ok(*head)
    }
    fn u16(&mut self) -> io::Result<u16> {
        self.take().map(u16::from_be_bytes)
    }
    fn u64(&mut self) -> io::Result<u64> {
        self.take().map(u64::from_be_bytes)
    }
    fn end(self) -> io::Result<()> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(invalid("frame too long"))
        }
    }
}

pub fn decode(tag: u8, payload: &[u8]) -> io::Result<Frame> {
    let mut fields = Payload(payload);
    let frame = match tag {
        tag::HELLO => {
            let version = fields.u16()?;
            let kind = match fields.take::<1>()? {
                [0] => Kind::Terminal,
                [1] => Kind::Pipes,
                _ => return Err(invalid("unknown session kind")),
            };
            let run = fields.take::<RUN_LENGTH>()?;
            if !run
                .iter()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(byte))
            {
                return Err(invalid("invalid run id"));
            }
            fields.end()?;
            Frame::Hello {
                version,
                kind,
                run: String::from_utf8(run.to_vec()).map_err(|_| invalid("run"))?,
            }
        }
        tag::ATTACHED => Frame::Attached {
            start: fields.u64()?,
            end: fields.u64()?,
            cols: fields.u16()?,
            rows: fields.u16()?,
            prelude: fields.0.to_vec(),
        },
        tag::OUTPUT => Frame::Output {
            offset: fields.u64()?,
            bytes: fields.0.to_vec(),
        },
        tag::STDERR => Frame::Stderr(payload.to_vec()),
        tag::EXIT => {
            let code = i32::from_be_bytes(fields.take()?);
            fields.end()?;
            Frame::Exit(code)
        }
        tag::ERROR => Frame::Error(String::from_utf8_lossy(payload).into_owned()),
        tag::ATTACH => {
            let frame = Frame::Attach {
                version: fields.u16()?,
                offset: fields.u64()?,
                cols: fields.u16()?,
                rows: fields.u16()?,
            };
            fields.end()?;
            frame
        }
        tag::INPUT => Frame::Input(payload.to_vec()),
        tag::RESIZE => {
            let frame = Frame::Resize {
                cols: fields.u16()?,
                rows: fields.u16()?,
            };
            fields.end()?;
            frame
        }
        tag::STOP => {
            fields.end()?;
            Frame::Stop
        }
        tag::CALL => Frame::Call(payload.to_vec()),
        tag::REPLY => Frame::Reply(payload.to_vec()),
        tag::SERVE => {
            fields.end()?;
            Frame::Serve
        }
        tag::REQUEST => Frame::Request {
            id: fields.u64()?,
            payload: fields.0.to_vec(),
        },
        tag::RESPONSE => Frame::Response {
            id: fields.u64()?,
            payload: fields.0.to_vec(),
        },
        _ => return Err(invalid("unknown frame")),
    };
    Ok(frame)
}

/// The next frame, or `None` when the stream ends between two frames.
pub fn read_frame(reader: &mut impl Read) -> io::Result<Option<Frame>> {
    let mut header = [0; 5];
    let mut read = 0;
    while read < header.len() {
        match reader.read(&mut header[read..]) {
            Ok(0) if read == 0 => return Ok(None),
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(count) => read += count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    let length = u32::from_be_bytes([header[1], header[2], header[3], header[4]]) as usize;
    let limit = match header[0] {
        tag::CALL | tag::REPLY | tag::REQUEST | tag::RESPONSE => MESSAGE_LIMIT,
        _ => PAYLOAD_LIMIT,
    };
    if length > limit {
        return Err(invalid("frame too large"));
    }
    let mut payload = vec![0; length];
    reader.read_exact(&mut payload)?;
    decode(header[0], &payload).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_frame_round_trips_through_a_stream() {
        let frames = [
            Frame::Hello {
                version: VERSION,
                kind: Kind::Pipes,
                run: "0123456789abcdef0123456789abcdef".into(),
            },
            Frame::Attached {
                start: 3,
                end: u64::MAX,
                cols: 80,
                rows: 24,
                prelude: b"\x1b[?1049h".to_vec(),
            },
            Frame::Output {
                offset: 1 << 40,
                bytes: vec![0, 1, 255],
            },
            Frame::Stderr(b"oops".to_vec()),
            Frame::Exit(-1),
            Frame::Error("refused".into()),
            Frame::Attach {
                version: VERSION,
                offset: 7,
                cols: 0,
                rows: 0,
            },
            Frame::Input(Vec::new()),
            Frame::Resize { cols: 1, rows: 2 },
            Frame::Stop,
            Frame::Call(b"{}".to_vec()),
            Frame::Reply(vec![b'x'; PAYLOAD_LIMIT + 1]),
            Frame::Serve,
            Frame::Request {
                id: u64::MAX,
                payload: b"{}".to_vec(),
            },
            Frame::Response {
                id: 0,
                payload: Vec::new(),
            },
        ];
        let stream: Vec<u8> = frames.iter().flat_map(encode).collect();
        let mut reader = stream.as_slice();
        for frame in &frames {
            assert_eq!(read_frame(&mut reader).unwrap().as_ref(), Some(frame));
        }
        assert_eq!(read_frame(&mut reader).unwrap(), None);
    }

    #[test]
    fn malformed_streams_are_rejected() {
        let cut = encode(&Frame::Exit(1));
        assert!(read_frame(&mut &cut[..3]).is_err());
        assert!(read_frame(&mut &cut[..7]).is_err());
        let mut long = encode(&Frame::Stop);
        long[4] = 1;
        long.push(0);
        assert!(read_frame(&mut long.as_slice()).is_err());
        let mut huge = vec![tag::INPUT];
        huge.extend((PAYLOAD_LIMIT as u32 + 1).to_be_bytes());
        assert!(read_frame(&mut huge.as_slice()).is_err());
        let mut huge = vec![tag::CALL];
        huge.extend((MESSAGE_LIMIT as u32 + 1).to_be_bytes());
        assert!(read_frame(&mut huge.as_slice()).is_err());
        let mut hello = encode(&Frame::Hello {
            version: 1,
            kind: Kind::Terminal,
            run: "0123456789abcdef0123456789abcdef".into(),
        });
        *hello.last_mut().unwrap() = b'G';
        assert!(read_frame(&mut hello.as_slice()).is_err());
        assert!(read_frame(&mut [0x7f, 0, 0, 0, 0].as_slice()).is_err());
    }
}
