use super::ProjectFileError;

pub(super) fn invalid_path() -> ProjectFileError {
    ProjectFileError::new(
        "invalidPath",
        "The path must stay relative to the project folder.",
    )
}

pub(super) fn too_large() -> ProjectFileError {
    ProjectFileError::new("tooLarge", "This file exceeds the 1 MiB limit.")
}

pub(super) fn image_too_large() -> ProjectFileError {
    ProjectFileError::new(
        "imageTooLarge",
        "Images are limited to 32 MiB, or 8 MiB in an SSH project.",
    )
}

pub(super) fn media_too_large() -> ProjectFileError {
    ProjectFileError::new(
        "mediaTooLarge",
        "Videos and sounds are limited to 100 MiB, or 8 MiB in an SSH project.",
    )
}

pub(super) fn conflict() -> ProjectFileError {
    ProjectFileError::new(
        "conflict",
        "This file changed since it was opened. Reload it before saving.",
    )
}

pub(super) fn exists() -> ProjectFileError {
    ProjectFileError::new("exists", "A file or folder with this name already exists.")
}

pub(super) fn symlink_error() -> ProjectFileError {
    ProjectFileError::new(
        "symlink",
        "Symbolic links cannot be accessed from the explorer.",
    )
}

pub(super) fn not_directory() -> ProjectFileError {
    ProjectFileError::new("notDirectory", "The requested path is not a folder.")
}

pub(super) fn not_file() -> ProjectFileError {
    ProjectFileError::new("notFile", "The requested path is not a regular file.")
}

pub(super) fn pasted_directory() -> ProjectFileError {
    ProjectFileError::new("pastedDirectory", "Only files can be pasted, not folders.")
}

pub(super) fn paste_too_large() -> ProjectFileError {
    ProjectFileError::new(
        "pasteTooLarge",
        "Files pasted into an SSH project are limited to 32 MiB.",
    )
}

pub(super) fn download_too_large() -> ProjectFileError {
    ProjectFileError::new(
        "downloadTooLarge",
        "Files downloaded from an SSH project are limited to 8 MiB.",
    )
}
