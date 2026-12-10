pub(super) const ORGANIZATION_QUERY: &str = "query LinearOrganization { organization { id name } }";
/// Ids are UUIDs: whichever connection lists the id tells the workspace holds it.
pub(super) const OWNER_QUERY: &str = r#"
query LinearOwner($id: ID!) {
  issues(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { id } }
  teams(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { id } }
  projects(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { id } }
  comments(filter: { id: { eq: $id } }, includeArchived: true, first: 1) { nodes { id } }
}
"#;
pub(super) const TEAMS_QUERY: &str = r#"
query LinearTeams {
  teams(first: 250) { nodes { id key name } }
}
"#;
// `concat!` only accepts literals, so the shared issue selection is a macro rather than a const.
macro_rules! board_issue_fragment {
    () => {
        r#"
fragment LinearBoardIssue on Issue {
  id identifier title url priority createdAt updatedAt
  parent { id identifier title }
  state { id }
  assignee { id name avatarUrl }
  project { id name color }
  labelIds
  labels(first: 20) { nodes { id name color } }
  attachments(first: 10) { nodes { url sourceType } }
}
"#
    };
}
// shortcut: only a team's first 250 members and projects are listed, without paging; page them if larger teams appear.
pub(super) const TEAM_BOARD_QUERY: &str = concat!(
    r#"
query LinearTeamBoard($id: String!, $after: String) {
  team(id: $id) {
    states(first: 250) { nodes { id name type color position } }
    members(first: 250) { nodes { id name avatarUrl } }
    projects(first: 250) { nodes { id name color } }
    issues(first: 100, after: $after, orderBy: updatedAt) {
      nodes { ...LinearBoardIssue }
      pageInfo { hasNextPage endCursor }
    }
  }
}
"#,
    board_issue_fragment!()
);
pub(super) const CREATE_ISSUE_MUTATION: &str = concat!(
    r#"
mutation LinearCreateIssue($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
    issue { ...LinearBoardIssue }
  }
}
"#,
    board_issue_fragment!()
);
pub(super) const ISSUE_PLACEMENT_QUERY: &str = r#"
query LinearIssuePlacement($id: String!) {
  issue(id: $id) { team { id } project { id } }
}
"#;
pub(super) const ISSUE_TEAM_STATES_QUERY: &str = r#"
query LinearIssueTeamStates($id: String!) {
  issue(id: $id) { team { states(first: 250) { nodes { id name type color position } } } }
}
"#;
pub(super) const PROJECT_TEAMS_QUERY: &str = r#"
query LinearProjectTeams($id: String!) {
  project(id: $id) { teams(first: 50) { nodes { id key name } } }
}
"#;
// shortcut: only a project's first 10 teams are listed, without paging; page them if projects shared by more teams appear.
pub(super) const PROJECTS_QUERY: &str = r#"
query LinearProjects($after: String) {
  projects(first: 250, after: $after) {
    nodes { id name teams(first: 10) { nodes { id key name } } }
    pageInfo { hasNextPage endCursor }
  }
}
"#;
// shortcut: one page of 250, so past 250 linked Soreno projects some drop out of the board's project choices; batch the ids like `complete_labels` if that many links appear.
pub(super) const PROJECT_IDS_QUERY: &str = r#"
query LinearProjectIds($ids: [ID!]!) {
  projects(filter: { id: { in: $ids } }, includeArchived: true, first: 250) { nodes { id } }
}
"#;
pub(super) const UPDATE_ISSUE_MUTATION: &str = r#"
mutation LinearUpdateIssue($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) {
    success
    issue {
      id title url priority updatedAt
      state { id }
      assignee { id name avatarUrl }
      project { id name color }
      labelIds
      labels(first: 50) { nodes { id name color } }
    }
  }
}
"#;
pub(super) const UPDATE_ISSUE_DESCRIPTION_MUTATION: &str = r#"
mutation LinearUpdateIssueDescription($id: String!, $description: String!) {
  issueUpdate(id: $id, input: { description: $description }) {
    success
    issue { id description updatedAt }
  }
}
"#;
pub(super) const CREATE_COMMENT_MUTATION: &str = r#"
mutation LinearCreateComment($input: CommentCreateInput!) {
  commentCreate(input: $input) {
    success
    comment { id body createdAt user { id name avatarUrl } }
  }
}
"#;
pub(super) const DELETE_COMMENT_MUTATION: &str = r#"
mutation LinearDeleteComment($id: String!) {
  commentDelete(id: $id) { success }
}
"#;
pub(super) const DELETE_ISSUE_MUTATION: &str = r#"
mutation LinearDeleteIssue($id: String!) {
  issueDelete(id: $id) { success }
}
"#;
pub(super) const FILE_UPLOAD_MUTATION: &str = r#"
mutation LinearFileUpload($contentType: String!, $filename: String!, $size: Int!) {
  fileUpload(contentType: $contentType, filename: $filename, size: $size) {
    success
    uploadFile { uploadUrl assetUrl headers { key value } }
  }
}
"#;
pub(super) const TEAM_LABELS_QUERY: &str = r#"
query LinearTeamLabels($teamId: ID!, $after: String) {
  issueLabels(
    first: 250
    after: $after
    filter: { or: [{ team: { id: { eq: $teamId } } }, { team: { null: true } }] }
  ) {
    nodes { id name color isGroup }
    pageInfo { hasNextPage endCursor }
  }
}
"#;
pub(super) const CREATE_LABEL_MUTATION: &str = r#"
mutation LinearCreateLabel($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) {
    success
    issueLabel { id name color }
  }
}
"#;
pub(super) const LABELS_BY_ID_QUERY: &str = r#"
query LinearLabelsById($ids: [ID!]!, $first: Int!) {
  issueLabels(first: $first, includeArchived: true, filter: { id: { in: $ids } }) {
    nodes { id name color }
  }
}
"#;
// shortcut: only an issue's first 50 sub-issues are listed, without paging; page them if larger parents appear.
pub(super) const ISSUE_DETAIL_QUERY: &str = r#"
query LinearIssueDetail($id: String!) {
  issue(id: $id) {
    id identifier title url description branchName priority createdAt updatedAt
    parent { id identifier title description }
    children(first: 50) {
      nodes { id identifier title subIssueSortOrder state { id name type color position } }
    }
    state { id }
    team { id }
    creator { id name avatarUrl }
    assignee { id name avatarUrl }
    project { id name color }
    labelIds
    labels(first: 50) { nodes { id name color } }
    comments(first: 100) {
      nodes { id body createdAt user { id name avatarUrl } }
      pageInfo { hasNextPage endCursor }
    }
    attachments(first: 10) { nodes { url sourceType } }
  }
}
"#;
pub(super) const ISSUE_COMMENTS_QUERY: &str = r#"
query LinearIssueComments($id: String!, $after: String!) {
  issue(id: $id) {
    comments(first: 100, after: $after) {
      nodes { id body createdAt user { id name avatarUrl } }
      pageInfo { hasNextPage endCursor }
    }
  }
}
"#;
// `issues` rather than `issue(id:)`: an empty page, not an error, tells a workspace without it.
pub(super) const ISSUE_HEADER_QUERY: &str = r#"
query LinearIssueHeader($filter: IssueFilter!) {
  issues(filter: $filter, includeArchived: true, first: 1) {
    nodes { id identifier title updatedAt state { name } }
  }
}
"#;
