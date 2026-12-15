// @vitest-environment jsdom
import { act, createElement, useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import App from "./App";
import type {
  AgentBoard,
  AgentTransitionGuard,
} from "./components/agents/AgentWorkspace";
import { agentStringsForLocale } from "./components/agents/agentStrings";
import { button } from "./components/ui/testButton";
import { setInputValue } from "./components/ui/testInput";
import type { Note } from "./domain/notes";
import { deferred } from "./testing/deferred";

const state = vi.hoisted(() => ({
  close: {} as {
    beforeClose: () => Promise<boolean>;
    onCloseCancelled?: () => void;
  },
  prepareAgents: vi.fn<() => Promise<boolean>>(),
  cancelAgents: vi.fn(),
  mountAgents: vi.fn(),
  unmountAgents: vi.fn(),
  flushPendingTasks: vi.fn<() => Promise<void>>(),
  activeView: "tasks",
  reactiveView: false,
  searchQuery: "",
  selectView: vi.fn(),
  agentLoadPromise: null as Promise<void> | null,
  agentLoadResolved: false,
  selectedNote: null as Note | null,
  isLoading: false,
  changeVault: vi.fn<() => Promise<void>>(),
  selectVault: (_id: string): Promise<void> => Promise.resolve(),
  updateSettings: vi.fn(),
}));
vi.mock("./hooks/useNotesController", () => ({
  useNotesController: (options: typeof state.close) => {
    state.close = options;
    const [reactiveActiveView, setReactiveActiveView] = useState(
      state.activeView,
    );
    return {
      activeVault: { id: "vault" },
      activeView: state.reactiveView ? reactiveActiveView : state.activeView,
      notes: [],
      noteTypes: [],
      vaults: [],
      selectedNote: state.selectedNote,
      content: state.selectedNote?.content ?? "",
      isLoading: state.isLoading,
      searchQuery: state.searchQuery,
      setSearchQuery: (query: string) => {
        state.searchQuery = query;
      },
      handleSelectView: (view: string) => {
        state.selectView(view);
        state.activeView = view;
        state.searchQuery = "";
        setReactiveActiveView(view);
      },
      handleSelectVault: state.changeVault,
      saveState: "saved",
      saveStateText: "Saved",
    };
  },
}));
vi.mock("./hooks/useTasksController", () => ({
  useTasksController: () => ({
    saveState: "saved",
    saveStateText: "Saved",
    flushPendingTasks: state.flushPendingTasks,
  }),
}));
vi.mock("./i18n", () => ({
  useI18n: () => ({ locale: "fr-FR", t: (key: string) => key }),
}));
vi.mock("./settings", () => ({
  useAppSettings: () => ({
    settings: { noteLockMinutes: 10 },
    updateSettings: state.updateSettings,
  }),
}));
vi.mock("./theme", () => ({
  useTheme: () => ({ theme: "light", setThemePreference: vi.fn() }),
}));
vi.mock("./components/agents/AgentWorkspace", () => ({
  AgentWorkspace: ({
    gitPanelContainer,
    gitPanelExpanded,
    gitPanelVisible,
    hidden,
    boardRequest,
    onGitPanelExpandedChange,
    onGitPanelVisibleChange,
    onBoardChange,
    onBoardIssuePanelChange,
    sidebarContainer,
    registerTransitionGuard,
  }: {
    gitPanelContainer?: HTMLElement | null;
    gitPanelExpanded: boolean;
    gitPanelVisible: boolean;
    hidden: boolean;
    boardRequest?: { board: AgentBoard | null };
    onGitPanelExpandedChange: (expanded: boolean) => void;
    onGitPanelVisibleChange: (visible: boolean) => void;
    onBoardChange: (board: AgentBoard | null) => void;
    onBoardIssuePanelChange: (open: boolean) => void;
    sidebarContainer?: HTMLElement | null;
    registerTransitionGuard: (guard: AgentTransitionGuard) => () => void;
  }) => {
    if (state.agentLoadPromise && !state.agentLoadResolved)
      throw state.agentLoadPromise;
    const [closing, setClosing] = useState(false);
    const [draft, setDraft] = useState("");
    useEffect(() => {
      state.mountAgents();
      return () => {
        state.unmountAgents();
      };
    }, []);
    useEffect(() => {
      if (boardRequest) onBoardChange(boardRequest.board);
    }, [boardRequest, onBoardChange]);
    useEffect(
      () =>
        registerTransitionGuard({
          prepare: () => {
            setClosing(true);
            return state.prepareAgents();
          },
          cancel: () => {
            state.cancelAgents();
            setClosing(false);
          },
          hasPendingWork: () => true,
        }),
      [registerTransitionGuard],
    );
    return createElement(
      "div",
      { "data-agent-workspace": true, "data-closing": closing, hidden },
      createElement(
        "button",
        {
          "aria-controls": "workspace-agent-git",
          onClick: () => onGitPanelVisibleChange(!gitPanelVisible),
        },
        "Changements",
      ),
      createElement(
        "button",
        {
          "aria-label": "Expand changes",
          onClick: () => onGitPanelExpandedChange(!gitPanelExpanded),
        },
        "Agrandir",
      ),
      createElement(
        "button",
        {
          "aria-label": "Write agent draft",
          onClick: () => setDraft("Draft preserved"),
        },
        "Brouillon",
      ),
      createElement(
        "button",
        {
          "aria-label": "Open board issue",
          onClick: () => onBoardIssuePanelChange(true),
        },
        "Issue",
      ),
      createElement("span", { "data-agent-draft": true }, draft),
      sidebarContainer
        ? createPortal(
            createElement(
              "nav",
              { "data-agent-navigation": true, hidden },
              "Agent projects",
            ),
            sidebarContainer,
          )
        : null,
      gitPanelContainer
        ? createPortal(
            createElement(
              "section",
              {
                "data-agent-git-panel": true,
                hidden: hidden || !gitPanelVisible,
              },
              "Git backend pending",
            ),
            gitPanelContainer,
          )
        : null,
    );
  },
}));
vi.mock("./components/ResizableWorkspace", () => ({
  ResizableWorkspace: ({
    sidebar,
    browser,
    editor,
    editorVisible,
    rightPanel,
    rightPanelExpanded,
    rightPanelVisible,
    sidebarVisible,
  }: {
    sidebar: ReactNode;
    browser: ReactNode;
    editor: ReactNode;
    editorVisible: boolean;
    rightPanel: ReactNode;
    rightPanelExpanded: boolean;
    rightPanelVisible: boolean;
    sidebarVisible: boolean;
  }) =>
    createElement(
      "div",
      {
        "data-right-panel-expanded": rightPanelExpanded,
        "data-right-panel-visible": rightPanelVisible,
        "data-sidebar-visible": sidebarVisible,
      },
      sidebar,
      createElement("div", { "data-workspace-browser": true }, browser),
      createElement(
        "div",
        { "data-workspace-editor": true, hidden: !editorVisible },
        editor,
      ),
      createElement("div", { "data-workspace-right": true }, rightPanel),
    ),
}));
vi.mock("./components/AppTitleBar", () => ({ AppTitleBar: () => null }));
vi.mock("./components/EditorPane", () => ({
  EditorPane: ({
    selectedNote,
    readOnly,
  }: {
    selectedNote: Note | null;
    readOnly: boolean;
  }) =>
    createElement("div", {
      "data-editor-note": selectedNote?.id ?? "none",
      "data-read-only": readOnly,
    }),
}));
vi.mock("./components/NoteBrowser", () => ({
  NoteBrowser: ({ isLoading }: { isLoading: boolean }) =>
    createElement("div", { "data-browser-loading": isLoading }),
}));
// Base UI tooltips never settle in jsdom once their trigger receives focus.
vi.mock("@base-ui/react/tooltip", () => ({
  Tooltip: {
    Provider: ({ children }: { children: ReactNode }) => children,
    Root: ({ children }: { children: ReactNode }) => children,
    Trigger: ({ render }: { render: ReactNode }) => render,
    Portal: () => null,
  },
}));
vi.mock("./components/Sidebar", () => ({
  Sidebar: () =>
    createElement("div", { "data-notes-navigation": true }, "Note collections"),
}));
vi.mock("./components/SettingsModal", () => ({
  SettingsModal: () => createElement("div", { "data-settings-modal": true }),
}));
vi.mock("./components/StatusBar", () => ({
  StatusBar: ({
    onSelectVault,
    showNotesInfo,
  }: {
    onSelectVault: typeof state.selectVault;
    showNotesInfo: boolean;
  }) => {
    state.selectVault = onSelectVault;
    return createElement("div", { "data-notes-info": showNotesInfo });
  },
}));
vi.mock("./components/tasks/TaskBoard", () => ({ TaskBoard: () => null }));
vi.mock("./components/tasks/TaskLinkedNoteEditor", () => ({
  TaskLinkedNoteEditor: () => null,
}));
const note: Note = {
  id: "old-note",
  title: "Old note",
  content: "Content",
  kind: "notes",
  archived: false,
  favorite: false,
  pinned: false,
  createdAt: "2025-01-01T00:00:00Z",
  updatedAt: "2025-01-01T00:00:00Z",
};
const gitToggle = { key: "b", code: "KeyB", ctrlKey: true, altKey: true };
const gitExpand = { key: "M", code: "KeyM", ctrlKey: true, shiftKey: true };
let container: HTMLDivElement;
let root: Root;
const render = () => act(async () => root.render(createElement(App)));
const inert = () =>
  container.querySelector(".workspace-stage")?.hasAttribute("inert");
const attr = (name: string) =>
  container.querySelector(`[${name}]`)?.getAttribute(name);
const activity = (label: string) =>
  button(label, container.querySelector(".activity-bar")!);
async function select(label: string) {
  await act(async () => activity(label).click());
  await render();
}
function keydown(init: KeyboardEventInit, target: EventTarget = document) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}
const pressKey = (init: KeyboardEventInit, target?: EventTarget) =>
  act(async () => void keydown(init, target));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  state.reactiveView = false;
  state.searchQuery = "";
  state.agentLoadPromise = null;
  state.agentLoadResolved = false;
  state.flushPendingTasks.mockResolvedValue(undefined);
  state.prepareAgents.mockResolvedValue(true);
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.resetAllMocks();
  state.activeView = "tasks";
  state.selectedNote = null;
  state.isLoading = false;
});

it("blocks native webview shortcuts without swallowing project search", async () => {
  await render();
  for (const shortcut of [
    { key: "f", ctrlKey: true },
    { key: "f", metaKey: true },
    { key: "g", ctrlKey: true },
    { key: "g", metaKey: true, shiftKey: true },
    { key: "F3" },
    { key: "F3", shiftKey: true },
    { key: "p", ctrlKey: true },
    { key: "p", metaKey: true },
    { key: "r", ctrlKey: true },
    { key: "r", metaKey: true },
    { key: "r", ctrlKey: true, shiftKey: true },
    { key: "F5" },
    { key: "F5", ctrlKey: true },
    { key: "F5", shiftKey: true },
  ]) {
    expect(keydown(shortcut).defaultPrevented).toBe(true);
  }
  expect(
    keydown({ key: "f", ctrlKey: true, shiftKey: true }).defaultPrevented,
  ).toBe(false);
});

it("steps the agent text size within its options from the agents view only", async () => {
  state.updateSettings.mockResolvedValue(undefined);
  await render();
  expect(keydown({ key: "=", ctrlKey: true }).defaultPrevented).toBe(false);
  expect(state.updateSettings).not.toHaveBeenCalled();
  await act(async () => root.unmount());

  state.activeView = "agents";
  root = createRoot(container);
  await render();
  const canvas = document.createElement("div");
  canvas.className = "design-canvas";
  const inCanvas = canvas.appendChild(document.createElement("div"));
  document.body.appendChild(canvas);
  onTestFinished(() => canvas.remove());
  for (const [init, from, to] of [
    [{ key: "+", ctrlKey: true, shiftKey: true }, 100, 110],
    [{ key: "=", ctrlKey: true }, 150, 150],
    [{ key: "-", ctrlKey: true }, 80, 80],
    [{ key: "-", code: "Digit6", ctrlKey: true }, 125, 110],
    [{ key: "à", code: "Digit0", ctrlKey: true }, 150, 100],
    [{ key: "=", ctrlKey: true, altKey: true }, null, null],
    [{ key: "]", code: "Equal", ctrlKey: true }, null, null],
    [{ key: "_", code: "Minus", ctrlKey: true, shiftKey: true }, null, null],
    [{ key: "=", ctrlKey: true }, "canvas", null],
  ] as const) {
    state.updateSettings.mockClear();
    const prevented = keydown(
      init,
      from === "canvas" ? inCanvas : document,
    ).defaultPrevented;
    if (from === null || from === "canvas") {
      expect(prevented).toBe(false);
      expect(state.updateSettings).not.toHaveBeenCalled();
      continue;
    }
    expect(prevented).toBe(true);
    const patch = state.updateSettings.mock.calls[0][0];
    expect(patch({ agentTextSize: from })).toEqual({ agentTextSize: to });
  }
});

it.each(["close", "vault"] as const)(
  "waits for tasks under the inert lock before %s",
  async (reason) => {
    const tasks = deferred<void>();
    state.flushPendingTasks.mockImplementation(() => {
      expect(inert()).toBe(true);
      return tasks.promise;
    });
    const destroy = vi.fn();
    await render();
    let transition!: Promise<void>;
    await act(async () => {
      transition =
        reason === "vault"
          ? state.selectVault("other")
          : state.close.beforeClose().then((ready) => {
              if (ready) destroy();
            });
    });
    expect(state.flushPendingTasks).toHaveBeenCalledTimes(1);
    expect(state.changeVault).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    expect(inert()).toBe(true);
    await act(async () => {
      tasks.resolve();
      await transition;
    });
    expect(
      reason === "vault" ? state.changeVault : destroy,
    ).toHaveBeenCalledTimes(1);
  },
);

it("keeps the selected editor read-only while a vault loads under the inert lock", async () => {
  state.activeView = "all";
  state.selectedNote = { ...note };
  const vault = deferred<void>();
  state.changeVault.mockImplementation(() => {
    state.isLoading = true;
    return vault.promise;
  });
  await render();
  const editor = container.querySelector("[data-editor-note]");
  let changing!: Promise<void>;
  await act(async () => {
    changing = state.selectVault("other");
  });
  await render();
  expect(inert()).toBe(true);
  expect(attr("data-browser-loading")).toBe("false");
  expect(container.querySelector("[data-editor-note]")).toBe(editor);
  expect(editor?.getAttribute("data-editor-note")).toBe("old-note");
  expect(editor?.getAttribute("data-read-only")).toBe("true");
  expect(state.changeVault).toHaveBeenCalledTimes(1);
  await act(async () => {
    state.selectedNote = { ...state.selectedNote!, id: "new-note" };
    state.isLoading = false;
    vault.resolve();
    await changing;
  });
  expect(inert()).toBe(false);
  expect(editor?.getAttribute("data-editor-note")).toBe("new-note");
  expect(editor?.getAttribute("data-read-only")).toBe("false");
});

it("keeps the current note when flushing tasks fails before a vault change", async () => {
  state.activeView = "all";
  state.selectedNote = { ...note };
  const rejectTasks = deferred<void>();
  state.flushPendingTasks.mockReturnValue(rejectTasks.promise);
  await render();
  let changing!: Promise<void>;
  await act(async () => {
    changing = state.selectVault("other");
  });
  expect(inert()).toBe(true);
  expect(attr("data-read-only")).toBe("true");
  await act(async () => {
    rejectTasks.reject(new Error("disk full"));
    await changing;
  });
  expect(state.changeVault).not.toHaveBeenCalled();
  expect(inert()).toBe(false);
  expect(attr("data-editor-note")).toBe("old-note");
  expect(attr("data-read-only")).toBe("false");
});

it("does not release a vault transition when a concurrent close is cancelled", async () => {
  const resolveVault = deferred<void>();
  state.changeVault.mockReturnValue(resolveVault.promise);
  await render();
  let changing!: Promise<void>;
  await act(async () => {
    changing = state.selectVault("other");
  });
  expect(state.changeVault).toHaveBeenCalledTimes(1);
  await act(async () => {
    expect(await state.close.beforeClose()).toBe(false);
    state.close.onCloseCancelled?.();
  });
  expect(inert()).toBe(true);
  await act(async () => {
    resolveVault.resolve();
    await changing;
  });
  expect(inert()).toBe(false);
});

it.each([true, false])(
  "wires the unique close guard and keeps workspace locked until close on success=%s",
  async (success) => {
    const tasks = deferred<void>();
    state.flushPendingTasks.mockImplementation(() => {
      expect(inert()).toBe(true);
      return tasks.promise;
    });
    await render();
    let closing!: Promise<boolean>;
    act(() => {
      closing = state.close.beforeClose();
    });
    await act(async () => {});
    expect(state.flushPendingTasks).toHaveBeenCalledTimes(1);
    expect(await state.close.beforeClose()).toBe(false);
    await act(async () => {
      if (success) tasks.resolve();
      else tasks.reject(new Error("disk full"));
      expect(await closing).toBe(success);
    });
    expect(inert()).toBe(success);
    // A later notes flush or native destroy failure cancels the prepared close.
    act(() => state.close.onCloseCancelled?.());
    expect(inert()).toBe(false);
  },
);

it.each([
  ["all", "true"],
  ["agents", "false"],
])(
  "sets Notes status information visibility in %s",
  async (activeView, visible) => {
    state.activeView = activeView;
    await render();
    expect(attr("data-notes-info")).toBe(visible);
  },
);

it("shows an accessible spinner without visible loading text when Agents suspends at startup", async () => {
  state.activeView = "agents";
  state.agentLoadPromise = new Promise<void>(() => {});
  await render();
  const status = container.querySelector<HTMLElement>('[role="status"]');
  expect(status).not.toBeNull();
  expect(status?.closest("[hidden]")).toBeNull();
  const label = agentStringsForLocale("fr").loading;
  expect(status?.getAttribute("aria-label")).toBe(label);
  expect(container.textContent).not.toContain(label);
});

it.each(["after pending renders", "in the same task"])(
  "keeps the last Notes intent when Agents suspends %s",
  async (timing) => {
    state.activeView = "all";
    state.reactiveView = true;
    const agents = deferred<void>();
    state.agentLoadPromise = agents.promise;
    await render();
    const notesButton = activity("sidebar.notes");
    const agentsButton = activity("views.agents");
    if (timing === "in the same task") {
      act(() => {
        agentsButton.click();
        notesButton.click();
      });
    } else {
      act(() => agentsButton.click());
      act(() => notesButton.click());
    }
    expect(state.selectView.mock.calls.map(([view]) => view)).toEqual([
      "agents",
      "all",
    ]);
    state.agentLoadResolved = true;
    await act(async () => {
      agents.resolve();
      await state.agentLoadPromise;
    });
    expect(notesButton.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector("[data-agent-workspace]")).toBeNull();
    expect(state.mountAgents).not.toHaveBeenCalled();
  },
);

it("does not clear an existing search when Notes is already selected", async () => {
  state.activeView = "all";
  state.searchQuery = "needle";
  await render();
  act(() => activity("sidebar.notes").click());
  expect(state.selectView).not.toHaveBeenCalled();
  expect(state.searchQuery).toBe("needle");
});

it("returns from the Tasks tab to the last notes view", async () => {
  state.activeView = "archive";
  state.reactiveView = true;
  await render();
  const tasksButton = activity("views.tasks");
  act(() => tasksButton.click());
  expect(tasksButton.getAttribute("aria-current")).toBe("page");
  expect(
    container.querySelector<HTMLElement>("#workspace-notes-navigation")?.hidden,
  ).toBe(true);
  act(() => activity("sidebar.notes").click());
  expect(state.selectView.mock.calls.map(([view]) => view)).toEqual([
    "tasks",
    "archive",
  ]);
});

it("steps back and forward through the views shown with Ctrl+[, Ctrl+] and the mouse buttons", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  state.activeView = "archive";
  state.reactiveView = true;
  await render();
  vi.setSystemTime(1000);
  act(() => activity("views.tasks").click());
  vi.setSystemTime(2000);
  await pressKey({ key: "[", ctrlKey: true });
  vi.setSystemTime(3000);
  // AZERTY: the physical "]" key types "$".
  await pressKey({ key: "$", code: "BracketRight", ctrlKey: true });
  await pressKey({ key: "]", ctrlKey: true });
  vi.setSystemTime(4000);
  const mouseBack = new MouseEvent("mouseup", {
    button: 3,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void document.dispatchEvent(mouseBack));
  expect(mouseBack.defaultPrevented).toBe(true);
  expect(state.selectView.mock.calls.map(([view]) => view)).toEqual([
    "tasks",
    "archive",
    "tasks",
    "archive",
  ]);
});

it("restores a saved activity tab order and persists a dragged one", async () => {
  localStorage.setItem("soreno:activity-tab-order", "tasks,bogus,tasks");
  state.activeView = "all";
  document.body.append(container);
  const labels = () =>
    [...container.querySelectorAll(".activity-bar-items [aria-label]")].map(
      (item) => item.getAttribute("aria-label"),
    );
  const pointer = (target: EventTarget, type: string, y: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: 20,
      clientY: y,
    });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "mouse" },
    });
    target.dispatchEvent(event);
  };
  await render();
  expect(labels()).toEqual([
    "views.tasks",
    "Kanban",
    "views.automations",
    "views.design",
    "sidebar.notes",
  ]);
  const box = (top: number, bottom: number) =>
    ({
      left: 0,
      right: 58,
      top,
      bottom,
      width: 58,
      height: bottom - top,
    }) as DOMRect;
  container.querySelector<HTMLElement>(
    ".activity-bar-items",
  )!.getBoundingClientRect = () => box(0, 300);
  container
    .querySelectorAll<HTMLElement>(".activity-bar-slot")
    .forEach((slot, index) => {
      slot.getBoundingClientRect = () => box(index * 50, index * 50 + 50);
    });
  const tasksButton = activity("views.tasks");
  act(() => pointer(tasksButton, "pointerdown", 25));
  act(() => pointer(document, "pointermove", 290));
  act(() => pointer(document, "pointerup", 290));
  act(() => tasksButton.click());

  expect(labels()).toEqual([
    "Kanban",
    "views.automations",
    "views.design",
    "sidebar.notes",
    "views.tasks",
  ]);
  expect(localStorage.getItem("soreno:activity-tab-order")).toBe(
    "kanban,automations,design,notes,tasks",
  );
  expect(state.selectView).not.toHaveBeenCalled();
});

it("respects a persisted hidden Git panel", async () => {
  localStorage.setItem("soreno:git-panel-open", "false");
  state.activeView = "agents";
  await render();
  expect(attr("data-right-panel-visible")).toBe("false");
  expect(
    container.querySelector<HTMLElement>("[data-agent-git-panel]")?.hidden,
  ).toBe(true);
  expect(localStorage.getItem("soreno:git-panel-open")).toBe("false");
});

it("lazy mounts agents once and preserves their workspace across view and vault changes", async () => {
  await render();
  expect(state.mountAgents).not.toHaveBeenCalled();
  state.activeView = "agents";
  await render();
  const workspace = container.querySelector<HTMLElement>(
    "[data-agent-workspace]",
  )!;
  const gitPanel = container.querySelector<HTMLElement>(
    "[data-agent-git-panel]",
  );
  const draft = () =>
    workspace.querySelector("[data-agent-draft]")?.textContent;
  expect(workspace).not.toBeNull();
  expect(workspace.hidden).toBe(false);
  expect(attr("data-right-panel-expanded")).toBe("false");
  expect(gitPanel?.hidden).toBe(false);
  await act(async () => button("Expand changes", workspace).click());
  expect(attr("data-right-panel-expanded")).toBe("true");
  await act(async () => button("Write agent draft", workspace).click());
  expect(draft()).toBe("Draft preserved");
  await act(async () => button("Changements", workspace).click());
  expect(attr("data-right-panel-visible")).toBe("false");
  expect(gitPanel?.hidden).toBe(true);
  state.activeView = "all";
  await render();
  expect(container.querySelector("[data-agent-workspace]")).toBe(workspace);
  expect(container.querySelector("[data-agent-git-panel]")).toBe(gitPanel);
  expect(workspace.hidden).toBe(true);
  state.activeView = "agents";
  await render();
  expect(container.querySelector("[data-agent-git-panel]")).toBe(gitPanel);
  expect(gitPanel?.hidden).toBe(true);
  expect(attr("data-right-panel-expanded")).toBe("true");
  expect(draft()).toBe("Draft preserved");
  await act(async () => {
    await state.selectVault("other");
  });
  expect(state.prepareAgents).not.toHaveBeenCalled();
  expect(state.cancelAgents).not.toHaveBeenCalled();
  state.flushPendingTasks.mockRejectedValue(new Error("disk full"));
  await act(async () => {
    await state.selectVault("other");
  });
  expect(state.cancelAgents).not.toHaveBeenCalled();
  expect(state.mountAgents).toHaveBeenCalledOnce();
  expect(state.unmountAgents).not.toHaveBeenCalled();
});

it.each(["task error", "agent error"])(
  "cancels agent preparation and allows retry after %s",
  async (failure) => {
    state.activeView = "agents";
    if (failure === "task error")
      state.flushPendingTasks.mockRejectedValue(new Error("disk full"));
    if (failure === "agent error")
      state.prepareAgents.mockRejectedValue(new Error("agent failed"));
    await render();
    await act(async () => {
      expect(await state.close.beforeClose()).toBe(false);
    });
    expect(state.cancelAgents).toHaveBeenCalledOnce();
    expect(attr("data-closing")).toBe("false");
    expect(inert()).toBe(false);
    state.prepareAgents.mockResolvedValue(true);
    state.flushPendingTasks.mockResolvedValue(undefined);
    await act(async () => {
      expect(await state.close.beforeClose()).toBe(true);
    });
    expect(state.prepareAgents).toHaveBeenCalledTimes(2);
    expect(state.cancelAgents).toHaveBeenCalledOnce();
    expect(attr("data-closing")).toBe("true");
  },
);

it("keeps agents locked after successful preparation until native close is cancelled", async () => {
  state.activeView = "agents";
  await render();
  await act(async () => {
    expect(await state.close.beforeClose()).toBe(true);
  });
  expect(state.cancelAgents).not.toHaveBeenCalled();
  expect(attr("data-closing")).toBe("true");
  expect(inert()).toBe(true);
  act(() => state.close.onCloseCancelled?.());
  expect(state.cancelAgents).toHaveBeenCalledOnce();
  expect(attr("data-closing")).toBe("false");
  expect(inert()).toBe(false);
});

it.each([
  ["favorites", "favorites"],
  ["type:removed", "all"],
])(
  "switches the single sidebar from %s to Agents and restores %s without unmounting",
  async (initialView, restoredView) => {
    state.activeView = initialView;
    await render();
    const notesNavigation = container.querySelector("[data-notes-navigation]");
    const notesPanel = container.querySelector<HTMLElement>(
      "#workspace-notes-navigation",
    )!;
    const agentsPanel = container.querySelector<HTMLElement>(
      "#workspace-agents-navigation",
    )!;
    expect(notesPanel.hidden).toBe(false);
    expect(agentsPanel.hidden).toBe(true);
    expect(state.mountAgents).not.toHaveBeenCalled();

    await select("views.agents");
    expect(state.selectView).toHaveBeenLastCalledWith("agents");
    expect(notesPanel.hidden).toBe(true);
    expect(agentsPanel.hidden).toBe(false);
    const agentsNavigation = agentsPanel.querySelector(
      "[data-agent-navigation]",
    );
    const workspace = container.querySelector("[data-agent-workspace]");
    expect(agentsNavigation).not.toBeNull();
    expect(container.querySelectorAll(".workspace-navigation")).toHaveLength(1);

    await select("sidebar.notes");
    expect(state.selectView).toHaveBeenLastCalledWith(restoredView);
    expect(notesPanel.hidden).toBe(false);
    expect(agentsPanel.hidden).toBe(true);
    expect(container.querySelector("[data-notes-navigation]")).toBe(
      notesNavigation,
    );
    expect(container.querySelector("[data-agent-workspace]")).toBe(workspace);
    expect(agentsPanel.querySelector("[data-agent-navigation]")).toBe(
      agentsNavigation,
    );
    await select("views.agents");
    expect(state.mountAgents).toHaveBeenCalledOnce();
    expect(state.unmountAgents).not.toHaveBeenCalled();
    expect(state.prepareAgents).not.toHaveBeenCalled();
    expect(state.cancelAgents).not.toHaveBeenCalled();
  },
);

it("opens Kanban without the project sidebar and returns to Projects from the activity bar", async () => {
  state.activeView = "all";
  await render();
  const agentsPanel = container.querySelector<HTMLElement>(
    "#workspace-agents-navigation",
  )!;
  const rightPanelVisible = () => attr("data-right-panel-visible");

  await select("Kanban");
  expect(state.selectView).toHaveBeenLastCalledWith("agents");
  expect(activity("Kanban").getAttribute("aria-current")).toBe("page");
  expect(activity("views.agents").hasAttribute("aria-current")).toBe(false);
  expect(agentsPanel.hidden).toBe(true);
  expect(attr("data-sidebar-visible")).toBe("false");
  // The Git panel stays out of the board; an opened issue takes the right panel.
  expect(rightPanelVisible()).toBe("false");
  await act(async () => button("Open board issue", container).click());
  expect(rightPanelVisible()).toBe("true");
  // The panel shortcut hides and shows the issue, leaving the Git panel's setting alone.
  await pressKey(gitToggle);
  expect(rightPanelVisible()).toBe("false");
  await pressKey(gitToggle);
  expect(rightPanelVisible()).toBe("true");
  await pressKey(gitToggle);
  await pressKey(gitExpand);
  expect(attr("data-right-panel-expanded")).toBe("true");

  // Leaving the board collapses the panel so the requested session shows.
  await select("views.agents");
  expect(activity("views.agents").getAttribute("aria-current")).toBe("page");
  expect(agentsPanel.hidden).toBe(false);
  expect(attr("data-sidebar-visible")).toBe("true");
  expect(rightPanelVisible()).toBe("true");
  expect(attr("data-right-panel-expanded")).toBe("false");

  await select("sidebar.notes");
  expect(state.selectView).toHaveBeenLastCalledWith("all");
  expect(activity("sidebar.notes").getAttribute("aria-current")).toBe("page");
  expect(agentsPanel.hidden).toBe(true);

  expect(container.querySelector("[data-settings-modal]")).toBeNull();
  await act(async () => activity("sidebar.settings").click());
  expect(container.querySelector("[data-settings-modal]")).not.toBeNull();
});

it("toggles the sidebar with Ctrl+B unless a focused editor handled the key", async () => {
  state.activeView = "all";
  const visible = () => attr("data-sidebar-visible");
  document.body.append(container);
  await render();
  await act(async () => {
    const handled = new KeyboardEvent("keydown", {
      key: "b",
      ctrlKey: true,
      cancelable: true,
    });
    handled.preventDefault();
    document.dispatchEvent(handled);
  });
  await pressKey({ key: "b", metaKey: true });
  expect(visible()).toBe("true");

  const sidebarButton = document.createElement("button");
  container.querySelector("#workspace-notes-navigation")!.append(sidebarButton);
  sidebarButton.focus();
  await pressKey({ key: "b", ctrlKey: true });
  expect(visible()).toBe("false");
  expect(document.activeElement).toBe(activity("sidebar.notes"));
  sidebarButton.remove();
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(visible()).toBe("false");

  await select("views.agents");
  await select("sidebar.notes");
  expect(visible()).toBe("false");
  await select("sidebar.notes");
  expect(visible()).toBe("true");
});

it("runs a command palette entry once the palette has closed", async () => {
  state.activeView = "all";
  document.body.append(container);
  await render();
  const open = await act(async () =>
    keydown({ key: "P", ctrlKey: true, shiftKey: true }),
  );
  expect(open.defaultPrevented).toBe(true);
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
  await act(async () => setInputValue(input, "hidesidebar"));
  await pressKey({ key: "Enter" }, input);

  expect(document.querySelector('[role="combobox"]')).toBeNull();
  expect(attr("data-sidebar-visible")).toBe("false");
  expect(localStorage.getItem("soreno:recent-commands")).toBe(
    '["layout.sidebar"]',
  );
});

it("toggles and expands the Git panel with Ctrl+Alt+B and Ctrl+Shift+M even from a terminal that consumes keys", async () => {
  state.activeView = "agents";
  const visible = () => attr("data-right-panel-visible");
  const expanded = () => attr("data-right-panel-expanded");
  const terminal = document.createElement("textarea");
  terminal.addEventListener("keydown", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  const press = (init: KeyboardEventInit) => pressKey(init, terminal);
  document.body.append(container, terminal);
  onTestFinished(() => terminal.remove());
  await render();
  expect(visible()).toBe("true");
  await press({ ...gitToggle, key: "{" });
  expect(visible()).toBe("true");
  await press(gitToggle);
  expect(visible()).toBe("false");
  await press(gitToggle);
  expect(visible()).toBe("true");

  await press(gitExpand);
  expect(expanded()).toBe("true");
  await press(gitExpand);
  expect(expanded()).toBe("false");
  expect(visible()).toBe("true");
  // From a closed panel, the chord opens it expanded.
  await press(gitToggle);
  await press(gitExpand);
  expect(visible()).toBe("true");
  expect(expanded()).toBe("true");
  // Non-Latin layout: the physical key, not Ctrl+M (Enter) to the terminal.
  await press({ ...gitExpand, key: "Ь" });
  expect(expanded()).toBe("false");
  // The logical letter wins over its physical position (AZERTY).
  await press({ ...gitExpand, code: "Semicolon" });
  expect(expanded()).toBe("true");
  await press({ ...gitExpand, key: "?" });
  expect(expanded()).toBe("true");
});

it("allows the agent close confirmation to veto closing before locking the workspace", async () => {
  state.activeView = "agents";
  state.prepareAgents.mockResolvedValue(false);
  await render();
  await act(async () => {
    expect(await state.close.beforeClose()).toBe(false);
  });
  expect(state.prepareAgents).toHaveBeenCalledOnce();
  expect(state.cancelAgents).toHaveBeenCalledOnce();
  expect(state.flushPendingTasks).not.toHaveBeenCalled();
  expect(inert()).toBe(false);
});
