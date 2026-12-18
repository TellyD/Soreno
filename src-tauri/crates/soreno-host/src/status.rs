//! The last root record of the Program Status Protocol (OSC 7501) the program reported, kept
//! whole so a replay that starts after it can still restore the program's state.

const ESC: u8 = 0x1b;
const PREFIX: &[u8] = b"\x1b]7501;";
/// OSC 133 `A`, a new shell prompt, which ends `working` and `blocked` like in Soreno, and `done`'s activity.
const PROMPT: &[u8] = b"\x1b]133;A";
/// `ESC ]` through `ESC \`.
const LIMIT: usize = 4096;

#[derive(Clone, Copy, Default)]
enum Scan {
    #[default]
    Ground,
    Escape,
    Osc,
    OscEscape,
}

#[derive(Default)]
pub struct RootRecord {
    scan: Scan,
    /// Offset of the last ESC, where an OSC it opens starts.
    escape: u64,
    start: u64,
    /// The OSC so far, while it may still be a root record.
    sequence: Vec<u8>,
    record: Option<(u64, Vec<u8>)>,
    /// `working`, `blocked` or `done` (for `done` and `error`) when the record says so.
    busy: Option<&'static str>,
    /// A root record came: a program that never reports has no activity rather than `idle`.
    reported: bool,
    /// A feature query not taken yet.
    query: bool,
}

impl RootRecord {
    /// Offset and bytes of the last root record.
    pub fn get(&self) -> Option<(u64, &[u8])> {
        self.record
            .as_ref()
            .map(|(offset, bytes)| (*offset, bytes.as_slice()))
    }

    pub fn activity(&self) -> Option<&'static str> {
        self.reported.then(|| self.busy.unwrap_or("idle"))
    }

    pub fn take_query(&mut self) -> bool {
        std::mem::take(&mut self.query)
    }

    pub fn feed(&mut self, bytes: &[u8], offset: u64) {
        for (index, &byte) in bytes.iter().enumerate() {
            let at = offset + index as u64;
            self.scan = match (self.scan, byte) {
                (Scan::Osc, 0x07) | (Scan::OscEscape, b'\\') => {
                    self.push(byte);
                    self.finish();
                    Scan::Ground
                }
                (Scan::Osc, ESC) => {
                    self.push(byte);
                    self.escape = at;
                    Scan::OscEscape
                }
                // CAN and SUB abort the sequence.
                (Scan::Osc, 0x18 | 0x1a) => Scan::Ground,
                (Scan::Osc, _) => {
                    self.push(byte);
                    Scan::Osc
                }
                (Scan::Escape | Scan::OscEscape, b']') => {
                    self.start = self.escape;
                    self.sequence.clear();
                    self.sequence.extend(b"\x1b]");
                    Scan::Osc
                }
                // RIS removes every record.
                (Scan::Escape | Scan::OscEscape, b'c') => {
                    self.record = None;
                    self.busy = None;
                    Scan::Ground
                }
                (_, ESC) => {
                    self.escape = at;
                    Scan::Escape
                }
                _ => Scan::Ground,
            };
        }
    }

    fn push(&mut self, byte: u8) {
        let length = self.sequence.len();
        let fits = |prefix: &[u8]| prefix[..length] == self.sequence[..] && prefix[length] == byte;
        if length < PREFIX.len() && !fits(PREFIX) && !fits(PROMPT) {
            self.sequence.clear();
        } else if length > 0 && length <= LIMIT {
            self.sequence.push(byte);
        }
    }

    fn finish(&mut self) {
        let sequence = std::mem::take(&mut self.sequence);
        if sequence.len() > LIMIT {
            return;
        }
        if sequence.starts_with(PROMPT) {
            // Soreno keeps a `done` record past a prompt, so only its activity ends.
            if matches!(self.busy, Some("working" | "blocked")) {
                self.record = None;
            }
            self.busy = None;
            return;
        }
        if !sequence.starts_with(PREFIX) {
            return;
        }
        let terminator = if sequence.ends_with(b"\x07") { 1 } else { 2 };
        let pairs = &sequence[PREFIX.len()..sequence.len() - terminator];
        let (mut child, mut busy) = (false, None);
        for pair in pairs.split(|&byte| byte == b':') {
            let Some(split) = pair.iter().position(|&byte| byte == b'=') else {
                continue;
            };
            match pair[..split].trim_ascii() {
                b"id" => child = true,
                b"state" => {
                    busy = match pair[split + 1..].trim_ascii() {
                        b"working" => Some("working"),
                        b"blocked" => Some("blocked"),
                        // Claude Code reports `done` while its background agents still run.
                        b"done" | b"error" => Some("done"),
                        _ => None,
                    }
                }
                _ => {}
            }
        }
        // The feature query, and child records, never address the root.
        // shortcut: a root report without a known state replaces the last valid one the app would keep; validate it like the app if a program sends one.
        if pairs == b"?" {
            self.query = true;
        } else if !child {
            self.record = Some((self.start, sequence));
            self.busy = busy;
            self.reported = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fed(stream: &[u8], piece: usize) -> RootRecord {
        let mut root = RootRecord::default();
        for (index, chunk) in stream.chunks(piece).enumerate() {
            root.feed(chunk, (index * piece) as u64);
        }
        root
    }

    fn last(stream: &[u8], piece: usize) -> Option<(u64, Vec<u8>)> {
        fed(stream, piece)
            .get()
            .map(|(offset, bytes)| (offset, bytes.to_vec()))
    }

    #[test]
    fn activity_follows_the_root_state_until_a_prompt_or_ris() {
        for (stream, expected) in [
            (&b""[..], None),
            (
                b"\x1b]7501;?\x07\x1b]7501;state=done:id=task\x07\x1b]133;A\x07",
                None,
            ),
            (b"\x1b]7501;state=working\x07", Some("working")),
            (
                b"\x1b]7501;state=blocked:kind=question\x1b\\",
                Some("blocked"),
            ),
            (
                b"\x1b]7501;state=working\x07\x1b]7501;state=idle\x07",
                Some("idle"),
            ),
            (
                b"\x1b]7501;state=working\x07\x1b]7501;state=done:id=task\x07",
                Some("working"),
            ),
            (b"\x1b]7501;state=blocked\x07\x1b]133;A\x07", Some("idle")),
            (b"\x1b]7501;state=done\x07", Some("done")),
            (b"\x1b]7501;state=error:msg=x\x07", Some("done")),
            (b"\x1b]7501;state=done\x07\x1b]133;A\x07", Some("idle")),
            (b"\x1b]7501;state=done\x07\x1bc", Some("idle")),
            (
                b"\x1b]7501;state=working\x07\x1b]133;B\x07",
                Some("working"),
            ),
            (b"\x1b]7501;state=working\x07\x1bc", Some("idle")),
            (
                b"\x1b]7501;state=working\x07\x1bc\x1b]7501;state=blocked\x07",
                Some("blocked"),
            ),
        ] {
            for piece in [1, 4, stream.len().max(1)] {
                assert_eq!(
                    fed(stream, piece).activity(),
                    expected,
                    "{} piece {piece}",
                    String::from_utf8_lossy(stream)
                );
            }
        }
    }

    #[test]
    fn a_feature_query_is_taken_once() {
        let mut root = fed(b"\x1b]7501;?\x1b\\", 2);
        assert!(root.take_query());
        assert!(!root.take_query());
        assert!(!fed(b"\x1b]7501;state=working\x07", 1).take_query());
    }

    #[test]
    fn keeps_the_last_root_record_with_its_offset() {
        let stream = b"ab\x1b]7501;state=working\x1b\\\x1b]0;t\x07\x1b]7501;state=idle\x07\
            \x1b]7501;?\x07\x1b]7501;state=done:id=task\x07\x1b]7501; id =x\x07z";
        for piece in [1, 3, stream.len()] {
            assert_eq!(
                last(stream, piece),
                Some((30, b"\x1b]7501;state=idle\x07".to_vec())),
                "piece {piece}"
            );
        }
        assert_eq!(
            last(b"\x1b]7501;state=working\x1b\\", 1),
            Some((0, b"\x1b]7501;state=working\x1b\\".to_vec()))
        );
    }

    #[test]
    fn prompt_ends_only_a_working_or_blocked_record() {
        for (stream, expected) in [
            (&b"\x1b]7501;state=working\x07\x1b]133;A;cl=m\x07"[..], None),
            (
                b"\x1b]7501;state=blocked:kind=question\x1b\\\x1b]133;A\x07",
                None,
            ),
            (
                b"\x1b]7501;state=idle\x07\x1b]133;A\x07",
                Some((0, b"\x1b]7501;state=idle\x07".to_vec())),
            ),
            (
                b"\x1b]7501;state=working\x07\x1b]133;B\x07",
                Some((0, b"\x1b]7501;state=working\x07".to_vec())),
            ),
        ] {
            for piece in [1, 5, stream.len()] {
                assert_eq!(last(stream, piece), expected, "piece {piece}");
            }
        }
    }

    #[test]
    fn ris_clears_and_broken_records_do_not_count() {
        let cases: &[&[u8]] = &[
            b"\x1b]7501;state=idle\x07\x1bc",
            b"\x1b]7501;state=idle\x18\x07",
            b"\x1b]75011;state=idle\x07",
            b"\x1b]7501;state=idle",
        ];
        for stream in cases {
            assert_eq!(last(stream, 1), None, "{}", String::from_utf8_lossy(stream));
        }
        let fits = format!("\x1b]7501;msg={}\x07", "A".repeat(LIMIT - 12));
        assert_eq!(fits.len(), LIMIT);
        assert!(last(fits.as_bytes(), 7).is_some());
        let oversized = format!("\x1b]7501;msg={}\x07", "A".repeat(LIMIT - 11));
        assert_eq!(last(oversized.as_bytes(), 7), None);
        // An OSC interrupted by another starts over at its ESC.
        assert_eq!(
            last(b"\x1b]0;x\x1b]7501;state=idle\x07", 1),
            Some((5, b"\x1b]7501;state=idle\x07".to_vec()))
        );
    }
}
