use super::*;
use crate::agent_sessions::AgentSession;
use crate::kanban::KanbanIssueCreateInput;
use crate::project_git::test_fixtures::local_project;

const FILES_DIR: &str = "/tmp/soreno-cli-files/";
const IMAGE_NAME: &str = "0123456789abcdef0123456789abcdef.png";

struct Fixture {
    sessions: AgentSessions,
    directory: std::path::PathBuf,
    issue_id: String,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

/// A Claude session and a local issue whose description shows a Kanban image.
fn fixture() -> Fixture {
    let directory = std::env::temp_dir().join(format!(
        "soreno-cli-bridge-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap()
    ));
    let sessions = AgentSessions::open(&directory).unwrap();
    sessions
        .save_project(local_project("project", "Projet", &std::env::temp_dir()))
        .unwrap();
    sessions
        .save_session(AgentSession {
            id: "session".into(),
            project_id: "project".into(),
            name: "Agent".into(),
            custom_name: None,
            kind: "terminal".into(),
            service_id: None,
            working_directory: None,
            executable: "claude".into(),
            args: Vec::new(),
            created_at: "2026-01-01T00:00:00Z".into(),
            favorite: false,
            design: false,
            env: Default::default(),
        })
        .unwrap();
    let images = sessions.kanban_images_directory().to_owned();
    std::fs::create_dir_all(&images).unwrap();
    std::fs::write(images.join(IMAGE_NAME), b"\x89PNG image").unwrap();
    let issue_id = sessions
        .kanban(|db, _| {
            kanban::create_issue(
                db,
                KanbanIssueCreateInput {
                    team_id: kanban::default_team_id(db)?,
                    title: "Écran".into(),
                    description: Some(format!(
                        "Voir ![capture](asset://localhost/data/kanban-images/{IMAGE_NAME})"
                    )),
                    ..KanbanIssueCreateInput::default()
                },
            )
        })
        .unwrap()
        .id;
    Fixture {
        sessions,
        directory,
        issue_id,
    }
}

fn call(fixture: &Fixture, token: &str, command: Value) -> Response {
    let payload = json!({
        "version": MESSAGE_VERSION,
        "token": token,
        "filesDir": FILES_DIR,
        "command": command,
    });
    handle(&fixture.sessions, payload.to_string().as_bytes()).0
}

fn agent_call(fixture: &Fixture, command: Value) -> Response {
    call(fixture, &session_token("session"), command)
}

fn description(fixture: &Fixture) -> Option<String> {
    let id = fixture.issue_id.clone();
    fixture
        .sessions
        .kanban(move |db, _| kanban::load_issue(db, &id))
        .unwrap()
        .description
}

#[test]
fn tokens_of_other_or_unknown_sessions_are_denied() {
    let fixture = fixture();
    let show = json!({ "name": "issue-show", "id": "SOR-1" });
    let token = session_token("session");
    let last = if token.ends_with('0') { '1' } else { '0' };
    let forged = format!("{}{last}", &token[..token.len() - 1]);
    for token in [forged, session_token("deleted"), "session".into()] {
        assert_eq!(
            call(&fixture, &token, show.clone()).status,
            Status::Denied,
            "{token}"
        );
    }
    assert_eq!(agent_call(&fixture, show).status, Status::Ok);
}

#[test]
fn a_designer_only_reaches_its_board_frames() {
    let designer = Caller {
        session_id: "designer".into(),
        session_name: "Design".into(),
        project_id: "design".into(),
        designer: true,
        agent: "claude",
        board_id: Some("board".into()),
        linked_issue: None,
    };
    for command in [
        Command::IssueShow { id: None },
        Command::IssueList {
            status: None,
            project: None,
        },
        Command::IssueComment {
            id: Some("SOR-1".into()),
            body: "ok".into(),
        },
        Command::BoardList,
        Command::SessionCreate {
            agent: None,
            project: None,
            prompt: None,
        },
    ] {
        assert!(refusal(&designer, &command).is_some(), "{command:?}");
    }
    assert_eq!(
        refusal(&designer, &Command::FrameList { board: None }),
        None
    );
    let coder = Caller {
        designer: false,
        board_id: None,
        ..designer
    };
    assert_eq!(refusal(&coder, &Command::IssueShow { id: None }), None);
    assert_eq!(board(&coder).unwrap_err().status, Status::Denied);
}

fn two_boards() -> Fixture {
    let fixture = fixture();
    for (session, board, frame) in [
        ("designer-a", "board-a", "home"),
        ("designer-b", "board-b", "list"),
    ] {
        fixture
            .sessions
            .save_session(AgentSession {
                id: session.into(),
                project_id: "project".into(),
                name: board.into(),
                custom_name: None,
                kind: "terminal".into(),
                service_id: None,
                working_directory: None,
                executable: "claude".into(),
                args: Vec::new(),
                created_at: "2026-01-01T00:00:00Z".into(),
                favorite: false,
                design: true,
                env: Default::default(),
            })
            .unwrap();
        fixture
            .sessions
            .kanban(|db, _| {
                db.execute(
                    "INSERT INTO design_boards(id,name,session_id,created_at,updated_at) VALUES (?1,?1,?2,'t','t')",
                    [board, session],
                )
                .and_then(|_| db.execute(
                    "INSERT INTO design_frames(board_id,id,title,html,x,y,width,height,z,updated_at) VALUES (?1,?2,?2,'<p>x</p>',0,0,800,600,1,'t')",
                    [board, frame],
                ))
                .map_err(|error| error.to_string())
            })
            .unwrap();
    }
    fixture
}

#[test]
fn a_session_request_is_only_announced_and_an_invalid_one_never_is() {
    let fixture = fixture();
    let request = |agent: Value, project: Value, prompt: Value| {
        let payload = json!({
            "version": MESSAGE_VERSION,
            "token": session_token("session"),
            "filesDir": FILES_DIR,
            "command": { "name": "session-create", "agent": agent, "project": project, "prompt": prompt },
        });
        handle(&fixture.sessions, payload.to_string().as_bytes())
    };
    let sessions = || fixture.sessions.workspace().unwrap().sessions.len();
    let before = sessions();

    let (response, events) = request(Value::Null, Value::Null, json!(" \n"));
    assert_eq!(response.status, Status::Ok, "{}", response.text);
    let expected = |agent: &str, prompt: Value| {
        json!({
            "sessionId": "session",
            "sessionName": "Agent",
            "projectId": "project",
            "projectName": "Projet",
            "executable": agent,
            "prompt": prompt,
        })
    };
    assert_eq!(
        events,
        [(SESSION_CREATE_EVENT, expected("claude", Value::Null))]
    );
    let (_, events) = request(json!("omp"), json!("projet"), json!("Fix it"));
    assert_eq!(
        events,
        [(SESSION_CREATE_EVENT, expected("omp", json!("Fix it")))]
    );

    fixture
        .sessions
        .save_project(local_project("twin", "PROJET", &std::env::temp_dir()))
        .unwrap();
    let long = "a".repeat(SESSION_PROMPT_LIMIT + 1);
    for (agent, project, prompt, status) in [
        (json!("bash"), Value::Null, Value::Null, Status::Usage),
        (json!(""), Value::Null, Value::Null, Status::Usage),
        (Value::Null, json!("missing"), Value::Null, Status::NotFound),
        (Value::Null, json!("Projet"), Value::Null, Status::Usage),
        (Value::Null, Value::Null, json!(long), Status::Usage),
        (Value::Null, Value::Null, json!("a\0b"), Status::Usage),
    ] {
        let (response, events) = request(agent, project, prompt);
        assert_eq!(response.status, status, "{}", response.text);
        assert!(events.is_empty());
    }
    // The id tells homonyms apart.
    let (_, events) = request(Value::Null, json!("twin"), Value::Null);
    assert_eq!(events[0].1["projectId"], "twin");
    assert_eq!(sessions(), before);
}

fn parse_command(args: &str) -> Command {
    use soreno_cli::args::{parse, Parsed};

    let args = args
        .split_whitespace()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let Parsed::Call { command, .. } = parse(&args, &mut std::io::empty()).unwrap() else {
        panic!("expected a command");
    };
    command
}

#[test]
fn an_agent_deletes_only_on_its_linked_board_and_only_notifies_on_success() {
    let fixture = two_boards();
    let delete = |session: &str, args: &str| {
        let request = Request {
            version: MESSAGE_VERSION,
            token: session_token(session),
            files_dir: FILES_DIR.into(),
            command: parse_command(args),
        };
        handle(&fixture.sessions, &serde_json::to_vec(&request).unwrap())
    };
    let home = "design frame delete home";
    let (unlinked, events) = delete("session", home);
    assert_eq!(unlinked.status, Status::Denied);
    assert!(events.is_empty());

    fixture
        .sessions
        .link_design_session("session", "board-a")
        .unwrap();
    for session in ["session", "designer-a"] {
        let (denied, events) = delete(session, "design frame delete home --board board-b");
        assert_eq!(denied.status, Status::Denied);
        assert!(events.is_empty());
    }
    let (deleted, events) = delete("session", home);
    assert_eq!(deleted.status, Status::Ok, "{}", deleted.text);
    assert_eq!(deleted.json, json!({"id": "home", "boardId": "board-a"}));
    assert_eq!(
        events,
        [(DESIGN_FRAMES_EVENT, json!({"boardId": "board-a"}))]
    );

    let (missing, events) = delete("session", home);
    assert_eq!(missing.status, Status::NotFound);
    assert!(missing.text.contains("soreno design frame list"));
    assert!(events.is_empty());
    assert_eq!(
        delete("designer-b", "design frame delete list").0.status,
        Status::Ok
    );
    assert!(fixture
        .sessions
        .design_frames("board-b")
        .unwrap()
        .is_empty());
}

#[test]
fn web_import_requires_a_board_and_refuses_local_targets_before_downloading() {
    let fixture = two_boards();
    let command =
        parse_command("design frame asset --url https://127.0.0.1/image?width=300&fit=crop");
    let command = serde_json::to_value(command).unwrap();
    assert_eq!(agent_call(&fixture, command.clone()).status, Status::Denied);
    let response = call(&fixture, &session_token("designer-a"), command);
    assert_eq!(response.status, Status::Error);
    // Refused before any connection: a network error would carry another message.
    assert_eq!(response.text, web_image::INVALID_URL);
}

#[test]
fn an_imported_asset_survives_edits_undo_and_a_copy_to_another_board() {
    let fixture = two_boards();
    let designer = session_token("designer-a");
    let mut image = b"\x89PNG\r\n\x1a\n".to_vec();
    image.resize(600 * 1024, 1);
    let asset = json!({"name":"frame-asset","extension":"png","data":STANDARD.encode(&image)});
    assert_eq!(agent_call(&fixture, asset.clone()).status, Status::Denied);
    let imported = call(&fixture, &designer, asset);
    assert_eq!(imported.status, Status::Ok, "{}", imported.text);
    let html = format!("<html><img src='{}'></html>", imported.text);
    let put = json!({"name":"frame-put","id":"home","html":html});
    assert_eq!(
        call(&fixture, &session_token("designer-b"), put.clone()).status,
        Status::Error
    );
    assert_eq!(call(&fixture, &designer, put).status, Status::Ok);
    let shown = call(
        &fixture,
        &designer,
        json!({"name":"frame-show","id":"home"}),
    );
    assert_eq!(shown.text, html);
    let sessions = &fixture.sessions;
    let replacement: &[u8] = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;";
    let new_reference = sessions
        .cli_import_asset("designer-a", "board-a", None, replacement)
        .unwrap();
    let html = html.replace(&imported.text, &new_reference);
    let put = json!({"name":"frame-put","id":"home","html":html});
    assert_eq!(call(&fixture, &designer, put).status, Status::Ok);
    let hash = new_reference.strip_prefix("soreno-asset:").unwrap();
    sessions
        .duplicate_design_frame("board-b", "board-a", "home", None)
        .unwrap();
    sessions.delete_design_board("board-a").unwrap();
    let deleted = sessions
        .delete_design_frame("board-b", "home", None)
        .unwrap();
    assert_eq!(sessions.restore_design_frame(deleted).unwrap().html, html);
    assert_eq!(
        sessions.design_asset("board-b", hash).unwrap(),
        ("image/gif".into(), replacement.to_vec())
    );
}

fn png(fill: u8) -> Vec<u8> {
    let mut image = b"\x89PNG\r\n\x1a\n".to_vec();
    image.resize(64, fill);
    image
}

fn import(fixture: &Fixture, session: &str, board: &str, image: &[u8]) -> Response {
    call(
        fixture,
        &session_token(session),
        json!({"name":"frame-asset","extension":"png","data":STANDARD.encode(image),"board":board}),
    )
}

#[test]
fn an_asset_import_is_refused_once_the_link_changed_during_its_transfer() {
    let fixture = two_boards();
    let sessions = &fixture.sessions;
    sessions.link_design_session("session", "board-a").unwrap();
    let linked = agent_call(&fixture, json!({"name":"linked-board"}));
    assert_eq!(linked.text, "board-a");
    sessions.link_design_session("session", "board-b").unwrap();
    let image = png(1);
    let refused = import(&fixture, "session", &linked.text, &image);
    assert_eq!(refused.status, Status::Denied, "{}", refused.text);
    let imported = import(&fixture, "session", "board-b", &image);
    assert_eq!(imported.status, Status::Ok, "{}", imported.text);
    let hash = imported.text.strip_prefix("soreno-asset:").unwrap();
    assert!(sessions.design_asset("board-a", hash).is_err());
    assert_eq!(sessions.design_asset("board-b", hash).unwrap().1, image);
}

#[test]
fn a_coding_agent_exports_only_an_asset_a_readable_frame_uses() {
    let fixture = two_boards();
    let image = png(1);
    let reference = import(&fixture, "designer-b", "board-b", &image).text;
    let unused = import(&fixture, "designer-b", "board-b", &png(2)).text;
    let html = format!("<html><img src='{reference}'></html>");
    let put = json!({"name":"frame-put","id":"list","html":html});
    assert_eq!(
        call(&fixture, &session_token("designer-b"), put).status,
        Status::Ok
    );
    let export = |session: &str, args: &str| {
        let request = Request {
            version: MESSAGE_VERSION,
            token: session_token(session),
            files_dir: FILES_DIR.into(),
            command: parse_command(args),
        };
        handle(&fixture.sessions, &serde_json::to_vec(&request).unwrap()).0
    };
    let exported = export(
        "session",
        &format!("design frame export list --asset {reference} --board board-b"),
    );
    assert_eq!(exported.status, Status::Ok, "{}", exported.text);
    let name = format!("{}.png", reference.strip_prefix("soreno-asset:").unwrap());
    assert_eq!(exported.text, format!("{FILES_DIR}{name}"));
    assert_eq!(exported.files.len(), 1);
    assert_eq!(exported.files[0].name, name);
    assert_eq!(STANDARD.decode(&exported.files[0].data).unwrap(), image);

    fixture
        .sessions
        .link_design_session("session", "board-a")
        .unwrap();
    for args in [
        // Imported on the board, but no frame uses it.
        format!("design frame export list --asset {unused} --board board-b"),
        // The linked board has no frame "list".
        format!("design frame export list --asset {reference}"),
        "design frame export list --asset soreno-asset:zz --board board-b".into(),
        format!(
            "design frame export list --asset {} --board board-b",
            &reference[13..]
        ),
    ] {
        let missing = export("session", &args);
        assert_eq!(missing.status, Status::NotFound, "{args}");
        assert!(missing.files.is_empty());
    }
    let designer = export(
        "designer-b",
        &format!("design frame export list --asset {reference}"),
    );
    assert_eq!(designer.status, Status::Denied);
    assert!(designer.files.is_empty());
}

#[test]
fn an_agent_reads_any_board_but_a_designer_only_its_own() {
    let fixture = two_boards();
    let boards = agent_call(&fixture, json!({ "name": "board-list" }));
    assert_eq!(
        boards.json.as_array().map(Vec::len),
        Some(2),
        "{}",
        boards.text
    );
    let show = |token: &str, board: &str, frame: &str| {
        call(
            &fixture,
            token,
            json!({ "name": "frame-show", "id": frame, "board": board }),
        )
    };
    // The agent is linked to no board, yet reads both; a shown frame stays raw HTML for drafts.
    assert_eq!(
        show(&session_token("session"), "board-b", "list").text,
        "<p>x</p>"
    );
    let list = |token: &str, board: &str| {
        call(
            &fixture,
            token,
            json!({ "name": "frame-list", "board": board }),
        )
    };
    // Only a coding agent is told how to implement the mockups.
    let agent = session_token("session");
    let designer = session_token("designer-a");
    let note = AgentSessions::cli_mockups_note();
    let listed = list(&agent, "board-b").text;
    assert!(listed.contains(note));
    let example = listed
        .split('`')
        .find_map(|part| part.strip_prefix("soreno "))
        .unwrap();
    assert!(matches!(
        parse_command(&example.replace("<id>", "--help")),
        Command::FrameShow { id, board: Some(board) } if id == "--help" && board == "board-b"
    ));
    assert!(!list(&designer, "board-a").text.contains(note));
    assert_eq!(show(&agent, "missing", "list").status, Status::NotFound);
    assert_eq!(show(&designer, "board-a", "home").status, Status::Ok);
    assert_eq!(show(&designer, "board-b", "list").status, Status::Denied);
    assert_eq!(
        call(&fixture, &designer, json!({ "name": "board-list" })).status,
        Status::Denied
    );
    // Even for `--board=`, a designer must not learn whether another board exists.
    for board in ["missing", ""] {
        assert_eq!(list(&agent, board).status, Status::NotFound);
        assert_eq!(list(&designer, board).status, Status::Denied);
    }
    fixture
        .sessions
        .delete_design_frame("board-b", "list", None)
        .unwrap();
    assert_eq!(list(&agent, "board-b").status, Status::Ok);
}

#[test]
fn an_update_from_a_stale_revision_is_refused_and_a_current_one_applied() {
    let fixture = fixture();
    let shown = agent_call(&fixture, json!({ "name": "issue-show", "id": "sor-1" }));
    let revision = shown.json["revision"].as_str().unwrap().to_owned();
    let before = description(&fixture);
    let update = |revision: &str| {
        agent_call(
            &fixture,
            json!({
                "name": "issue-update",
                "id": "SOR-1",
                "description": "Nouveau texte",
                "expectRevision": revision,
            }),
        )
    };
    let stale = update("2000-01-01T00:00:00.000Z");
    assert_eq!(stale.status, Status::Conflict, "{}", stale.text);
    assert_eq!(description(&fixture), before);

    let applied = update(&revision);
    assert_eq!(applied.status, Status::Ok, "{}", applied.text);
    assert_eq!(description(&fixture).as_deref(), Some("Nouveau texte"));
    assert_ne!(applied.json["revision"], revision.as_str());
    // The revision `show` gave is spent: a second edit from it would overwrite this one.
    assert_eq!(update(&revision).status, Status::Conflict);
}

#[test]
fn update_moves_the_issue_to_a_status_named_in_any_case() {
    let fixture = fixture();
    let id = fixture.issue_id.clone();
    let (state_id, states) = fixture
        .sessions
        .kanban(move |db, _| {
            Ok((
                kanban::load_issue(db, &id)?.state_id,
                kanban::load_board(db)?.states,
            ))
        })
        .unwrap();
    let target = states.iter().find(|state| state.id != state_id).unwrap();
    let current_state = || {
        let id = fixture.issue_id.clone();
        fixture
            .sessions
            .kanban(move |db, _| kanban::load_issue(db, &id))
            .unwrap()
            .state_id
    };
    let update = |status: &str| {
        let shown = agent_call(&fixture, json!({ "name": "issue-show", "id": "SOR-1" }));
        agent_call(
            &fixture,
            json!({
                "name": "issue-update",
                "id": "SOR-1",
                "status": status,
                "expectRevision": shown.json["revision"],
            }),
        )
    };

    let unknown = update("Nowhere");
    assert_eq!(unknown.status, Status::Usage, "{}", unknown.text);
    assert!(unknown.text.contains(&target.name), "{}", unknown.text);
    assert_eq!(current_state(), state_id);

    let moved = update(&format!(" {} ", target.name.to_uppercase()));
    assert_eq!(moved.status, Status::Ok, "{}", moved.text);
    assert_eq!(current_state(), target.id);
    assert_eq!(moved.json["status"], target.name.as_str());
}

#[test]
fn shown_image_paths_turn_back_into_their_original_url_on_write() {
    let fixture = fixture();
    let original = description(&fixture).unwrap();
    let shown = agent_call(&fixture, json!({ "name": "issue-show" , "id": "SOR-1" }));
    assert_eq!(shown.files.len(), 1, "{}", shown.text);
    let shown_description = shown.json["description"].as_str().unwrap().to_owned();
    let path = format!("{FILES_DIR}{}", shown.files[0].name);
    assert!(shown_description.contains(&path), "{shown_description}");
    assert!(
        !shown_description.contains("asset://"),
        "{shown_description}"
    );

    let unknown = agent_call(
        &fixture,
        json!({
            "name": "issue-update",
            "id": "SOR-1",
            "description": format!("{shown_description}\n![autre]({FILES_DIR}SOR-1-000000000000.png)"),
            "expectRevision": shown.json["revision"],
        }),
    );
    assert_eq!(unknown.status, Status::Error, "{}", unknown.text);
    assert_eq!(description(&fixture).as_deref(), Some(original.as_str()));

    let updated = agent_call(
        &fixture,
        json!({
            "name": "issue-update",
            "id": "SOR-1",
            "description": format!("{shown_description}\nSuite."),
            "expectRevision": shown.json["revision"],
        }),
    );
    assert_eq!(updated.status, Status::Ok, "{}", updated.text);
    assert_eq!(description(&fixture), Some(format!("{original}\nSuite.")));
}

#[test]
fn agent_comments_are_signed_and_description_edits_add_none() {
    let fixture = fixture();
    let commented = agent_call(
        &fixture,
        json!({ "name": "issue-comment", "id": "SOR-1", "body": "  Fait.  " }),
    );
    assert_eq!(commented.status, Status::Ok, "{}", commented.text);
    let updated = agent_call(
        &fixture,
        json!({
            "name": "issue-update",
            "id": "SOR-1",
            "description": "Autre",
            "expectRevision": commented.json["revision"],
        }),
    );
    assert_eq!(updated.status, Status::Ok, "{}", updated.text);
    let id = fixture.issue_id.clone();
    let comments = fixture
        .sessions
        .kanban(move |db, _| kanban::load_issue(db, &id))
        .unwrap()
        .comments
        .into_iter()
        .map(|comment| comment.body)
        .collect::<Vec<_>>();
    assert_eq!(comments, ["Fait.\n\n— claude via Soreno"]);
}

#[test]
fn an_agent_deletes_one_comment_by_the_id_show_prints_or_all() {
    let fixture = fixture();
    for body in ["Fait.", "Encore."] {
        agent_call(
            &fixture,
            json!({ "name": "issue-comment", "id": "SOR-1", "body": body }),
        );
    }
    let shown = agent_call(&fixture, json!({ "name": "issue-show", "id": "SOR-1" }));
    let comment = shown.json["comments"][0]["id"].as_str().unwrap().to_owned();
    assert!(shown.text.contains(&comment), "{}", shown.text);
    let delete = json!({ "name": "issue-delete-comment", "id": "SOR-1", "comment": comment });
    let deleted = agent_call(&fixture, delete.clone());
    assert_eq!(
        deleted.json["deleted"],
        json!([comment]),
        "{}",
        deleted.text
    );
    assert_eq!(agent_call(&fixture, delete).status, Status::NotFound);
    let all = json!({ "name": "issue-delete-comment", "id": "SOR-1", "comment": null });
    let deleted = agent_call(&fixture, all.clone());
    assert_eq!(
        deleted.json["deleted"].as_array().unwrap().len(),
        1,
        "{}",
        deleted.text
    );
    let id = fixture.issue_id.clone();
    let left = fixture
        .sessions
        .kanban(move |db, _| kanban::load_issue(db, &id))
        .unwrap()
        .comments;
    assert!(left.is_empty());
    assert_eq!(agent_call(&fixture, all).status, Status::Ok);
}

#[test]
fn a_local_issue_sharing_the_linked_linear_identifier_is_named_by_its_id() {
    let fixture = fixture();
    let caller = Caller {
        session_id: "session".into(),
        session_name: "Agent".into(),
        project_id: "project".into(),
        designer: false,
        agent: "claude",
        board_id: None,
        linked_issue: Some(CreatedIssue {
            id: "linear-uuid".into(),
            identifier: "SOR-1".into(),
            source: kanban::KanbanSource::Linear,
        }),
    };
    let shown = issues::show(
        &fixture.sessions,
        &caller,
        Some(&fixture.issue_id),
        FILES_DIR,
    )
    .unwrap_or_else(|failure| panic!("{}", failure.text));
    assert_eq!(shown.json["identifier"], "SOR-1");
    // `SOR-1` would reach the linked Linear issue: the hint must lead back to this one.
    assert!(
        shown
            .text
            .contains(&format!("soreno issue update {} ", fixture.issue_id)),
        "{}",
        shown.text
    );
}

#[cfg(unix)]
#[test]
fn socket_directory_cleanup_removes_only_dead_sockets_and_refuses_a_link() {
    let root = std::env::temp_dir().join(format!(
        "soreno-cli-listener-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap()
    ));
    let directory = root.join("cli");
    std::fs::create_dir_all(&directory).unwrap();
    let dead = directory.join("1.sock");
    drop(std::os::unix::net::UnixListener::bind(&dead).unwrap());
    let file = directory.join("notes.sock");
    std::fs::write(&file, "keep").unwrap();

    listener::prepare_directory(&directory).unwrap();
    assert!(!dead.exists());
    assert!(file.exists());

    let link = root.join("link");
    std::os::unix::fs::symlink(&directory, &link).unwrap();
    assert!(listener::prepare_directory(&link).is_err());
    let _ = std::fs::remove_dir_all(&root);
}
