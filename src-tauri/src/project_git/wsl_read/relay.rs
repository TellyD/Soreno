use super::{
    decode_capture, drain_pipe, forward_responses, read_timeout_error, send_before, spawn_io,
    stop_io, transport_error, Captured, GitError, GitOutput, IoThread, Job, JobState, ProcessOwner,
    RelaySpec, WireRequest, WireResponse, POLL_INTERVAL, REQUEST_FRAME_LIMIT, STDERR_LIMIT,
    STDOUT_LIMIT, STOP_TIMEOUT,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use std::{
    io::Write,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, SyncSender, TryRecvError},
        Arc,
    },
    time::{Duration, Instant},
};

pub(super) enum WriterMessage {
    Frame(Vec<u8>, SyncSender<std::io::Result<()>>),
    Close,
}

pub(super) enum JobTransmission {
    Cancelled,
    Sent,
    Failed,
}

pub(super) fn transmit_job_before(
    writer: &SyncSender<WriterMessage>,
    message: WriterMessage,
    deadline: Instant,
    state: &JobState,
) -> JobTransmission {
    if !state.transmission_possible() {
        return JobTransmission::Cancelled;
    }
    match send_before(writer, message, deadline) {
        Ok(()) => JobTransmission::Sent,
        Err(_) => JobTransmission::Failed,
    }
}

pub(super) fn write_writer_message(stream: &mut impl Write, message: WriterMessage) -> bool {
    match message {
        WriterMessage::Frame(frame, acknowledgement) => {
            let result = stream.write_all(&frame).and_then(|_| stream.flush());
            let failed = result.is_err();
            let _ = acknowledgement.send(result);
            !failed
        }
        WriterMessage::Close => false,
    }
}

pub(super) enum StartError {
    Fallback { cache: bool },
    Error(GitError),
}

pub(super) enum RelayResult {
    Fallback,
    Result(Result<GitOutput, GitError>),
    Broken(GitError),
}

#[cfg(test)]
struct RelayStartupProfile {
    started: Instant,
    spawn: Duration,
    ownership: Duration,
    bootstrap: Duration,
    hello: Duration,
}

#[cfg(test)]
impl RelayStartupProfile {
    fn new() -> Self {
        Self {
            started: Instant::now(),
            spawn: Duration::ZERO,
            ownership: Duration::ZERO,
            bootstrap: Duration::ZERO,
            hello: Duration::ZERO,
        }
    }
}

#[cfg(test)]
impl Drop for RelayStartupProfile {
    fn drop(&mut self) {
        if std::env::var_os("SORENO_PROFILE_GIT").is_some() {
            eprintln!(
                "GIT_PROFILE relay_create startup={:.3}ms spawn={:.3}ms ownership={:.3}ms bootstrap={:.3}ms hello={:.3}ms",
                self.started.elapsed().as_secs_f64() * 1_000.0,
                self.spawn.as_secs_f64() * 1_000.0,
                self.ownership.as_secs_f64() * 1_000.0,
                self.bootstrap.as_secs_f64() * 1_000.0,
                self.hello.as_secs_f64() * 1_000.0,
            );
        }
    }
}

pub(super) struct Relay {
    child: Child,
    owner: ProcessOwner,
    writer: SyncSender<WriterMessage>,
    responses: mpsc::Receiver<Result<WireResponse, String>>,
    writer_task: IoThread<()>,
    reader_task: IoThread<()>,
    stderr_task: IoThread<Captured>,
    cancelled: Arc<AtomicBool>,
    protocol_broken: Arc<AtomicBool>,
    stopped: bool,
}

pub(super) fn python_missing(status: &std::process::ExitStatus, stderr: &Captured) -> bool {
    let diagnostic = String::from_utf8_lossy(&stderr.bytes).to_ascii_lowercase();
    status.code() == Some(127)
        && diagnostic.contains("python3")
        && (diagnostic.contains("no such file or directory") || diagnostic.contains("not found"))
}

impl Relay {
    pub(super) fn start(spec: &RelaySpec, deadline: Instant) -> Result<Self, StartError> {
        #[cfg(test)]
        let mut profile = RelayStartupProfile::new();
        let mut command = Command::new(&spec.program);
        command.args(&spec.args);
        for (name, value) in &spec.env {
            if let Some(value) = value {
                command.env(name, value);
            } else {
                command.env_remove(name);
            }
        }
        if let Some(current_dir) = &spec.current_dir {
            command.current_dir(current_dir);
        }
        ProcessOwner::configure(&mut command);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(test)]
        let phase_started = Instant::now();
        let mut child = command.spawn().map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                StartError::Fallback { cache: false }
            } else {
                StartError::Error(transport_error(&format!(
                    "Impossible de lancer le relais Git WSL : {error}"
                )))
            }
        })?;
        #[cfg(test)]
        {
            profile.spawn = phase_started.elapsed();
        }
        #[cfg(test)]
        let phase_started = Instant::now();
        let owner = ProcessOwner::new(&child).map_err(|error| {
            let _ = child.kill();
            let _ = child.wait();
            StartError::Error(transport_error(&format!(
                "Impossible d’isoler le relais Git WSL : {error}"
            )))
        })?;
        #[cfg(test)]
        {
            profile.ownership = phase_started.elapsed();
        }
        let stdin = child.stdin.take().ok_or_else(|| {
            StartError::Error(transport_error("Entrée du relais Git WSL indisponible."))
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            StartError::Error(transport_error("Sortie du relais Git WSL indisponible."))
        })?;
        let stderr = child.stderr.take().ok_or_else(|| {
            StartError::Error(transport_error("Erreurs du relais Git WSL indisponibles."))
        })?;

        let (writer, writer_receiver) = mpsc::sync_channel(0);
        let writer_task = spawn_io(stdin, move |stdin| {
            while let Ok(message) = writer_receiver.recv() {
                if !write_writer_message(stdin, message) {
                    break;
                }
            }
            Ok(())
        });
        let (response_sender, responses) = mpsc::sync_channel(1);
        let protocol_broken = Arc::new(AtomicBool::new(false));
        let reader_protocol_broken = Arc::clone(&protocol_broken);
        let reader_task = spawn_io(stdout, move |stdout| {
            forward_responses(stdout, &response_sender, &reader_protocol_broken)
        });
        let cancelled = Arc::new(AtomicBool::new(false));
        let stderr_cancelled = Arc::clone(&cancelled);
        let stderr_task = spawn_io(stderr, move |stderr| {
            drain_pipe(stderr, STDERR_LIMIT, &stderr_cancelled)
        });
        let mut relay = Self {
            child,
            owner,
            writer,
            responses,
            writer_task,
            reader_task,
            stderr_task,
            cancelled,
            protocol_broken,
            stopped: false,
        };
        #[cfg(test)]
        let phase_started = Instant::now();
        let (acknowledgement, acknowledged) = mpsc::sync_channel(1);
        let source_sent = send_before(
            &relay.writer,
            WriterMessage::Frame(spec.source.to_vec(), acknowledgement),
            deadline,
        )
        .is_ok()
            && matches!(
                acknowledged.recv_timeout(deadline.saturating_duration_since(Instant::now())),
                Ok(Ok(()))
            );
        #[cfg(test)]
        {
            profile.bootstrap = phase_started.elapsed();
        }
        if !source_sent {
            relay.stop(false);
            return Err(StartError::Fallback { cache: false });
        }
        #[cfg(test)]
        let phase_started = Instant::now();
        let hello = relay.receive(deadline);
        #[cfg(test)]
        {
            profile.hello = phase_started.elapsed();
        }
        match hello {
            Ok(response) if response.v == 1 && response.kind == "hello" => Ok(relay),
            Ok(_) => {
                relay.stop(false);
                Err(StartError::Fallback { cache: false })
            }
            Err(error) => {
                let startup_deadline = (Instant::now() + Duration::from_millis(100)).min(deadline);
                let status = relay.exit_status_before(startup_deadline);
                let stderr = status.as_ref().and_then(|_| {
                    relay
                        .stderr_task
                        .receive(startup_deadline)
                        .ok()
                        .and_then(Result::ok)
                });
                let cache = status
                    .as_ref()
                    .zip(stderr.as_ref())
                    .is_some_and(|(status, stderr)| python_missing(status, stderr));
                relay.stop(false);
                if status.is_some() {
                    Err(StartError::Fallback { cache })
                } else {
                    Err(StartError::Error(error))
                }
            }
        }
    }

    pub(super) fn ready(&mut self) -> bool {
        if self.protocol_broken.load(Ordering::Acquire) {
            return false;
        }
        match self.child.try_wait() {
            Ok(None) => {}
            Ok(Some(_)) | Err(_) => return false,
        }
        match self.responses.try_recv() {
            Err(TryRecvError::Empty) => true,
            Ok(_) | Err(TryRecvError::Disconnected) => {
                self.protocol_broken.store(true, Ordering::Release);
                false
            }
        }
    }

    pub(super) fn execute(&mut self, job: &Job) -> RelayResult {
        let now = Instant::now();
        let remaining = job.deadline.saturating_duration_since(now);
        if remaining.is_zero() {
            return RelayResult::Result(Err(read_timeout_error()));
        }
        let request = WireRequest {
            v: 1,
            id: job.id,
            args: &job.args,
            stdin: job.stdin.as_deref().map(|bytes| BASE64.encode(bytes)),
            timeout_ms: wire_timeout_ms(job.deadline, now),
        };
        let payload = match serde_json::to_vec(&request) {
            Ok(payload) if !payload.is_empty() && payload.len() <= REQUEST_FRAME_LIMIT => payload,
            Ok(_) => {
                return RelayResult::Result(Err(GitError::new(
                    "inputTooLarge",
                    "La requête Git dépasse la limite du transport WSL.",
                )))
            }
            Err(error) => {
                return RelayResult::Result(Err(transport_error(&format!(
                    "Impossible d’encoder la requête Git WSL : {error}"
                ))))
            }
        };
        let mut frame = Vec::with_capacity(payload.len() + 4);
        frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        frame.extend_from_slice(&payload);
        let (acknowledgement, acknowledged) = mpsc::sync_channel(1);
        match transmit_job_before(
            &self.writer,
            WriterMessage::Frame(frame, acknowledgement),
            job.deadline,
            &job.state,
        ) {
            JobTransmission::Cancelled => {
                return RelayResult::Result(Err(read_timeout_error()));
            }
            JobTransmission::Sent => {}
            JobTransmission::Failed => {
                self.stop(true);
                return RelayResult::Broken(transport_error(
                    "Impossible d’envoyer la lecture au relais Git WSL.",
                ));
            }
        }
        match acknowledged.recv_timeout(job.deadline.saturating_duration_since(Instant::now())) {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                self.stop(false);
                super::super::block_mutations(true, false);
                return RelayResult::Broken(transport_error(&format!(
                    "Impossible d’écrire vers le relais Git WSL : {error}"
                )));
            }
            Err(_) => {
                self.stop(true);
                return RelayResult::Broken(read_timeout_error());
            }
        }
        let response = match self.receive(job.deadline) {
            Ok(response) if response.v == 1 && response.id == Some(job.id) => response,
            Ok(_) => {
                self.stop(true);
                return RelayResult::Broken(transport_error(
                    "Le relais Git WSL a retourné une réponse inattendue.",
                ));
            }
            Err(error) => {
                self.stop(true);
                return RelayResult::Broken(error);
            }
        };
        if self.protocol_broken.load(Ordering::Acquire) {
            self.stop(true);
            return RelayResult::Broken(transport_error(
                "Le relais Git WSL a envoyé des réponses excédentaires.",
            ));
        }
        let result = self.convert(response, job.mutation);
        if matches!(&result, RelayResult::Fallback | RelayResult::Result(_)) {
            job.state.terminal();
        } else {
            self.stop(true);
        }
        result
    }

    fn receive(&mut self, deadline: Instant) -> Result<WireResponse, GitError> {
        match self
            .responses
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(error)) => Err(transport_error(&error)),
            Err(RecvTimeoutError::Timeout) => Err(read_timeout_error()),
            Err(RecvTimeoutError::Disconnected) => {
                Err(transport_error("Le flux du relais Git WSL est fermé."))
            }
        }
    }

    fn convert(&mut self, response: WireResponse, mutation: bool) -> RelayResult {
        if !response.terminated {
            super::super::block_mutations(true, false);
            return RelayResult::Broken(if response.kind == "timeout" {
                read_timeout_error()
            } else {
                transport_error("La terminaison de Git dans WSL n’a pas pu être confirmée.")
            });
        }
        match response.kind.as_str() {
            "unsupported" => RelayResult::Fallback,
            "timeout" => {
                if mutation {
                    super::super::block_mutations(true, false);
                }
                RelayResult::Result(Err(read_timeout_error()))
            }
            "outputTooLarge" => RelayResult::Result(Err(GitError::new(
                "outputTooLarge",
                "La sortie Git dépasse la limite de 8 Mio.",
            ))),
            "badRequest" => RelayResult::Result(Err(GitError::new(
                "malformed",
                response
                    .message
                    .unwrap_or_else(|| "Requête Git WSL refusée.".into()),
            ))),
            "io" => RelayResult::Result(Err(transport_error(
                response
                    .message
                    .as_deref()
                    .unwrap_or("Le relais Git WSL a rencontré une erreur d’entrée/sortie."),
            ))),
            "ok" | "git" => {
                let stdout = match decode_capture(&response.stdout, STDOUT_LIMIT) {
                    Ok(bytes) => bytes,
                    Err(error) => return RelayResult::Broken(error),
                };
                let stderr = match decode_capture(&response.stderr, STDERR_LIMIT) {
                    Ok(bytes) => bytes,
                    Err(error) => return RelayResult::Broken(error),
                };
                if response.kind == "ok" {
                    RelayResult::Result(Ok(GitOutput { stdout }))
                } else {
                    use std::os::windows::process::ExitStatusExt;
                    let Some(code) = response.status.filter(|code| *code >= 0) else {
                        return RelayResult::Broken(transport_error("Statut Git WSL invalide."));
                    };
                    let status = std::process::ExitStatus::from_raw(code as u32);
                    RelayResult::Result(Err(super::super::command_failure(
                        status,
                        Captured {
                            bytes: stderr,
                            truncated: response.stderr_truncated,
                        },
                        stdout,
                        mutation,
                    )))
                }
            }
            _ => RelayResult::Broken(transport_error(
                "Type de réponse du relais Git WSL invalide.",
            )),
        }
    }

    fn exit_status_before(&mut self, deadline: Instant) -> Option<std::process::ExitStatus> {
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(status)) => return Some(status),
                Ok(None) => std::thread::sleep(POLL_INTERVAL),
                Err(_) => return None,
            }
        }
        None
    }

    fn stop(&mut self, uncertain: bool) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        let deadline = Instant::now() + STOP_TIMEOUT;
        let _ = send_before(&self.writer, WriterMessage::Close, deadline);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => std::thread::sleep(POLL_INTERVAL),
                Err(_) => break,
            }
        }
        let clean = self.child.try_wait().ok().flatten().is_some();
        let terminated = clean
            || self
                .owner
                .terminate(&mut self.child, super::super::IO_STOP_TIMEOUT);
        self.cancelled.store(true, Ordering::Release);
        let io_deadline = Instant::now() + STOP_TIMEOUT;
        let streams_stopped = stop_io(&mut self.writer_task, io_deadline)
            & stop_io(&mut self.reader_task, io_deadline)
            & stop_io(&mut self.stderr_task, io_deadline);
        if uncertain {
            super::super::block_mutations(true, false);
        }
        let _ = (terminated, streams_stopped);
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.stop(false);
    }
}

pub(super) fn wire_timeout_ms(deadline: Instant, now: Instant) -> u64 {
    deadline
        .saturating_duration_since(now)
        .saturating_sub(STOP_TIMEOUT)
        .as_millis()
        .clamp(1, super::super::LOCAL_MUTATION_TIMEOUT.as_millis()) as u64
}
