use super::*;

fn board_state() -> (AgentSessions, PathBuf) {
    let state = memory_state();
    state.save_project(project()).unwrap();
    let directory = unique_temp_path("soreno-design");
    std::fs::create_dir_all(&directory).unwrap();
    (state, directory)
}

fn create_board(state: &AgentSessions, project_id: Option<&str>, directory: &Path) -> DesignBoard {
    state
        .create_design_board_with(
            " Maquettes ",
            false,
            project_id,
            "claude",
            DesignLaunch::default(),
            || Ok(directory.to_str().unwrap().into()),
        )
        .unwrap()
}

fn ingest(state: &AgentSessions, board: &DesignBoard, frame_id: &str, html: &str) -> Result<()> {
    state.kanban(|db, _| {
        design::ingest_frame(
            db,
            &board.session_id,
            &board.id,
            frame_id,
            design::frame_file::parse_frame(format!("{html}</html>").as_bytes())?,
        )
    })
}

fn moved(
    board: &DesignBoard,
    id: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    z: i64,
) -> DesignFrameEdit {
    DesignFrameEdit {
        board_id: board.id.clone(),
        id: id.into(),
        x: Some(x),
        y: Some(y),
        width: Some(width),
        height: Some(height),
        z: Some(z),
    }
}

#[test]
fn a_group_move_rolls_back_if_the_agent_deleted_one_screen() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    ingest(&state, &board, "home", "Home").unwrap();
    let edits = || {
        vec![
            moved(&board, "home", 40.0, 0.0, 800.0, 600.0, 1),
            moved(&board, "gone", 900.0, 0.0, 800.0, 600.0, 2),
        ]
    };
    assert!(state.update_design_frames(edits()).is_err());
    let mut resize = edits().remove(0);
    resize.x = None;
    resize.width = Some(900.0);
    state.update_design_frames(vec![resize]).unwrap();
    let saved = &state.design_frames(&board.id).unwrap()[0];
    assert_eq!((saved.x, saved.width), (0.0, 900.0));
    ingest(&state, &board, "gone", "New").unwrap();
    let before = state.update_design_frames(edits()).unwrap();
    assert_eq!((before[0].x, before[1].x), (0.0, 980.0));
    let after = state.design_frames(&board.id).unwrap();
    assert_eq!((after[0].x, after[1].x), (40.0, 900.0));
    std::fs::remove_dir_all(&directory).unwrap();
}

fn geometry(frame: &DesignFrame) -> (f64, f64, f64, f64, i64) {
    (frame.x, frame.y, frame.width, frame.height, frame.z)
}

#[test]
fn a_design_session_is_never_a_service_and_keeps_its_design_flag() {
    let state = memory_state();
    state.save_project(project()).unwrap();
    assert!(state
        .save_session(AgentSession {
            kind: "service".into(),
            service_id: Some("web".into()),
            working_directory: Some("/app".into()),
            design: true,
            ..session()
        })
        .is_err());
    state.save_session(session()).unwrap();
    assert!(state
        .save_session(AgentSession {
            design: true,
            ..session()
        })
        .is_err());
    let (state, directory) = board_state();
    let board = create_board(&state, None, &directory);
    let hidden = require_session(&lock(&state.store).unwrap(), &board.session_id).unwrap();
    assert!(state
        .save_session(AgentSession {
            design: false,
            ..hidden
        })
        .is_err());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_board_owns_its_hidden_session_and_frames_until_deleted() {
    let (state, directory) = board_state();
    for executable in ["bash", "pi"] {
        assert!(state
            .create_design_board_with(
                "Shell",
                false,
                None,
                executable,
                DesignLaunch::default(),
                || unreachable!()
            )
            .is_err());
    }
    let loose = create_board(&state, None, &directory);
    assert_eq!(
        (loose.name.as_str(), loose.project_id.as_deref()),
        ("Maquettes", None)
    );
    let session = require_session(&lock(&state.store).unwrap(), &loose.session_id).unwrap();
    assert!(session.design && session.kind == "terminal" && session.executable == "claude");
    assert_eq!(session.project_id, design::PROJECT_ID);
    let design_project = state.project(design::PROJECT_ID).unwrap();
    assert_eq!(design_project.path, directory.to_str().unwrap());
    assert!(state.save_project(design_project).is_err());
    assert!(state.delete_project(design::PROJECT_ID).is_err());
    let cjk = "設".repeat(100);
    let wide = state
        .create_design_board_with(
            &cjk,
            true,
            None,
            "codex",
            DesignLaunch {
                effort: Some("max"),
                model: Some("gpt-5.5"),
                skills: &[],
            },
            || Ok(directory.to_str().unwrap().into()),
        )
        .unwrap();
    assert_eq!(wide.name, cjk);
    assert_eq!(
        (
            wide.effort.as_deref(),
            wide.model.as_deref(),
            wide.auto_named
        ),
        (Some("max"), Some("gpt-5.5"), true)
    );
    let session = require_session(&lock(&state.store).unwrap(), &wide.session_id).unwrap();
    assert_eq!(session.name, "設".repeat(85));
    assert_eq!(
        session.args,
        [
            "-c",
            "model_reasoning_effort='max'",
            "-c",
            "model='gpt-5.5'"
        ]
    );
    let lowered = state
        .set_design_board_launch(
            &wide.id,
            DesignLaunch {
                effort: Some("low"),
                model: Some("gpt-5.5"),
                skills: &[],
            },
        )
        .unwrap();
    assert_eq!(
        (lowered.effort.as_deref(), lowered.model.as_deref()),
        (Some("low"), Some("gpt-5.5"))
    );
    let model_only = state
        .set_design_board_launch(
            &wide.id,
            DesignLaunch {
                effort: None,
                model: Some("o4-mini"),
                skills: &[],
            },
        )
        .unwrap();
    assert_eq!(
        (model_only.effort, model_only.model.as_deref()),
        (None, Some("o4-mini"))
    );
    for launch in [
        DesignLaunch {
            effort: Some("ultra"),
            model: None,
            skills: &[],
        },
        DesignLaunch {
            effort: None,
            model: Some("gpt' -c x='y"),
            skills: &[],
        },
        DesignLaunch {
            effort: None,
            model: Some("--dangerously-bypass-approvals-and-sandbox"),
            skills: &[],
        },
    ] {
        assert!(state.set_design_board_launch(&wide.id, launch).is_err());
    }
    let reset = state
        .set_design_board_launch(&wide.id, DesignLaunch::default())
        .unwrap();
    assert_eq!((reset.effort, reset.model), (None, None));
    let session = require_session(&lock(&state.store).unwrap(), &wide.session_id).unwrap();
    assert!(session.args.is_empty());
    assert!(
        !state
            .rename_design_board(&wide.id, "Large")
            .unwrap()
            .auto_named
    );
    state.delete_design_board(&wide.id).unwrap();

    let attached = create_board(&state, Some("project"), &directory);
    assert_eq!(attached.project_id.as_deref(), Some("project"));
    ingest(&state, &loose, "home", "<p>Home</p>").unwrap();
    ingest(&state, &attached, "home", "<p>Home</p>").unwrap();
    let renamed = state.rename_design_board(&loose.id, "Accueil").unwrap();
    assert_eq!(renamed.name, "Accueil");

    state.delete_design_board(&loose.id).unwrap();
    assert!(require_session(&lock(&state.store).unwrap(), &loose.session_id).is_err());
    assert!(state.design_frames(&loose.id).is_err());
    let orphan_frames: i64 = lock(&state.store)
        .unwrap()
        .db
        .query_row(
            "SELECT count(*) FROM design_frames WHERE board_id=?1",
            [&loose.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(orphan_frames, 0);
    // Deleting the project deletes its sessions, hence its boards.
    state.delete_project("project").unwrap();
    assert!(state.design_boards().unwrap().is_empty());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn an_omp_board_remembers_only_the_selected_skills_and_can_clear_them() {
    let (state, directory) = board_state();
    let skills = ["frontend-design".into(), "acme/layout".into()];
    let launch = DesignLaunch {
        effort: Some("high"),
        model: Some("opus"),
        skills: &skills,
    };
    let board = state
        .create_design_board("Design", false, Some("project"), "omp", launch)
        .unwrap();
    assert_eq!(board.skills, skills);
    assert_eq!(board.model.as_deref(), launch.model);
    assert_eq!(board.effort.as_deref(), launch.effort);
    let args = || {
        let mut args = require_session(&lock(&state.store).unwrap(), &board.session_id)
            .unwrap()
            .args;
        issue_requests::add_instruction(
            &mut args,
            conversations::Provider::Omp,
            "/tmp/p",
            true,
            false,
        )
        .unwrap();
        args
    };
    let selected = args();
    assert!(selected
        .iter()
        .any(|arg| arg == "--skills=frontend-design,acme/layout"));
    assert!(!selected.iter().any(|arg| arg == "--no-skills"));
    for name in ["*", "layout,other", "x?", ""] {
        assert!(state
            .set_design_board_launch(
                &board.id,
                DesignLaunch {
                    skills: &[name.into()],
                    ..launch
                }
            )
            .is_err());
    }
    for agent in ["claude", "codex"] {
        assert!(state
            .create_design_board("Design", false, Some("project"), agent, launch)
            .is_err());
    }
    let cleared = state
        .set_design_board_launch(&board.id, DesignLaunch::default())
        .unwrap();
    assert!(cleared.skills.is_empty());
    assert!(args().iter().any(|arg| arg == "--no-skills"));
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn ingested_frames_are_placed_once_then_keep_their_geometry() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    ingest(
        &state,
        &board,
        "home",
        "<html><head><title> Home &amp; login </title><meta content=\"width=1440, height=900\" name=\"soreno-frame\"></head>",
    )
    .unwrap();
    ingest(
        &state,
        &board,
        "card",
        "<meta name=soreno-frame content=width=20,height=9000><p>Card</p>",
    )
    .unwrap();
    let frames = state.design_frames(&board.id).unwrap();
    assert_eq!(
        frames
            .iter()
            .map(|frame| (frame.id.as_str(), frame.title.as_str(), geometry(frame)))
            .collect::<Vec<_>>(),
        [
            ("home", "Home & login", (0.0, 0.0, 1440.0, 900.0, 1)),
            ("card", "card", (1520.0, 0.0, 120.0, 4096.0, 2)),
        ]
    );
    state
        .update_design_frames(vec![moved(&board, "home", -50.0, 30.0, 800.0, 600.0, 7)])
        .unwrap();
    // The draft taken from `frame show` keeps the meta: the user's resize stays.
    ingest(
        &state,
        &board,
        "home",
        "<title> </title><meta name=\"soreno-frame\" content=\"width=1440,height=900\"><p>v2</p>",
    )
    .unwrap();
    let home = || {
        state
            .design_frames(&board.id)
            .unwrap()
            .into_iter()
            .find(|frame| frame.id == "home")
            .unwrap()
    };
    let kept = home();
    assert_eq!(
        (
            kept.title.as_str(),
            kept.html.contains("v2"),
            geometry(&kept)
        ),
        ("Home & login", true, (-50.0, 30.0, 800.0, 600.0, 7))
    );
    ingest(
        &state,
        &board,
        "home",
        "<meta name=\"soreno-frame\" content=\"width=1440, height=1600\"><p>v3</p>",
    )
    .unwrap();
    assert_eq!(geometry(&home()), (-50.0, 30.0, 1440.0, 1600.0, 7));
    assert!(state
        .update_design_frames(vec![moved(&board, "home", 0.0, 0.0, 80.0, 600.0, 7)])
        .is_err());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn after_moves_a_frame_behind_its_anchor_within_the_row() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    for id in ["a", "b", "c"] {
        ingest(&state, &board, id, "<p>").unwrap();
    }
    let row = || {
        let mut frames = state.design_frames(&board.id).unwrap();
        frames.sort_by(|left, right| left.x.total_cmp(&right.x));
        frames
            .iter()
            .map(|frame| format!("{}@{},{}", frame.id, frame.x, frame.y))
            .collect::<Vec<_>>()
    };
    ingest(
        &state,
        &board,
        "new",
        "<meta name=soreno-frame content=after=a><p>",
    )
    .unwrap();
    assert_eq!(row(), ["a@0,0", "new@1360,0", "b@2720,0", "c@4080,0"]);
    // The frames after it close its gap; the anchor's next frame makes room.
    ingest(
        &state,
        &board,
        "a",
        "<meta name=soreno-frame content=after=b><p>",
    )
    .unwrap();
    assert_eq!(row(), ["new@0,0", "b@1360,0", "a@2720,0", "c@4080,0"]);
    // A draft taken from `frame show` keeps `after`: the user's move stays.
    state
        .update_design_frames(vec![moved(&board, "a", 2720.0, 2000.0, 1280.0, 800.0, 1)])
        .unwrap();
    ingest(
        &state,
        &board,
        "a",
        "<meta name=soreno-frame content=after=b><p>v2",
    )
    .unwrap();
    ingest(
        &state,
        &board,
        "lost",
        "<meta name=soreno-frame content=after=gone><p>",
    )
    .unwrap();
    assert_eq!(
        row(),
        [
            "new@0,0",
            "b@1360,0",
            "a@2720,2000",
            "c@4080,0",
            "lost@5440,0"
        ]
    );
    std::fs::remove_dir_all(&directory).unwrap();
}

fn positions(state: &AgentSessions, board: &DesignBoard) -> Vec<String> {
    state
        .design_frames(&board.id)
        .unwrap()
        .iter()
        .map(|frame| format!("{}@{},{}", frame.id, frame.x, frame.y))
        .collect()
}

#[test]
fn automatic_placements_stay_within_the_coordinate_limit() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    for id in ["left", "a", "b"] {
        ingest(&state, &board, id, "<p>").unwrap();
    }
    state
        .update_design_frames(vec![
            moved(&board, "a", 9_998_000.0, 2000.0, 1280.0, 800.0, 2),
            moved(&board, "b", 9_999_360.0, 2000.0, 1280.0, 800.0, 3),
        ])
        .unwrap();
    let before = positions(&state, &board);
    // Right of the others, or pushing `b` past the limit: the whole write is refused.
    assert!(ingest(&state, &board, "new", "<p>").is_err());
    assert!(ingest(
        &state,
        &board,
        "new",
        "<meta name=soreno-frame content=after=a><p>"
    )
    .is_err());
    assert!(ingest(
        &state,
        &board,
        "left",
        "<meta name=soreno-frame content=after=a><p>v2"
    )
    .is_err());
    assert_eq!(positions(&state, &board), before);
    assert!(!state.design_frames(&board.id).unwrap()[0]
        .html
        .contains("v2"));
    // Only the final position counts.
    ingest(
        &state,
        &board,
        "new",
        "<meta name=soreno-frame content=after=left><p>",
    )
    .unwrap();
    assert_eq!(
        positions(&state, &board).last().map(String::as_str),
        Some("new@1360,0")
    );
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_frame_beyond_the_limit_stays_until_moved_and_comes_back_within_it() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    ingest(&state, &board, "home", "<p>").unwrap();
    ingest(&state, &board, "stray", "<p>").unwrap();
    state
        .kanban(|db, _| {
            db.execute(
                "UPDATE design_frames SET x=2e7 WHERE board_id=?1 AND id='stray'",
                [&board.id],
            )
            .map_err(|error| error.to_string())
        })
        .unwrap();
    ingest(&state, &board, "stray", "<p>v2").unwrap();
    ingest(
        &state,
        &board,
        "new",
        "<meta name=soreno-frame content=after=home><p>",
    )
    .unwrap();
    assert_eq!(
        positions(&state, &board),
        ["home@0,0", "stray@20000000,0", "new@1360,0"]
    );
    assert!(ingest(&state, &board, "far", "<p>").is_err());
    let copy = state
        .duplicate_design_frame(&board.id, &board.id, "stray", None)
        .unwrap();
    assert_eq!(
        (copy.id.as_str(), copy.x, copy.y),
        ("stray-copy", 10_000_000.0, 40.0)
    );
    let before = state
        .update_design_frames(vec![moved(&board, "stray", 2720.0, 0.0, 1280.0, 800.0, 1)])
        .unwrap();
    assert_eq!((before[0].x, before[0].y), (10_000_000.0, 0.0));
    let undo = moved(
        &board,
        "stray",
        before[0].x,
        before[0].y,
        before[0].width,
        before[0].height,
        before[0].z,
    );
    state.update_design_frames(vec![undo]).unwrap();
    let deleted = state.delete_design_frame(&board.id, "stray", None).unwrap();
    assert_eq!((deleted.x, deleted.y), (10_000_000.0, 0.0));
    let restored = state
        .restore_design_frame(DesignFrame { x: 2e7, ..deleted })
        .unwrap();
    assert_eq!((restored.x, restored.y), (10_000_000.0, 0.0));
    assert!(restored.html.contains("v2"));
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn invalid_frame_files_are_refused() {
    for refused in [
        b"\xff\xfe</html>".as_slice(),
        b" \n",
        b"<!DOCTYPE html><title>Half written",
        b"<meta http-equiv=Refresh content=0;url=https://example.com></html>",
        b"<meta content='0' HTTP-EQUIV='refresh'></html>",
        b"<meta title='>' http-equiv=\"refr&#101;sh\" content=0;url=https://example.com></html>",
    ] {
        assert!(
            design::frame_file::parse_frame(refused).is_err(),
            "{refused:?}"
        );
    }
    assert!(design::frame_file::parse_frame(&vec![b'a'; design::FRAME_LIMIT + 1]).is_err());
    assert!(design::frame_file::parse_frame(b"<meta charset=utf-8></HTML>\n").is_ok());
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    let other = memory_state();
    other.save_project(project()).unwrap();
    other.save_session(session()).unwrap();
    assert!(other
        .kanban(|db, _| design::ingest_frame(
            db,
            "session",
            &board.id,
            "home",
            design::frame_file::parse_frame(b"<p></html>").unwrap()
        ))
        .is_err());
    assert!(state.design_frames(&board.id).unwrap().is_empty());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_duplicate_takes_the_next_free_copy_id_on_top() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    ingest(&state, &board, "home", "<title>Home</title>").unwrap();
    let first = state
        .duplicate_design_frame(&board.id, &board.id, "home", None)
        .unwrap();
    let second = state
        .duplicate_design_frame(&board.id, &board.id, "home", None)
        .unwrap();
    assert_eq!(
        (first.id.as_str(), first.title.as_str(), geometry(&first)),
        ("home-copy", "Home", (40.0, 40.0, 1280.0, 800.0, 2))
    );
    assert_eq!(
        (second.id.as_str(), geometry(&second)),
        ("home-copy-2", (40.0, 40.0, 1280.0, 800.0, 3))
    );
    let long = "a".repeat(100);
    ingest(&state, &board, &long, "<p>").unwrap();
    let copy = state
        .duplicate_design_frame(&board.id, &board.id, &long, None)
        .unwrap();
    assert_eq!(copy.id, format!("{}-copy", "a".repeat(95)));
    state.delete_design_frame(&board.id, "home", None).unwrap();
    assert!(state
        .duplicate_design_frame(&board.id, &board.id, "home", None)
        .is_err());
    let count = || state.design_frames(&board.id).unwrap().len() as i64;
    let missing = design::FRAME_CAPACITY - count();
    lock(&state.store)
        .unwrap()
        .db
        .execute(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?2)
            INSERT INTO design_frames(board_id,id,title,html,x,y,width,height,z,updated_at)
            SELECT ?1, 'filler-' || i, 'Filler', '</html>', 0, 0, 120, 120, 0, '' FROM n",
            params![board.id, missing],
        )
        .unwrap();
    assert_eq!(count(), design::FRAME_CAPACITY);
    assert!(state
        .duplicate_design_frame(&board.id, &board.id, &long, None)
        .is_err());
    assert_eq!(count(), design::FRAME_CAPACITY);
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn gallery_reads_only_the_first_screens_in_reading_order() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    for id in ["a", "b", "c", "d", "e", "f"] {
        ingest(&state, &board, id, "<p>screen").unwrap();
    }
    ingest(
        &state,
        &board,
        "new",
        "<meta name=soreno-frame content=after=a>new",
    )
    .unwrap();
    let preview = state.design_preview(&board.id).unwrap();
    assert_eq!(
        preview
            .iter()
            .map(|frame| frame.id.as_str())
            .collect::<Vec<_>>(),
        ["a", "new", "b", "c", "d", "e"]
    );
    assert!(preview[1].html.contains("new</html>"));
    assert_eq!(state.design_frames(&board.id).unwrap().len(), 7);
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_frame_pasted_on_another_board_keeps_its_id_when_free() {
    let (state, directory) = board_state();
    let source = create_board(&state, Some("project"), &directory);
    let target = create_board(&state, Some("project"), &directory);
    ingest(&state, &source, "home", "<title>Home</title>").unwrap();
    let pasted = state
        .duplicate_design_frame(&target.id, &source.id, "home", Some((500.0, -20.0)))
        .unwrap();
    assert_eq!(
        (
            pasted.board_id.as_str(),
            pasted.id.as_str(),
            pasted.title.as_str()
        ),
        (target.id.as_str(), "home", "Home")
    );
    assert_eq!(geometry(&pasted), (500.0, -20.0, 1280.0, 800.0, 1));
    let again = state
        .duplicate_design_frame(&target.id, &source.id, "home", Some((0.0, 0.0)))
        .unwrap();
    assert_eq!((again.id.as_str(), again.z), ("home-copy", 2));
    assert!(state
        .duplicate_design_frame(&target.id, &source.id, "home", Some((f64::NAN, 0.0)))
        .is_err());
    assert_eq!(state.design_frames(&target.id).unwrap().len(), 2);
    assert_eq!(state.design_frames(&source.id).unwrap().len(), 1);
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_deleted_frame_is_restored_as_it_was_once() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    ingest(&state, &board, "home", "<title>Home</title>").unwrap();
    state
        .update_design_frames(vec![moved(&board, "home", -50.0, 30.0, 800.0, 600.0, 7)])
        .unwrap();
    // The agent rewrites the frame after the front's last snapshot.
    ingest(&state, &board, "home", "<title>Home</title><p>v2</p>").unwrap();
    let stored = state.design_frames(&board.id).unwrap().pop().unwrap();
    let moved = state.delete_design_frame(&board.id, "home", None).unwrap();
    assert_eq!(moved, stored);
    assert!(moved.html.contains("v2"));
    let restored = state.restore_design_frame(moved.clone()).unwrap();
    assert_eq!(
        (
            restored.title.as_str(),
            restored.html.as_str(),
            geometry(&restored)
        ),
        ("Home", moved.html.as_str(), geometry(&moved))
    );
    assert_eq!(state.design_frames(&board.id).unwrap(), [restored]);
    assert!(state.restore_design_frame(moved.clone()).is_err());
    assert!(state
        .restore_design_frame(DesignFrame {
            id: "other".into(),
            html: "<meta http-equiv=refresh></html>".into(),
            ..moved
        })
        .is_err());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_deleted_frame_mentioning_assets_in_text_and_shown_code_comes_back() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    let reference = state
        .cli_import_asset(
            &board.session_id,
            &board.id,
            Some("png"),
            b"\x89PNG\r\n\x1a\npixels",
        )
        .unwrap();
    // Text attributes and shown code only mention references; a script string loads one.
    let html = format!(
        "<title>Logo</title><img src=\"{reference}\" alt=\"{reference} (logo)\" title=\"Voir {reference}.\">\
        <code>background:url(soreno-asset:&lt;SHA-256&gt;)</code><code>img.src = 'soreno-asset:x'</code>\
        <script>img.src = `{reference}`</script>"
    );
    ingest(&state, &board, "logo", &html).unwrap();
    assert!(ingest(
        &state,
        &board,
        "broken",
        "<script>img.src = 'soreno-asset:abc'</script>"
    )
    .is_err());
    let deleted = state.delete_design_frame(&board.id, "logo", None).unwrap();
    let restored = state.restore_design_frame(deleted.clone()).unwrap();
    assert_eq!(restored.html, deleted.html);
    assert_eq!(state.design_frames(&board.id).unwrap(), [restored]);

    // A frame stored under older syntax rules is restored, copied and exported by its hashes.
    let hash = reference.strip_prefix("soreno-asset:").unwrap();
    let legacy = format!(
        "<title>Old</title><img src=\"{reference}\"><script>img.src = 'soreno-asset:abc'</script>"
    );
    assert!(ingest(&state, &board, "old", &legacy).is_err());
    let old = DesignFrame {
        id: "old".into(),
        html: format!("{legacy}</html>"),
        ..deleted.clone()
    };
    state.restore_design_frame(old.clone()).unwrap();
    let other = create_board(&state, Some("project"), &directory);
    state
        .duplicate_design_frame(&other.id, &board.id, "old", Some((0.0, 0.0)))
        .unwrap();
    for board_id in [&board.id, &other.id] {
        let asset = state.cli_frame_asset(board_id, "old", hash).unwrap();
        assert_eq!(asset.unwrap().0, "image/png");
    }
    // An unknown hash is still refused.
    let unknown = format!("{legacy}<p>soreno-asset:{}</p></html>", "1".repeat(64));
    assert!(state
        .restore_design_frame(DesignFrame {
            id: "unknown".into(),
            html: unknown,
            ..old
        })
        .is_err());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn the_conversation_keeps_prompts_and_each_designer_turn_with_its_frames() {
    let (state, directory) = board_state();
    let board = create_board(&state, None, &directory);
    let session = board.session_id.as_str();
    ingest(&state, &board, "old", "<title>Old</title>").unwrap();
    state
        .kanban(|db, _| {
            db.execute("UPDATE design_frames SET updated_at='2000-01-01T00:00:00.000Z'", [])
                .map_err(|error| error.to_string())?;
            db.execute(
                "INSERT INTO agent_session_messages (id, session_id, body, status, created_at, delivered_at, display) VALUES
                ('m1', ?1, 'settings', 'delivered', '2000-01-01', '2000-01-01T00:00:01.000Z', 'Add settings'),
                ('lost', ?1, 'x', 'failed', '2000-01-01', NULL, 'Never delivered'),
                ('m2', ?1, 'darker', 'queued', '2000-01-01', NULL, 'Darker')",
                [session],
            )
            .map_err(|error| error.to_string())
        })
        .unwrap();
    ingest(&state, &board, "settings", "<title>Settings</title>").unwrap();
    let record = |turn: &str, message: &str| {
        state
            .kanban(|db, _| design::record_turn(db, session, turn, message))
            .unwrap()
    };
    record("t1", "Added Settings. Keep sign-out here?");
    // Every later status read sees the same turn.
    record("t1", "Added Settings. Keep sign-out here?");
    // A coding agent's turn is not the board's.
    state
        .kanban(|db, _| design::record_turn(db, "session", "t9", "Implemented."))
        .unwrap();
    let entries: Vec<_> = state
        .design_conversation(&board.id)
        .unwrap()
        .into_iter()
        .map(|entry| (entry.role, entry.text, entry.frame_ids))
        .collect();
    let line = |role: &str, text: &str, frames: &[&str]| {
        (
            role.to_owned(),
            text.to_owned(),
            frames
                .iter()
                .map(|frame| frame.to_string())
                .collect::<Vec<_>>(),
        )
    };
    assert_eq!(
        entries,
        [
            line("user", "Add settings", &[]),
            line(
                "agent",
                "Added Settings. Keep sign-out here?",
                &["settings"]
            ),
            line("user", "Darker", &[]),
        ]
    );
    std::fs::remove_dir_all(&directory).unwrap();
}

#[cfg(unix)]
#[test]
fn a_design_agent_launches_with_the_design_instruction() {
    use std::os::unix::fs::PermissionsExt;

    let (state, directory) = board_state();
    std::fs::create_dir_all(&directory).unwrap();
    let executable = directory.join("claude");
    std::fs::write(
        &executable,
        "#!/bin/sh\n: > \"$0.argv\"\nfor arg do printf '%s\\0' \"$arg\" >> \"$0.argv\"; done\n: > \"$0.ready\"\nexec sleep 30\n",
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    let board = state
        .create_design_board_with(
            "Maquettes",
            false,
            Some("project"),
            executable.to_str().unwrap(),
            DesignLaunch {
                effort: None,
                model: Some("fable"),
                skills: &[],
            },
            || unreachable!(),
        )
        .unwrap();
    state.start(&board.session_id, 80, 24, None).unwrap();
    assert!(state
        .set_design_board_launch(&board.id, DesignLaunch::default())
        .is_err());
    wait_for(|| directory.join("claude.ready").exists());
    let runtime = state.runtime(&board.session_id).unwrap().unwrap();
    let private = lock(&runtime.local_attachment_directory)
        .unwrap()
        .clone()
        .unwrap();
    let argv = std::fs::read_to_string(directory.join("claude.argv")).unwrap();
    let argv = argv.split_terminator('\0').collect::<Vec<_>>();
    let prompt = argv
        .windows(2)
        .find(|pair| pair[0] == "--append-system-prompt")
        .map(|pair| pair[1])
        .unwrap();
    assert_eq!(prompt, design::instruction(Some(private.to_str().unwrap())));
    assert!(argv.contains(&"--model=fable"));
    assert!(argv
        .windows(2)
        .any(|pair| pair == ["--permission-mode", "dontAsk"]));
    assert!(argv.contains(
        &format!(
            "--allowedTools=Read,Glob,Grep,Edit(/{0}/**),Bash(soreno design frame *)",
            private.to_str().unwrap()
        )
        .as_str()
    ));
    state.stop(&board.session_id).unwrap();
    state.shutdown();
    std::fs::remove_dir_all(&directory).unwrap();
}

/// A Claude Code stand-in: links and notifications go only to a recognized agent CLI.
fn coder(state: &AgentSessions, directory: &Path) {
    let executable = directory.join("claude");
    std::fs::write(&executable, "#!/bin/sh\nexec sleep 30\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    state
        .save_session(AgentSession {
            id: "coder".into(),
            executable: executable.to_str().unwrap().into(),
            args: Vec::new(),
            ..session()
        })
        .unwrap();
}

fn links(state: &AgentSessions) -> Vec<(String, String)> {
    state
        .workspace()
        .unwrap()
        .design_board_sessions
        .into_iter()
        .map(|link| (link.board_id, link.session_id))
        .collect()
}

#[test]
fn a_coding_session_follows_one_board_until_either_is_deleted() {
    let (state, directory) = board_state();
    let first = create_board(&state, Some("project"), &directory);
    let second = create_board(&state, Some("project"), &directory);
    coder(&state, &directory);
    state
        .save_session(AgentSession {
            id: "service".into(),
            kind: "service".into(),
            service_id: Some("web".into()),
            working_directory: Some("/app".into()),
            ..session()
        })
        .unwrap();
    // A plain shell would run the notification typed into it.
    state
        .save_session(AgentSession {
            id: "shell".into(),
            ..session()
        })
        .unwrap();
    for session_id in [first.session_id.as_str(), "service", "shell"] {
        assert!(state.link_design_session(session_id, &first.id).is_err());
    }
    assert!(links(&state).is_empty());
    assert!(state.link_design_session("coder", "missing").is_err());

    state.link_design_session("coder", &first.id).unwrap();
    state.link_design_session("coder", &second.id).unwrap();
    assert_eq!(links(&state), [(second.id.clone(), "coder".into())]);
    state.unlink_design_session("coder").unwrap();
    assert!(links(&state).is_empty());

    state.link_design_session("coder", &first.id).unwrap();
    state.delete_design_board(&first.id).unwrap();
    assert!(links(&state).is_empty());
    state.link_design_session("coder", &second.id).unwrap();
    state.delete_session("coder").unwrap();
    assert!(links(&state).is_empty());

    state
        .save_session(AgentSession {
            id: "chat".into(),
            kind: conversation::KIND.into(),
            executable: conversation::EXECUTABLE.into(),
            args: Vec::new(),
            ..session()
        })
        .unwrap();
    state.link_design_session("chat", &second.id).unwrap();
    assert_eq!(links(&state), [(second.id.clone(), "chat".into())]);
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_coding_agent_writes_only_into_the_board_it_is_still_linked_to() {
    let (state, directory) = board_state();
    let a = create_board(&state, Some("project"), &directory);
    let b = create_board(&state, Some("project"), &directory);
    coder(&state, &directory);
    let titles = |board: &DesignBoard| -> Vec<String> {
        state
            .design_frames(&board.id)
            .unwrap()
            .into_iter()
            .map(|frame| frame.title)
            .collect()
    };

    state.link_design_session("coder", &a.id).unwrap();
    state
        .cli_put_frame("coder", &a.id, "home", "<title>Home</title></html>")
        .unwrap();
    assert_eq!(titles(&a), ["Home"]);

    state.link_design_session("coder", &b.id).unwrap();
    assert_eq!(
        state.cli_put_frame("coder", &a.id, "home", "<title>Late</title></html>"),
        Err(design::BOARD_CHANGED.into())
    );
    assert_eq!(
        state.delete_design_frame(&a.id, "home", Some("coder")),
        Err(design::BOARD_CHANGED.into())
    );
    assert_eq!(titles(&a), ["Home"]);
    assert!(titles(&b).is_empty());

    state.unlink_design_session("coder").unwrap();
    assert_eq!(
        state.cli_put_frame("coder", &b.id, "home", "<title>Late</title></html>"),
        Err(design::BOARD_CHANGED.into())
    );
    assert!(titles(&b).is_empty());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn launch_attachments_name_the_selected_frames_of_the_board_only() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    let other = create_board(&state, Some("project"), &directory);
    ingest(&state, &board, "home", "<title>Home</title>").unwrap();
    ingest(&state, &board, "card", "<title>Card</title>").unwrap();
    ingest(&state, &other, "elsewhere", "<p>").unwrap();
    let selection = |frame_ids: &[&str], instructions: Option<&str>| DesignFrameSelection {
        board_id: board.id.clone(),
        frame_ids: frame_ids.iter().map(|id| (*id).into()).collect(),
        instructions: instructions.map(Into::into),
    };
    let attachment = state
        .design_prompt_attachments(&selection(&["card", "home"], Some("  Use Tailwind.\n")))
        .unwrap();
    assert_eq!(attachment.len(), 1);
    assert_eq!(attachment[0].filename, "instructions.md");
    let text = String::from_utf8_lossy(&attachment[0].bytes);
    assert!(text.starts_with("# Design board \"Maquettes\"\n"), "{text}");
    assert!(
        text.contains("- Card (`card`, 1280×800)\n- Home (`home`, 1280×800)\n"),
        "{text}"
    );
    assert!(
        text.contains("\n## User instructions\n\nUse Tailwind.\n"),
        "{text}"
    );
    assert!(text.contains("soreno design frame show -- <id>"), "{text}");
    assert!(!text.contains("<title>Card"), "{text}");
    let blank = state
        .design_prompt_attachments(&selection(&["home"], Some(" \n")))
        .unwrap();
    assert!(!String::from_utf8_lossy(&blank[0].bytes).contains("User instructions"));
    assert!(state
        .design_prompt_attachments(&selection(&["home"], Some(&"a".repeat(16 * 1024 + 1))))
        .is_err());
    assert!(state
        .design_prompt_attachments(&selection(&["elsewhere"], None))
        .is_err());
    std::fs::remove_dir_all(&directory).unwrap();
}

#[cfg(unix)]
#[test]
fn a_running_agent_is_told_to_read_the_board_with_the_cli() {
    let (state, directory) = board_state();
    let board = create_board(&state, Some("project"), &directory);
    ingest(&state, &board, "home", "<title>Home</title>").unwrap();
    coder(&state, &directory);
    state.save_session(session()).unwrap();
    assert!(state.send_design_to_session("session", &board.id).is_err());
    assert_eq!(
        state.send_design_to_session("coder", &board.id),
        Err(design::BOARD_CHANGED.into())
    );
    state.link_design_session("coder", &board.id).unwrap();
    assert!(state
        .send_design_to_session("coder", &board.id)
        .is_err_and(|error| error == design::NOT_RUNNING));

    state.start("coder", 80, 24, None).unwrap();
    let (message, _) = state.send_design_to_session("coder", &board.id).unwrap();
    // One line, typed into the agent's prompt as is: the board and the CLI, no rules or HTML.
    assert!(!message.body.contains('\n'));
    assert!(message.body.contains("design board \"Maquettes\""));
    assert!(message.body.contains("soreno design frame show -- <id>"));
    state.stop("coder").unwrap();
    state.shutdown();
    std::fs::remove_dir_all(&directory).unwrap();
}

#[cfg(unix)]
#[test]
fn a_queued_link_notification_fails_once_its_link_is_gone() {
    let (state, directory) = board_state();
    let a = create_board(&state, Some("project"), &directory);
    let b = create_board(&state, Some("project"), &directory);
    coder(&state, &directory);
    // No delivery worker runs here: everything sent stays queued, as while the agent works.
    state.start("coder", 80, 24, None).unwrap();
    let status = |id: &str| {
        state
            .session_messages("coder")
            .unwrap()
            .into_iter()
            .find(|message| message.id == id)
            .map(|message| (message.status, message.error))
            .unwrap()
    };
    let queued = ("queued".to_owned(), None);
    let changed = ("failed".to_owned(), Some(design::BOARD_CHANGED.to_owned()));
    state
        .send_message("coder", "user", "Corrige le verrou.", None)
        .unwrap();

    state.link_design_session("coder", &a.id).unwrap();
    let (to_a, _) = state.send_design_to_session("coder", &a.id).unwrap();
    state.link_design_session("coder", &b.id).unwrap();
    assert_eq!(status(&to_a.id), changed);
    let (to_b, _) = state.send_design_to_session("coder", &b.id).unwrap();
    assert_eq!(status(&to_b.id), queued);
    state.unlink_design_session("coder").unwrap();
    assert_eq!(status(&to_b.id), changed);

    state.link_design_session("coder", &a.id).unwrap();
    let (again, _) = state.send_design_to_session("coder", &a.id).unwrap();
    state.delete_design_board(&a.id).unwrap();
    assert_eq!(status(&again.id), changed);
    assert_eq!(status("user"), queued);
    state.stop("coder").unwrap();
    state.shutdown();
    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn a_design_agent_launches_confined_to_its_private_directory() {
    use conversations::Provider;
    let launch = |provider, directory: &str, design, windows_local| {
        let mut args = vec!["--model".to_owned(), "m".to_owned()];
        issue_requests::add_instruction(&mut args, provider, directory, design, windows_local)
            .map(|()| args)
    };
    let claude = launch(Provider::Claude, "/tmp/soreno/private", true, false).unwrap();
    assert_eq!(
        claude[..3],
        [
            "--permission-mode",
            "dontAsk",
            "--allowedTools=Read,Glob,Grep,Edit(//tmp/soreno/private/**),Bash(soreno design frame *)",
        ]
    );
    let windows = launch(Provider::Claude, r"C:\Users\Ann[work]\private", true, true).unwrap();
    assert_eq!(
        windows[2],
        r"--allowedTools=Read,Glob,Grep,Edit(//c/Users/Ann\[work\]/private/**),Bash(soreno design frame *)"
    );
    // The instruction reaches `claude.ps1` shims too.
    assert!(legacy_powershell_args_safe(&windows));
    let posix = launch(Provider::Claude, r"/tmp/!a/b*?\c", true, false).unwrap();
    assert!(
        posix[2].contains(r"Edit(//tmp/\!a/b\*\?\\c/**)"),
        "{posix:?}"
    );
    assert!(launch(Provider::Claude, "/tmp/a (b)", true, false).is_err());

    let codex = launch(Provider::Codex, "/tmp/p", true, false).unwrap();
    assert_eq!(
        codex[..8],
        [
            "--ask-for-approval",
            "never",
            "-c",
            "default_permissions=\"soreno_design\"",
            "-c",
            "permissions.soreno_design.filesystem={\":root\"=\"read\",\"/tmp/p\"=\"write\"}",
            "-c",
            "permissions.soreno_design.network.enabled=true",
        ]
    );
    // A native Windows line cannot hold the whole instruction: it goes into the private directory.
    let private = unique_temp_path("design-windows-codex");
    std::fs::create_dir_all(&private).unwrap();
    let path = private.to_str().unwrap();
    let codex = launch(Provider::Codex, path, true, true).unwrap();
    assert_eq!(
        codex[5],
        format!("permissions.soreno_design.filesystem={{':root'='read','{path}'='write'}}")
    );
    let file = private.join("design-instructions.md");
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        design::instruction(Some(path))
    );
    assert!(codex.contains(&format!(
        "developer_instructions='Soreno design board. Before any other step, read {} and follow it for every request.'",
        file.display()
    )));
    std::fs::remove_dir_all(&private).unwrap();

    assert_eq!(
        launch(Provider::Omp, "/tmp/p", true, false).unwrap(),
        [
            "--tools=read,grep,glob,edit,write,bash",
            "--approval-mode=yolo",
            "--no-skills",
            "--model",
            "m"
        ]
    );
    assert_eq!(
        launch(Provider::Pi, "/tmp/p", true, false).unwrap(),
        [
            "--tools",
            "read,grep,find,ls,edit,write,bash",
            "--model",
            "m"
        ]
    );

    // Coding agents keep their own permissions.
    for provider in [
        Provider::Claude,
        Provider::Codex,
        Provider::Omp,
        Provider::Pi,
    ] {
        let args = launch(provider, "/tmp/p", false, false).unwrap();
        assert!(
            !args.iter().any(|arg| arg.starts_with("--permission-mode")
                || arg.starts_with("--allowedTools")
                || arg.starts_with("--ask-for-approval")
                || arg.starts_with("default_permissions")
                || arg.starts_with("--tools")
                || arg == "--no-skills"
                || arg.starts_with("--approval-mode")),
            "{args:?}"
        );
    }
}
