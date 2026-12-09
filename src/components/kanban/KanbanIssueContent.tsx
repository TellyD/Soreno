import { FolderOpen, GitPullRequest, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { openKanbanImage } from "../../data/kanbanApi";
import {
  type AgentProject,
  type AgentSession,
  type AgentSessionStatus,
  type AgentSessionKanbanIssue,
} from "../../domain/agentSessions";
import {
  isClosedStateType,
  kanbanImageName,
  kanbanPriorityName,
  type KanbanComment,
  type KanbanIssue,
  type KanbanIssueDetail,
  type KanbanIssuePatch,
  type KanbanIssueSelection,
  type KanbanLabel,
  type KanbanLinearProjectRef,
  type KanbanSubIssue,
  type KanbanUserRef,
  type KanbanWorkflowState,
} from "../../domain/kanban";
import {
  kanbanAgentComment,
  kanbanCommentTargets,
  type KanbanIssueAgentRequest,
  type KanbanIssueAgentSession,
} from "../../domain/kanbanAgent";
import { useI18n } from "../../i18n";
import { notifyError } from "../../notifications";
import { MarkdownContent, type MarkdownLocalLinks } from "../MarkdownContent";
import { AgentProjectIcon } from "../agents/AgentProjectIcon";
import { AgentProviderIcon } from "../agents/AgentProviderIcon";
import { IconButton } from "../ui/IconButton";
import {
  KanbanPriorityIcon,
  KanbanStateIcon,
  KanbanUserAvatar,
  kanbanDateFormatter,
  kanbanPriorityLabelKeys,
} from "./KanbanIssueCard";
import { KanbanCommentComposer } from "./KanbanCommentComposer";
import { KanbanCommentToAgent } from "./KanbanCommentToAgent";
import { KanbanIssueAgentSection } from "./KanbanIssueAgentSection";
import { KanbanIssueDescription } from "./KanbanIssueDescription";
import {
  KanbanAssigneeSelect,
  KanbanLabelDot,
  KanbanLabelsMenu,
  KanbanPrioritySelect,
  KanbanLinearProjectSelect,
  KanbanProjectSelect,
  KanbanStateSelect,
  type KanbanUnlinkedProjects,
} from "./KanbanIssueFieldControls";
import { KanbanIssueSidebar } from "./KanbanIssueSidebar";
import { KanbanIssueTitle } from "./KanbanIssueTitle";

type KanbanIssueDetailProps = {
  // Executable of the last started agent preset, if remembered.
  agentPreset: string | null;
  agentSession: KanbanIssueAgentSession | undefined;
  agentStarting: boolean;
  // Shown beside the issue's own session: comments go to that agent or nowhere, and it needs no open button.
  besideSession: boolean;
  // All agent sessions, statuses, terminal titles and issue links: comments go to the issue's or its project's agents.
  sessions: readonly AgentSession[];
  statuses: readonly AgentSessionStatus[];
  terminalTitles: Readonly<Record<string, string>>;
  issueSessions: readonly AgentSessionKanbanIssue[];
  // Last agent of the issue once its session was deleted.
  endedAgent: AgentSessionKanbanIssue | undefined;
  // The board copy is the source of truth for editable fields when the issue is on it.
  boardIssue: KanbanIssue | undefined;
  formatError: (error: unknown) => string;
  // Soreno projects an issue can belong to.
  kanbanProjects: readonly AgentProject[];
  // Where the agent may start instead of the issue's project, when that list is wider.
  agentProjects?: readonly AgentProject[];
  // Linear only.
  unlinked?: KanbanUnlinkedProjects;
  // Soreno projects a project chip can open or an agent can start in, by id.
  knownProjects: ReadonlyMap<string, AgentProject>;
  // Group overview projects, where agents start without a worktree.
  overviewProjectIds: ReadonlySet<string>;
  // Multi-repo task folders, where agents start without a worktree either.
  taskProjectIds: ReadonlySet<string>;
  labels: readonly KanbanLabel[];
  locale: string;
  // Linear team members the issue can be assigned to.
  members: readonly KanbanUserRef[];
  // Linear projects of the team the issue can be filed in.
  linearProjects: readonly KanbanLinearProjectRef[];
  onCreateLabel: (name: string) => Promise<KanbanLabel | null>;
  onOpenProject: (projectId: string) => void;
  onOpenSession: (sessionId: string) => void;
  onOpenUrl: (url: string) => void;
  onStartAgent: (request: KanbanIssueAgentRequest) => Promise<void>;
  onUpdateIssue: (issue: KanbanIssue, patch: KanbanIssuePatch) => void;
  states: readonly KanbanWorkflowState[];
};

type KanbanIssueContentProps = KanbanIssueDetailProps & {
  detail: KanbanIssueDetail;
  onAddComment: (body: string) => Promise<void>;
  onDeleteComment: (comment: KanbanComment) => void;
  onOpenIssue: (issue: KanbanIssueSelection) => void;
  onSaveDescription: (description: string) => Promise<string | null>;
  // The detail's sub-issues, with the board's latest states.
  subIssues: readonly KanbanSubIssue[];
};

export function KanbanIssueContent({
  agentPreset,
  agentProjects,
  unlinked,
  agentSession,
  agentStarting,
  besideSession,
  sessions,
  statuses,
  terminalTitles,
  issueSessions,
  endedAgent,
  boardIssue,
  detail,
  formatError,
  kanbanProjects,
  knownProjects,
  labels,
  linearProjects,
  locale,
  members,
  onAddComment,
  onDeleteComment,
  onCreateLabel,
  onOpenIssue,
  onOpenProject,
  overviewProjectIds,
  taskProjectIds,
  onOpenSession,
  onOpenUrl,
  onSaveDescription,
  onStartAgent,
  onUpdateIssue,
  states,
  subIssues,
}: KanbanIssueContentProps) {
  const { t } = useI18n();
  const formatDate = useMemo(() => kanbanDateFormatter(locale), [locale]);
  const issue = boardIssue ?? detail;
  const state = states.find(({ id }) => id === issue.stateId);
  const priority = kanbanPriorityName(issue.priority);
  const knownProject = issue.project
    ? knownProjects.get(issue.project.id)
    : undefined;
  const projectTargets = kanbanCommentTargets(
    agentSession,
    issue.project?.id,
    sessions,
    statuses,
    terminalTitles,
    issueSessions,
  );
  const commentTargets = besideSession
    ? projectTargets.filter(({ linkedToIssue }) => linkedToIssue)
    : projectTargets;
  const imageLinks = useMemo<MarkdownLocalLinks>(
    () => ({
      accepts: (href) => kanbanImageName(href) !== null,
      open: (href) => {
        const name = kanbanImageName(href);
        if (name)
          void openKanbanImage(name).catch((error: unknown) =>
            notifyError(formatError(error)),
          );
      },
    }),
    [formatError],
  );
  const { parent } = detail;
  const openRelated = ({
    id,
    identifier,
  }: {
    id: string;
    identifier: string;
  }) => onOpenIssue({ id, identifier, source: detail.source });
  const closedSubIssues = subIssues.filter(({ state }) =>
    isClosedStateType(state.type),
  ).length;
  const subIssuesLabel = t("kanban.subIssueProgress", {
    closed: closedSubIssues,
    total: subIssues.length,
  });

  return (
    <div className="kanban-issue-body">
      <article className="kanban-issue-main">
        <KanbanIssueTitle
          onRename={
            boardIssue
              ? (title) => onUpdateIssue(boardIssue, { title })
              : undefined
          }
          title={issue.title}
        />
        <KanbanIssueDescription
          description={detail.description}
          formatError={formatError}
          issueId={detail.id}
          onSave={onSaveDescription}
        />

        {subIssues.length > 0 ? (
          <section className="kanban-issue-section">
            <h2 className="kanban-issue-heading">
              {t("kanban.issue.subIssues")}
              <span
                aria-label={subIssuesLabel}
                className="kanban-issue-attach-group-count"
                role="img"
                title={subIssuesLabel}
              >
                {closedSubIssues}/{subIssues.length}
              </span>
            </h2>
            <ul className="kanban-issue-children">
              {subIssues.map((subIssue) => (
                <li key={subIssue.id}>
                  <button
                    className="kanban-issue-child"
                    onClick={() => openRelated(subIssue)}
                    title={t("kanban.openIssue", {
                      identifier: subIssue.identifier,
                    })}
                    type="button"
                  >
                    <KanbanStateIcon size={14} state={subIssue.state} />
                    <span className="kanban-card-identifier">
                      {subIssue.identifier}
                    </span>
                    <span className="kanban-issue-child-title">
                      {subIssue.title}
                    </span>
                    <span className="sr-only">, {subIssue.state.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {detail.pullRequests.length > 0 ? (
          <section className="kanban-issue-section">
            <h2 className="kanban-issue-heading">
              {t("kanban.issue.pullRequests")}
            </h2>
            <div className="kanban-card-chips">
              {detail.pullRequests.map((pullRequest) => (
                <button
                  aria-label={t("kanban.pullRequest", {
                    number: pullRequest.number,
                  })}
                  className="kanban-chip kanban-chip-button"
                  key={pullRequest.url}
                  onClick={() => onOpenUrl(pullRequest.url)}
                  title={t("kanban.pullRequest", {
                    number: pullRequest.number,
                  })}
                  type="button"
                >
                  <GitPullRequest aria-hidden="true" size={13} />
                  <span className="kanban-chip-label">
                    #{pullRequest.number}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        <section className="kanban-issue-section">
          <h2 className="kanban-issue-heading">{t("kanban.issue.activity")}</h2>
          <ol className="kanban-issue-activity">
            <li className="kanban-issue-event">
              <span>{t("kanban.issue.created")}</span>
              <span aria-hidden="true">·</span>
              <time dateTime={detail.createdAt}>
                {formatDate(detail.createdAt)}
              </time>
            </li>
            {detail.comments.map((comment) => {
              const agentComment = kanbanAgentComment(comment.body);
              return (
                <li className="kanban-issue-comment" key={comment.id}>
                  <header className="kanban-issue-comment-header">
                    <span aria-hidden="true">
                      {agentComment ? (
                        <span className="kanban-issue-comment-agent-avatar">
                          <AgentProviderIcon
                            executable={agentComment.executable}
                          />
                        </span>
                      ) : (
                        <KanbanUserAvatar
                          size={18}
                          url={comment.user?.avatarUrl}
                        />
                      )}
                    </span>
                    <span className="kanban-issue-comment-author">
                      {agentComment?.name ??
                        comment.user?.name ??
                        t("kanban.issue.you")}
                    </span>
                    <time dateTime={comment.createdAt}>
                      {formatDate(comment.createdAt)}
                    </time>
                    <IconButton
                      aria-label={t("kanban.issue.comment.delete")}
                      className="kanban-issue-comment-delete"
                      onClick={() => onDeleteComment(comment)}
                      size="small"
                      title={t("kanban.issue.comment.delete")}
                      tone="danger"
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  </header>
                  <MarkdownContent
                    className="kanban-markdown"
                    content={agentComment?.body ?? comment.body}
                    localLinks={imageLinks}
                  />
                  {agentComment ? null : (
                    <KanbanCommentToAgent
                      issue={{
                        identifier: detail.identifier,
                        title: issue.title,
                      }}
                      comment={comment}
                      targets={commentTargets}
                    />
                  )}
                </li>
              );
            })}
          </ol>
          <KanbanCommentComposer
            formatError={formatError}
            issueId={detail.id}
            onAddComment={onAddComment}
          />
        </section>
      </article>

      <KanbanIssueSidebar>
        <section className="kanban-issue-sidebar-section">
          <h2 className="kanban-issue-sidebar-label">
            {t("kanban.issue.properties")}
          </h2>
          {boardIssue && state ? (
            <KanbanStateSelect
              onChange={(stateId) => onUpdateIssue(boardIssue, { stateId })}
              states={states}
              value={state.id}
            />
          ) : (
            <span
              className="kanban-issue-property"
              title={t("kanban.issue.state")}
            >
              {state ? (
                <>
                  <KanbanStateIcon size={14} state={state} />
                  {state.name}
                </>
              ) : (
                t("kanban.issue.unknownState")
              )}
            </span>
          )}
          {boardIssue ? (
            <KanbanPrioritySelect
              onChange={(nextPriority) =>
                onUpdateIssue(boardIssue, { priority: nextPriority })
              }
              value={boardIssue.priority}
            />
          ) : (
            <span
              className="kanban-issue-property"
              title={t("kanban.issue.priority")}
            >
              <KanbanPriorityIcon priority={priority} size={14} />
              {t(kanbanPriorityLabelKeys[priority])}
            </span>
          )}
          {detail.source !== "linear" ? null : boardIssue ? (
            <KanbanAssigneeSelect
              members={members}
              onChange={(assignee) => onUpdateIssue(boardIssue, { assignee })}
              value={boardIssue.assignee ?? null}
            />
          ) : (
            <span
              className="kanban-issue-property"
              title={t("kanban.issue.assignee")}
            >
              <KanbanUserAvatar size={14} url={issue.assignee?.avatarUrl} />
              {issue.assignee?.name ?? t("kanban.issue.unassigned")}
            </span>
          )}
        </section>

        {parent ? (
          <section className="kanban-issue-sidebar-section">
            <h2 className="kanban-issue-sidebar-label">
              {t("kanban.issue.parent")}
            </h2>
            <button
              className="kanban-issue-property kanban-issue-property-button"
              onClick={() => openRelated(parent)}
              title={t("kanban.openIssue", { identifier: parent.identifier })}
              type="button"
            >
              <span className="kanban-card-identifier">
                {parent.identifier}
              </span>
              <span className="kanban-chip-label">{parent.title}</span>
            </button>
          </section>
        ) : null}

        {detail.creator ? (
          <section className="kanban-issue-sidebar-section">
            <h2 className="kanban-issue-sidebar-label">
              {t("kanban.issue.creator")}
            </h2>
            <span className="kanban-issue-property">
              <KanbanUserAvatar size={14} url={detail.creator.avatarUrl} />
              {detail.creator.name}
            </span>
          </section>
        ) : null}

        {boardIssue || issue.labels.length > 0 ? (
          <section className="kanban-issue-sidebar-section">
            <h2 className="kanban-issue-sidebar-label">
              {t("kanban.issue.labels")}
            </h2>
            <ul className="kanban-issue-labels">
              {issue.labels.map((label) => (
                <li className="kanban-chip" key={label.id}>
                  <KanbanLabelDot label={label} />
                  <span className="kanban-chip-label">{label.name}</span>
                </li>
              ))}
              {boardIssue ? (
                <li>
                  <KanbanLabelsMenu
                    onChange={(nextLabels) =>
                      onUpdateIssue(boardIssue, { labels: nextLabels })
                    }
                    onCreateLabel={onCreateLabel}
                    options={labels}
                    value={boardIssue.labels}
                  />
                </li>
              ) : issue.labels.length === 0 ? (
                <li className="kanban-issue-muted">
                  {t("kanban.issue.noLabels")}
                </li>
              ) : null}
            </ul>
          </section>
        ) : null}

        <section className="kanban-issue-sidebar-section">
          <h2 className="kanban-issue-sidebar-label">
            {t("kanban.project.label")}
          </h2>
          {boardIssue ? (
            <div className="kanban-issue-project-row">
              <KanbanProjectSelect
                onChange={(project) => onUpdateIssue(boardIssue, { project })}
                overviewProjectIds={overviewProjectIds}
                projects={kanbanProjects}
                unlinked={unlinked}
                value={knownProject ?? boardIssue.project}
              />
              {boardIssue.project && knownProject ? (
                <IconButton
                  aria-label={t("kanban.openProject", {
                    name: knownProject.name,
                  })}
                  onClick={() => onOpenProject(knownProject.id)}
                  size="small"
                  title={t("kanban.openProject", { name: knownProject.name })}
                >
                  <FolderOpen size={14} />
                </IconButton>
              ) : null}
            </div>
          ) : issue.project && knownProject ? (
            <button
              aria-label={t("kanban.openProject", { name: knownProject.name })}
              className="kanban-issue-property kanban-issue-property-button"
              onClick={() => onOpenProject(knownProject.id)}
              title={t("kanban.openProject", { name: knownProject.name })}
              type="button"
            >
              <AgentProjectIcon project={knownProject} size={13} />
              <span className="kanban-chip-label">{knownProject.name}</span>
            </button>
          ) : issue.project ? (
            <span className="kanban-issue-property">
              <AgentProjectIcon project={undefined} size={13} />
              <span className="kanban-chip-label">{issue.project.name}</span>
            </span>
          ) : (
            <span className="kanban-issue-property kanban-issue-muted">
              {t("kanban.project.none")}
            </span>
          )}
        </section>

        {detail.source === "linear" && boardIssue ? (
          <section className="kanban-issue-sidebar-section">
            <h2 className="kanban-issue-sidebar-label">
              {t("kanban.issue.linearProject")}
            </h2>
            <KanbanLinearProjectSelect
              onChange={(linearProject) =>
                onUpdateIssue(boardIssue, { linearProject })
              }
              projects={linearProjects}
              value={boardIssue.linearProject ?? null}
            />
          </section>
        ) : issue.linearProject ? (
          <section className="kanban-issue-sidebar-section">
            <h2 className="kanban-issue-sidebar-label">
              {t("kanban.issue.linearProject")}
            </h2>
            <span className="kanban-chip">
              <KanbanLabelDot label={issue.linearProject} />
              <span className="kanban-chip-label">
                {issue.linearProject.name}
              </span>
            </span>
          </section>
        ) : null}

        <KanbanIssueAgentSection
          agentPreset={agentPreset}
          agentSession={
            agentSession && {
              ...agentSession,
              projectName:
                knownProjects.get(agentSession.session.projectId)?.name ??
                agentSession.projectName,
            }
          }
          endedAgent={endedAgent}
          formatDate={formatDate}
          branchName={detail.branchName}
          onOpenSession={besideSession ? undefined : onOpenSession}
          onStart={(target) =>
            onStartAgent({
              ...target,
              issue: {
                id: detail.id,
                identifier: detail.identifier,
                title: issue.title,
                description: detail.description,
                branchName: detail.branchName,
                parent: detail.parent,
                source: detail.source,
              },
            })
          }
          overviewProjectIds={overviewProjectIds}
          taskProjectIds={taskProjectIds}
          project={knownProject ?? issue.project}
          projects={agentProjects}
          projectUnavailable={issue.project !== null && !knownProject}
          starting={agentStarting}
        />
      </KanbanIssueSidebar>
    </div>
  );
}
