use std::path::PathBuf;

use tauri::AppHandle;

use crate::log_file;

const WEBVIEW_ERROR_LIMIT: usize = 16 * 1024;

#[tauri::command]
pub(crate) async fn log_webview_error(app: AppHandle, message: String) -> Result<(), String> {
    let path = log_file::path(&app, log_file::CRASH_LOG_FILE)?;
    let version = app.package_info().version.to_string();
    let message: String = message
        .chars()
        .filter(|character| matches!(character, '\n' | '\t') || !character.is_control())
        .take(WEBVIEW_ERROR_LIMIT)
        .collect();
    super::run_blocking(move || {
        log_file::append(&path, &format!("webview version={version} {message}"));
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn open_log_directory(app: AppHandle) -> Result<(), String> {
    open_directory(log_file::directory(&app)?).await
}

#[tauri::command]
pub(crate) async fn open_data_directory(app: AppHandle) -> Result<(), String> {
    open_directory(crate::app_state::app_data_dir(&app)?).await
}

async fn open_directory(directory: PathBuf) -> Result<(), String> {
    super::run_blocking(move || {
        tauri_plugin_opener::open_path(directory, None::<&str>).map_err(|error| error.to_string())
    })
    .await
}
