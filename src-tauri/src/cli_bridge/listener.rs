//! The local endpoint the CLI connects to: one `Call` per connection, answered by one `Reply`.
use soreno_host::protocol::{read_frame, write_frame, Frame};
use std::{
    io::{self, Read, Write},
    path::Path,
    thread,
};

fn serve(mut connection: impl Read + Write) {
    let reply = match read_frame(&mut connection) {
        Ok(Some(Frame::Call(payload))) => Frame::Reply(super::respond(&payload)),
        Ok(Some(_)) => Frame::Error("Expected a call.".into()),
        Ok(None) | Err(_) => return,
    };
    let _ = write_frame(&mut connection, &reply);
}

/// Starts accepting connections; returns the `SORENO_SOCKET` address.
#[cfg(unix)]
pub(super) fn listen(app_data_dir: &Path) -> io::Result<String> {
    use std::os::unix::{fs::PermissionsExt, net::UnixListener};
    // macOS caps a socket path at 104 bytes.
    const PATH_LIMIT: usize = 100;
    let pid = std::process::id();
    let name = format!("{pid}.sock");
    let directory = [
        app_data_dir.join("cli"),
        std::env::temp_dir().join(format!("soreno-cli-{pid}")),
    ]
    .into_iter()
    .find(|directory| directory.join(&name).as_os_str().len() < PATH_LIMIT)
    .ok_or_else(|| io::Error::other("no directory gives a short enough socket path"))?;
    prepare_directory(&directory)?;
    let path = directory.join(name);
    let listener = UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    thread::spawn(move || {
        for connection in listener.incoming() {
            match connection {
                Ok(connection) => {
                    // A client that never sends its call must not hold a thread forever.
                    let _ = connection.set_read_timeout(Some(std::time::Duration::from_secs(300)));
                    thread::spawn(move || serve(connection));
                }
                Err(error) => eprintln!("Connexion du CLI soreno : {error}"),
            }
        }
    });
    Ok(format!("unix:{}", path.display()))
}

/// Creates the socket directory, private to this user, and removes the sockets of crashed runs.
/// The temp fallback has a predictable name: a link or another user's directory there is refused.
#[cfg(unix)]
pub(super) fn prepare_directory(directory: &Path) -> io::Result<()> {
    use std::os::unix::{
        fs::{FileTypeExt, MetadataExt, PermissionsExt},
        net::UnixStream,
    };
    std::fs::create_dir_all(directory)?;
    let metadata = std::fs::symlink_metadata(directory)?;
    // SAFETY: geteuid has no preconditions and cannot fail.
    if !metadata.is_dir() || metadata.uid() != unsafe { libc::geteuid() } {
        return Err(io::Error::other(format!(
            "{} is not a directory of this user",
            directory.display()
        )));
    }
    std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700))?;
    // Sockets of crashed runs; a live one belongs to another Soreno sharing the directory.
    for entry in std::fs::read_dir(directory)?.flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|kind| kind.is_socket())
            && path
                .extension()
                .is_some_and(|extension| extension == "sock")
            && UnixStream::connect(&path).is_err()
        {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(())
}

/// Starts accepting connections; returns the `SORENO_SOCKET` address.
#[cfg(windows)]
pub(super) fn listen(_app_data_dir: &Path) -> io::Result<String> {
    let name = format!(r"\\.\pipe\soreno-cli-{}", std::process::id());
    let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    // The first instance fails if another process already owns the name.
    let mut instance = pipe::create(&wide, true)?;
    thread::spawn(move || loop {
        if let Err(error) = pipe::connect(&instance) {
            eprintln!("Connexion du CLI soreno : {error}");
        } else {
            thread::spawn(move || {
                let mut connection = std::fs::File::from(instance);
                serve(&mut connection);
                pipe::flush(&connection);
            });
        }
        instance = match pipe::create(&wide, false) {
            Ok(next) => next,
            Err(error) => {
                eprintln!("Écoute du CLI soreno : {error}");
                return;
            }
        };
    });
    Ok(format!("pipe:{name}"))
}

#[cfg(windows)]
mod pipe {
    use std::{
        io,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE},
        Storage::FileSystem::{
            FlushFileBuffers, FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX,
        },
        System::Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
        },
    };

    const BUFFER: u32 = 64 * 1024;

    pub(super) fn create(name: &[u16], first: bool) -> io::Result<OwnedHandle> {
        let open_mode = if first {
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE
        } else {
            PIPE_ACCESS_DUPLEX
        };
        // SAFETY: `name` is NUL-terminated and outlives the call; null security attributes take the defaults.
        let handle = unsafe {
            CreateNamedPipeW(
                name.as_ptr(),
                open_mode,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                BUFFER,
                BUFFER,
                0,
                std::ptr::null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a valid handle this function alone owns.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    /// Waits for a client; one that connected before the wait counts too.
    pub(super) fn connect(instance: &OwnedHandle) -> io::Result<()> {
        // SAFETY: a valid pipe handle, synchronous mode.
        if unsafe { ConnectNamedPipe(instance.as_raw_handle(), std::ptr::null_mut()) } != 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32) {
            return Ok(());
        }
        Err(error)
    }

    /// Closing the server end may drop a reply the client has not read yet.
    pub(super) fn flush(connection: &std::fs::File) {
        // SAFETY: a valid pipe handle.
        unsafe { FlushFileBuffers(connection.as_raw_handle()) };
    }
}
