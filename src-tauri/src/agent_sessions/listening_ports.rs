//! Service ports already listening on a project's SSH server: starting them again would duplicate a run.
use super::{remote_host, Result};
use crate::ssh::SshConnection;
use std::collections::HashSet;

// Listening sockets: /proc on Linux (hex `0100007F:0BC4`), else BSD/macOS netstat (`*.3012`).
const SCRIPT: &str = r#"if [ -r /proc/net/tcp ]; then cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk '$4 == "0A" { print $2 }'; else netstat -an -p tcp | awk '$NF == "LISTEN" { print $4 }'; fi"#;

/// Session ids of `(session id, port)` services whose port listens while their own session is not running.
pub(super) fn remote(
    connection: &SshConnection,
    services: &[(String, u16)],
) -> Result<Vec<String>> {
    let output = crate::ssh::run(connection, SCRIPT, None, 256 * 1024)?;
    let listening: HashSet<u16> = String::from_utf8_lossy(&output)
        .lines()
        .filter_map(listening_port)
        .collect();
    busy(&listening, services, |session_id| {
        Ok(remote_host::probe(connection, remote_host::TERMINALS, session_id)?.running())
    })
}

// A service still live under soreno-host owns its port: starting it reattaches.
fn busy(
    listening: &HashSet<u16>,
    services: &[(String, u16)],
    mut running: impl FnMut(&str) -> Result<bool>,
) -> Result<Vec<String>> {
    let mut busy = Vec::new();
    for (session_id, port) in services {
        if listening.contains(port) && !running(session_id)? {
            busy.push(session_id.clone());
        }
    }
    Ok(busy)
}

fn listening_port(address: &str) -> Option<u16> {
    match address.trim().rsplit_once('.') {
        Some((_, port)) => port.parse().ok(),
        None => u16::from_str_radix(address.trim().rsplit_once(':')?.1, 16).ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::{busy, listening_port};

    #[test]
    fn reads_ports_from_proc_and_netstat_listings() {
        for (address, port) in [
            ("0100007F:0BC4", Some(3012)),
            ("00000000000000000000000000000000:1F90", Some(8080)),
            ("*.3012", Some(3012)),
            ("127.0.0.1.8081", Some(8081)),
            ("::1.3001", Some(3001)),
            ("fe80::1%lo0.1080", Some(1080)),
            ("garbage", None),
        ] {
            assert_eq!(listening_port(address), port, "{address}");
        }
    }

    #[test]
    fn exempts_listening_ports_of_live_service_sessions_and_probes_only_those_listening() {
        let services = [
            ("ours".to_owned(), 3012),
            ("other".to_owned(), 3001),
            ("free".to_owned(), 8080),
        ];
        let mut probed = Vec::new();
        let ids = busy(&[3012, 3001].into(), &services, |session_id| {
            probed.push(session_id.to_owned());
            Ok(session_id == "ours")
        })
        .unwrap();
        assert_eq!(ids, ["other"]);
        assert_eq!(probed, ["ours", "other"]);
    }

    #[test]
    fn a_live_session_does_not_mark_another_service_on_the_same_port_free_or_itself_busy() {
        let services = [("live".to_owned(), 3012), ("stopped".to_owned(), 3012)];
        let ids = busy(&[3012].into(), &services, |session_id| {
            Ok(session_id == "live")
        })
        .unwrap();
        assert_eq!(ids, ["stopped"]);
    }
}
