use super::agents::{blocking, notify_reply};
use crate::agent_sessions::{
    AgentSessionMessage, AgentSessions, DesignBoard, DesignConversationEntry, DesignFrame,
    DesignFrameEdit, DesignFrameGeometry, DesignFrameHtmlChange, DesignLaunch, DesignPasteSource,
};
use std::sync::mpsc::TrySendError;
use tauri::{
    http::{Request, Response},
    AppHandle, Manager, UriSchemeContext, UriSchemeResponder, Wry,
};

// Allow bursts on large boards without retaining unbounded responders behind the database lock.
const MEDIA_QUEUE: usize = 4096;

// One reader for the shared SQLite connection, not a blocking task per image.
pub(crate) fn media_handler(
) -> impl Fn(UriSchemeContext<'_, Wry>, Request<Vec<u8>>, UriSchemeResponder) + Send + Sync + 'static
{
    let (send, receive) =
        std::sync::mpsc::sync_channel::<(AppHandle, String, UriSchemeResponder)>(MEDIA_QUEUE);
    std::thread::spawn(move || {
        for (app, path, responder) in receive {
            responder.respond(asset_response(
                app.try_state::<AgentSessions>().as_deref(),
                &path,
            ));
        }
    });
    move |context, request, responder| {
        let Some(path) = media_path(&request) else {
            responder.respond(status(404));
            return;
        };
        // Full or closed queue: answer now rather than hold the request.
        if let Err(
            TrySendError::Full((_, _, responder)) | TrySendError::Disconnected((_, _, responder)),
        ) = send.try_send((context.app_handle().clone(), path, responder))
        {
            responder.respond(status(503));
        }
    }
}

fn status(code: u16) -> Response<Vec<u8>> {
    Response::builder().status(code).body(Vec::new()).unwrap()
}

/// `/<board id>/<sha-256>` from a plain GET, before anything is queued.
fn media_path(request: &Request<Vec<u8>>) -> Option<String> {
    let uri = request.uri();
    (request.method() == "GET" && uri.query().is_none() && uri.path().len() == 1 + 32 + 1 + 64)
        .then(|| uri.path().to_owned())
}

/// Only board-owned bytes, never a filesystem path. Sandboxed frames have an opaque origin.
fn asset_response(state: Option<&AgentSessions>, path: &str) -> Response<Vec<u8>> {
    let asset = path
        .strip_prefix('/')
        .and_then(|path| path.split_once('/'))
        .and_then(|(board, hash)| state?.design_asset(board, hash).ok());
    let Some((mime, bytes)) = asset else {
        return status(404);
    };
    Response::builder()
        .header("Content-Type", mime)
        .header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        )
        .header("X-Content-Type-Options", "nosniff")
        .header("Access-Control-Allow-Origin", "null")
        .header("Cache-Control", "private, no-store")
        .body(bytes)
        .unwrap()
}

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
    preview: Option<bool>,
) -> Result<Vec<DesignFrame>, String> {
    blocking(app, move |state| {
        if preview.unwrap_or_default() {
            state.design_preview(&board_id)
        } else {
            state.design_frames(&board_id)
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn design_conversation(
    app: AppHandle,
    board_id: String,
) -> Result<Vec<DesignConversationEntry>, String> {
    blocking(app, move |state| state.design_conversation(&board_id)).await
}

#[tauri::command]
pub(crate) async fn design_update_frames(
    app: AppHandle,
    frames: Vec<DesignFrameEdit>,
) -> Result<Vec<DesignFrameGeometry>, String> {
    blocking(app, move |state| state.update_design_frames(frames)).await
}

#[tauri::command]
pub(crate) async fn design_edit_frame_html(
    app: AppHandle,
    board_id: String,
    changes: Vec<DesignFrameHtmlChange>,
    source: Option<DesignPasteSource>,
) -> Result<(), String> {
    blocking(app, move |state| {
        state.edit_design_frame_html(&board_id, changes, source)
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

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\npixels";

    fn get(uri: &str) -> Request<Vec<u8>> {
        Request::builder().uri(uri).body(Vec::new()).unwrap()
    }

    /// What the webview receives for a request, without the queue in between.
    fn serve(state: &AgentSessions, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        media_path(&request).map_or_else(|| status(404), |path| asset_response(Some(state), &path))
    }

    #[test]
    fn media_serves_only_the_board_own_assets_to_opaque_frames() {
        let root = crate::agent_sessions::tests::unique_temp_path("soreno-design-media");
        let state = AgentSessions::open(&root).unwrap();
        state
            .save_project(crate::project_git::test_fixtures::local_project(
                "project",
                "Projet",
                &std::env::temp_dir(),
            ))
            .unwrap();
        let board = || {
            state
                .create_design_board(
                    "Design",
                    false,
                    Some("project"),
                    "claude",
                    DesignLaunch::default(),
                )
                .unwrap()
        };
        let (owner, other) = (board(), board());
        let hash = state
            .cli_import_asset(&owner.session_id, &owner.id, Some("png"), PNG)
            .unwrap()
            .strip_prefix("soreno-asset:")
            .unwrap()
            .to_owned();
        let url = |board: &str| format!("design-media://localhost/{board}/{hash}");

        let response = serve(&state, get(&url(&owner.id)));
        assert_eq!(response.status(), 200);
        assert_eq!(response.body(), PNG);
        let headers = response.headers();
        assert_eq!(headers["Content-Type"], "image/png");
        assert_eq!(headers["Access-Control-Allow-Origin"], "null");
        assert_eq!(headers["X-Content-Type-Options"], "nosniff");
        assert!(headers["Content-Security-Policy"]
            .to_str()
            .unwrap()
            .ends_with("; sandbox"));

        let refused = [
            get(&url(&other.id)),
            get(&format!("{}?v=1", url(&owner.id))),
            get(&format!(
                "design-media://localhost/{}/{}",
                owner.id,
                "0".repeat(64)
            )),
            get(&format!(
                "design-media://localhost/{}/{hash}",
                "../".repeat(10) + ".."
            )),
            get(&format!("design-media://localhost/{}", "a".repeat(97))),
            Request::builder()
                .method("POST")
                .uri(url(&owner.id))
                .body(Vec::new())
                .unwrap(),
        ];
        for request in refused {
            let uri = request.uri().to_string();
            let response = serve(&state, request);
            assert_eq!(response.status(), 404, "{uri}");
            assert!(response.body().is_empty(), "{uri}");
        }
        drop(state);
        let _ = std::fs::remove_dir_all(root);
    }
}
