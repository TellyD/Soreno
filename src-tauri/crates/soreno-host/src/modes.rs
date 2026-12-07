//! DEC modes that change how a terminal renders or reports input, tracked over the output a
//! replay no longer contains.

const PARAMS: usize = 64;

/// The alternate screen comes first: later modes are global.
const TRACKED: [(u16, bool); 7] = [
    (1049, false),
    (1, false),
    (7, true),
    (25, true),
    (66, false),
    (1004, false),
    (2004, false),
];

/// Every tracked mode back to its default, for a terminal a client leaves.
pub const RESET: &[u8] = b"\x1b[?1049l\x1b[?1l\x1b[?7h\x1b[?25h\x1b[?66l\x1b>\x1b[?1004l\
\x1b[?2004l\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1016l";

#[derive(Clone, Copy, PartialEq, Debug)]
enum Parse {
    Ground,
    Esc,
    Csi,
    Params,
    Bang,
    Private,
    Ignore,
    Str,
    StrEsc,
}

#[derive(Clone)]
pub struct Modes {
    parse: Parse,
    params: [u8; PARAMS],
    len: usize,
    overflow: bool,
    enabled: u8,
    /// Mouse protocol and encoding modes, or 0 for none and the default.
    mouse: u16,
    encoding: u16,
}

impl Default for Modes {
    fn default() -> Self {
        let mut modes = Modes {
            parse: Parse::Ground,
            params: [0; PARAMS],
            len: 0,
            overflow: false,
            enabled: 0,
            mouse: 0,
            encoding: 0,
        };
        modes.reset();
        modes
    }
}

impl Modes {
    fn reset(&mut self) {
        self.parse = Parse::Ground;
        self.len = 0;
        self.overflow = false;
        self.mouse = 0;
        self.encoding = 0;
        self.enabled = 0;
        for (index, &(_, initially)) in TRACKED.iter().enumerate() {
            if initially {
                self.enabled |= 1 << index;
            }
        }
    }

    fn set(&mut self, mode: u32, on: bool) {
        let mode = match mode {
            // The last protocol set wins; resetting any disables tracking.
            9 | 1000 | 1002 | 1003 => {
                self.mouse = if on { mode as u16 } else { 0 };
                return;
            }
            // xterm.js resets the encoding when either mode is reset.
            1006 | 1016 => {
                self.encoding = if on { mode as u16 } else { 0 };
                return;
            }
            47 | 1047 => 1049,
            mode => mode,
        };
        if let Some(index) = TRACKED
            .iter()
            .position(|&(tracked, _)| u32::from(tracked) == mode)
        {
            if on {
                self.enabled |= 1 << index;
            } else {
                self.enabled &= !(1 << index);
            }
        }
    }

    /// DECSTR resets the flags but keeps the screen and the mouse modes.
    fn soft_reset(&mut self) {
        for &(mode, initially) in &TRACKED[1..] {
            self.set(mode.into(), initially);
        }
    }

    fn apply(&mut self, on: bool) {
        if self.overflow {
            return;
        }
        let (mut value, mut sub) = (0u32, false);
        for index in 0..=self.len {
            match self.params.get(index).filter(|_| index < self.len) {
                None | Some(b';') => {
                    self.set(value, on);
                    (value, sub) = (0, false);
                }
                // xterm.js dispatches the primary value of 1002:1.
                Some(b':') => sub = true,
                Some(&digit) if !sub && value < 100_000 => {
                    value = value * 10 + u32::from(digit - b'0')
                }
                Some(_) => {}
            }
        }
    }

    /// Not inside a sequence.
    pub fn at_rest(&self) -> bool {
        self.parse == Parse::Ground
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        let mut index = 0;
        while index < bytes.len() {
            let byte = bytes[index];
            index += 1;
            // CAN and SUB abort any sequence.
            if byte == 0x18 || byte == 0x1a {
                self.parse = Parse::Ground;
                continue;
            }
            let digit = byte.is_ascii_digit() || byte == b';' || byte == b':';
            let finale = (0x40..=0x7e).contains(&byte);
            self.parse = match self.parse {
                Parse::Ground if byte == 0x1b => Parse::Esc,
                Parse::Ground => Parse::Ground,
                Parse::Esc => match byte {
                    b'[' => {
                        self.len = 0;
                        self.overflow = false;
                        Parse::Csi
                    }
                    b']' | b'P' | b'_' | b'^' | b'X' => Parse::Str,
                    b'c' => {
                        self.reset();
                        Parse::Ground
                    }
                    b'=' | b'>' => {
                        self.set(66, byte == b'=');
                        Parse::Ground
                    }
                    0x1b => Parse::Esc,
                    _ => Parse::Ground,
                },
                Parse::Csi if byte == b'?' => Parse::Private,
                Parse::Csi | Parse::Params if digit => Parse::Params,
                Parse::Csi | Parse::Params if byte == b'!' => Parse::Bang,
                Parse::Private if digit => {
                    if self.len < PARAMS {
                        self.params[self.len] = byte;
                        self.len += 1;
                    } else {
                        self.overflow = true;
                    }
                    Parse::Private
                }
                Parse::Private if byte == b'h' || byte == b'l' => {
                    self.apply(byte == b'h');
                    Parse::Ground
                }
                Parse::Bang if byte == b'p' => {
                    self.soft_reset();
                    Parse::Ground
                }
                Parse::Csi | Parse::Params | Parse::Private | Parse::Bang | Parse::Ignore => {
                    if byte == 0x1b {
                        Parse::Esc
                    } else if finale {
                        Parse::Ground
                    } else {
                        Parse::Ignore
                    }
                }
                Parse::Str => match byte {
                    0x07 => Parse::Ground,
                    0x1b => Parse::StrEsc,
                    _ => Parse::Str,
                },
                // ST ends the string; any other ESC starts a sequence.
                Parse::StrEsc if byte == b'\\' => Parse::Ground,
                Parse::StrEsc => {
                    index -= 1;
                    Parse::Esc
                }
            };
        }
    }

    /// The sequence restoring every mode that differs from its default.
    pub fn sequence(&self) -> Vec<u8> {
        let mut out = Vec::new();
        let mut add = |mode: u16, on: bool| {
            out.extend(format!("\x1b[?{mode}{}", if on { 'h' } else { 'l' }).as_bytes())
        };
        for (index, &(mode, initially)) in TRACKED.iter().enumerate() {
            let on = self.enabled & (1 << index) != 0;
            if on != initially {
                add(mode, on);
            }
        }
        if self.mouse != 0 {
            add(self.mouse, true);
        }
        if self.encoding != 0 {
            add(self.encoding, true);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn after(stream: &[u8]) -> Vec<u8> {
        let mut modes = Modes::default();
        for byte in stream {
            modes.feed(std::slice::from_ref(byte));
        }
        modes.sequence()
    }

    #[test]
    fn restores_only_modes_that_differ_from_their_defaults() {
        let cases: &[(&[u8], &[u8])] = &[
            (b"", b""),
            (b"\x1b[?25l\x1b[?25h\x1b[?7h", b""),
            (
                b"\x1b[?1047h\x1b[?25;2004h\x1b[?7l\x1b=",
                b"\x1b[?1049h\x1b[?7l\x1b[?66h\x1b[?2004h",
            ),
            (b"\x1b[?47h\x1b[?1049l\x1b[?1h", b"\x1b[?1h"),
            // The last mouse protocol wins, resetting any disables it; 1002:1 dispatches 1002.
            (
                b"\x1b[?1000h\x1b[?1002:1h\x1b[?1006h",
                b"\x1b[?1002h\x1b[?1006h",
            ),
            (b"\x1b[?1003h\x1b[?9l\x1b[?1016h\x1b[?1006l\x1b[?1015h", b""),
            // DECSTR keeps the screen and the mouse; RIS resets everything.
            (
                b"\x1b[?1049h\x1b[?1000h\x1b[?2004h\x1b[?25l\x1b[!p",
                b"\x1b[?1049h\x1b[?1000h",
            ),
            (b"\x1b[?1049h\x1b[?1000h\x1b>\x1b=\x1bc", b""),
            // Strings hide their text until BEL or ST; another ESC starts a sequence.
            (
                b"\x1b]0;[?2004h\x07\x1bPq[?2004h\x1b\\\x1b[?1h",
                b"\x1b[?1h",
            ),
            (b"\x1b]0;title\x1b[?2004h", b"\x1b[?2004h"),
            // CAN and SUB abort a sequence; other CSIs do not touch the modes.
            (b"\x1b[?20\x1804h\x1b[?1\x1a049h", b""),
            (b"\x1b[2004h\x1b[>1h\x1b[1;?2004h", b""),
        ];
        for (stream, expected) in cases {
            assert_eq!(
                after(stream),
                *expected,
                "{}",
                String::from_utf8_lossy(stream)
            );
        }
    }

    #[test]
    fn overlong_parameter_list_is_ignored() {
        let mut stream = b"\x1b[?".to_vec();
        stream.extend(std::iter::repeat_n(b'1', PARAMS + 1));
        stream.extend(b"h\x1b[?2004h");
        assert_eq!(after(&stream), b"\x1b[?2004h");
    }
}
