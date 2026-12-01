import { Menu } from "@base-ui/react/menu";
import {
  ArrowUpDown,
  Plug,
  Plus,
  RefreshCw,
  SquarePen,
  SquareKanban,
  TriangleAlert,
  Unplug,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  readPreference,
  writePreference,
} from "../../data/localStoragePreference";
import {
  allKanbanAssigneesFilter,
  allKanbanProjectsFilter,
  defaultCreateSource,
  filterIssuesByAssignee,
  filterIssuesByProject,
  filterIssuesBySource,
  kanbanBoardTabs,
  kanbanColumn,
  kanbanIssueAssignees,
  kanbanIssueProjects,
  kanbanSortFields,
  kanbanSourceFilters,
  linearProjectFilter,
  noKanbanProjectFilter,
  subIssueProgress,
  unassignedKanbanFilter,
  type KanbanBoardTab,
  type KanbanIssueSelection,
  type KanbanSort,
  type KanbanSortField,
  type KanbanSourceFilter,
  linearWorkspaceName,
  type LinearWorkspace,
} from "../../domain/kanban";
import {
  useKanbanControllerContext,
  type KanbanController,
} from "../../hooks/useKanbanController";
import { useI18n, type TranslationKey } from "../../i18n";
import { notifyError } from "../../notifications";
import { Button } from "../ui/Button";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { LoadingState } from "../ui/LoadingState";
import { MenuItem, MenuSurface } from "../ui/Menu";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";
import { KanbanColumns } from "./KanbanColumns";
import {
  KanbanIssueCreateDialog,
  type KanbanIssueCreateDefaults,
} from "./KanbanIssueCreateDialog";
import { KanbanUserAvatar } from "./KanbanIssueCard";
import {
  KanbanLabelDot,
  kanbanProjectOption,
} from "./KanbanIssueFieldControls";
import { KanbanIssueView } from "./KanbanIssueView";
import { KanbanLinearConnectDialog } from "./KanbanLinearConnectDialog";
import "./KanbanBoard.css";

const tabLabelKeys: Record<KanbanBoardTab, TranslationKey> = {
  active: "kanban.tabs.active",
  all: "kanban.tabs.all",
  backlog: "kanban.tabs.backlog",
};

const sourceLabelKeys: Record<KanbanSourceFilter, TranslationKey> = {
  all: "kanban.source.all",
  linear: "kanban.source.linear",
  local: "kanban.source.local",
};

const sortLabelKeys: Record<KanbanSortField, TranslationKey> = {
  created: "kanban.sort.created",
  priority: "kanban.sort.priority",
  updated: "kanban.sort.updated",
};

const projectFilterKey = "soreno.kanban.projectFilter.v1";
const assigneeFilterKey = "soreno.kanban.assigneeFilter.v1";
const sourceFilterKey = "soreno.kanban.sourceFilter.v1";
const sortFieldKey = "soreno.kanban.sortField.v1";
const sortAscendingKey = "soreno.kanban.sortAscending.v1";

function readSourceFilter(): KanbanSourceFilter {
  const saved = readPreference(sourceFilterKey);
  return kanbanSourceFilters.find((filter) => filter === saved) ?? "all";
}

function readSort(): KanbanSort {
  const saved = readPreference(sortFieldKey);
  return {
    field: kanbanSortFields.find((field) => field === saved) ?? "updated",
    ascending: readPreference(sortAscendingKey) === "true",
  };
}

type KanbanBoardProps = {
  // Each new request object opens its issue once.
  issueRequest?: { issue: KanbanIssueSelection };
  // The workspace's right panel, where an opened issue shows as beside an agent session.
  panel: {
    container: HTMLElement | null;
    // False while the board itself is hidden.
    visible: boolean;
    // Hidden by the panel shortcut, the issue staying selected; opening an issue shows it again.
    hidden: boolean;
    onShow: () => void;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    // Lets the workspace show its right panel while an issue is open.
    onIssueOpenChange?: (open: boolean) => void;
  };
};

/** Renders once a `KanbanControllerProvider` above it is enabled. */
export function KanbanBoard(props: KanbanBoardProps) {
  const kanban = useKanbanControllerContext();
  return kanban ? <KanbanBoardContent {...props} kanban={kanban} /> : null;
}

function KanbanBoardContent({
  issueRequest,
  kanban,
  panel,
}: KanbanBoardProps & { kanban: KanbanController }) {
  const { locale, t } = useI18n();
  const {
    board,
    formatError,
    issueAgents,
    knownProjects,
    linear,
    linearAvailable,
    linearConnected,
    linearWorkspaces,
    releaseLinearTeam,
  } = kanban;
  const [tab, setTab] = useState<KanbanBoardTab>("all");
  const [savedSourceFilter, setSavedSourceFilter] = useState(readSourceFilter);
  // Without Linear the board is the local Kanban alone, whatever filter was remembered.
  const sourceFilter = linearConnected ? savedSourceFilter : "all";
  const [savedProjectFilter, setSavedProjectFilter] = useState(
    () => readPreference(projectFilterKey) ?? allKanbanProjectsFilter,
  );
  const [savedAssigneeFilter, setSavedAssigneeFilter] = useState(
    () => readPreference(assigneeFilterKey) ?? allKanbanAssigneesFilter,
  );
  const [sort, setSort] = useState(readSort);
  const [selectedIssue, setSelectedIssue] =
    useState<KanbanIssueSelection | null>(null);
  // A deletion or a transfer made in another view replaces the shown issue too.
  const replacement =
    selectedIssue && kanban.replacedIssues.get(selectedIssue.id);
  if (replacement !== undefined && replacement !== selectedIssue)
    setSelectedIssue(replacement);
  // Card to focus again when the detail opened from it closes; the selected tab
  // takes focus when that card has since left the visible board.
  const returnFocusRef = useRef<string | null>(null);
  const boardRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [createDefaults, setCreateDefaults] =
    useState<KanbanIssueCreateDefaults | null>(null);
  const createReturnFocusRef = useRef<HTMLElement | null>(null);
  const [connectingLinear, setConnectingLinear] = useState(false);
  // Connecting swaps the connect button for the workspace menu and back: focus returns to whichever is shown.
  const linearActionRef = useRef<HTMLButtonElement | null>(null);
  const [disconnectingLinear, setDisconnectingLinear] = useState<{
    workspace: LinearWorkspace;
    pending: boolean;
  } | null>(null);
  // Teams are only qualified by their workspace once several are connected.
  const multipleWorkspaces = linearWorkspaces.length > 1;
  const shownLinearTeam = linear?.teams.find(({ id }) => id === linear.team.id);

  const sourceIssues = useMemo(
    () => filterIssuesBySource(kanban.issues, sourceFilter),
    [kanban.issues, sourceFilter],
  );
  const issueProjects = useMemo(
    () => kanbanIssueProjects(sourceIssues, knownProjects),
    [sourceIssues, knownProjects],
  );
  // Falls back without forgetting the choice while its project has no issue on the board.
  const hasProjects =
    issueProjects.projects.length + issueProjects.linearProjects.length > 0;
  const projectFilter =
    hasProjects &&
    (savedProjectFilter === noKanbanProjectFilter
      ? issueProjects.hasIssueWithoutProject
      : issueProjects.projects.some(({ id }) => id === savedProjectFilter) ||
        issueProjects.linearProjects.some(
          ({ id }) => linearProjectFilter(id) === savedProjectFilter,
        ))
      ? savedProjectFilter
      : allKanbanProjectsFilter;
  const selectProjectFilter = (value: string) => {
    setSavedProjectFilter(value);
    writePreference(
      projectFilterKey,
      value === allKanbanProjectsFilter ? null : value,
    );
  };
  const issueAssignees = useMemo(
    () => kanbanIssueAssignees(sourceIssues),
    [sourceIssues],
  );
  // Falls back like the project filter.
  const assigneeFilter =
    issueAssignees.assignees.length > 0 &&
    (savedAssigneeFilter === unassignedKanbanFilter
      ? issueAssignees.hasUnassignedIssue
      : issueAssignees.assignees.some(({ id }) => id === savedAssigneeFilter))
      ? savedAssigneeFilter
      : allKanbanAssigneesFilter;
  const selectAssigneeFilter = (value: string) => {
    setSavedAssigneeFilter(value);
    writePreference(
      assigneeFilterKey,
      value === allKanbanAssigneesFilter ? null : value,
    );
  };
  const selectSourceFilter = (value: KanbanSourceFilter) => {
    setSavedSourceFilter(value);
    writePreference(sourceFilterKey, value === "all" ? null : value);
  };
  const selectSort = (next: KanbanSort) => {
    setSort(next);
    writePreference(sortFieldKey, next.field === "updated" ? null : next.field);
    writePreference(sortAscendingKey, next.ascending ? "true" : null);
  };
  const filteredIssues = useMemo(
    () =>
      filterIssuesByAssignee(
        filterIssuesByProject(sourceIssues, projectFilter),
        assigneeFilter,
      ),
    [sourceIssues, projectFilter, assigneeFilter],
  );
  // From every loaded issue, so filters do not shrink a parent's progress.
  const subIssues = useMemo(
    () => subIssueProgress(kanban.issues, linear?.states ?? []),
    [kanban.issues, linear?.states],
  );

  const { agentPrompt } = kanban;
  // The prompt may open from a state option that is gone once it closes.
  const agentPromptReturnFocusRef = useRef<HTMLElement | null>(null);
  // A dragged card remounts in its new column, so focus targets are found once it renders.
  useLayoutEffect(() => {
    if (!agentPrompt) return;
    const boardElement = boardRef.current;
    const issueId = agentPrompt.issue.id;
    agentPromptReturnFocusRef.current =
      panelRef.current?.querySelector<HTMLElement>(".kanban-issue-view") ??
      [
        ...(boardElement?.querySelectorAll<HTMLElement>(
          "[data-kanban-issue]",
        ) ?? []),
      ].find((element) => element.dataset.kanbanIssue === issueId) ??
      null;
  }, [agentPrompt]);

  // The view focuses itself before the workspace shows its still inert panel.
  const focusViewRef = useRef(false);
  const openBoardIssue = (issue: KanbanIssueSelection) => {
    returnFocusRef.current = issue.id;
    focusViewRef.current = true;
    panel.onShow();
    setSelectedIssue({
      id: issue.id,
      identifier: issue.identifier,
      source: issue.source,
    });
  };

  const handledIssueRequestRef = useRef<typeof issueRequest>(undefined);
  useEffect(() => {
    if (!issueRequest || handledIssueRequestRef.current === issueRequest)
      return;
    handledIssueRequestRef.current = issueRequest;
    // Dismissed like an outside click.
    if (!kanban.isCreating()) setCreateDefaults(null);
    openBoardIssue(issueRequest.issue);
  }, [issueRequest]);

  const openCreate = (stateId: string | undefined, trigger: HTMLElement) => {
    if (!board) return;
    const state = board.states.find(({ id }) => id === stateId);
    createReturnFocusRef.current = trigger;
    setCreateDefaults({
      source: defaultCreateSource(
        sourceFilter,
        kanban.rememberedCreateSource,
        linearAvailable,
      ),
      column: state ? kanbanColumn(state) : null,
      project:
        sourceIssues.find(({ project }) => project?.id === projectFilter)
          ?.project ?? null,
    });
  };
  // A creation resolving after a newer dialog opened must close only its own dialog.
  const closeCreate = () =>
    setCreateDefaults((current) =>
      current === createDefaults ? null : current,
    );

  // Runs after the closed dialog returned focus to its trigger, under an issue opened meanwhile.
  useEffect(() => {
    if (createDefaults) return;
    panelRef.current
      ?.querySelector<HTMLElement>(".kanban-issue-view")
      ?.focus({ preventScroll: true });
  }, [createDefaults]);

  useEffect(() => {
    if (!createDefaults) releaseLinearTeam();
  }, [createDefaults, releaseLinearTeam]);

  // Closing the issue, or hiding its panel, returns focus to the card it opened from.
  useEffect(() => {
    const issueId = returnFocusRef.current;
    if (!issueId) return;
    if (selectedIssue) {
      if (!panel.hidden || boardRef.current?.contains(document.activeElement))
        return;
    } else {
      returnFocusRef.current = null;
    }
    const boardElement = boardRef.current;
    const card = [
      ...(boardElement?.querySelectorAll<HTMLElement>("[data-kanban-issue]") ??
        []),
    ].find((element) => element.dataset.kanbanIssue === issueId);
    (
      card ??
      boardElement?.querySelector<HTMLElement>(
        ".kanban-board-tabs [aria-pressed='true']",
      )
    )?.focus({ preventScroll: true });
  }, [selectedIssue, panel.hidden]);

  // No dependencies: the workspace re-renders the board once its panel is shown.
  useEffect(() => {
    // An issue request opens the issue after this effect's first run.
    if (!focusViewRef.current || createDefaults || !selectedIssue) return;
    const view =
      panelRef.current?.querySelector<HTMLElement>(".kanban-issue-view");
    if (!view) return;
    if (!view.contains(document.activeElement))
      view.focus({ preventScroll: true });
    if (view.contains(document.activeElement)) focusViewRef.current = false;
  });

  const issueOpen = selectedIssue !== null;
  const { onIssueOpenChange } = panel;
  useEffect(() => {
    onIssueOpenChange?.(issueOpen);
    return () => onIssueOpenChange?.(false);
  }, [issueOpen, onIssueOpenChange]);
  const closeIssue = () => {
    focusViewRef.current = false;
    setSelectedIssue(null);
    if (panel.expanded) panel.onExpandedChange(false);
  };

  const disconnectLinear = async (workspace: LinearWorkspace) => {
    setDisconnectingLinear({ workspace, pending: true });
    try {
      await kanban.disconnectLinear(workspace.id);
      // shortcut: the issue's workspace is unknown here, so any open Linear issue closes, losing an unsent comment draft of another workspace's issue; keep it open if users disconnect while writing.
      setSelectedIssue((current) => {
        if (current?.source !== "linear") return current;
        focusViewRef.current = false;
        return null;
      });
    } catch (error) {
      notifyError(formatError(error));
    } finally {
      setDisconnectingLinear(null);
    }
  };

  const { createDialog, preset } = kanban;

  return (
    <section
      aria-label={t("kanban.ariaLabel")}
      className="kanban-board"
      ref={boardRef}
    >
      <div
        className="kanban-board-pane"
        inert={createDefaults !== null}
        onClick={(event) => {
          const { target } = event;
          // shortcut: closing while a pasted image still uploads drops its insertion, as the close button does; keep the view mounted until uploads settle if users hit it.
          // Portaled popups bubble here through React; cards and controls keep their own action.
          if (
            selectedIssue &&
            !panel.hidden &&
            target instanceof Element &&
            event.currentTarget.contains(target) &&
            !target.closest("button, a, input, [role], .kanban-card")
          )
            closeIssue();
        }}
      >
        <header className="kanban-board-header">
          <div className="kanban-board-title">
            <SquareKanban size={15} aria-hidden="true" />
            <span className="kanban-board-team">{t("kanban.title")}</span>
            <span className="kanban-board-separator" aria-hidden="true">
              ›
            </span>
            <h1>{t("kanban.issues")}</h1>
          </div>

          <SegmentedControl
            aria-label={t("kanban.tabs.label")}
            className="kanban-board-tabs"
          >
            {kanbanBoardTabs.map((boardTab) => (
              <SegmentedControlItem
                key={boardTab}
                onClick={() => setTab(boardTab)}
                selected={tab === boardTab}
              >
                {t(tabLabelKeys[boardTab])}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          {linearConnected ? (
            <SegmentedControl
              aria-label={t("kanban.source.label")}
              className="kanban-board-tabs"
            >
              {kanbanSourceFilters.map((filter) => (
                <SegmentedControlItem
                  key={filter}
                  onClick={() => selectSourceFilter(filter)}
                  selected={sourceFilter === filter}
                >
                  {t(sourceLabelKeys[filter])}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          ) : null}

          {linearConnected && linear && sourceFilter !== "local" ? (
            <Select
              aria-label={t("kanban.linear.team")}
              className="kanban-project-select"
              onValueChange={(teamId) => {
                // Another team's issue loses its states and labels: close it, leaving the focus on the select.
                if (
                  teamId !== linear.team.id &&
                  selectedIssue?.source === "linear"
                ) {
                  returnFocusRef.current = null;
                  closeIssue();
                }
                kanban.selectLinearTeam(teamId);
              }}
              options={linear.teams.map((team) => ({
                label: team.name,
                value: team.id,
                hint: multipleWorkspaces
                  ? linearWorkspaceName(team.workspace)
                  : undefined,
              }))}
              size="small"
              value={linear.team.id}
              valueLabel={t("kanban.linear.teamValue", {
                team:
                  multipleWorkspaces && shownLinearTeam
                    ? `${linearWorkspaceName(shownLinearTeam.workspace)} › ${shownLinearTeam.name}`
                    : linear.team.name,
              })}
            />
          ) : null}

          {hasProjects ? (
            <Select
              aria-label={t("kanban.project.label")}
              className="kanban-project-select"
              onValueChange={selectProjectFilter}
              options={[
                {
                  label: t("kanban.project.all"),
                  value: allKanbanProjectsFilter,
                },
                ...issueProjects.projects.map((project) =>
                  kanbanProjectOption(
                    project,
                    knownProjects.get(project.id),
                    t("kanban.project.local"),
                  ),
                ),
                ...issueProjects.linearProjects.map((project) => ({
                  hint: t("kanban.source.linear"),
                  icon: <KanbanLabelDot label={project} />,
                  label: project.name,
                  value: linearProjectFilter(project.id),
                })),
                ...(issueProjects.hasIssueWithoutProject
                  ? [
                      {
                        label: t("kanban.project.none"),
                        value: noKanbanProjectFilter,
                      },
                    ]
                  : []),
              ]}
              size="small"
              value={projectFilter}
            />
          ) : null}

          {issueAssignees.assignees.length > 0 ? (
            <Select
              aria-label={t("kanban.assignee.label")}
              className="kanban-project-select"
              onValueChange={selectAssigneeFilter}
              options={[
                {
                  label: t("kanban.assignee.all"),
                  value: allKanbanAssigneesFilter,
                },
                ...issueAssignees.assignees.map((user) => ({
                  icon: <KanbanUserAvatar size={14} url={user.avatarUrl} />,
                  label: user.name,
                  value: user.id,
                })),
                ...(issueAssignees.hasUnassignedIssue
                  ? [
                      {
                        icon: <KanbanUserAvatar size={14} url={undefined} />,
                        label: t("kanban.issue.unassigned"),
                        value: unassignedKanbanFilter,
                      },
                    ]
                  : []),
              ]}
              size="small"
              value={assigneeFilter}
            />
          ) : null}

          <Select
            aria-label={t("kanban.sort.label")}
            className="kanban-project-select"
            onValueChange={(field) =>
              selectSort({ ...sort, field: field as KanbanSortField })
            }
            options={kanbanSortFields.map((field) => ({
              label: t(sortLabelKeys[field]),
              value: field,
            }))}
            size="small"
            value={sort.field}
          />
          <IconButton
            aria-label={t("kanban.sort.reverse")}
            aria-pressed={sort.ascending}
            onClick={() => selectSort({ ...sort, ascending: !sort.ascending })}
            size="small"
            title={t("kanban.sort.reverse")}
          >
            <ArrowUpDown size={14} />
          </IconButton>

          <div className="kanban-board-actions">
            {linearConnected ? null : (
              <Button
                onClick={() => setConnectingLinear(true)}
                ref={linearActionRef}
                size="small"
                startIcon={<Plug />}
              >
                {t("kanban.linear.connect")}
              </Button>
            )}
            <IconButton
              aria-label={t("kanban.create.title")}
              disabled={!board}
              onClick={(event) => openCreate(undefined, event.currentTarget)}
              size="small"
              title={t("kanban.create.title")}
            >
              <SquarePen size={14} />
            </IconButton>
            <IconButton
              aria-label={t("kanban.refresh")}
              disabled={kanban.loading}
              onClick={() => kanban.reload()}
              size="small"
              title={t("kanban.refresh")}
            >
              <RefreshCw
                className={kanban.loading ? "app-loading-spinner" : undefined}
                size={14}
              />
            </IconButton>
          </div>
          {linearConnected ? (
            <Menu.Root modal={false}>
              <Menu.Trigger
                ref={linearActionRef}
                render={
                  <IconButton
                    aria-label={t("kanban.linear.workspaces")}
                    className="kanban-board-linear-menu"
                    size="small"
                    title={t("kanban.linear.workspaces")}
                  >
                    <Plug size={14} />
                  </IconButton>
                }
              />
              <Menu.Portal>
                <Menu.Positioner
                  className="agent-menu-positioner"
                  sideOffset={4}
                  align="end"
                  collisionPadding={8}
                >
                  <Menu.Popup
                    render={<MenuSurface className="agent-actions-menu" />}
                    finalFocus={() =>
                      !document.querySelector('[aria-modal="true"]')
                    }
                  >
                    {linearWorkspaces.map((workspace) => (
                      <Menu.Item
                        key={workspace.id}
                        nativeButton
                        render={<MenuItem leading={<Unplug />} />}
                        onClick={() =>
                          setDisconnectingLinear({ workspace, pending: false })
                        }
                      >
                        {t("kanban.linear.disconnectWorkspace", {
                          workspace: linearWorkspaceName(workspace.name),
                        })}
                      </Menu.Item>
                    ))}
                    <Menu.Separator className="agent-menu-separator" />
                    <Menu.Item
                      nativeButton
                      render={<MenuItem leading={<Plus />} />}
                      onClick={() => setConnectingLinear(true)}
                    >
                      {t("kanban.linear.addWorkspace")}
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          ) : null}
        </header>

        {kanban.linearError && !kanban.error ? (
          <div className="kanban-board-notice" role="alert">
            <TriangleAlert aria-hidden="true" size={14} />
            <span className="kanban-board-notice-text">
              {t("kanban.linear.error", {
                detail: formatError(kanban.linearError),
              })}
            </span>
            <Button onClick={() => kanban.reload()} size="small">
              {t("kanban.retry")}
            </Button>
          </div>
        ) : linear?.truncated && sourceFilter !== "local" ? (
          <p className="kanban-board-notice">
            <span className="kanban-board-notice-text">
              {t("kanban.linear.truncated")}
            </span>
          </p>
        ) : null}

        {kanban.error ? (
          <EmptyState
            fill
            icon={<TriangleAlert />}
            title={t("kanban.error.title")}
            description={formatError(kanban.error)}
            actions={
              <Button onClick={() => kanban.reload()} variant="primary">
                {t("kanban.retry")}
              </Button>
            }
          />
        ) : board ? (
          <KanbanColumns
            agentSessions={issueAgents.live}
            board={board}
            issues={filteredIssues}
            knownProjects={knownProjects}
            linearStates={linear?.states ?? []}
            locale={locale}
            onCreateIssue={openCreate}
            onOpenIssue={openBoardIssue}
            onOpenProject={kanban.onOpenProject}
            onOpenUrl={kanban.openExternal}
            onUpdateIssue={kanban.moveBoardIssue}
            sort={sort}
            subIssueProgress={subIssues}
            tab={tab}
          />
        ) : (
          <LoadingState className="kanban-board-status">
            {t("kanban.loading")}
          </LoadingState>
        )}
      </div>

      {selectedIssue && panel.container
        ? createPortal(
            <div
              className="kanban-issue-panel"
              hidden={!panel.visible || panel.hidden}
              ref={panelRef}
            >
              <KanbanIssueView
                kanban={kanban}
                onBack={closeIssue}
                onOpenIssue={openBoardIssue}
                panel={{
                  expanded: panel.expanded,
                  onExpandedChange: panel.onExpandedChange,
                }}
                selection={selectedIssue}
              />
            </div>,
            panel.container,
          )
        : null}

      {/* The board pane is inert and hidden while the issue panel is expanded. */}
      {createPortal(
        <>
          {createDefaults &&
          createDialog &&
          (createDefaults.source !== "linear" || linear) ? (
            <KanbanIssueCreateDialog
              {...createDialog}
              defaults={createDefaults}
              onClose={closeCreate}
              returnFocusRef={createReturnFocusRef}
            />
          ) : null}

          {connectingLinear ? (
            <KanbanLinearConnectDialog
              formatError={formatError}
              onClose={() => setConnectingLinear(false)}
              onConnect={async (apiKey) => {
                await kanban.connectLinear(apiKey);
                setConnectingLinear(false);
              }}
              onOpenUrl={kanban.openExternal}
              returnFocusRef={linearActionRef}
            />
          ) : null}

          {disconnectingLinear ? (
            <ConfirmationDialog
              cancelDisabled={disconnectingLinear.pending}
              cancelLabel={t("kanban.linear.disconnectDialog.cancel")}
              closeLabel={t("confirmationDialog.close")}
              confirmDisabled={disconnectingLinear.pending}
              confirmLabel={t("kanban.linear.disconnectDialog.confirm")}
              confirmPending={disconnectingLinear.pending}
              description={t("kanban.linear.disconnectDialog.description")}
              onCancel={() => setDisconnectingLinear(null)}
              onConfirm={() =>
                void disconnectLinear(disconnectingLinear.workspace)
              }
              returnFocusRef={linearActionRef}
              title={t("kanban.linear.disconnectDialog.title", {
                workspace: linearWorkspaceName(
                  disconnectingLinear.workspace.name,
                ),
              })}
            />
          ) : null}

          {agentPrompt ? (
            <ConfirmationDialog
              cancelLabel={t("kanban.agentPrompt.cancel")}
              closeLabel={t("confirmationDialog.close")}
              confirmLabel={t("kanban.agent.start")}
              confirmVariant="primary"
              description={t(
                kanban.overviewProjectIds.has(agentPrompt.project.id)
                  ? "kanban.agentPrompt.descriptionInProject"
                  : "kanban.agentPrompt.description",
                {
                  identifier: agentPrompt.issue.identifier,
                  state: agentPrompt.stateName,
                  agent: preset.name,
                  project: agentPrompt.project.name,
                },
              )}
              onCancel={kanban.dismissAgentPrompt}
              onConfirm={kanban.confirmAgentPrompt}
              returnFocusRef={agentPromptReturnFocusRef}
              title={t("kanban.agentPrompt.title", {
                identifier: agentPrompt.issue.identifier,
              })}
            />
          ) : null}
        </>,
        document.body,
      )}
    </section>
  );
}
