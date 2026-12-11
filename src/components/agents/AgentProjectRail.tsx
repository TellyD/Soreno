import { ContextMenu } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
import {
  AlarmClock,
  AlarmClockOff,
  Check,
  CircleCheck,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  FolderPlus,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  Inbox,
  LayoutGrid,
  ListFilter,
  LoaderCircle,
  Palette,
  Pencil,
  Pin,
  Play,
  RotateCcw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import {
  agentProjectNameFromPath,
  agentEnvironmentLabel,
  agentProviderLabel,
  agentProviderOf,
  groupCollapseKey,
  sessionLaunchBlocked,
  type agentPresets,
  type AgentProject,
  type AgentProjectAppearance,
  type AgentProjectWorktree,
  type AgentProjectWorktreeGroup,
  type AgentSession,
  type AgentSessionStatus,
  type AgentTask,
  type AgentWorkspace,
} from "../../domain/agentSessions";
import {
  agentFolderDot,
  agentStatusPill,
  type AgentSessionAttention,
} from "../../domain/agentAttention";
import {
  agentInboxAge,
  agentReturnAt,
  agentSnoozed,
  agentWokeAt,
  agentSnoozeLeft,
  SETTLED_INITIAL_COUNT,
  SETTLED_PAGE_COUNT,
} from "../../domain/agentInbox";
import {
  agentPrioritySections,
  inboxScopeProjectIds,
} from "../../domain/agentWorkspaceView";
import { projectNameWithoutBranch } from "../../domain/projectGit";
import { NavItem } from "../SidebarNav";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuSurface } from "../ui/Menu";
import { AgentSnoozeForm, type AgentProjectGroup } from "./AgentForms";
import { AgentInboxActions, AgentSnoozeItems } from "./AgentSessionActions";
import {
  agentRailLayout,
  AgentProjectList,
  type AgentProjectGroupRenderProps,
  type AgentProjectRenderProps,
} from "./AgentProjectList";
import { AgentProjectIcon } from "./AgentProjectIcon";
import { AgentProjectAppearancePopover } from "./AgentProjectAppearancePopover";
import { AgentProviderIcon } from "./AgentProviderIcon";
import {
  NewProjectMenu,
  NewSessionMenu,
  ProjectViewControls,
  RowContextMenu,
  RowMoreMenu,
} from "./AgentWorkspaceMenus";
import type { Confirmation } from "./agentConfirmation";
import { useAgentStrings } from "./agentStrings";
import { NewSessionDialog } from "./NewSessionDialog";
import { useGitStrings } from "./gitStrings";
import {
  readHiddenRailDetails,
  readExpandedPriorityShelves,
  readInboxScope,
  writeExpandedPriorityShelves,
  writeHiddenRailDetails,
  writeInboxScope,
} from "./agentWorkspaceStorage";
import type { AgentInboxControls } from "./useAgentInbox";

type PrioritySection = "pinned" | "active" | "snoozed" | "settled";
type PriorityShelf = "snoozed" | "settled" | "projects";

type WorktreeEntry = {
  worktree: AgentProjectWorktree;
  index: number;
  /** Absent for a worktree Soreno has not opened yet. */
  project?: AgentProject;
};

/** Settle, reopen or wake over a contiguous range of one section's rows, dragged from a row's button. */
type RangeGesture = {
  section: PrioritySection;
  ids: readonly string[];
  anchor: number;
  focus: number;
  /** Escape pressed while the pointer is still down. */
  cancelled?: boolean;
};

const sessionDragType = "application/x-soreno-agent-session";

type AgentProjectRailForm = (
  | { kind: "project"; project?: AgentProject }
  | { kind: "clone" }
  | { kind: "group"; group?: AgentProjectGroup }
) & { fromMenu?: boolean };

type AgentProjectRailProps = {
  hidden: boolean;
  launcherOpen: boolean;
  onLauncherOpenChange: (open: boolean) => void;
  /** Rendered in the app sidebar rather than inside the workspace. */
  embedded: boolean;
  closing: boolean;
  serviceOperating: boolean;
  savingFavorite: boolean;
  movingProject: boolean;
  workspace: AgentWorkspace;
  /** Rail entries after the "only with agents" filter. */
  projects: AgentProject[];
  groups: AgentProjectGroup[];
  /** Every manual group, offered as move targets. */
  projectGroups: AgentProjectGroup[];
  worktreeGroups: AgentProjectWorktreeGroup[];
  orderedProjects: AgentProject[];
  railProjects: AgentProject[];
  sectionOrder: string[];
  hiddenProjectCount: number;
  visibleSessions: AgentSession[];
  /** Session shown in the terminal surface, if the rail should mark it. */
  activeSessionId: string | undefined;
  selectedProjectId: string | undefined;
  branches: Record<string, string | null>;
  branchError: string | null;
  collapsed: ReadonlySet<string>;
  onlyWithAgents: boolean;
  /** Inbox: sessions grouped by status instead of by project. */
  priorityView: boolean;
  onPriorityViewChange: (value: boolean) => void;
  quickWorktreeLoadingProjectId: string | null;
  startingSessionId: string | null;
  statusOf: (id: string) => AgentSessionStatus | undefined;
  isWorking: (id: string) => boolean;
  attentionOf: (id: string) => AgentSessionAttention | null;
  statusLabel: (id: string) => string;
  sessionName: (session: AgentSession) => string;
  hasLoaded: boolean;
  loading: boolean;
  refreshing: boolean;
  disabled: boolean;
  navigationDisabled: boolean;
  reorderDisabled: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  addProjectRef: RefObject<HTMLButtonElement | null>;
  onCollapsedChange: Dispatch<SetStateAction<Set<string>>>;
  onOnlyWithAgentsChange: (value: boolean) => void;
  onSelectProject: (project: AgentProject) => Promise<boolean>;
  onSelectSession: (session: AgentSession) => void;
  onCloseSession: (session: AgentSession) => void;
  /** In manual order. */
  pinnedSessionIds: ReadonlySet<string>;
  /** Places the pin among all pins; null unpins. */
  onPinSession: (session: AgentSession, index: number | null) => void;
  inbox: AgentInboxControls;
  onOpenForm: (form: AgentProjectRailForm) => void;
  onClone: () => void;
  onAsk: (confirmation: Confirmation) => void;
  /** Menu move: restores focus to the moved row. */
  onMoveProjectToGroup: (projectId: string, groupId: string | null) => void;
  onDropProjectInGroup: (projectId: string, groupId: string | null) => void;
  onOpenExternalWorktree: (
    repositoryProjectId: string,
    worktree: AgentProjectWorktree,
    transferNavigationFocus?: boolean,
  ) => Promise<void>;
  onRequestQuickWorktree: (project: AgentProject) => Promise<void>;
  onCreateSession: (
    project: AgentProject,
    preset: (typeof agentPresets)[number],
  ) => Promise<unknown>;
  onOpenGroupOverview: (group: AgentProjectGroup) => Promise<void>;
  onCreateGroupSession: (
    group: AgentProjectGroup,
    preset: (typeof agentPresets)[number],
  ) => Promise<void>;
  /** `executable`: the agent already picked, e.g. in the new session launcher. */
  onCreateTask: (group: AgentProjectGroup, executable?: string) => void;
  onStartTaskServices: (task: AgentTask) => void;
  onFinishTask: (task: AgentTask) => void;
  /** Tasks whose group manifests declare services for them. */
  tasksWithServices: ReadonlySet<string>;
  onStopTaskServices: (task: AgentTask) => void;
  onReorderProjects: (projectIds: string[]) => void;
  onSectionOrderChange: (sectionIds: string[]) => void;
  onDeleteGroup: (group: AgentProjectGroup) => void;
  onSaveProjectAppearance: (
    projectId: string,
    change: AgentProjectAppearance,
  ) => Promise<boolean>;
  onSaveGroupAppearance: (
    groupId: string,
    change: AgentProjectAppearance,
  ) => Promise<boolean>;
  sessionActions: (session: AgentSession) => ReactNode;
};

export function AgentProjectRail({
  hidden,
  launcherOpen,
  onLauncherOpenChange: setLauncherOpen,
  embedded,
  closing,
  serviceOperating,
  savingFavorite,
  movingProject,
  workspace,
  projects,
  groups,
  projectGroups,
  worktreeGroups,
  orderedProjects,
  railProjects,
  sectionOrder,
  hiddenProjectCount,
  visibleSessions: allVisibleSessions,
  activeSessionId,
  selectedProjectId: railSelectedProjectId,
  branches,
  branchError,
  collapsed,
  onlyWithAgents,
  priorityView,
  onPriorityViewChange: setStatusGrouping,
  quickWorktreeLoadingProjectId,
  startingSessionId,
  statusOf,
  isWorking,
  attentionOf,
  statusLabel,
  sessionName,
  hasLoaded,
  loading,
  refreshing,
  disabled,
  navigationDisabled,
  reorderDisabled,
  returnFocusRef,
  addProjectRef,
  onCollapsedChange: setCollapsed,
  onOnlyWithAgentsChange,
  onSelectProject: selectProject,
  onSelectSession: selectSession,
  onCloseSession: closeSession,
  pinnedSessionIds,
  onPinSession,
  inbox,
  onOpenForm: openForm,
  onClone,
  onAsk: ask,
  onMoveProjectToGroup: moveProjectToGroup,
  onDropProjectInGroup,
  onOpenExternalWorktree: openExternalWorktree,
  onRequestQuickWorktree: requestQuickWorktree,
  onCreateSession: createSession,
  onOpenGroupOverview: openGroupOverview,
  onCreateGroupSession: createGroupSession,
  onCreateTask: createTask,
  onStartTaskServices: startTaskServices,
  onFinishTask: finishTask,
  tasksWithServices,
  onStopTaskServices: stopTaskServices,
  onReorderProjects,
  onSectionOrderChange,
  onDeleteGroup,
  onSaveProjectAppearance,
  onSaveGroupAppearance,
  sessionActions,
}: AgentProjectRailProps) {
  const s = useAgentStrings();
  const gitStrings = useGitStrings();
  const sessionTriggers = useRef(
    new Map<string, { current: HTMLButtonElement | null }>(),
  );
  const sessionTrigger = (id: string) => {
    let trigger = sessionTriggers.current.get(id);
    if (!trigger) {
      trigger = { current: null };
      sessionTriggers.current.set(id, trigger);
    }
    return trigger;
  };
  const [appearanceTarget, setAppearanceTarget] = useState<{
    kind: "project" | "group";
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [hiddenDetails, setHiddenDetails] = useState(readHiddenRailDetails);
  const visibleSessions = hiddenDetails.has("terminals")
    ? allVisibleSessions.filter(
        (session) => agentProviderOf(session.executable) !== null,
      )
    : allVisibleSessions;
  const busy = (id: string) => startingSessionId === id || isWorking(id);
  // Members, not the rows left by the "only projects with agents" filter.
  const groupProjectCount = (group: AgentProjectGroup) =>
    railProjects.filter((project) => group.projectIds.includes(project.id))
      .length;
  const pillOf = (id: string) =>
    agentStatusPill(
      statusOf(id),
      attentionOf(id) === "unread",
      busy(id),
      !inbox.records[id]?.settledAt &&
        agentWokeAt(inbox.records[id], inbox.now) !== null,
    );
  const [inboxScope, setInboxScopeState] = useState(readInboxScope);
  const setInboxScope = (value: string | null) => {
    setInboxScopeState(value);
    writeInboxScope(value);
  };
  // A vanished project or group leaves the inbox unlimited.
  const scopeProjectIds =
    inboxScope &&
    inboxScopeProjectIds(inboxScope, {
      projects: workspace.projects,
      groups: projectGroups,
      worktreeGroups,
      tasks: workspace.tasks ?? [],
    });
  const scopeGroup = projectGroups.find(
    (group) => inboxScope === `group:${group.id}`,
  );
  const scopeItem =
    scopeProjectIds &&
    (scopeGroup ??
      workspace.projects.find(
        (project) => inboxScope === `project:${project.id}`,
      ));
  const priority = agentPrioritySections(
    scopeProjectIds
      ? visibleSessions.filter((session) =>
          scopeProjectIds.has(session.projectId),
        )
      : visibleSessions,
    {
      records: inbox.records,
      pinnedIds: pinnedSessionIds,
      now: inbox.now,
    },
  );
  const [settledShown, setSettledShown] = useState(SETTLED_INITIAL_COUNT);
  const [expandedShelves, setExpandedShelves] = useState(
    readExpandedPriorityShelves,
  );
  const [snoozeTarget, setSnoozeTarget] = useState<AgentSession | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const draggedRef = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    section: PrioritySection;
    beforeId: string | null;
  } | null>(null);
  const dragging = dragged !== null;
  useEffect(() => {
    if (!dragging) return;
    // A source unmounted mid-drag gets no dragend: mouse events only resume once the drag is over.
    function endDrag() {
      draggedRef.current = null;
      setDragged(null);
      setDropTarget(null);
    }
    const events = ["dragend", "drop", "pointerdown", "mousemove"] as const;
    // Bubble phase: a section's own drop handler runs first.
    for (const type of events) window.addEventListener(type, endDrag);
    return () => {
      for (const type of events) window.removeEventListener(type, endDrag);
    };
  }, [dragging]);
  const [range, setRangeState] = useState<RangeGesture | null>(null);
  const rangeRef = useRef<RangeGesture | null>(null);
  const setRange = (next: RangeGesture | null) => {
    rangeRef.current = next;
    setRangeState(next);
  };
  const ranging = range !== null;
  useEffect(() => {
    if (!ranging) return;
    function cancelRange(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      // The pressed pointer still releases on the button: the gesture stays, marked void.
      const gesture = rangeRef.current;
      if (gesture) setRange({ ...gesture, cancelled: true });
    }
    document.addEventListener("keydown", cancelRange, true);
    return () => document.removeEventListener("keydown", cancelRange, true);
  }, [ranging]);
  // A row that changes section unmounts without pointerup: drop its gesture.
  useEffect(() => {
    const gesture = rangeRef.current;
    if (
      gesture &&
      !priority[gesture.section].some(
        ({ id }) => id === gesture.ids[gesture.anchor],
      )
    )
      setRange(null);
  });
  // A row that left the section since the gesture began is never acted on.
  const rangeIds = ({ section, ids, anchor, focus }: RangeGesture) => {
    const present = new Set(priority[section].map(({ id }) => id));
    return ids
      .slice(Math.min(anchor, focus), Math.max(anchor, focus) + 1)
      .filter((id) => present.has(id));
  };
  const rangeSet = range && !range.cancelled ? new Set(rangeIds(range)) : null;
  function applySectionAction(section: PrioritySection, ids: string[]) {
    // Every row of the range may have left the section meanwhile.
    if (ids.length === 0) return;
    if (section === "settled") inbox.unsettle(ids);
    else if (section === "snoozed") inbox.wake(ids);
    else inbox.settle(ids, s.sessionsSettled(ids.length));
  }
  /** Drag and drop between sections: dropping out of Snoozed wakes the session. */
  function moveSession(
    session: AgentSession,
    to: PrioritySection,
    beforeId: string | null,
  ) {
    const record = inbox.records[session.id];
    if (to === "settled") {
      // Settling clears the snooze itself, so its undo restores it.
      if (!record?.settledAt) inbox.settle([session.id], s.sessionsSettled(1));
      else if (agentSnoozed(record, inbox.now)) inbox.wake([session.id]);
      return;
    }
    if (agentSnoozed(record, inbox.now)) inbox.wake([session.id]);
    if (record?.settledAt) inbox.unsettle([session.id]);
    if (to === "pinned") {
      const pins = [...pinnedSessionIds].filter((id) => id !== session.id);
      // Dropped on its own upper half: the pin stays where it is.
      onPinSession(
        session,
        beforeId === session.id
          ? [...pinnedSessionIds].indexOf(session.id)
          : beforeId
            ? pins.indexOf(beforeId)
            : pins.length,
      );
    } else if (pinnedSessionIds.has(session.id)) onPinSession(session, null);
  }
  const appearanceItem =
    appearanceTarget?.kind === "group"
      ? projectGroups.find((group) => group.id === appearanceTarget.id)
      : appearanceTarget &&
        workspace.projects.find(
          (project) => project.id === appearanceTarget.id,
        );
  function openAppearance(kind: "project" | "group", id: string) {
    const row = returnFocusRef.current?.getBoundingClientRect();
    setAppearanceTarget({
      kind,
      id,
      x: (row?.left ?? 0) + 18,
      y: (row?.bottom ?? 0) + 4,
    });
  }
  const allProjectsCollapsed =
    orderedProjects.length > 0 &&
    orderedProjects.every((project) => collapsed.has(project.id)) &&
    projectGroups.every((group) => group.collapsed);
  const toggleCollapseAll = () =>
    setCollapsed(
      new Set(
        allProjectsCollapsed
          ? []
          : [
              ...projectGroups.map((group) => groupCollapseKey(group.id)),
              ...orderedProjects.map((project) => project.id),
            ],
      ),
    );
  const collapseAllLabel = allProjectsCollapsed
    ? s.expandAllProjects
    : s.collapseAllProjects;
  const activeSessionProjectId = workspace.sessions.find(
    (session) => session.id === activeSessionId,
  )?.projectId;
  const projectRunning = (id: string) =>
    workspace.sessions.some(
      (session) =>
        session.projectId === id && statusOf(session.id)?.state === "running",
    );
  const projectActions = (
    project: AgentProject,
    manualGroup?: AgentProjectGroup,
    railProject = false,
    reorderActions?: ReactNode,
  ) => (
    <>
      <ContextMenu.Item
        nativeButton
        render={<MenuItem leading={<Pencil />} />}
        onClick={() => openForm({ kind: "project", project, fromMenu: true })}
      >
        {s.editProject}
      </ContextMenu.Item>
      <ContextMenu.Item
        nativeButton
        render={<MenuItem leading={<Palette />} />}
        onClick={() => openAppearance("project", project.id)}
      >
        {s.customizeProject}
      </ContextMenu.Item>
      {railProject ? (
        <>
          {manualGroup ? (
            <ContextMenu.Item
              nativeButton
              render={<MenuItem leading={<X />} />}
              onClick={() => moveProjectToGroup(project.id, null)}
            >
              {s.removeFromGroup}
            </ContextMenu.Item>
          ) : null}
          {projectGroups
            .filter((group) => group.id !== manualGroup?.id)
            .map((group) => (
              <ContextMenu.Item
                key={group.id}
                nativeButton
                render={<MenuItem leading={<Folder />} />}
                onClick={() => moveProjectToGroup(project.id, group.id)}
              >
                {s.moveToGroup(group.name)}
              </ContextMenu.Item>
            ))}
        </>
      ) : null}
      {reorderActions}
      <ContextMenu.Item
        nativeButton
        disabled={projectRunning(project.id)}
        render={
          <MenuItem
            danger
            leading={<Trash2 />}
            title={projectRunning(project.id) ? s.stopFirst : undefined}
          />
        }
        onClick={() => ask({ kind: "project", project, fromMenu: true })}
      >
        {s.removeProject}
      </ContextMenu.Item>
    </>
  );
  const worktreeActions = (
    group: AgentProjectWorktreeGroup,
    worktree: AgentProjectWorktree,
    registered = false,
  ) => {
    const repositoryProjectId = group.repositoryProjectId;
    const projects = worktree.projectIds.flatMap(
      (id) => orderedProjects.find((item) => item.id === id) ?? [],
    );
    const base = group.worktrees[0]?.branch;
    const branch = worktree.branch;
    return (
      <>
        {registered ? null : (
          <ContextMenu.Item
            nativeButton
            render={<MenuItem leading={<Folder />} />}
            onClick={() =>
              void openExternalWorktree(repositoryProjectId, worktree, true)
            }
          >
            {s.openWorktree}
          </ContextMenu.Item>
        )}
        {branch && base && branch !== base ? (
          <ContextMenu.Item
            nativeButton
            render={<MenuItem leading={<GitMerge />} />}
            onClick={() =>
              ask({
                kind: "worktree",
                repositoryProjectId,
                worktree,
                projects,
                merge: { branch, base },
                fromMenu: true,
              })
            }
          >
            {s.mergeWorktree(base)}
          </ContextMenu.Item>
        ) : null}
        <ContextMenu.Item
          nativeButton
          render={<MenuItem danger leading={<Trash2 />} />}
          onClick={() =>
            ask({
              kind: "worktree",
              repositoryProjectId,
              worktree,
              projects,
              fromMenu: true,
            })
          }
        >
          {s.removeWorktree}
        </ContextMenu.Item>
      </>
    );
  };
  const taskRepositoryNames = (task: AgentTask) =>
    task.members
      .map(
        (member) =>
          workspace.projects.find(
            (project) => project.id === member.sourceProjectId,
          )?.name ?? member.sourceProjectId,
      )
      .join(", ");
  const taskActions = (task: AgentTask) => {
    const servicesRunning = workspace.sessions.some(
      (session) =>
        session.projectId === task.projectId &&
        session.kind === "service" &&
        statusOf(session.id)?.state === "running",
    );
    return (
      <>
        {servicesRunning || tasksWithServices.has(task.id) ? (
          <ContextMenu.Item
            nativeButton
            render={
              <MenuItem leading={servicesRunning ? <Square /> : <Play />} />
            }
            onClick={() =>
              servicesRunning ? stopTaskServices(task) : startTaskServices(task)
            }
          >
            {servicesRunning ? s.stopTaskServices : s.startTaskServices}
          </ContextMenu.Item>
        ) : null}
        <ContextMenu.Item
          nativeButton
          render={<MenuItem leading={<CircleCheck />} />}
          onClick={() => finishTask(task)}
        >
          {s.openFinishTask}
        </ContextMenu.Item>
        <ContextMenu.Item
          nativeButton
          render={<MenuItem danger leading={<Trash2 />} />}
          onClick={() =>
            ask({
              kind: "task",
              task,
              repositories: taskRepositoryNames(task),
              fromMenu: true,
            })
          }
        >
          {s.deleteTaskMenu}
        </ContextMenu.Item>
      </>
    );
  };
  // An inbox card offers its checkout's actions; the main checkout has none.
  const checkoutActions = (projectId: string, task: AgentTask | undefined) => {
    let items = task ? taskActions(task) : null;
    for (const group of task ? [] : worktreeGroups) {
      const worktree = group.worktrees.find(
        (item, index) => index > 0 && item.projectIds.includes(projectId),
      );
      if (worktree) {
        items = worktreeActions(group, worktree, true);
        break;
      }
    }
    return items ? (
      <>
        <ContextMenu.Separator className="agent-menu-separator" />
        {items}
      </>
    ) : null;
  };
  const activityList = (project: AgentProject) => {
    const sessions = visibleSessions.filter(
      (session) => session.projectId === project.id,
    );
    return sessions.length > 0 ? (
      <ul
        className="agent-activity-list"
        aria-label={`${s.activity} · ${project.name}`}
      >
        {sessions.map((session) => (
          <li
            key={session.id}
            className="agent-activity-item"
            data-session-id={session.id}
          >
            <RowContextMenu
              className="agent-session-pane"
              disabled={disabled}
              returnFocusRef={returnFocusRef}
              actions={() => sessionActions(session)}
            >
              <button
                type="button"
                className="agent-activity-session"
                title={agentProviderLabel(session.executable)}
                aria-current={
                  activeSessionId === session.id ? "page" : undefined
                }
                disabled={navigationDisabled}
                onClick={() => selectSession(session)}
              >
                {startingSessionId === session.id || isWorking(session.id) ? (
                  <LoaderCircle
                    size={12}
                    className="app-loading-spinner"
                    role="status"
                    aria-label={statusLabel(session.id)}
                  />
                ) : (
                  <span
                    className={`agent-status-dot is-${attentionOf(session.id) ?? statusOf(session.id)?.state ?? "idle"}`}
                    aria-hidden="true"
                  />
                )}
                <AgentProviderIcon executable={session.executable} />
                <span className="agent-activity-name">
                  {sessionName(session)}
                </span>
                <span className="sr-only">
                  {startingSessionId === session.id
                    ? s.startingShort
                    : statusLabel(session.id)}
                </span>
              </button>
              {pinnedSessionIds.has(session.id) ? null : (
                <IconButton
                  size="small"
                  className="agent-activity-close"
                  aria-label={`${s.closeSession} · ${sessionName(session)}`}
                  title={s.closeSession}
                  disabled={disabled}
                  onClick={() => closeSession(session)}
                >
                  <X aria-hidden="true" />
                </IconButton>
              )}
            </RowContextMenu>
          </li>
        ))}
      </ul>
    ) : null;
  };
  /** `counted`: false keeps only the status dot, for a worktree row. */
  const collapsedActivity = (projectIds: readonly string[], counted = true) => {
    const sessions = visibleSessions.filter((session) =>
      projectIds.includes(session.projectId),
    );
    const count = counted
      ? sessions.filter(
          (session) =>
            startingSessionId === session.id ||
            statusOf(session.id)?.state === "running",
        ).length
      : 0;
    // T3's folder dot has no woken state: a woken unread session still shows "done".
    const dot = agentFolderDot(
      sessions.map((session) =>
        agentStatusPill(
          statusOf(session.id),
          attentionOf(session.id) === "unread",
          busy(session.id),
        ),
      ),
    );
    if (count === 0 && !dot) return null;
    const busySession =
      dot === "working"
        ? sessions.find((session) => busy(session.id))
        : undefined;
    const label = [
      count > 0 ? s.groupActiveAgents(count) : null,
      busySession
        ? statusLabel(busySession.id)
        : dot === "attention"
          ? s.awaiting
          : dot === "failed"
            ? s.notificationTurnFailed
            : dot === "unread"
              ? s.unread
              : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      label,
      badge: (
        <span
          className={`agent-project-activity${busySession ? " is-working" : ""}`}
          role="status"
          aria-label={label}
        >
          {busySession ? (
            <LoaderCircle
              size={11}
              className="app-loading-spinner"
              aria-hidden="true"
            />
          ) : (
            <span
              className={`agent-status-dot is-${dot === "attention" ? "awaiting" : (dot ?? "running")}`}
              aria-hidden="true"
            />
          )}
          {count > 0 ? <span aria-hidden="true">{count}</span> : null}
        </span>
      ),
    };
  };
  const toggleProjectCollapse = (
    projectIds: readonly string[],
    expanded: boolean,
  ) =>
    setCollapsed((values) => {
      const next = new Set(values);
      projectIds.forEach((id) => (expanded ? next.add(id) : next.delete(id)));
      return next;
    });
  const quickWorktreeButton = (project: AgentProject) =>
    branches[project.id] === null ? null : (
      <IconButton
        size="small"
        aria-label={`${gitStrings.createWorktree} · ${project.name}`}
        title={gitStrings.createWorktree}
        aria-busy={quickWorktreeLoadingProjectId === project.id || undefined}
        disabled={
          disabled ||
          branches[project.id] == null ||
          sessionLaunchBlocked(workspace, project.id)
        }
        onClick={(event) => {
          returnFocusRef.current = event.currentTarget;
          void requestQuickWorktree(project);
        }}
      >
        {quickWorktreeLoadingProjectId === project.id ? (
          <LoaderCircle className="app-loading-spinner" aria-hidden="true" />
        ) : (
          <FolderPlus aria-hidden="true" />
        )}
      </IconButton>
    );
  const worktreeLabel = (
    worktree: AgentProjectWorktree,
    branch: string | null | undefined,
    detail?: string,
  ) => {
    // Backend hints detached HEAD as "HEAD @ <sha>", fresher than the polled topology head.
    const liveHead = branch?.startsWith("HEAD @ ") ? branch.slice(7) : null;
    const name = liveHead !== null ? null : (branch ?? worktree.branch);
    const details = [
      name ? null : liveHead || worktree.head.slice(0, 7),
      name ? null : agentProjectNameFromPath(worktree.path),
      detail,
    ].filter(Boolean);
    return (
      <>
        <span className="agent-worktree-name">{name ?? s.detachedHead}</span>
        {details.length > 0 ? (
          <span className="agent-worktree-detail">{details.join(" · ")}</span>
        ) : null}
      </>
    );
  };
  /** Every checkout of the repository but the project's own main one. */
  const worktreeEntries = (
    group: AgentProjectWorktreeGroup,
    project: AgentProject,
  ): WorktreeEntry[] =>
    group.worktrees.flatMap((worktree, index) =>
      worktree.projectIds.length === 0
        ? [{ worktree, index }]
        : worktree.projectIds.flatMap((projectId) => {
            if (index === 0 && projectId === project.id) return [];
            const worktreeProject = orderedProjects.find(
              (item) => item.id === projectId,
            );
            return worktreeProject
              ? [{ worktree, index, project: worktreeProject }]
              : [];
          }),
    );
  /** `shelf`: the inbox's one-line row; the inbox lists its sessions itself. */
  const worktreeRow = (
    group: AgentProjectWorktreeGroup,
    { worktree, index, project: worktreeProject }: WorktreeEntry,
    shelf: boolean,
  ) => {
    const newSession = worktreeProject ? (
      <NewSessionMenu
        projectName={worktreeProject.name}
        size="small"
        disabled={
          disabled || sessionLaunchBlocked(workspace, worktreeProject.id)
        }
        returnFocusRef={returnFocusRef}
        triggerRef={sessionTrigger(worktreeProject.id)}
        onPreset={(preset) => void createSession(worktreeProject, preset)}
      />
    ) : null;
    return (
      <div
        className="agent-worktree"
        key={worktreeProject?.id ?? worktree.path}
      >
        <RowContextMenu
          disabled={disabled}
          returnFocusRef={returnFocusRef}
          actions={() =>
            worktreeProject ? (
              index === 0 ? (
                projectActions(
                  worktreeProject,
                  projectGroups.find((manualGroup) =>
                    manualGroup.projectIds.includes(worktreeProject.id),
                  ),
                  railProjects.some(
                    (railProject) => railProject.id === worktreeProject.id,
                  ),
                )
              ) : (
                worktreeActions(group, worktree, true)
              )
            ) : index === 0 ? (
              <ContextMenu.Item
                nativeButton
                render={<MenuItem leading={<Folder />} />}
                onClick={() =>
                  void openExternalWorktree(
                    group.repositoryProjectId,
                    worktree,
                    true,
                  )
                }
              >
                {s.openWorktree}
              </ContextMenu.Item>
            ) : (
              worktreeActions(group, worktree)
            )
          }
        >
          <div
            className={`agent-worktree-row${shelf ? " agent-shelf-row" : ""}`}
          >
            <NavItem
              className="agent-worktree-select"
              title={worktree.path}
              icon={
                <span
                  className={`agent-worktree-node${worktreeProject && activeSessionProjectId === worktreeProject.id ? " is-active" : ""}`}
                />
              }
              isSelected={
                !!worktreeProject &&
                railSelectedProjectId === worktreeProject.id
              }
              label={
                worktreeProject
                  ? worktreeLabel(worktree, branches[worktreeProject.id])
                  : worktreeLabel(
                      worktree,
                      undefined,
                      shelf ? s.worktreeNotOpened : s.externalWorktree,
                    )
              }
              onSelect={() =>
                void (worktreeProject
                  ? selectProject(worktreeProject)
                  : openExternalWorktree(group.repositoryProjectId, worktree))
              }
            />
            {shelf && worktreeProject
              ? collapsedActivity([worktreeProject.id], false)?.badge
              : null}
            {shelf && newSession ? (
              <span className="agent-shelf-actions">{newSession}</span>
            ) : (
              newSession
            )}
          </div>
        </RowContextMenu>
        {worktreeProject && !shelf ? activityList(worktreeProject) : null}
      </div>
    );
  };
  const taskRow = (task: AgentTask, shelf: boolean) => {
    const taskProject = workspace.projects.find(
      (project) => project.id === task.projectId,
    );
    if (!taskProject) return null;
    const repositories = taskRepositoryNames(task);
    const newSession = (
      <NewSessionMenu
        projectName={task.branch}
        size="small"
        disabled={disabled || sessionLaunchBlocked(workspace, task.projectId)}
        returnFocusRef={returnFocusRef}
        triggerRef={sessionTrigger(task.projectId)}
        onPreset={(preset) => void createSession(taskProject, preset)}
      />
    );
    return (
      <div className="agent-worktree" key={task.id}>
        <RowContextMenu
          disabled={disabled}
          returnFocusRef={returnFocusRef}
          actions={() => taskActions(task)}
        >
          <div
            className={`agent-worktree-row${shelf ? " agent-shelf-row" : ""}`}
          >
            <NavItem
              className="agent-worktree-select"
              title={`${task.branch} · ${repositories}`}
              icon={
                shelf ? (
                  <GitBranch size={14} aria-hidden="true" />
                ) : (
                  <span
                    className={`agent-worktree-node${activeSessionProjectId === task.projectId ? " is-active" : ""}`}
                  />
                )
              }
              isSelected={railSelectedProjectId === task.projectId}
              label={
                <>
                  <span className="agent-worktree-name">{task.branch}</span>
                  <span className="agent-worktree-detail">
                    {shelf
                      ? s.repositoryCount(task.members.length)
                      : repositories}
                  </span>
                </>
              }
              onSelect={() => void selectProject(taskProject)}
            />
            {shelf ? collapsedActivity([task.projectId], false)?.badge : null}
            {shelf ? (
              <span className="agent-shelf-actions">{newSession}</span>
            ) : (
              newSession
            )}
          </div>
        </RowContextMenu>
        {shelf ? null : activityList(taskProject)}
      </div>
    );
  };
  // Worktree projects hide under their repository row, which is the only one stored in the group.
  // shortcut: with incomplete worktree topology, a worktree still saved in another group also counts there; mirror AgentProjectList's repository filter if it shows up.
  const groupMemberIds = (group: AgentProjectGroup) =>
    group.projectIds.flatMap(
      (id) =>
        worktreeGroups.find((worktree) => worktree.projectIds.includes(id))
          ?.projectIds ?? [id],
    );
  const scopeAction = (scope: string, name: string) => (
    <>
      <ContextMenu.Item
        nativeButton
        render={<MenuItem leading={<ListFilter />} />}
        onClick={() => setInboxScope(inboxScope === scope ? null : scope)}
      >
        {inboxScope === scope ? s.showAllProjects : s.limitInbox(name)}
      </ContextMenu.Item>
      <ContextMenu.Separator className="agent-menu-separator" />
    </>
  );
  const renderProject = ({
    project,
    manualGroup,
    worktreeGroup: group,
    reorderActions,
  }: AgentProjectRenderProps) => {
    const groupProjectIds = group?.projectIds ?? [project.id];
    const expanded = !groupProjectIds.some((id) => collapsed.has(id));
    const activity = expanded ? null : collapsedActivity(groupProjectIds);
    const branch = branches[project.id];
    const environmentTitle = agentEnvironmentLabel(
      project.environment,
      s.local,
    );
    const environment =
      project.environment.kind === "ssh" ? s.ssh : environmentTitle;
    let branchTitle: string | null | undefined = branch;
    let branchStatus: ReactNode = null;
    if (branch === null) {
      branchTitle = s.branchUnavailable;
      branchStatus = (
        <>
          <GitBranch size={12} aria-hidden="true" />
          <span>{s.branchUnavailable}</span>
        </>
      );
    } else if (branch) {
      branchStatus = (
        <>
          <GitBranch size={12} aria-hidden="true" />
          <span>{branch}</span>
        </>
      );
    } else if (!branchError) {
      branchStatus = (
        <LoaderCircle
          size={12}
          className="app-loading-spinner"
          role="status"
          aria-label={s.branchLoading}
        />
      );
    }
    const linkedWorktrees = !expanded && group ? group.worktrees.length - 1 : 0;
    const details = [
      hiddenDetails.has("host") ? null : <span>{environment}</span>,
      hiddenDetails.has("branch") ? null : branchStatus,
      linkedWorktrees === 0 ? null : (
        <span className="agent-project-worktree-count">
          {s.worktreeCount(linkedWorktrees)}
        </span>
      ),
    ].filter(Boolean);
    // The main checkout's sessions sit under the project row; only other checkouts become nodes.
    const ownsMainCheckout =
      !group || !!group.worktrees[0]?.projectIds.includes(project.id);
    const worktreeNodes =
      group && expanded
        ? worktreeEntries(group, project).map((entry) =>
            worktreeRow(group, entry, false),
          )
        : [];
    const mainActivity =
      expanded && ownsMainCheckout ? activityList(project) : null;
    return (
      <>
        <RowContextMenu
          disabled={disabled}
          returnFocusRef={returnFocusRef}
          actions={() =>
            projectActions(project, manualGroup, true, reorderActions)
          }
        >
          <div className="agent-project-row">
            <NavItem
              className="agent-project-select"
              title={[
                project.path,
                environmentTitle,
                branchTitle,
                activity?.label,
              ]
                .filter(Boolean)
                .join(" · ")}
              icon={<AgentProjectIcon project={project} size={15} />}
              isSelected={
                ownsMainCheckout && railSelectedProjectId === project.id
              }
              label={
                <>
                  <span className="agent-project-heading">
                    <span className="agent-project-name">{project.name}</span>
                    {activity?.badge}
                  </span>
                  {details.length > 0 ? (
                    <span className="agent-project-details">
                      {details.map((detail, index) => (
                        <Fragment key={index}>
                          {index > 0 ? (
                            <span
                              className="agent-project-separator"
                              aria-hidden="true"
                            >
                              ·
                            </span>
                          ) : null}
                          {detail}
                        </Fragment>
                      ))}
                    </span>
                  ) : null}
                </>
              }
              onSelect={() =>
                void (async () => {
                  if (await selectProject(project))
                    toggleProjectCollapse(groupProjectIds, expanded);
                })()
              }
            />
            {quickWorktreeButton(project)}
            <NewSessionMenu
              projectName={project.name}
              size="small"
              disabled={disabled || sessionLaunchBlocked(workspace, project.id)}
              returnFocusRef={returnFocusRef}
              triggerRef={sessionTrigger(project.id)}
              onPreset={(preset) => void createSession(project, preset)}
            />
            <IconButton
              className="agent-project-toggle"
              size="small"
              aria-label={`${expanded ? s.collapse : s.expand} · ${project.name}`}
              aria-expanded={expanded}
              onClick={() => toggleProjectCollapse(groupProjectIds, expanded)}
            >
              <ChevronRight aria-hidden="true" />
            </IconButton>
          </div>
        </RowContextMenu>
        {worktreeNodes.length > 0 ? (
          <div className="agent-worktree-list">
            {mainActivity ? (
              <div className="agent-worktree-main">{mainActivity}</div>
            ) : null}
            {worktreeNodes}
          </div>
        ) : (
          mainActivity
        )}
      </>
    );
  };
  const toggleGroup = (group: AgentProjectGroup) =>
    setCollapsed((current) => {
      const next = new Set(current);
      const key = groupCollapseKey(group.id);
      if (next.has(key)) {
        next.delete(key);
        // Expanding a group always reveals its overview sessions, even after "collapse all".
        if (group.groupProjectId) next.delete(group.groupProjectId);
      } else next.add(key);
      return next;
    });
  const groupSessionDisabled = (group: AgentProjectGroup) =>
    group.projectIds.length === 0 ||
    (!!group.groupProjectId &&
      sessionLaunchBlocked(workspace, group.groupProjectId));
  const renderGroup = ({ group, actions }: AgentProjectGroupRenderProps) => {
    const groupProject = workspace.projects.find(
      (project) => project.id === group.groupProjectId,
    );
    const hasOverview = !!groupProject || group.projectIds.length > 0;
    const anchor =
      groupProject ??
      workspace.projects.find((project) => project.id === group.projectIds[0]);
    const environmentTitle = anchor
      ? agentEnvironmentLabel(anchor.environment, s.local)
      : null;
    const environment =
      anchor?.environment.kind === "ssh" ? s.ssh : environmentTitle;
    const memberIds = groupMemberIds(group);
    const tasks = (workspace.tasks ?? []).filter(
      (task) => task.groupId === group.id,
    );
    const activeAgents = workspace.sessions.filter(
      (session) =>
        (session.projectId === groupProject?.id ||
          memberIds.includes(session.projectId) ||
          tasks.some((task) => task.projectId === session.projectId)) &&
        isWorking(session.id),
    ).length;
    const overview =
      !group.collapsed &&
      hasOverview &&
      groupProject &&
      !collapsed.has(groupProject.id)
        ? activityList(groupProject)
        : null;
    // Hidden sessions: the whole group when collapsed, else only the overview's own list.
    const activity = collapsedActivity(
      group.collapsed
        ? [
            ...(groupProject ? [groupProject.id] : []),
            ...tasks.map((task) => task.projectId),
            ...memberIds,
          ]
        : groupProject && collapsed.has(groupProject.id)
          ? [groupProject.id]
          : [],
    );
    const summary = !hiddenDetails.has("groupSummary");
    const details = [
      summary && hasOverview ? s.groupOverview : null,
      hiddenDetails.has("host") ? null : environment,
      summary ? s.groupProjectCount(groupProjectCount(group)) : null,
      summary && activeAgents > 0 ? s.groupActiveAgents(activeAgents) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const overviewName = `${s.groupOverview} · ${group.name}`;
    return (
      <>
        <RowContextMenu
          disabled={disabled || loading}
          returnFocusRef={returnFocusRef}
          actions={() => actions}
        >
          <div className="agent-project-row">
            <NavItem
              className="agent-project-select"
              title={
                [environmentTitle, activity?.label]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              icon={<AgentProjectIcon project={group} size={15} group />}
              isSelected={
                !!groupProject && railSelectedProjectId === groupProject.id
              }
              label={
                <>
                  <span className="agent-project-heading">
                    <span className="agent-project-name">{group.name}</span>
                    {activity?.badge}
                  </span>
                  {details ? (
                    <span className="agent-project-details">
                      <span>{details}</span>
                    </span>
                  ) : null}
                </>
              }
              onSelect={() => toggleGroup(group)}
            />
            <IconButton
              size="small"
              aria-label={`${s.openGroupOverview} · ${group.name}`}
              title={s.openGroupOverview}
              disabled={disabled || !hasOverview}
              onClick={() => void openGroupOverview(group)}
            >
              <LayoutGrid aria-hidden="true" />
            </IconButton>
            <IconButton
              size="small"
              aria-label={`${s.newTask} · ${group.name}`}
              title={s.newTask}
              disabled={disabled || group.projectIds.length === 0}
              onClick={(event) => {
                returnFocusRef.current = event.currentTarget;
                createTask(group);
              }}
            >
              <GitBranchPlus aria-hidden="true" />
            </IconButton>
            <NewSessionMenu
              projectName={overviewName}
              size="small"
              disabled={disabled || groupSessionDisabled(group)}
              returnFocusRef={returnFocusRef}
              triggerRef={sessionTrigger(group.id)}
              onPreset={(preset) => void createGroupSession(group, preset)}
            />
            <IconButton
              className="agent-project-group-toggle"
              data-group-id={group.id}
              size="small"
              aria-label={`${group.collapsed ? s.expandGroup : s.collapseGroup} · ${group.name}`}
              aria-expanded={!group.collapsed}
              onClick={() => toggleGroup(group)}
            >
              <ChevronRight aria-hidden="true" />
            </IconButton>
          </div>
        </RowContextMenu>
        {group.collapsed || hasOverview ? null : (
          <button
            className="agent-group-empty-action"
            type="button"
            disabled={disabled}
            onClick={() => openForm({ kind: "group", group })}
          >
            {s.addProject}
          </button>
        )}
        {!group.collapsed && tasks.length > 0 ? (
          // Same guide as a project's worktrees: from the group row, along its overview sessions, to each task.
          <div className="agent-worktree-list agent-task-list">
            {overview ? (
              <div className="agent-worktree-main">{overview}</div>
            ) : null}
            {tasks.map((task) => taskRow(task, false))}
          </div>
        ) : (
          overview
        )}
      </>
    );
  };
  const renderShelfProject = ({
    project,
    manualGroup,
    worktreeGroup: group,
    reorderActions,
  }: AgentProjectRenderProps) => {
    const groupProjectIds = group?.projectIds ?? [project.id];
    const expanded = !groupProjectIds.some((id) => collapsed.has(id));
    // A group worktree's copy in this repository is reached through the group's row.
    const taskWorktreeIds = new Set(
      (workspace.tasks ?? []).flatMap((task) =>
        task.members.map((member) => member.worktreeProjectId),
      ),
    );
    const entries = (group ? worktreeEntries(group, project) : []).filter(
      (entry) => !entry.project || !taskWorktreeIds.has(entry.project.id),
    );
    const ownsMainCheckout =
      !group || !!group.worktrees[0]?.projectIds.includes(project.id);
    const actions = () => (
      <>
        {scopeAction(`project:${project.id}`, project.name)}
        {projectActions(project, manualGroup, true, reorderActions)}
      </>
    );
    return (
      <>
        <RowContextMenu
          disabled={disabled}
          returnFocusRef={returnFocusRef}
          actions={actions}
        >
          <div className="agent-project-row agent-shelf-row">
            {entries.length > 0 ? (
              <IconButton
                className="agent-project-toggle"
                size="small"
                aria-label={`${expanded ? s.collapse : s.expand} · ${project.name}`}
                aria-expanded={expanded}
                onClick={() => toggleProjectCollapse(groupProjectIds, expanded)}
              >
                <ChevronRight aria-hidden="true" />
              </IconButton>
            ) : (
              <span className="agent-shelf-indent" />
            )}
            <NavItem
              className="agent-project-select"
              title={project.path}
              icon={<AgentProjectIcon project={project} size={14} />}
              isSelected={
                ownsMainCheckout && railSelectedProjectId === project.id
              }
              label={
                <span className="agent-project-heading">
                  <span className="agent-project-name">{project.name}</span>
                  {collapsedActivity(groupProjectIds)?.badge}
                </span>
              }
              onSelect={() => void selectProject(project)}
            />
            <span className="agent-shelf-actions">
              {quickWorktreeButton(project)}
              <NewSessionMenu
                projectName={project.name}
                size="small"
                disabled={
                  disabled || sessionLaunchBlocked(workspace, project.id)
                }
                returnFocusRef={returnFocusRef}
                triggerRef={sessionTrigger(project.id)}
                onPreset={(preset) => void createSession(project, preset)}
              />
              <RowMoreMenu
                label={`${s.moreActions} · ${project.name}`}
                disabled={disabled}
                returnFocusRef={returnFocusRef}
                actions={actions}
              />
            </span>
          </div>
        </RowContextMenu>
        {group && expanded && entries.length > 0 ? (
          <div className="agent-shelf-worktrees">
            {entries.map((entry) => worktreeRow(group, entry, true))}
          </div>
        ) : null}
      </>
    );
  };
  const renderShelfGroup = ({
    group,
    actions,
  }: AgentProjectGroupRenderProps) => {
    const groupProject = workspace.projects.find(
      (project) => project.id === group.groupProjectId,
    );
    const hasOverview = !!groupProject || group.projectIds.length > 0;
    const tasks = (workspace.tasks ?? []).filter(
      (task) => task.groupId === group.id,
    );
    // Members and tasks have their own rows while the group is open.
    const activity = collapsedActivity([
      ...(groupProject ? [groupProject.id] : []),
      ...(group.collapsed
        ? [...tasks.map((task) => task.projectId), ...groupMemberIds(group)]
        : []),
    ]);
    const menu = () => (
      <>
        {scopeAction(`group:${group.id}`, group.name)}
        {actions}
      </>
    );
    return (
      <>
        <RowContextMenu
          disabled={disabled || loading}
          returnFocusRef={returnFocusRef}
          actions={menu}
        >
          <div className="agent-project-row agent-shelf-row">
            <IconButton
              className="agent-project-group-toggle"
              data-group-id={group.id}
              size="small"
              aria-label={`${group.collapsed ? s.expandGroup : s.collapseGroup} · ${group.name}`}
              aria-expanded={!group.collapsed}
              onClick={() => toggleGroup(group)}
            >
              <ChevronRight aria-hidden="true" />
            </IconButton>
            <NavItem
              className="agent-project-select"
              title={hasOverview ? s.openGroupOverview : s.addProject}
              icon={<AgentProjectIcon project={group} size={14} group />}
              isSelected={
                !!groupProject && railSelectedProjectId === groupProject.id
              }
              label={
                <span className="agent-project-heading">
                  <span className="agent-project-name">{group.name}</span>
                  {activity?.badge}
                </span>
              }
              onSelect={() =>
                hasOverview
                  ? void openGroupOverview(group)
                  : openForm({ kind: "group", group })
              }
            />
            <span className="agent-shelf-actions">
              <IconButton
                size="small"
                aria-label={`${s.newTask} · ${group.name}`}
                title={s.newTask}
                disabled={disabled || group.projectIds.length === 0}
                onClick={(event) => {
                  returnFocusRef.current = event.currentTarget;
                  createTask(group);
                }}
              >
                <GitBranchPlus aria-hidden="true" />
              </IconButton>
              <NewSessionMenu
                projectName={`${s.groupOverview} · ${group.name}`}
                size="small"
                disabled={disabled || groupSessionDisabled(group)}
                returnFocusRef={returnFocusRef}
                triggerRef={sessionTrigger(group.id)}
                onPreset={(preset) => void createGroupSession(group, preset)}
              />
              <RowMoreMenu
                label={`${s.moreActions} · ${group.name}`}
                disabled={disabled || loading}
                returnFocusRef={returnFocusRef}
                actions={menu}
              />
            </span>
          </div>
        </RowContextMenu>
      </>
    );
  };
  const renderShelfGroupEnd = (group: AgentProjectGroup) => {
    const tasks = (workspace.tasks ?? []).filter(
      (task) => task.groupId === group.id,
    );
    return tasks.length > 0 ? (
      <div className="agent-shelf-worktrees">
        {tasks.map((task) => taskRow(task, true))}
      </div>
    ) : null;
  };
  const prioritySession =
    (section: PrioritySection, ids: readonly string[]) =>
    (session: AgentSession, index: number) => {
      const project = workspace.projects.find(
        (item) => item.id === session.projectId,
      );
      const overviewGroup = projectGroups.find(
        (group) => group.groupProjectId === session.projectId,
      );
      const task = workspace.tasks?.find(
        (item) => item.projectId === session.projectId,
      );
      const taskGroup =
        task && projectGroups.find((group) => group.id === task.groupId);
      // A task session reads like a worktree's: its group's icon and name, then the task branch.
      const iconGroup = overviewGroup ?? taskGroup;
      const branch = hiddenDetails.has("branch")
        ? null
        : (task?.branch ?? branches[session.projectId]);
      const shownProject = hiddenDetails.has("project") ? undefined : project;
      const projectName =
        shownProject &&
        (taskGroup?.name ??
          projectNameWithoutBranch(shownProject.name, branch));
      const slim = section === "snoozed" || section === "settled";
      const projectIcon =
        project && !hiddenDetails.has("projectIcon") ? (
          <AgentProjectIcon
            project={iconGroup ?? project}
            size={shownProject && !slim ? 13 : 14}
            group={!!iconGroup}
          />
        ) : null;
      const groupSummary = !hiddenDetails.has("groupSummary");
      // A group worktree spans several repositories: its card counts them, and names them on hover.
      const taskRepositories =
        task && groupSummary ? taskRepositoryNames(task) : undefined;
      const context = [
        project && !hiddenDetails.has("host")
          ? project.environment.kind === "ssh"
            ? s.ssh
            : agentEnvironmentLabel(project.environment, s.local)
          : null,
        groupSummary && overviewGroup ? s.groupOverview : null,
        taskRepositories ? s.groupWorktrees : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const record = inbox.records[session.id];
      const pill = pillOf(session.id);
      const turnStart = inbox.turnStartedAt(session.id);
      const snoozeLeft =
        section === "snoozed" && record?.snoozedUntil
          ? agentSnoozeLeft(record.snoozedUntil, inbox.now)
          : undefined;
      const age = agentInboxAge(agentReturnAt(session, record), inbox.now);
      const inRange =
        range?.section === section && rangeSet?.has(session.id) === true;
      const action =
        section === "settled"
          ? s.unsettle
          : section === "snoozed"
            ? s.wake
            : s.settle;
      // The pinned section is untitled: the pin explains why the row sits above newer ones.
      // 12px, not 11: the pin's detail turns to mush off the pixel grid, unlike the simpler 11px status icons.
      const pin =
        section === "pinned" ? <Pin size={12} aria-hidden="true" /> : null;
      const corner = (
        <>
          {slim ? null : (
            // Like T3 Code, a hovered row offers Snooze next to Settle.
            <Menu.Root
              modal={false}
              onOpenChange={(open, { trigger }) => {
                // The hover trigger hides once unhovered; dialogs return focus to the row.
                if (open)
                  returnFocusRef.current =
                    trigger
                      ?.closest("li")
                      ?.querySelector<HTMLElement>(".agent-priority-session") ??
                    null;
              }}
            >
              <Menu.Trigger
                render={
                  <IconButton
                    size="small"
                    className="agent-priority-action"
                    aria-label={`${s.snooze} · ${sessionName(session)}`}
                    title={s.snooze}
                    disabled={disabled}
                  >
                    <AlarmClock aria-hidden="true" />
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
                    render={<MenuSurface className="agent-launcher-menu" />}
                  >
                    <AgentSnoozeItems
                      onSnooze={(until) =>
                        inbox.snooze(session.id, until, s.sessionSnoozed)
                      }
                      onCustomSnooze={() => setSnoozeTarget(session)}
                    />
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          )}
          <button
            type="button"
            className="agent-priority-action agent-priority-settle"
            aria-label={`${action} · ${sessionName(session)}`}
            disabled={disabled}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              setRange({ section, ids, anchor: index, focus: index });
            }}
            onPointerMove={(event) => {
              const gesture = rangeRef.current;
              if (!gesture || gesture.cancelled) return;
              const row = document
                .elementFromPoint(event.clientX, event.clientY)
                ?.closest<HTMLElement>("[data-session-id]");
              const focus = gesture.ids.indexOf(row?.dataset.sessionId ?? "");
              if (focus >= 0 && focus !== gesture.focus)
                setRange({ ...gesture, focus });
            }}
            onPointerUp={() => {
              const gesture = rangeRef.current;
              setRange(null);
              if (gesture && !gesture.cancelled)
                applySectionAction(section, rangeIds(gesture));
            }}
            onPointerCancel={() => setRange(null)}
            onClick={(event) => {
              // A pointer acts on release; only a keyboard click has no detail.
              if (event.detail > 0) return;
              applySectionAction(section, [session.id]);
            }}
          >
            {section === "settled" ? (
              <RotateCcw size={12} aria-hidden="true" />
            ) : section === "snoozed" ? (
              <AlarmClockOff size={12} aria-hidden="true" />
            ) : (
              <Check size={12} aria-hidden="true" />
            )}
            {action}
          </button>
          {pill === "woke" ? (
            // Like T3 Code, the woken mark lasts until the session is seen, or dismissed here.
            <button
              type="button"
              className="agent-priority-reason agent-priority-woke"
              data-pill={pill}
              aria-label={s.dismissWoke}
              title={s.dismissWoke}
              onClick={() => inbox.see([session.id])}
            >
              {pin}
              <AlarmClock size={11} aria-hidden="true" />
              {s.statusPills.woke}
            </button>
          ) : pill ? (
            <span
              className="agent-priority-reason"
              data-pill={pill}
              aria-hidden="true"
            >
              {pin}
              {pill === "working" ? (
                <LoaderCircle
                  size={11}
                  className="app-loading-spinner"
                  aria-hidden="true"
                />
              ) : (
                <span
                  className={`agent-status-dot is-${pill === "failed" ? "failed" : pill === "done" ? "unread" : "awaiting"}`}
                  aria-hidden="true"
                />
              )}
              {startingSessionId === session.id
                ? s.startingShort
                : // With its duration, the spinner says working; the screen-reader label keeps the word.
                  pill === "working" && turnStart !== undefined
                  ? null
                  : s.statusPills[pill]}
              {pill === "working" && turnStart !== undefined ? (
                <WorkingDuration since={turnStart} />
              ) : null}
            </span>
          ) : (
            <span
              className="agent-priority-reason agent-priority-age"
              aria-hidden="true"
            >
              {pin}
              {snoozeLeft !== undefined ? (
                <>
                  <AlarmClock size={11} aria-hidden="true" />
                  {snoozeLeft
                    ? s.shortSpan(snoozeLeft.count, snoozeLeft.unit)
                    : "∞"}
                </>
              ) : age ? (
                s.shortSpan(age.count, age.unit)
              ) : (
                s.justNow
              )}
            </span>
          )}
        </>
      );
      return (
        <li
          key={session.id}
          data-session-id={session.id}
          data-range={inRange || undefined}
          data-drop-before={
            (dropTarget?.section === section &&
              dropTarget.beforeId === session.id) ||
            undefined
          }
        >
          <RowContextMenu
            className={`agent-priority-row${slim ? " is-slim" : ""}`}
            disabled={disabled}
            returnFocusRef={returnFocusRef}
            actions={() => (
              <>
                <AgentInboxActions
                  settled={section === "settled"}
                  snoozed={section === "snoozed"}
                  autoSettleNever={record?.autoSettle === "never"}
                  onSettle={() =>
                    inbox.settle([session.id], s.sessionsSettled(1))
                  }
                  onUnsettle={() => inbox.unsettle([session.id])}
                  onSnooze={(until) =>
                    inbox.snooze(session.id, until, s.sessionSnoozed)
                  }
                  onCustomSnooze={() => setSnoozeTarget(session)}
                  onWake={() => inbox.wake([session.id])}
                  onAutoSettleChange={(never) =>
                    inbox.setAutoSettle(session.id, never)
                  }
                />
                {sessionActions(session)}
                {checkoutActions(session.projectId, task)}
              </>
            )}
          >
            <button
              type="button"
              className="agent-priority-session"
              // Card spans let hover through, so the button carries the group worktree's repositories.
              title={[agentProviderLabel(session.executable), taskRepositories]
                .filter(Boolean)
                .join(" · ")}
              aria-current={activeSessionId === session.id ? "page" : undefined}
              disabled={navigationDisabled}
              draggable={!navigationDisabled}
              onDragStart={(event) => {
                event.dataTransfer.setData(sessionDragType, session.id);
                event.dataTransfer.effectAllowed = "move";
                // The button only covers the card: drag the card it lies under.
                event.dataTransfer.setDragImage(
                  event.currentTarget.parentElement ?? event.currentTarget,
                  event.nativeEvent.offsetX,
                  event.nativeEvent.offsetY,
                );
                draggedRef.current = session.id;
                // Revealing the drop targets within dragstart would move the row and abort the drag.
                window.setTimeout(() => {
                  if (draggedRef.current === session.id) setDragged(session.id);
                });
              }}
              onDragEnd={() => {
                draggedRef.current = null;
                setDragged(null);
                setDropTarget(null);
              }}
              onClick={() => selectSession(session)}
            >
              <span className="sr-only">
                {[
                  sessionName(session),
                  projectName,
                  context,
                  branch,
                  startingSessionId === session.id
                    ? s.startingShort
                    : pill
                      ? s.statusPills[pill]
                      : statusLabel(session.id),
                  snoozeLeft === undefined
                    ? null
                    : snoozeLeft
                      ? s.shortSpan(snoozeLeft.count, snoozeLeft.unit)
                      : s.snoozePresets.indefinitely,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </button>
            {/* Like T3 Code, Snoozed and Settled rows take one slim line. */}
            {slim ? (
              <span className="agent-priority-slim">
                {projectIcon ? (
                  <span className="agent-priority-slim-icon" aria-hidden="true">
                    {projectIcon}
                  </span>
                ) : null}
                <span className="agent-priority-name" aria-hidden="true">
                  {sessionName(session)}
                </span>
                {corner}
              </span>
            ) : (
              <>
                {shownProject ? (
                  <span className="agent-priority-top">
                    <span className="agent-priority-project" aria-hidden="true">
                      {projectIcon}
                      <span>{projectName}</span>
                    </span>
                    {corner}
                  </span>
                ) : null}
                {/* Like T3 Code, a line left with only the agent icon or the time folds into the title line. */}
                <span className="agent-priority-title">
                  {shownProject ? null : projectIcon}
                  <span className="agent-priority-name" aria-hidden="true">
                    {sessionName(session)}
                  </span>
                  {shownProject ? null : corner}
                  {context || branch ? null : (
                    <AgentProviderIcon executable={session.executable} />
                  )}
                </span>
                {context || branch ? (
                  <span className="agent-priority-context" aria-hidden="true">
                    {context ? <span>{context}</span> : null}
                    {context && branch ? <span>·</span> : null}
                    {branch ? (
                      <span className="agent-priority-branch">
                        <GitBranch size={10} aria-hidden="true" />
                        <span>{branch}</span>
                      </span>
                    ) : null}
                    <AgentProviderIcon executable={session.executable} />
                  </span>
                ) : null}
              </>
            )}
          </RowContextMenu>
        </li>
      );
    };
  const toggleShelf = (id: PriorityShelf) => {
    const next = new Set(expandedShelves);
    if (!next.delete(id)) next.add(id);
    setExpandedShelves(next);
    writeExpandedPriorityShelves(next);
  };
  // After T3 Code: Pinned and Active are untitled until a drag; Snoozed and Settled are collapsible shelves.
  const sectionList = (id: PrioritySection, sessions: AgentSession[]) => {
    const shelf = id === "snoozed" || id === "settled";
    const droppable = dragged !== null && id !== "snoozed";
    if (sessions.length === 0 && id !== "settled" && !droppable) return null;
    const expanded = expandedShelves.has(id);
    // The open session stays listed beyond the settled page and in a collapsed shelf.
    const listed =
      id === "settled"
        ? sessions.filter(
            (session, index) =>
              index < settledShown || session.id === activeSessionId,
          )
        : sessions;
    const shown =
      !shelf || expanded
        ? listed
        : listed.filter((session) => session.id === activeSessionId);
    const hidden = sessions.length - listed.length;
    const ids = shown.map((session) => session.id);
    const label = s.prioritySections[id];
    return (
      <section
        key={id}
        aria-label={label}
        data-drop-target={
          (droppable && dropTarget?.section === id) || undefined
        }
        onDragOver={(event) => {
          if (!droppable || !event.dataTransfer.types.includes(sessionDragType))
            return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          // Only pins keep a manual order: elsewhere the drop position is irrelevant.
          const row =
            id === "pinned"
              ? (event.target as Element).closest<HTMLElement>(
                  "[data-session-id]",
                )
              : null;
          const index = ids.indexOf(row?.dataset.sessionId ?? "");
          const rect = row?.getBoundingClientRect();
          const beforeId =
            index < 0 || !rect
              ? null
              : event.clientY < rect.top + rect.height / 2
                ? ids[index]
                : (ids[index + 1] ?? null);
          if (dropTarget?.section !== id || dropTarget.beforeId !== beforeId)
            setDropTarget({ section: id, beforeId });
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setDropTarget(null);
        }}
        onDrop={(event) => {
          if (!droppable || !event.dataTransfer.types.includes(sessionDragType))
            return;
          event.preventDefault();
          const session = visibleSessions.find((item) => item.id === dragged);
          if (session)
            moveSession(
              session,
              id,
              dropTarget?.section === id ? dropTarget.beforeId : null,
            );
          draggedRef.current = null;
          setDragged(null);
          setDropTarget(null);
        }}
      >
        {shelf ? (
          <h3 className="agent-priority-shelf-heading">
            <button
              type="button"
              className="agent-priority-shelf-toggle"
              aria-expanded={expanded}
              onClick={() => toggleShelf(id)}
            >
              <ChevronRight size={12} aria-hidden="true" />
              <span>{label}</span>
              <span className="agent-priority-shelf-count">
                {sessions.length}
              </span>
            </button>
          </h3>
        ) : (
          <h3 className={dragged ? "agent-priority-heading" : "sr-only"}>
            {label}
          </h3>
        )}
        <ul className="agent-priority-sessions">
          {shown.map(prioritySession(id, ids))}
        </ul>
        {expanded && hidden > 0 ? (
          <button
            type="button"
            className="agent-priority-more"
            onClick={() =>
              setSettledShown((count) => count + SETTLED_PAGE_COUNT)
            }
          >
            {s.showMoreSettled(Math.min(hidden, SETTLED_PAGE_COUNT))}
          </button>
        ) : null}
      </section>
    );
  };
  const sessionCount =
    priority.pinned.length +
    priority.active.length +
    priority.snoozed.length +
    priority.settled.length;
  // While dragging, the empty Pinned and Active sections must stay as drop targets.
  const idle =
    dragged === null && priority.pinned.length + priority.active.length === 0;
  const projectList = (compact: boolean) => (
    <AgentProjectList
      compact={compact}
      scrollContainer={
        compact
          ? (list) =>
              list.closest<HTMLElement>(".agent-priority-shelves") ?? list
          : undefined
      }
      projects={projects}
      groups={groups}
      worktreeGroups={worktreeGroups}
      hasLoaded={hasLoaded}
      loading={loading}
      refreshing={refreshing}
      reorderDisabled={reorderDisabled || onlyWithAgents}
      sectionOrder={sectionOrder}
      renderProject={compact ? renderShelfProject : renderProject}
      renderGroup={compact ? renderShelfGroup : renderGroup}
      renderGroupEnd={compact ? renderShelfGroupEnd : undefined}
      onOpenGroupOverview={(group) => void openGroupOverview(group)}
      onCreateTask={createTask}
      onReorder={onReorderProjects}
      onSectionOrderChange={onSectionOrderChange}
      onEditGroup={(group) =>
        openForm({ kind: "group", group, fromMenu: true })
      }
      onCustomizeGroup={(group) => openAppearance("group", group.id)}
      onDeleteGroup={onDeleteGroup}
      onMoveProjectToGroup={onDropProjectInGroup}
    />
  );
  const projectsShelfOpen = expandedShelves.has("projects");
  const priorityList = (
    <div
      className="agent-priority-list"
      data-dragging={dragged !== null || undefined}
    >
      <div className="agent-priority-main">
        {idle ? (
          <div className="agent-priority-empty">
            <Inbox size={20} aria-hidden="true" />
            <p>{sessionCount === 0 ? s.priorityEmpty : s.priorityIdle}</p>
          </div>
        ) : (
          <>
            {sectionList("pinned", priority.pinned)}
            {sectionList("active", priority.active)}
          </>
        )}
      </div>
      <div className="agent-priority-shelves">
        {sessionCount > 0 ? (
          <>
            {sectionList("snoozed", priority.snoozed)}
            {sectionList("settled", priority.settled)}
          </>
        ) : null}
        <section
          className="agent-priority-projects"
          aria-label={s.projectsShelf}
        >
          <h3 className="agent-priority-shelf-heading">
            <button
              type="button"
              className="agent-priority-shelf-toggle"
              aria-expanded={projectsShelfOpen}
              onClick={() => toggleShelf("projects")}
            >
              <ChevronRight size={12} aria-hidden="true" />
              <span>{s.projectsShelf}</span>
              {scopeItem ? null : (
                <span className="agent-priority-shelf-count">
                  {railProjects.length}
                </span>
              )}
            </button>
            {scopeItem ? (
              <>
                <span className="agent-priority-scope">
                  <AgentProjectIcon
                    project={scopeItem}
                    size={13}
                    group={!!scopeGroup}
                  />
                  <span>{scopeItem.name}</span>
                </span>
                <IconButton
                  size="small"
                  aria-label={s.showAllProjects}
                  title={s.showAllProjects}
                  onClick={() => setInboxScope(null)}
                >
                  <X aria-hidden="true" />
                </IconButton>
                {projectsShelfOpen ? (
                  <span
                    className="agent-priority-separator"
                    aria-hidden="true"
                  />
                ) : null}
              </>
            ) : null}
            {projectsShelfOpen ? (
              <IconButton
                size="small"
                aria-label={collapseAllLabel}
                title={collapseAllLabel}
                disabled={disabled || loading}
                onClick={toggleCollapseAll}
              >
                {allProjectsCollapsed ? (
                  <ChevronsUpDown aria-hidden="true" />
                ) : (
                  <ChevronsDownUp aria-hidden="true" />
                )}
              </IconButton>
            ) : null}
          </h3>
          {projectsShelfOpen ? projectList(true) : null}
        </section>
      </div>
    </div>
  );
  const marked = visibleSessions.filter(
    (session) => attentionOf(session.id) !== null,
  );
  const priorityLabel =
    marked.length > 0
      ? `${s.priorityView} · ${s.toHandle} · ${marked.length}`
      : s.priorityView;
  const launchSections = agentRailLayout({
    projects: railProjects,
    groups: projectGroups,
    worktreeGroups,
    sectionOrder,
  }).railSections.filter((section) => section.projects.length > 0);
  const showPriorityList =
    priorityView && hasLoaded && orderedProjects.length > 0;
  return (
    <aside
      className={`agent-rail${embedded ? " agent-rail-embedded" : ""}`}
      data-launching={startingSessionId !== null || undefined}
      data-closing={closing || undefined}
      data-saving-favorite={savingFavorite || undefined}
      data-moving-project={movingProject || undefined}
      data-service-operating={serviceOperating || undefined}
      hidden={hidden}
      aria-label={s.projects}
    >
      <header className="agent-rail-header section-title">
        <h2>
          {showPriorityList ? s.priorityView : embedded ? s.projects : s.title}
        </h2>
        <div className="agent-rail-actions">
          <IconButton
            className="agent-priority-toggle"
            aria-label={priorityLabel}
            aria-pressed={priorityView}
            title={priorityLabel}
            selected={priorityView}
            onClick={() => setStatusGrouping(!priorityView)}
          >
            <Inbox aria-hidden="true" />
            {marked.length > 0 ? (
              <span
                className="agent-priority-mark"
                data-attention={
                  marked.some(
                    (session) => attentionOf(session.id) === "awaiting",
                  )
                    ? "awaiting"
                    : "unread"
                }
                aria-hidden="true"
              />
            ) : null}
          </IconButton>
          {hasLoaded && orderedProjects.length === 0 ? null : (
            <ProjectViewControls
              filterDisabled={loading || orderedProjects.length === 0}
              collapseDisabled={
                disabled || loading || orderedProjects.length === 0
              }
              allCollapsed={allProjectsCollapsed}
              statusGrouping={priorityView}
              onlyWithAgents={onlyWithAgents}
              onOnlyWithAgentsChange={onOnlyWithAgentsChange}
              hiddenDetails={hiddenDetails}
              onHiddenDetailsChange={(value) => {
                setHiddenDetails(value);
                writeHiddenRailDetails(value);
              }}
              onToggleCollapseAll={toggleCollapseAll}
            />
          )}
          <NewProjectMenu
            disabled={disabled || loading}
            hasProjects={launchSections.length > 0}
            onSession={() => setLauncherOpen(true)}
            returnFocusRef={returnFocusRef}
            triggerRef={addProjectRef}
            onOpen={() => openForm({ kind: "project", fromMenu: true })}
            onGroup={() => openForm({ kind: "group", fromMenu: true })}
            onClone={onClone}
          />
        </div>
      </header>
      {showPriorityList ? priorityList : projectList(false)}
      {onlyWithAgents && !loading ? (
        <footer className="agent-rail-filter-notice" role="status">
          <span>{s.hiddenProjects(hiddenProjectCount)}</span>
          <button
            type="button"
            className="agent-rail-filter-reset"
            onClick={() => onOnlyWithAgentsChange(false)}
          >
            {s.showAllProjects}
          </button>
        </footer>
      ) : null}
      {appearanceTarget && appearanceItem && !hidden ? (
        <AgentProjectAppearancePopover
          key={`${appearanceTarget.kind}:${appearanceTarget.id}`}
          project={appearanceItem}
          x={appearanceTarget.x}
          y={appearanceTarget.y}
          disabled={disabled}
          onSave={
            appearanceTarget.kind === "group"
              ? onSaveGroupAppearance
              : onSaveProjectAppearance
          }
          onClose={() => {
            setAppearanceTarget(null);
            returnFocusRef.current?.focus();
          }}
        />
      ) : null}
      {snoozeTarget && !hidden ? (
        <AgentSnoozeForm
          busy={false}
          returnFocusRef={returnFocusRef}
          onCancel={() => setSnoozeTarget(null)}
          onSnooze={(until) => {
            inbox.snooze(snoozeTarget.id, until, s.sessionSnoozed);
            setSnoozeTarget(null);
          }}
        />
      ) : null}
      {/* Portaled: the sidebar host is inert while hidden (Ctrl+B, Kanban), and the launcher also opens by shortcut. */}
      {launcherOpen && !hidden
        ? createPortal(
            <NewSessionDialog
              sections={launchSections}
              sessionDisabled={(project) =>
                disabled ||
                loading ||
                sessionLaunchBlocked(workspace, project.id)
              }
              groupSessionDisabled={(group) =>
                disabled || loading || groupSessionDisabled(group)
              }
              groupWorktreeDisabled={(group) =>
                disabled || loading || group.projectIds.length === 0
              }
              onGroupSession={(group, preset) =>
                void createGroupSession(group, preset)
              }
              onGroupWorktree={(group, preset) =>
                createTask(group, preset.executable)
              }
              onSession={(project, preset) =>
                void createSession(project, preset)
              }
              returnFocusRef={returnFocusRef}
              onClose={() => setLauncherOpen(false)}
            />,
            document.body,
          )
        : null}
    </aside>
  );
}

/** Like T3 Code's working duration; it ticks on its own so only the pill re-renders each second. */
function WorkingDuration({ since }: { since: number }) {
  const s = useAgentStrings();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="agent-priority-duration">
      {s.workingFor(Math.max(0, Math.floor((now - since) / 1000)))}
    </span>
  );
}
