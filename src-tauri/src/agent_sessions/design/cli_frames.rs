//! What the `soreno` CLI reads from and writes to the agent sessions: the caller's rights and
//! context, its board's frames, and the issues it creates.
use super::super::{
    get, issue_requests, list, lock, AgentProject, AgentSession, AgentSessions, CreatedIssue,
    LinearIssueCreator, Result,
};
use super::{
    assets, board_session, find_frame, frame_file::parse_frame, frame_layout::FrameSummary,
    ingest_frame, instruction, ordered_frames, require_session_board, session_board,
    valid_frame_id, DesignFrame, PROJECT_ID,
};
use crate::cli_bridge::Caller;
use crate::kanban::KanbanSource;

impl AgentSessions {
    /// How to write frames, for any agent asked to: the designer gets it at launch.
    pub(crate) fn cli_design_guide() -> String {
        instruction(None)
    }

    /// How a coding agent implements the mockups.
    pub(crate) fn cli_mockups_note() -> &'static str {
        super::MOCKUPS
    }

    /// The session a CLI token names; `None` once it is deleted.
    pub(crate) fn cli_caller(&self, session_id: &str) -> Result<Option<Caller>> {
        let store = lock(&self.store)?;
        let Some(session) = get::<AgentSession>(&store.db, "agent_sessions", session_id)? else {
            return Ok(None);
        };
        let linked_issue = issue_requests::linked_issue(&store.db, session_id)?;
        Ok(Some(Caller {
            session_id: session.id.clone(),
            session_name: session.display_name().to_owned(),
            project_id: session.project_id.clone(),
            designer: session.design,
            agent: issue_requests::agent_name(&session),
            board_id: session_board(&store.db, session_id)?,
            linked_issue,
        }))
    }

    /// The projects a session can be requested in: all but the design boards' own.
    pub(crate) fn cli_projects(&self) -> Result<Vec<AgentProject>> {
        let mut projects: Vec<AgentProject> = list(&lock(&self.store)?.db, "agent_projects")?;
        projects.retain(|project| project.id != PROJECT_ID);
        Ok(projects)
    }

    /// Any ID, even an invalid one, is looked up: a missing board is not a malformed request.
    pub(crate) fn cli_board_exists(&self, board_id: &str) -> Result<bool> {
        Ok(board_session(&lock(&self.store)?.db, board_id)?.is_some())
    }

    /// The board's frames in reading order.
    pub(crate) fn cli_frames(&self, board_id: &str) -> Result<Vec<FrameSummary>> {
        ordered_frames(&lock(&self.store)?.db, board_id)
    }

    pub(crate) fn cli_import_asset(
        &self,
        session_id: &str,
        board_id: &str,
        extension: Option<&str>,
        bytes: &[u8],
    ) -> Result<String> {
        let asset = assets::prepare(extension, bytes)?;
        self.kanban(|db, _| {
            require_session_board(db, session_id, board_id)?;
            assets::import(db, board_id, &asset)
        })
    }

    pub(crate) fn cli_frame(&self, board_id: &str, frame_id: &str) -> Result<Option<DesignFrame>> {
        find_frame(&lock(&self.store)?.db, board_id, frame_id)
    }

    /// The MIME type and bytes of asset `hash`, only when frame `frame_id` of the board
    /// references it; `None` otherwise.
    pub(crate) fn cli_frame_asset(
        &self,
        board_id: &str,
        frame_id: &str,
        hash: &str,
    ) -> Result<Option<(String, Vec<u8>)>> {
        let store = lock(&self.store)?;
        let Some(frame) = find_frame(&store.db, board_id, frame_id)? else {
            return Ok(None);
        };
        if !assets::hashes(&frame.html).contains(hash) {
            return Ok(None);
        }
        assets::load(&store.db, board_id, hash).map(Some)
    }

    /// Stores the frame as a frame file of the session would be.
    pub(crate) fn cli_put_frame(
        &self,
        session_id: &str,
        board_id: &str,
        frame_id: &str,
        html: &str,
    ) -> Result<()> {
        if !valid_frame_id(frame_id) {
            return Err(format!(
                "invalid frame id \"{frame_id}\": use 1 to 100 letters, digits, '.', '_' or '-'."
            ));
        }
        let frame = parse_frame(html.as_bytes())?;
        self.kanban(|db, _| ingest_frame(db, session_id, board_id, frame_id, frame))
    }

    /// Creates the issue the caller asks for.
    pub(crate) fn cli_create_issue(
        &self,
        caller: &Caller,
        title: String,
        description: Option<String>,
        linear: bool,
        project: Option<String>,
        create_linear: Result<Option<LinearIssueCreator<'_>>>,
    ) -> Result<CreatedIssue> {
        let linked_linear_issue = caller
            .linked_issue
            .as_ref()
            .filter(|issue| issue.source == KanbanSource::Linear)
            .map(|issue| issue.id.clone());
        self.create_requested_issue(
            &caller.session_id,
            &caller.project_id,
            linked_linear_issue,
            issue_requests::IssueContent {
                title,
                description,
                linear,
                project,
            },
            create_linear,
        )
    }

    /// The `kanban-issue-request` event announcing what the caller did to `issue`.
    pub(crate) fn cli_issue_event(
        caller: &Caller,
        title: &str,
        updated: bool,
        issue: CreatedIssue,
    ) -> serde_json::Value {
        serde_json::to_value(issue_requests::KanbanIssueRequestEvent {
            session_id: caller.session_id.clone(),
            session_name: caller.session_name.clone(),
            title: title.to_owned(),
            updated,
            issue,
        })
        .unwrap_or_default()
    }
}
