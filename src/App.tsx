import "./App.css";
import {
  AArrowDown,
  AArrowUp,
  CalendarClock,
  FileText,
  House,
  Keyboard,
  ListTodo,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Settings,
  SquareKanban,
  SquarePen,
  Sun,
  Type,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import { flushSync } from "react-dom";
import {
  ActivityBar,
  ActivityBarItem,
  ReorderableActivityItems,
} from "./components/ActivityBar";
import { AppTitleBar } from "./components/AppTitleBar";
import type {
  AgentBoard,
  AgentBoardRequest,
  AgentLocation,
  AgentLocationRequest,
  AgentProjectLinkRequest,
  AgentSessionRequest,
  AgentTransitionGuard,
} from "./components/agents/AgentWorkspace";
import { useAgentStrings } from "./components/agents/agentStrings";
import { readKanbanSelected } from "./components/agents/agentWorkspaceStorage";
import { EditorPane } from "./components/EditorPane";
import {
  CommandPalette,
  type PaletteCommand,
} from "./components/CommandPalette";
import { NoteBrowser } from "./components/NoteBrowser";
import { ResizableWorkspace } from "./components/ResizableWorkspace";
import { Sidebar } from "./components/Sidebar";
import {
  SettingsModal,
  type SettingsSection,
} from "./components/SettingsModal";
import { StatusBar } from "./components/StatusBar";
import { TaskBoard } from "./components/tasks/TaskBoard";
import { TaskLinkedNoteEditor } from "./components/tasks/TaskLinkedNoteEditor";
import {
  isNoteCollectionView,
  normalizeLibraryView,
  type LibraryView,
} from "./domain/library";
import { parseRecentCommands, rememberCommand } from "./domain/commandPalette";
import {
  listenAgentNotificationActivated,
  takeAgentNotificationActivation,
} from "./data/agentAttentionApi";
import { listenOpenSettings } from "./data/appMenuApi";
import {
  listenProjectLinkOpened,
  takeProjectLink,
} from "./data/projectLinkApi";
import { readPreference, writePreference } from "./data/localStoragePreference";
import type { KanbanIssueSelection } from "./domain/kanban";
import type { Note } from "./domain/notes";
import { selectStatusBarSaveStateText } from "./domain/saveStatus";
import { agentTextSizeOptions, defaultAppSettings } from "./data/settingsApi";
import { notifyError } from "./notifications";
import { useI18n } from "./i18n";
import { useKanbanIssueRequestNotifications } from "./hooks/useKanbanIssueRequests";
import { useNotesController } from "./hooks/useNotesController";
import { useTasksController } from "./hooks/useTasksController";
import type { NavigationResult } from "./domain/navigationHistory";
import { useNavigationHistory } from "./hooks/useNavigationHistory";
import { useSynchronizedSpinners } from "./hooks/useSynchronizedSpinners";
import {
  parseFlagDefaultFalse,
  useStoredPreference,
} from "./hooks/useStoredPreference";
import { useAppSettings } from "./settings";
import { useTheme } from "./theme";

const loadAgentWorkspace = () =>
  import("./components/agents/AgentWorkspace").then((module) => ({
    default: module.AgentWorkspace,
  }));
const AgentWorkspace = lazy(loadAgentWorkspace);
const isMacOS = import.meta.env.TAURI_ENV_PLATFORM === "darwin";
const recentCommandsKey = "soreno:recent-commands";
const activityTabs = [
  "kanban",
  "automations",
  "design",
  "tasks",
  "notes",
] as const;
type ActivityTab = (typeof activityTabs)[number];
type AppLocation = {
  view: LibraryView;
  board?: AgentBoard | null;
  projectId?: string | null;
  sessionId?: string | null;
  noteId?: string | null;
};
// Keeps known tabs once, in saved order, then appends any tab missing from older saves.
const parseActivityTabOrder = (stored: string | null): ActivityTab[] => [
  ...new Set([
    ...(stored?.split(",") ?? []).filter((id): id is ActivityTab =>
      activityTabs.includes(id as ActivityTab),
    ),
    ...activityTabs,
  ]),
];

// Rust keeps the value until taken: taking it once listening loses nothing sent before.
function takeOnSignal<T>(
  listenSignal: (onSignal: () => void) => Promise<() => void>,
  take: () => Promise<T | null>,
  onValue: (value: T) => void,
) {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  const takeValue = () =>
    void take()
      .then((value) => {
        if (value && !disposed) onValue(value);
      })
      .catch(() => undefined);
  listenSignal(() => {
    if (!disposed) takeValue();
  }).then(
    (stop) => {
      if (disposed) return stop();
      unlisten = stop;
      takeValue();
    },
    () => undefined,
  );
  return () => {
    disposed = true;
    unlisten?.();
  };
}

function App() {
  useSynchronizedSpinners();
  useKanbanIssueRequestNotifications((issue) =>
    handleShowAgentWorkspace("kanban", issue),
  );
  const { t } = useI18n();
  const agentStrings = useAgentStrings();
  const { settings, updateSettings } = useAppSettings();
  const notes = useNotesController({
    beforeClose: async () => {
      if (transitionInFlight.current) return false;
      let prepared = false;
      try {
        for (const guard of agentTransitionGuards.current) {
          if (!(await guard.prepare())) return false;
        }
        prepared = await prepareTransition();
        return prepared;
      } catch {
        return false;
      } finally {
        if (!prepared) cancelAgentTransition();
      }
    },
    onCloseCancelled: () => {
      cancelAgentTransition();
      if (transitionInFlight.current === "close") releaseTransition();
    },
    noteLockMinutes: settings.noteLockMinutes,
  });
  const activeVaultId = notes.activeVault?.id ?? null;
  const tasks = useTasksController(activeVaultId);
  const { theme, setThemePreference } = useTheme();
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection | null>(null);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [recentCommands, setRecentCommands] = useState(() =>
    parseRecentCommands(readPreference(recentCommandsKey)),
  );
  const agentCommands = useRef<(() => PaletteCommand[]) | null>(null);
  const registerAgentCommands = useCallback(
    (getCommands: () => PaletteCommand[]) => {
      agentCommands.current = getCommands;
      return () => {
        if (agentCommands.current === getCommands) agentCommands.current = null;
      };
    },
    [],
  );
  const [layoutResetRequest, setLayoutResetRequest] = useState(0);
  const [editorFocusRequest, setEditorFocusRequest] = useState(0);
  const [taskEditorNoteId, setTaskEditorNoteId] = useState<string | null>(null);
  const [isNoteBrowserVisible, setIsNoteBrowserVisible] = useState(true);
  const [isSidebarHidden, setIsSidebarHidden] = useStoredPreference(
    "soreno:sidebar-hidden",
    "soreno:sidebar-hidden-change",
    parseFlagDefaultFalse,
  );
  const [activityTabOrder, setActivityTabOrder] = useStoredPreference(
    "soreno:activity-tab-order",
    "soreno:activity-tab-order-change",
    parseActivityTabOrder,
  );
  const agentTransitionGuards = useRef(new Set<AgentTransitionGuard>());
  const cancelAgentTransition = useCallback(() => {
    for (const guard of agentTransitionGuards.current) guard.cancel?.();
  }, []);
  const [hasOpenedAgents, setHasOpenedAgents] = useState(false);
  const [isAgentNavigationPending, startAgentNavigation] = useTransition();
  const agentNavigationIntent = useRef<"notes" | "agents" | null>(null);
  const [isAgentGitPanelOpen, setIsAgentGitPanelOpen] = useState(
    () => readPreference("soreno:git-panel-open") !== "false",
  );
  const [isAgentGitPanelExpanded, setIsAgentGitPanelExpanded] = useState(false);
  const [isAgentBoardIssueOpen, setIsAgentBoardIssueOpen] = useState(false);
  // Hidden by the panel shortcut while the Kanban keeps its issue open.
  const [isAgentBoardIssueHidden, setIsAgentBoardIssueHidden] = useState(false);
  const [agentProjectToolsAvailable, setAgentProjectToolsAvailable] =
    useState(true);
  const [agentBoard, setAgentBoard] = useState<AgentBoard | null>(() =>
    readKanbanSelected() ? "kanban" : null,
  );
  // Undefined until the agent workspace has loaded its sessions.
  const [agentLocation, setAgentLocation] = useState<AgentLocation>();
  // A panel expanded over the previous board would hide the requested session.
  const changeAgentBoard = useCallback(
    (board: AgentBoard | null) => {
      if (board === agentBoard) return;
      setAgentBoard(board);
      setIsAgentGitPanelExpanded(false);
    },
    [agentBoard],
  );
  const [agentBoardRequest, setAgentBoardRequest] =
    useState<AgentBoardRequest>();
  const [agentSessionRequest, setAgentSessionRequest] =
    useState<AgentSessionRequest>();
  const [agentLocationRequest, setAgentLocationRequest] =
    useState<AgentLocationRequest>();
  const [agentProjectLinkRequest, setAgentProjectLinkRequest] =
    useState<AgentProjectLinkRequest>();
  useEffect(() => {
    writePreference("soreno:git-panel-open", String(isAgentGitPanelOpen));
  }, [isAgentGitPanelOpen]);
  const [agentSidebarContainer, setAgentSidebarContainer] =
    useState<HTMLDivElement | null>(null);
  const [agentGitPanelContainer, setAgentGitPanelContainer] =
    useState<HTMLDivElement | null>(null);
  const [agentStatusBarContainer, setAgentStatusBarContainer] =
    useState<HTMLDivElement | null>(null);
  const lastNotesView = useRef<LibraryView>("all");
  const registerAgentTransitionGuard = useCallback(
    (guard: AgentTransitionGuard) => {
      agentTransitionGuards.current.add(guard);
      return () => {
        agentTransitionGuards.current.delete(guard);
      };
    },
    [],
  );
  const transitionInFlight = useRef<"close" | "vault" | null>(null);
  const [isPreparingTransition, setIsPreparingTransition] = useState(false);
  const releaseTransition = useCallback(() => {
    transitionInFlight.current = null;
    setIsPreparingTransition(false);
  }, []);
  const prepareTransition = useCallback(
    async (reason: "close" | "vault" = "close") => {
      if (transitionInFlight.current) return false;
      transitionInFlight.current = reason;
      // Commit inert before flushing; no new task edit can start during the flush.
      flushSync(() => setIsPreparingTransition(true));
      try {
        await tasks.flushPendingTasks();
        return true;
      } catch {
        // A failed flush must leave the pending edits available for retry.
        releaseTransition();
        return false;
      }
    },
    [releaseTransition, tasks.flushPendingTasks],
  );

  useEffect(() => {
    const preventUnsavedUnload = (event: BeforeUnloadEvent) => {
      if (
        [...agentTransitionGuards.current].some((guard) =>
          guard.hasPendingWork(),
        )
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", preventUnsavedUnload);
    return () =>
      window.removeEventListener("beforeunload", preventUnsavedUnload);
  }, []);
  const activeView = notes.activeView;
  const isChangingVault = notes.isChangingVault || isPreparingTransition;
  const isNoteView = isNoteCollectionView(activeView);
  const isTaskView = activeView === "tasks";
  const isAgentsView = activeView === "agents";
  useEffect(() => {
    if (activeView === "agents") setHasOpenedAgents(true);
    else if (isNoteCollectionView(activeView))
      lastNotesView.current = activeView;
    if (!isAgentNavigationPending) agentNavigationIntent.current = null;
  }, [activeView, isAgentNavigationPending]);
  // A location still loading is left out: it is about to change.
  const navigation = useNavigationHistory<AppLocation>(
    notes.isLoading || isChangingVault
      ? null
      : !isAgentsView
        ? {
            view: activeView,
            noteId: isNoteView ? (notes.selectedNote?.id ?? null) : null,
          }
        : agentBoard !== null
          ? { view: activeView, board: agentBoard }
          : agentLocation === undefined
            ? null
            : { view: activeView, ...agentLocation },
    navigateTo,
  );
  const taskEditorNote =
    !isChangingVault &&
    isTaskView &&
    taskEditorNoteId &&
    notes.selectedNote?.id === taskEditorNoteId
      ? notes.selectedNote
      : null;
  const saveStateText = selectStatusBarSaveStateText([
    {
      lastSavedAt: notes.lastSavedAt,
      saveState: notes.saveState,
      saveStateText: notes.saveStateText,
    },
    {
      lastSavedAt: tasks.lastSavedAt,
      saveState: tasks.saveState,
      saveStateText: tasks.saveStateText,
    },
  ]);

  useEffect(() => {
    function disableNativeContextMenu(event: MouseEvent) {
      event.preventDefault();
    }
    function disableNativeShortcut(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      const browserShortcut =
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        (key === "r" ||
          key === "g" ||
          (!event.shiftKey && (key === "f" || key === "p")));
      if (browserShortcut || key === "f3" || key === "f5") {
        event.preventDefault();
      }
    }

    document.addEventListener("contextmenu", disableNativeContextMenu);
    document.addEventListener("keydown", disableNativeShortcut);

    return () => {
      document.removeEventListener("contextmenu", disableNativeContextMenu);
      document.removeEventListener("keydown", disableNativeShortcut);
    };
  }, []);

  function toggleSidebar() {
    const panelId = isSidebarHidden
      ? undefined
      : document.activeElement?.closest(
          ".workspace-navigation .workspace-navigation-panel",
        )?.id;
    if (panelId)
      document
        .querySelector<HTMLElement>(
          `.activity-bar [aria-controls="${panelId}"]`,
        )
        ?.focus();
    setIsSidebarHidden(!isSidebarHidden);
  }

  useEffect(() => {
    // Bubble phase: editors (Markdown bold) and the terminal (Ctrl+B) keep keys they handle.
    function toggleSidebarFromKeyboard(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "b" ||
        (isMacOS
          ? !event.metaKey || event.ctrlKey
          : !event.ctrlKey || event.metaKey) ||
        document.querySelector('[aria-modal="true"]')
      )
        return;
      event.preventDefault();
      toggleSidebar();
    }
    document.addEventListener("keydown", toggleSidebarFromKeyboard);
    return () =>
      document.removeEventListener("keydown", toggleSidebarFromKeyboard);
  }, [isSidebarHidden, setIsSidebarHidden]);

  // In the Kanban, the right panel holds the open issue instead of Git.
  const boardIssue = agentBoard === "kanban" && isAgentBoardIssueOpen;
  const rightPanelAvailable =
    isAgentsView &&
    (agentBoard === null ? agentProjectToolsAvailable : boardIssue);
  const rightPanelOpen = boardIssue
    ? !isAgentBoardIssueHidden
    : isAgentGitPanelOpen;
  function setRightPanelOpen(open: boolean) {
    if (boardIssue) setIsAgentBoardIssueHidden(!open);
    else setIsAgentGitPanelOpen(open);
  }
  // A closed panel opens straight into the expanded view.
  function expandRightPanel() {
    setIsAgentGitPanelExpanded(!rightPanelOpen || !isAgentGitPanelExpanded);
    setRightPanelOpen(true);
  }

  useEffect(() => {
    // Capture phase: a focused terminal would otherwise send the chord as input.
    function toggleGitPanel(event: KeyboardEvent) {
      const mod = isMacOS
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;
      // macOS Option composes event.key; elsewhere event.key keeps AltGr characters out.
      const toggle =
        event.altKey &&
        !event.shiftKey &&
        (isMacOS ? event.code === "KeyB" : event.key.toLowerCase() === "b");
      // Non-Latin layouts fall back to the physical key, as agentGridKeys does.
      const expand =
        event.shiftKey &&
        !event.altKey &&
        (/^[a-z]$/i.test(event.key)
          ? event.key.toLowerCase() === "m"
          : event.key > "\x7e" && event.code === "KeyM");
      if (
        event.isComposing ||
        !mod ||
        !(toggle || expand) ||
        !rightPanelAvailable ||
        document.querySelector('[aria-modal="true"]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (toggle) setRightPanelOpen(!rightPanelOpen);
      else expandRightPanel();
    }
    document.addEventListener("keydown", toggleGitPanel, true);
    return () => document.removeEventListener("keydown", toggleGitPanel, true);
  }, [
    agentProjectToolsAvailable,
    agentBoard,
    isAgentsView,
    isAgentBoardIssueOpen,
    isAgentBoardIssueHidden,
    isAgentGitPanelOpen,
    isAgentGitPanelExpanded,
  ]);

  function changeAgentTextSize(step: -1 | 0 | 1) {
    void updateSettings(({ agentTextSize }) => {
      const index = agentTextSizeOptions.indexOf(agentTextSize) + step;
      return {
        agentTextSize:
          step === 0
            ? defaultAppSettings.agentTextSize
            : agentTextSizeOptions[
                Math.min(Math.max(index, 0), agentTextSizeOptions.length - 1)
              ],
      };
    }).catch(() => notifyError(t("settings.updateError")));
  }

  useEffect(() => {
    if (!isAgentsView || agentBoard !== null) return;
    // Capture phase: a focused terminal would otherwise send the chord as input.
    function changeAgentTextSizeFromKeyboard(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.altKey ||
        (isMacOS
          ? !event.metaKey || event.ctrlKey
          : !event.ctrlKey || event.metaKey) ||
        document.querySelector('[aria-modal="true"]') ||
        // A focused Design preview zooms with the same chords.
        (event.target as Element | null)?.closest?.(".design-canvas")
      )
        return;
      // Shift is allowed for "+"; physical codes only for non-ASCII keys (AZERTY's "à" for 0).
      const key = event.key > "\x7e" ? event.code : event.key;
      const step =
        key === "=" || key === "+" || key === "Equal"
          ? 1
          : key === "-" || key === "Minus"
            ? -1
            : key === "0" || key === "Digit0"
              ? 0
              : null;
      if (step === null) return;
      event.preventDefault();
      event.stopPropagation();
      changeAgentTextSize(step);
    }
    document.addEventListener("keydown", changeAgentTextSizeFromKeyboard, true);
    return () =>
      document.removeEventListener(
        "keydown",
        changeAgentTextSizeFromKeyboard,
        true,
      );
  }, [agentBoard, isAgentsView, t, updateSettings]);

  useEffect(() => {
    const modalSelector = '[aria-modal="true"]';
    const openSettings = () => {
      if (!document.querySelector(modalSelector)) setSettingsSection("general");
    };
    // Capture phase: a focused terminal would otherwise send the chord as input.
    function handleShortcut(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.altKey ||
        (isMacOS
          ? !event.metaKey || event.ctrlKey
          : !event.ctrlKey || event.metaKey) ||
        document.querySelector(modalSelector)
      )
        return;
      // shortcut: during bootstrap no modal is rendered yet, so Ctrl+, then Ctrl+Shift+P queue both dialogs; gate on bootstrap if users hit it.
      const key = event.key.toLowerCase();
      if (key === "," && !event.shiftKey) setSettingsSection("general");
      else if (key === "p" && event.shiftKey) setIsCommandPaletteOpen(true);
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
    document.addEventListener("keydown", handleShortcut, true);
    const unlisten = isTauri()
      ? listenOpenSettings(openSettings).catch(() => undefined)
      : undefined;
    return () => {
      document.removeEventListener("keydown", handleShortcut, true);
      void unlisten?.then((stop) => stop?.());
    };
  }, []);

  useEffect(() => {
    if (
      taskEditorNoteId &&
      (!isTaskView || !notes.notes.some((note) => note.id === taskEditorNoteId))
    ) {
      setTaskEditorNoteId(null);
    }
  }, [isTaskView, notes.notes, taskEditorNoteId]);

  function handleSelectView(view: LibraryView) {
    notes.handleSelectView(view);
    if (isNoteCollectionView(view)) setIsNoteBrowserVisible(true);
  }

  function handleShowLibraryView(view: LibraryView) {
    if (
      view !== activeView ||
      isAgentNavigationPending ||
      agentNavigationIntent.current === "agents"
    ) {
      agentNavigationIntent.current = "notes";
      notes.handleSelectView(view);
    }
  }

  function showAgentsView() {
    if (!isAgentsView) {
      agentNavigationIntent.current = "agents";
      startAgentNavigation(() => notes.handleSelectView("agents"));
    }
  }

  function handleShowAgentWorkspace(
    board: AgentBoard | null,
    issue?: KanbanIssueSelection,
  ) {
    setAgentBoardRequest((request) => ({
      board,
      id: (request?.id ?? 0) + 1,
      issue,
    }));
    showAgentsView();
  }

  const showAgentSession = useRef<(sessionId: string) => void>(() => {});
  // The workspace picks the board: a Design session opens its whiteboard.
  showAgentSession.current = (sessionId) => {
    showAgentsView();
    setAgentSessionRequest((request) => ({
      sessionId,
      id: (request?.id ?? 0) + 1,
    }));
  };

  async function navigateTo({
    view,
    board = null,
    projectId = null,
    sessionId = null,
    noteId = null,
  }: AppLocation): Promise<NavigationResult> {
    if (view !== "agents") {
      const note = notes.notes.find((note) => note.id === noteId);
      if (noteId !== null && !note) return "missing";
      handleShowLibraryView(normalizeLibraryView(view, notes.noteTypes));
      return !note ||
        note.id === notes.selectedNote?.id ||
        (await notes.handleSelectNote(note))
        ? "shown"
        : "refused";
    }
    if (board) {
      // shortcut: a board selection refused by a guard is not reported; wire it if a step lands on the wrong board.
      handleShowAgentWorkspace(board);
      return "shown";
    }
    showAgentsView();
    return new Promise((onSettled) =>
      setAgentLocationRequest((request) => ({
        projectId,
        sessionId,
        id: (request?.id ?? 0) + 1,
        onSettled,
      })),
    );
  }
  const showAgentsViewRef = useRef(showAgentsView);
  showAgentsViewRef.current = showAgentsView;
  useEffect(() => {
    if (!isTauri()) return;
    const stopNotifications = takeOnSignal(
      listenAgentNotificationActivated,
      takeAgentNotificationActivation,
      (sessionId) => showAgentSession.current(sessionId),
    );
    const stopLinks = takeOnSignal(
      listenProjectLinkOpened,
      takeProjectLink,
      (link) => {
        showAgentsViewRef.current();
        setAgentProjectLinkRequest((request) => ({
          link,
          id: (request?.id ?? 0) + 1,
        }));
      },
    );
    return () => {
      stopNotifications();
      stopLinks();
    };
  }, []);

  async function handleOpenTaskAttachedNote(note: Note) {
    const didSelectNote = await notes.handleSelectNote(note);

    if (didSelectNote) {
      setTaskEditorNoteId(note.id);
    }
  }

  async function handleCreateNote() {
    const createdNote = await notes.handleCreateNote();

    if (createdNote) {
      setEditorFocusRequest((request) => request + 1);
    }
  }

  function handleEditorFocusRequestHandled(request: number) {
    setEditorFocusRequest((currentRequest) =>
      currentRequest === request ? 0 : currentRequest,
    );
  }

  async function changeVaultAfterTransition(
    changeVault: () => Promise<unknown>,
  ) {
    if (!(await prepareTransition("vault"))) return;
    try {
      await changeVault();
    } finally {
      releaseTransition();
    }
  }

  async function handleCreateVault(name: string) {
    await changeVaultAfterTransition(() => notes.handleCreateVault(name));
  }

  async function handleSelectVault(id: string) {
    if (id !== activeVaultId) {
      await changeVaultAfterTransition(() => notes.handleSelectVault(id));
    }
  }

  async function handleDeleteVault(id: string) {
    if (id === activeVaultId) {
      await changeVaultAfterTransition(() => notes.handleDeleteVault(id));
    } else {
      await notes.handleDeleteVault(id);
    }
  }

  const agentTerminalsShown = isAgentsView && agentBoard === null;
  const paletteCommands: PaletteCommand[] = isCommandPaletteOpen
    ? [
        ...(
          [
            ["projects", null, House, "commandPalette.openProjects"],
            ["kanban", "kanban", SquareKanban, "commandPalette.openKanban"],
            [
              "automations",
              "automations",
              CalendarClock,
              "commandPalette.openAutomations",
            ],
            ["design", "design", Palette, "commandPalette.openDesign"],
          ] as const
        )
          .filter(([, board]) => !isAgentsView || agentBoard !== board)
          .map(([id, board, icon, label]) => ({
            id: `view.${id}`,
            label: t(label),
            group: "views" as const,
            icon,
            run: () => handleShowAgentWorkspace(board),
          })),
        ...(isNoteView
          ? []
          : [
              {
                id: "view.notes",
                label: t("commandPalette.openNotes"),
                group: "views" as const,
                icon: FileText,
                run: () =>
                  handleShowLibraryView(
                    normalizeLibraryView(
                      lastNotesView.current,
                      notes.noteTypes,
                    ),
                  ),
              },
            ]),
        ...(isTaskView
          ? []
          : [
              {
                id: "view.tasks",
                label: t("commandPalette.openTasks"),
                group: "views" as const,
                icon: ListTodo,
                run: () => handleShowLibraryView("tasks"),
              },
            ]),
        ...(isNoteView || agentTerminalsShown
          ? [
              {
                id: "layout.sidebar",
                label: t(
                  isSidebarHidden
                    ? "commandPalette.showSidebar"
                    : "commandPalette.hideSidebar",
                ),
                group: "display" as const,
                icon: PanelLeft,
                chord: "mod+B",
                run: toggleSidebar,
              },
            ]
          : []),
        ...(rightPanelAvailable
          ? [
              {
                id: "layout.rightPanel",
                label: t(
                  boardIssue
                    ? rightPanelOpen
                      ? "commandPalette.hideBoardIssue"
                      : "commandPalette.showBoardIssue"
                    : rightPanelOpen
                      ? "commandPalette.hideGitPanel"
                      : "commandPalette.showGitPanel",
                ),
                group: "display" as const,
                icon: PanelRight,
                chord: "mod+alt+B",
                run: () => setRightPanelOpen(!rightPanelOpen),
              },
              {
                id: "layout.expandRightPanel",
                label: t(
                  rightPanelOpen && isAgentGitPanelExpanded
                    ? boardIssue
                      ? "commandPalette.collapseBoardIssue"
                      : "commandPalette.collapseGitPanel"
                    : boardIssue
                      ? "commandPalette.expandBoardIssue"
                      : "commandPalette.expandGitPanel",
                ),
                group: "display" as const,
                icon:
                  rightPanelOpen && isAgentGitPanelExpanded
                    ? Minimize2
                    : Maximize2,
                chord: "mod+shift+M",
                run: expandRightPanel,
              },
            ]
          : []),
        ...(agentTerminalsShown
          ? (
              [
                [1, AArrowUp, "mod+=", "settings.shortcuts.agentTextLarger"],
                [
                  -1,
                  AArrowDown,
                  "mod+-",
                  "settings.shortcuts.agentTextSmaller",
                ],
                [0, Type, "mod+0", "settings.shortcuts.agentTextReset"],
              ] as const
            ).map(([step, icon, chord, label]) => ({
              id: `text.size.${step}`,
              label: t(label),
              group: "display" as const,
              icon,
              chord,
              run: () => changeAgentTextSize(step),
            }))
          : []),
        {
          id: "theme.toggle",
          label: t(
            theme === "dark"
              ? "commandPalette.lightTheme"
              : "commandPalette.darkTheme",
          ),
          keywords: t("commandPalette.themeKeywords"),
          group: "display",
          icon: theme === "dark" ? Sun : Moon,
          run: () =>
            void setThemePreference(theme === "dark" ? "light" : "dark").catch(
              () => notifyError(t("settings.updateError")),
            ),
        },
        ...(isNoteView && !notes.isCreatingNote && !isChangingVault
          ? [
              {
                id: "note.new",
                label: t("notes.new"),
                group: "notes" as const,
                icon: SquarePen,
                run: () => void handleCreateNote(),
              },
            ]
          : []),
        {
          id: "app.settings",
          label: t("settings.shortcuts.openSettings"),
          keywords: t("commandPalette.settingsKeywords"),
          group: "app",
          icon: Settings,
          chord: "mod+,",
          run: () => setSettingsSection("general"),
        },
        {
          id: "app.shortcuts",
          label: t("commandPalette.showShortcuts"),
          group: "app",
          icon: Keyboard,
          run: () => setSettingsSection("shortcuts"),
        },
        // shortcut: read when App renders, so a workspace change while the palette is open (initial project load) shows after reopening; push the catalog as state if users notice.
        ...(agentCommands.current?.() ?? []),
      ]
    : [];

  function runCommand(command: PaletteCommand) {
    const recent = rememberCommand(recentCommands, command.id);
    setRecentCommands(recent);
    writePreference(recentCommandsKey, JSON.stringify(recent));
    // Closed first: commands refuse to run under a modal, and a dialog they open must find the focus restored.
    flushSync(() => setIsCommandPaletteOpen(false));
    command.run();
  }

  if (notes.isBootstrapping) {
    return (
      <main className="app-shell app-shell-loading" aria-busy="true">
        <AppTitleBar navigation={navigation} />
        <div className="app-loading" role="status" aria-live="polite">
          <LoaderCircle
            size={22}
            className="app-loading-spinner"
            aria-hidden="true"
          />
          <span>{t("notes.loading")}</span>
        </div>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <AppTitleBar navigation={navigation} />

      <div
        className="workspace-stage"
        aria-busy={isChangingVault}
        inert={isChangingVault}
      >
        <ActivityBar
          aria-label={t("sidebar.workspace")}
          autoHide={settings.activityBarAutoHide}
          footer={
            <ActivityBarItem
              icon={<Settings />}
              label={t("sidebar.settings")}
              selected={false}
              aria-haspopup="dialog"
              onClick={() => setSettingsSection("general")}
            />
          }
        >
          <ActivityBarItem
            icon={<House />}
            label={t("views.agents")}
            selected={isAgentsView && agentBoard === null}
            aria-controls="workspace-agents-navigation"
            onFocus={() => void loadAgentWorkspace()}
            onPointerEnter={() => void loadAgentWorkspace()}
            onClick={() => {
              // Switching views keeps a sidebar hidden by Ctrl+B; re-clicking the active view reveals it.
              if (isAgentsView && agentBoard === null)
                setIsSidebarHidden(false);
              handleShowAgentWorkspace(null);
            }}
          />
          <ReorderableActivityItems
            order={activityTabOrder}
            onReorder={setActivityTabOrder}
            items={{
              kanban: (
                <ActivityBarItem
                  icon={<SquareKanban />}
                  label={agentStrings.kanban}
                  selected={isAgentsView && agentBoard === "kanban"}
                  onFocus={() => void loadAgentWorkspace()}
                  onPointerEnter={() => void loadAgentWorkspace()}
                  onClick={() => handleShowAgentWorkspace("kanban")}
                />
              ),
              automations: (
                <ActivityBarItem
                  icon={<CalendarClock />}
                  label={t("views.automations")}
                  selected={isAgentsView && agentBoard === "automations"}
                  onFocus={() => void loadAgentWorkspace()}
                  onPointerEnter={() => void loadAgentWorkspace()}
                  onClick={() => handleShowAgentWorkspace("automations")}
                />
              ),
              design: (
                <ActivityBarItem
                  icon={<Palette />}
                  label={t("views.design")}
                  selected={isAgentsView && agentBoard === "design"}
                  onFocus={() => void loadAgentWorkspace()}
                  onPointerEnter={() => void loadAgentWorkspace()}
                  onClick={() => handleShowAgentWorkspace("design")}
                />
              ),
              notes: (
                <ActivityBarItem
                  icon={<FileText />}
                  label={t("sidebar.notes")}
                  selected={isNoteView}
                  aria-controls="workspace-notes-navigation"
                  onClick={() => {
                    if (isNoteView) setIsSidebarHidden(false);
                    handleShowLibraryView(
                      isNoteView
                        ? activeView
                        : normalizeLibraryView(
                            lastNotesView.current,
                            notes.noteTypes,
                          ),
                    );
                  }}
                />
              ),
              tasks: (
                <ActivityBarItem
                  icon={<ListTodo />}
                  label={t("views.tasks")}
                  selected={isTaskView}
                  onClick={() => handleShowLibraryView("tasks")}
                />
              ),
            }}
          />
        </ActivityBar>
        <ResizableWorkspace
          layoutResetRequest={layoutResetRequest}
          browserVisible={isNoteView ? isNoteBrowserVisible : !isAgentsView}
          sidebar={
            <div
              className="workspace-navigation"
              data-hidden={isSidebarHidden || undefined}
              inert={isSidebarHidden}
            >
              <div
                id="workspace-notes-navigation"
                className="workspace-navigation-panel"
                hidden={!isNoteView}
              >
                <Sidebar
                  activeView={activeView}
                  counts={notes.noteCounts}
                  noteTypes={notes.noteTypes}
                  onCreateNoteType={notes.handleCreateNoteType}
                  onDeleteNoteType={notes.handleDeleteNoteType}
                  onDropNote={(noteId, kind) =>
                    void notes.handleChangeNoteType(kind, noteId)
                  }
                  onReorderNoteTypes={notes.handleReorderNoteTypes}
                  onSelectView={handleSelectView}
                  onUpdateNoteType={notes.handleUpdateNoteType}
                />
              </div>
              <div
                id="workspace-agents-navigation"
                className="workspace-navigation-panel"
                hidden={!isAgentsView || agentBoard !== null}
                ref={setAgentSidebarContainer}
              />
            </div>
          }
          browser={
            <>
              {isNoteView ? (
                <NoteBrowser
                  activeView={activeView}
                  isCreateNoteDisabled={notes.isCreatingNote || isChangingVault}
                  isLoading={notes.isLoading && !isChangingVault}
                  noteTypes={notes.noteTypes}
                  notes={notes.visibleNotes}
                  onChangeSortOrder={notes.setNoteSortOrder}
                  onCreateNote={handleCreateNote}
                  onSearchChange={notes.setSearchQuery}
                  onSelectNote={notes.handleSelectNote}
                  searchQuery={notes.searchQuery}
                  selectedNoteId={notes.selectedNote?.id ?? null}
                  sortOrder={notes.noteSortOrder}
                />
              ) : null}
              {isTaskView ? (
                <TaskBoard
                  isLoading={tasks.isLoading}
                  onCreateTask={tasks.handleCreateTask}
                  onDeleteTask={tasks.handleDeleteTask}
                  notes={notes.notes}
                  onOpenAttachedNote={handleOpenTaskAttachedNote}
                  onUpdateTaskAttachedNote={tasks.handleUpdateTaskAttachedNote}
                  onUpdateTaskPriority={tasks.handleUpdateTaskPriority}
                  onUpdateTaskStatus={tasks.handleUpdateTaskStatus}
                  onUpdateTaskTitle={tasks.handleUpdateTaskTitle}
                  tasks={tasks.tasks}
                />
              ) : null}
            </>
          }
          editor={
            <>
              {isNoteView ? (
                <EditorPane
                  content={notes.content}
                  encryption={notes.noteEncryption}
                  readOnly={isChangingVault}
                  isCreateNoteDisabled={notes.isCreatingNote || isChangingVault}
                  noteTypes={notes.noteTypes}
                  onChangeNoteType={notes.handleChangeNoteType}
                  onContentChange={notes.handleContentChange}
                  editorFocusRequest={editorFocusRequest}
                  isNoteBrowserVisible={isNoteBrowserVisible}
                  onToggleNoteBrowser={() =>
                    setIsNoteBrowserVisible((visible) => !visible)
                  }
                  onEditorFocusRequestHandled={handleEditorFocusRequestHandled}
                  onCreateNote={handleCreateNote}
                  onDeleteNote={notes.handleDeleteNote}
                  onToggleNoteArchived={notes.handleToggleNoteArchived}
                  onToggleNotePinned={notes.handleToggleNotePinned}
                  onToggleNoteFavorite={notes.handleToggleNoteFavorite}
                  selectedNote={notes.selectedNote}
                />
              ) : null}
              <Suspense
                fallback={
                  isAgentsView ? (
                    <div
                      className="app-loading"
                      role="status"
                      aria-label={agentStrings.loading}
                    >
                      <LoaderCircle
                        size={16}
                        className="app-loading-spinner"
                        aria-hidden="true"
                      />
                    </div>
                  ) : null
                }
              >
                {isAgentsView || hasOpenedAgents ? (
                  <AgentWorkspace
                    gitPanelContainer={agentGitPanelContainer}
                    gitPanelExpanded={isAgentGitPanelExpanded}
                    statusBarContainer={agentStatusBarContainer}
                    gitPanelVisible={isAgentGitPanelOpen}
                    hidden={!isAgentsView}
                    boardRequest={agentBoardRequest}
                    onGitPanelExpandedChange={setIsAgentGitPanelExpanded}
                    onGitPanelVisibleChange={setIsAgentGitPanelOpen}
                    onBoardChange={changeAgentBoard}
                    onLocationChange={setAgentLocation}
                    onBoardIssuePanelChange={setIsAgentBoardIssueOpen}
                    boardIssuePanelHidden={isAgentBoardIssueHidden}
                    onBoardIssuePanelHiddenChange={setIsAgentBoardIssueHidden}
                    onProjectToolsAvailableChange={
                      setAgentProjectToolsAvailable
                    }
                    onShowWorkspace={handleShowAgentWorkspace}
                    sessionRequest={agentSessionRequest}
                    locationRequest={agentLocationRequest}
                    projectLinkRequest={agentProjectLinkRequest}
                    sidebarContainer={agentSidebarContainer}
                    registerTransitionGuard={registerAgentTransitionGuard}
                    registerCommands={registerAgentCommands}
                  />
                ) : null}
              </Suspense>
            </>
          }
          editorVisible={isNoteView || isAgentsView}
          rightPanel={
            <div
              className="agent-git-panel-host"
              hidden={!isAgentsView}
              ref={setAgentGitPanelContainer}
            />
          }
          rightPanelId="workspace-agent-git"
          rightPanelExpanded={
            isAgentsView &&
            (agentProjectToolsAvailable || agentBoard !== null) &&
            isAgentGitPanelExpanded
          }
          rightPanelResizeLabel={agentStrings.resizeChanges}
          rightPanelVisible={rightPanelAvailable && rightPanelOpen}
          sidebarVisible={
            !isSidebarHidden && (isNoteView || agentTerminalsShown)
          }
        />

        {taskEditorNote ? (
          <TaskLinkedNoteEditor
            key={taskEditorNote.id}
            content={notes.content}
            encryption={notes.noteEncryption}
            note={taskEditorNote}
            noteTypes={notes.noteTypes}
            onChangeNoteType={notes.handleChangeNoteType}
            onClose={() => setTaskEditorNoteId(null)}
            onContentChange={notes.handleContentChange}
            onCreateNote={handleCreateNote}
            onDeleteNote={notes.handleDeleteNote}
            onToggleNoteArchived={notes.handleToggleNoteArchived}
            onToggleNotePinned={notes.handleToggleNotePinned}
            onToggleNoteFavorite={notes.handleToggleNoteFavorite}
          />
        ) : null}
      </div>

      <StatusBar
        activeVault={notes.activeVault}
        cancelPreparedClose={notes.cancelPreparedClose}
        connectionStatusRef={setAgentStatusBarContainer}
        isChangingVault={isChangingVault}
        vaults={notes.vaults}
        onCreateVault={handleCreateVault}
        onDeleteVault={handleDeleteVault}
        onRenameVault={notes.handleRenameVault}
        onSelectVault={handleSelectVault}
        prepareToClose={notes.prepareToClose}
        saveStateText={saveStateText}
        showNotesInfo={!isAgentsView}
      />
      {settingsSection ? (
        <SettingsModal
          initialSection={settingsSection}
          noteEncryption={notes.noteEncryption}
          onClose={() => setSettingsSection(null)}
          onResetLayout={() => setLayoutResetRequest((request) => request + 1)}
        />
      ) : null}
      {isCommandPaletteOpen ? (
        <CommandPalette
          commands={paletteCommands}
          recent={recentCommands}
          onClose={() => setIsCommandPaletteOpen(false)}
          onRun={runCommand}
        />
      ) : null}
    </main>
  );
}

export default App;
