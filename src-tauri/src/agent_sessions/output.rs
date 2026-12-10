use super::{
    conversations, grid::GridWaker, host_client, program_status, remote_legacy::HistoryFraming,
    AgentSessionStatus, Runtime, BUFFER_LIMIT, KEYFRAME_LIMIT,
};
use program_status::ProgramState;
use std::{
    collections::VecDeque,
    io::Read,
    sync::{mpsc::Sender, Arc},
    thread,
    time::{Duration, Instant},
};

/// A query left unread longer was likely given up on: a late reply would reach the program as input.
const LATE_REPLY_WINDOW: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(super) struct Output {
    pub(super) bytes: VecDeque<u8>,
    pub(super) end: u64,
    pub(super) exited: bool,
    pub(super) exit_code: Option<u32>,
    /// The user typed into the program since their last Enter: a message line would join it.
    pub(super) draft: bool,
    /// End of the output replayed from before this client attached.
    pub(super) restored_end: u64,
    /// Attached to an SSH run that was already going.
    pub(super) reattached: bool,
    /// Root record of the Program Status Protocol, once the program reports one.
    pub(super) program_state: Option<ProgramState>,
    /// The `msg` of a `blocked` or `error` root state.
    pub(super) program_message: Option<String>,
    /// The program has reported a root state: a CLI too old for the protocol never does.
    pub(super) reports_program_status: bool,
    /// Start of the latest retained full redraw; bytes before it may be evicted.
    pub(super) keyframe: Option<u64>,
    pub(super) keyframe_scan: soreno_host::keyframes::KeyframeScan,
    pub(super) grid_waker: Option<GridWaker>,
    /// PTY resizes the grid engine has not taken yet: `(offset, cols, rows)`, bytes before
    /// the offset were drawn for the old size.
    pub(super) grid_resizes: VecDeque<(u64, u16, u16)>,
    /// Replies of successive grid engines, written in order by one thread: `(generation, bytes)`.
    pub(super) grid_replies: Option<Sender<(u64, Vec<u8>)>>,
    /// Incremented by each grid subscription and unsubscription.
    pub(super) grid_generation: u64,
    /// End of the output a grid engine has taken to parse: its queries were handled once.
    pub(super) grid_claimed: u64,
    /// Arrival of the oldest output no grid engine has taken yet.
    pub(super) grid_unclaimed_since: Option<Instant>,
    /// Last directory the shell reported (OSC 7) or Soreno read from its process.
    pub(super) directory: Option<String>,
    /// End and directory of the terminal history last saved for the next start.
    pub(super) saved_history: Option<(u64, Option<String>)>,
}
impl Output {
    pub(super) fn append(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.extend(bytes);
        self.publish();
    }
    pub(super) fn append_history(&mut self, bytes: &[u8]) {
        self.extend(bytes);
        self.restored_end = self.end;
        self.publish();
    }
    fn extend(&mut self, bytes: &[u8]) {
        let offset = self.end;
        self.end += bytes.len() as u64;
        self.bytes.extend(bytes);
        self.grid_unclaimed_since.get_or_insert_with(Instant::now);
        if let Some(keyframe) = self.keyframe_scan.scan(bytes, offset) {
            self.keyframe = Some(keyframe);
        }
        let base = self.end - self.bytes.len() as u64;
        // shortcut: bytes evicted before the keyframe take the modes they set (bracketed paste, mouse) from grids subscribed later; carry them like soreno-host's prelude if reported.
        let mut keep = self.end.saturating_sub(BUFFER_LIMIT as u64);
        if let Some(keyframe) = self.keyframe {
            if keyframe < base || self.end - keyframe > KEYFRAME_LIMIT as u64 {
                self.keyframe = None;
            } else {
                keep = keep.min(keyframe);
            }
        }
        self.bytes.drain(..keep.saturating_sub(base) as usize);
        if self.bytes.len() <= BUFFER_LIMIT && self.bytes.capacity() > 2 * BUFFER_LIMIT {
            self.bytes.shrink_to(BUFFER_LIMIT);
        }
    }
    /// Queues a PTY resize at the current end for the subscribed grid engine.
    pub(super) fn resize_grid(&mut self, cols: u16, rows: u16) {
        if let Some(waker) = &self.grid_waker {
            self.grid_resizes.push_back((self.end, cols, rows));
            waker.wake();
        }
    }
    pub(super) fn claim_for_grid(&mut self, end: u64) {
        self.grid_claimed = self.grid_claimed.max(end);
        if self.grid_claimed == self.end {
            self.grid_unclaimed_since = None;
        }
    }
    /// Where a new grid engine starts answering queries: output emitted before any engine
    /// subscribed, such as a CLI's startup queries, still gets its replies.
    pub(super) fn grid_live_from(&self) -> u64 {
        if self
            .grid_unclaimed_since
            .is_some_and(|since| since.elapsed() > LATE_REPLY_WINDOW)
        {
            self.end
        } else {
            self.grid_claimed
        }
    }
    /// The program status comes first. Without it, the Pi/OMP extension still reports the
    /// activity, but Claude Code and Codex hooks miss interrupted turns and answered prompts.
    /// Any other program has only its program status.
    pub(super) fn report_activity(
        &self,
        provider: Option<conversations::Provider>,
        reported: &conversations::Activity,
        status: &mut AgentSessionStatus,
    ) {
        let hooks = provider.is_some_and(conversations::Provider::uses_hooks);
        // The Pi/OMP extension also reports its question tools.
        let extension_awaiting = !hooks && reported.awaiting;
        (status.working, status.awaiting) = match self.program_state {
            Some(ProgramState::Idle) => (Some(false), extension_awaiting),
            Some(ProgramState::Working) => (Some(true), extension_awaiting),
            Some(ProgramState::Blocked(_)) => (Some(true), true),
            Some(ProgramState::Done | ProgramState::Error) if provider.is_some() => {
                (reported.working, extension_awaiting)
            }
            Some(ProgramState::Done | ProgramState::Error) => (Some(false), false),
            None if hooks => (None, false),
            None => (reported.working, reported.awaiting),
        };
        let message = self
            .program_message
            .as_deref()
            .and_then(super::message_preview);
        match self.program_state {
            Some(ProgramState::Blocked(kind)) => {
                status.awaiting_kind = kind.map(Into::into);
                status.awaiting_message = message;
            }
            Some(ProgramState::Error) => {
                status.turn_end = Some("failed".into());
                status.failure_message = message;
            }
            // Codex ends its turns with `idle`; the other agents go `idle` without `done` when interrupted.
            Some(ProgramState::Idle)
                if provider.is_some_and(|provider| provider != conversations::Provider::Codex) =>
            {
                status.turn_end = Some("interrupted".into());
            }
            _ => {}
        }
        status.outdated_cli = hooks && !self.reports_program_status && reported.working.is_some();
    }
    pub(super) fn status(&self, session_id: &str) -> AgentSessionStatus {
        AgentSessionStatus {
            session_id: session_id.into(),
            state: if self.exited { "exited" } else { "running" }.into(),
            exit_code: self.exit_code,
            working: None,
            awaiting: false,
            conversation: None,
            resume: "unsupported".into(),
            conversation_error: None,
            last_message: None,
            missing_executable: false,
            reattached: self.reattached,
            outdated_cli: false,
            awaiting_message: None,
            awaiting_kind: None,
            turn_end: None,
            failure_message: None,
            model: None,
        }
    }
    pub(super) fn publish(&self) {
        if let Some(waker) = &self.grid_waker {
            waker.wake();
        }
    }
}
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Segment {
    Live(Vec<u8>),
    /// Output produced before this client attached, already seen by nobody or a previous client.
    History(Vec<u8>),
}

/// Turns program output into terminal output: replayed history apart, then private metadata
/// frames; program status reports pass through to the terminal.
pub(super) struct OutputPipeline {
    /// Frames the replay of a legacy dtach run.
    pub(super) history: Option<HistoryFraming>,
    pub(super) metadata: Option<conversations::RemoteMetadataParser>,
    pub(super) program_status: program_status::ProgramStatusScan,
    /// An interactive shell, which outlives the programs it runs.
    pub(super) shell: bool,
}
impl OutputPipeline {
    pub(super) fn push(&mut self, bytes: &[u8], runtime: &Arc<Runtime>) {
        let segments = match self.history.as_mut() {
            Some(history) => history.push(bytes),
            None => vec![Segment::Live(bytes.to_vec())],
        };
        self.deliver(segments, runtime);
    }
    pub(super) fn finish(&mut self, runtime: &Arc<Runtime>) {
        let segments = self
            .history
            .as_mut()
            .map(HistoryFraming::finish)
            .unwrap_or_default();
        self.deliver(segments, runtime);
        let rest = self
            .metadata
            .as_mut()
            .map(conversations::RemoteMetadataParser::finish)
            .unwrap_or_default();
        if let Ok(mut output) = runtime.output.lock() {
            output.append(&rest);
        }
    }
    pub(super) fn deliver(&mut self, segments: Vec<Segment>, runtime: &Arc<Runtime>) {
        // Metadata frames update files: parse before taking the output lock.
        let segments: Vec<Segment> = segments
            .into_iter()
            .map(|segment| match (segment, self.metadata.as_mut()) {
                (Segment::Live(bytes), Some(metadata)) => Segment::Live(metadata.push(&bytes)),
                (Segment::History(bytes), Some(metadata)) => {
                    Segment::History(metadata.push_history(&bytes))
                }
                (segment, None) => segment,
            })
            .collect();
        let Ok(mut output) = runtime.output.lock() else {
            return;
        };
        for segment in segments {
            let (Segment::Live(bytes) | Segment::History(bytes)) = &segment;
            for event in self.program_status.scan(bytes) {
                match event {
                    program_status::Event::Root(state, message) => {
                        output.reports_program_status |= state.is_some();
                        output.program_state = state;
                        output.program_message = message;
                    }
                    // The spec ends `working` and `blocked` at a new shell prompt.
                    program_status::Event::Prompt
                        if self.shell
                            && matches!(
                                output.program_state,
                                Some(ProgramState::Working | ProgramState::Blocked(_))
                            ) =>
                    {
                        output.program_state = None;
                        output.program_message = None;
                    }
                    program_status::Event::Prompt => {}
                    program_status::Event::Directory(directory) => {
                        output.directory = Some(directory)
                    }
                    // A replayed query was answered when it was live. Replying before the output
                    // reaches a grid engine puts this reply ahead of a following `CSI c`.
                    program_status::Event::Query if matches!(segment, Segment::Live(_)) => {
                        // shortcut: this reply advances the generation watermark, so a reply a
                        // superseded engine has not queued yet is dropped; separate the pipeline's
                        // replies from engine generations if startup queries go unanswered.
                        if let Ok(replies) = runtime.grid_replies(&mut output) {
                            let _ = replies
                                .send((output.grid_generation, program_status::QUERY_REPLY.into()));
                        }
                    }
                    program_status::Event::Query => {}
                }
            }
            match segment {
                Segment::Live(bytes) => output.append(&bytes),
                Segment::History(bytes) => output.append_history(&bytes),
            }
        }
    }
}
pub(super) fn read_pty(
    mut reader: Box<dyn Read + Send>,
    pipeline: &mut OutputPipeline,
    runtime: &Arc<Runtime>,
) {
    let mut chunk = [0; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => {
                pipeline.finish(runtime);
                break;
            }
            Ok(count) => pipeline.push(&chunk[..count], runtime),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => {
                pipeline.finish(runtime);
                if let Ok(mut output) = runtime.output.lock() {
                    if !output.exited {
                        output.append(format!("\r\n[Erreur terminal : {error}]\r\n").as_bytes());
                    }
                }
                break;
            }
        }
    }
}
/// A replay the host cut short without a full frame has lost the screen's start; only a
/// redraw restores it (dtach's `-r winch` did this).
pub(super) fn repaints_after_replay(spawned: bool, start: u64, keyframe: Option<u64>) -> bool {
    !spawned && start > 0 && keyframe.is_none()
}
/// Joins the run, then turns its frames into output: what precedes the attach is history.
pub(super) fn read_host(
    mut stream: std::process::ChildStdout,
    mut errors: std::process::ChildStderr,
    input: &Arc<host_client::HostInput>,
    size: (u16, u16),
    spawned: bool,
    pipeline: &mut OutputPipeline,
    runtime: &Arc<Runtime>,
) {
    use soreno_host::protocol::Frame;
    // ssh's own messages: kept for a failed attach, shown as the terminal used to. Read off a
    // channel with a deadline: a ProxyCommand descendant outliving ssh can keep stderr open.
    let (ssh_errors, received) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let mut text = Vec::new();
        let _ = (&mut errors).take(64 * 1024).read_to_end(&mut text);
        let _ = ssh_errors.send(text);
    });
    let ssh_errors = |wait: u64| {
        received
            .recv_timeout(Duration::from_secs(wait))
            .unwrap_or_default()
    };
    let show = |text: &str| {
        if let Ok(mut output) = runtime.output.lock() {
            output.append(format!("\r\n[{text}]\r\n").as_bytes());
        }
    };
    let attached = match host_client::handshake(input, &mut stream, Some(size), |_| 0) {
        // Startup queries and reports may come before the attach: no earlier client saw them.
        Ok(Some(attached)) if spawned => host_client::Attached {
            end: attached.start,
            ..attached
        },
        Ok(Some(attached)) => attached,
        // The host waits for an attach that will not come: closing its input ends ssh.
        Err(error) => {
            input.close();
            show(&error);
            return;
        }
        Ok(None) => {
            show(&crate::ssh::failure_message(&ssh_errors(5)));
            return;
        }
    };
    // shortcut: the replay is drawn at the size `Attached` reports, not applied to the grid, so a
    // replay drawn at another width shows at the new one until the program redraws; replay at that
    // size then resize at the boundary if shifted screens are reported.
    pipeline.deliver(vec![Segment::History(attached.prelude)], runtime);
    let mut replaying = true;
    let mut replayed = |at: u64| {
        if !replaying || at < attached.end {
            return;
        }
        replaying = false;
        let keyframe = runtime
            .output
            .lock()
            .ok()
            .and_then(|output| output.keyframe);
        if repaints_after_replay(spawned, attached.start, keyframe) {
            Arc::clone(runtime).repaint();
        }
    };
    replayed(attached.start);
    loop {
        match host_client::read(&mut stream) {
            Ok(Some(Frame::Output { offset, bytes })) => {
                let history = attached.end.saturating_sub(offset).min(bytes.len() as u64) as usize;
                let (old, new) = bytes.split_at(history);
                let segments = [Segment::History(old.to_vec()), Segment::Live(new.to_vec())]
                    .into_iter()
                    .filter(|segment| !matches!(segment, Segment::History(b) | Segment::Live(b) if b.is_empty()))
                    .collect();
                pipeline.deliver(segments, runtime);
                replayed(offset.saturating_add(bytes.len() as u64));
            }
            Ok(Some(Frame::Exit(code))) => {
                if let Ok(mut output) = runtime.output.lock() {
                    output.exit_code = Some(code as u32);
                }
            }
            Ok(Some(Frame::Error(message))) => show(&message),
            Ok(Some(Frame::Request { id, payload })) => input.respond(id, payload),
            Ok(Some(_)) => {}
            Ok(None) => break,
            Err(error) => {
                show(&error);
                break;
            }
        }
    }
    pipeline.finish(runtime);
    let ssh = ssh_errors(1);
    let ssh = String::from_utf8_lossy(&ssh);
    let ssh = ssh.trim();
    if !ssh.is_empty() {
        show(ssh);
    }
}
