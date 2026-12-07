//! `soreno-host`: one master process per SSH session keeps the program alive across
//! disconnections and replays its output to each client. Soreno embeds the protocol.
pub mod keyframes;
pub mod protocol;

#[cfg(unix)]
mod attach;
#[cfg(unix)]
pub mod cli;
#[cfg(unix)]
mod journal;
#[cfg(unix)]
mod modes;
#[cfg(unix)]
mod server;
#[cfg(unix)]
mod session;
#[cfg(unix)]
mod status;

/// Terminal output Soreno always retains.
pub const BUFFER_LIMIT: usize = 2 * 1024 * 1024;
/// Terminal output the host always retains for a replay: half of Soreno's, so its buffer keeps
/// the prelude of a full replay, like dtach's 1 MiB.
pub const HOST_BUFFER_LIMIT: usize = BUFFER_LIMIT / 2;
/// A Pi/OMP full redraw repaints the whole transcript (about 2 MB after a few hours): the
/// latest one and what follows stay retained so a replay starts from a full screen.
pub const KEYFRAME_LIMIT: usize = 32 * 1024 * 1024;
