use super::{transport_error, GitError};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{SyncSender, TrySendError},
    },
};

pub(super) const RESPONSE_FRAME_LIMIT: usize = 12 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireRequest<'a> {
    pub(super) v: u8,
    pub(super) id: u64,
    pub(super) args: &'a [String],
    pub(super) stdin: Option<String>,
    pub(super) timeout_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct WireResponse {
    pub(super) v: u8,
    pub(super) id: Option<u64>,
    pub(super) kind: String,
    pub(super) status: Option<i32>,
    pub(super) stdout: String,
    pub(super) stderr: String,
    pub(super) stderr_truncated: bool,
    pub(super) terminated: bool,
    pub(super) message: Option<String>,
}

pub(super) fn read_response_frame(stream: &mut impl Read) -> Result<WireResponse, String> {
    let mut header = [0; 4];
    stream
        .read_exact(&mut header)
        .map_err(|error| format!("Could not read the WSL Git relay header: {error}"))?;
    let size = u32::from_be_bytes(header) as usize;
    if size == 0 || size > RESPONSE_FRAME_LIMIT {
        return Err("Invalid WSL Git relay response size.".into());
    }
    let mut payload = vec![0; size];
    stream
        .read_exact(&mut payload)
        .map_err(|error| format!("Truncated WSL Git relay response: {error}"))?;
    serde_json::from_slice(&payload)
        .map_err(|error| format!("Invalid WSL Git relay JSON response: {error}"))
}

pub(super) fn forward_responses(
    stream: &mut impl Read,
    sender: &SyncSender<Result<WireResponse, String>>,
    protocol_broken: &AtomicBool,
) -> std::io::Result<()> {
    loop {
        let response = read_response_frame(stream);
        let finished = response.is_err();
        if finished {
            protocol_broken.store(true, Ordering::Release);
        }
        match sender.try_send(response) {
            Ok(()) if !finished => {}
            Ok(()) => break,
            Err(TrySendError::Full(_)) => {
                protocol_broken.store(true, Ordering::Release);
                break;
            }
            Err(TrySendError::Disconnected(_)) => break,
        }
    }
    Ok(())
}

pub(super) fn decode_capture(encoded: &str, limit: usize) -> Result<Vec<u8>, GitError> {
    if encoded.len() > ((limit + 2) / 3) * 4 {
        return Err(transport_error("WSL Git relay base64 capture too large."));
    }
    BASE64
        .decode(encoded)
        .map_err(|_| transport_error("Invalid WSL Git relay base64 capture."))
        .and_then(|bytes| {
            if bytes.len() <= limit {
                Ok(bytes)
            } else {
                Err(transport_error("WSL Git relay capture too large."))
            }
        })
}
