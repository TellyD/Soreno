//! A terminal program's output in memory, at absolute offsets, with the state a replay needs
//! from the bytes it no longer retains.
use crate::{keyframes::KeyframeScan, modes::Modes, status::RootRecord};
use std::collections::VecDeque;

pub struct Terminal {
    bytes: VecDeque<u8>,
    end: u64,
    buffer_limit: u64,
    keyframe_limit: u64,
    /// Start of the latest retained full redraw; bytes before it may be evicted.
    keyframe: Option<u64>,
    scan: KeyframeScan,
    /// Modes in effect just before the oldest retained byte.
    modes: Modes,
    root: RootRecord,
}

impl Terminal {
    pub fn new(buffer_limit: usize, keyframe_limit: usize) -> Self {
        Terminal {
            bytes: VecDeque::new(),
            end: 0,
            buffer_limit: buffer_limit as u64,
            keyframe_limit: keyframe_limit as u64,
            keyframe: None,
            scan: KeyframeScan::default(),
            modes: Modes::default(),
            root: RootRecord::default(),
        }
    }

    pub fn start(&self) -> u64 {
        self.end - self.bytes.len() as u64
    }

    pub fn end(&self) -> u64 {
        self.end
    }

    pub fn activity(&self) -> Option<&'static str> {
        self.root.activity()
    }

    pub fn take_query(&mut self) -> bool {
        self.root.take_query()
    }

    /// Same retention as Soreno's `Output::extend`.
    pub fn append(&mut self, bytes: &[u8]) {
        let offset = self.end;
        self.end += bytes.len() as u64;
        self.bytes.extend(bytes);
        self.root.feed(bytes, offset);
        if let Some(keyframe) = self.scan.scan(bytes, offset) {
            self.keyframe = Some(keyframe);
        }
        let start = self.start();
        let mut keep = self.end.saturating_sub(self.buffer_limit);
        if let Some(keyframe) = self.keyframe {
            if keyframe < start || self.end - keyframe > self.keyframe_limit {
                self.keyframe = None;
            } else {
                keep = keep.min(keyframe);
            }
        }
        let mut evicted = keep.saturating_sub(start) as usize;
        let (first, second) = self.bytes.as_slices();
        let split = evicted.min(first.len());
        self.modes.feed(&first[..split]);
        self.modes.feed(&second[..evicted - split]);
        // A replay starts after a whole sequence, which the modes then include.
        // shortcut: an unterminated string (image, clipboard) empties the replay until it ends,
        // keep it from its start if such strings stream through sessions.
        while !self.modes.at_rest() && evicted < self.bytes.len() {
            self.modes.feed(&[self.bytes[evicted]]);
            evicted += 1;
        }
        self.bytes.drain(..evicted);
        if self.bytes.len() as u64 <= self.buffer_limit
            && self.bytes.capacity() as u64 > 2 * self.buffer_limit
        {
            self.bytes.shrink_to(self.buffer_limit as usize);
        }
    }

    /// Up to `limit` bytes from `offset`, or `None` once they are evicted.
    pub fn read(&self, offset: u64, limit: usize) -> Option<Vec<u8>> {
        let from = offset.checked_sub(self.start())? as usize;
        let to = self.bytes.len().min(from.saturating_add(limit));
        Some(self.bytes.range(from.min(to)..to).copied().collect())
    }

    /// Where a client asking for `offset` starts, and the prelude restoring what precedes it.
    pub fn attach(&self, offset: u64) -> (u64, Vec<u8>) {
        let start = offset.max(self.start()).min(self.end);
        if start != self.start() {
            return (start, Vec::new());
        }
        let mut prelude = self.modes.sequence();
        if let Some((_, record)) = self.root.get().filter(|&(at, _)| at < start) {
            prelude.extend(record);
        }
        (start, prelude)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REDRAW: &[u8] = b"\x1b[?2026h\x1b[2J\x1b[3J";

    #[test]
    fn retains_the_buffer_limit_or_back_to_a_recent_keyframe() {
        let mut journal = Terminal::new(8, 32);
        journal.append(b"0123456789");
        assert_eq!((journal.start(), journal.end()), (2, 10));
        journal.append(REDRAW);
        let keyframe = 10;
        journal.append(&[b'x'; 10]);
        assert_eq!(journal.start(), keyframe);
        assert_eq!(journal.read(keyframe, REDRAW.len()).unwrap(), REDRAW);
        // Once the keyframe is older than the keyframe limit, only the buffer limit holds.
        journal.append(&[b'y'; 20]);
        assert_eq!(journal.start(), journal.end() - 8);
        journal.append(b"z");
        assert_eq!(journal.start(), journal.end() - 8);
    }

    #[test]
    fn eviction_ends_after_a_whole_sequence() {
        let mut journal = Terminal::new(8, 8);
        journal.append(b"0123\x1b[?25lxyzw");
        assert_eq!(journal.attach(0), (10, b"\x1b[?25l".to_vec()));
        assert_eq!(journal.read(10, 8).unwrap(), b"xyzw");
    }

    #[test]
    fn reads_stop_at_the_end_and_fail_once_evicted() {
        let mut journal = Terminal::new(4, 4);
        journal.append(b"abcdef");
        assert_eq!(journal.read(2, 3).unwrap(), b"cde");
        assert_eq!(journal.read(5, 3).unwrap(), b"f");
        assert_eq!(journal.read(6, 3).unwrap(), b"");
        assert_eq!(journal.read(1, 3), None);
    }

    #[test]
    fn prelude_restores_evicted_modes_and_root_record_only_for_the_retained_start() {
        let mut journal = Terminal::new(8, 8);
        journal.append(b"\x1b[?1049h\x1b]7501;state=working\x07");
        journal.append(b"\x1b[?2004h");
        journal.append(b"abcdefgh");
        assert_eq!(journal.start(), journal.end() - 8);
        let start = journal.start();
        let mut expected = b"\x1b[?1049h\x1b[?2004h".to_vec();
        expected.extend(b"\x1b]7501;state=working\x07");
        assert_eq!(journal.attach(0), (start, expected));
        // A client resuming later already has them.
        assert_eq!(journal.attach(start + 2), (start + 2, Vec::new()));
        assert_eq!(journal.attach(u64::MAX), (journal.end(), Vec::new()));
        // A record still retained is replayed with the output, not in the prelude.
        let mut journal = Terminal::new(64, 64);
        journal.append(b"\x1b[?1049h\x1b]7501;state=idle\x07");
        assert_eq!(journal.attach(0), (0, Vec::new()));
    }

    #[test]
    fn fresh_journal_has_no_prelude() {
        let mut journal = Terminal::new(8, 8);
        assert_eq!(journal.attach(5), (0, Vec::new()));
        journal.append(b"\x1b[?25l");
        assert_eq!(journal.attach(0), (0, Vec::new()));
    }
}
