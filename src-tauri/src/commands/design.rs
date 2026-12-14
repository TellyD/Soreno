use super::agents::{blocking, notify_reply};
use crate::agent_sessions::{
    AgentSessionMessage, DesignBoard, DesignConversationEntry, DesignFrame, DesignLaunch,
};
use tauri::AppHandle;

#[tauri::command]
pub(crate) async fn design_boards(app: AppHandle) -> Result<Vec<DesignBoard>, String> {
    blocking(app, |state| state.design_boards()).await
}

#[tauri::command]
pub(crate) async fn design_create_board(
    app: AppHandle,
    name: String,
    auto_named: bool,
    project_id: Option<String>,
    executable: String,
    effort: Option<String>,
    model: Option<String>,
    skills: Vec<String>,
) -> Result<DesignBoard, String> {
    blocking(app, move |state| {
        state.create_design_board(
            &name,
            auto_named,
            project_id.as_deref(),
            &executable,
            DesignLaunch {
                effort: effort.as_deref(),
                model: model.as_deref(),
                skills: &skills,
            },
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_rename_board(
    app: AppHandle,
    board_id: String,
    name: String,
) -> Result<DesignBoard, String> {
    blocking(app, move |state| {
        state.rename_design_board(&board_id, &name)
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_set_board_launch(
    app: AppHandle,
    board_id: String,
    effort: Option<String>,
    model: Option<String>,
    skills: Vec<String>,
) -> Result<DesignBoard, String> {
    blocking(app, move |state| {
        state.set_design_board_launch(
            &board_id,
            DesignLaunch {
                effort: effort.as_deref(),
                model: model.as_deref(),
                skills: &skills,
            },
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_delete_board(app: AppHandle, board_id: String) -> Result<(), String> {
    blocking(app, move |state| state.delete_design_board(&board_id)).await
}

#[tauri::command]
pub(crate) async fn design_frames(
    app: AppHandle,
    board_id: String,
) -> Result<Vec<DesignFrame>, String> {
    blocking(app, move |state| state.design_frames(&board_id)).await
}

#[tauri::command]
pub(crate) async fn design_conversation(
    app: AppHandle,
    board_id: String,
) -> Result<Vec<DesignConversationEntry>, String> {
    blocking(app, move |state| state.design_conversation(&board_id)).await
}

#[tauri::command]
pub(crate) async fn design_update_frame(
    app: AppHandle,
    board_id: String,
    frame_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    z: i64,
) -> Result<DesignFrame, String> {
    blocking(app, move |state| {
        state.update_design_frame(&board_id, &frame_id, x, y, width, height, z)
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_duplicate_frame(
    app: AppHandle,
    board_id: String,
    frame_id: String,
    source_board_id: Option<String>,
    position: Option<(f64, f64)>,
) -> Result<DesignFrame, String> {
    blocking(app, move |state| {
        let source = source_board_id.as_deref().unwrap_or(&board_id);
        state.duplicate_design_frame(&board_id, source, &frame_id, position)
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_delete_frame(
    app: AppHandle,
    board_id: String,
    frame_id: String,
) -> Result<DesignFrame, String> {
    blocking(app, move |state| {
        state.delete_design_frame(&board_id, &frame_id, None)
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_restore_frame(
    app: AppHandle,
    frame: DesignFrame,
) -> Result<DesignFrame, String> {
    blocking(app, move |state| state.restore_design_frame(frame)).await
}

#[tauri::command]
pub(crate) async fn design_link_session(
    app: AppHandle,
    session_id: String,
    board_id: String,
) -> Result<(), String> {
    blocking(app, move |state| {
        state.link_design_session(&session_id, &board_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_unlink_session(
    app: AppHandle,
    session_id: String,
) -> Result<(), String> {
    blocking(app, move |state| state.unlink_design_session(&session_id)).await
}

#[tauri::command]
pub(crate) async fn design_send_to_session(
    app: AppHandle,
    session_id: String,
    board_id: String,
) -> Result<AgentSessionMessage, String> {
    let worker_app = app.clone();
    let worker_session = session_id.clone();
    let (message, start_worker) = blocking(app, move |state| {
        state.send_design_to_session(&session_id, &board_id)
    })
    .await?;
    notify_reply(&worker_app, &worker_session, true, start_worker);
    Ok(message)
}

#[tauri::command]
pub(crate) async fn design_omp_skills(
    app: AppHandle,
    project_id: Option<String>,
) -> Result<Vec<crate::agent_sessions::DesignSkill>, String> {
    blocking(app, move |state| {
        state.design_omp_skills(project_id.as_deref())
    })
    .await
}
