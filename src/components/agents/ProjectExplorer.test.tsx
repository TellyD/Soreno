// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeAgentTerminal } from "../../data/agentSessionsApi";
import { writeClipboardText } from "../../data/clipboard";
import * as api from "../../data/projectFilesApi";
import {
  projectFileGitStatus,
  type ProjectFileContent,
  type ProjectFileEntry,
  type ProjectFileListing,
} from "../../domain/projectFiles";
import { readRecentProjectFiles } from "../../domain/recentProjectFiles";
import { clearNotifications, getNotifications } from "../../notifications";
import { deferred } from "../../testing/deferred";
import { stubEditorGeometry } from "../markdown-editor/testGeometry";
import { button } from "../ui/testButton";
import { stubModalSelector } from "../ui/testTopLayer";
import { setInputValue } from "../ui/testInput";
import { ProjectExplorer, type ProjectExplorerGuard } from "./ProjectExplorer";
import { localTestProject as project } from "./testProject";

const runtime = vi.hoisted(() => ({ theme: "light" }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ locale: "fr-FR" }) }));
vi.mock("../../settings", () => ({
  useAppSettings: () => ({ settings: { materialFileIconsEnabled: false } }),
}));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: runtime.theme }),
}));
vi.mock("../../data/projectFilesApi", () => ({
  listProjectFiles: vi.fn(),
  readProjectFile: vi.fn(),
  writeProjectFile: vi.fn(),
  createProjectFile: vi.fn(),
  renameProjectFile: vi.fn(),
  deleteProjectFile: vi.fn(),
  duplicateProjectFile: vi.fn(),
  pasteProjectFiles: vi.fn(),
}));
vi.mock("../../data/agentSessionsApi", () => ({
  writeAgentTerminal: vi.fn(),
}));
vi.mock("../../data/clipboard", () => ({ writeClipboardText: vi.fn() }));

type Props = Partial<ComponentProps<typeof ProjectExplorer>>;

let container: HTMLDivElement;
let root: Root;
let restoreGeometry: () => void;

const file = (
  path: string,
  overrides: Partial<ProjectFileEntry> = {},
): ProjectFileEntry => ({
  name: path.split("/").pop()!,
  path,
  kind: "file",
  editable: true,
  ...overrides,
});
const dir = (
  path: string,
  overrides: Partial<ProjectFileEntry> = {},
): ProjectFileEntry => ({
  name: path.split("/").pop()!,
  path,
  kind: "directory",
  editable: false,
  ...overrides,
});
const listing = (...entries: ProjectFileEntry[]): ProjectFileListing => ({
  entries,
  truncated: false,
});
const agentTarget = {
  sessionId: "s1",
  projectId: project.id,
  name: "Claude",
  executable: "claude",
};
const save = { key: "s", ctrlKey: true };

beforeEach(() => {
  runtime.theme = "light";
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  restoreGeometry = stubEditorGeometry();
  stubModalSelector();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(api.listProjectFiles).mockImplementation(
    async (_projectId, directory) =>
      directory === ""
        ? listing(
            dir("src"),
            file("README.md"),
            file("image.png", { editable: false }),
          )
        : listing(file("src/App.tsx")),
  );
  vi.mocked(api.readProjectFile).mockImplementation(
    async (_projectId, path) => ({ path, content: "hello\r\n", version: "v1" }),
  );
  vi.mocked(api.writeProjectFile).mockResolvedValue({ version: "v2" });
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  clearNotifications();
  container.remove();
  restoreGeometry();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function rerender(props: Props = {}) {
  return act(async () =>
    root.render(<ProjectExplorer project={project} {...props} />),
  );
}

async function render(props: Props = {}) {
  await rerender(props);
  await act(async () =>
    vi.waitFor(() =>
      expect(api.listProjectFiles).toHaveBeenCalledWith(project.id, ""),
    ),
  );
}

const currentEditor = () =>
  EditorView.findFromDOM(container.querySelector(".cm-editor")!)!;

// The header close icon is also labelled "Annuler"; target the footer button.
const dialogFooter = () =>
  document.querySelector<HTMLElement>(".confirmation-dialog-footer")!;

const busy = () =>
  container.querySelector(".project-explorer")?.getAttribute("aria-busy");

const press = (target: Element, init: KeyboardEventInit) =>
  act(async () =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    ),
  );

const refresh = () =>
  act(async () => button("Actualiser les fichiers", container).click());

async function openFile(name: string) {
  await act(async () => button(name, container).click());
  await act(async () =>
    vi.waitFor(() =>
      expect(container.querySelector(".cm-editor")).not.toBeNull(),
    ),
  );
  return currentEditor();
}

async function expand(directory: string, child: string) {
  await act(async () => button(directory, container).click());
  await act(async () =>
    vi.waitFor(() => expect(button(child, container)).toBeTruthy()),
  );
}

async function openRowMenu(text: string) {
  const row = button(text, container);
  row.focus();
  await press(row, { key: "F10", shiftKey: true });
}

function menuItem(label: string) {
  const item = [
    ...document.querySelectorAll<HTMLButtonElement>(".app-menu-item"),
  ].find((candidate) => candidate.textContent === label);
  if (!item) throw new Error(`Missing menu item: ${label}`);
  return item;
}

async function submitPathDialog(value: string) {
  const field = document.querySelector<HTMLInputElement>(
    ".project-file-path-dialog input",
  )!;
  await act(async () => {
    setInputValue(field, value);
  });
  await act(async () => field.form!.requestSubmit());
}

function selectedText(editor: EditorView) {
  const { from, to } = editor.state.selection.main;
  return editor.state.sliceDoc(from, to);
}

it("opens, reveals in the tree and acknowledges a requested file", async () => {
  const onOpenFileRequestHandled = vi.fn();
  await render();
  await rerender({
    openFileRequest: { id: 1, path: "src/App.tsx", projectId: project.id },
    onOpenFileRequestHandled,
  });

  await act(async () =>
    vi.waitFor(() =>
      expect(api.readProjectFile).toHaveBeenCalledWith(
        project.id,
        "src/App.tsx",
      ),
    ),
  );
  expect(onOpenFileRequestHandled).toHaveBeenCalledWith(1);
  await act(async () =>
    vi.waitFor(() =>
      expect(
        container
          .querySelector('[data-entry-path="src/App.tsx"]')
          ?.getAttribute("aria-current"),
      ).toBe("page"),
    ),
  );
  expect(
    container
      .querySelector('[data-entry-path="src"]')
      ?.getAttribute("aria-expanded"),
  ).toBe("true");
});

it("acknowledges a quick-open request cancelled by the discard guard", async () => {
  await render();
  const editor = await openFile("README.md");
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "changed " } }),
  );
  vi.mocked(api.readProjectFile).mockClear();
  const onOpenFileRequestHandled = vi.fn();

  await rerender({
    openFileRequest: { id: 2, path: "src/App.tsx", projectId: project.id },
    onOpenFileRequestHandled,
  });
  await act(async () => button("Annuler", dialogFooter()).click());

  expect(api.readProjectFile).not.toHaveBeenCalled();
  expect(onOpenFileRequestHandled).toHaveBeenCalledWith(2);
});

it("selects the requested range when opening a file from project search", async () => {
  vi.mocked(api.readProjectFile).mockImplementation(
    async (_projectId, path) => ({
      path,
      content: "first\nconst value = 1;\nlast\n",
      version: "v1",
    }),
  );
  await render();
  await rerender({
    openFileRequest: {
      id: 1,
      path: "src/App.tsx",
      projectId: project.id,
      selection: { line: 2, start: 6, end: 11 },
    },
  });
  await act(async () =>
    vi.waitFor(() =>
      expect(container.querySelector(".cm-editor")).not.toBeNull(),
    ),
  );
  expect(selectedText(currentEditor())).toBe("value");
  expect(document.activeElement).toBe(currentEditor().contentDOM);
  vi.mocked(api.readProjectFile).mockClear();

  await rerender({
    openFileRequest: {
      id: 2,
      path: "src/App.tsx",
      projectId: project.id,
      selection: { line: 3, start: 0, end: 4 },
    },
  });
  expect(api.readProjectFile).not.toHaveBeenCalled();
  expect(selectedText(currentEditor())).toBe("last");
});

it("keeps focus in an open modal when a delayed search result is revealed", async () => {
  const resolveRead = deferred<ProjectFileContent>();
  vi.mocked(api.readProjectFile).mockReturnValue(resolveRead.promise);
  await render();
  await rerender({
    openFileRequest: {
      id: 1,
      path: "src/App.tsx",
      projectId: project.id,
      selection: { line: 2, start: 6, end: 11 },
    },
  });
  const modal = document.createElement("div");
  modal.setAttribute("aria-modal", "true");
  const input = document.createElement("input");
  modal.append(input);
  document.body.append(modal);
  try {
    input.focus();
    await act(async () =>
      resolveRead.resolve({
        path: "src/App.tsx",
        content: "first\nconst value = 1;\nlast\n",
        version: "v1",
      }),
    );
    await act(async () =>
      vi.waitFor(() =>
        expect(container.querySelector(".cm-editor")).not.toBeNull(),
      ),
    );
    expect(selectedText(currentEditor())).toBe("value");
    expect(document.activeElement).toBe(input);
  } finally {
    modal.remove();
  }
});

it("loads directories lazily and disables unsupported files", async () => {
  await render();
  const unsupported = button("image.png", container);
  expect(unsupported.getAttribute("aria-disabled")).toBe("true");
  await act(async () => unsupported.click());
  expect(api.readProjectFile).not.toHaveBeenCalled();
  expect(api.listProjectFiles).toHaveBeenCalledTimes(1);

  await act(async () => button("src", container).click());
  await act(async () =>
    vi.waitFor(() =>
      expect(api.listProjectFiles).toHaveBeenCalledWith(project.id, "src"),
    ),
  );
  expect(button("App.tsx", container)).toBeTruthy();
});

it("marks symbolic links without following or mutating them", async () => {
  vi.mocked(api.listProjectFiles).mockResolvedValueOnce(
    listing(dir("linked", { symlink: true })),
  );
  await render();
  const link = button("linked", container);
  expect(link.hasAttribute("aria-expanded")).toBe(false);
  expect(link.getAttribute("aria-disabled")).toBe("true");
  await act(async () => link.click());
  expect(api.listProjectFiles).toHaveBeenCalledTimes(1);

  await openRowMenu("linked");
  for (const label of ["Renommer ou déplacer…", "Dupliquer", "Supprimer…"])
    expect(menuItem(label).hasAttribute("data-disabled")).toBe(true);
  expect(
    menuItem("Copier le chemin relatif").hasAttribute("data-disabled"),
  ).toBe(false);
});

it("previews a supported image without opening the text editor", async () => {
  vi.mocked(api.listProjectFiles).mockResolvedValueOnce(
    listing(file("image.webp", { editable: false, previewable: true })),
  );
  vi.mocked(api.readProjectFile).mockResolvedValueOnce({
    path: "image.webp",
    content: "data:image/webp;base64,UklGRg==",
    version: "v-image",
    mediaType: "image/webp",
  });

  await render();
  await act(async () => button("image.webp", container).click());
  await act(async () =>
    vi.waitFor(() =>
      expect(
        container.querySelector<HTMLImageElement>(
          '.project-file-image-preview img[alt="image.webp"]',
        )?.src,
      ).toBe("data:image/webp;base64,UklGRg=="),
    ),
  );
  expect(container.querySelector(".cm-editor")).toBeNull();
});

it("collapses nested directories only when Alt-clicking their parent", async () => {
  vi.mocked(api.listProjectFiles).mockImplementation(
    async (_projectId, directory) =>
      directory === ""
        ? listing(dir("src"), dir("src-tauri"))
        : directory === "src"
          ? listing(dir("src/domain"))
          : listing(file(`${directory}/${directory.length}.ts`)),
  );
  await render();
  await expand("src", "domain");
  await expand("domain", "10.ts");
  await expand("src-tauri", "9.ts");
  const click = (altKey: boolean) =>
    act(async () =>
      button("src", container).dispatchEvent(
        new MouseEvent("click", { bubbles: true, altKey }),
      ),
    );
  const isExpanded = (name: string) =>
    button(name, container).getAttribute("aria-expanded");

  await click(false);
  await click(false);
  expect(isExpanded("domain")).toBe("true");

  await click(true);
  expect(isExpanded("src")).toBe("false");
  expect(isExpanded("src-tauri")).toBe("true");
  await click(false);
  expect(isExpanded("domain")).toBe("false");
});

it("revalidates expanded directories while keeping the tree visible", async () => {
  await render();
  await expand("src", "App.tsx");

  const pending = new Map<string, (listing: ProjectFileListing) => void>();
  vi.mocked(api.listProjectFiles).mockImplementation(
    (_projectId, directory) =>
      new Promise((resolve) => {
        pending.set(directory, resolve);
      }),
  );
  await refresh();

  expect(pending.has("src")).toBe(true);
  expect(button("README.md", container)).toBeTruthy();
  expect(button("App.tsx", container)).toBeTruthy();
  expect(button("src", container).getAttribute("aria-expanded")).toBe("true");
  expect(busy()).toBe("true");

  await act(async () => {
    pending.get("")!(listing(dir("src"), file("fresh.ts")));
    pending.get("src")!(listing(file("src/NewApp.tsx")));
  });

  expect(button("fresh.ts", container)).toBeTruthy();
  expect(button("NewApp.tsx", container)).toBeTruthy();
  expect(
    [...container.querySelectorAll("button")].some((item) =>
      ["README.md", "App.tsx"].includes(item.textContent ?? ""),
    ),
  ).toBe(false);
  expect(busy()).toBe("false");
});

it("revalidates an expanded directory whose first load is still pending", async () => {
  await render();

  let resolveInitialSrc!: (listing: ProjectFileListing) => void;
  const pending = new Map<string, (listing: ProjectFileListing) => void>();
  vi.mocked(api.listProjectFiles).mockImplementation(
    (_projectId, directory) =>
      new Promise((resolve) => {
        if (directory === "src" && !resolveInitialSrc) {
          resolveInitialSrc = resolve;
        } else {
          pending.set(directory, resolve);
        }
      }),
  );

  await act(async () => button("src", container).click());
  expect(resolveInitialSrc).toBeTypeOf("function");

  await refresh();
  expect(pending.has("")).toBe(true);
  expect(pending.has("src")).toBe(true);

  await act(async () => resolveInitialSrc(listing(file("src/Stale.tsx"))));
  expect(busy()).toBe("true");

  await act(async () => {
    pending.get("")!(listing(dir("src")));
    pending.get("src")!(listing(file("src/Fresh.tsx")));
  });

  expect(button("Fresh.tsx", container)).toBeTruthy();
  expect(button("src", container).getAttribute("aria-expanded")).toBe("true");
  expect(busy()).toBe("false");
});

it("keeps a loaded directory when its refresh fails", async () => {
  await render();
  await expand("src", "App.tsx");

  let rejectSubdirectory!: (reason?: unknown) => void;
  vi.mocked(api.listProjectFiles).mockImplementation((_projectId, directory) =>
    directory === ""
      ? Promise.resolve(listing(dir("src"), file("README.md")))
      : new Promise((_resolve, reject) => {
          rejectSubdirectory = reject;
        }),
  );
  await refresh();
  expect(rejectSubdirectory).toBeTypeOf("function");
  expect(button("README.md", container)).toBeTruthy();
  expect(button("App.tsx", container)).toBeTruthy();

  await act(async () => rejectSubdirectory(new Error("refresh failed")));

  expect(button("README.md", container)).toBeTruthy();
  expect(button("App.tsx", container)).toBeTruthy();
  expect(button("src", container).getAttribute("aria-expanded")).toBe("true");
  expect(getNotifications()).toEqual([
    expect.objectContaining({
      message: "L’opération a échoué. Réessayez.",
      tone: "error",
    }),
  ]);
  expect(busy()).toBe("false");
});

it("drops an expanded directory deleted outside the explorer without an error on refresh", async () => {
  await render();
  await expand("src", "App.tsx");

  vi.mocked(api.listProjectFiles).mockImplementation((_projectId, directory) =>
    directory === ""
      ? Promise.resolve(listing(file("README.md")))
      : Promise.reject({ code: "notDirectory", message: "gone" }),
  );
  await refresh();

  expect(button("README.md", container)).toBeTruthy();
  expect(container.textContent).not.toContain("App.tsx");
  expect(getNotifications()).toEqual([]);
  expect(busy()).toBe("false");
});

it("preserves mixed line endings at unchanged boundaries when saving", async () => {
  vi.mocked(api.readProjectFile).mockResolvedValueOnce({
    path: "README.md",
    content: "one\r\ntwo\nthree\r\n",
    version: "v1",
  });
  await render();
  const editor = await openFile("README.md");
  expect(
    [...container.querySelectorAll("button")].some(
      (item) => item.textContent === "Enregistrer",
    ),
  ).toBe(false);

  await act(async () =>
    editor.dispatch({ changes: { from: 0, to: 3, insert: "ONE" } }),
  );
  expect(container.textContent).toContain("Non enregistré");
  await press(editor.contentDOM, save);
  expect(api.writeProjectFile).toHaveBeenCalledWith(
    project.id,
    "README.md",
    "ONE\r\ntwo\nthree\r\n",
    "v1",
  );
  await act(async () =>
    vi.waitFor(() =>
      expect(container.textContent).not.toContain("Non enregistré"),
    ),
  );
});

it("offers a reload through the notification after a save conflict", async () => {
  vi.mocked(api.writeProjectFile).mockRejectedValueOnce({
    code: "conflict",
    message: "changed on disk",
  });
  await render();
  const editor = await openFile("README.md");
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "mine " } }),
  );
  await press(editor.contentDOM, save);
  await act(async () =>
    vi.waitFor(() => expect(getNotifications()).toHaveLength(1)),
  );
  const [conflict] = getNotifications();
  expect(conflict).toMatchObject({
    tone: "error",
    action: { label: "Recharger le fichier" },
  });
  vi.mocked(api.readProjectFile).mockClear();

  await act(async () => conflict.action!.onAction());
  await act(async () => button("Abandonner").click());

  expect(api.readProjectFile).toHaveBeenCalledExactlyOnceWith(
    project.id,
    "README.md",
  );
  expect(getNotifications()).toEqual([]);
});

it("notifies Git after a successful save only", async () => {
  const onFilesChanged = vi.fn();
  await render({ onFilesChanged });
  const editor = await openFile("README.md");
  vi.mocked(api.writeProjectFile).mockRejectedValueOnce(new Error("disk full"));
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "mine " } }),
  );
  await press(editor.contentDOM, save);
  await act(async () =>
    vi.waitFor(() => expect(getNotifications()).toHaveLength(1)),
  );
  expect(api.writeProjectFile).toHaveBeenCalledTimes(1);
  expect(onFilesChanged).not.toHaveBeenCalled();

  await press(editor.contentDOM, save);
  await act(async () =>
    vi.waitFor(() =>
      expect(container.textContent).not.toContain("Non enregistré"),
    ),
  );
  expect(api.writeProjectFile).toHaveBeenCalledTimes(2);
  expect(onFilesChanged).toHaveBeenCalledTimes(1);
});

it("keeps the current editor value when the theme changes", async () => {
  await render();
  const editor = await openFile("README.md");
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "changed " } }),
  );

  runtime.theme = "dark";
  await rerender();

  expect(currentEditor().state.doc.toString()).toBe("changed hello\r\n");
  expect(container.textContent).toContain("Non enregistré");
});

it("previews unsaved Markdown and returns to the source for a search reveal", async () => {
  const previewButton = () =>
    container.querySelector<HTMLButtonElement>(
      '[aria-label="Afficher le rendu Markdown"]',
    );
  await render();
  await expand("src", "App.tsx");
  await openFile("App.tsx");
  expect(previewButton()).toBeNull();

  await act(async () => button("README.md", container).click());
  await act(async () =>
    vi.waitFor(() => expect(previewButton()).not.toBeNull()),
  );
  await act(async () =>
    currentEditor().dispatch({
      changes: { from: 0, insert: "# Title\n\n**bold** " },
    }),
  );
  await act(async () => previewButton()!.click());

  expect(previewButton()!.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector(".cm-editor")).toBeNull();
  const preview = container.querySelector(".project-file-markdown")!;
  expect(preview.querySelector("h3")?.textContent).toBe("Title");
  expect(preview.querySelector("strong")?.textContent).toBe("bold");

  await rerender({
    openFileRequest: {
      id: 1,
      path: "README.md",
      projectId: project.id,
      selection: { line: 3, start: 0, end: 8 },
    },
  });

  expect(previewButton()!.getAttribute("aria-pressed")).toBe("false");
  const editor = currentEditor();
  expect(editor.state.doc.toString()).toBe("# Title\n\n**bold** hello\r\n");
  expect(selectedText(editor)).toBe("**bold**");
});

it("searches inside the open file with Ctrl+F from the tree, even from the preview", async () => {
  vi.mocked(api.readProjectFile).mockResolvedValue({
    path: "README.md",
    content: "alpha beta\nAlpha gamma\nalpha\n",
    version: "v1",
  });
  const searchInput = () =>
    container.querySelector<HTMLInputElement>(
      '[aria-label="Rechercher dans le fichier"]',
    );
  const status = () =>
    container.querySelector(".project-file-search-status")?.textContent;
  const selected = () => {
    const { from, to } = currentEditor().state.selection.main;
    return [from, to];
  };
  await render();
  await openFile("README.md");
  await act(async () =>
    button("Afficher le rendu Markdown", container).click(),
  );
  expect(container.querySelector(".cm-editor")).toBeNull();

  await press(button("README.md", container), { key: "f", ctrlKey: true });

  expect(document.activeElement).toBe(searchInput());
  await act(async () => setInputValue(searchInput()!, "alpha"));
  expect(selected()).toEqual([0, 5]);
  expect(status()).toBe("1 sur 3");

  await press(searchInput()!, { key: "Enter" });
  expect(selected()).toEqual([11, 16]);
  expect(status()).toBe("2 sur 3");

  await act(async () => button("Respecter la casse", container).click());
  expect(selected()).toEqual([23, 28]);
  expect(status()).toBe("2 sur 2");

  await act(async () => setInputValue(searchInput()!, "delta"));
  expect(status()).toBe("Aucun résultat");
  expect(selected()).toEqual([23, 28]);

  await press(searchInput()!, { key: "Escape" });
  expect(searchInput()).toBeNull();
  expect(document.activeElement).toBe(container.querySelector(".cm-content"));
});

it("keeps the old editor read-only while an approved file load is pending", async () => {
  vi.mocked(api.listProjectFiles).mockResolvedValue(
    listing(file("README.md"), file("next.txt")),
  );
  const next = deferred<ProjectFileContent>();
  vi.mocked(api.readProjectFile)
    .mockResolvedValueOnce({
      path: "README.md",
      content: "hello\n",
      version: "v1",
    })
    .mockReturnValueOnce(next.promise);
  await render();
  const editor = await openFile("README.md");
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "changed " } }),
  );

  await act(async () => button("next.txt", container).click());
  await act(async () => button("Abandonner").click());
  await act(async () =>
    vi.waitFor(() =>
      expect(api.readProjectFile).toHaveBeenCalledWith(project.id, "next.txt"),
    ),
  );
  const locked = currentEditor();
  expect(locked.contentDOM.getAttribute("contenteditable")).toBe("false");
  expect(locked.state.readOnly).toBe(true);
  await press(locked.contentDOM, save);
  expect(api.writeProjectFile).not.toHaveBeenCalled();

  await act(async () =>
    next.resolve({ path: "next.txt", content: "next\n", version: "v2" }),
  );
  await act(async () =>
    vi.waitFor(() =>
      expect(
        EditorView.findFromDOM(
          container.querySelector(".cm-editor")!,
        )?.state.doc.toString(),
      ).toBe("next\n"),
    ),
  );
});

it("loads directories whose names match Object prototype properties", async () => {
  const names = ["constructor", "toString", "__proto__"];
  vi.mocked(api.listProjectFiles).mockImplementation(
    async (_projectId, directory) =>
      directory === "" ? listing(...names.map((name) => dir(name))) : listing(),
  );
  await render();

  for (const name of names) {
    await act(async () => button(name, container).click());
    await act(async () =>
      vi.waitFor(() =>
        expect(api.listProjectFiles).toHaveBeenCalledWith(project.id, name),
      ),
    );
  }
});

it("exposes an asynchronous discard guard for unsaved edits", async () => {
  let guard: ProjectExplorerGuard | undefined;
  await render({
    registerGuard: (value) => {
      guard = value;
      return () => {};
    },
  });
  const editor = await openFile("README.md");
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "changed " } }),
  );
  expect(guard?.hasPendingWork()).toBe(true);

  let result!: boolean;
  let pending!: Promise<boolean>;
  await act(async () => {
    pending = guard!.prepare();
  });
  await act(async () => {
    button("Annuler", dialogFooter()).click();
    result = await pending;
  });
  expect(result).toBe(false);

  await act(async () => {
    pending = guard!.prepare();
  });
  await act(async () => {
    button("Abandonner").click();
    result = await pending;
  });
  expect(result).toBe(true);
  await act(async () => guard!.discard());
  expect(guard?.hasPendingWork()).toBe(false);
  expect(currentEditor().state.doc.toString()).toBe("hello\r\n");

  await act(async () => guard!.lock());
  expect(currentEditor().contentDOM.getAttribute("contenteditable")).toBe(
    "false",
  );
  await act(async () => guard!.cancel());
  expect(currentEditor().contentDOM.getAttribute("contenteditable")).toBe(
    "true",
  );
});

it("opens the file menu from the keyboard and copies both path forms", async () => {
  await render();
  await openRowMenu("README.md");
  await act(async () => menuItem("Copier le chemin relatif").click());
  expect(writeClipboardText).toHaveBeenLastCalledWith("README.md");

  await openRowMenu("image.png");
  await act(async () => menuItem("Copier le chemin absolu").click());
  expect(writeClipboardText).toHaveBeenLastCalledWith(
    "/projects/soreno/image.png",
  );
});

it("targets the row touched by a long press, not the previous menu target", async () => {
  await render();
  await act(async () =>
    button("README.md", container).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    ),
  );
  await act(async () => menuItem("Copier le chemin relatif").click());
  expect(writeClipboardText).toHaveBeenLastCalledWith("README.md");

  vi.useFakeTimers();
  const touch = new Event("touchstart", { bubbles: true, cancelable: true });
  Object.defineProperty(touch, "touches", {
    value: [{ clientX: 0, clientY: 0 }],
  });
  await act(async () => button("image.png", container).dispatchEvent(touch));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  vi.useRealTimers();
  await act(async () =>
    vi.waitFor(() => expect(menuItem("Copier le chemin relatif")).toBeTruthy()),
  );
  await act(async () => menuItem("Copier le chemin relatif").click());
  expect(writeClipboardText).toHaveBeenLastCalledWith("image.png");
});

it("types a file path into the active agent and shows it", async () => {
  vi.mocked(api.listProjectFiles).mockImplementation(
    async (_projectId, directory) =>
      directory === "" ? listing(dir("src")) : listing(file("src/My File.ts")),
  );
  const onAgentInput = vi.fn();
  await render({ agentTarget, onAgentInput });
  await act(async () =>
    vi.waitFor(() => expect(button("src", container)).toBeTruthy()),
  );
  await expand("src", "My File.ts");
  await openRowMenu("My File.ts");
  await act(async () =>
    menuItem("Insérer le chemin dans l’agent actif").click(),
  );
  expect(writeAgentTerminal).toHaveBeenCalledWith("s1", "'src/My File.ts' ");
  expect(onAgentInput).toHaveBeenCalledWith("s1");
});

it("never types a path containing control characters into an agent", async () => {
  vi.mocked(api.listProjectFiles).mockResolvedValue(
    listing(file("note\r.txt")),
  );
  await render({ agentTarget });
  await act(async () =>
    vi.waitFor(() => expect(button("note\r.txt", container)).toBeTruthy()),
  );
  await openRowMenu("note\r.txt");
  const insert = menuItem("Insérer le chemin dans l’agent actif");
  expect(insert.hasAttribute("data-disabled")).toBe(true);
  await act(async () => insert.click());
  expect(writeAgentTerminal).not.toHaveBeenCalled();
});

it("never types a path when the active pane has no running agent", async () => {
  vi.mocked(writeAgentTerminal).mockClear();
  await render();
  await openRowMenu("README.md");
  const unavailable = menuItem("Aucun agent lancé dans le volet actif");
  expect(unavailable.hasAttribute("data-disabled")).toBe(true);
  await act(async () => unavailable.click());
  expect(writeAgentTerminal).not.toHaveBeenCalled();
});

it("shows Git badges, marks changed folders and forwards Git actions", async () => {
  const onShowChanges = vi.fn();
  const onShowHistory = vi.fn();
  const gitStatus = projectFileGitStatus(
    [
      {
        path: "app/README.md",
        oldPath: null,
        indexStatus: ".",
        worktreeStatus: "M",
        conflict: false,
        submodule: false,
        actionable: true,
        mode: "100644",
        added: 1,
        deleted: 1,
      },
      {
        path: "app/src/new.ts",
        oldPath: null,
        indexStatus: "?",
        worktreeStatus: "?",
        conflict: false,
        submodule: false,
        actionable: true,
        mode: "100644",
        added: null,
        deleted: null,
      },
    ],
    "app/",
  );
  await render({
    gitStatus,
    historyAvailable: true,
    onShowChanges,
    onShowHistory,
  });
  await act(async () =>
    vi.waitFor(() => expect(button("README.mdM", container)).toBeTruthy()),
  );
  expect(
    button("src", container).querySelector(".project-file-git-changes"),
  ).not.toBeNull();

  await openRowMenu("README.mdM");
  await act(async () => menuItem("Voir les changements").click());
  expect(onShowChanges).toHaveBeenCalledWith({
    badge: "M",
    gitPath: "app/README.md",
    side: "unstaged",
  });
  await openRowMenu("src");
  expect(() => menuItem("Voir les changements")).toThrow();
  await act(async () => menuItem("Voir l’historique").click());
  expect(onShowHistory).toHaveBeenCalledWith("src");
});

it("creates a file in the targeted folder, reveals it and opens it", async () => {
  const created = file("src/new.ts");
  vi.mocked(api.createProjectFile)
    .mockRejectedValueOnce({
      code: "exists",
      message: "Un fichier ou un dossier porte déjà ce nom.",
    })
    .mockResolvedValueOnce(created);
  const onFilesChanged = vi.fn();
  await render({ onFilesChanged });
  await act(async () =>
    vi.waitFor(() => expect(button("src", container)).toBeTruthy()),
  );
  await openRowMenu("src");
  await act(async () => menuItem("Nouveau fichier…").click());
  const field = document.querySelector<HTMLInputElement>(
    ".project-file-path-dialog input",
  )!;
  expect(field.value).toBe("src/");

  await submitPathDialog("src/App.tsx");
  expect(api.createProjectFile).toHaveBeenLastCalledWith(
    project.id,
    "src/App.tsx",
    "file",
  );
  expect(document.querySelector(".project-file-path-dialog")).not.toBeNull();
  expect(getNotifications().map((item) => item.message)).toContain(
    "Un fichier ou un dossier porte déjà ce nom.",
  );

  vi.mocked(api.listProjectFiles).mockImplementation(async (_id, directory) =>
    directory === "" ? listing(dir("src")) : listing(created),
  );
  await submitPathDialog("src/new.ts");
  await act(async () =>
    vi.waitFor(() =>
      expect(api.readProjectFile).toHaveBeenCalledWith(
        project.id,
        "src/new.ts",
      ),
    ),
  );
  expect(document.querySelector(".project-file-path-dialog")).toBeNull();
  expect(onFilesChanged).toHaveBeenCalledTimes(1);
  expect(api.listProjectFiles).toHaveBeenCalledWith(project.id, "src");
  await act(async () =>
    vi.waitFor(() =>
      expect(document.activeElement).toBe(button("new.ts", container)),
    ),
  );
});

it("creates the first entry of an empty project from the keyboard", async () => {
  vi.mocked(api.listProjectFiles).mockResolvedValue(listing());
  await render();
  const tree = await vi.waitFor(() => {
    const scroll = container.querySelector<HTMLElement>(
      ".project-explorer-tree-scroll",
    )!;
    scroll.focus();
    expect(document.activeElement).toBe(scroll);
    return scroll;
  });
  await press(tree, { key: "F10", shiftKey: true });
  await act(async () => menuItem("Nouveau fichier…").click());
  expect(document.querySelector(".project-file-path-dialog")).not.toBeNull();
});

it("renames the open file without losing its unsaved buffer or version", async () => {
  vi.mocked(api.renameProjectFile).mockResolvedValue(file("docs/README.md"));
  await render();
  const editor = await openFile("README.md");
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "draft " } }),
  );

  await openRowMenu("README.md");
  await act(async () => menuItem("Renommer ou déplacer…").click());
  await submitPathDialog("docs/README.md");
  expect(api.renameProjectFile).toHaveBeenCalledWith(
    project.id,
    "README.md",
    "docs/README.md",
  );
  await act(async () =>
    vi.waitFor(() =>
      expect(
        container.querySelector(".project-file-editor-path")?.textContent,
      ).toBe("docs/README.md"),
    ),
  );
  expect(container.textContent).toContain("Non enregistré");

  await press(currentEditor().contentDOM, save);
  expect(api.writeProjectFile).toHaveBeenCalledWith(
    project.id,
    "docs/README.md",
    "draft hello\r\n",
    "v1",
  );
});

it("reports and reveals the temporary entry left by an interrupted rename", async () => {
  vi.mocked(api.renameProjectFile).mockRejectedValueOnce({
    code: "stranded",
    message: "src/.soreno-rename-1-0",
  });
  await render();
  await expand("src", "App.tsx");
  vi.mocked(api.listProjectFiles).mockClear();
  vi.mocked(api.listProjectFiles).mockImplementation(async (_id, directory) =>
    directory === ""
      ? listing(dir("src"))
      : listing(file("src/.soreno-rename-1-0")),
  );

  await openRowMenu("App.tsx");
  await act(async () => menuItem("Renommer ou déplacer…").click());
  await submitPathDialog("src/app.tsx");
  expect(api.renameProjectFile).toHaveBeenCalledWith(
    project.id,
    "src/App.tsx",
    "src/app.tsx",
  );
  await act(async () =>
    vi.waitFor(() =>
      expect(document.activeElement).toBe(
        button(".soreno-rename-1-0", container),
      ),
    ),
  );
  await act(async () =>
    vi.waitFor(() =>
      expect(getNotifications()).toMatchObject([
        {
          message:
            "Le renommage a été interrompu : l’élément est resté sous « src/.soreno-rename-1-0 ».",
          tone: "error",
        },
      ]),
    ),
  );
  expect(api.listProjectFiles).toHaveBeenCalledWith(project.id, "src");
  expect(() => button("App.tsx", container)).toThrow();
});

it("deletes the open file after an explicit permanent-deletion confirmation", async () => {
  vi.mocked(api.deleteProjectFile).mockResolvedValue(undefined);
  await render();
  const editor = await openFile("README.md");
  await act(async () =>
    editor.dispatch({ changes: { from: 0, insert: "draft " } }),
  );

  await openRowMenu("README.md");
  await act(async () => menuItem("Supprimer…").click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain(
    "README.md sera supprimé définitivement, sans passer par la corbeille.",
  );
  expect(dialog.textContent).toContain(
    "Les modifications non enregistrées du fichier ouvert seront perdues.",
  );
  expect(api.deleteProjectFile).not.toHaveBeenCalled();

  await act(async () => button("Supprimer définitivement").click());
  expect(api.deleteProjectFile).toHaveBeenCalledWith(project.id, "README.md");
  await act(async () =>
    vi.waitFor(() => expect(container.querySelector(".cm-editor")).toBeNull()),
  );
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await act(async () =>
    vi.waitFor(() =>
      expect(document.activeElement).toBe(
        container.querySelector('[aria-label="Actualiser les fichiers"]'),
      ),
    ),
  );

  await expand("src", "App.tsx");
  vi.mocked(api.listProjectFiles).mockImplementation(async (_id, directory) =>
    directory === "" ? listing(dir("src")) : listing(),
  );
  await openRowMenu("App.tsx");
  await act(async () => menuItem("Supprimer…").click());
  await act(async () => button("Supprimer définitivement").click());
  expect(api.deleteProjectFile).toHaveBeenCalledWith(project.id, "src/App.tsx");
  await act(async () =>
    vi.waitFor(() => expect(() => button("App.tsx", container)).toThrow()),
  );
  expect(document.activeElement).toBe(button("src", container));
});

it.each(["delete", "rename"] as const)(
  "drops a pending file read when its file is affected by a %s",
  async (operation) => {
    vi.mocked(api.deleteProjectFile).mockResolvedValue(undefined);
    vi.mocked(api.renameProjectFile).mockResolvedValue(file("src/Main.tsx"));
    await render();
    await expand("src", "App.tsx");
    const resolveRead = deferred<ProjectFileContent>();
    vi.mocked(api.readProjectFile).mockReturnValue(resolveRead.promise);
    await act(async () => button("App.tsx", container).click());
    expect(api.readProjectFile).toHaveBeenCalledWith(project.id, "src/App.tsx");

    if (operation === "delete") {
      await openRowMenu("src");
      await act(async () => menuItem("Supprimer…").click());
      await act(async () => button("Supprimer définitivement").click());
      expect(api.deleteProjectFile).toHaveBeenCalledWith(project.id, "src");
    } else {
      await openRowMenu("App.tsx");
      await act(async () => menuItem("Renommer ou déplacer…").click());
      await submitPathDialog("src/Main.tsx");
      expect(api.renameProjectFile).toHaveBeenCalledWith(
        project.id,
        "src/App.tsx",
        "src/Main.tsx",
      );
    }
    await act(async () =>
      resolveRead.resolve({
        path: "src/App.tsx",
        content: "old\n",
        version: "v1",
      }),
    );

    expect(container.querySelector(".cm-editor")).toBeNull();
    expect(container.querySelector(".project-file-editor-path")).toBeNull();
    expect(busy()).toBe("false");
    expect(readRecentProjectFiles(project.id)).not.toContain("src/App.tsx");
  },
);

it("keeps a deleted file absent when an older refresh resolves late", async () => {
  vi.mocked(api.deleteProjectFile).mockResolvedValue(undefined);
  await render();
  await act(async () =>
    vi.waitFor(() => expect(button("README.md", container)).toBeTruthy()),
  );
  const resolveRefresh = deferred<ProjectFileListing>();
  const withoutReadme = listing(dir("src"));
  vi.mocked(api.listProjectFiles)
    .mockReturnValueOnce(resolveRefresh.promise)
    .mockResolvedValue(withoutReadme);
  await refresh();

  await openRowMenu("README.md");
  await act(async () => menuItem("Supprimer…").click());
  await act(async () => button("Supprimer définitivement").click());
  await act(async () =>
    vi.waitFor(() => expect(() => button("README.md", container)).toThrow()),
  );

  await act(async () =>
    resolveRefresh.resolve(
      listing(...withoutReadme.entries, file("README.md")),
    ),
  );
  expect(() => button("README.md", container)).toThrow();
  expect(busy()).toBe("false");
});

it("duplicates an entry and collapses the tree from the toolbar", async () => {
  vi.mocked(api.duplicateProjectFile).mockResolvedValue(
    file("src/App copy.tsx"),
  );
  await render();
  await expand("src", "App.tsx");
  await openRowMenu("App.tsx");
  await act(async () => menuItem("Dupliquer").click());
  expect(api.duplicateProjectFile).toHaveBeenCalledWith(
    project.id,
    "src/App.tsx",
  );

  await openFile("App.tsx");
  await act(async () => button("Tout replier", container).click());
  expect(() => button("App.tsx", container)).toThrow();
});

it("pastes clipboard files into the folder of the focused row", async () => {
  const onFilesChanged = vi.fn();
  vi.mocked(api.pasteProjectFiles)
    .mockResolvedValueOnce([file("src/photo.png", { editable: false })])
    .mockRejectedValueOnce({
      code: "clipboardEmpty",
      message: "Le presse-papiers ne contient aucun fichier.",
    });
  await render({ onFilesChanged });
  await expand("src", "App.tsx");
  vi.mocked(api.listProjectFiles).mockClear();

  const row = button("App.tsx", container);
  row.focus();
  await press(row, { key: "v", ctrlKey: true, cancelable: false });
  expect(api.pasteProjectFiles).toHaveBeenLastCalledWith(project.id, "src");
  expect(onFilesChanged).toHaveBeenCalledTimes(1);
  expect(api.listProjectFiles).toHaveBeenCalledWith(project.id, "src");

  await openRowMenu("README.md");
  await act(async () => menuItem("Coller").click());
  expect(api.pasteProjectFiles).toHaveBeenLastCalledWith(project.id, "");
  await act(async () =>
    vi.waitFor(() =>
      expect(getNotifications().map((item) => item.message)).toEqual([
        "Le presse-papiers ne contient aucun fichier.",
      ]),
    ),
  );
});

it("creates a nested file and lists each uncached ancestor once", async () => {
  const deep = file("src/lib/deep.ts");
  vi.mocked(api.createProjectFile).mockResolvedValueOnce(deep);
  await render();
  await act(async () =>
    vi.waitFor(() => expect(button("src", container)).toBeTruthy()),
  );
  const rootListing = await api.listProjectFiles(project.id, "");
  vi.mocked(api.listProjectFiles).mockClear();
  vi.mocked(api.listProjectFiles).mockImplementation(
    async (_projectId, directory) => {
      if (directory === "") return rootListing;
      if (directory === "src") return listing(dir("src/lib"));
      return listing(deep);
    },
  );

  await openRowMenu("README.md");
  await act(async () => menuItem("Nouveau fichier…").click());
  await submitPathDialog("src/lib/deep.ts");
  expect(api.createProjectFile).toHaveBeenCalledWith(
    project.id,
    "src/lib/deep.ts",
    "file",
  );
  await act(async () =>
    vi.waitFor(() =>
      expect(document.activeElement).toBe(button("deep.ts", container)),
    ),
  );
  const calls = vi
    .mocked(api.listProjectFiles)
    .mock.calls.map(([, directory]) => directory);
  expect(calls.filter((directory) => directory === "src")).toHaveLength(1);
  expect(calls.filter((directory) => directory === "src/lib")).toHaveLength(1);
});
