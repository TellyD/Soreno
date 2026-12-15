use super::chunks::CHUNKED_LIMIT;
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;
use serde_json::json;

fn chunk(id: &str, index: u64, count: u64, byte_length: usize, data: &[u8]) -> Value {
    json!({
        "type": "rpc_chunk",
        "chunkId": id,
        "index": index,
        "count": count,
        "byteLength": byte_length,
        "data": STANDARD.encode(data),
    })
}

#[test]
fn chunks_in_order_reassemble_one_object() {
    let object = br#"{"type":"response","id":"view-1","success":true}"#;
    let (head, tail) = object.split_at(10);
    let mut pending = None;
    assert_eq!(
        reassemble(&mut pending, &chunk("a", 0, 2, object.len(), head)),
        Ok(None)
    );
    assert_eq!(
        reassemble(&mut pending, &chunk("a", 1, 2, object.len(), tail)),
        Ok(Some(String::from_utf8(object.to_vec()).unwrap()))
    );
    assert!(pending.is_none());
}

#[test]
fn interleaved_oversized_or_mismeasured_chunks_are_refused() {
    let object = br#"{"type":"x"}"#;
    let (head, tail) = object.split_at(4);
    let mut pending = None;
    reassemble(&mut pending, &chunk("a", 0, 2, object.len(), head)).unwrap();
    assert!(reassemble(&mut pending, &chunk("b", 1, 2, object.len(), tail)).is_err());
    assert!(pending.is_none(), "a refused sequence is dropped");

    reassemble(&mut pending, &chunk("a", 0, 2, object.len(), head)).unwrap();
    assert!(reassemble(&mut pending, &chunk("b", 0, 2, object.len(), head)).is_err());

    assert!(reassemble(&mut pending, &chunk("c", 0, 2, CHUNKED_LIMIT + 1, head)).is_err());
    assert!(reassemble(&mut pending, &chunk("d", 0, 1, object.len() - 1, object)).is_err());
    assert!(reassemble(&mut pending, &chunk("e", 0, 1, object.len() + 1, object)).is_err());
    assert!(reassemble(&mut pending, &chunk("f", 1, 2, object.len(), tail)).is_err());
    assert!(reassemble(&mut pending, &chunk("g", 0, 1, 2, b"[]")).is_err());
}

fn handle(state: &mut State, record: Value) -> Handling {
    state.handle(&record, &record.to_string(), false)
}
const FORWARD: Handling = Handling {
    forward: true,
    refresh: false,
    rename: false,
};

#[test]
fn a_model_omp_cannot_restore_reaches_the_exit_and_only_a_named_model_launches() {
    let mut state = State::default();
    handle(
        &mut state,
        json!({ "type": "notice", "level": "error", "message": "Disk full", "source": "session-persistence" }),
    );
    assert!(!state.exit_record().contains("modelRestore"));
    let message = "Could not restore model moonshot/kimi-k2";
    assert_eq!(
        handle(
            &mut state,
            json!({ "type": "notice", "level": "error", "message": message, "source": "session-model-restore" }),
        ),
        FORWARD
    );
    let exit: Value = serde_json::from_str(&state.exit_record()).unwrap();
    assert_eq!(exit["modelRestore"], message);

    assert_eq!(
        launch_model("moonshot/kimi-k2").unwrap(),
        "moonshot/kimi-k2"
    );
    for invalid in ["", "kimi-k2", "/kimi-k2", "moonshot/", "--help/x", "a/b\nc"] {
        assert!(launch_model(invalid).is_err(), "{invalid:?}");
    }
}

#[test]
fn working_follows_runs_until_the_session_settles() {
    let mut state = State::default();
    handle(&mut state, json!({ "type": "agent_start" }));
    assert!(state.working);
    handle(
        &mut state,
        json!({ "type": "prompt_result", "id": "view-1", "sessionSettled": false }),
    );
    assert!(state.working);
    assert_eq!(
        handle(&mut state, json!({ "type": "session_settled" })),
        Handling {
            forward: true,
            refresh: true,
            rename: false,
        }
    );
    assert!(!state.working);
    handle(&mut state, json!({ "type": "agent_start" }));
    handle(
        &mut state,
        json!({ "type": "prompt_result", "id": "view-2", "sessionSettled": true }),
    );
    assert!(!state.working);
    // A host attaching mid-run learns it from the run's state.
    let settled = |settled: bool| {
        json!({ "type": "response", "id": "soreno-host-state-1", "command": "get_state", "success": true,
            "data": { "sessionId": "s", "isSettled": settled } })
    };
    handle(&mut state, settled(false));
    assert!(state.working);
    handle(&mut state, settled(true));
    assert!(!state.working);
}

#[test]
fn backlog_records_update_the_state_but_reach_neither_the_view_nor_omp() {
    let dialog = |id: &str| json!({ "type": "extension_ui_request", "id": id, "method": "confirm", "title": "?" });
    let mut state = State::default();
    for record in [
        dialog("cancelled"),
        json!({ "type": "extension_ui_request", "id": "c", "method": "cancel", "targetId": "cancelled" }),
        json!({ "type": "response", "id": "soreno-host-state-1", "command": "get_state", "success": true,
            "data": { "sessionId": "old", "sessionFile": "/tmp/old.jsonl", "isSettled": true } }),
        json!({ "type": "notice", "source": "session-model-restore", "message": "Modèle absent." }),
        json!({ "type": "agent_start" }),
        dialog("pending"),
        dialog("pending"),
        json!({ "type": "session_info_update" }),
        json!({ "type": "agent_end", "messages": [{ "role": "assistant", "content": "Fait." }] }),
    ] {
        assert_eq!(
            state.handle(&record, &record.to_string(), true),
            Handling {
                forward: false,
                refresh: false,
                rename: false,
            }
        );
    }
    let ids: Vec<&str> = state.dialogs.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, ["pending"]);
    assert!(state.working);
    assert_eq!(state.conversation.unwrap().session_id, "old");
    assert_eq!(state.model_restore.as_deref(), Some("Modèle absent."));
    assert_eq!(state.last_message.as_deref(), Some("Fait."));
}

#[test]
fn dialogs_await_until_answered_cancelled_or_settled() {
    let dialog = |id: &str, method: &str| json!({ "type": "extension_ui_request", "id": id, "method": method, "title": "?" });
    let mut state = State::default();
    for (id, method) in [
        ("1", "select"),
        ("2", "ask"),
        ("3", "confirm"),
        ("5", "form"),
    ] {
        assert_eq!(handle(&mut state, dialog(id, method)), FORWARD);
    }
    handle(&mut state, dialog("4", "notify"));
    assert_eq!(state.dialogs.len(), 4);
    handle(
        &mut state,
        json!({ "type": "extension_ui_request", "id": "c", "method": "cancel", "targetId": "2" }),
    );
    let ids: Vec<&str> = state.dialogs.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, ["1", "3", "5"]);
    handle(&mut state, json!({ "type": "session_settled" }));
    assert!(state.dialogs.is_empty());
}

#[test]
fn a_yielded_agent_end_gives_the_last_assistant_text() {
    let mut state = State::default();
    let reply = json!({
        "role": "assistant",
        "content": [{ "type": "thinking", "thinking": "hmm" }, { "type": "text", "text": "Fait." }],
    });
    handle(
        &mut state,
        json!({ "type": "agent_end", "yielded": false, "messages": [reply] }),
    );
    assert_eq!(state.last_message, None);
    for intermediate in [
        json!({ "isTerminal": false }),
        json!({ "willContinue": true }),
    ] {
        let mut end = json!({ "type": "agent_end", "messages": [reply] });
        end.as_object_mut()
            .unwrap()
            .extend(intermediate.as_object().unwrap().clone());
        handle(&mut state, end);
        assert_eq!(state.last_message, None);
    }
    handle(
        &mut state,
        json!({ "type": "agent_end", "messages": [{ "role": "user", "content": "x" }, reply] }),
    );
    assert_eq!(state.last_message.as_deref(), Some("Fait."));
    // An oversized end drops messages already streamed.
    handle(
        &mut state,
        json!({ "type": "message_end", "message": { "role": "assistant", "content": [{ "type": "text", "text": "Streamé" }] } }),
    );
    handle(
        &mut state,
        json!({ "type": "agent_end", "yielded": true, "messages": [] }),
    );
    assert_eq!(state.last_message.as_deref(), Some("Streamé"));
    // A loop that yielded to background jobs has answered.
    handle(
        &mut state,
        json!({ "type": "agent_end", "isTerminal": false, "yielded": true, "awaitingAsyncWork": true, "messages": [reply] }),
    );
    assert_eq!(state.last_message.as_deref(), Some("Fait."));
}

#[test]
fn the_first_user_message_names_the_conversation_until_omp_does() {
    let mut state = State::default();
    let user = |text: &str| json!({ "type": "message_start", "message": { "role": "user", "content": text } });
    handle(&mut state, user("  Corrige\u{7} le bug\nDétails"));
    handle(&mut state, user("Second"));
    let get_state = |session_id: &str, name: Option<&str>| {
        json!({
            "type": "response",
            "id": "soreno-host-state-1",
            "command": "get_state",
            "success": true,
            "data": { "sessionId": session_id, "sessionFile": "/tmp/s.jsonl", "sessionName": name },
        })
    };
    assert_eq!(
        handle(&mut state, get_state("one", None)),
        Handling {
            forward: false,
            refresh: false,
            rename: false,
        }
    );
    let conversation = state.conversation.clone().unwrap();
    assert_eq!(conversation.name.as_deref(), Some("Corrige le bug"));
    assert_eq!(conversation.session_file.as_deref(), Some("/tmp/s.jsonl"));

    handle(&mut state, get_state("one", Some("Nommée")));
    assert_eq!(
        state.conversation.as_ref().unwrap().name.as_deref(),
        Some("Nommée")
    );
    handle(&mut state, get_state("two", None));
    assert_eq!(state.conversation.as_ref().unwrap().name, None);
    handle(&mut state, user("Nouvelle"));
    assert_eq!(
        state.conversation.as_ref().unwrap().name.as_deref(),
        Some("Nouvelle")
    );

    // A listed history OMP resumes unnamed keeps its title, once.
    state
        .titles
        .insert("/tmp/a.jsonl".into(), "Corrige X".into());
    state.resume("/tmp/a.jsonl");
    let resumed = |session_id: &str| {
        json!({
            "type": "response",
            "id": "soreno-host-state-2",
            "command": "get_state",
            "success": true,
            "data": { "sessionId": session_id, "sessionFile": "/tmp/a.jsonl" },
        })
    };
    handle(&mut state, resumed("three"));
    handle(&mut state, user("Continue"));
    assert_eq!(
        state.conversation.as_ref().unwrap().name.as_deref(),
        Some("Corrige X")
    );
    handle(&mut state, resumed("four"));
    assert_eq!(state.conversation.as_ref().unwrap().name, None);
}

#[test]
fn soreno_titles_an_untitled_conversation_once() {
    let get_state = |session_id: &str, name: Option<&str>| {
        json!({
            "type": "response", "id": "soreno-host-state-1", "command": "get_state", "success": true,
            "data": { "sessionId": session_id, "sessionFile": "/tmp/s.jsonl", "sessionName": name },
        })
    };
    let user = json!({ "type": "message_start", "message": { "role": "user", "content": "Corrige le bug" } });
    let reply =
        json!({ "type": "message_start", "message": { "role": "assistant", "content": [] } });
    let replan = json!({ "type": "tool_execution_end", "toolName": "todo", "isError": false,
        "result": { "details": { "op": "init", "phases": [] } } });
    let renamed =
        json!({ "type": "session_info_update", "title": "Bug corrigé", "sessionId": "one" });
    let output = json!({ "type": "command_output", "text": "Session renamed to Bug corrigé." });
    let accepted = json!({ "type": "response", "id": "soreno-host-title-2", "command": "prompt",
        "success": true, "data": { "agentInvoked": false } });

    let mut state = State::default();
    // A resumed conversation, persisted with a name OMP no longer reports.
    state.conversation = Some(Conversation {
        session_id: "one".into(),
        session_file: Some("/tmp/s.jsonl".into()),
        name: Some("Ancien".into()),
    });
    handle(&mut state, get_state("one", None));
    assert!(!handle(&mut state, user.clone()).rename);
    assert!(
        handle(&mut state, reply.clone()).rename,
        "titled once the reply starts"
    );
    assert!(
        !handle(&mut state, reply.clone()).rename,
        "once per user message"
    );
    assert!(!handle(&mut state, accepted).forward);
    state.sent("prompt", Some("/compact"));
    assert!(handle(&mut state, renamed).refresh);
    assert!(
        !handle(&mut state, output.clone()).forward,
        "Soreno's rename stays silent"
    );
    assert_eq!(
        handle(&mut state, output.clone()),
        FORWARD,
        "the user's output shows"
    );
    handle(&mut state, get_state("one", Some("Bug corrigé")));

    assert!(
        !handle(&mut state, replan).rename,
        "a replan keeps the title"
    );
    handle(&mut state, user.clone());
    assert!(!handle(&mut state, reply.clone()).rename);

    handle(&mut state, get_state("manual", None));
    handle(&mut state, user.clone());
    state.sent("prompt", Some("  /rename Mon titre"));
    assert!(
        !handle(&mut state, reply.clone()).rename,
        "a manual name cancels the pending title"
    );

    // Another conversation starts untitled; one OMP already named is left alone.
    handle(&mut state, get_state("two", None));
    handle(&mut state, user.clone());
    assert!(handle(&mut state, reply.clone()).rename);
    // An OMP without a built-in `/rename` gave it to the agent.
    let invoked = json!({ "type": "response", "id": "soreno-host-title-3", "command": "prompt",
        "success": true, "data": { "agentInvoked": true } });
    handle(&mut state, invoked);
    handle(&mut state, user.clone());
    assert!(!handle(&mut state, reply.clone()).rename);
    assert_eq!(handle(&mut state, output.clone()), FORWARD);

    handle(&mut state, get_state("three", Some("Nommée")));
    handle(&mut state, user);
    assert!(!handle(&mut state, reply).rename);
}

#[test]
fn an_active_goal_titles_the_conversation_like_a_user_message() {
    let get_state = |session_id: &str| {
        json!({
            "type": "response", "id": "soreno-host-state-1", "command": "get_state", "success": true,
            "data": { "sessionId": session_id, "sessionFile": "/tmp/s.jsonl", "sessionName": null },
        })
    };
    let goal = |goal: Value| json!({ "type": "response", "command": "goal", "success": true, "data": { "goal": goal } });
    let reply =
        json!({ "type": "message_start", "message": { "role": "assistant", "content": [] } });

    let mut state = State::default();
    handle(&mut state, get_state("one"));
    handle(
        &mut state,
        goal(json!({ "objective": "Fix the failing test", "status": "paused" })),
    );
    handle(&mut state, goal(Value::Null));
    assert!(!handle(&mut state, reply.clone()).rename, "no turn started");
    assert_eq!(state.conversation.as_ref().unwrap().name, None);

    handle(
        &mut state,
        goal(json!({ "objective": "Fix the failing test", "status": "active" })),
    );
    assert_eq!(
        state.conversation.as_ref().unwrap().name.as_deref(),
        Some("Fix the failing test")
    );
    assert!(handle(&mut state, reply).rename);
}

#[test]
fn host_records_stay_with_the_host() {
    let mut state = State::default();
    let dropped = Handling {
        forward: false,
        refresh: false,
        rename: false,
    };
    for record in [
        json!({ "type": "ready", "protocolVersion": 1 }),
        json!({ "type": "response", "id": "soreno-host-ask", "success": true }),
        json!({ "type": "extension_ui_request", "id": "s", "method": "setStatus" }),
        json!({ "type": "extension_ui_request", "id": "w", "method": "setWidget" }),
        json!({ "type": "extension_ui_request", "id": "t", "method": "setTitle" }),
        json!({ "type": "extension_ui_request", "id": "e", "method": "set_editor_text" }),
    ] {
        assert_eq!(handle(&mut state, record), dropped);
    }
    assert_eq!(
        handle(
            &mut state,
            json!({ "type": "response", "id": "view-1", "command": "get_state", "success": true })
        ),
        FORWARD
    );
    assert_eq!(
        handle(
            &mut state,
            json!({ "type": "response", "id": "view-2", "command": "new_session", "success": true })
        ),
        Handling {
            forward: true,
            refresh: true,
            rename: false,
        }
    );
}

#[test]
fn history_entries_take_the_title_slot_else_the_first_user_message() {
    let file = |head: &str| HistoryFile {
        path: "/s/a.jsonl".into(),
        modified: 7,
        head: head.as_bytes().to_vec(),
    };
    let session = r#"{"type":"session","version":3,"id":"a","cwd":"/p"}"#;
    let user = r#"{"type":"message","message":{"role":"user","content":[{"type":"text","text":"Fix the\nbug"}]}}"#;
    let titled = format!(
        "{}\n{session}\n{user}\n",
        r#"{"type":"title","v":1,"title":"Named","source":"auto","updatedAt":"x","pad":"  "}"#
    );
    assert_eq!(
        history_entry(file(&titled), Some("/s/a.jsonl")),
        Some(ConversationHistoryEntry {
            path: "/s/a.jsonl".into(),
            title: Some("Named".into()),
            modified: 7,
            current: true,
            used_by: None,
        })
    );
    let untitled =
        history_entry(file(&format!("{session}\n{user}\n{{\"type\":\"mess")), None).unwrap();
    assert_eq!(untitled.title.as_deref(), Some("Fix the"));
    assert!(!untitled.current);
    assert_eq!(history_entry(file(session), None).unwrap().title, None);
    assert_eq!(history_entry(file(user), None), None);
}

#[test]
fn switching_is_limited_to_the_project_histories() {
    let current = Some("/home/u/.omp/agent/sessions/-p/1.jsonl");
    assert!(validate_history_path(Some("/home/u/.omp/agent/sessions/-p/2.jsonl"), current).is_ok());
    for refused in [
        Some("/home/u/.omp/agent/sessions/-q/2.jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/../-q/2.jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/sub/2.jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/2.txt"),
        Some("/home/u/.omp/agent/sessions/-p/..jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/...jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/./2.jsonl"),
        Some("/home/u/.omp/agent/sessions/-p//2.jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/.jsonl"),
        Some("/home/u/.omp/agent/sessions/-p\\2.jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/2..jsonl"),
        Some("/home/u/.omp/agent/sessions/-p/2 .jsonl"),
        Some("/etc/passwd"),
        Some("2.jsonl"),
        None,
    ] {
        assert!(validate_history_path(refused, current).is_err());
    }
    assert!(validate_history_path(Some("/s/2.jsonl"), None).is_err());
    // `Path::parent` splits on `\` only on Windows.
    #[cfg(windows)]
    {
        let current = Some("C:\\o\\-p\\1.jsonl");
        assert!(validate_history_path(Some("C:\\o\\-p\\2.jsonl"), current).is_ok());
        assert!(validate_history_path(Some("C:\\o\\-p/2.jsonl"), current).is_err());
    }
    let mut state = State::default();
    assert!(
        handle(
            &mut state,
            json!({ "type": "response", "id": "view-3", "command": "switch_session", "success": true })
        )
        .refresh
    );
}

#[test]
fn histories_linked_to_a_soreno_session_are_detected() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE agent_sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        INSERT INTO agent_sessions VALUES ('chat', '{}'), ('terminal', '{}');",
    )
    .unwrap();
    initialize(&db).unwrap();
    super::super::conversations::initialize(&db).unwrap();
    let chat = Conversation {
        session_id: "1".into(),
        session_file: Some("/s/1.jsonl".into()),
        name: None,
    };
    let terminal = json!({
        "provider": "omp",
        "conversation": AgentConversation {
            provider: "omp".into(),
            session_id: "2".into(),
            session_file: Some("/s/2.jsonl".into()),
            name: None,
        },
        "resume": "linked",
    });
    db.execute(
        "INSERT INTO agent_omp_conversations VALUES ('chat', ?1)",
        [serde_json::to_string(&chat).unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO agent_conversations VALUES ('terminal', ?1)",
        [terminal.to_string()],
    )
    .unwrap();
    for (except, path, user) in [
        ("other", "/s/1.jsonl", Some("chat")),
        ("other", "/s/2.jsonl", Some("terminal")),
        ("other", "/s/3.jsonl", None),
        // The asking chat's own link is not another user.
        ("chat", "/s/1.jsonl", None),
    ] {
        assert_eq!(
            history_user(&db, except, path).unwrap().as_deref(),
            user,
            "{path}"
        );
    }
}

#[test]
fn conversation_sessions_take_no_launch_options() {
    let session = |kind: &str, executable: &str| super::super::AgentSession {
        id: "session".into(),
        project_id: "project".into(),
        name: "OMP".into(),
        custom_name: None,
        kind: kind.into(),
        service_id: None,
        working_directory: None,
        executable: executable.into(),
        args: Vec::new(),
        created_at: "2026-01-01T00:00:00Z".into(),
        favorite: false,
        design: false,
        env: Default::default(),
    };
    let validate = super::super::validate_session;
    assert!(validate(&session(KIND, EXECUTABLE)).is_ok());
    assert!(validate(&session(KIND, "omp")).is_err());
    assert!(validate(&session("terminal", EXECUTABLE)).is_err());
    let mut with_args = session(KIND, EXECUTABLE);
    with_args.args = vec!["--model".into()];
    assert!(validate(&with_args).is_err());
    let mut with_directory = session(KIND, EXECUTABLE);
    with_directory.working_directory = Some("/tmp".into());
    assert!(validate(&with_directory).is_err());
}

#[cfg(unix)]
mod processes {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use tauri::ipc::InvokeResponseBody;

    fn temporary(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "soreno-omp-{name}-{}-{:?}",
            std::process::id(),
            thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn script(source: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", source]);
        command
    }

    fn subscribe(process: &ConversationProcess) -> Arc<Mutex<Vec<Value>>> {
        let records = Arc::new(Mutex::new(Vec::new()));
        let sent = Arc::clone(&records);
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                let line: String = serde_json::from_str(&json).unwrap();
                sent.lock()
                    .unwrap()
                    .push(serde_json::from_str(&line).unwrap());
            }
            Ok(())
        });
        process.subscribe(channel).unwrap();
        records
    }

    #[test]
    fn the_launch_script_quotes_paths_and_resumes() {
        let root = temporary("launch");
        let bin = root.join("bin");
        let directory = root.join("it's a \"dir\"");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&directory).unwrap();
        let omp = bin.join("omp");
        std::fs::write(
            &omp,
            "#!/bin/sh\npwd\nfor arg; do printf '<%s>\\n' \"$arg\"; done\n",
        )
        .unwrap();
        std::fs::set_permissions(&omp, std::fs::Permissions::from_mode(0o755)).unwrap();
        let directory_text = directory.to_str().unwrap();
        let mut group = Vec::new();
        crate::agent_sessions::groups::add_launch_args(
            &mut group,
            crate::agent_sessions::conversations::Provider::Omp,
            "J'ai",
            &[("api".into(), "/srv/l'api".into())],
            None,
            false,
        );
        let history = root.join("a 'b'.jsonl");
        std::fs::write(&history, "").unwrap();
        let history_text = history.to_str().unwrap();
        // `omp` is only found through the `soreno` CLI's directory, which leads `PATH`.
        let environment = [("SORENO_BIN".to_owned(), bin.to_str().unwrap().to_owned())];
        let run = |shell: &str, resume: &str| {
            let output = script(&launch_script(
                directory_text,
                Some(resume),
                &group,
                &environment,
            ))
            .env("SHELL", shell)
            .env("HOME", &root)
            .env_remove("ENV")
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::null())
            .output()
            .unwrap();
            String::from_utf8(output.stdout).unwrap()
        };
        let start = format!(
            "{directory_text}\n<--mode>\n<rpc-ui>\n<--append-system-prompt>\n<{}>\n<--add-dir>\n</srv/l'api>\n",
            group[1]
        );
        // Users' login shells: those installed here, fish having no positional parameters.
        let shells = ["/bin/sh", "/bin/bash", "/usr/bin/zsh", "/usr/bin/fish"];
        for shell in shells
            .into_iter()
            .filter(|shell| std::path::Path::new(shell).exists())
        {
            assert_eq!(
                run(shell, history_text),
                format!("{start}<--resume>\n<{history_text}>\n"),
                "{shell}"
            );
            // A conversation OMP never wrote starts afresh rather than failing.
            assert_eq!(
                run(
                    shell,
                    &root.join("never written.jsonl").display().to_string()
                ),
                start,
                "{shell}"
            );
        }
        assert!(group[1].contains("- api: /srv/l'api"));
        let missing = script(&launch_script(directory_text, None, &[], &[]))
            .env("SHELL", "/bin/sh")
            .env("HOME", &root)
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::null())
            .status()
            .unwrap();
        assert_eq!(missing.code(), Some(MISSING_EXECUTABLE_EXIT_CODE as i32));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_detachable_run_keeps_its_config_overlay_in_the_session_directory() {
        let root = temporary("detachable");
        let bin = root.join("bin");
        let session = root.join("it's a \"session\"");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(session.join("clipboard")).unwrap();
        let omp = bin.join("omp");
        std::fs::write(
            &omp,
            "#!/bin/sh\nwhile [ $# -gt 0 ]; do [ \"$1\" = --config ] && printf '%s\\n' \"$2\" && cat -- \"$2\"; shift; done\n",
        )
        .unwrap();
        std::fs::set_permissions(&omp, std::fs::Permissions::from_mode(0o755)).unwrap();
        let session_text = session.to_str().unwrap();
        let inner = detachable_script(Some(session_text), root.to_str().unwrap(), None, &[], &[]);
        let shells = ["/bin/sh", "/bin/bash", "/usr/bin/zsh", "/usr/bin/fish"];
        for shell in shells
            .into_iter()
            .filter(|shell| std::path::Path::new(shell).exists())
        {
            let output = Command::new(shell)
                .args(["-c", &inner])
                .env("HOME", &root)
                .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
                .stdin(Stdio::null())
                .output()
                .unwrap();
            // A prompt directory dies with Soreno's connection; the session one with the run.
            assert_eq!(
                String::from_utf8(output.stdout).unwrap(),
                format!("{session_text}/{CONFIG_FILENAME}\n{CONFIG}"),
                "{shell}"
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_chat_instruction_only_appends_to_the_system_prompt() {
        let root = temporary("link");
        let local = AgentEnvironment {
            kind: "local".into(),
            distribution: None,
            ssh: None,
        };
        let (args, _) = with_instruction(&local, &[], Some(&root), None, false, None, &[]).unwrap();
        assert_eq!(args[0], "-e");
        let extension = std::fs::read_to_string(&args[1]).unwrap();
        let line = extension.lines().next().unwrap();
        let json = line
            .strip_prefix("const soreno = ")
            .and_then(|line| line.strip_suffix(';'))
            .unwrap();
        let config = serde_json::from_str::<Value>(json).unwrap();
        let instruction = config["systemAppend"].clone();
        assert!(instruction.as_str().is_some_and(|text| !text.is_empty()));
        // Without `runId`, the bridge publishes no metadata sidecar.
        assert_eq!(config, json!({ "systemAppend": instruction }));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn launch_attachments_sit_beside_the_instruction_and_the_prompt_names_them() {
        let root = temporary("attach");
        let local = AgentEnvironment {
            kind: "local".into(),
            distribution: None,
            ssh: None,
        };
        let issue = [PromptAttachment {
            filename: "issue.md".into(),
            bytes: b"# Issue".to_vec(),
        }];
        let (args, prompt) =
            with_instruction(&local, &[], Some(&root), None, false, Some("Do it"), &issue).unwrap();
        let directory = args[1]
            .strip_suffix(&format!("/{INSTRUCTION_FILENAME}"))
            .unwrap();
        assert_eq!(
            prompt.as_deref(),
            Some(format!("Do it\n\nAttached files in {directory}: issue.md").as_str())
        );
        assert_eq!(
            std::fs::read(format!("{directory}/issue.md")).unwrap(),
            b"# Issue"
        );
        // The prompt would name files that never reached the agent.
        assert!(with_instruction(&local, &[], None, None, false, Some("Do it"), &issue).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_run_forwards_its_records_then_its_exit() {
        let process = ConversationProcess::spawn(
            script(
                r#"printf 'debug1: Authentications that can continue\nsoreno-omp-group=other:99\nsoreno-omp-group=n0nce: 4242\n' >&2
printf '{"type":"ready"}\nbanner\n'
read line
printf '%s\n' '{"type":"response","id":"soreno-host-x","success":true}' '{"type":"response","id":"view-1","command":"get_state","success":true}'
echo oops >&2
printf 'soreno-omp-group=n0nce:1234\n' >&2
exit 3"#,
            ),
            format!("soreno-omp-test-{}", std::process::id()),
            (),
            Some((
                crate::ssh::SshConnection {
                    host: "example.invalid".into(),
                    user: None,
                    port: None,
                    identity_file: None,
                    host_key: None,
                },
                "n0nce".into(),
            )),
        )
        .unwrap();
        let records = subscribe(&process);
        assert!(process
            .send(&json!({ "type": "bash", "command": "ls" }))
            .is_err());
        assert!(process
            .send(&json!({ "type": "get_state", "id": "soreno-host-1" }))
            .is_err());
        process
            .send(&json!({ "type": "get_state", "id": "view-1" }))
            .unwrap();
        assert!(process.wait_exit(Duration::from_secs(10)));
        let records = records.lock().unwrap().clone();
        assert_eq!(
            records,
            [
                json!({ "type": "response", "id": "view-1", "command": "get_state", "success": true }),
                json!({ "type": "soreno_exited", "exitCode": 3, "stderr": "debug1: Authentications that can continue\nsoreno-omp-group=other:99\noops\nsoreno-omp-group=n0nce:1234\n" }),
            ]
        );
        assert_eq!(process.run_status("s").unwrap().state, "exited");
        assert_eq!(process.state.lock().unwrap().remote_group, Some(4242));
        assert!(process.send(&json!({ "type": "abort" })).is_err());
        // A late view still learns the exit.
        assert_eq!(
            subscribe(&process).lock().unwrap().as_slice(),
            [records[1].clone()]
        );
    }

    #[test]
    fn a_command_the_ending_run_cannot_take_is_left_to_its_exit() {
        let process = ConversationProcess::spawn(
            script(
                r#"read line
exec 0<&-
printf '%s\n' '{"type":"response","id":"view-1","command":"get_state","success":true}'
exec sleep 30"#,
            ),
            format!("soreno-omp-ending-{}", std::process::id()),
            (),
            None,
        )
        .unwrap();
        let (sender, receiver) = mpsc::channel();
        process
            .subscribe(Channel::new(move |_| {
                let _ = sender.send(());
                Ok(())
            }))
            .unwrap();
        process
            .send(&json!({ "type": "get_state", "id": "view-1" }))
            .unwrap();
        receiver.recv_timeout(Duration::from_secs(10)).unwrap();
        process
            .send(&json!({ "type": "get_state", "id": "view-2" }))
            .unwrap();
        if let Some((child, _)) = &mut *process.process.lock().unwrap() {
            child.kill().unwrap();
        }
        assert!(process.wait_exit(Duration::from_secs(10)));
        assert!(process.send(&json!({ "type": "abort" })).is_err());
    }

    #[test]
    fn a_delivery_waits_for_its_acknowledgement() {
        let process = ConversationProcess::spawn(
            script(
                r#"read line
id=$(printf '%s' "$line" | sed 's/.*"id":"\([^"]*\)".*/\1/')
printf '{"type":"response","id":"%s","command":"prompt","success":true}\n' "$id"
read line"#,
            ),
            format!("soreno-omp-deliver-{}", std::process::id()),
            (),
            None,
        )
        .unwrap();
        let records = subscribe(&process);
        process.deliver("Bonjour").unwrap();
        process.stop().unwrap();
        assert!(process.deliver("Encore").is_err());
        let records = records.lock().unwrap();
        assert_eq!(
            records.len(),
            1,
            "only the exit reaches the view: {records:?}"
        );
    }

    #[test]
    fn delivery_waits_for_open_and_preserves_a_failure_before_ack() {
        use crate::agent_sessions::{tests, AgentSession, MessageDelivery};
        use std::{
            io::{BufRead, BufReader},
            net::Shutdown,
            os::unix::net::UnixStream,
        };
        /// On panic, frees a delivery held at the gate or on OMP's answer so its scope can join it.
        struct Release<'a>(&'a ConversationProcess);
        impl Drop for Release<'_> {
            fn drop(&mut self) {
                if thread::panicking() {
                    let mut state = self
                        .0
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    state.exited = true;
                    state.acknowledgements.clear();
                }
            }
        }
        let state = tests::memory_state();
        tests::insert_project(
            &state,
            &crate::project_git::test_fixtures::local_project(
                "project",
                "Projet",
                &std::env::temp_dir(),
            ),
        );
        state
            .save_session(AgentSession {
                id: "session".into(),
                project_id: "project".into(),
                name: "OMP".into(),
                custom_name: None,
                kind: KIND.into(),
                service_id: None,
                working_directory: None,
                executable: EXECUTABLE.into(),
                args: Vec::new(),
                created_at: "2026-01-01T00:00:00Z".into(),
                favorite: false,
                design: false,
                env: Default::default(),
            })
            .unwrap();
        let process = bare(Gate::Ready);
        lock(&state.store)
            .unwrap()
            .omp_conversations
            .insert("session".into(), Arc::clone(&process));
        let queue = |id: &str| {
            let mut store = lock(&state.store).unwrap();
            // Each batch is the first to go: no settling delay after the previous one.
            store.message_deliveries.clear();
            store
                .db
                .execute(
                    "INSERT INTO agent_session_messages(id, session_id, body, status, created_at)
                    VALUES (?1, 'session', ?1, 'queued', strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                    [id],
                )
                .unwrap();
        };
        let message = |id: &str| {
            let message = state
                .session_messages("session")
                .unwrap()
                .into_iter()
                .find(|message| message.id == id)
                .unwrap();
            (message.status, message.error)
        };

        queue("before-open");
        for gate in [Gate::Ready, Gate::Opening] {
            process.state.lock().unwrap().gate = gate;
            let (sender, receiver) = mpsc::channel();
            thread::scope(|scope| {
                let _release = Release(&process);
                let _ = scope.spawn(|| sender.send(state.deliver_messages("session")));
                // A delivery let through would wait in `wait_gate` without deadline.
                let delivery = receiver
                    .recv_timeout(Duration::from_secs(10))
                    .expect("delivery held at the gate");
                assert_eq!(delivery.unwrap(), MessageDelivery::Waiting);
            });
            assert_eq!(message("before-open"), ("queued".to_string(), None));
        }
        process.state.lock().unwrap().gate = Gate::Open;

        // The link goes away once OMP has the prompt and before it answers, accepting or refusing.
        for (id, answer) in [
            ("before-open", Ok(())),
            ("refused", Err("refused".to_string())),
        ] {
            if id != "before-open" {
                queue(id);
            }
            let (input, output) = UnixStream::pair().unwrap();
            output
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            let writer = input.try_clone().unwrap();
            *process.stdin.lock().unwrap() = Some(Box::new(input));
            thread::scope(|scope| {
                let _release = Release(&process);
                let delivery = scope.spawn(|| {
                    let delivery = state.deliver_messages("session");
                    // Ends the read below when no prompt went out.
                    writer.shutdown(Shutdown::Write).unwrap();
                    delivery
                });
                let line = BufReader::new(&output)
                    .lines()
                    .next()
                    .expect("prompt sent")
                    .unwrap();
                let prompt: Value = serde_json::from_str(&line).unwrap();
                let prompt_id = prompt["id"].as_str().expect("prompt id");
                // The guard drops with this statement: a missing answer panics outside the lock.
                let acknowledgement = process
                    .state
                    .lock()
                    .unwrap()
                    .acknowledgements
                    .remove(prompt_id);
                let acknowledgement = acknowledgement.expect("acknowledgement awaited");
                lock(&state.store)
                    .unwrap()
                    .db
                    .execute(
                        "UPDATE agent_session_messages SET status='failed', error='unlinked' WHERE id=?1",
                        [id],
                    )
                    .unwrap();
                acknowledgement.send(answer).unwrap();
                assert_eq!(delivery.join().unwrap().unwrap(), MessageDelivery::Changed);
                assert_eq!(prompt["message"], id);
            });
            assert_eq!(
                message(id),
                ("failed".to_string(), Some("unlinked".to_string()))
            );
        }
    }

    const RUN: &str = "0123456789abcdef0123456789abcdef";

    fn bare(gate: Gate) -> Arc<ConversationProcess> {
        Arc::new(ConversationProcess {
            stdin: Mutex::new(None),
            process: Mutex::new(None),
            state: Mutex::new(State {
                gate,
                ..State::default()
            }),
            run_token: String::new(),
            remote: None,
            persistent: true,
            reattached: true,
            local_files: Mutex::new(None),
            remote_files: OnceLock::new(),
        })
    }

    #[derive(Clone, Default)]
    struct Sink(Arc<Mutex<Vec<u8>>>);
    impl Write for Sink {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn frames(frames: &[Frame]) -> Vec<u8> {
        frames
            .iter()
            .flat_map(soreno_host::protocol::encode)
            .collect()
    }

    fn hello(run: &str) -> Frame {
        Frame::Hello {
            version: soreno_host::protocol::VERSION,
            kind: Kind::Pipes,
            run: run.into(),
        }
    }

    fn attached(start: u64, end: u64) -> Frame {
        Frame::Attached {
            start,
            end,
            cols: 0,
            rows: 0,
            prelude: Vec::new(),
        }
    }

    fn output(offset: usize, bytes: &[u8]) -> Frame {
        Frame::Output {
            offset: offset as u64,
            bytes: bytes.to_vec(),
        }
    }

    /// Has `process` read what its soreno-host sends; returns the offset it asked to resume at.
    fn read_host(
        process: &Arc<ConversationProcess>,
        host: &[Frame],
        snapshot: Option<Snapshot>,
    ) -> u64 {
        read_spawned(process, host, false, snapshot)
    }

    fn read_spawned(
        process: &Arc<ConversationProcess>,
        host: &[Frame],
        spawned: bool,
        snapshot: Option<Snapshot>,
    ) -> u64 {
        let sink = Sink::default();
        process.read_host(
            frames(host).as_slice(),
            &Arc::new(HostInput::new(sink.clone())),
            spawned,
            snapshot,
        );
        let sent = sink.0.lock().unwrap().clone();
        match soreno_host::protocol::read_frame(&mut sent.as_slice()).unwrap() {
            Some(Frame::Attach { offset, .. }) => offset,
            frame => panic!("{frame:?}"),
        }
    }

    fn dialog(id: &str) -> Value {
        json!({ "type": "extension_ui_request", "id": id, "method": "confirm", "title": "?" })
    }

    #[test]
    fn a_backlog_updates_the_state_unseen_then_records_go_to_the_view() {
        let backlog = format!("{}\n{}\n", json!({ "type": "agent_start" }), dialog("d1"));
        let live = format!("{}\n", json!({ "type": "notice" }));
        let process = bare(Gate::Replay);
        let records = subscribe(&process);
        // A frame boundary inside a line: the line's end offset decides.
        let (head, tail) = backlog.split_at(10);
        let offset = read_host(
            &process,
            &[
                hello(RUN),
                attached(0, backlog.len() as u64),
                output(0, head.as_bytes()),
                output(10, format!("{tail}{live}").as_bytes()),
                Frame::Stderr(b"tail\n".to_vec()),
                Frame::Exit(3),
            ],
            None,
        );
        assert_eq!(offset, 0);
        assert_eq!(*records.lock().unwrap(), [json!({ "type": "notice" })]);
        let state = process.state.lock().unwrap();
        assert_eq!(state.gate, Gate::Opening);
        assert!(state.working);
        assert_eq!(state.dialogs, [("d1".into(), dialog("d1").to_string())]);
        assert_eq!(state.offset, (backlog.len() + live.len()) as u64);
        assert_eq!(state.run_exit, Some(3));
        assert_eq!(state.stderr, "tail\n");
    }

    #[test]
    fn a_run_this_attach_started_has_no_backlog() {
        let early = format!("{}\n", json!({ "type": "notice" }));
        let process = bare(Gate::Open);
        let records = subscribe(&process);
        read_spawned(
            &process,
            &[
                hello(RUN),
                attached(0, early.len() as u64),
                output(0, early.as_bytes()),
                Frame::Exit(0),
            ],
            true,
            None,
        );
        assert_eq!(*records.lock().unwrap(), [json!({ "type": "notice" })]);
    }

    #[test]
    fn a_record_behind_the_login_shell_title_still_opens_the_run() {
        let line = format!("\x1b]0;titre\x07{}\n", json!({ "type": "ready" }));
        let process = bare(Gate::Ready);
        read_spawned(
            &process,
            &[hello(RUN), attached(0, 0), output(0, line.as_bytes())],
            true,
            None,
        );
        let state = process.state.lock().unwrap();
        assert_eq!(state.gate, Gate::Opening);
        assert_eq!(state.offset, line.len() as u64);
    }

    #[test]
    fn a_long_backlog_still_opens_while_it_progresses() {
        let process = bare(Gate::Replay);
        let host = Arc::clone(&process);
        // 25 steps of 50 ms each: longer than the timeout, but none outlasts it.
        let reader = thread::spawn(move || {
            for _ in 0..25 {
                thread::sleep(Duration::from_millis(50));
                host.state.lock().unwrap().offset += 1;
            }
            host.state.lock().unwrap().gate = Gate::Open;
        });
        assert!(process.wait_open(Duration::from_secs(1)));
        reader.join().unwrap();
        assert!(!bare(Gate::Replay).wait_open(Duration::from_millis(100)));
    }

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE agent_sessions (id TEXT PRIMARY KEY); INSERT INTO agent_sessions VALUES ('s');",
        )
        .unwrap();
        initialize(&db).unwrap();
        db
    }

    #[test]
    fn a_streamed_reply_survives_a_reattach_before_its_agent_end() {
        let db = database();
        let message_end = format!(
            "{}\n",
            json!({ "type": "message_end", "message": { "role": "assistant", "content": [{ "type": "text", "text": "Streamé" }] } })
        );
        let process = bare(Gate::Replay);
        read_host(
            &process,
            &[
                hello(RUN),
                attached(0, 0),
                output(0, message_end.as_bytes()),
            ],
            None,
        );
        reconcile(&db, "s", Some(&process)).unwrap();

        let start = message_end.len();
        let agent_end = format!("{}\n", json!({ "type": "agent_end", "messages": [] }));
        let process = bare(Gate::Replay);
        let offset = read_host(
            &process,
            &[
                hello(RUN),
                attached(start as u64, start as u64),
                output(start, agent_end.as_bytes()),
            ],
            snapshot(&db, "s").unwrap(),
        );
        assert_eq!(offset, start as u64);
        let status = process.run_status("s").unwrap();
        assert_eq!(status.last_message.as_deref(), Some("Streamé"));
    }

    #[test]
    fn a_snapshot_resumes_only_its_own_run_and_restores_its_dialogs() {
        let db = database();
        let saved = Snapshot {
            run: RUN.into(),
            offset: 40,
            dialogs: vec![("d1".into(), dialog("d1").to_string())],
            last_message: Some("Fait.".into()),
            working: true,
            last_assistant: None,
        };
        db.execute(
            "INSERT INTO agent_omp_remote_runs(session_id, data) VALUES ('s', ?1)",
            [serde_json::to_string(&saved).unwrap()],
        )
        .unwrap();

        let process = bare(Gate::Replay);
        let offset = read_host(
            &process,
            &[hello(RUN), attached(40, 40)],
            snapshot(&db, "s").unwrap(),
        );
        assert_eq!(offset, 40);
        let status = process.run_status("s").unwrap();
        assert!(status.awaiting);
        assert_eq!(status.working, Some(true));
        assert_eq!(status.last_message.as_deref(), Some("Fait."));
        assert_eq!(process.state.lock().unwrap().gate, Gate::Opening);

        // The session's next run starts from its beginning, and its snapshot replaces the stale one.
        let other = "f".repeat(32);
        let process = bare(Gate::Ready);
        let offset = read_host(
            &process,
            &[hello(&other), attached(0, 0)],
            snapshot(&db, "s").unwrap(),
        );
        assert_eq!(offset, 0);
        let status = process.run_status("s").unwrap();
        assert!(!status.awaiting);
        assert_eq!(status.last_message, None);
        assert_eq!(process.state.lock().unwrap().gate, Gate::Ready);
        reconcile(&db, "s", Some(&process)).unwrap();
        assert_eq!(
            snapshot(&db, "s").unwrap(),
            Some(Snapshot {
                run: other,
                ..Snapshot::default()
            })
        );
    }

    #[test]
    fn a_host_run_reports_its_own_exit_code_not_the_connection_one() {
        let root = temporary("exit");
        let host = root.join("frames");
        std::fs::write(&host, frames(&[hello(RUN), attached(0, 0), Frame::Exit(3)])).unwrap();
        // Takes Soreno's `Attach` frame, then ends as `soreno-host attach` does: with 0.
        let process = ConversationProcess::launch(
            script(&format!(
                "cat {}; head -c 19 >/dev/null",
                crate::ssh::quote(host.to_str().unwrap())
            )),
            format!("soreno-omp-exit-{}", std::process::id()),
            (),
            Transport::Host {
                live: false,
                snapshot: None,
            },
        )
        .unwrap();
        assert!(process.wait_exit(Duration::from_secs(10)));
        assert_eq!(process.run_status("s").unwrap().exit_code, Some(3));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_client_that_ends_keeps_the_host_run_working() {
        let db = database();
        let root = temporary("working");
        let host = root.join("frames");
        let start = format!("{}\n", json!({ "type": "agent_start" }));
        std::fs::write(
            &host,
            frames(&[hello(RUN), attached(0, 0), output(0, start.as_bytes())]),
        )
        .unwrap();
        // Ends after Soreno's `Attach` frame without the run's `Exit`, as a lost connection does.
        let process = ConversationProcess::launch(
            script(&format!(
                "cat {}; head -c 19 >/dev/null",
                crate::ssh::quote(host.to_str().unwrap())
            )),
            format!("soreno-omp-working-{}", std::process::id()),
            (),
            Transport::Host {
                live: false,
                snapshot: None,
            },
        )
        .unwrap();
        assert!(process.wait_exit(Duration::from_secs(10)));
        reconcile(&db, "s", Some(&process)).unwrap();
        assert!(snapshot(&db, "s").unwrap().unwrap().working);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn attached_files_last_until_the_run_exits() {
        let directory = temporary("files");
        let process = ConversationProcess::spawn(
            script("read line"),
            format!("soreno-omp-files-{}", std::process::id()),
            (),
            None,
        )
        .unwrap();
        *process.local_files.lock().unwrap() = Some(directory.clone());
        let local = AgentEnvironment {
            kind: "local".into(),
            distribution: None,
            ssh: None,
        };
        let path = process.attach_file(&local, "screen.mov", b"movie").unwrap();
        assert_eq!(std::fs::read(path.trim_matches('\'')).unwrap(), b"movie");
        process.stop().unwrap();
        assert!(!directory.exists());
        assert!(process.attach_file(&local, "late.mov", b"x").is_err());
    }

    #[test]
    fn a_forced_remote_stop_kills_the_whole_group_once() {
        use std::os::unix::process::CommandExt;
        let mut leader = script("sleep 300 & sleep 300; wait");
        leader.process_group(0).stdin(Stdio::null());
        let mut leader = leader.spawn().unwrap();
        let group = leader.id();
        thread::sleep(Duration::from_millis(200));
        // Debian's `sh` is dash, which rejects `kill --`: run the script with it when present.
        let shell = ["/bin/dash", "/usr/bin/dash"]
            .into_iter()
            .find(|path| std::path::Path::new(path).exists())
            .unwrap_or("/bin/sh");
        let stop = || {
            Command::new(shell)
                .args(["-c", &stop_group_script(group)])
                .status()
                .unwrap()
                .success()
        };
        assert!(stop());
        let group_alive = || {
            let groups = Command::new("ps").args(["-eo", "pgid="]).output().unwrap();
            String::from_utf8_lossy(&groups.stdout)
                .lines()
                .any(|line| line.trim() == group.to_string())
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while (leader.try_wait().unwrap().is_none() || group_alive())
            && std::time::Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(50));
        }
        let survived = leader.try_wait().unwrap().is_none() || group_alive();
        if survived {
            let _ = Command::new("kill")
                .args(["-KILL", &format!("-{group}")])
                .status();
            let _ = leader.wait();
        }
        assert!(!survived, "the stop script left group {group} running");
        // Gone, the group is not signalled again.
        assert!(stop());
        let mut scan = GroupScan::new("n0nce");
        assert_eq!(
            scan.scan(b"debug1: x\nsoreno-omp-gr"),
            (b"debug1: x\n".to_vec(), None)
        );
        assert_eq!(
            scan.scan(b"oup=n0nce: 77\nrest"),
            (b"rest".to_vec(), Some(Some(77)))
        );
        assert_eq!(
            GroupScan::new("n0nce").scan(b"soreno-omp-group=n0nce:1\nrest"),
            (b"soreno-omp-group=n0nce:1\nrest".to_vec(), Some(None))
        );
        assert_eq!(
            GroupScan::new("n0nce").scan(b"soreno-omp-group=forged:77\n"),
            (b"soreno-omp-group=forged:77\n".to_vec(), None)
        );
        let mut scan = GroupScan::new("n0nce");
        let long = [b'x'; 129];
        assert_eq!(scan.scan(&long), (long.to_vec(), None));
        assert_eq!(
            scan.scan(b"soreno-omp-group=n0nce:77\n"),
            (b"soreno-omp-group=n0nce:77\n".to_vec(), None)
        );
    }
}
