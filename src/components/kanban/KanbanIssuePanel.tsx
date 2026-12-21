import { Bot, Search, SquareKanban, SquarePen, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  defaultCreateSource,
  filterIssuesBySource,
  groupIssuesByProject,
  isClosedStateType,
  type KanbanIssue,
  type KanbanIssueSelection,
  type KanbanSource,
} from "../../domain/kanban";
import {
  useKanbanControllerContext,
  type KanbanController,
} from "../../hooks/useKanbanController";
import { useI18n } from "../../i18n";
import { notifyError } from "../../notifications";
import { Button } from "../ui/Button";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { LoadingState } from "../ui/LoadingState";
import { kanbanAgentStateLabelKey, KanbanStateIcon } from "./KanbanIssueCard";
import {
  KanbanIssueCreateDialog,
  type KanbanIssueCreateDefaults,
} from "./KanbanIssueCreateDialog";
import { KanbanIssueView } from "./KanbanIssueView";
import { KanbanSourceFilter } from "./KanbanSourceFilter";

type KanbanIssuePanelProps = {
  sessionId: string;
  // Soreno project a new issue of the session belongs to.
  projectId: string | undefined;
  // Null while the session has no issue: the panel offers to create or choose one.
  selection: KanbanIssueSelection | null;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onClose: () => void;
  onDeleted: () => void;
  // The panel only shows the session's own issue: other issues open in the board.
  onOpenInKanban: (issue: KanbanIssueSelection) => void;
};

/** An agent session's linked issue beside its terminal; renders under an enabled `KanbanControllerProvider`. */
export function KanbanIssuePanel({
  sessionId,
  projectId,
  selection,
  expanded,
  onExpandedChange,
  onClose,
  onDeleted,
  onOpenInKanban,
}: KanbanIssuePanelProps) {
  const kanban = useKanbanControllerContext();
  // The board sits in a hidden pane meanwhile, so its own dialog would not show.
  const [createDefaults, setCreateDefaults] =
    useState<KanbanIssueCreateDefaults | null>(null);
  // The panel outlives session switches, so the dialog links the session it was opened for.
  const [createSessionId, setCreateSessionId] = useState(sessionId);
  // The create button moves between the empty state and the list: the ref follows the mounted one.
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  // Set while linking or unlinking from the panel, so the view that replaces the gone one takes the focus.
  const focusSwitchRef = useRef(false);
  const releaseLinearTeam = kanban?.releaseLinearTeam;
  useEffect(() => {
    if (!createDefaults) releaseLinearTeam?.();
  }, [createDefaults, releaseLinearTeam]);
  useEffect(() => {
    if (!focusSwitchRef.current) return;
    focusSwitchRef.current = false;
    hostRef.current
      ?.querySelector<HTMLElement>(".kanban-issue-view, .kanban-issue-attach")
      ?.focus({ preventScroll: true });
  }, [selection?.id]);
  if (!kanban) return null;
  // A transfer shows the Linear issue before the session link is reloaded.
  const shown =
    selection && (kanban.replacedIssues.get(selection.id) ?? selection);

  async function switchIssue(change: () => Promise<void>) {
    focusSwitchRef.current = true;
    try {
      await change();
    } catch (error) {
      focusSwitchRef.current = false;
      throw error;
    }
  }
  const attach = (issue: KanbanIssue, target = sessionId) =>
    target === sessionId
      ? switchIssue(() => kanban.attachSessionIssue(target, issue))
      : kanban.attachSessionIssue(target, issue);

  return (
    <div className="kanban-issue-panel" ref={hostRef}>
      {shown ? (
        <KanbanIssueView
          // A pending confirmation must not act on another session's or issue's view.
          key={`${sessionId}:${shown.source}:${shown.id}`}
          kanban={kanban}
          onBack={onClose}
          onDeleted={onDeleted}
          onOpenIssue={onOpenInKanban}
          panel={{
            expanded,
            onExpandedChange,
            onOpenKanban: () => onOpenInKanban(shown),
            onUnlink: () =>
              switchIssue(() => kanban.detachSessionIssue(sessionId)),
          }}
          selection={shown}
        />
      ) : (
        <KanbanIssueAttach
          kanban={kanban}
          projectId={projectId}
          sessionId={sessionId}
          onAttach={(issue, target) => attach(issue, target)}
          onClose={onClose}
          createButtonRef={createButtonRef}
          onCreate={() => {
            const project = kanban.kanbanProjects.find(
              ({ id }) => id === projectId,
            );
            setCreateSessionId(sessionId);
            setCreateDefaults({
              source: defaultCreateSource(
                null,
                kanban.rememberedCreateSource,
                kanban.linearAvailable,
              ),
              column: null,
              project: project ? { id: project.id, name: project.name } : null,
            });
          }}
        />
      )}
      {createDefaults &&
      kanban.createDialog &&
      (createDefaults.source !== "linear" || kanban.linear) ? (
        <KanbanIssueCreateDialog
          {...kanban.createDialog}
          defaults={createDefaults}
          forSession
          // A creation resolving after a newer dialog opened must close only its own dialog.
          onClose={() =>
            setCreateDefaults((current) =>
              current === createDefaults ? null : current,
            )
          }
          onCreate={async (source, input) => {
            const issue = await kanban.createBoardIssue(source, input, null);
            // The issue exists: a failed link is reported without reopening its draft.
            void attach(issue, createSessionId).catch((error: unknown) =>
              notifyError(kanban.formatError(error)),
            );
          }}
          returnFocusRef={createButtonRef}
        />
      ) : null}
    </div>
  );
}

function KanbanIssueAttach({
  kanban,
  projectId,
  sessionId,
  onAttach,
  onClose,
  onCreate,
  createButtonRef,
}: {
  kanban: KanbanController;
  projectId: string | undefined;
  sessionId: string;
  onAttach: (issue: KanbanIssue, target?: string) => Promise<void>;
  onClose: () => void;
  onCreate: () => void;
  createButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [selectedSource, setSelectedSource] = useState<KanbanSource>();
  const [attaching, setAttaching] = useState(false);
  // An issue another session works on, awaiting confirmation to move it here.
  const [moving, setMoving] = useState<{
    issue: KanbanIssue;
    session: string;
    // The session the confirmation was opened for, which survives a session switch.
    target: string;
  } | null>(null);
  const { board, issueAgents, issues, knownProjects, linear, linearAvailable } =
    kanban;
  const states = useMemo(
    () =>
      new Map(
        [...(board?.states ?? []), ...(linear?.states ?? [])].map((state) => [
          state.id,
          state,
        ]),
      ),
    [board, linear],
  );
  const available = useMemo(
    () =>
      issues.filter((issue) => {
        const state = states.get(issue.stateId);
        return !(state && isClosedStateType(state.type));
      }),
    [issues, states],
  );
  const source = selectedSource ?? available[0]?.source ?? "local";
  const sourceIssues = useMemo(
    () =>
      linearAvailable ? filterIssuesBySource(available, source) : available,
    [available, linearAvailable, source],
  );
  const groups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matching = needle
      ? sourceIssues.filter((issue) =>
          `${issue.identifier} ${issue.title}`
            .toLocaleLowerCase()
            .includes(needle),
        )
      : sourceIssues;
    // Issue projects come from the last board load; known projects carry renames.
    const current = matching.map((issue) => {
      const known = issue.project && knownProjects.get(issue.project.id);
      return known && known.name !== issue.project?.name
        ? { ...issue, project: { id: known.id, name: known.name } }
        : issue;
    });
    return groupIssuesByProject(current, states, projectId);
  }, [knownProjects, projectId, query, sourceIssues, states]);

  async function choose(issue: KanbanIssue, target?: string) {
    setAttaching(true);
    try {
      const previous = issueAgents.live.get(issue.id)?.session.id;
      if (previous) await kanban.detachSessionIssue(previous);
      await onAttach(issue, target);
    } catch (error) {
      notifyError(kanban.formatError(error));
    } finally {
      setAttaching(false);
      setMoving(null);
    }
  }
  const createButton = (
    <Button
      ref={createButtonRef}
      disabled={attaching || !kanban.createDialog}
      onClick={onCreate}
      size="small"
      startIcon={<SquarePen />}
    >
      {t("kanban.attach.create")}
    </Button>
  );

  return (
    <section
      aria-label={t("kanban.attach.title")}
      className="kanban-issue-attach"
      tabIndex={-1}
    >
      <header className="agent-git-panel-header">
        <div className="git-panel-heading">
          <h2>{t("kanban.attach.title")}</h2>
        </div>
        <div className="git-panel-header-actions">
          <IconButton
            aria-label={t("kanban.attach.close")}
            onClick={onClose}
            size="small"
            title={t("kanban.attach.close")}
          >
            <X />
          </IconButton>
        </div>
      </header>
      {board ? (
        <div className="kanban-issue-attach-body">
          {available.length === 0 ? (
            <EmptyState
              fill
              size="compact"
              icon={<SquareKanban />}
              title={t("kanban.attach.emptyTitle")}
              description={t("kanban.attach.empty")}
              actions={createButton}
            />
          ) : (
            <>
              <div className="kanban-issue-attach-actions">
                {createButton}
                {linearAvailable ? (
                  <KanbanSourceFilter
                    value={source}
                    onChange={setSelectedSource}
                  />
                ) : null}
              </div>
              <Input
                aria-label={t("kanban.attach.search")}
                onChange={(event) => {
                  // Searching pins the shown source so reloads keep its results.
                  if (!selectedSource) setSelectedSource(source);
                  setQuery(event.currentTarget.value);
                }}
                placeholder={t("kanban.attach.search")}
                size="small"
                startIcon={<Search />}
                type="search"
                value={query}
              />
              {groups.length > 0 ? (
                <div className="kanban-issue-attach-groups">
                  {groups.map(({ project, issues: group }) => {
                    const name = project?.name ?? t("kanban.project.none");
                    return (
                      <section key={project?.id ?? ""}>
                        <h3 className="kanban-issue-attach-group-heading">
                          <span>{name}</span>
                          <span className="kanban-issue-attach-group-count">
                            {group.length}
                          </span>
                        </h3>
                        <ul className="kanban-issue-children">
                          {group.map((issue) => {
                            const state = states.get(issue.stateId);
                            const agent = issueAgents.live.get(issue.id);
                            const agentLabel =
                              agent &&
                              t("kanban.agent.session", {
                                activity: t(kanbanAgentStateLabelKey(agent)),
                                name: agent.name,
                              });
                            return (
                              <li key={`${issue.source}:${issue.id}`}>
                                <button
                                  className="kanban-issue-child"
                                  disabled={attaching}
                                  onClick={() =>
                                    agent
                                      ? setMoving({
                                          issue,
                                          session: agent.name,
                                          target: sessionId,
                                        })
                                      : void choose(issue)
                                  }
                                  type="button"
                                >
                                  {state ? (
                                    <KanbanStateIcon size={14} state={state} />
                                  ) : (
                                    <span />
                                  )}
                                  <span className="kanban-card-identifier">
                                    {issue.identifier}
                                  </span>
                                  <span className="kanban-issue-attach-title">
                                    <span className="kanban-issue-child-title">
                                      {issue.title}
                                    </span>
                                    {agentLabel ? (
                                      <span
                                        aria-label={agentLabel}
                                        className="kanban-issue-attach-agent"
                                        role="img"
                                        title={agentLabel}
                                      >
                                        <Bot size={14} />
                                      </span>
                                    ) : null}
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    );
                  })}
                </div>
              ) : (
                <p className="kanban-issue-muted">
                  {t("kanban.attach.noMatch")}
                </p>
              )}
            </>
          )}
        </div>
      ) : kanban.error ? (
        <p className="kanban-issue-attach-body kanban-issue-muted" role="alert">
          {kanban.formatError(kanban.error)}
        </p>
      ) : (
        <LoadingState className="kanban-board-status">
          {t("kanban.loading")}
        </LoadingState>
      )}
      {moving ? (
        <ConfirmationDialog
          cancelDisabled={attaching}
          cancelLabel={t("kanban.issue.deleteDialog.cancel")}
          closeLabel={t("confirmationDialog.close")}
          confirmDisabled={attaching}
          confirmLabel={t("kanban.attach.moveDialog.confirm")}
          confirmPending={attaching}
          confirmVariant="primary"
          description={t("kanban.attach.moveDialog.description", {
            identifier: moving.issue.identifier,
            session: moving.session,
          })}
          onCancel={() => setMoving(null)}
          onConfirm={() => void choose(moving.issue, moving.target)}
          title={t("kanban.attach.moveDialog.title", {
            identifier: moving.issue.identifier,
          })}
        />
      ) : null}
    </section>
  );
}
