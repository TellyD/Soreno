use crate::project_link::{self, SshProjectLink};

#[tauri::command]
pub(crate) fn take_project_link() -> Option<SshProjectLink> {
    project_link::take()
}
