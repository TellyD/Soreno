import {
  ArrowLeft,
  ArrowRight,
  BellDot,
  FileSearch,
  Folder,
  FolderDown,
  LoaderCircle,
  Plus,
  Server,
  TerminalSquare,
  TextSearch,
  Ticket,
  Unplug,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../../data/agentSessionsApi";
import * as gitApi from "../../data/projectGitApi";
import {
  agentEnvironmentKey,
  agentEnvironmentLabel,
  agentImagePasteSequence,
  agentPresets,
  agentProjectTargetKey,
  agentProviderOf,
  agentSessionActivity,
  agentSessionDisplayName,
  agentSessionTitle,
  closedAgentSessionIds,
  defaultAgentArgs,
  groupCollapseKey,
  groupOverviewProjectId,
  moveShownAgentItem,
  ompConversationExecutable,
  orderAgentItems,
  pinnedAgentItemsFirst,
  projectSectionIds,
  reconcileProjectSectionOrder,
  sameAgentMachine,
  sessionLaunchBlocked,
  sshProjectLinkTarget,
  type AgentEnvironment,
  type AgentProject,
  type AgentProjectWorktree,
  type AgentProvider,
  type AgentSession,
  type AgentSessionStatus,
  type AgentTask,
  type SshProjectLink,
  visibleAgentPresets,
} from "../../domain/agentSessions";
import { groupMentionRoots } from "../../domain/agentConversationMentions";
import type { NavigationResult } from "../../domain/navigationHistory";
import {
  nextAgentAttentionSession,
  type AgentSessionAttention,
} from "../../domain/agentAttention";
import { agentAutoSettles, agentSnoozed } from "../../domain/agentInbox";
import {
  agentLaunchProjects,
  agentsSpaceWorkspace,
  findWorktreeProject,
  projectIdsWithAgents,
  railWorktreeGroups,
  sshConnectionState,
  uniqueAgentSessionName,
  visibleAgentSessions,
  worktreeName,
} from "../../domain/agentWorkspaceView";
import {
  avatarColorFixes,
  nextProjectColor,
  resetProjectColor,
  type AvatarRail,
} from "../../domain/projectAvatar";
import { pruneRecentProjectFiles } from "../../domain/recentProjectFiles";
import type { ForgeKind } from "../../domain/forge";
import type { KanbanIssueSelection } from "../../domain/kanban";
import type { KanbanIssueAgentRequest } from "../../domain/kanbanAgent";
import { isMacOS, isModalOpen } from "../../domain/keyboard";
import type { GitMergeConflict } from "../../domain/mergeConflictAgent";
import {
  gitErrorCode,
  gitErrorMessage,
  type GitCloneRequest,
} from "../../domain/projectGit";
import {
  projectServiceKey,
  type ProjectService,
} from "../../domain/projectServices";
import { sameItems } from "../../domain/sameItems";
import {
  AgentServiceError,
  useAgentSessions,
} from "../../hooks/useAgentSessions";
import { useAgentAttention } from "../../hooks/useAgentAttention";
import { useAgentAutomations } from "../../hooks/useAgentAutomations";
import { automationsNeedingAttention } from "../../domain/automations";
import { useAgentTabReorder } from "../../hooks/useAgentTabReorder";
import { usePersistedValue } from "../../hooks/usePersistedValue";
import { KanbanControllerProvider } from "../../hooks/useKanbanController";
import { useRemoteSessionLabels } from "../../hooks/useRemoteSessionLabels";
import { useI18n } from "../../i18n";
import {
  notifyError,
  notifyWarning,
  useNotification,
} from "../../notifications";
import { useAppSettings } from "../../settings";
import { AutomationsBoard } from "../automations/AutomationsBoard";
import type { PaletteCommand } from "../CommandPalette";
import { KanbanBoard } from "../kanban/KanbanBoard";
import { KanbanIssuePanel } from "../kanban/KanbanIssuePanel";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { EmptyState } from "../ui/EmptyState";
import {
  AgentProjectForm,
  AgentProjectGroupForm,
  AgentSessionForm,
  AgentSnoozeForm,
  type AgentProjectGroup,
} from "./AgentForms";
import { GitCloneForm, type GitCloneRecovery } from "./GitCloneForm";
import { AgentProjectRail } from "./AgentProjectRail";
import { AgentInboxActions, AgentSessionActions } from "./AgentSessionActions";
import { AgentSessionTabs } from "./AgentSessionTabs";
import { AgentServiceTrustDialog } from "./AgentServiceTrustDialog";
import { SessionCreateRequestDialog } from "./SessionCreateRequestDialog";
import { AgentConversation } from "./AgentConversation";
import { AgentTerminal } from "./AgentTerminal";
import { MergeConflictDialog } from "./MergeConflictDialog";
import { MissingAgentNotice } from "./MissingAgentNotice";
import { GitPanel } from "./GitPanel";
import { GitWorktreeDialog } from "./GitWorktreeDialog";
import { ProjectGroupPanel, type ProjectGroupView } from "./ProjectGroupPanel";
import { ProjectServicesDock } from "./ProjectServicesDock";
import { ProjectServicesPanel } from "./ProjectServicesPanel";
import { ServiceQrDialog } from "./ServiceQrDialog";
import { TaskDialog, type TaskRequest } from "./TaskDialog";
import { TaskFinishDialog } from "./TaskFinishDialog";
import { openServiceUrl } from "./useServiceUrlOpener";
import { QuickOpenDialog } from "./QuickOpenDialog";
import {
  ProjectSearchDialog,
  type ProjectSearchState,
} from "./ProjectSearchDialog";
import type { ProjectFileOpenRequest } from "./ProjectExplorer";
import type { ProjectSearchRoot } from "../../domain/projectFiles";
import {
  AgentSshStatusControl,
  type SshTransition,
} from "./AgentSshStatusControl";
import { NewSessionMenu } from "./AgentWorkspaceMenus";
import { rememberSshConnection } from "./SshProjectFields";
import {
  confirmationDialogText,
  groupDeletionProjectIds,
  type Confirmation,
  type Deletion,
} from "./agentConfirmation";
import { useAgentStrings } from "./agentStrings";
import {
  formatOperationError,
  isSshRemoteStopFailure,
  LocalizedOperationError,
} from "./operationError";
import { useGitStrings } from "./gitStrings";
import { useQuickWorktree } from "./useQuickWorktree";
import { useAgentInbox } from "./useAgentInbox";
import { useAgentSessionLifecycle } from "./useAgentSessionLifecycle";
import { useProjectGroupMigration } from "./useProjectGroupMigration";
import { useLinkedAgentLaunch } from "./useLinkedAgentLaunch";
import { useRecoveryAgentLaunch } from "./useRecoveryAgentLaunch";
import {
  useTasksWithServices,
  useWorkspaceServices,
} from "./useWorkspaceServices";
import { useToolsPanelMode } from "./useToolsPanelMode";
import { useCloseTabShortcut } from "./useCloseTabShortcut";
import { useSessionShortcuts } from "./useSessionShortcuts";
import { writeStoredJson } from "../../data/localStoragePreference";
import {
  collapsedProjectsKey,
  projectOrderKey,
  pinnedTabsKey,
  projectSectionOrderKey,
  readAvatarColorsMigrated,
  readCollapsedProjects,
  readHideProjectsWithoutAgents,
  readKanbanSelected,
  readPinnedTabs,
  readProjectOrder,
  readProjectSectionOrder,
  readSelection,
  readTabOrder,
  readTerminalTitles,
  selectionKey,
  tabOrderKey,
  terminalTitlesKey,
  writeAvatarColorsMigrated,
  writeHideProjectsWithoutAgents,
  writeKanbanSelected,
} from "./agentWorkspaceStorage";
import { DesignSessionPanel } from "../design/DesignSessionPanel";
import { DesignWorkspace } from "../design/DesignWorkspace";
import "./AgentWorkspace.css";
import "./GitPanel.css";
import "./GitControls.css";
import "./AgentTerminalWorkspace.css";
import "./AgentForms.css";

export type AgentTransitionGuard = {
  prepare: () => Promise<boolean>;
  hasPendingWork: () => boolean;
  /** Release the launch lock if another close guard cancels or native close fails. */
  cancel?: () => void;
};
/** A board shown over the sessions: the Kanban, the automations or the Design whiteboard. */
export type AgentBoard = "kanban" | "automations" | "design";
export type AgentBoardRequest = {
  board: AgentBoard | null;
  id: number;
  issue?: KanbanIssueSelection;
};
/** Session of a clicked notification, selected once the workspace has loaded. */
export type AgentSessionRequest = { sessionId: string; id: number };
/** The project and session on screen; a null session is the project's welcome. */
export type AgentLocation = {
  projectId: string | null;
  sessionId: string | null;
};
/** A location to show again from the navigation history, once the workspace has loaded. */
export type AgentLocationRequest = AgentLocation & {
  id: number;
  onSettled: (result: NavigationResult) => void;
};
/** A `soreno://open` link, handled once the workspace has loaded. */
export type AgentProjectLinkRequest = { link: SshProjectLink; id: number };
// An issue agent waiting for the multi-repo task it starts in.
type IssueTask = {
  request: KanbanIssueAgentRequest;
  launch: (request: KanbanIssueAgentRequest) => Promise<void>;
  settle: (outcome: Promise<void>) => void;
};
type AgentWorkspaceProps = {
  gitPanelContainer?: HTMLElement | null;
  gitPanelExpanded?: boolean;
  gitPanelVisible?: boolean;
  hidden: boolean;
  boardRequest?: AgentBoardRequest;
  onGitPanelExpandedChange?: (expanded: boolean) => void;
  onGitPanelVisibleChange?: (visible: boolean) => void;
  onBoardChange?: (board: AgentBoard | null) => void;
  /** The location shown in the rail, once the workspace has loaded. */
  onLocationChange?: (location: AgentLocation) => void;
  // Whether the Kanban board has an issue open in the right panel.
  onBoardIssuePanelChange?: (open: boolean) => void;
  // That panel hidden by the panel shortcut, its issue staying open.
  boardIssuePanelHidden?: boolean;
  onBoardIssuePanelHiddenChange?: (hidden: boolean) => void;
  onProjectToolsAvailableChange?: (available: boolean) => void;
  /** Automations whose last run is unread or failed, for the activity bar. */
  onAutomationAttentionChange?: (count: number) => void;
  /** Brings the workspace on screen on `board`, for a notification or a shortcut. */
  onShowWorkspace?: (board: AgentBoard | null) => void;
  sidebarContainer?: HTMLElement | null;
  statusBarContainer?: HTMLElement | null;
  sessionRequest?: AgentSessionRequest;
  locationRequest?: AgentLocationRequest;
  projectLinkRequest?: AgentProjectLinkRequest;
  /** Register only for application close, not for vault changes. */
  registerTransitionGuard?: (guard: AgentTransitionGuard) => () => void;
  /** The workspace's command palette entries, read when the palette opens. */
  registerCommands?: (getCommands: () => PaletteCommand[]) => () => void;
};
type Form = (
  | {
      kind: "project";
      project?: AgentProject;
      environment?: AgentEnvironment;
      prefill?: { name: string; path: string; linkId: number };
    }
  | { kind: "clone" }
  | { kind: "group"; group?: AgentProjectGroup }
  | { kind: "session"; session: AgentSession }
  | { kind: "snooze"; session: AgentSession }
) & { fromMenu?: boolean };

export function AgentWorkspace({
  gitPanelContainer,
  gitPanelExpanded = false,
  gitPanelVisible = true,
  hidden,
  boardRequest,
  onGitPanelExpandedChange,
  onGitPanelVisibleChange,
  onBoardChange,
  onLocationChange,
  onBoardIssuePanelChange,
  boardIssuePanelHidden = false,
  onBoardIssuePanelHiddenChange,
  onProjectToolsAvailableChange,
  onAutomationAttentionChange,
  onShowWorkspace,
  sessionRequest,
  locationRequest,
  projectLinkRequest,
  sidebarContainer,
  statusBarContainer,
  registerTransitionGuard,
  registerCommands,
}: AgentWorkspaceProps) {
  const s = useAgentStrings();
  const { t } = useI18n();
  const { settings, loaded: settingsLoaded } = useAppSettings();
  const gitStrings = useGitStrings();
  const selectedProjectIdRef = useRef<string | null>(null);
  const {
    desktop,
    workspace: fullWorkspace,
    branches,
    branchError,
    branchRevision,
    worktrees,
    worktreeError,
    missingProjectIds,
    worktreesLoaded,
    worktreesComplete,
    hasLoaded,
    loading,
    loadError,
    busy,
    isBusy,
    error,
    pendingServiceKeys,
    statusError,
    setError,
    retry,
    refresh,
    execute: executeWorkspace,
    saveProjectAppearance,
    saveGroupAppearance,
    waitForProjectAppearance,
    hasPendingProjectAppearance,
    updateStatuses,
    startServices,
    stopServices,
    restartService,
    reattachServices,
    createTask: createTaskRecord,
    deleteTask: deleteTaskRecord,
    refreshBranches,
    observeBranch,
    rememberWorktreeProject,
    forgetWorktree,
  } = useAgentSessions(!hidden, selectedProjectIdRef);
  const workspace = useMemo(
    () => agentsSpaceWorkspace(fullWorkspace),
    [fullWorkspace],
  );
  const [selection, setSelection] = useState(readSelection);
  const [board, setBoard] = useState<AgentBoard | null>(() =>
    readKanbanSelected() ? "kanban" : null,
  );
  const kanbanSelected = board === "kanban";
  const boardSelected = board !== null;
  // Keeps the board's move queue alive across toggles without fetching Kanban before first use.
  const [kanbanOpened, setKanbanOpened] = useState(kanbanSelected);
  const [automationsOpened, setAutomationsOpened] = useState(false);
  // Read here, not in the lazily mounted board, so the activity bar count stays current from any view.
  const automationsVisible = !hidden && board === "automations";
  const automationState = useAgentAutomations(
    desktop,
    automationsVisible,
    workspace.projects
      .filter(
        (project) =>
          project.environment.kind === "ssh" &&
          !workspace.disconnectedProjectIds?.includes(project.id),
      )
      .map((project) => project.id),
  );
  const automationAttention = automationsNeedingAttention(
    automationState.automations,
  );
  const [designOpened, setDesignOpened] = useState(false);
  const [designSessionRequest, setDesignSessionRequest] =
    useState<AgentSessionRequest>();
  const [designSessionId, setDesignSessionId] = useState<string | null>(null);
  const [kanbanIssueRequest, setKanbanIssueRequest] = useState<{
    issue: KanbanIssueSelection;
  }>();
  const [projectOrder, setProjectOrder] = useState(readProjectOrder);
  const [projectSectionOrder, setProjectSectionOrder] = useState(
    readProjectSectionOrder,
  );
  const [pendingGroupMove, setPendingGroupMove] = useState<{
    projectId: string;
    groupId: string | null;
  } | null>(null);
  const [tabOrder, setTabOrder] = useState(readTabOrder);
  const [pinnedSessionIds, setPinnedSessionIds] = useState(readPinnedTabs);
  const lastSessionByProject = useRef<Record<string, string>>(
    selection.projectId && selection.sessionId
      ? { [selection.projectId]: selection.sessionId }
      : {},
  );
  const [collapsed, setCollapsed] = useState(readCollapsedProjects);
  const [hideProjectsWithoutAgents, setHideProjectsWithoutAgents] = useState(
    readHideProjectsWithoutAgents,
  );
  const updateHideProjectsWithoutAgents = (value: boolean) => {
    setHideProjectsWithoutAgents(value);
    writeHideProjectsWithoutAgents(value);
  };
  const returnFocusRef = useRef<HTMLElement>(null);
  const addProjectRef = useRef<HTMLButtonElement>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const addSessionRef = useRef<HTMLButtonElement>(null);
  const sshControlRef = useRef<HTMLButtonElement>(null);
  const sessionTabRefs = useRef(new Map<string, HTMLButtonElement>());
  const overviewViews = useRef(new Map<string, ProjectGroupView>());
  const [form, setForm] = useState<Form | null>(null);
  const [cloneRecovery, setCloneRecovery] = useState<GitCloneRecovery | null>(
    null,
  );
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [taskDialog, setTaskDialog] = useState<{
    groupId: string;
    failed: boolean;
    issue?: IssueTask;
    executable?: string;
  } | null>(null);
  // Held as a value: the dialog stays open on its result once the task is deleted.
  const [finishingTask, setFinishingTask] = useState<AgentTask | null>(null);
  // A created task whose issue agent starts once the workspace lists its project.
  const [issueTaskLaunch, setIssueTaskLaunch] = useState<{
    issue: IssueTask;
    projectId: string;
    request: TaskRequest;
  } | null>(null);
  // Task projects whose services start once each is selected and its manifests are read.
  const [pendingTaskServices, setPendingTaskServices] = useState<
    ReadonlySet<string>
  >(new Set());
  const queueTaskServices = (projectId: string) =>
    setPendingTaskServices((current) => new Set(current).add(projectId));
  const [serviceQr, setServiceQr] = useState<{
    label: string;
    context?: string;
    url: string;
  } | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState<{
    selectionQuery: string | null;
  } | null>(null);
  const [lastProjectSearch, setLastProjectSearch] =
    useState<ProjectSearchState>({
      query: "",
      options: { caseSensitive: false, wholeWord: false, regex: false },
    });
  const [openFileRequest, setOpenFileRequest] =
    useState<ProjectFileOpenRequest | null>(null);
  const openFileRequestId = useRef(0);
  const [closeChecking, setCloseChecking] = useState(false);
  const closing = useRef(false);
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const [terminalTitles, setTerminalTitles] =
    useState<Record<string, string>>(readTerminalTitles);
  const forgetTerminalTitles = (ids: readonly string[]) =>
    setTerminalTitles((current) => {
      const next = { ...current };
      ids.forEach((id) => delete next[id]);
      return next;
    });
  const finishRunning = useRef(false);
  const [focusRequest, setFocusRequest] = useState(0);
  // One-shot: child effects consume it before this reset, so reopening keeps focus on the agent.
  const [serviceFocusRequest, setServiceFocusRequest] = useState<number | null>(
    null,
  );
  useEffect(() => {
    if (serviceFocusRequest !== null) setServiceFocusRequest(null);
  }, [serviceFocusRequest]);
  const [navigationFocusRequest, setNavigationFocusRequest] = useState(0);
  const consumedNavigationFocusRequest = useRef(0);
  const [launchFailed, setLaunchFailed] = useState<string | null>(null);
  const [failedConnectProjectId, setFailedConnectProjectId] = useState<
    string | null
  >(null);
  const [failedDeletion, setFailedDeletion] = useState<Deletion | null>(null);
  const [failedMerge, setFailedMerge] = useState<{
    error: Error;
    conflict: GitMergeConflict;
  } | null>(null);
  const [sshTransition, setSshTransition] = useState<SshTransition | null>(
    null,
  );
  const sshTransitionRef = useRef<SshTransition | null>(null);
  const [sshForwardBusy, setSshForwardBusy] = useState(false);
  const sshForwardBusyRef = useRef(false);
  const handleSshForwardBusyChange = useCallback((value: boolean) => {
    sshForwardBusyRef.current = value;
    setSshForwardBusy(value);
  }, []);
  const [startingSessionId, setStartingSessionId] = useState<string | null>(
    null,
  );
  const [hiddenSessionIds, setHiddenSessionIds] = useState<Set<string>>(
    () => new Set(),
  );
  // Masks a deleted issue's link until a reload drops it: the reload can be skipped or stale.
  const [deletedIssueIds, setDeletedIssueIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [closingSessionId, setClosingSessionId] = useState<string | null>(null);
  const [savingFavorite, setSavingFavorite] = useState(false);
  const [mountedSessions, setMountedSessions] = useState<Set<string>>(
    () => new Set(),
  );
  const projectNavigationGuards = useRef(new Set<AgentTransitionGuard>());
  const registerProjectNavigationGuard = useCallback(
    (guard: AgentTransitionGuard) => {
      projectNavigationGuards.current.add(guard);
      return () => {
        projectNavigationGuards.current.delete(guard);
      };
    },
    [],
  );
  const current = useRef({ workspace, loading });
  current.current = { workspace, loading };
  async function execute<T>(work: () => Promise<T>) {
    setFailedConnectProjectId(null);
    setLaunchFailed(null);
    setFailedDeletion(null);
    return executeWorkspace(work);
  }
  // The agent last selected or started: the merge conflict dialog preselects it.
  const lastAgent = useRef<AgentProvider | null>(null);
  const { start, launch, waitForExit, stopProjectSessions } =
    useAgentSessionLifecycle({
      current,
      closing,
      lastAgent,
      isBusy,
      execute,
      fullWorkspace,
      updateStatuses,
      bumpRevision,
      setStartingSessionId,
      setFocusRequest,
      setLaunchFailed,
    });
  const updateTerminalTitle = useCallback((id: string, title: string) => {
    const { sessions, projects } = current.current.workspace;
    const session = sessions.find((session) => session.id === id);
    if (!session) return;
    const name = agentSessionTitle(
      title,
      session.executable,
      projects.find((project) => project.id === session.projectId)?.path ?? "",
    );
    if (name !== null)
      setTerminalTitles((current) =>
        current[id] === name ? current : { ...current, [id]: name },
      );
  }, []);
  const navigationDisabled =
    loading ||
    closeChecking ||
    sshTransition !== null ||
    sshForwardBusy ||
    (busy && closingSessionId === null);
  const projectsLoading = !hidden && !hasLoaded && loading;
  const projectsRefreshing = hasLoaded && (loading || !worktreesLoaded);
  const projectToolsAvailable = !hasLoaded || workspace.projects.length > 0;
  const groupProjectIds = new Set(
    (workspace.groups ?? []).map(groupOverviewProjectId),
  );
  const tasks = workspace.tasks ?? [];
  // Task folders are reached through their group's rows, never as projects of their own.
  const taskProjectIds = new Set(tasks.map((task) => task.projectId));
  const projectGroups: AgentProjectGroup[] = (workspace.groups ?? []).map(
    (group) => {
      const projectIds = pendingGroupMove
        ? group.projectIds.filter((id) => id !== pendingGroupMove.projectId)
        : group.projectIds;
      if (pendingGroupMove?.groupId === group.id)
        projectIds.push(pendingGroupMove.projectId);
      return {
        ...group,
        projectIds,
        collapsed: collapsed.has(groupCollapseKey(group.id)),
      };
    },
  );
  const orderedProjects = orderAgentItems(workspace.projects, projectOrder);
  const listedProjects = orderedProjects.filter(
    (project) =>
      !groupProjectIds.has(project.id) && !taskProjectIds.has(project.id),
  );
  const taskGroup = taskDialog
    ? projectGroups.find((group) => group.id === taskDialog.groupId)
    : undefined;
  const kanbanGroupOverviewProjects = (workspace.groups ?? []).flatMap(
    (group) => {
      const first = workspace.projects.find(
        (item) => item.id === group.projectIds[0],
      );
      // An unopened overview borrows its first member's machine, as its folder will; prepared once an issue uses it.
      const project = group.groupProjectId
        ? workspace.projects.find((item) => item.id === group.groupProjectId)
        : first && {
            ...first,
            id: groupOverviewProjectId(group),
            name: group.name,
          };
      return project && !missingProjectIds.includes(project.id)
        ? [
            {
              ...project,
              color: group.color,
              icon: group.icon,
              iconDataUrl: group.iconDataUrl,
            },
          ]
        : [];
    },
  );
  // Automations and Design need a persisted overview; only Kanban prepares an unopened one.
  const groupOverviewProjects = kanbanGroupOverviewProjects.filter((project) =>
    workspace.projects.some((item) => item.id === project.id),
  );
  const worktreeGroups = railWorktreeGroups(worktrees, orderedProjects, tasks);
  const groupByProjectId = new Map(
    worktreeGroups.flatMap((group) =>
      group.projectIds.map((id) => [id, group] as const),
    ),
  );
  const { startIssueAgent, startDesignAgent, startRequestedAgent } =
    useLinkedAgentLaunch({
      closing,
      current,
      missingProjectIds,
      orderedProjects,
      groupByProjectId,
      branches,
      execute,
      start,
      selectSession,
      rememberWorktreeProject,
      refreshBranches,
    });
  const kanbanIssueSessions = useMemo(
    () =>
      (workspace.kanbanIssueSessions ?? []).filter(
        (link) => !deletedIssueIds.has(link.issueId),
      ),
    [workspace.kanbanIssueSessions, deletedIssueIds],
  );
  const closedSessionIds = useMemo(
    () =>
      closedAgentSessionIds(
        workspace.closedSessionIds ?? [],
        workspace.sessions,
        kanbanIssueSessions,
        workspace.automationSessionIds ?? [],
      ),
    [
      workspace.closedSessionIds,
      workspace.sessions,
      kanbanIssueSessions,
      workspace.automationSessionIds,
    ],
  );
  const projectsWithAgents = projectIdsWithAgents(
    workspace.sessions,
    closedSessionIds,
    worktreeGroups,
  );
  const filteredProjects = hideProjectsWithoutAgents
    ? listedProjects.filter((project) => projectsWithAgents.has(project.id))
    : listedProjects;
  const filteredProjectIds = new Set(
    filteredProjects.map((project) => project.id),
  );
  const filteredProjectGroups = hideProjectsWithoutAgents
    ? projectGroups.filter(
        (group) =>
          (!!group.groupProjectId &&
            projectsWithAgents.has(group.groupProjectId)) ||
          tasks.some(
            (task) =>
              task.groupId === group.id &&
              projectsWithAgents.has(task.projectId),
          ) ||
          group.projectIds.some((id) => filteredProjectIds.has(id)),
      )
    : projectGroups;
  const railProjects = listedProjects.filter((project) => {
    const group = groupByProjectId.get(project.id);
    return !group || group.repositoryProjectId === project.id;
  });
  // With initials off, new projects and groups stay uncolored as before.
  const newProjectColor = (
    groupId: string | null,
    rail: AvatarRail = { groups: projectGroups, projects: railProjects },
  ) =>
    settings.projectInitialIconsEnabled
      ? nextProjectColor(rail, groupId)
      : undefined;
  // A reset takes a free color like a new row; the id hash could match a neighbor.
  // shortcut: two resets queued before the first save lands read the same rail and can pick one color; reserve pending picks if users report it.
  const resetColor = (id: string) =>
    settings.projectInitialIconsEnabled
      ? resetProjectColor({ groups: projectGroups, projects: railProjects }, id)
      : null;
  const derivedProjectSectionIds = projectSectionIds(
    railProjects,
    projectGroups,
  );
  const reconciledProjectSectionOrder = reconcileProjectSectionOrder(
    projectSectionOrder,
    derivedProjectSectionIds,
  );
  const derivedProjectSectionOrderKey = JSON.stringify(
    derivedProjectSectionIds,
  );
  const hiddenProjectCount = railProjects.filter(
    (project) => !filteredProjectIds.has(project.id),
  ).length;
  const visibleSessions = visibleAgentSessions({
    projects: orderedProjects,
    sessions: workspace.sessions,
    tabOrder,
    pinnedIds: pinnedSessionIds,
    hiddenIds: hiddenSessionIds,
    closedIds: closedSessionIds,
  });
  const selectedSession = visibleSessions.find(
    (session) => session.id === selection.sessionId,
  );
  // Every explicit selection, even of the tab already shown, makes its agent the last used.
  useEffect(() => {
    const provider =
      selectedSession && agentProviderOf(selectedSession.executable);
    if (provider) lastAgent.current = provider;
  }, [selection, selectedSession?.executable]);
  const selectedProject =
    orderedProjects.find(
      (project) =>
        project.id === (selectedSession?.projectId ?? selection.projectId),
    ) ?? railProjects[0];
  selectedProjectIdRef.current = selectedProject?.id ?? null;
  const selectedProjectGroup = selectedProject
    ? projectGroups.find((group) => group.groupProjectId === selectedProject.id)
    : undefined;
  const selectedTask = selectedProject
    ? tasks.find((task) => task.projectId === selectedProject.id)
    : undefined;
  // Overview and task folders only hold their members: project tools act on the members themselves.
  const selectedOverview = selectedProjectGroup
    ? {
        key: selectedProjectGroup.id,
        name: selectedProjectGroup.name,
        projectId: selectedProjectGroup.groupProjectId,
        memberIds: selectedProjectGroup.projectIds,
      }
    : selectedTask
      ? {
          key: `task:${selectedTask.id}`,
          name: selectedTask.branch,
          projectId: selectedTask.projectId,
          memberIds: selectedTask.members.map(
            (member) => member.worktreeProjectId,
          ),
        }
      : undefined;
  const selectedProjectDisconnected =
    !!selectedProject &&
    (workspace.disconnectedProjectIds ?? []).includes(selectedProject.id);
  const selectedProjectDormant =
    !!selectedProject &&
    (workspace.dormantProjectIds ?? []).includes(selectedProject.id);
  const searchRoots: ProjectSearchRoot[] = selectedOverview
    ? orderedProjects
        .filter(
          (project) =>
            selectedOverview.memberIds.includes(project.id) &&
            !(workspace.disconnectedProjectIds ?? []).includes(project.id),
        )
        .map((project) => ({ projectId: project.id, label: project.name }))
    : selectedProject
      ? [{ projectId: selectedProject.id, label: "" }]
      : [];
  const selectedProjectLaunchBlocked =
    selectedProjectDisconnected && !selectedProjectDormant;
  const railSelectedProjectId = boardSelected ? undefined : selectedProject?.id;
  function openProjectSearch() {
    const selection = window.getSelection()?.toString() ?? "";
    setProjectSearch({
      selectionQuery:
        selection && selection.length <= 200 && !/[\r\n]/.test(selection)
          ? selection
          : null,
    });
  }

  useEffect(() => {
    if (
      hidden ||
      boardSelected ||
      !selectedProject ||
      selectedProjectDisconnected
    ) {
      setQuickOpen(false);
      setProjectSearch(null);
      return;
    }

    function handleShortcut(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.altKey ||
        (!event.ctrlKey && !event.metaKey) ||
        isModalOpen()
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "p" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        setQuickOpen(true);
      } else if (key === "f" && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        openProjectSearch();
      }
    }

    document.addEventListener("keydown", handleShortcut, true);
    return () => document.removeEventListener("keydown", handleShortcut, true);
  }, [hidden, boardSelected, selectedProject?.id, selectedProjectDisconnected]);

  const tasksWithServices = useTasksWithServices(workspace, orderedProjects);
  const services = useWorkspaceServices({
    selectedProject,
    workspace,
    worktreeGroups,
    orderedProjects,
    closedSessionIds,
    hidden,
    boardSelected,
    busy,
    isBusy,
    startServices,
    restartService,
    reattachServices,
    bumpRevision,
    setFailedConnectProjectId,
    setLaunchFailed,
    setFocusRequest,
  });
  useEffect(() => {
    const projectId = selectedProject?.id;
    if (
      !projectId ||
      !pendingTaskServices.has(projectId) ||
      busy ||
      services.loading
    )
      return;
    // shortcut: a manifest read that fails here drops the queued start, so a later Retry loads the services without starting them; keep the request until a start is handled if users hit it.
    setPendingTaskServices((current) => {
      const next = new Set(current);
      next.delete(projectId);
      return next;
    });
    const source = services.sources.find(
      (item) => item.project.id === projectId,
    );
    if (source)
      services.requestStart({
        kind: "start",
        projectId: source.project.id,
        services: source.services.filter(
          (service) =>
            source.launchableServiceIds.has(service.id) &&
            !source.sessions.some(
              (session) =>
                session.serviceId === service.id &&
                statusById.get(session.id)?.state === "running",
            ),
        ),
      });
  });
  // shortcut: if the reload after creating an issue task fails, the launch waits for the next workspace refresh; trigger a refresh here if users report a stuck start.
  useEffect(() => {
    if (
      !issueTaskLaunch ||
      !workspace.projects.some(
        (project) => project.id === issueTaskLaunch.projectId,
      )
    )
      return;
    setIssueTaskLaunch(null);
    const { issue, projectId, request } = issueTaskLaunch;
    const started = issue.launch({
      ...issue.request,
      projectId,
      executable: request.preset.executable,
      presetName: request.preset.name,
      worktree: false,
      task: false,
    });
    issue.settle(started);
    void started.then(
      // shortcut: services start once the task project is selected, so a start that leaves Kanban on screen defers them until the user opens it; start them unselected if users expect them right away.
      () => request.startServices && queueTaskServices(projectId),
      // The issue panel reports the failure.
      () => {},
    );
  });
  const disabled =
    busy ||
    loading ||
    closeChecking ||
    services.trustPending ||
    sshTransition !== null ||
    sshForwardBusy;
  const selectedProjectAllSessions = selectedProject
    ? workspace.sessions.filter(
        (session) =>
          session.projectId === selectedProject.id &&
          !closedSessionIds.has(session.id),
      )
    : [];
  const favoriteSessions = selectedProject
    ? workspace.sessions.filter(
        (session) =>
          session.favorite && session.projectId === selectedProject.id,
      )
    : [];
  const selectedStatus = workspace.statuses.find(
    (status) => status.sessionId === selectedSession?.id,
  );
  const failedLaunchSession = launchFailed
    ? fullWorkspace.sessions.find((session) => session.id === launchFailed)
    : undefined;
  const quickWorktree = useQuickWorktree({
    hidden,
    isBlocked: () => closing.current || isBusy(),
    connectivity: workspace,
    execute,
    onCreated: (created, worktree, sourceProjectId) =>
      openWorktree(
        created,
        worktree,
        groupByProjectId.get(sourceProjectId)?.repositoryProjectId ??
          sourceProjectId,
      ),
  });
  const projectReorderDisabled =
    disabled || hidden || !!form || !!confirmation || !!quickWorktree.draft;
  const statusById = useMemo(() => {
    const byId = new Map<string, AgentSessionStatus>();
    for (const status of workspace.statuses)
      if (!byId.has(status.sessionId)) byId.set(status.sessionId, status);
    return byId;
  }, [workspace.statuses]);
  const statusOf = (id: string) => statusById.get(id);
  function sessionNotice(session: AgentSession) {
    if (statusOf(session.id)?.missingExecutable)
      return (
        <MissingAgentNotice
          session={session}
          environment={
            workspace.projects.find(
              (project) => project.id === session.projectId,
            )?.environment
          }
          disabled={disabled}
          onRetry={() => void performAction({ kind: "restart", session })}
        />
      );
    if (
      sessionLaunchBlocked(workspace, session.projectId) &&
      statusOf(session.id)?.state !== "running"
    )
      return (
        <EmptyState
          actions={connectButton(session.projectId)}
          description={s.projectDisconnectedBody}
          fill
          icon={<Unplug />}
          title={s.projectDisconnectedTitle}
        />
      );
    const status = statusOf(session.id);
    if (
      status?.detached &&
      status.state === "exited" &&
      status.exitCode !== null &&
      startingSessionId !== session.id
    )
      return (
        <EmptyState
          actions={
            <Button
              variant="primary"
              disabled={disabled}
              onClick={() => void launch(session)}
            >
              {s.relaunchSession}
            </Button>
          }
          description={s.sessionEndedAwayBody}
          fill
          icon={<TerminalSquare />}
          title={s.sessionEndedAway(status.exitCode)}
        />
      );
    // OMP conversations render their own start prompt.
    if (
      session.kind !== "conversation" &&
      (statusOf(session.id)?.state ?? "idle") === "idle" &&
      startingSessionId !== session.id
    )
      return (
        <EmptyState
          actions={
            <Button
              variant="primary"
              disabled={disabled}
              onClick={() => void launch(session)}
            >
              {statusOf(session.id)?.resume === "linked"
                ? s.resumeSession
                : s.startSession}
            </Button>
          }
          fill
          icon={<TerminalSquare />}
          title={s.sessionIdle}
        />
      );
    return undefined;
  }
  const terminalSessionIds = new Set([
    selectedSession?.id,
    ...workspace.sessions
      .filter(
        (session) =>
          session.kind !== "service" &&
          (mountedSessions.has(session.id) ||
            statusOf(session.id)?.state === "running"),
      )
      .map((session) => session.id),
  ]);
  const terminalSessions = workspace.sessions.filter(
    (session) =>
      session.kind !== "service" && terminalSessionIds.has(session.id),
  );
  const isWorking = (id: string) =>
    agentSessionActivity(statusOf(id)) === "working";
  // An expanded Git panel covers the terminals while leaving them mounted.
  const displayedSessionId = hidden
    ? undefined
    : board === "design"
      ? designSessionId
      : boardSelected || (gitPanelVisible && gitPanelExpanded)
        ? undefined
        : selectedSession?.id;
  const displayedSessionIds = new Set(
    displayedSessionId ? [displayedSessionId] : [],
  );
  const automaticSessionName = (id: string) =>
    statusOf(id)?.conversation?.name || terminalTitles[id];
  const sessionName = (session: AgentSession) =>
    agentSessionDisplayName(
      session,
      automaticSessionName(session.id),
      kanbanIssueSessions.find((link) => link.sessionId === session.id),
    );
  // OMP signs messages with its own title, unaware of a name given in Soreno.
  // shortcut: a title OMP changed since, or shared by several sessions, stays as received, and an OMP session outside Soreno with the very same title takes the Soreno session's name; match by session once OMP sends its id.
  const peerName = (title: string, receiverId: string) => {
    const matches = fullWorkspace.sessions.filter((session) => {
      if (automaticSessionName(session.id) !== title) return false;
      if (session.id === receiverId) return false;
      const provider = agentProviderOf(session.executable);
      return provider === "omp" || provider === ompConversationExecutable;
    });
    return matches.length === 1 ? sessionName(matches[0]) : title;
  };
  // Design sessions notify too, without marks: their tabs live in the Design board only.
  const attentionSessions = useMemo(
    () =>
      fullWorkspace.sessions.filter(
        (session) =>
          !closedSessionIds.has(session.id) &&
          !hiddenSessionIds.has(session.id),
      ),
    [closedSessionIds, hiddenSessionIds, fullWorkspace.sessions],
  );
  const attentionSession = (sessionId: string) =>
    attentionSessions.find((session) => session.id === sessionId);
  function showAttentionSession(sessionId: string) {
    const session = attentionSession(sessionId);
    if (!session) return;
    if (session.design) {
      setDesignSessionRequest((request) => ({
        sessionId,
        id: (request?.id ?? 0) + 1,
      }));
      // The shown workspace requests the board itself: selecting here too would run the guards twice.
      if (onShowWorkspace) onShowWorkspace("design");
      else void selectBoard("design");
      return;
    }
    onShowWorkspace?.(null);
    void selectSession(session).then((selected) => {
      if (selected && gitPanelExpanded) onGitPanelExpandedChange?.(false);
    });
  }
  const attention = useAgentAttention({
    desktop,
    sessions: attentionSessions,
    statuses: statusById,
    displayed: displayedSessionIds,
    // shortcut: read at delivery, so a message replaced within the 1 s batch is lost; queue it with
    // its event if notifications show a stale or generic text.
    describe: (sessionId) => {
      const session = attentionSession(sessionId);
      return session
        ? {
            name: sessionName(session),
            projectName:
              workspace.projects.find(
                (project) => project.id === session.projectId,
              )?.name ?? null,
            lastMessage: statusOf(sessionId)?.lastMessage ?? null,
            awaitingMessage: statusOf(sessionId)?.awaitingMessage ?? null,
            awaitingKind: statusOf(sessionId)?.awaitingKind ?? null,
            failureMessage: statusOf(sessionId)?.failureMessage ?? null,
          }
        : undefined;
    },
    strings: {
      awaiting: s.notificationAwaiting,
      awaitingKinds: {
        permission: s.notificationPermission,
        question: s.notificationQuestion,
        auth: s.notificationAuth,
      },
      finished: s.notificationFinished,
      turnFailed: s.notificationTurnFailed,
      several: s.notificationSeveral,
      failed: s.notificationFailed,
    },
  });
  const showNextAttentionSession = useRef(() => {});
  showNextAttentionSession.current = () => {
    const sessionId = nextAgentAttentionSession(attention, displayedSessionIds);
    if (sessionId) showAttentionSession(sessionId);
  };
  const showAdjacentSession = useRef<(step: 1 | -1) => boolean>(() => false);
  showAdjacentSession.current = (step) => {
    if (hidden || boardSelected) return false;
    const tabs = selectedProjectSessions;
    const index = tabs.findIndex((tab) => tab.id === selectedSession?.id);
    const next =
      tabs[index < 0 ? 0 : (index + step + tabs.length) % tabs.length];
    // Select without launching: cycling must not start every inactive agent it passes.
    if (next && next.id !== selectedSession?.id && !navigationDisabled)
      void selectSession(next);
    return true;
  };
  const launcherAvailable = () =>
    !hidden &&
    desktop &&
    !disabled &&
    !projectsLoading &&
    listedProjects.length > 0;
  const openLauncher = useRef<() => boolean>(() => false);
  openLauncher.current = () => {
    if (!launcherAvailable()) return false;
    // Back to whatever had focus (often the terminal), not a stale rail row.
    returnFocusRef.current = null;
    setLauncherOpen(true);
    return true;
  };
  const handledSessionRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!sessionRequest || !hasLoaded) return;
    if (handledSessionRequest.current === sessionRequest.id) return;
    handledSessionRequest.current = sessionRequest.id;
    showAttentionSession(sessionRequest.sessionId);
  }, [sessionRequest, hasLoaded]);
  async function showLocation({
    projectId,
    sessionId,
  }: AgentLocation): Promise<NavigationResult> {
    if (sessionId !== null) {
      const session = visibleSessions.find(
        (session) => session.id === sessionId,
      );
      if (!session) return "missing";
      if (!(await selectSession(session))) return "refused";
      if (gitPanelExpanded) onGitPanelExpandedChange?.(false);
      return "shown";
    }
    // No project: the empty home, which cannot disappear.
    // shortcut: once a project exists, the empty home falls back to the first project, so stepping back to it changes nothing visible; report it missing if users notice.
    if (
      projectId !== null &&
      !orderedProjects.some((project) => project.id === projectId)
    )
      return "missing";
    if (
      closing.current ||
      sshTransitionRef.current ||
      (isBusy() && closingSessionId === null) ||
      !(await prepareProjectNavigation(projectId)) ||
      sshTransitionRef.current ||
      (isBusy() && closingSessionId === null)
    )
      return "refused";
    showProject(projectId);
    return "shown";
  }
  const handledLocationRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!locationRequest || !hasLoaded) return;
    if (handledLocationRequest.current === locationRequest.id) return;
    handledLocationRequest.current = locationRequest.id;
    void showLocation(locationRequest).then(locationRequest.onSettled);
  }, [locationRequest, hasLoaded]);
  // shortcut: a link opened during a save or SSH transition is dropped (selection refused, or the form closed by that save); queue it until idle if users hit it.
  const handledProjectLinkRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!projectLinkRequest || !hasLoaded) return;
    if (handledProjectLinkRequest.current === projectLinkRequest.id) return;
    handledProjectLinkRequest.current = projectLinkRequest.id;
    const { link } = projectLinkRequest;
    const target = sshProjectLinkTarget(link, workspace.projects);
    if ("project" in target) void selectProject(target.project);
    else
      openForm({
        kind: "project",
        environment: target.environment,
        prefill: {
          name: link.name ?? "",
          path: link.path,
          linkId: projectLinkRequest.id,
        },
      });
  }, [projectLinkRequest, hasLoaded]);
  useSessionShortcuts({
    showAdjacentSession,
    showNextAttentionSession,
    openLauncher,
  });
  const attentionOf = (id: string): AgentSessionAttention | null =>
    agentSessionActivity(statusOf(id)) === "awaiting"
      ? "awaiting"
      : attention.unread.includes(id) && !isWorking(id)
        ? "unread"
        : null;
  const inboxSessions = useMemo(
    () => workspace.sessions.filter((session) => session.kind !== "service"),
    [workspace.sessions],
  );
  const inboxBlocked = (id: string) =>
    startingSessionId === id || isWorking(id) || attentionOf(id) !== null;
  async function deleteSettledSessions(ids: string[]) {
    if (closing.current || isBusy()) return;
    const deleted: string[] = [];
    // The workspace call alone: the open failure notices are not this run's.
    await executeWorkspace(async () => {
      const statuses = await api.listAgentStatuses();
      updateStatuses(statuses);
      let failure: unknown;
      for (const id of ids) {
        const status = statuses.find((status) => status.sessionId === id);
        const activity = agentSessionActivity(status);
        // Busy since the last poll: left for a later sweep.
        if (activity === "working" || activity === "awaiting") continue;
        try {
          if (status?.state === "running") {
            await api.stopAgentSession(id);
            await waitForExit(id);
          }
          await api.deleteAgentSession(id);
          deleted.push(id);
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
    });
    if (deleted.length > 0) forgetTerminalTitles(deleted);
  }
  const inbox = useAgentInbox({
    ready: desktop && hasLoaded,
    sessions: inboxSessions,
    statuses: statusById,
    // The same default as the session menu, so a choice is stored against what the user sees.
    autoSettleByDefault: settings.autoSettleSessions,
    autoSettleReady: settingsLoaded,
    autoSettleBlocked: inboxBlocked,
    pullRequestScope: (session) => {
      const branch = branches[session.projectId];
      // A detached checkout reads "HEAD @ <sha>": no pull request.
      return branch && !branch.startsWith("HEAD @ ")
        ? {
            projectId:
              groupByProjectId.get(session.projectId)?.repositoryProjectId ??
              session.projectId,
            branch,
          }
        : null;
    },
    undoLabel: s.undo,
    displayed: displayedSessionIds,
    // Before settings load, the default retention could delete sessions the user keeps longer.
    settledRetentionDays: settingsLoaded
      ? settings.settledSessionRetentionDays
      : 0,
    settledProtection: ({ id, favorite, projectId, executable }) => {
      if (favorite) return "favorite";
      if (pinnedSessionIds.has(id)) return "pinned";
      if (workspace.automationSessionIds?.includes(id)) return "automation";
      if (kanbanIssueSessions.some((link) => link.sessionId === id))
        return "issue";
      if (id === selectedSession?.id) return "selected";
      if (inboxBlocked(id)) return "busy";
      if (workspace.disconnectedProjectIds?.includes(projectId))
        return "disconnected";
      if (
        agentProviderOf(executable) === null &&
        statusOf(id)?.state === "running"
      )
        return "terminal";
      return null;
    },
    deleteSettled: (ids) => void deleteSettledSessions(ids),
  });
  const parkedInInbox = (id: string) => {
    const record = inbox.records[id];
    return !!record?.settledAt || agentSnoozed(record, inbox.now);
  };
  // The rail lists settled and snoozed sessions, pinned ones included: their tabs go, unless selected.
  const shownAsTab = (session: AgentSession) =>
    session.id === selectedSession?.id || !parkedInInbox(session.id);
  const projectTabs = (projectId: string) =>
    visibleSessions.filter(
      (session) => session.projectId === projectId && shownAsTab(session),
    );
  const selectedProjectSessions = selectedProject
    ? projectTabs(selectedProject.id)
    : [];
  const pinnedTabCount = selectedProjectSessions.filter((session) =>
    pinnedSessionIds.has(session.id),
  ).length;
  const tabReorder = useAgentTabReorder({
    ids: selectedProjectSessions.map((session) => session.id),
    projectId: selectedProject?.id,
    disabled: disabled || hidden || !!form || !!confirmation,
    onReorder: reorderSession,
    dropIndexBounds: (id) =>
      pinnedSessionIds.has(id)
        ? [0, pinnedTabCount - 1]
        : [pinnedTabCount, selectedProjectSessions.length - 1],
  });
  const selectedRecord = selectedSession && inbox.records[selectedSession.id];
  // Changes with each settle or snooze, so settling a snoozed session counts too.
  // shortcut: a snooze ending on an open settled session also changes the key and moves the selection; compare only newer settle or snooze dates if users hit it.
  const selectedParkedKey =
    selectedSession && parkedInInbox(selectedSession.id)
      ? `${selectedRecord?.settledAt}|${agentSnoozed(selectedRecord, inbox.now) ? selectedRecord?.snoozedUntil : ""}`
      : null;
  const lastSelectedParked = useRef<{ id?: string; key: string | null }>({
    key: null,
  });
  // Focus left on the rail, or dropped with a row that moved, stays put through a handoff, for the undo shortcut.
  const [suppressedFocus, setSuppressedFocus] = useState<{
    sessionId: string;
    request: number;
  } | null>(null);
  // Settling or snoozing the selected session hides its tab: its neighbor takes the selection, right first.
  useEffect(() => {
    const previous = lastSelectedParked.current;
    lastSelectedParked.current = {
      id: selectedSession?.id,
      key: selectedParkedKey,
    };
    if (
      !selectedSession ||
      previous.id !== selectedSession.id ||
      selectedParkedKey === null ||
      previous.key === selectedParkedKey
    )
      return;
    const index = selectedProjectSessions.indexOf(selectedSession);
    const next =
      selectedProjectSessions[index + 1] ?? selectedProjectSessions[index - 1];
    const { projectId } = selectedSession;
    if (next) lastSessionByProject.current[projectId] = next.id;
    else delete lastSessionByProject.current[projectId];
    const active = document.activeElement;
    if (next && (active === document.body || active?.closest(".agent-rail")))
      setSuppressedFocus({ sessionId: next.id, request: focusRequest });
    if (gitPanelContainer?.contains(active)) (active as HTMLElement).blur();
    setSelection({ projectId, sessionId: next?.id ?? null });
  }, [selectedSession?.id, selectedParkedKey]);
  const selectedFocusRequest =
    suppressedFocus?.sessionId === selectedSession?.id &&
    suppressedFocus?.request === focusRequest
      ? null
      : focusRequest;
  const statusLabel = (id: string) => {
    if (startingSessionId === id) return s.starting;
    if (isWorking(id)) return s.working;
    const mark = attentionOf(id);
    if (mark) return s[mark];
    const status = statusOf(id);
    return status?.state === "running"
      ? s.running
      : status?.state === "exited"
        ? s.stopped
        : s.ready;
  };
  const closeActiveTab = useRef<() => boolean>(() => false);
  closeActiveTab.current = () => {
    if (
      hidden ||
      boardSelected ||
      !selectedSession ||
      pinnedSessionIds.has(selectedSession.id) ||
      isModalOpen()
    )
      return false;
    // Unmounting a focused input fires no blur, and the issue title saves on blur.
    // shortcut: untested, as it needs the real issue panel under AgentWorkspace; cover it once the panel has a light harness.
    if (gitPanelContainer?.contains(document.activeElement))
      (document.activeElement as HTMLElement).blur();
    void performAction({ kind: "close", session: selectedSession });
    return true;
  };
  useCloseTabShortcut(closeActiveTab);
  const activeIssueLink = selectedSession
    ? kanbanIssueSessions.find((link) => link.sessionId === selectedSession.id)
    : undefined;
  // Agent sessions can show their issue, or link one; services and plain terminals cannot.
  const issuePanelSession =
    selectedSession &&
    (activeIssueLink ||
      (selectedSession.kind !== "service" &&
        agentProviderOf(selectedSession.executable) !== null))
      ? selectedSession
      : undefined;
  const {
    issueShown,
    designShown,
    activeDesignLink,
    issuePanelButtonRef,
    designPanelButtonRef,
    gitPanelButtonRef,
    toggleIssuePanel,
    issuePanelAvailable,
    toggleIssuePanelKeepingFocus,
    closeIssuePanel,
    showGitInsteadOfIssue,
    toggleDesignPanel,
    closeDesignPanel,
    showGitInsteadOfDesign,
    focusGitPanelButton,
  } = useToolsPanelMode({
    issuePanelSession,
    selectedSessionId: selectedSession?.id,
    designBoardSessions: fullWorkspace.designBoardSessions ?? [],
    hidden,
    boardSelected,
    projectToolsAvailable,
    gitPanelContainer,
    gitPanelVisible,
    gitPanelExpanded,
    onGitPanelVisibleChange,
    onGitPanelExpandedChange,
    onIssueOpen: () => setKanbanOpened(true),
  });
  // The last three linked Design panels shown stay mounted, hidden: coming back keeps their frames' documents, each a live iframe.
  const [keptDesignSessionIds, setKeptDesignSessionIds] = useState<
    readonly string[]
  >([]);
  const shownDesignSessionId =
    designShown && activeDesignLink ? issuePanelSession?.id : undefined;
  if (shownDesignSessionId && keptDesignSessionIds[0] !== shownDesignSessionId)
    setKeptDesignSessionIds(
      [
        shownDesignSessionId,
        ...keptDesignSessionIds.filter((id) => id !== shownDesignSessionId),
      ].slice(0, 3),
    );
  const designBoardIds = new Map(
    (fullWorkspace.designBoardSessions ?? []).map((link) => [
      link.sessionId,
      link.boardId,
    ]),
  );
  // Sorted by id: a moved iframe reloads, so mounted panels never change order.
  const designPanelSessions = workspace.sessions
    .filter(
      (session) =>
        (designShown && session.id === issuePanelSession?.id) ||
        (keptDesignSessionIds.includes(session.id) &&
          designBoardIds.has(session.id)),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const paletteCommands = useRef<() => PaletteCommand[]>(() => []);
  paletteCommands.current = () => {
    const tools = !hidden && !boardSelected;
    const searchProject = tools && !selectedProjectDisconnected;
    const launchProject =
      tools && !selectedProjectLaunchBlocked && !disabled
        ? selectedProject
        : undefined;
    const attentionId = nextAgentAttentionSession(
      attention,
      displayedSessionIds,
    );
    const closable =
      tools &&
      !disabled &&
      selectedSession &&
      !pinnedSessionIds.has(selectedSession.id);
    return [
      ...(issuePanelAvailable
        ? [
            {
              id: "panel.issue",
              label: t(
                issueShown
                  ? "commandPalette.hideSessionIssue"
                  : "commandPalette.showSessionIssue",
              ),
              group: "display" as const,
              icon: Ticket,
              chord: "mod+alt+K",
              run: toggleIssuePanelKeepingFocus,
            },
          ]
        : []),
      ...(tools && services.available
        ? [
            {
              id: "panel.services",
              label: t(
                services.open
                  ? "commandPalette.hideServices"
                  : "commandPalette.showServices",
              ),
              group: "display" as const,
              icon: Server,
              chord: "mod+alt+J",
              run: services.toggleOpen,
            },
          ]
        : []),
      ...(launchProject
        ? visibleAgentPresets(settings.hiddenAgentPresets).map((preset) => ({
            id: `session.new.${preset.executable}`,
            label: t("commandPalette.newSession", { name: preset.name }),
            group: "sessions" as const,
            icon: TerminalSquare,
            run: () => void createSession(launchProject, preset),
          }))
        : []),
      ...(launcherAvailable()
        ? [
            {
              id: "session.launcher",
              label: t("settings.shortcuts.newSession"),
              keywords: t("commandPalette.newSessionKeywords"),
              group: "sessions" as const,
              icon: Plus,
              chord: "mod+shift+N",
              run: () => void openLauncher.current(),
            },
          ]
        : []),
      ...(tools && !navigationDisabled && selectedProjectSessions.length > 1
        ? [
            {
              id: "session.next",
              label: t("settings.shortcuts.nextSession"),
              group: "sessions" as const,
              icon: ArrowRight,
              chord: "ctrl+Tab",
              run: () => void showAdjacentSession.current(1),
            },
            {
              id: "session.previous",
              label: t("settings.shortcuts.previousSession"),
              group: "sessions" as const,
              icon: ArrowLeft,
              chord: "ctrl+shift+Tab",
              run: () => void showAdjacentSession.current(-1),
            },
          ]
        : []),
      ...(attentionId
        ? [
            {
              id: "session.attention",
              label: t("settings.shortcuts.attentionSession"),
              group: "sessions" as const,
              icon: BellDot,
              chord: "mod+shift+U",
              run: () => showAttentionSession(attentionId),
            },
          ]
        : []),
      ...(closable
        ? [
            {
              id: "session.close",
              label: t("settings.shortcuts.closeTab"),
              group: "sessions" as const,
              icon: X,
              chord: isMacOS ? "mod+W" : "ctrl+shift+W",
              run: () => void closeActiveTab.current(),
            },
          ]
        : []),
      ...(searchProject && selectedProject
        ? [
            {
              id: "search.file",
              label: t("settings.shortcuts.openFile"),
              group: "search" as const,
              icon: FileSearch,
              chord: "mod+P",
              run: () => setQuickOpen(true),
            },
            {
              id: "search.project",
              label: t("settings.shortcuts.searchProject"),
              group: "search" as const,
              icon: TextSearch,
              chord: "mod+shift+F",
              run: openProjectSearch,
            },
          ]
        : []),
    ];
  };
  useEffect(
    () => registerCommands?.(() => paletteCommands.current()),
    [registerCommands],
  );
  function openDesignBoard(boardSessionId: string) {
    setDesignSessionRequest((request) => ({
      sessionId: boardSessionId,
      id: (request?.id ?? 0) + 1,
    }));
    void selectBoard("design");
  }
  // Runs after the new selection renders, so it closes the issue of the session actually shown.
  // shortcut: leaving and returning to the project while the file read is still pending closes a reopened issue again; remember the applied request id if it bites.
  useEffect(() => {
    if (openFileRequest && openFileRequest.projectId === selectedProject?.id) {
      showGitInsteadOfIssue();
      showGitInsteadOfDesign();
    }
  }, [openFileRequest?.id, selectedProject?.id]);
  function openIssueInKanban(issue: KanbanIssueSelection) {
    void selectBoard("kanban").then((selected) => {
      if (selected) setKanbanIssueRequest({ issue });
    });
  }
  const unreachableProjectIds = new Set([
    ...(workspace.disconnectedProjectIds ?? []),
    ...(workspace.dormantProjectIds ?? []),
  ]);
  const remoteSessionLabels = new Map<string, string>();
  for (const session of desktop ? workspace.sessions : []) {
    const project = workspace.projects.find(
      (project) => project.id === session.projectId,
    );
    if (
      session.kind !== "conversation" &&
      project?.environment.kind === "ssh" &&
      !unreachableProjectIds.has(project.id) &&
      statusOf(session.id)?.state === "running"
    )
      remoteSessionLabels.set(
        session.id,
        `${project.name} · ${sessionName(session)}`,
      );
  }
  useRemoteSessionLabels(remoteSessionLabels);
  const runningAgentTargets = workspace.sessions
    .filter(
      (session) =>
        session.kind !== "service" &&
        agentProviderOf(session.executable) !== null &&
        statusOf(session.id)?.state === "running",
    )
    .sort(
      (left, right) =>
        Number(right.id === selectedSession?.id) -
        Number(left.id === selectedSession?.id),
    )
    .map((session) => ({
      sessionId: session.id,
      projectId: session.projectId,
      name: sessionName(session),
      executable: session.executable,
    }));
  const commentTargets = runningAgentTargets.filter(
    (target) => target.projectId === selectedProject?.id,
  );
  // Paths are typed into a terminal; a conversation session has none.
  const activeAgentTarget = boardSelected
    ? null
    : (commentTargets.find(
        (target) =>
          target.sessionId === selectedSession?.id &&
          target.executable !== ompConversationExecutable,
      ) ?? null);
  function focusAgentInput(sessionId: string) {
    const session = workspace.sessions.find(
      (candidate) => candidate.id === sessionId,
    );
    if (!session) return;
    void selectSession(session).then((selected) => {
      if (selected && gitPanelExpanded) onGitPanelExpandedChange?.(false);
    });
  }
  let selectedResumeMessage: string | null = null;
  if (
    selectedStatus?.state !== "running" &&
    selectedSession?.id !== startingSessionId
  ) {
    switch (selectedStatus?.resume) {
      case "linked":
        selectedResumeMessage = s.resumeLinked;
        break;
      case "select":
        selectedResumeMessage = s.resumeSelect;
        break;
      case "approval":
        selectedResumeMessage = s.resumeApproval;
        break;
      case "unsupported":
        selectedResumeMessage = selectedSession?.executable
          ? s.resumeUnsupported
          : null;
        break;
    }
  }
  const sshAddress =
    selectedProject?.environment.kind === "ssh" &&
    selectedProject.environment.ssh?.host
      ? agentEnvironmentLabel(selectedProject.environment)
      : null;
  const { state: sshState, activeCount: sshActiveCount } = sshConnectionState({
    disconnected: selectedProjectLaunchBlocked,
    dormant: selectedProjectDormant,
    sessions: selectedProjectAllSessions,
    statusOf,
    startingSessionId,
    failedSessionId: error ? launchFailed : null,
    statusesUnreadable: !!(loadError || statusError),
  });
  const workspaceErrorMessage = error
    ? error instanceof AgentServiceError
      ? error.failure === "start"
        ? s.serviceStartError(error.serviceLabel)
        : error.failure === "portInUse"
          ? s.servicePortInUse(error.serviceLabel)
          : s.serviceStopTimeout(error.serviceLabel)
      : error instanceof LocalizedOperationError
        ? error.message
        : formatOperationError(s, { message: error.message })
    : loadError
      ? s.workspaceLoadError
      : statusError
        ? s.statusReadError
        : null;
  const remoteStopDeletion =
    error && failedDeletion && isSshRemoteStopFailure(error.message)
      ? failedDeletion
      : null;
  useNotification(
    !hidden && workspaceErrorMessage && !taskDialog?.failed
      ? {
          key: "agent-workspace:error",
          message: workspaceErrorMessage,
          action:
            failedMerge && failedMerge.error === error && !busy
              ? {
                  label: s.resolveConflictsWithAgent,
                  onAction: () => requestMergeResolution(failedMerge.conflict),
                }
              : {
                  label: remoteStopDeletion ? s.disconnectAndDelete : s.retry,
                  onAction: () => {
                    if (disabled) return;
                    if (remoteStopDeletion)
                      void deleteWithoutServer(remoteStopDeletion);
                    else if (error && failedConnectProjectId)
                      void connectProject(failedConnectProjectId);
                    else if (error && failedLaunchSession)
                      void launch(failedLaunchSession);
                    else void retry();
                  },
                },
        }
      : null,
  );
  useNotification(
    !hidden && branchError
      ? { key: "agent-workspace:branches", message: s.branchReadError }
      : null,
  );
  useNotification(
    !hidden && worktreeError
      ? { key: "agent-workspace:worktrees", message: s.worktreeReadError }
      : null,
  );
  useNotification(
    !hidden && services.key && services.error
      ? {
          key: `project-services:${services.key}`,
          message: s.servicesManifestError,
          action: {
            label: s.retry,
            onAction: () => {
              if (!disabled) services.retry();
            },
          },
        }
      : null,
  );
  useNotification(
    !hidden && selectedSession && selectedStatus?.conversationError
      ? {
          key: `agent-conversation:${selectedSession.id}`,
          message: s.conversationLinkError,
        }
      : null,
  );
  useNotification(
    !hidden && selectedSession && selectedStatus?.outdatedCli
      ? {
          key: `agent-outdated-cli:${selectedSession.id}`,
          message: s.outdatedCli,
        }
      : null,
  );

  useEffect(() => {
    if (!desktop || !hasLoaded || loading || loadError) return;
    setProjectOrder((previous) => {
      const next = orderAgentItems(workspace.projects, previous).map(
        (project) => project.id,
      );
      return sameItems(next, previous) ? previous : next;
    });
  }, [desktop, workspace.projects, hasLoaded, loading, loadError]);

  // Fills colors still missing whenever initials turn on (rows made with initials off have none); recoloring repeated colors runs once, until every save succeeded.
  const avatarColorMigration = useRef(false);
  // shortcut: a topology that stays partial (a disconnected project inside a connected repo's worktree) postpones the pass for the whole rail; gate per membership if that setup shows up.
  useEffect(() => {
    if (!settings.projectInitialIconsEnabled) {
      avatarColorMigration.current = false;
      return;
    }
    if (
      !desktop ||
      !hasLoaded ||
      loading ||
      busy ||
      loadError ||
      !worktreesLoaded ||
      !worktreesComplete
    )
      return;
    // Wait until saved memberships point at rail rows, or a row would be judged in the wrong neighborhood.
    const railIds = new Set(railProjects.map(({ id }) => id));
    if (
      projectGroups.some(({ projectIds }) =>
        projectIds.some((id) => !railIds.has(id)),
      )
    )
      return;
    if (avatarColorMigration.current) return;
    avatarColorMigration.current = true;
    const migrated = readAvatarColorsMigrated();
    // shortcut: legacy localStorage groups imported later by useProjectGroupMigration keep a computed color; wait for that import if those upgrades still matter.
    const saves = avatarColorFixes(
      { groups: projectGroups, projects: railProjects },
      migrated,
    ).map(({ target, id, color }) =>
      (target === "groups" ? saveGroupAppearance : saveProjectAppearance)(id, {
        color,
      }),
    );
    void Promise.all(saves).then((saved) => {
      if (!migrated && saved.every(Boolean)) writeAvatarColorsMigrated();
    });
  }, [
    desktop,
    hasLoaded,
    loading,
    busy,
    loadError,
    worktreesLoaded,
    worktreesComplete,
    settings.projectInitialIconsEnabled,
    projectGroups,
    railProjects,
    saveGroupAppearance,
    saveProjectAppearance,
  ]);

  useEffect(() => {
    if (!desktop || !hasLoaded || loading || loadError) return;
    setTabOrder((previous) => {
      const next = Object.fromEntries(
        workspace.projects
          .filter((project) =>
            Object.prototype.hasOwnProperty.call(previous, project.id),
          )
          .map((project) => [
            project.id,
            orderAgentItems(
              workspace.sessions.filter(
                (session) =>
                  session.projectId === project.id &&
                  session.kind !== "service",
              ),
              previous[project.id],
            ).map((session) => session.id),
          ]),
      );
      return JSON.stringify(next) === JSON.stringify(previous)
        ? previous
        : next;
    });
  }, [
    desktop,
    workspace.projects,
    workspace.sessions,
    hasLoaded,
    loading,
    loadError,
  ]);

  useEffect(() => {
    if (!desktop || !hasLoaded || loading || loadError) return;
    pruneRecentProjectFiles(workspace.projects.map(({ id }) => id));
  }, [desktop, workspace.projects, hasLoaded, loading, loadError]);

  useEffect(() => {
    if (!desktop || !hasLoaded || loading || loadError) return;
    setPinnedSessionIds((previous) => {
      const sessionIds = new Set(workspace.sessions.map(({ id }) => id));
      const next = new Set([...previous].filter((id) => sessionIds.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [desktop, workspace.sessions, hasLoaded, loading, loadError]);

  usePersistedValue(projectOrderKey, projectOrder);

  useEffect(() => {
    if (!desktop || !hasLoaded || loading || busy || loadError) return;
    setProjectSectionOrder((current) => {
      const next = reconcileProjectSectionOrder(
        current,
        derivedProjectSectionIds,
      );
      return sameItems(next, current) ? current : next;
    });
  }, [
    desktop,
    hasLoaded,
    loading,
    busy,
    loadError,
    derivedProjectSectionOrderKey,
  ]);

  usePersistedValue(projectSectionOrderKey, projectSectionOrder);

  useProjectGroupMigration({
    desktop,
    hasLoaded,
    loading,
    busy,
    loadError,
    worktreesLoaded,
    worktreesComplete,
    worktrees,
    workspace,
    railProjects,
    projectGroups,
    groupByProjectId,
    execute,
    setCollapsed,
  });

  usePersistedValue(tabOrderKey, tabOrder);

  usePersistedValue(pinnedTabsKey, pinnedSessionIds, (value) => [...value]);

  useEffect(() => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      for (const group of worktrees) {
        if (group.projectIds.some((id) => previous.has(id)))
          group.projectIds.forEach((id) => next.add(id));
      }
      return next.size === previous.size ? previous : next;
    });
  }, [worktrees]);

  usePersistedValue(collapsedProjectsKey, collapsed, (value) => [...value]);

  function preserveDisplayedProjectSelection() {
    if (!selectedProject || selection.projectId === selectedProject.id) return;
    setSelection({
      projectId: selectedProject.id,
      sessionId: selectedSession?.id ?? null,
    });
  }

  function reorderSession(id: string, index: number) {
    if (disabled || hidden || form || confirmation) return;
    const projectId = visibleSessions.find(
      (session) => session.id === id,
    )?.projectId;
    const tabs = visibleSessions.filter(
      (session) => session.projectId === projectId,
    );
    const next = pinnedAgentItemsFirst(
      moveShownAgentItem(tabs, tabs.filter(shownAsTab), id, index),
      pinnedSessionIds,
    );
    if (!projectId || next.every((session, i) => session === tabs[i])) return;
    setTabOrder((previous) => ({
      ...previous,
      [projectId]: next.map((session) => session.id),
    }));
  }

  function toggleSessionPin(session: AgentSession) {
    pinSession(
      session,
      pinnedSessionIds.has(session.id) ? null : pinnedSessionIds.size,
    );
  }

  /** Places the pin at `index` among all pins; null unpins and offers to undo. */
  function pinSession(
    session: AgentSession,
    index: number | null,
    formerOrder?: readonly string[],
  ) {
    if (disabled || hidden || form || confirmation) return;
    const pinned = [...pinnedSessionIds];
    const previousIndex = pinned.indexOf(session.id);
    const ids = pinned.filter((id) => id !== session.id);
    if (index !== null) ids.splice(index, 0, session.id);
    const next = new Set(ids);
    const tabs = workspace.sessions.filter(
      (item) => item.projectId === session.projectId && item.kind !== "service",
    );
    const order = (ids: readonly string[] = [], pins = next) =>
      pinnedAgentItemsFirst(orderAgentItems(tabs, ids), pins).map(
        ({ id }) => id,
      );
    const previousOrder = order(tabOrder[session.projectId], pinnedSessionIds);
    setPinnedSessionIds(next);
    setTabOrder((previous) => {
      let current = order(previous[session.projectId]);
      if (formerOrder) {
        // Undo puts the session back before its former follower still present.
        current = current.filter((id) => id !== session.id);
        const former = formerOrder.indexOf(session.id);
        const follower = formerOrder
          .slice(former + 1)
          .find((id) => current.includes(id));
        current.splice(
          follower
            ? current.indexOf(follower)
            : Math.min(former, current.length),
          0,
          session.id,
        );
      }
      return { ...previous, [session.projectId]: order(current) };
    });
    // shortcut: the undo goes through pinSession's guards, so it does nothing once the workspace is hidden or a form is open; restore the pins directly if that comes up.
    if (index === null && previousIndex >= 0)
      inbox.offerUndo(s.sessionUnpinned, () =>
        latestPinSession.current(session, previousIndex, previousOrder),
      );
  }
  const latestPinSession = useRef(pinSession);
  latestPinSession.current = pinSession;

  function toggleSessionFavorite(session: AgentSession) {
    if (disabled || hidden || form || confirmation) return;
    setSavingFavorite(true);
    void saveSession({ ...session, favorite: !session.favorite })
      .then((saved) => {
        if (!saved || !session.favorite) return;
        // A closed session no favorite or issue keeps anymore returns to the tabs.
        setHiddenSessionIds((current) => {
          const next = new Set(current);
          next.delete(session.id);
          return next;
        });
      })
      .finally(() => setSavingFavorite(false));
  }

  useEffect(() => {
    if (tabReorder.isReordering) return;
    const target = selection.sessionId
      ? sessionTabRefs.current.get(selection.sessionId)
      : addSessionRef.current;
    target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [
    selection.sessionId,
    selectedProject?.id,
    selectedProjectSessions.length,
  ]);

  useEffect(() => {
    if (
      !navigationFocusRequest ||
      consumedNavigationFocusRequest.current === navigationFocusRequest
    )
      return;
    const frame = requestAnimationFrame(() => {
      consumedNavigationFocusRequest.current = navigationFocusRequest;
      const target = selection.sessionId
        ? sessionTabRefs.current.get(selection.sessionId)
        : addSessionRef.current;
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [navigationFocusRequest, selection.sessionId]);

  useEffect(() => {
    setHiddenSessionIds((previous) => {
      const next = new Set(
        [...previous].filter((id) =>
          workspace.sessions.some((session) => session.id === id),
        ),
      );
      return next.size === previous.size ? previous : next;
    });
  }, [workspace.sessions]);

  useEffect(() => {
    setMountedSessions((previous) => {
      const runningIds = new Set(
        workspace.statuses
          .filter((status) => status.state === "running")
          .map((status) => status.sessionId),
      );
      const next = new Set(
        workspace.sessions
          .filter(
            (session) =>
              session.kind !== "service" &&
              !closedSessionIds.has(session.id) &&
              (previous.has(session.id) ||
                session.id === selectedSession?.id ||
                runningIds.has(session.id)),
          )
          .map((session) => session.id),
      );
      return next.size === previous.size &&
        [...next].every((id) => previous.has(id))
        ? previous
        : next;
    });
  }, [
    workspace.sessions,
    closedSessionIds,
    workspace.statuses,
    selectedSession?.id,
  ]);

  useEffect(() => {
    writeStoredJson(selectionKey, selection);
  }, [selection]);

  useEffect(() => {
    writeKanbanSelected(kanbanSelected);
    onBoardChange?.(board);
  }, [board, kanbanSelected, onBoardChange]);

  useEffect(() => {
    if (hasLoaded)
      onLocationChange?.({
        projectId: selectedProject?.id ?? null,
        sessionId: selectedSession?.id ?? null,
      });
  }, [hasLoaded, selectedProject?.id, selectedSession?.id, onLocationChange]);

  useEffect(() => {
    onProjectToolsAvailableChange?.(projectToolsAvailable);
  }, [projectToolsAvailable, onProjectToolsAvailableChange]);

  useEffect(() => {
    onAutomationAttentionChange?.(automationAttention);
  }, [automationAttention, onAutomationAttentionChange]);

  // Only a new request object navigates; re-renders must not replay it.
  useEffect(() => {
    if (!boardRequest) return;
    if (boardRequest.board)
      void selectBoard(boardRequest.board).then((selected) => {
        const { issue } = boardRequest;
        if (selected && issue) setKanbanIssueRequest({ issue });
      });
    else if (!closing.current) closeBoard();
  }, [boardRequest]);

  const {
    requestMergeResolution,
    mergeRequest,
    cancelMergeResolution,
    resolveMergeConflict,
    startForgeLogin,
    forgeLoginRevision,
  } = useRecoveryAgentLaunch({
    closing,
    current,
    lastAgent,
    isBusy,
    execute,
    start,
    selectSession,
    statusById,
    setFailedMerge,
    gitPanelExpanded,
    onGitPanelExpandedChange,
  });
  function startSelectedForgeLogin(kind: ForgeKind) {
    if (selectedProject) void startForgeLogin(selectedProject.id, kind);
  }

  useEffect(() => {
    writeStoredJson(terminalTitlesKey, terminalTitles);
  }, [terminalTitles]);

  useEffect(() => {
    if (!registerTransitionGuard || !desktop) return;
    const unregister = registerTransitionGuard({
      hasPendingWork: () =>
        sshForwardBusyRef.current ||
        finishRunning.current ||
        isBusy() ||
        hasPendingProjectAppearance(),
      cancel: () => finishClose(false),
      prepare: async () => {
        await waitForProjectAppearance();
        if (
          sshForwardBusyRef.current ||
          finishRunning.current ||
          isBusy() ||
          current.current.loading
        )
          return false;
        finishClose(true);
        return true;
      },
    });
    return () => {
      unregister();
      closing.current = false;
    };
  }, [
    desktop,
    hasPendingProjectAppearance,
    isBusy,
    registerTransitionGuard,
    waitForProjectAppearance,
  ]);

  function finishClose(value: boolean) {
    closing.current = value;
    setCloseChecking(value);
  }
  async function prepareProjectNavigation(
    nextProjectId: string | null,
    force = false,
  ) {
    if (!force && nextProjectId === selectedProject?.id) return true;
    for (const guard of projectNavigationGuards.current) {
      if (!(await guard.prepare())) return false;
    }
    return true;
  }
  async function selectSession(
    session: AgentSession,
    launchInactive = false,
    navigationPrepared = false,
  ) {
    if (
      sshTransitionRef.current ||
      (launchInactive && (closing.current || isBusy()))
    )
      return false;
    if (
      !navigationPrepared &&
      !(await prepareProjectNavigation(session.projectId))
    )
      return false;
    if (sshTransitionRef.current || (isBusy() && closingSessionId === null))
      return false;
    const projectIds = groupByProjectId.get(session.projectId)?.projectIds ?? [
      session.projectId,
    ];
    setCollapsed((previous) => {
      if (!projectIds.some((id) => previous.has(id))) return previous;
      const next = new Set(previous);
      projectIds.forEach((id) => next.delete(id));
      return next;
    });
    lastSessionByProject.current[session.projectId] = session.id;
    closeBoard();
    setSelection({ projectId: session.projectId, sessionId: session.id });
    setFocusRequest((value) => value + 1);
    if (
      launchInactive &&
      !sessionLaunchBlocked(workspace, session.projectId) &&
      statusOf(session.id)?.state !== "running" &&
      // A run that ended while away waits for Relaunch so its exit code shows.
      // shortcut: a click within a status poll (1 s) of the refresh that lists the ended run still relaunches it; recheck the fresh status in `launch` if that shows up.
      !(
        statusOf(session.id)?.detached &&
        statusOf(session.id)?.state === "exited"
      )
    )
      void launch(session);
    return true;
  }
  /** The session a project reopens on: the last one shown there, else a running one, else its first. */
  function resumableSession(projectId: string) {
    const sessions = visibleSessions.filter(
      (session) => session.projectId === projectId,
    );
    const lastId =
      selectedSession?.projectId === projectId
        ? selection.sessionId
        : lastSessionByProject.current[projectId];
    return (
      (lastId
        ? sessions.find((session) => session.id === lastId)
        : undefined) ??
      sessions.find((session) => statusOf(session.id)?.state === "running") ??
      sessions[0]
    );
  }
  async function selectProject(project: AgentProject) {
    if (
      closing.current ||
      sshTransitionRef.current ||
      (isBusy() && closingSessionId === null)
    )
      return false;
    if (!(await prepareProjectNavigation(project.id))) return false;
    if (sshTransitionRef.current || (isBusy() && closingSessionId === null))
      return false;
    const session = resumableSession(project.id);
    if (session) await selectSession(session, false, true);
    else showProject(project.id);
    return true;
  }
  function showProject(projectId: string | null) {
    closeBoard();
    setSelection({ projectId, sessionId: null });
  }
  async function openFoundFile(request: Omit<ProjectFileOpenRequest, "id">) {
    const member =
      request.projectId !== selectedProject?.id &&
      orderedProjects.find((project) => project.id === request.projectId);
    if (member && !(await selectProject(member))) return;
    onGitPanelVisibleChange?.(true);
    setOpenFileRequest({ id: ++openFileRequestId.current, ...request });
  }
  function closeBoard() {
    if (board !== null) workspaceView.current++;
    setBoard(null);
  }
  async function selectBoard(next: AgentBoard) {
    if (closing.current) return false;
    if (board === next) return true;
    // A deferred worktree must not join the board's pending discard prompt.
    workspaceView.current++;
    if (!(await prepareProjectNavigation(null))) return false;
    setBoard(next);
    if (next === "kanban") setKanbanOpened(true);
    else if (next === "automations") setAutomationsOpened(true);
    else setDesignOpened(true);
    return true;
  }
  function openForm(next: Form) {
    setError(null);
    setForm(next);
  }
  function ask(next: Confirmation) {
    setError(null);
    setConfirmation(next);
  }
  function bumpRevision(id: string) {
    setRevisions((values) => ({ ...values, [id]: (values[id] ?? 0) + 1 }));
  }
  function reserveSshTransition(projectId: string, connected: boolean) {
    if (closing.current || isBusy() || sshTransitionRef.current) return null;
    const transition = { projectId, connected };
    sshTransitionRef.current = transition;
    setSshTransition(transition);
    return transition;
  }
  function releaseSshTransition(transition: SshTransition) {
    if (sshTransitionRef.current !== transition) return;
    sshTransitionRef.current = null;
    setSshTransition((current) => (current === transition ? null : current));
  }
  async function connectProject(projectId: string) {
    const transition = reserveSshTransition(projectId, true);
    if (!transition) return;
    try {
      if (
        !(await execute(() => api.setAgentProjectConnected(projectId, true))).ok
      )
        setFailedConnectProjectId(projectId);
    } finally {
      releaseSshTransition(transition);
    }
  }
  function connectButton(projectId: string, size?: "small") {
    const pending =
      sshTransition?.projectId === projectId && sshTransition.connected;
    return (
      <Button
        size={size}
        variant="primary"
        disabled={disabled}
        aria-busy={pending || undefined}
        onClick={() => void connectProject(projectId)}
      >
        {pending ? s.connecting : s.connect}
      </Button>
    );
  }
  async function saveProject(
    project: AgentProject,
    linearProjectId: string | null,
    groupId: string | null,
  ) {
    if (closing.current) return;
    const existingProject =
      form?.kind === "project" && !form.project
        ? current.current.workspace.projects.find(
            (item) =>
              agentProjectTargetKey(item.environment, item.path) ===
              agentProjectTargetKey(project.environment, project.path),
          )
        : undefined;
    const group = projectGroups.find((item) => item.id === groupId);
    // The form reuses its generated id, so a match on that id is this form's own earlier save.
    if (existingProject && existingProject.id !== project.id) {
      if (
        group &&
        !group.projectIds.includes(existingProject.id) &&
        !(
          await execute(() =>
            api.saveAgentProjectGroup({
              id: group.id,
              name: group.name,
              projectIds: [...group.projectIds, existingProject.id],
            }),
          )
        ).ok
      )
        return;
      if (await selectProject(existingProject)) setForm(null);
      return;
    }
    const changesCurrentTarget =
      form?.kind === "project" &&
      form.project !== undefined &&
      form.project.id === selectedProject?.id &&
      (form.project.path !== project.path ||
        agentEnvironmentKey(form.project.environment) !==
          agentEnvironmentKey(project.environment));
    if (
      changesCurrentTarget &&
      !(await prepareProjectNavigation(project.id, true))
    )
      return;
    // The form no longer edits appearance, so keep the latest saved one once queued picks have landed.
    const saveWithLatestAppearance = async () => {
      const latestWorkspace = await waitForProjectAppearance();
      const latest = latestWorkspace.projects.find(
        (item) => item.id === project.id,
      );
      // shortcut: a new project's color uses the rendered rail, blind to a neighbor's pending appearance change; rebuild it from latestWorkspace if duplicates show up.
      await api.saveAgentProject(
        latest
          ? {
              ...project,
              icon: latest.icon,
              color: latest.color,
              iconDataUrl: latest.iconDataUrl,
            }
          : { ...project, color: newProjectColor(groupId) },
      );
    };
    const currentLinearProjectId =
      current.current.workspace.linearProjectLinks?.find(
        (link) => link.projectId === project.id,
      )?.linearProjectId ?? null;
    if (
      (
        await execute(async () => {
          await saveWithLatestAppearance();
          if (linearProjectId !== currentLinearProjectId)
            await api.setAgentProjectLinearLink(project.id, linearProjectId);
          if (group)
            await api.saveAgentProjectGroup({
              id: group.id,
              name: group.name,
              projectIds: [
                ...group.projectIds.filter((id) => id !== project.id),
                project.id,
              ],
            });
        })
      ).ok
    ) {
      rememberSshConnection(project.environment);
      if (
        form?.kind === "project" &&
        !form.project &&
        (await prepareProjectNavigation(project.id))
      )
        showProject(project.id);
      setForm(null);
    }
  }
  async function saveProjects(
    projects: AgentProject[],
    groupName: string | null,
    groupId: string,
  ) {
    if (closing.current || projects.length === 0) return;
    const savedProjects = current.current.workspace.projects;
    const selectedProjects = projects
      .map(
        (project) =>
          savedProjects.find(
            (item) =>
              agentProjectTargetKey(item.environment, item.path) ===
              agentProjectTargetKey(project.environment, project.path),
          ) ?? project,
      )
      .filter(
        (project, index, items) =>
          items.findIndex((item) => item.id === project.id) === index,
      );
    const existingIds = new Set(savedProjects.map((project) => project.id));
    if (
      (
        await execute(async () => {
          const existing = projectGroups.find((item) => item.id === groupId);
          const projectIds = selectedProjects.map((project) => project.id);
          // An existing group keeps its members; a project grouped elsewhere moves here.
          const members = [
            ...(existing?.projectIds ?? []).filter(
              (id) => !projectIds.includes(id),
            ),
            ...projectIds,
          ];
          const groupColor =
            groupName && !existing ? newProjectColor(null) : undefined;
          // New rows join the rail as they are colored, so each avoids the previous ones.
          const rail = {
            groups: groupName
              ? [
                  ...projectGroups.filter(({ id }) => id !== groupId),
                  {
                    ...existing,
                    id: groupId,
                    color: existing?.color ?? groupColor,
                    projectIds: members,
                  },
                ]
              : projectGroups,
            projects: [...railProjects],
          };
          for (const project of selectedProjects)
            if (!existingIds.has(project.id)) {
              const color = newProjectColor(groupName ? groupId : null, rail);
              const saved = { ...project, color };
              rail.projects.push(saved);
              await api.saveAgentProject(saved);
            }
          if (groupName)
            await api.saveAgentProjectGroup({
              id: groupId,
              name: groupName,
              projectIds: members,
              color: groupColor,
            });
        })
      ).ok
    ) {
      rememberSshConnection(selectedProjects[0].environment);
      const firstProject = selectedProjects[0];
      if (await prepareProjectNavigation(firstProject.id))
        showProject(firstProject.id);
      setForm(null);
    }
  }
  function restoreProjectRailFocus({
    groupId,
    projectId,
  }: {
    groupId?: string;
    projectId?: string;
  }) {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const groupTarget = groupId
          ? [
              ...document.querySelectorAll<HTMLButtonElement>(
                ".agent-project-group-toggle",
              ),
            ].find((item) => item.dataset.groupId === groupId)
          : null;
        const projectTarget = projectId
          ? [...document.querySelectorAll<HTMLElement>(".agent-project")]
              .find((item) => item.dataset.projectId === projectId)
              ?.querySelector<HTMLButtonElement>(".agent-project-select")
          : null;
        // A dialog still open keeps focus, or gets it back when it fell to body.
        if (document.activeElement?.closest('[aria-modal="true"]')) return;
        const dialogs = document.querySelectorAll<HTMLElement>(
          '[aria-modal="true"]',
        );
        if (dialogs.length) {
          dialogs[dialogs.length - 1].focus();
          return;
        }
        for (const target of [
          groupTarget,
          projectTarget,
          addProjectRef.current,
        ]) {
          target?.focus();
          if (target && document.activeElement === target) return;
        }
        // The rail is inert (collapsed sidebar) or hidden: keep focus in the workspace.
        workspaceRef.current?.focus({ focusVisible: false });
        if (workspaceRef.current?.contains(document.activeElement)) return;
        // shortcut: with the rail hidden, expanded group views can target a hidden Git toggle; scope to the visible panel if focus loss recurs.
        (
          gitPanelContainer?.querySelector<HTMLElement>("[data-git-expand]") ??
          gitPanelContainer?.querySelector<HTMLElement>("button")
        )?.focus();
      }),
    );
  }
  async function saveProjectGroup(group: AgentProjectGroup) {
    const { id, name, projectIds } = group;
    if (
      (
        await execute(() =>
          api.saveAgentProjectGroup({
            id,
            name,
            projectIds,
            color: projectGroups.some((item) => item.id === id)
              ? undefined
              : newProjectColor(null),
          }),
        )
      ).ok
    ) {
      setForm(null);
      restoreProjectRailFocus({ groupId: group.id });
    }
  }
  // Deleting projects drops their membership: their worktrees keep the group.
  // The returned restore never rejects; call it when the deletion fails.
  async function handOverGroupMembership(projectIds: string[]) {
    const removed = new Set(projectIds);
    const grouped = new Set(projectGroups.flatMap((item) => item.projectIds));
    const saved: AgentProjectGroup[] = [];
    const restore = async () => {
      for (const group of saved) {
        try {
          await api.saveAgentProjectGroup({
            id: group.id,
            name: group.name,
            projectIds: group.projectIds,
          });
        } catch {
          /* The deletion error matters more; the next reload shows the state. */
        }
      }
    };
    for (const group of projectGroups) {
      if (!group.projectIds.some((id) => removed.has(id))) continue;
      const next: string[] = [];
      for (const id of group.projectIds) {
        const candidates = removed.has(id)
          ? (groupByProjectId.get(id)?.projectIds ?? []).filter(
              (candidate) => !grouped.has(candidate),
            )
          : [id];
        for (const candidate of candidates) {
          if (removed.has(candidate) || next.includes(candidate)) continue;
          next.push(candidate);
          grouped.add(candidate);
        }
      }
      // Without successors, the backend cascade already drops the members.
      if (next.every((id) => group.projectIds.includes(id))) continue;
      try {
        await api.saveAgentProjectGroup({
          id: group.id,
          name: group.name,
          projectIds: next,
        });
      } catch (reason) {
        await restore();
        throw reason;
      }
      saved.push(group);
    }
    return restore;
  }
  async function updateProjectGroup(projectId: string, groupId: string | null) {
    const group = projectGroups.find((item) =>
      groupId === null
        ? item.projectIds.includes(projectId)
        : item.id === groupId,
    );
    if (!group) return false;
    const projectIds = group.projectIds.filter((id) => id !== projectId);
    if (groupId !== null) projectIds.push(projectId);
    // Shows the move until the save reloads the workspace, so the rail doesn't flash the old placement.
    setPendingGroupMove({ projectId, groupId });
    const run = await execute(async () => {
      const project = workspace.projects.find((item) => item.id === projectId);
      const anchor = workspace.projects.find(
        (item) =>
          item.id === group.groupProjectId ||
          (item.id !== projectId && group.projectIds.includes(item.id)),
      );
      if (
        groupId !== null &&
        project &&
        anchor &&
        !sameAgentMachine(project.environment, anchor.environment)
      ) {
        const [projectMachine, groupMachine] = [project, anchor].map(
          ({ environment }) =>
            environment.kind === "wsl" && environment.distribution
              ? `WSL · ${environment.distribution}`
              : agentEnvironmentLabel(environment, s.local),
        );
        throw new LocalizedOperationError(
          s.moveToGroupOtherMachine(
            project.name,
            projectMachine,
            group.name,
            groupMachine,
          ),
        );
      }
      await api.saveAgentProjectGroup({
        id: group.id,
        name: group.name,
        projectIds,
      });
    }).finally(() => setPendingGroupMove(null));
    return run.ok;
  }
  async function moveProjectToGroup(projectId: string, groupId: string | null) {
    await updateProjectGroup(projectId, groupId);
    restoreProjectRailFocus(groupId ? { groupId } : { projectId });
  }
  async function prepareGroupProject(group: AgentProjectGroup) {
    const existing = workspace.projects.find(
      (project) => project.id === group.groupProjectId,
    );
    if (existing) return existing;
    const run = await execute(() => api.prepareAgentGroupProject(group.id));
    return run.ok ? run.value : null;
  }
  async function openGroupOverview(group: AgentProjectGroup) {
    const project = await prepareGroupProject(group);
    if (project) await selectProject(project);
  }
  async function createGroupSession(
    group: AgentProjectGroup,
    preset: (typeof agentPresets)[number],
  ) {
    const project = await prepareGroupProject(group);
    if (project) await createSession(project, preset);
  }
  function reorderProjects(projectIds: string[]) {
    preserveDisplayedProjectSelection();
    setProjectOrder(projectIds);
  }
  async function cloneProject(request: GitCloneRequest) {
    if (closing.current || isBusy()) return;
    setCloneRecovery(null);
    const run = await execute(async () => {
      try {
        return await gitApi.cloneGitRepository({
          ...request,
          color: newProjectColor(null),
        });
      } catch (reason) {
        if (
          reason &&
          typeof reason === "object" &&
          "path" in reason &&
          typeof reason.path === "string"
        )
          setCloneRecovery({ request, path: reason.path });
        throw new Error(gitErrorMessage(reason));
      }
    });
    if (run.outcome !== "done") return;
    const cloned = run.value;
    rememberSshConnection(cloned.environment);
    if (run.ok && (await prepareProjectNavigation(cloned.id)))
      showProject(cloned.id);
    setForm(null);
    onGitPanelVisibleChange?.(true);
  }
  async function openWorktree(
    project: AgentProject,
    worktree: Omit<AgentProjectWorktree, "projectIds">,
    repositoryProjectId = selectedProject
      ? (groupByProjectId.get(selectedProject.id)?.repositoryProjectId ??
        selectedProject.id)
      : null,
  ) {
    if (!(await prepareProjectNavigation(project.id))) return;
    if (repositoryProjectId)
      rememberWorktreeProject(repositoryProjectId, project.id, worktree);
    if (!(await retry())) return;
    showProject(project.id);
    refreshBranches();
  }
  const workspaceView = useRef(0);
  useEffect(() => {
    workspaceView.current++;
  }, [hidden]);
  const [worktreeToOpen, setWorktreeToOpen] = useState<{
    projectId: string;
    transferNavigationFocus: boolean;
    view: number;
  } | null>(null);
  // Select from the render that includes the reloaded sessions and their statuses.
  useEffect(() => {
    // Group migration can take the lock in this render and finish before busy renders.
    if (!worktreeToOpen || busy || isBusy()) return;
    setWorktreeToOpen(null);
    if (worktreeToOpen.view !== workspaceView.current) return;
    const project = workspace.projects.find(
      (item) => item.id === worktreeToOpen.projectId,
    );
    if (!project) return;
    void selectProject(project).then((selected) => {
      if (!selected) return;
      if (worktreeToOpen.transferNavigationFocus)
        setNavigationFocusRequest((value) => value + 1);
      onGitPanelVisibleChange?.(true);
    });
  }, [worktreeToOpen, busy, workspace, loadError]);
  async function openExternalWorktree(
    sourceProjectId: string,
    worktree: AgentProjectWorktree,
    transferNavigationFocus = false,
  ) {
    if (closing.current || isBusy()) return;
    const latestWorkspace = current.current.workspace;
    const sourceProject = latestWorkspace.projects.find(
      (project) => project.id === sourceProjectId,
    );
    if (!sourceProject) return;
    const group = worktrees.find(
      (value) =>
        value.repositoryProjectId === sourceProjectId ||
        value.projectIds.includes(sourceProjectId),
    );
    const repositoryProjectId = group?.repositoryProjectId ?? sourceProjectId;
    const environmentKey = agentEnvironmentKey(sourceProject.environment);
    const checkout = group?.worktrees.find(
      (item) => item.path === worktree.path,
    );
    const needsRefresh =
      loadError ||
      checkout?.projectIds.some(
        (id) => !latestWorkspace.projects.some((project) => project.id === id),
      );
    const findCheckout = (projects: readonly AgentProject[]) =>
      findWorktreeProject(
        projects,
        group,
        worktree.path,
        sourceProject.environment,
      );
    const existing = !needsRefresh && findCheckout(latestWorkspace.projects);
    if (existing) {
      if (await selectProject(existing)) onGitPanelVisibleChange?.(true);
      return;
    }
    const view = workspaceView.current;
    preserveDisplayedProjectSelection();
    const run = await execute(async () => {
      let source = sourceProject;
      let projects = latestWorkspace.projects;
      let projectId: string | undefined;
      // A save may have succeeded before a failed reload, or an exact SSH owner may be missing.
      if (needsRefresh || checkout?.projectIds.length) {
        projects = agentsSpaceWorkspace(
          await api.loadAgentWorkspace(),
        ).projects;
        const fresh = projects.find((item) => item.id === sourceProjectId);
        if (
          !fresh ||
          fresh.path !== source.path ||
          agentEnvironmentKey(fresh.environment) !== environmentKey
        )
          return;
        source = fresh;
        projectId = findCheckout(projects)?.id;
      }
      if (!projectId) {
        const template =
          repositoryProjectId === sourceProjectId
            ? source
            : (projects.find((item) => item.id === repositoryProjectId) ??
              source);
        projectId = crypto.randomUUID();
        await api.saveAgentProject({
          ...template,
          environment: source.environment,
          id: projectId,
          name: worktreeName(worktree),
          path: worktree.path,
        });
      }
      rememberWorktreeProject(repositoryProjectId, projectId, {
        path: worktree.path,
        head: worktree.head,
        branch: worktree.branch,
      });
      return projectId;
    });
    if (run.ok && run.value)
      setWorktreeToOpen({
        projectId: run.value,
        transferNavigationFocus,
        view,
      });
  }
  async function openPreservedClone(recovery: GitCloneRecovery) {
    if (closing.current || isBusy()) return;
    const project: AgentProject = {
      id: recovery.request.id,
      name: recovery.request.name,
      environment: recovery.request.environment,
      path: recovery.path,
      color: newProjectColor(null),
    };
    // shortcut: does not update the last SSH connection; call rememberSshConnection here if preserved SSH clones become common.
    if ((await execute(() => api.saveAgentProject(project))).ok) {
      if (await prepareProjectNavigation(project.id)) showProject(project.id);
      setForm(null);
      setCloneRecovery(null);
      onGitPanelVisibleChange?.(true);
    }
  }
  async function saveSession(session: AgentSession): Promise<boolean> {
    if (closing.current) return false;
    const isNew = !workspace.sessions.some((item) => item.id === session.id);
    const { ok: saved } = await execute(() => api.saveAgentSession(session));
    if (saved) {
      setForm(null);
      if (isNew) selectSession(session, true);
    }
    return saved;
  }
  async function renameSession(sessionId: string, customName: string | null) {
    const session = workspace.sessions.find((item) => item.id === sessionId);
    if (!session || (session.customName ?? null) === customName) {
      setForm(null);
      return;
    }
    await saveSession({ ...session, customName });
  }
  async function createSession(
    project: Pick<AgentProject, "id">,
    preset: (typeof agentPresets)[number],
  ) {
    if (sessionLaunchBlocked(workspace, project.id)) return false;
    const name = uniqueAgentSessionName(
      workspace.sessions,
      project.id,
      preset.name,
    );
    return saveSession({
      id: crypto.randomUUID(),
      projectId: project.id,
      name,
      executable: preset.executable,
      args: defaultAgentArgs(settings.agentPresetArgs, preset.executable),
      ...(preset.executable === ompConversationExecutable && {
        kind: "conversation" as const,
      }),
      createdAt: new Date().toISOString(),
    });
  }
  async function createTask(request: TaskRequest) {
    if (closing.current || isBusy()) return;
    const issue = taskDialog?.issue;
    setTaskDialog((current) => current && { ...current, failed: false });
    const task = await createTaskRecord(request.input);
    if (!task) {
      setTaskDialog((current) => current && { ...current, failed: true });
      return;
    }
    setTaskDialog(null);
    if (issue)
      setIssueTaskLaunch({ issue, projectId: task.projectId, request });
    else if (
      (await createSession({ id: task.projectId }, request.preset)) &&
      request.startServices
    )
      queueTaskServices(task.projectId);
  }
  // Opens the task dialog for an issue agent; settles once it is cancelled or the agent start is done.
  function startIssueTask(
    request: KanbanIssueAgentRequest,
    launch: IssueTask["launch"],
  ) {
    if (closing.current)
      return Promise.reject(new LocalizedOperationError(s.issueAgentBusy));
    const group = workspace.groups?.find(
      (item) => groupOverviewProjectId(item) === request.projectId,
    );
    if (!group)
      return Promise.reject(
        new LocalizedOperationError(s.issueAgentProjectUnavailable),
      );
    return new Promise<void>((settle) => {
      // shortcut: a second issue start while this dialog is open (e.g. « Create more » submitted twice) drops the first launch and keeps the mounted dialog's branch and picks; queue requests if users hit it.
      taskDialog?.issue?.settle(Promise.resolve());
      setError(null);
      setTaskDialog({
        groupId: group.id,
        failed: false,
        issue: { request, launch, settle },
      });
    });
  }
  async function startTaskServices(task: AgentTask) {
    const project = workspace.projects.find(
      (item) => item.id === task.projectId,
    );
    if (project && (await selectProject(project)))
      queueTaskServices(task.projectId);
  }
  function stopTaskServices(task: AgentTask) {
    setFailedConnectProjectId(null);
    setLaunchFailed(null);
    void stopServices(
      task.projectId,
      workspace.sessions.flatMap((session) =>
        session.projectId === task.projectId && session.serviceId
          ? [session.serviceId]
          : [],
      ),
    );
  }
  /** The task deletion path shared by its confirmation and the finish dialog. */
  async function removeTask(
    task: AgentTask,
    deleteBranches: boolean,
    expectedHeads: Record<string, string | null> | null,
  ) {
    if (closing.current || isBusy()) return false;
    const projectIds = [
      task.projectId,
      ...task.members.map((member) => member.worktreeProjectId),
    ];
    const leaving =
      !!selectedProject && projectIds.includes(selectedProject.id);
    if (leaving && !(await prepareProjectNavigation(null, true))) return false;
    const deletion = await deleteTaskRecord(
      task.id,
      deleteBranches,
      expectedHeads,
      () => stopProjectSessions(projectIds),
    );
    if (!deletion) return false;
    forgetTerminalTitles(
      fullWorkspace.sessions
        .filter((session) => projectIds.includes(session.projectId))
        .map((session) => session.id),
    );
    deletion.warnings.forEach((warning) => notifyWarning(warning));
    if (leaving) {
      // Back to the project the task came from rather than the first rail project.
      const group = projectGroups.find((item) => item.id === task.groupId);
      const sources = [
        ...task.members.map((member) => member.sourceProjectId),
        group?.groupProjectId,
      ].filter(
        (id): id is string =>
          !!id && orderedProjects.some((project) => project.id === id),
      );
      // shortcut: reads sessions from before the finish run, so a settled session cleaned up during it can be picked and the project opens without one; resolve against the reloaded workspace if users report it.
      const target =
        sources.find((id) =>
          visibleSessions.some(
            (session) => session.id === lastSessionByProject.current[id],
          ),
        ) ?? sources[0];
      const session = target ? resumableSession(target) : undefined;
      if (session) lastSessionByProject.current[session.projectId] = session.id;
      setSelection({
        projectId: target ?? null,
        sessionId: session?.id ?? null,
      });
    }
    refreshBranches();
    return true;
  }
  async function deleteTask(
    confirmation: Extract<Confirmation, { kind: "task" }>,
  ) {
    if (
      !(await removeTask(
        confirmation.task,
        !!confirmation.deleteBranches,
        null,
      ))
    )
      return;
    returnFocusRef.current = addProjectRef.current;
    setConfirmation(null);
  }
  function finishTaskSubtitle(task: AgentTask) {
    const group = projectGroups.find((item) => item.id === task.groupId);
    const issue = kanbanIssueSessions.find((link) =>
      workspace.sessions.some(
        (session) =>
          session.id === link.sessionId && session.projectId === task.projectId,
      ),
    );
    return [group?.name, issue?.issueIdentifier, issue?.issueTitle]
      .filter(Boolean)
      .join(" · ");
  }
  async function openServiceAddress(
    projectId: string,
    service: ProjectService,
  ) {
    if (!service.url) return;
    const project = orderedProjects.find((item) => item.id === projectId);
    const failure = await openServiceUrl(
      service.url,
      projectId,
      project?.environment.kind === "ssh",
      s,
    );
    if (failure) notifyError(failure);
  }
  // shortcut: a saved session whose workspace reload fails returns null, leaving an extra favorite session
  // with no automation; return its id once saved if reload failures show up.
  // A favorite: closing its tab keeps the session the automation runs in.
  async function createAutomationSession(
    projectId: string,
    executable: string,
    name: string,
  ) {
    const session: AgentSession = {
      id: crypto.randomUUID(),
      projectId,
      name,
      customName: name,
      executable,
      args: defaultAgentArgs(settings.agentPresetArgs, executable),
      createdAt: new Date().toISOString(),
      favorite: true,
    };
    return (await execute(() => api.saveAgentSession(session))).ok
      ? session.id
      : null;
  }
  async function reopenSession(sessionId: string, launchOpen = false) {
    const target = workspace.sessions.find(
      (session) => session.id === sessionId,
    );
    if (!target) return false;
    if (!closedSessionIds.has(sessionId) && !hiddenSessionIds.has(sessionId))
      return selectSession(target, launchOpen);
    if (
      closing.current ||
      !(
        await execute(() => {
          if (sessionLaunchBlocked(current.current.workspace, target.projectId))
            throw new LocalizedOperationError(s.issueAgentProjectDisconnected);
          return api.setAgentSessionClosed(sessionId, false);
        })
      ).ok
    )
      return false;
    setHiddenSessionIds((current) => {
      const next = new Set(current);
      next.delete(sessionId);
      return next;
    });
    // Relaunching resumes the conversation linked to the session.
    return selectSession(target, true);
  }
  // The server runs automations in a detached session: opening must attach to it.
  // shortcut: success is the selection, not the attach, so a failed SSH attach still marks the run
  // seen; await the launch here if runs opened while the server is unreachable must stay unread.
  async function openAutomationSession(sessionId: string) {
    const projectId = workspace.sessions.find(
      (session) => session.id === sessionId,
    )?.projectId;
    return (
      (await reopenSession(sessionId, true)) &&
      !!projectId &&
      !sessionLaunchBlocked(current.current.workspace, projectId)
    );
  }
  // The session outlives its deleted issue: it returns to the rail like any session.
  function handleIssueDeleted(issueId: string) {
    const sessionId = kanbanIssueSessions.find(
      (link) => link.issueId === issueId,
    )?.sessionId;
    setDeletedIssueIds((current) => new Set(current).add(issueId));
    if (sessionId)
      setHiddenSessionIds((current) => {
        const next = new Set(current);
        next.delete(sessionId);
        return next;
      });
    void retry();
  }
  const selectedWorktreeProjectIds = (path: string) =>
    (selectedProject
      ? groupByProjectId.get(selectedProject.id)
      : undefined
    )?.worktrees.find((worktree) => worktree.path === path)?.projectIds ?? [];
  function prepareSessionRemoval(session: AgentSession) {
    const remaining = projectTabs(session.projectId).filter(
      (item) => item.id !== session.id,
    );
    if (selection.sessionId !== session.id) {
      returnFocusRef.current = selectedSession
        ? (sessionTabRefs.current.get(selectedSession.id) ??
          addSessionRef.current)
        : addSessionRef.current;
      return;
    }
    const next = remaining[0];
    if (next) {
      lastSessionByProject.current[session.projectId] = next.id;
      setSelection({ projectId: session.projectId, sessionId: next.id });
      returnFocusRef.current =
        sessionTabRefs.current.get(next.id) ?? addSessionRef.current;
    } else {
      delete lastSessionByProject.current[session.projectId];
      setSelection({ projectId: session.projectId, sessionId: null });
      returnFocusRef.current = addSessionRef.current;
    }
  }
  /** Resolves to whether the disconnection was attempted, even if it failed. */
  async function disconnectProject(project: AgentProject) {
    const transition = reserveSshTransition(project.id, false);
    if (!transition) return false;
    try {
      // The backend disconnects every project sharing this SSH connection.
      const affectsSelected =
        !!selectedProject &&
        (selectedProject.id === project.id ||
          (selectedProject.environment.kind === "ssh" &&
            project.environment.kind === "ssh" &&
            JSON.stringify(selectedProject.environment.ssh) ===
              JSON.stringify(project.environment.ssh)));
      if (affectsSelected && !(await prepareProjectNavigation(null, true)))
        return false;
      if (
        (await execute(() => api.setAgentProjectConnected(project.id, false)))
          .ok
      )
        setConfirmation((current) =>
          current?.kind === "disconnect" ? null : current,
        );
      return true;
    } finally {
      releaseSshTransition(transition);
    }
  }
  async function deleteWithoutServer(deletion: Deletion) {
    const projectId =
      deletion.kind === "project"
        ? deletion.project.id
        : deletion.kind === "group"
          ? groupDeletionProjectIds(deletion)[0]
          : deletion.session.projectId;
    // shortcut: only the first project's exact SSH connection is disconnected; group members on the same host with another identity file stay connected and the retry fails again, disconnect each distinct connection if users mix keys in one group.
    const project = workspace.projects.find((item) => item.id === projectId);
    // A partially failed disconnection still marks the project offline; the deletion re-checks it.
    if (project && (await disconnectProject(project)))
      await performAction(deletion);
  }
  // The dialog holds a group snapshot; worktree reconciliation can change its members meanwhile.
  const currentGroup = (group: AgentProjectGroup) =>
    projectGroups.find((item) => item.id === group.id) ?? group;
  async function performAction(
    requested: Exclude<Confirmation, { kind: "task" }> | Deletion,
  ) {
    if (requested.kind === "disconnect") {
      await disconnectProject(requested.project);
      return;
    }
    const action =
      requested.kind === "group"
        ? { ...requested, group: currentGroup(requested.group) }
        : requested;
    if (closing.current || isBusy()) return;
    if (
      (action.kind === "close" || action.kind === "session") &&
      pinnedSessionIds.has(action.session.id)
    )
      return;
    const leavesCurrentProject =
      (action.kind === "project" &&
        action.project.id === selectedProject?.id) ||
      (action.kind === "group" &&
        !!selectedProject &&
        groupDeletionProjectIds(action).includes(selectedProject.id)) ||
      (action.kind === "worktree" &&
        action.projects.some((project) => project.id === selectedProject?.id));
    if (leavesCurrentProject && !(await prepareProjectNavigation(null, true)))
      return;
    // shortcut: with the Git panel expanded the tabs are inert, so a rail close drops focus to body; restore it in the rail if keyboard users hit it.
    const transferNavigationFocus =
      action.kind === "session" ||
      (action.kind === "close" &&
        (selection.sessionId === action.session.id ||
          document.activeElement?.closest<HTMLElement>(
            ".agent-priority-sessions > li",
          )?.dataset.sessionId === action.session.id ||
          sessionTabRefs.current
            .get(action.session.id)
            ?.closest(".agent-session-tab-item")
            ?.contains(document.activeElement) === true));
    if (action.kind === "close") {
      setLaunchFailed(null);
      setHiddenSessionIds((current) => new Set(current).add(action.session.id));
      prepareSessionRemoval(action.session);
      if (transferNavigationFocus)
        setNavigationFocusRequest((value) => value + 1);
      setClosingSessionId(action.session.id);
    }
    if (action.kind === "restart") setStartingSessionId(action.session.id);
    const run = await execute(async () => {
      if (
        action.kind === "project" ||
        action.kind === "group" ||
        action.kind === "worktree" ||
        action.kind === "session" ||
        action.kind === "close"
      ) {
        const statuses = await api.listAgentStatuses();
        updateStatuses(statuses);
        const projectIds =
          action.kind === "worktree"
            ? action.projects.map((project) => project.id)
            : action.kind === "group"
              ? groupDeletionProjectIds(action)
              : [];
        const ids =
          action.kind === "project"
            ? fullWorkspace.sessions
                .filter((session) => session.projectId === action.project.id)
                .map((session) => session.id)
            : action.kind === "worktree" || action.kind === "group"
              ? fullWorkspace.sessions
                  .filter((session) => projectIds.includes(session.projectId))
                  .map((session) => session.id)
              : [action.session.id];
        const running = statuses.some(
          (status) =>
            ids.includes(status.sessionId) && status.state === "running",
        );
        if (action.kind === "worktree") await stopProjectSessions(projectIds);
        else if (action.kind !== "close" && running)
          throw new LocalizedOperationError(s.stopFirst);
        if (action.kind === "close" && running) {
          await api.stopAgentSession(action.session.id);
          await waitForExit(action.session.id);
        }
        if (action.kind === "project") {
          const restore = await handOverGroupMembership([action.project.id]);
          try {
            await api.deleteAgentProject(action.project.id);
          } catch (reason) {
            await restore();
            throw reason;
          }
        } else if (action.kind === "group") {
          const { retainedFolder } = await api.deleteAgentProjectGroup(
            action.group.id,
            !!action.deleteProjects,
          );
          if (retainedFolder)
            notifyWarning(s.groupFolderRetained(retainedFolder));
        } else if (action.kind === "worktree") {
          const restore = await handOverGroupMembership(
            action.projects.map((project) => project.id),
          );
          try {
            const merge = action.merge;
            // The rail snapshot can predate a commit, such as a resolved merge conflict.
            const current = merge
              ? (
                  await gitApi.readGitWorktrees(action.repositoryProjectId)
                ).find(
                  (worktree) =>
                    worktree.path === action.worktree.path &&
                    worktree.branch === merge.branch,
                )
              : undefined;
            const result = merge
              ? await gitApi.mergeGitWorktree(
                  action.repositoryProjectId,
                  { ...(current ?? action.worktree), branch: merge.branch },
                  merge.base,
                )
              : await gitApi.removeGitWorktree(
                  action.repositoryProjectId,
                  action.worktree,
                );
            forgetWorktree(action.repositoryProjectId, action.worktree.path);
            if (result.warning)
              notifyWarning(
                result.warning.trim() ||
                  gitStrings.operationCompletedWithWarning,
              );
          } catch (reason) {
            await restore();
            const failure = new Error(gitErrorMessage(reason));
            if (
              action.merge &&
              gitErrorCode(failure.message) === "mergeConflict"
            ) {
              // An unregistered worktree has no project to host the agent.
              if (projectIds.length > 0)
                setFailedMerge({
                  error: failure,
                  conflict: {
                    projectIds,
                    branch: action.merge.branch,
                    base: action.merge.base,
                  },
                });
              // The resolving agent must not open behind the modal confirmation.
              setConfirmation(null);
            }
            throw failure;
          }
        } else if (
          action.kind === "close" &&
          (action.session.favorite ||
            workspace.automationSessionIds?.includes(action.session.id) ||
            kanbanIssueSessions.some(
              (link) => link.sessionId === action.session.id,
            ))
        ) {
          await api.setAgentSessionClosed(action.session.id, true);
          return;
        } else {
          await api.deleteAgentSession(action.session.id);
        }
        forgetTerminalTitles(ids);
      } else {
        const statuses = await api.listAgentStatuses();
        updateStatuses(statuses);
        const status = statuses.find(
          (item) => item.sessionId === action.session.id,
        );
        if (status?.state === "running")
          await api.stopAgentSession(action.session.id);
        if (action.kind === "restart")
          await start(
            action.session,
            status?.state === "running"
              ? await waitForExit(action.session.id)
              : status,
          );
      }
    });
    if (action.kind === "restart") setStartingSessionId(null);
    if (
      !run.ok &&
      (requested.kind === "close" ||
        requested.kind === "session" ||
        requested.kind === "project" ||
        requested.kind === "group")
    )
      // The original object keeps `remoteStopConfirmation` identity matching.
      setFailedDeletion(requested);
    if (action.kind === "close") {
      if (run.outcome !== "done") {
        setHiddenSessionIds((current) => {
          const next = new Set(current);
          next.delete(action.session.id);
          return next;
        });
      }
      setClosingSessionId(null);
    }
    // A merged or removed worktree is gone even if the reload after it failed.
    if (run.ok || (action.kind === "worktree" && run.outcome === "done")) {
      if (action.kind === "project")
        returnFocusRef.current = addProjectRef.current;
      if (action.kind === "group") {
        if (
          selection.projectId &&
          groupDeletionProjectIds(action).includes(selection.projectId)
        )
          setSelection({ projectId: null, sessionId: null });
        returnFocusRef.current = addProjectRef.current;
        if (!action.deleteProjects)
          restoreProjectRailFocus({ projectId: action.group.projectIds[0] });
      }
      if (action.kind === "worktree") {
        const removedIds = new Set(
          action.projects.map((project) => project.id),
        );
        if (selection.projectId && removedIds.has(selection.projectId)) {
          const fallback =
            groupByProjectId
              .get(selection.projectId)
              ?.projectIds.find((id) => !removedIds.has(id)) ?? null;
          setSelection({ projectId: fallback, sessionId: null });
        }
        returnFocusRef.current = addProjectRef.current;
        refreshBranches();
      }
      if (action.kind === "session") {
        prepareSessionRemoval(action.session);
        if (transferNavigationFocus)
          setNavigationFocusRequest((value) => value + 1);
      }
      setConfirmation(null);
      if (action.kind === "restart") setFocusRequest((value) => value + 1);
    }
  }
  const disconnectIncomplete =
    confirmation?.kind === "disconnect" &&
    !!error &&
    (workspace.disconnectedProjectIds ?? []).includes(confirmation.project.id);
  const disconnectPending =
    confirmation?.kind === "disconnect" &&
    sshTransition?.projectId === confirmation.project.id &&
    !sshTransition.connected;
  const remoteStopConfirmation =
    !!remoteStopDeletion && confirmation === remoteStopDeletion;
  const confirmationText = confirmation
    ? confirmationDialogText(s, confirmation, {
        runningWorktreeSessions:
          confirmation.kind === "worktree"
            ? fullWorkspace.sessions.filter(
                (session) =>
                  confirmation.projects.some(
                    (project) => project.id === session.projectId,
                  ) && statusOf(session.id)?.state === "running",
              ).length
            : 0,
        disconnectIncomplete,
        remoteStopFailed: remoteStopConfirmation,
      })
    : null;
  function dismissConfirmation() {
    setError(null);
    setConfirmation(null);
  }
  const sessionActions = (session: AgentSession) => {
    const record = inbox.records[session.id];
    const snoozed = agentSnoozed(record, inbox.now);
    return (
      <>
        <AgentInboxActions
          settled={!snoozed && !!record?.settledAt}
          snoozed={snoozed}
          autoSettleNever={
            !agentAutoSettles(record, settings.autoSettleSessions)
          }
          onSettle={() => inbox.settle([session.id], s.sessionsSettled(1))}
          onUnsettle={() => inbox.unsettle([session.id])}
          onSnooze={(until) =>
            inbox.snooze(session.id, until, s.sessionSnoozed)
          }
          onCustomSnooze={() =>
            openForm({ kind: "snooze", session, fromMenu: true })
          }
          onWake={() => inbox.wake([session.id])}
          onAutoSettleChange={(never) => inbox.setAutoSettle(session.id, never)}
        />
        <AgentSessionActions
          session={session}
          pinnedSessionIds={pinnedSessionIds}
          running={statusOf(session.id)?.state === "running"}
          ssh={
            orderedProjects.find((project) => project.id === session.projectId)
              ?.environment.kind === "ssh"
          }
          onRename={(item) =>
            openForm({ kind: "session", session: item, fromMenu: true })
          }
          onTogglePin={toggleSessionPin}
          onToggleFavorite={toggleSessionFavorite}
          onAsk={ask}
        />
      </>
    );
  };
  const navigation = (
    <AgentProjectRail
      hidden={hidden}
      launcherOpen={launcherOpen}
      onLauncherOpenChange={setLauncherOpen}
      embedded={!!sidebarContainer}
      closing={closingSessionId !== null}
      serviceOperating={pendingServiceKeys.size > 0}
      savingFavorite={savingFavorite}
      movingProject={pendingGroupMove !== null}
      workspace={workspace}
      projects={filteredProjects}
      groups={filteredProjectGroups}
      projectGroups={projectGroups}
      worktreeGroups={worktreeGroups}
      orderedProjects={orderedProjects}
      railProjects={railProjects}
      sectionOrder={reconciledProjectSectionOrder}
      hiddenProjectCount={hiddenProjectCount}
      visibleSessions={visibleSessions}
      activeSessionId={boardSelected ? undefined : selectedSession?.id}
      selectedProjectId={railSelectedProjectId}
      branches={branches}
      collapsed={collapsed}
      onlyWithAgents={hideProjectsWithoutAgents}
      quickWorktreeLoadingProjectId={quickWorktree.loadingProjectId}
      startingSessionId={startingSessionId}
      statusOf={statusOf}
      isWorking={isWorking}
      attentionOf={attentionOf}
      statusLabel={statusLabel}
      sessionName={sessionName}
      hasLoaded={hasLoaded}
      loading={projectsLoading}
      refreshing={projectsRefreshing}
      disabled={disabled}
      navigationDisabled={navigationDisabled}
      reorderDisabled={projectReorderDisabled}
      returnFocusRef={returnFocusRef}
      addProjectRef={addProjectRef}
      onCollapsedChange={setCollapsed}
      onOnlyWithAgentsChange={updateHideProjectsWithoutAgents}
      onSelectProject={selectProject}
      onSelectSession={(session) => void selectSession(session)}
      pinnedSessionIds={pinnedSessionIds}
      onPinSession={pinSession}
      inbox={inbox}
      onOpenForm={openForm}
      onClone={() => {
        setCloneRecovery(null);
        openForm({ kind: "clone", fromMenu: true });
      }}
      onAsk={ask}
      onMoveProjectToGroup={(projectId, groupId) =>
        void moveProjectToGroup(projectId, groupId)
      }
      onDropProjectInGroup={(projectId, groupId) =>
        void updateProjectGroup(projectId, groupId)
      }
      onOpenExternalWorktree={openExternalWorktree}
      onRequestQuickWorktree={quickWorktree.open}
      onCreateSession={createSession}
      onOpenGroupOverview={openGroupOverview}
      onCreateGroupSession={createGroupSession}
      onCreateTask={(group, executable) => {
        setError(null);
        setTaskDialog({ groupId: group.id, failed: false, executable });
      }}
      onStartTaskServices={(task) => void startTaskServices(task)}
      onFinishTask={setFinishingTask}
      onStopTaskServices={stopTaskServices}
      tasksWithServices={tasksWithServices}
      onReorderProjects={reorderProjects}
      onSectionOrderChange={setProjectSectionOrder}
      onDeleteGroup={(group) => ask({ kind: "group", group, fromMenu: true })}
      onSaveProjectAppearance={(projectId, change) =>
        closing.current
          ? Promise.resolve(false)
          : saveProjectAppearance(
              projectId,
              change.color === null
                ? { ...change, color: resetColor(projectId) }
                : change,
            )
      }
      onSaveGroupAppearance={(groupId, change) =>
        closing.current
          ? Promise.resolve(false)
          : saveGroupAppearance(
              groupId,
              change.color === null
                ? { ...change, color: resetColor(groupId) }
                : change,
            )
      }
      sessionActions={sessionActions}
    />
  );
  // A Design board's project, or one to host a new board: worktrees too, never missing or disconnected.
  const availableDesignProject = (projectId: string) =>
    missingProjectIds.includes(projectId) ||
    (workspace.disconnectedProjectIds ?? []).includes(projectId)
      ? undefined
      : (groupOverviewProjects.find((project) => project.id === projectId) ??
        workspace.projects.find((project) => project.id === projectId));
  // Deleting a temporary task or worktree also deletes any boards it hosts.
  // Only called with the selected session's project: selectedTask is already its task.
  function designHostProject(projectId: string) {
    const hostId = selectedTask
      ? workspace.groups?.find((group) => group.id === selectedTask.groupId)
          ?.groupProjectId
      : (groupByProjectId.get(projectId)?.repositoryProjectId ?? projectId);
    return hostId ? availableDesignProject(hostId) : undefined;
  }
  const launchProjects = agentLaunchProjects(
    listedProjects,
    missingProjectIds,
    groupByProjectId,
    groupOverviewProjects,
  );
  const kanbanProjects = agentLaunchProjects(
    listedProjects,
    missingProjectIds,
    groupByProjectId,
    kanbanGroupOverviewProjects,
  );

  const content = (
    <>
      {desktop && !hidden && sshAddress && selectedProject && statusBarContainer
        ? createPortal(
            <AgentSshStatusControl
              s={s}
              sshAddress={sshAddress}
              selectedProject={selectedProject}
              selectedProjectDisconnected={selectedProjectDisconnected}
              sshState={sshState}
              sshActiveCount={sshActiveCount}
              sshTransition={sshTransition}
              disabled={disabled}
              handleSshForwardBusyChange={handleSshForwardBusyChange}
              toggleRef={sshControlRef}
              onToggle={() => {
                if (closing.current || isBusy() || sshTransitionRef.current)
                  return;
                if (selectedProjectDisconnected)
                  void connectProject(selectedProject.id);
                else {
                  returnFocusRef.current = sshControlRef.current;
                  ask({
                    kind: "disconnect",
                    project: selectedProject,
                    fromMenu: true,
                  });
                }
              }}
              servicesToggle={
                services.available && !boardSelected ? (
                  <button
                    ref={services.toggleRef}
                    type="button"
                    className="agent-ssh-toggle agent-services-toggle"
                    aria-pressed={services.open}
                    aria-controls={
                      services.open ? "agent-services-dock" : undefined
                    }
                    onClick={() => services.setView({ open: !services.open })}
                  >
                    <span
                      className={`agent-status-dot is-${services.runningCount > 0 ? "running" : "idle"}`}
                      aria-hidden="true"
                    />
                    {s.services} {services.runningCount}/{services.count}
                  </button>
                ) : null
              }
            />,
            statusBarContainer,
          )
        : null}
      <section
        ref={workspaceRef}
        tabIndex={-1}
        className="agent-workspace"
        data-launching={startingSessionId !== null || undefined}
        data-closing={closingSessionId !== null || undefined}
        data-service-operating={pendingServiceKeys.size > 0 || undefined}
        data-saving-favorite={savingFavorite || undefined}
        data-moving-project={pendingGroupMove !== null || undefined}
        hidden={hidden}
        aria-label={s.title}
      >
        {!desktop ? (
          <EmptyState
            description={s.desktop}
            fill
            icon={<TerminalSquare />}
            title={s.title}
          />
        ) : (
          <>
            {sidebarContainer
              ? createPortal(navigation, sidebarContainer)
              : navigation}
            <div className="agent-main">
              <AgentSessionTabs
                hidden={boardSelected}
                project={selectedProject}
                sessions={selectedProjectSessions}
                selectedSession={selectedSession}
                pinnedSessionIds={pinnedSessionIds}
                startingSessionId={startingSessionId}
                statusOf={statusOf}
                isWorking={isWorking}
                attentionOf={attentionOf}
                statusLabel={statusLabel}
                sessionName={sessionName}
                resumeMessage={selectedResumeMessage}
                tabReorder={tabReorder}
                disabled={disabled}
                navigationDisabled={navigationDisabled}
                disconnected={selectedProjectLaunchBlocked}
                gitPanelAvailable={projectToolsAvailable}
                gitPanelVisible={gitPanelVisible && !issueShown && !designShown}
                gitPanelButtonRef={gitPanelButtonRef}
                returnFocusRef={returnFocusRef}
                sessionTabRefs={sessionTabRefs}
                addSessionRef={addSessionRef}
                issuePanel={
                  issuePanelSession && projectToolsAvailable
                    ? {
                        identifier: activeIssueLink?.issueIdentifier ?? null,
                        visible: issueShown,
                      }
                    : null
                }
                issuePanelButtonRef={issuePanelButtonRef}
                onToggleIssuePanel={() => toggleIssuePanel()}
                designPanel={
                  issuePanelSession && projectToolsAvailable
                    ? { linked: !!activeDesignLink, visible: designShown }
                    : null
                }
                designPanelButtonRef={designPanelButtonRef}
                onToggleDesignPanel={toggleDesignPanel}
                onGitPanelVisibleChange={(visible) => {
                  if (issueShown) showGitInsteadOfIssue();
                  else if (designShown) showGitInsteadOfDesign();
                  else onGitPanelVisibleChange?.(visible);
                }}
                onSelectSession={(session) =>
                  void selectSession(session, closingSessionId === null)
                }
                onCloseSession={(session) =>
                  void performAction({ kind: "close", session })
                }
                onRenameSession={(session) =>
                  openForm({ kind: "session", session, fromMenu: true })
                }
                onCreateSession={createSession}
                onToggleSessionFavorite={toggleSessionFavorite}
                favoriteSessions={favoriteSessions}
                onReopenSession={(session) => void reopenSession(session.id)}
                sessionActions={sessionActions}
              />
              {kanbanOpened ? (
                <div className="agent-kanban" hidden={!kanbanSelected}>
                  <KanbanBoard
                    issueRequest={kanbanIssueRequest}
                    panel={{
                      container: gitPanelContainer ?? null,
                      visible: kanbanSelected,
                      hidden: boardIssuePanelHidden,
                      onShow: () => onBoardIssuePanelHiddenChange?.(false),
                      expanded: gitPanelExpanded,
                      onExpandedChange: (expanded) =>
                        onGitPanelExpandedChange?.(expanded),
                      onIssueOpenChange: onBoardIssuePanelChange,
                    }}
                  />
                </div>
              ) : null}
              {automationsOpened ? (
                <div className="agent-kanban" hidden={board !== "automations"}>
                  {/* shortcut: its saves are not in the close guard, so closing during an edit's SSH call can
                      leave the server's schedule newer than the list's; guard them if users report it. */}
                  <AutomationsBoard
                    automationState={automationState}
                    visible={automationsVisible}
                    projects={[
                      ...listedProjects.filter(
                        (project) => !missingProjectIds.includes(project.id),
                      ),
                      ...groupOverviewProjects,
                    ]}
                    sessions={workspace.sessions}
                    disconnectedProjectIds={
                      workspace.disconnectedProjectIds ?? []
                    }
                    blockedProjectIds={workspace.projects
                      .filter((project) =>
                        sessionLaunchBlocked(workspace, project.id),
                      )
                      .map((project) => project.id)}
                    onCreateSession={createAutomationSession}
                    onDeleteSession={async (sessionId) => {
                      await execute(() => api.deleteAgentSession(sessionId));
                    }}
                    onRenameSession={async (sessionId, name) => {
                      const session = workspace.sessions.find(
                        (item) => item.id === sessionId,
                      );
                      return (
                        !!session &&
                        (await saveSession({ ...session, customName: name }))
                      );
                    }}
                    onOpenSession={openAutomationSession}
                    connectingProjectId={
                      sshTransition?.connected
                        ? sshTransition.projectId
                        : undefined
                    }
                    onConnectProject={(projectId) =>
                      void connectProject(projectId)
                    }
                    onAddSshProject={() =>
                      openForm({
                        kind: "project",
                        environment: { kind: "ssh", distribution: null },
                      })
                    }
                    onServerReached={() => void retry()}
                    onAutomationDeleted={(sessionId) => {
                      setHiddenSessionIds((current) => {
                        const next = new Set(current);
                        next.delete(sessionId);
                        return next;
                      });
                      void retry();
                    }}
                  />
                </div>
              ) : null}
              {designOpened ? (
                <div className="agent-kanban" hidden={board !== "design"}>
                  <DesignWorkspace
                    visible={!hidden && board === "design"}
                    sessions={fullWorkspace.sessions}
                    projects={workspace.projects}
                    unavailableProjectIds={
                      new Set(
                        fullWorkspace.projects
                          .filter(
                            (project) =>
                              missingProjectIds.includes(project.id) ||
                              sessionLaunchBlocked(fullWorkspace, project.id),
                          )
                          .map((project) => project.id),
                      )
                    }
                    statusOf={statusOf}
                    startingSessionId={startingSessionId}
                    onStart={(session) => void launch(session, false)}
                    onStop={async (sessionId) => {
                      await api.stopAgentSession(sessionId);
                      await waitForExit(sessionId);
                    }}
                    onSessionsChange={retry}
                    sessionRequest={designSessionRequest}
                    onDisplayedSessionChange={setDesignSessionId}
                    boardSessions={fullWorkspace.designBoardSessions ?? []}
                    sessionName={sessionName}
                    onOpenSession={(sessionId) => void reopenSession(sessionId)}
                    launchProjects={launchProjects.filter(
                      (project) => !sessionLaunchBlocked(workspace, project.id),
                    )}
                    overviewProjectIds={groupProjectIds}
                    boardProject={availableDesignProject}
                    onStartAgent={startDesignAgent}
                    dormantProjectIds={workspace.dormantProjectIds ?? []}
                    onConnectProject={connectProject}
                    registerTransitionGuard={registerTransitionGuard}
                    renderTerminal={(session, visible) => {
                      const environment = fullWorkspace.projects.find(
                        (project) => project.id === session.projectId,
                      )?.environment;
                      return (
                        <AgentTerminal
                          sessionId={session.id}
                          name={sessionName(session)}
                          state={statusOf(session.id)?.state ?? "idle"}
                          visible={visible}
                          runRevision={revisions[session.id] ?? 0}
                          focusRequest={null}
                          remote={environment?.kind === "ssh"}
                          executable={session.executable}
                          imagePasteSequence={
                            environment &&
                            agentImagePasteSequence(
                              session.executable,
                              environment,
                              navigator.platform,
                            )
                          }
                          notice={sessionNotice(session)}
                        />
                      );
                    }}
                  />
                </div>
              ) : null}
              <div className="agent-surface" hidden={boardSelected}>
                {!hasLoaded ? (
                  loading ? (
                    <div
                      className="agent-loading-state"
                      role="status"
                      aria-label={s.loading}
                    >
                      <LoaderCircle
                        size={14}
                        className="app-loading-spinner"
                        aria-hidden="true"
                      />
                    </div>
                  ) : null
                ) : !selectedSession ? (
                  <EmptyState
                    actions={
                      selectedProject && selectedProjectLaunchBlocked ? (
                        connectButton(selectedProject.id)
                      ) : selectedProject &&
                        selectedProjectSessions.length === 0 ? (
                        <NewSessionMenu
                          prominent
                          projectName={selectedProject.name}
                          disabled={disabled}
                          returnFocusRef={returnFocusRef}
                          triggerRef={addSessionRef}
                          onPreset={(preset) =>
                            void createSession(selectedProject, preset)
                          }
                        />
                      ) : !projectToolsAvailable ? (
                        <>
                          <Button
                            disabled={disabled}
                            startIcon={<FolderDown />}
                            onClick={() => {
                              setCloneRecovery(null);
                              openForm({ kind: "clone" });
                            }}
                          >
                            {s.cloneRepository}
                          </Button>
                          <Button
                            variant="primary"
                            disabled={disabled}
                            startIcon={<Folder />}
                            onClick={() => openForm({ kind: "project" })}
                          >
                            {s.openRepository}
                          </Button>
                        </>
                      ) : undefined
                    }
                    description={
                      selectedProjectLaunchBlocked
                        ? s.projectDisconnectedBody
                        : selectedProject
                          ? s.chooseSession
                          : s.emptyBody
                    }
                    fill
                    icon={<TerminalSquare />}
                    title={selectedProject?.name ?? s.title}
                  />
                ) : null}
              </div>
              <div
                className="agent-terminal-stack"
                hidden={boardSelected || !selectedSession}
              >
                {terminalSessions.map((session) => {
                  const environment = workspace.projects.find(
                    (project) => project.id === session.projectId,
                  )!.environment;
                  const visible =
                    !hidden &&
                    !boardSelected &&
                    selectedSession?.id === session.id;
                  const status = statusOf(session.id);
                  const group = workspace.groups?.find(
                    (item) => item.groupProjectId === session.projectId,
                  );
                  // A task folder holds its member worktrees under their folder name, like a group's links.
                  const memberIds =
                    group?.projectIds ??
                    tasks
                      .find((task) => task.projectId === session.projectId)
                      ?.members.map((member) => member.worktreeProjectId);
                  return session.kind === "conversation" ? (
                    <AgentConversation
                      key={session.id}
                      sessionId={session.id}
                      projectId={session.projectId}
                      // shortcut: assumes each member's link exists; a real folder of that name in the group folder, or a failed link, makes `@<folder>/…` point elsewhere. Have the backend report created links if that bites.
                      mentionRoots={
                        memberIds &&
                        groupMentionRoots(
                          memberIds.flatMap((id) =>
                            workspace.projects.filter(
                              (project) => project.id === id,
                            ),
                          ),
                        )
                      }
                      name={sessionName(session)}
                      peerName={(title) => peerName(title, session.id)}
                      state={status?.state ?? "idle"}
                      resumable={status?.resume === "linked"}
                      starting={startingSessionId === session.id}
                      visible={visible}
                      runRevision={revisions[session.id] ?? 0}
                      focusRequest={
                        selectedSession?.id === session.id
                          ? selectedFocusRequest
                          : null
                      }
                      onStart={() => void launch(session)}
                      onRestart={() =>
                        void performAction({ kind: "restart", session })
                      }
                      notice={sessionNotice(session)}
                      remote={environment.kind === "ssh"}
                    />
                  ) : (
                    <AgentTerminal
                      key={session.id}
                      sessionId={session.id}
                      name={sessionName(session)}
                      onTitleChange={updateTerminalTitle}
                      state={status?.state ?? "idle"}
                      visible={visible}
                      runRevision={revisions[session.id] ?? 0}
                      focusRequest={
                        selectedSession?.id === session.id
                          ? selectedFocusRequest
                          : null
                      }
                      remote={environment.kind === "ssh"}
                      executable={session.executable}
                      imagePasteSequence={agentImagePasteSequence(
                        session.executable,
                        environment,
                        navigator.platform,
                      )}
                      notice={sessionNotice(session)}
                    />
                  );
                })}
              </div>
              {services.open &&
              services.selectedSource &&
              services.selectedService ? (
                <ProjectServicesDock
                  id="agent-services-dock"
                  hidden={boardSelected}
                  onClose={() => {
                    services.setView({ open: false });
                    services.toggleRef.current?.focus();
                  }}
                >
                  <ProjectServicesPanel
                    sections={services.sources.map((source) => ({
                      projectId: source.project.id,
                      projectName: source.task
                        ? s.taskSection(source.task.branch)
                        : source.name,
                      services: source.services,
                      launchableServiceIds: source.launchableServiceIds,
                      sessions: source.sessions,
                      serviceBranches: source.serviceBranches,
                      serviceCalls: source.serviceCalls,
                      disconnected: source.disconnected,
                      portOffset: source.task?.portOffset,
                    }))}
                    statuses={workspace.statuses}
                    pendingServiceKeys={pendingServiceKeys}
                    grouped={services.key !== selectedProject?.id}
                    selectedServiceKey={projectServiceKey(
                      services.selectedSource.project.id,
                      services.selectedService.id,
                    )}
                    disabled={disabled}
                    connectAction={connectButton}
                    onOpenUrl={(projectId, service) =>
                      void openServiceAddress(projectId, service)
                    }
                    onShowQr={(projectId, service) => {
                      const task = services.sources.find(
                        (source) => source.project.id === projectId,
                      )?.task;
                      if (service.url)
                        setServiceQr({
                          label: service.label,
                          context: task?.branch,
                          url: service.url,
                        });
                    }}
                    orphanLabels={services.orphans.map((run) => run.label)}
                    onStopOrphans={() => void execute(services.stopOrphans)}
                    onServiceChange={(projectId, serviceId) => {
                      services.setView({ projectId, serviceId });
                      setServiceFocusRequest((value) => (value ?? 0) + 1);
                    }}
                    onStartServices={(projectId, started) =>
                      services.requestStart({
                        kind: "start",
                        projectId,
                        services: started,
                      })
                    }
                    onStopServices={(projectId, stopped) => {
                      setFailedConnectProjectId(null);
                      setLaunchFailed(null);
                      void stopServices(
                        projectId,
                        stopped.map((service) => service.id),
                      );
                    }}
                    onRestartService={(projectId, service) =>
                      services.requestStart({
                        kind: "restart",
                        projectId,
                        services: [service],
                      })
                    }
                    terminal={
                      services.selectedSession ? (
                        <AgentTerminal
                          sessionId={services.selectedSession.id}
                          name={services.selectedService.label}
                          state={services.selectedStatus?.state ?? "idle"}
                          visible={!hidden && !boardSelected}
                          runRevision={
                            revisions[services.selectedSession.id] ?? 0
                          }
                          focusRequest={serviceFocusRequest}
                          remote
                        />
                      ) : undefined
                    }
                  />
                </ProjectServicesDock>
              ) : null}
            </div>
          </>
        )}
      </section>
      {gitPanelContainer
        ? createPortal(
            <>
              <GitPanel
                project={selectedProject}
                projects={workspace.projects}
                disconnected={selectedProjectDisconnected}
                dormant={selectedProjectDormant}
                connectAction={
                  selectedProject && selectedProjectDisconnected
                    ? connectButton(selectedProject.id)
                    : undefined
                }
                projectsLoading={!hasLoaded && !loadError}
                projectsError={!hasLoaded ? loadError : null}
                branchRevision={branchRevision}
                visible={
                  !hidden &&
                  !boardSelected &&
                  gitPanelVisible &&
                  projectToolsAvailable &&
                  !selectedOverview &&
                  !issueShown &&
                  !designShown
                }
                expanded={gitPanelExpanded}
                onClose={() => onGitPanelVisibleChange?.(false)}
                onExpandedChange={onGitPanelExpandedChange}
                onRetryProjects={() => void retry()}
                openFileRequest={openFileRequest}
                onOpenFileRequestHandled={(id) =>
                  setOpenFileRequest((request) =>
                    request?.id === id ? null : request,
                  )
                }
                onOpenFile={(path) => {
                  if (selectedProject)
                    setOpenFileRequest({
                      id: ++openFileRequestId.current,
                      path,
                      projectId: selectedProject.id,
                      // The reveal moves focus to the editor; the Git view that held it is hidden.
                      selection: { line: 1, start: 0, end: 0 },
                      // shortcut: image previews mount no editor, so focus is still lost; add a fallback target if keyboard users open images here.
                    });
                }}
                onOpenProjectById={(projectId) => {
                  const target = workspace.projects.find(
                    (project) => project.id === projectId,
                  );
                  if (target) selectProject(target);
                }}
                onOpenExternalWorktree={(worktree) => {
                  if (selectedProject)
                    void openExternalWorktree(selectedProject.id, {
                      ...worktree,
                      projectIds: [],
                    });
                }}
                onWorktreeCreated={openWorktree}
                onWorktreeRemoved={(worktree) => {
                  const group = selectedProject
                    ? groupByProjectId.get(selectedProject.id)
                    : undefined;
                  if (group)
                    forgetWorktree(group.repositoryProjectId, worktree.path);
                }}
                worktreeRunningSessions={(worktree) => {
                  const projectIds = selectedWorktreeProjectIds(worktree.path);
                  return fullWorkspace.sessions.filter(
                    (session) =>
                      projectIds.includes(session.projectId) &&
                      statusOf(session.id)?.state === "running",
                  ).length;
                }}
                onStopWorktreeSessions={(worktree) =>
                  stopProjectSessions(selectedWorktreeProjectIds(worktree.path))
                }
                worktreeProjectIds={(worktree) =>
                  selectedWorktreeProjectIds(worktree.path)
                }
                onResolveMergeConflict={requestMergeResolution}
                onPrepareWorktreeRemoval={(worktree) =>
                  handOverGroupMembership(
                    selectedWorktreeProjectIds(worktree.path),
                  )
                }
                onMutation={refreshBranches}
                onBranchRead={observeBranch}
                registerProjectNavigationGuard={registerProjectNavigationGuard}
                registerTransitionGuard={registerTransitionGuard}
                commentTargets={commentTargets}
                activeAgentTarget={activeAgentTarget}
                onAgentInput={focusAgentInput}
                forgeLoginRevision={forgeLoginRevision}
                onForgeLogin={startSelectedForgeLogin}
              />
              {selectedOverview ? (
                <ProjectGroupPanel
                  key={selectedOverview.key}
                  groupName={selectedOverview.name}
                  members={orderedProjects.filter((project) =>
                    selectedOverview.memberIds.includes(project.id),
                  )}
                  disconnectedProjectIds={
                    workspace.disconnectedProjectIds ?? []
                  }
                  connectAction={connectButton}
                  workingSessions={workspace.sessions.filter(
                    (session) =>
                      (session.projectId === selectedOverview.projectId ||
                        selectedOverview.memberIds.includes(
                          session.projectId,
                        )) &&
                      isWorking(session.id),
                  )}
                  commentTargets={runningAgentTargets.filter(
                    (target) =>
                      target.projectId === selectedOverview.projectId ||
                      selectedOverview.memberIds.includes(target.projectId),
                  )}
                  activeAgentTarget={activeAgentTarget}
                  onAgentInput={focusAgentInput}
                  onOpenFile={(projectId, path) =>
                    void openFoundFile({
                      projectId,
                      path,
                      // The reveal moves focus to the editor; the overview row that held it is gone.
                      selection: { line: 1, start: 0, end: 0 },
                    })
                  }
                  visible={
                    !hidden &&
                    !boardSelected &&
                    gitPanelVisible &&
                    !issueShown &&
                    !designShown
                  }
                  expanded={gitPanelExpanded}
                  onExpandedChange={onGitPanelExpandedChange}
                  onClose={() => onGitPanelVisibleChange?.(false)}
                  onMutation={refreshBranches}
                  onBranchRead={observeBranch}
                  onSelectProject={(projectId) => {
                    const target = workspace.projects.find(
                      (project) => project.id === projectId,
                    );
                    if (target) selectProject(target);
                  }}
                  forgeLoginRevision={forgeLoginRevision}
                  onForgeLogin={startSelectedForgeLogin}
                  initialView={overviewViews.current.get(selectedOverview.key)}
                  onViewChange={(view) =>
                    overviewViews.current.set(selectedOverview.key, view)
                  }
                  task={
                    selectedTask && {
                      id: selectedTask.id,
                      onFinish: () => setFinishingTask(selectedTask),
                      finishing: finishingTask?.id === selectedTask.id,
                    }
                  }
                />
              ) : null}
              {issueShown && issuePanelSession ? (
                <KanbanIssuePanel
                  sessionId={issuePanelSession.id}
                  projectId={
                    groupByProjectId.get(issuePanelSession.projectId)
                      ?.repositoryProjectId ?? issuePanelSession.projectId
                  }
                  selection={
                    activeIssueLink
                      ? {
                          id: activeIssueLink.issueId,
                          identifier: activeIssueLink.issueIdentifier,
                          source: activeIssueLink.source,
                        }
                      : null
                  }
                  expanded={gitPanelExpanded}
                  onExpandedChange={(expanded) =>
                    onGitPanelExpandedChange?.(expanded)
                  }
                  onClose={() => closeIssuePanel()}
                  onDeleted={() => {
                    showGitInsteadOfIssue();
                    if (gitPanelExpanded) onGitPanelExpandedChange?.(false);
                    focusGitPanelButton();
                  }}
                  onOpenInKanban={openIssueInKanban}
                />
              ) : null}
              {designPanelSessions.map((session) => {
                const shown =
                  designShown && session.id === issuePanelSession?.id;
                return (
                  <DesignSessionPanel
                    key={session.id}
                    hidden={!shown}
                    sessionId={session.id}
                    projectId={
                      groupByProjectId.get(session.projectId)
                        ?.repositoryProjectId ?? session.projectId
                    }
                    boardId={designBoardIds.get(session.id) ?? null}
                    projects={workspace.projects}
                    hostProject={designHostProject(session.projectId)}
                    visible={shown && !hidden && projectToolsAvailable}
                    onLinkChange={() => void retry()}
                    onOpenBoard={(board) => openDesignBoard(board.sessionId)}
                    onClose={closeDesignPanel}
                  />
                );
              })}
            </>,
            gitPanelContainer,
          )
        : null}
      {quickOpen && selectedProject && !selectedProjectDisconnected
        ? createPortal(
            <QuickOpenDialog
              roots={searchRoots}
              onClose={() => setQuickOpen(false)}
              onSelect={(projectId, path) =>
                void openFoundFile({ projectId, path })
              }
            />,
            document.body,
          )
        : null}
      {projectSearch && selectedProject && !selectedProjectDisconnected
        ? createPortal(
            <ProjectSearchDialog
              roots={searchRoots}
              initialQuery={
                projectSearch.selectionQuery ?? lastProjectSearch.query
              }
              initialOptions={lastProjectSearch.options}
              onClose={() => setProjectSearch(null)}
              onStateChange={setLastProjectSearch}
              onSelect={({ projectId, path, line, start, end }) =>
                void openFoundFile({
                  projectId,
                  path,
                  selection: { line, start, end },
                })
              }
            />,
            document.body,
          )
        : null}
      {form
        ? createPortal(
            form.kind === "project" ? (
              <AgentProjectForm
                // A link opened over an open form replaces its draft.
                key={form.prefill?.linkId}
                returnFocusRef={form.fromMenu ? returnFocusRef : undefined}
                project={form.project}
                environment={form.environment}
                prefill={form.prefill}
                projects={workspace.projects}
                groups={projectGroups}
                hasSessions={fullWorkspace.sessions.some(
                  (session) => session.projectId === form.project?.id,
                )}
                groupLocked={projectGroups.some((group) =>
                  group.projectIds.includes(form.project?.id ?? ""),
                )}
                linearLinkable={
                  !form.project ||
                  (!groupProjectIds.has(form.project.id) &&
                    (groupByProjectId.get(form.project.id)
                      ?.repositoryProjectId ?? form.project.id) ===
                      form.project.id)
                }
                linearProjectLinks={workspace.linearProjectLinks ?? []}
                busy={disabled}
                onCancel={() => {
                  if (!disabled) setForm(null);
                }}
                onSave={saveProject}
                onSaveMany={saveProjects}
              />
            ) : form.kind === "group" ? (
              <AgentProjectGroupForm
                returnFocusRef={form.fromMenu ? returnFocusRef : undefined}
                group={form.group}
                environment={
                  workspace.projects.find(
                    (project) => project.id === form.group?.groupProjectId,
                  )?.environment
                }
                projects={railProjects.filter(
                  (project) =>
                    !missingProjectIds.includes(project.id) ||
                    !!form.group?.projectIds.includes(project.id),
                )}
                busy={disabled}
                onCancel={() => {
                  if (!disabled) setForm(null);
                }}
                onSave={saveProjectGroup}
              />
            ) : form.kind === "session" ? (
              <AgentSessionForm
                returnFocusRef={form.fromMenu ? returnFocusRef : undefined}
                session={form.session}
                currentName={sessionName(form.session)}
                busy={disabled}
                onCancel={() => {
                  if (!disabled) setForm(null);
                }}
                onSave={(customName) =>
                  void renameSession(form.session.id, customName)
                }
              />
            ) : form.kind === "snooze" ? (
              <AgentSnoozeForm
                returnFocusRef={returnFocusRef}
                busy={false}
                onCancel={() => setForm(null)}
                onSnooze={(until) => {
                  inbox.snooze(form.session.id, until, s.sessionSnoozed);
                  setForm(null);
                }}
              />
            ) : (
              <GitCloneForm
                returnFocusRef={form.fromMenu ? returnFocusRef : undefined}
                projects={workspace.projects}
                busy={disabled}
                recovery={cloneRecovery}
                onCancel={() => {
                  if (!disabled) {
                    setForm(null);
                    setCloneRecovery(null);
                  }
                }}
                onClone={cloneProject}
                onOpenPreserved={openPreservedClone}
              />
            ),
            document.body,
          )
        : null}
      {!hidden && quickWorktree.draft
        ? createPortal(
            <GitWorktreeDialog
              request={quickWorktree.draft.request}
              busy={busy}
              changed={false}
              description={`${gitStrings.currentBranch} : ${quickWorktree.draft.base}`}
              returnFocusRef={returnFocusRef}
              onBranchChange={quickWorktree.changeBranch}
              onChange={quickWorktree.change}
              onCancel={() => {
                if (!busy) {
                  setError(null);
                  quickWorktree.close();
                }
              }}
              onCreate={() => void quickWorktree.create()}
            />,
            document.body,
          )
        : null}
      {!hidden && mergeRequest
        ? createPortal(
            <MergeConflictDialog
              {...mergeRequest}
              sessions={workspace.sessions}
              disabled={disabled}
              onCancel={() => {
                const [projectId] = mergeRequest.conflict.projectIds;
                cancelMergeResolution();
                // Opened from a notification that is gone by now: the dialog has no opener to restore.
                restoreProjectRailFocus({
                  projectId:
                    groupByProjectId.get(projectId)?.repositoryProjectId ??
                    projectId,
                });
              }}
              onConfirm={resolveMergeConflict}
            />,
            document.body,
          )
        : null}
      {confirmation && confirmationText
        ? createPortal(
            <ConfirmationDialog
              returnFocusRef={
                confirmation.fromMenu ? returnFocusRef : undefined
              }
              title={confirmationText.title}
              description={confirmationText.description}
              cancelLabel={disconnectIncomplete ? s.dismiss : s.cancel}
              closeLabel={disconnectIncomplete ? s.dismiss : s.cancel}
              confirmLabel={confirmationText.confirmLabel}
              confirmPending={busy || disconnectPending}
              confirmVariant={disconnectIncomplete ? "primary" : "danger"}
              cancelDisabled={disabled}
              confirmDisabled={disabled}
              onCancel={() => {
                if (!disabled) {
                  if (disconnectIncomplete) dismissConfirmation();
                  else setConfirmation(null);
                }
              }}
              onConfirm={() => {
                if (disconnectIncomplete) dismissConfirmation();
                else if (remoteStopConfirmation && remoteStopDeletion)
                  void deleteWithoutServer(remoteStopDeletion);
                else if (confirmation.kind === "task")
                  void deleteTask(confirmation);
                else void performAction(confirmation);
              }}
            >
              {confirmation.kind === "task" ? (
                <label className="confirmation-dialog-option">
                  <Checkbox
                    checked={!!confirmation.deleteBranches}
                    disabled={disabled}
                    onCheckedChange={(deleteBranches) =>
                      setConfirmation({ ...confirmation, deleteBranches })
                    }
                  />
                  {s.deleteTaskBranches(confirmation.task.branch)}
                </label>
              ) : null}
              {confirmation.kind === "group" &&
              currentGroup(confirmation.group).projectIds.length > 0 &&
              !remoteStopConfirmation ? (
                <label className="confirmation-dialog-option">
                  <Checkbox
                    checked={!!confirmation.deleteProjects}
                    disabled={disabled}
                    onCheckedChange={(deleteProjects) =>
                      setConfirmation({ ...confirmation, deleteProjects })
                    }
                  />
                  {s.deleteGroupProjects(
                    currentGroup(confirmation.group).projectIds.length,
                  )}
                </label>
              ) : null}
            </ConfirmationDialog>,
            document.body,
          )
        : null}
      {desktop ? (
        <SessionCreateRequestDialog
          projects={workspace.projects}
          sessions={workspace.sessions}
          sessionName={sessionName}
          disabled={disabled}
          onApprove={startRequestedAgent}
        />
      ) : null}
      {services.trustRequest ? (
        <AgentServiceTrustDialog
          services={
            services.sources.find(
              (source) =>
                source.project.id === services.trustRequest?.projectId,
            )?.trustServices
          }
          pending={services.trustPending}
          onCancel={services.cancelTrust}
          onConfirm={() => void services.confirmTrust()}
        />
      ) : null}
      {serviceQr ? (
        <ServiceQrDialog
          label={serviceQr.label}
          context={serviceQr.context}
          url={serviceQr.url}
          onClose={() => setServiceQr(null)}
        />
      ) : null}
      {!hidden && taskGroup
        ? createPortal(
            <TaskDialog
              group={taskGroup}
              members={taskGroup.projectIds.flatMap((id) =>
                orderedProjects.filter((project) => project.id === id),
              )}
              tasks={tasks.filter((task) => task.groupId === taskGroup.id)}
              branches={branches}
              disconnectedProjectIds={workspace.disconnectedProjectIds}
              pending={busy}
              error={
                !taskDialog?.failed
                  ? null
                  : // The backend's own sentence is the only one naming the failing repository.
                    error && workspaceErrorMessage === s.operationGenericError
                    ? error.message
                    : workspaceErrorMessage
              }
              // An issue opens it from Kanban: the dialog returns focus to that opener, not a stale rail control.
              returnFocusRef={taskDialog?.issue ? undefined : returnFocusRef}
              issue={
                taskDialog?.issue && {
                  branch: taskDialog.issue.request.issue.branchName,
                  subtitle: `${taskDialog.issue.request.issue.identifier} · ${taskDialog.issue.request.issue.title}`,
                  executable: taskDialog.issue.request.executable,
                }
              }
              executable={taskDialog?.executable}
              onCancel={() => {
                if (busy) return;
                if (taskDialog?.failed) setError(null);
                taskDialog?.issue?.settle(Promise.resolve());
                setTaskDialog(null);
              }}
              onEdit={() => {
                setError(null);
                setTaskDialog(
                  (current) => current && { ...current, failed: false },
                );
              }}
              onCreate={(request) => void createTask(request)}
            />,
            document.body,
          )
        : null}
      {!hidden && finishingTask
        ? createPortal(
            <TaskFinishDialog
              key={finishingTask.id}
              task={finishingTask}
              subtitle={finishTaskSubtitle(finishingTask)}
              projects={workspace.projects}
              agent={
                runningAgentTargets.find(
                  (target) => target.projectId === finishingTask.projectId,
                ) ?? null
              }
              onRemove={(deleteBranches, expectedHeads) =>
                removeTask(finishingTask, deleteBranches, expectedHeads)
              }
              onRunningChange={(running) => {
                finishRunning.current = running;
              }}
              onClose={() => setFinishingTask(null)}
            />,
            document.body,
          )
        : null}
    </>
  );
  return (
    <KanbanControllerProvider
      enabled={kanbanOpened}
      visible={!hidden && (kanbanSelected || issueShown)}
      // Every non-group project, task folders included, so an issue in one keeps its project.
      projects={orderedProjects.filter(
        (project) =>
          !groupProjectIds.has(project.id) &&
          !missingProjectIds.includes(project.id),
      )}
      kanbanProjects={kanbanProjects}
      overviewProjectIds={groupProjectIds}
      taskProjectIds={taskProjectIds}
      linearProjectLinks={workspace.linearProjectLinks ?? []}
      issueSessions={kanbanIssueSessions}
      sessions={workspace.sessions}
      statuses={workspace.statuses}
      closedSessionIds={closedSessionIds}
      terminalTitles={terminalTitles}
      onOpenProject={(projectId) => {
        const target = workspace.projects.find(
          (project) => project.id === projectId,
        );
        if (target) void selectProject(target);
      }}
      onEditProject={(projectId, returnFocus) => {
        const project = workspace.projects.find(({ id }) => id === projectId);
        if (!project) return;
        returnFocusRef.current = returnFocus;
        openForm({ kind: "project", project, fromMenu: true });
      }}
      onPrepareProject={async (projectId) => {
        const group = current.current.workspace.groups?.find(
          (item) =>
            !item.groupProjectId && groupOverviewProjectId(item) === projectId,
        );
        if (!group) return;
        await api.prepareAgentGroupProject(group.id);
        // shortcut: a reload already running only queues this one, so an overlapping second preparation may start its agent while busy; await the queued reload if it shows up.
        await retry();
      }}
      onOpenSession={(sessionId) => void reopenSession(sessionId)}
      onIssueDeleted={handleIssueDeleted}
      // The session link moved to the Linear issue: reload, nothing to release.
      onIssueTransferred={() => void retry()}
      // shortcut: the worktree and service-trust dialogs ignore `loading`, so a submit during this background reload is silently refused; disable them on `loading` if users hit it.
      onLinkedIssueRenamed={() => void refresh()}
      onStartIssueAgent={startIssueAgent}
      onStartIssueTask={startIssueTask}
      // Only a failed mutation rejects: the controller goes on after a failed reload.
      onLinkSessionIssue={async (sessionId, issue) => {
        if (closing.current)
          throw new LocalizedOperationError(s.issueAgentBusy);
        await api.linkAgentSessionKanbanIssue(sessionId, issue);
        void retry();
      }}
      onUnlinkSessionIssue={async (sessionId) => {
        if (closing.current)
          throw new LocalizedOperationError(s.issueAgentBusy);
        await api.unlinkAgentSessionIssue(sessionId);
        void retry();
      }}
    >
      {content}
    </KanbanControllerProvider>
  );
}
