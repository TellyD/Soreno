//! Process control for agent runs: Windows termination and the Unix run-token stop sweep.
use super::Result;
#[cfg(unix)]
use std::thread;
#[cfg(windows)]
pub(super) fn kill_windows_process(handle: usize) -> Result<()> {
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, TerminateProcess};
    // portable-pty 0.9's WinChildKiller inverts TerminateProcess's return code.
    // This handle stays owned by Child; the killer lock prevents Child from
    // being reaped/dropped during this call. Closing ConPTY terminates clients.
    let handle = handle as windows_sys::Win32::Foundation::HANDLE;
    if unsafe { TerminateProcess(handle, 1) } != 0 {
        return Ok(());
    }
    let error = std::io::Error::last_os_error();
    let mut code = 259; // STILL_ACTIVE
    if unsafe { GetExitCodeProcess(handle, &mut code) } != 0 && code != 259 {
        Ok(())
    } else {
        Err(format!(
            "Impossible d’arrêter le processus Windows : {error}"
        ))
    }
}
#[cfg(unix)]
pub(super) fn unix_processes(processes: sysinfo::ProcessesToUpdate<'_>) -> sysinfo::System {
    // A fresh snapshot prevents cached environments/start times from authorizing
    // a signal to a recycled PID. No Linux-only process inspection here.
    let mut system = sysinfo::System::new();
    system.refresh_processes_specifics(
        processes,
        true,
        sysinfo::ProcessRefreshKind::nothing()
            .without_tasks()
            .with_environ(sysinfo::UpdateKind::Always),
    );
    system
}
#[cfg(unix)]
fn unix_run_member(process: &sysinfo::Process, token: &std::ffi::OsStr) -> bool {
    process.status() != sysinfo::ProcessStatus::Zombie
        && process.environ().iter().any(|entry| entry == token)
}
#[cfg(unix)]
pub(super) fn process_directory(pid: u32) -> Option<String> {
    let pid = sysinfo::Pid::from_u32(pid);
    let mut system = sysinfo::System::new();
    system.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::Some(&[pid]),
        true,
        sysinfo::ProcessRefreshKind::nothing()
            .without_tasks()
            .with_cwd(sysinfo::UpdateKind::Always),
    );
    system.process(pid)?.cwd()?.to_str().map(str::to_owned)
}
#[cfg(unix)]
pub(super) fn stop_unix_run(run_token: &str) -> Result<()> {
    use std::time::{Duration, Instant};
    use sysinfo::{Pid, ProcessesToUpdate};
    let token = std::ffi::OsString::from(format!("SORENO_AGENT_RUN={run_token}"));
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut empty_scans = 0;
    // Descendants may detach/reparent or fork during a scan. Retry, but never
    // block shutdown indefinitely. Processes deliberately clearing the inherited
    // token (or hiding their environment via privileges) are outside this contract.
    for _ in 0..40 {
        let system = unix_processes(ProcessesToUpdate::All);
        if system.process(Pid::from_u32(std::process::id())).is_none() {
            return Err("Impossible d’inspecter les processus Unix pour arrêter l’agent.".into());
        }
        let members: Vec<_> = system
            .processes()
            .values()
            .filter(|process| unix_run_member(process, &token))
            .map(|process| (process.pid(), process.start_time()))
            .collect();
        empty_scans = if members.is_empty() {
            empty_scans + 1
        } else {
            0
        };
        if empty_scans == 2 {
            return Ok(());
        }
        let mut errors = Vec::new();
        for (pid, start_time) in members {
            // Re-read BOTH token and birth time immediately before each signal.
            // Runtime's killer lock additionally protects the unreaped PTY leader.
            let verified = unix_processes(ProcessesToUpdate::Some(&[pid]));
            if let Some(process) = verified.process(pid) {
                if process.start_time() == start_time
                    && unix_run_member(process, &token)
                    && !process.kill()
                {
                    let error = std::io::Error::last_os_error();
                    if error.raw_os_error() != Some(libc::ESRCH) {
                        errors.push(format!("{pid} : {error}"));
                    }
                }
            }
        }
        if !errors.is_empty() {
            return Err(format!(
                "Impossible d’arrêter les processus de l’agent : {}",
                errors.join(", ")
            ));
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    Err(
        "Délai de nettoyage Unix dépassé : des processus de l’agent subsistent. Réessayez l’arrêt."
            .into(),
    )
}
