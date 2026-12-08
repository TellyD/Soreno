use super::{Requests, Result, NOT_REGULAR};
use std::{collections::HashSet, io::Read, path::Path};

/// The first request of `kinds`, in that order, then by name.
pub(super) fn read_local_request(
    directory: &Path,
    kinds: &[Requests],
    skipped: &HashSet<String>,
) -> Result<Option<(Requests, String, Vec<u8>)>> {
    let names = std::fs::read_dir(directory)
        .map_err(|error| error.to_string())?
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !skipped.contains(name))
        .collect::<Vec<_>>();
    let Some((requests, name)) = kinds.iter().find_map(|&requests| {
        names
            .iter()
            .filter(|name| requests.stem(name).is_some())
            .min()
            .map(|name| (requests, name))
    }) else {
        return Ok(None);
    };
    let bytes = read_local_file(&directory.join(name), requests.limit())
        .map_err(|error| error.to_string())?;
    Ok(Some((requests, name.clone(), bytes)))
}

/// Reads at most one byte past the limit of a regular file, never through a symlink.
pub(super) fn read_local_file(path: &Path, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(
        &mut options,
        libc::O_NOFOLLOW | libc::O_NONBLOCK,
    );
    // Opens a symlink itself rather than its target, so the check below rejects it.
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(
        &mut options,
        windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
    );
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    #[cfg(windows)]
    let reparse_point = std::os::windows::fs::MetadataExt::file_attributes(&metadata)
        & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
        != 0;
    #[cfg(not(windows))]
    let reparse_point = false;
    if !metadata.is_file() || reparse_point {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            NOT_REGULAR,
        ));
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}
