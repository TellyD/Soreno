use super::{
    process_io::{drain_pipe, spawn_io, stop_io, Captured, IoThread},
    read_timeout_error, GitError, GitOutput, ProcessOwner,
};
use crate::agent_sessions::AgentProject;
#[cfg(test)]
use std::sync::mpsc::TryRecvError;
use std::{
    cell::Cell,
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
        mpsc::{self, RecvTimeoutError, SyncSender, TrySendError},
        Arc, Condvar, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

#[path = "wsl_read/admission.rs"]
mod admission;

#[path = "wsl_read/display_scope.rs"]
mod display_scope;

#[path = "wsl_read/protocol.rs"]
mod protocol;

#[path = "wsl_read/relay_spec.rs"]
mod relay_spec;

#[path = "wsl_read/relay.rs"]
mod relay;

use admission::{Admission, AdmissionPermit};
use display_scope::{with_display_scope, PoolPolicy, ScopeKey, DISPLAY_SCOPE, POOL_POLICY};
use protocol::{decode_capture, forward_responses, WireRequest, WireResponse};
#[cfg(test)]
use protocol::{read_response_frame, RESPONSE_FRAME_LIMIT};
#[cfg(test)]
use relay::{
    python_missing, transmit_job_before, wire_timeout_ms, write_writer_message, JobTransmission,
    WriterMessage,
};
use relay::{Relay, RelayResult, StartError};
use relay_spec::{relay_spec, RelaySpec};

const DISPLAY_BUDGET: Duration = Duration::from_secs(30);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_TIMEOUT: Duration = Duration::from_secs(2);
const POLL_INTERVAL: Duration = Duration::from_millis(10);
const FALLBACK_COOLDOWN: Duration = Duration::from_secs(60);
const MAX_SCOPES: usize = 4;
const MAX_REQUESTS_PER_SCOPE: usize = 4;
const STDIN_LIMIT: usize = 8 * 1024 * 1024;
const STDOUT_LIMIT: usize = 8 * 1024 * 1024;
const STDERR_LIMIT: usize = 256 * 1024;
const REQUEST_FRAME_LIMIT: usize = 12 * 1024 * 1024;
const RELAY_SOURCE: &[u8] = include_bytes!("wsl_read.py");

pub(super) fn with_display_reads<T>(
    project: &AgentProject,
    read: impl FnOnce() -> Result<T, GitError>,
) -> Result<T, GitError> {
    with_display_scope(project, PoolPolicy::Foreground, || {
        super::with_read_budget(DISPLAY_BUDGET, read)
    })
}

pub(super) fn with_foreground_transport<T>(
    project: &AgentProject,
    operation: impl FnOnce() -> Result<T, GitError>,
) -> Result<T, GitError> {
    with_display_scope(project, PoolPolicy::Foreground, operation)
}

pub(super) fn with_background_display_reads<T>(
    project: &AgentProject,
    read: impl FnOnce() -> Result<T, GitError>,
) -> Result<T, GitError> {
    with_display_scope(project, PoolPolicy::Background, read)
}

struct PoolEntry {
    sender: SyncSender<WorkerMessage>,
    liveness: Arc<Liveness>,
    stopping: AtomicBool,
    admission: Arc<Admission>,
}

#[derive(Default)]
struct Liveness {
    alive: Mutex<bool>,
    stopped: Condvar,
}

impl Liveness {
    fn new() -> Self {
        Self {
            alive: Mutex::new(true),
            stopped: Condvar::new(),
        }
    }

    fn is_alive(&self) -> bool {
        *self
            .alive
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn wait_stopped(&self, deadline: Instant) -> bool {
        let mut alive = self
            .alive
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        while *alive {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let waited = self
                .stopped
                .wait_timeout(alive, remaining)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            alive = waited.0;
            if waited.1.timed_out() && *alive {
                return false;
            }
        }
        true
    }
}

struct Pool {
    entries: HashMap<ScopeKey, Arc<PoolEntry>>,
}

struct PoolState {
    pool: Mutex<Pool>,
    available: Condvar,
}

fn pool_state() -> &'static PoolState {
    static POOL: OnceLock<PoolState> = OnceLock::new();
    POOL.get_or_init(|| PoolState {
        pool: Mutex::new(Pool {
            entries: HashMap::new(),
        }),
        available: Condvar::new(),
    })
}

const JOB_WAITING: u8 = 0;
const JOB_TRANSMISSION_POSSIBLE: u8 = 1;
const JOB_TERMINAL: u8 = 2;
const JOB_CANCELLED: u8 = 3;

struct JobState(AtomicU8);

impl JobState {
    fn new() -> Self {
        Self(AtomicU8::new(JOB_WAITING))
    }

    fn transmission_possible(&self) -> bool {
        self.0
            .compare_exchange(
                JOB_WAITING,
                JOB_TRANSMISSION_POSSIBLE,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_ok()
    }

    fn cancel_and_mutation_uncertain(&self) -> bool {
        self.0
            .compare_exchange(
                JOB_WAITING,
                JOB_CANCELLED,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_err_and(|state| state == JOB_TRANSMISSION_POSSIBLE)
    }

    fn terminal(&self) {
        self.0.store(JOB_TERMINAL, Ordering::Release);
    }

    fn mutation_uncertain(&self) -> bool {
        self.0.load(Ordering::Acquire) == JOB_TRANSMISSION_POSSIBLE
    }
}

struct Job {
    id: u64,
    args: Vec<String>,
    stdin: Option<Vec<u8>>,
    deadline: Instant,
    mutation: bool,
    response: SyncSender<WorkerReply>,
    state: Arc<JobState>,
    _permit: Arc<AdmissionPermit>,
}

enum WorkerMessage {
    Job(Job),
    Stop,
}

enum WorkerReply {
    Fallback,
    Result(Result<GitOutput, GitError>),
}

static REQUEST_ID: AtomicU64 = AtomicU64::new(1);

pub(super) fn execute_if_enabled(
    project: &AgentProject,
    args: &[&str],
    stdin: Option<&[u8]>,
    timeout: Duration,
    mutation: bool,
    fallback: impl FnOnce() -> Result<GitOutput, GitError>,
) -> Option<Result<GitOutput, GitError>> {
    let scope = DISPLAY_SCOPE.with(|scope| scope.borrow().clone())?;
    if scope.environment != "wsl" {
        return None;
    }
    // Rooted readers replace project.path after discovery; the configured ScopeKey still isolates the relay.
    if project.id != scope.id
        || project.environment.kind != scope.environment
        || project.environment.distribution != scope.distribution
    {
        return Some(Err(transport_error(
            "Le contexte du relais Git WSL a changé pendant la lecture.",
        )));
    }
    if stdin.is_some_and(|bytes| bytes.len() > STDIN_LIMIT) {
        return Some(Err(GitError::new(
            "inputTooLarge",
            "L’entrée Git dépasse la limite de 8 Mio.",
        )));
    }
    if let Err(error) = super::check_read_deadline() {
        return Some(Err(error));
    }
    let now = Instant::now();
    let deadline = command_deadline(super::read_deadline(), now, timeout);
    let (spec, git_args) = relay_spec(project, args)?;
    let entry = match pool_entry(scope, spec, deadline) {
        PoolEntryResult::Entry(entry) => entry,
        PoolEntryResult::FullUnavailable => {
            return Some(super::with_read_deadline(deadline, fallback));
        }
        PoolEntryResult::Timeout => return Some(Err(read_timeout_error())),
    };
    let permit = match entry.admission.acquire(deadline) {
        Some(permit) => Arc::new(permit),
        None => return Some(Err(read_timeout_error())),
    };
    let state = Arc::new(JobState::new());
    let (response, receiver) = mpsc::sync_channel(1);
    let job = Job {
        id: REQUEST_ID.fetch_add(1, Ordering::Relaxed),
        args: git_args,
        stdin: stdin.map(Vec::from),
        deadline,
        mutation,
        response,
        state: Arc::clone(&state),
        _permit: Arc::clone(&permit),
    };
    match send_before(&entry.sender, WorkerMessage::Job(job), deadline) {
        Ok(()) => {}
        Err(SendError::Timeout(_)) => return Some(Err(read_timeout_error())),
        Err(SendError::Disconnected(_)) => {
            return Some(super::with_read_deadline(deadline, fallback));
        }
    }
    match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(WorkerReply::Fallback) => Some(super::with_read_deadline(deadline, fallback)),
        Ok(WorkerReply::Result(result)) => {
            Some(result.map_err(|error| mark_mutation_uncertain(error, mutation)))
        }
        Err(RecvTimeoutError::Timeout) => {
            let transmission_possible = state.cancel_and_mutation_uncertain();
            if transmission_possible && mutation {
                super::block_mutations(true, false);
            }
            Some(Err(mark_mutation_uncertain(
                read_timeout_error(),
                mutation && transmission_possible,
            )))
        }
        Err(RecvTimeoutError::Disconnected) if !state.mutation_uncertain() => {
            Some(super::with_read_deadline(deadline, fallback))
        }
        Err(RecvTimeoutError::Disconnected) => {
            super::block_mutations(true, false);
            Some(Err(mark_mutation_uncertain(
                transport_error("Le relais Git WSL s’est interrompu."),
                mutation,
            )))
        }
    }
}

fn mark_mutation_uncertain(mut error: GitError, uncertain: bool) -> GitError {
    if uncertain {
        error.uncertain = Some(true);
    }
    error
}

fn command_deadline(parent: Option<Instant>, now: Instant, timeout: Duration) -> Instant {
    let command = now + timeout;
    parent.map_or(command, |deadline| deadline.min(command))
}

enum PoolEntryResult {
    Entry(Arc<PoolEntry>),
    FullUnavailable,
    Timeout,
}

fn pool_entry(key: ScopeKey, spec: RelaySpec, deadline: Instant) -> PoolEntryResult {
    let policy = POOL_POLICY.with(Cell::get);
    pool_entry_from(pool_state(), key, spec, deadline, policy)
}

fn pool_entry_from(
    state: &PoolState,
    key: ScopeKey,
    spec: RelaySpec,
    deadline: Instant,
    policy: PoolPolicy,
) -> PoolEntryResult {
    loop {
        let mut pool = state
            .pool
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        pool.entries.retain(|_, entry| {
            entry.liveness.is_alive() || !entry.admission.idle() || Arc::strong_count(entry) > 1
        });
        if let Some(entry) = pool.entries.get(&key) {
            if entry.liveness.is_alive() {
                if !entry.stopping.load(Ordering::Acquire) {
                    return PoolEntryResult::Entry(Arc::clone(entry));
                }
                let liveness = Arc::clone(&entry.liveness);
                drop(pool);
                if !liveness.wait_stopped(deadline) {
                    return PoolEntryResult::Timeout;
                }
                continue;
            }
            let admission = Arc::clone(&entry.admission);
            let replacement = start_pool_entry(spec, admission);
            pool.entries.insert(key, Arc::clone(&replacement));
            return PoolEntryResult::Entry(replacement);
        }
        if pool.entries.len() < MAX_SCOPES {
            let entry = start_pool_entry(spec, Arc::new(Admission::default()));
            pool.entries.insert(key, Arc::clone(&entry));
            return PoolEntryResult::Entry(entry);
        }
        if policy == PoolPolicy::Background {
            return PoolEntryResult::FullUnavailable;
        }
        let evicted = pool
            .entries
            .values()
            .find(|entry| pool_entry_evictable(entry))
            .cloned();
        if let Some(entry) = evicted {
            entry.stopping.store(true, Ordering::Release);
            drop(pool);
            let _ = send_before(&entry.sender, WorkerMessage::Stop, deadline);
            if !entry.liveness.wait_stopped(deadline) {
                return PoolEntryResult::Timeout;
            }
            continue;
        }
        if wait_for_pool_change(state, pool, deadline).is_none() {
            return PoolEntryResult::Timeout;
        }
    }
}

fn wait_for_pool_change<'a>(
    state: &'a PoolState,
    pool: std::sync::MutexGuard<'a, Pool>,
    deadline: Instant,
) -> Option<std::sync::MutexGuard<'a, Pool>> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return None;
    }
    let (pool, _) = state
        .available
        .wait_timeout(pool, remaining.min(POLL_INTERVAL))
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    (Instant::now() < deadline).then_some(pool)
}

fn pool_entry_evictable(entry: &Arc<PoolEntry>) -> bool {
    !entry.stopping.load(Ordering::Acquire)
        && Arc::strong_count(entry) == 1
        && entry.admission.idle()
}

fn start_pool_entry(spec: RelaySpec, admission: Arc<Admission>) -> Arc<PoolEntry> {
    let (sender, receiver) = mpsc::sync_channel(MAX_REQUESTS_PER_SCOPE - 1);
    let liveness = Arc::new(Liveness::new());
    let entry = Arc::new(PoolEntry {
        sender,
        liveness: Arc::clone(&liveness),
        stopping: AtomicBool::new(false),
        admission,
    });
    std::thread::spawn(move || worker(spec, receiver, liveness));
    entry
}

enum SendError<T> {
    Timeout(T),
    Disconnected(T),
}

fn send_before<T>(
    sender: &SyncSender<T>,
    mut value: T,
    deadline: Instant,
) -> Result<(), SendError<T>> {
    loop {
        match sender.try_send(value) {
            Ok(()) => return Ok(()),
            Err(TrySendError::Full(returned)) if Instant::now() < deadline => {
                value = returned;
                std::thread::sleep(
                    POLL_INTERVAL.min(deadline.saturating_duration_since(Instant::now())),
                );
            }
            Err(TrySendError::Full(returned)) => return Err(SendError::Timeout(returned)),
            Err(TrySendError::Disconnected(returned)) => {
                return Err(SendError::Disconnected(returned))
            }
        }
    }
}

struct WorkerAlive(Arc<Liveness>);

impl Drop for WorkerAlive {
    fn drop(&mut self) {
        let mut alive = self
            .0
            .alive
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *alive = false;
        self.0.stopped.notify_all();
        pool_state().available.notify_all();
    }
}

fn worker(spec: RelaySpec, receiver: mpsc::Receiver<WorkerMessage>, alive: Arc<Liveness>) {
    let _alive = WorkerAlive(alive);
    let mut relay: Option<Relay> = None;
    let mut fallback_until: Option<Instant> = None;
    loop {
        let job = match receiver.recv_timeout(IDLE_TIMEOUT) {
            Ok(WorkerMessage::Job(job)) => job,
            Ok(WorkerMessage::Stop) | Err(_) => break,
        };
        let reply = if Instant::now() >= job.deadline {
            WorkerReply::Result(Err(read_timeout_error()))
        } else if fallback_until.is_some_and(|deadline| Instant::now() < deadline) {
            WorkerReply::Fallback
        } else {
            fallback_until = None;
            if relay.as_mut().is_some_and(|relay| !relay.ready()) {
                relay.take();
            }
            if relay.is_none() {
                match Relay::start(&spec, job.deadline) {
                    Ok(started) => relay = Some(started),
                    Err(StartError::Fallback { cache }) => {
                        if cache {
                            fallback_until = Some(Instant::now() + FALLBACK_COOLDOWN);
                        }
                        let _ = job.response.try_send(WorkerReply::Fallback);
                        continue;
                    }
                    Err(StartError::Error(error)) => {
                        let _ = job.response.try_send(WorkerReply::Result(Err(error)));
                        continue;
                    }
                }
            }
            let result = relay.as_mut().unwrap().execute(&job);
            match result {
                RelayResult::Fallback => WorkerReply::Fallback,
                RelayResult::Result(result) => WorkerReply::Result(result),
                RelayResult::Broken(error) => {
                    relay.take();
                    WorkerReply::Result(Err(error))
                }
            }
        };
        let _ = job.response.try_send(reply);
    }
}

fn transport_error(message: &str) -> GitError {
    GitError::new("io", message)
}

#[cfg(test)]
#[path = "wsl_read_tests.rs"]
mod tests;
