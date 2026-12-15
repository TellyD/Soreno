// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as api from "../../data/projectGitApi";
import { createGitReadCache } from "../../data/gitReadCache";
import {
  clearNotifications,
  dismissNotification,
  getNotifications,
} from "../../notifications";
import { GitHistoryView } from "./GitHistoryView";
import { deferred } from "../../testing/deferred";
import { button } from "../ui/testButton";
import type {
  GitCommit,
  GitCommitReference,
  GitFile,
  GitHistory,
} from "../../domain/projectGit";

vi.mock("../../i18n", () => ({ useI18n: () => ({ locale: "fr-FR" }) }));
vi.mock("../../data/projectGitApi", () => ({
  readGitHistory: vi.fn(),
  readGitCommitDetail: vi.fn(),
  readGitCommitComparison: vi.fn(),
}));
vi.mock("./GitDiffView", () => ({
  default: ({
    comparison,
  }: {
    comparison: { path: string; version?: string };
  }) => (
    <div data-testid="diff" data-version={comparison.version}>
      {comparison.path}
    </div>
  ),
}));

const commit = (
  oid: string,
  subject: string,
  parents: string[] = [],
  references: GitCommitReference[] = [],
): GitCommit => ({
  oid,
  parents,
  references,
  author: "Ada",
  date: "2025-01-02T12:30:00Z",
  subject,
});
const commits = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    commit(
      `${prefix}-${index}`,
      `${prefix} commit ${index}`,
      index + 1 < count ? [`${prefix}-${index + 1}`] : [],
    ),
  );
const page = (
  roots: string[],
  items: GitCommit[],
  hasMore: boolean,
): GitHistory => ({ roots, commits: items, hasMore });
// History files are committed changes: index `M`, clean worktree.
const gitFile = (path: string, overrides: Partial<GitFile> = {}): GitFile => ({
  path,
  oldPath: null,
  indexStatus: "M",
  worktreeStatus: ".",
  conflict: false,
  submodule: false,
  actionable: true,
  mode: "100644",
  added: 1,
  deleted: 0,
  ...overrides,
});
const emptyDetail = async (_projectId: string, oid: string) => ({
  oid,
  parent: null,
  files: [],
});
const comparisonFixture: Awaited<
  ReturnType<typeof api.readGitCommitComparison>
> = {
  path: "src/file.ts",
  oldPath: null,
  version: "v1",
  before: {
    text: "",
    oid: null,
    size: 0,
    mode: "100644",
    reason: null,
  },
  after: {
    text: "a",
    oid: null,
    size: 1,
    mode: "100644",
    reason: null,
  },
};
const MORE = "Charger la suite";
const REFRESH = "Actualiser l’historique";
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.removeItem("soreno:git-history-rail-ratio");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  clearNotifications();
});

const render = (props: Partial<ComponentProps<typeof GitHistoryView>> = {}) =>
  act(async () =>
    root.render(
      <GitHistoryView active projectId="p1" revision={0} {...props} />,
    ),
  );
const rows = () =>
  container.querySelectorAll<HTMLButtonElement>(".git-history-list button");
const fileButtons = () =>
  container.querySelectorAll<HTMLButtonElement>(".git-history-files button");
const diff = () => container.querySelector('[data-testid="diff"]');

const historyReadError = "Lecture de l’historique Git impossible.";

function historyNotification() {
  return getNotifications().find(({ key }) => key.startsWith("git-history:"));
}

async function retryFromNotification() {
  const notification = historyNotification();
  expect(notification?.action?.label).toBe("Réessayer");
  await act(async () => {
    dismissNotification(notification!.key);
    notification!.action!.onAction();
  });
}

function pointerEvent(type: string, pointerId: number, clientX: number) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}

it("restores and validates the saved history column size", async () => {
  localStorage.setItem("soreno:git-history-rail-ratio", "120");
  vi.mocked(api.readGitHistory).mockResolvedValue(page([], [], false));
  await render();
  let separator = container.querySelector<HTMLElement>(".git-history-resizer")!;
  expect(separator.getAttribute("aria-valuenow")).toBe("85");
  await act(async () =>
    separator.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(localStorage.getItem("soreno:git-history-rail-ratio")).toBe("83");

  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  separator = container.querySelector<HTMLElement>(".git-history-resizer")!;
  expect(separator.getAttribute("aria-valuenow")).toBe("83");
});

it("resizes the right history column with pointer and keyboard controls", async () => {
  vi.mocked(api.readGitHistory).mockResolvedValue(page([], [], false));
  await render();
  const main = container.querySelector<HTMLElement>(".git-history-main")!;
  const separator = container.querySelector<HTMLElement>(
    ".git-history-resizer",
  )!;
  main.getBoundingClientRect = vi.fn(() => ({ width: 1001 }) as DOMRect);
  Object.defineProperty(separator, "setPointerCapture", { value: vi.fn() });

  await act(async () =>
    separator.dispatchEvent(pointerEvent("pointerdown", 1, 700)),
  );
  await act(async () =>
    separator.dispatchEvent(pointerEvent("pointermove", 1, 500)),
  );
  expect(separator.getAttribute("aria-valuenow")).toBe("50");
  expect(main.style.getPropertyValue("--history-rail-size")).toBe("50fr");
  await act(async () =>
    separator.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(separator.getAttribute("aria-valuenow")).toBe("48");
  await act(async () =>
    separator.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(separator.getAttribute("aria-valuenow")).toBe("30");
});

it("paginates by 50 with the first-page roots", async () => {
  vi.mocked(api.readGitHistory)
    .mockResolvedValueOnce(
      page(["head-at-open", "unmerged-tip"], commits("first", 50), true),
    )
    .mockResolvedValueOnce(
      page(["ignored-new-anchor"], commits("next", 2), false),
    )
    .mockResolvedValueOnce(page(["head-refreshed"], commits("fresh", 50), true))
    .mockResolvedValueOnce(
      page(["head-refreshed"], commits("fresh-next", 1), false),
    );
  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("first commit 49"),
  );
  await act(async () => button(MORE, container).click());
  await vi.waitFor(() =>
    expect(container.textContent).toContain("next commit 1"),
  );
  expect(api.readGitHistory).toHaveBeenNthCalledWith(1, "p1", null, 0, null);
  expect(api.readGitHistory).toHaveBeenNthCalledWith(
    2,
    "p1",
    ["head-at-open", "unmerged-tip"],
    50,
    null,
  );
  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() =>
    expect(container.textContent).toContain("fresh-next commit 0"),
  );
  expect(api.readGitHistory).toHaveBeenNthCalledWith(3, "p1", null, 0, null);
  expect(api.readGitHistory).toHaveBeenNthCalledWith(
    4,
    "p1",
    ["head-refreshed"],
    50,
    null,
  );
});

it("renders references and reconnects graph lanes after pagination", async () => {
  const graphCommits = [
    commit(
      "merge",
      "Merge side",
      ["main", "side"],
      [
        { name: "origin/main", kind: "remoteBranch" },
        { name: "v1.0", kind: "tag" },
        { name: "main", kind: "localBranch" },
        { name: "HEAD", kind: "head" },
      ],
    ),
    commit("side", "Side work", ["root"]),
    commit("main", "Main work", ["root"]),
    commit("root", "Root"),
  ];
  vi.mocked(api.readGitHistory)
    .mockResolvedValueOnce(page(["merge"], graphCommits.slice(0, 2), true))
    .mockResolvedValueOnce(page(["merge"], graphCommits.slice(2), false));

  await render();
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".git-history-graph")).toHaveLength(2),
  );
  const references = [...rows()[0].querySelectorAll(".git-history-reference")];
  expect(references.map((reference) => reference.textContent)).toEqual([
    "HEAD -> main",
    "tag: v1.0",
  ]);

  await act(async () => button(MORE, container).click());
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".git-history-graph")).toHaveLength(4),
  );
  const graphs = container.querySelectorAll<SVGElement>(".git-history-graph");
  expect(graphs[0].dataset.nodeLane).toBe("0");
  expect(graphs[1].dataset.nodeLane).toBe("1");
  const rejoin = graphs[2].querySelector<SVGPathElement>(".is-through")!;
  expect(rejoin.dataset.from).toBe("1");
  expect(rejoin.dataset.to).toBe("0");
});

it("keeps dense closing lanes clear of the current node", async () => {
  const laneCount = 18;
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(
      ["merge"],
      [
        commit(
          "merge",
          "Merge many branches",
          Array.from({ length: laneCount }, (_, index) => `parent-${index}`),
        ),
        commit("parent-0", "Close first lane"),
      ],
      false,
    ),
  );

  await render();
  await vi.waitFor(() =>
    expect(container.querySelector(".git-history-graph-node")).not.toBeNull(),
  );

  const graph = container.querySelector<SVGElement>(".git-history-graph")!;
  const width = Number(graph.getAttribute("viewBox")!.split(" ")[2]);
  const spacing = (width - 8) / (laneCount - 1);
  const radius = Number(
    graph.querySelector(".git-history-graph-node")!.getAttribute("r"),
  );
  const lineWidth = Number(
    graph
      .querySelector(".git-history-graph-line")!
      .getAttribute("stroke-width"),
  );

  expect(radius + lineWidth / 2).toBeLessThan(spacing);

  const closingGraph =
    container.querySelectorAll<SVGElement>(".git-history-graph")[1];
  const through = closingGraph.querySelector<SVGPathElement>(
    '.is-through[data-from="1"][data-to="0"]',
  )!;
  const entryX = 4 + spacing;
  expect(through.getAttribute("d")).toBe(
    `M ${entryX} 0 L ${entryX} 15 C ${entryX} 22.5, 4 22.5, 4 30`,
  );
});

it("shows the author in the list and compact selected metadata", async () => {
  const oid = "0123456789abcdef0123456789abcdef01234567";
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(
      [oid],
      [
        commit(oid, "Keep the complete commit title visible"),
        commit("empty-commit", "Empty commit"),
      ],
      false,
    ),
  );
  const commitFiles = [
    gitFile("src/file.ts"),
    gitFile("README.md", { indexStatus: "A", added: null, deleted: null }),
    gitFile("lib/file.ts", {
      oldPath: "old/file.ts",
      indexStatus: "R",
      added: 2,
      deleted: 1,
    }),
  ];
  vi.mocked(api.readGitCommitDetail).mockImplementation(
    async (_projectId, commitOid) => ({
      oid: commitOid,
      parent: commitOid === oid ? "fedcba9876543210" : null,
      files: commitOid === oid ? commitFiles : [],
    }),
  );
  vi.mocked(api.readGitCommitComparison).mockResolvedValue(comparisonFixture);
  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain(
      "Keep the complete commit title visible",
    ),
  );
  const selected = rows()[0];
  expect(selected.querySelector(".git-history-list-author")?.textContent).toBe(
    "Ada",
  );
  expect(selected.getAttribute("aria-pressed")).toBe("true");
  await vi.waitFor(() =>
    expect(
      container.querySelector(".git-archive-selection-header"),
    ).not.toBeNull(),
  );
  const header = container.querySelector<HTMLElement>(
    ".git-archive-selection-header",
  )!;
  expect(header.textContent).toContain("01234567");
  expect(header.textContent).not.toContain(oid);
  expect(diff()).not.toBeNull();
  const files = fileButtons();
  expect(files[0].querySelector(".git-history-file-status")?.textContent).toBe(
    "M",
  );
  expect(files[0].querySelector(".git-file-stats")?.textContent).toBe("+1");
  expect(files[1].querySelector(".git-file-stats")?.textContent).toBe("");
  expect(files[2].querySelector(".git-file-stats")?.textContent).toBe("+2−1");
  expect(files[0].getAttribute("aria-pressed")).toBe("true");
  expect(api.readGitCommitComparison).toHaveBeenCalledExactlyOnceWith(
    "p1",
    oid,
    "src/file.ts",
  );

  await act(async () => files[1].click());
  await render({ revision: 1 });
  expect(files[1].getAttribute("aria-pressed")).toBe("true");
  expect(api.readGitCommitComparison).toHaveBeenLastCalledWith(
    "p1",
    oid,
    "README.md",
  );

  await act(async () => selected.click());
  expect(files[0].getAttribute("aria-pressed")).toBe("true");
  expect(api.readGitCommitComparison).toHaveBeenLastCalledWith(
    "p1",
    oid,
    "src/file.ts",
  );

  // A pending diff of the previous commit must not keep a fileless commit loading.
  vi.mocked(api.readGitCommitComparison).mockReturnValueOnce(
    new Promise(() => {}),
  );
  await act(async () => files[1].click());
  await act(async () => rows()[1].click());
  const diffPane = container.querySelector(".git-history-diff")!;
  await vi.waitFor(() =>
    expect(diffPane.textContent).toContain(
      "Sélectionnez un fichier pour voir son diff.",
    ),
  );
  expect(diffPane.textContent).not.toContain("Lecture du diff…");
});

it("does not ask for a commit selection when the repository has no commits", async () => {
  vi.mocked(api.readGitHistory).mockResolvedValue(page([], [], false));
  await render();
  const diffPane = container.querySelector(".git-history-diff");
  expect(diffPane?.textContent).toContain("Aucun commit");
  expect(diffPane?.textContent).not.toContain("Sélectionnez un commit");
});

it("keeps pagination and selection when reactivated without repeating cached reads", async () => {
  const props = {
    head: "head",
    readCache: createGitReadCache(),
    readScope: "scope",
  };
  vi.mocked(api.readGitHistory)
    .mockResolvedValueOnce(page(["head"], commits("first", 50), true))
    .mockResolvedValueOnce(page(["head"], commits("next", 1), false));
  vi.mocked(api.readGitCommitDetail).mockImplementation(emptyDetail);
  await render(props);
  await vi.waitFor(() =>
    expect(container.textContent).toContain("first commit 49"),
  );
  await act(async () => rows()[2].click());
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenCalledTimes(2),
  );
  await act(async () => button(MORE, container).click());
  await vi.waitFor(() =>
    expect(container.textContent).toContain("next commit 0"),
  );

  await render({ ...props, active: false, revision: 1 });
  await render({ ...props, revision: 1 });
  expect(api.readGitHistory).toHaveBeenCalledTimes(2);
  expect(api.readGitCommitDetail).toHaveBeenCalledTimes(2);
  expect(container.querySelectorAll(".git-history-list li")).toHaveLength(51);
  expect(rows()[2].getAttribute("aria-pressed")).toBe("true");
});

it("drops a delayed history response after the project changes", async () => {
  const oldHistory = deferred<GitHistory>();
  vi.mocked(api.readGitHistory)
    .mockImplementationOnce(() => oldHistory.promise)
    .mockResolvedValueOnce(page(["new"], commits("new", 1), false));
  await render();
  await render({ projectId: "p2" });
  await vi.waitFor(() =>
    expect(container.textContent).toContain("new commit 0"),
  );
  await act(async () =>
    oldHistory.resolve(page(["old"], commits("old", 1), false)),
  );
  expect(container.textContent).not.toContain("old commit 0");
});

it("retries a failed multi-page refresh without mixing old commits into a shorter history", async () => {
  vi.mocked(api.readGitHistory)
    .mockResolvedValueOnce(page(["old"], commits("old-first", 50), true))
    .mockResolvedValueOnce(page(["old"], commits("old-next", 50), false))
    .mockResolvedValueOnce(page(["new"], commits("new-first", 50), true))
    .mockRejectedValueOnce(new Error("refresh failed"))
    .mockResolvedValueOnce(page(["new"], commits("new-first", 50), true))
    .mockResolvedValueOnce(page(["new"], commits("new-next", 1), false));
  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("old-first commit 49"),
  );
  await act(async () => button(MORE, container).click());
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".git-history-list li")).toHaveLength(
      100,
    ),
  );
  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() =>
    expect(historyNotification()).toMatchObject({
      message: historyReadError,
      tone: "error",
    }),
  );
  expect(container.textContent).not.toContain("refresh failed");
  expect(container.querySelectorAll(".git-history-list li")).toHaveLength(100);

  await retryFromNotification();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("new-next commit 0"),
  );
  expect(container.querySelectorAll(".git-history-list li")).toHaveLength(51);
  expect(container.textContent).not.toContain("old-first commit");
  expect(container.textContent).not.toContain("old-next commit");
  expect(api.readGitHistory).toHaveBeenNthCalledWith(5, "p1", null, 0, null);
  expect(api.readGitHistory).toHaveBeenNthCalledWith(
    6,
    "p1",
    ["new"],
    50,
    null,
  );
});

it("does not request another stale refresh page after deactivation", async () => {
  const refresh = deferred<GitHistory>();
  vi.mocked(api.readGitHistory)
    .mockResolvedValueOnce(page(["old"], commits("old-first", 50), true))
    .mockResolvedValueOnce(page(["old"], commits("old-next", 50), false))
    .mockImplementationOnce(() => refresh.promise);
  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("old-first commit 49"),
  );
  await act(async () => button(MORE, container).click());
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".git-history-list li")).toHaveLength(
      100,
    ),
  );
  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() => expect(api.readGitHistory).toHaveBeenCalledTimes(3));

  await render({ active: false });
  await act(async () =>
    refresh.resolve(page(["stale"], commits("stale", 50), true)),
  );
  expect(api.readGitHistory).toHaveBeenCalledTimes(3);
  expect(api.readGitHistory).not.toHaveBeenCalledWith("p1", ["stale"], 50);
});

it("hides errors after their head or selected commit becomes stale", async () => {
  vi.mocked(api.readGitHistory)
    .mockRejectedValueOnce(new Error("old head failed"))
    .mockResolvedValueOnce(page(["head-b"], commits("commit", 2), false));
  vi.mocked(api.readGitCommitDetail)
    .mockImplementationOnce(emptyDetail)
    .mockRejectedValueOnce(new Error("old detail failed"))
    .mockImplementationOnce(emptyDetail);
  await render({ head: "head-a", readScope: "scope" });
  await vi.waitFor(() => expect(historyNotification()).toBeDefined());
  await render({ head: "head-b", readScope: "scope" });
  await vi.waitFor(() =>
    expect(container.textContent).toContain("commit commit 1"),
  );
  expect(historyNotification()).toBeUndefined();

  await act(async () => rows()[1].click());
  await vi.waitFor(() => expect(historyNotification()).toBeDefined());
  await act(async () => rows()[0].click());
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenCalledTimes(3),
  );
  expect(historyNotification()).toBeUndefined();
});

it("retries the failed history page even while a diff is selected", async () => {
  const file = gitFile("src/a.ts");
  vi.mocked(api.readGitHistory)
    .mockResolvedValueOnce(page(["head"], commits("first", 50), true))
    .mockRejectedValueOnce(new Error("page failed"))
    .mockResolvedValueOnce(page(["head"], commits("next", 1), false));
  vi.mocked(api.readGitCommitDetail).mockResolvedValue({
    oid: "first-0",
    parent: null,
    files: [file],
  });
  vi.mocked(api.readGitCommitComparison).mockResolvedValue({
    ...comparisonFixture,
    path: file.path,
  });
  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("first commit 49"),
  );
  await act(async () => rows()[0].click());
  await vi.waitFor(() => expect(fileButtons()[0]).toBeDefined());
  await act(async () => fileButtons()[0].click());
  await act(async () => button(MORE, container).click());
  await vi.waitFor(() => expect(historyNotification()).toBeDefined());
  await retryFromNotification();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("next commit 0"),
  );
  expect(api.readGitHistory).toHaveBeenNthCalledWith(
    3,
    "p1",
    ["head"],
    50,
    null,
  );
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1);
  expect(api.readGitCommitComparison).toHaveBeenCalledWith(
    "p1",
    "first-0",
    "src/a.ts",
  );
});

it("retries list and detail failures independently of the selected diff", async () => {
  const file = gitFile("src/a.ts");
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(["head"], commits("commit", 1), false),
  );
  vi.mocked(api.readGitCommitDetail).mockResolvedValue({
    oid: "commit-0",
    parent: null,
    files: [file],
  });
  vi.mocked(api.readGitCommitComparison).mockResolvedValue({
    ...comparisonFixture,
    path: file.path,
  });
  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("commit commit 0"),
  );
  await act(async () => rows()[0].click());
  await vi.waitFor(() => expect(fileButtons()[0]).toBeDefined());
  await act(async () => fileButtons()[0].click());
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1),
  );

  vi.mocked(api.readGitHistory).mockRejectedValueOnce(new Error("list failed"));
  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() => expect(historyNotification()).toBeDefined());
  await retryFromNotification();
  await vi.waitFor(() => expect(api.readGitHistory).toHaveBeenCalledTimes(3));
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(2);

  vi.mocked(api.readGitCommitDetail).mockRejectedValueOnce(
    new Error("detail failed"),
  );
  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() => expect(historyNotification()).toBeDefined());
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(2);
  await retryFromNotification();
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenCalledTimes(4),
  );
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(3),
  );
  expect(api.readGitCommitComparison).toHaveBeenLastCalledWith(
    "p1",
    "commit-0",
    "src/a.ts",
  );
});

it("consumes request tokens once while allowing a new request for the same OID", async () => {
  const token = {};
  const repeatedToken = {};
  const file = gitFile("src/a.ts");
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(["head"], commits("commit", 2), false),
  );
  vi.mocked(api.readGitCommitDetail).mockImplementation(
    async (_projectId, oid) => ({ oid, parent: null, files: [file] }),
  );
  vi.mocked(api.readGitCommitComparison).mockResolvedValue({
    ...comparisonFixture,
    path: file.path,
  });
  const view = (active: boolean, requestToken: object) =>
    render({ active, requestedOid: "commit-0", requestToken });
  await view(true, token);
  await vi.waitFor(() => expect(fileButtons()[0]).toBeDefined());
  await act(async () => fileButtons()[0].click());
  await view(true, repeatedToken);
  expect(fileButtons()[0]?.getAttribute("aria-pressed")).toBe("true");
  await act(async () => rows()[1].click());
  await view(false, repeatedToken);
  await view(true, repeatedToken);
  expect(rows()[1].getAttribute("aria-pressed")).toBe("true");
  await view(true, {});
  expect(rows()[0].getAttribute("aria-pressed")).toBe("true");
});

it("waits for fresh commit detail before refreshing its comparison", async () => {
  const file = gitFile("src/a.ts");
  const detail = { oid: "commit-0", parent: null, files: [file] };
  const freshDetail = deferred<typeof detail>();
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(["head"], commits("commit", 1), false),
  );
  vi.mocked(api.readGitCommitDetail)
    .mockResolvedValueOnce(detail)
    .mockImplementationOnce(() => freshDetail.promise);
  vi.mocked(api.readGitCommitComparison).mockResolvedValue({
    ...comparisonFixture,
    path: file.path,
  });

  await render({ readCache: createGitReadCache() });
  await vi.waitFor(() =>
    expect(container.textContent).toContain("commit commit 0"),
  );
  await act(async () => rows()[0].click());
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1),
  );

  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenCalledTimes(2),
  );
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1);

  await act(async () => freshDetail.resolve(detail));
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(2),
  );
});

it("does not replace a newly selected file diff when a prior refresh detail resolves", async () => {
  const oid = "commit-0";
  const detail = {
    oid,
    parent: null,
    files: [gitFile("src/a.ts"), gitFile("src/b.ts")],
  };
  const freshDetail = deferred<typeof detail>();
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(["head"], commits("commit", 1), false),
  );
  vi.mocked(api.readGitCommitDetail)
    .mockResolvedValueOnce(detail)
    .mockImplementationOnce(() => freshDetail.promise);
  vi.mocked(api.readGitCommitComparison).mockImplementation(
    async (_projectId, _oid, path) => ({ ...comparisonFixture, path }),
  );

  await render({ readCache: createGitReadCache() });
  await vi.waitFor(() =>
    expect(container.textContent).toContain("commit commit 0"),
  );
  await act(async () => rows()[0].click());
  await vi.waitFor(() => expect(diff()?.textContent).toBe("src/a.ts"));

  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenCalledTimes(2),
  );
  await act(async () => fileButtons()[1].click());
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1);

  await act(async () => freshDetail.resolve(detail));
  await vi.waitFor(() => expect(diff()?.textContent).toBe("src/b.ts"));
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(2);
  expect(api.readGitCommitComparison).toHaveBeenLastCalledWith(
    "p1",
    oid,
    "src/b.ts",
  );
});

it("revalidates an expired reopened diff only after fresh commit detail", async () => {
  let now = 0;
  const cache = createGitReadCache({ now: () => now });
  const file = gitFile("src/a.ts");
  const detail = { oid: "commit-0", parent: null, files: [file] };
  const freshDetail = deferred<typeof detail>();
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(["head"], commits("commit", 1), false),
  );
  vi.mocked(api.readGitCommitDetail)
    .mockResolvedValueOnce(detail)
    .mockImplementationOnce(() => freshDetail.promise);
  vi.mocked(api.readGitCommitComparison)
    .mockResolvedValueOnce({
      ...comparisonFixture,
      path: file.path,
      version: "old",
    })
    .mockResolvedValueOnce({
      ...comparisonFixture,
      path: file.path,
      version: "fresh",
    });
  const view = (active: boolean) =>
    render({ active, readCache: cache, readScope: "scope" });
  const diffVersion = () => diff()?.getAttribute("data-version");

  await view(true);
  await vi.waitFor(() =>
    expect(container.textContent).toContain("commit commit 0"),
  );
  await act(async () => rows()[0].click());
  await vi.waitFor(() => expect(diffVersion()).toBe("old"));

  await view(false);
  now = 5_000;
  await view(true);
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenCalledTimes(2),
  );
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1);
  expect(diffVersion()).toBe("old");

  await act(async () => freshDetail.resolve(detail));
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(2),
  );
  expect(diffVersion()).toBe("fresh");
});

it("revalidates mutable pages, detail and diff after TTL and on explicit refresh", async () => {
  let now = 0;
  const cache = createGitReadCache({ now: () => now });
  const file = gitFile("src/a.ts");
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(["same"], commits("same", 1), false),
  );
  vi.mocked(api.readGitCommitDetail).mockImplementation(async () => ({
    oid: "same-0",
    parent: `parent-${vi.mocked(api.readGitCommitDetail).mock.calls.length}`,
    files: [file],
  }));
  vi.mocked(api.readGitCommitComparison).mockResolvedValue({
    ...comparisonFixture,
    path: file.path,
  });
  const view = (revision: number) =>
    render({ head: "same", revision, readCache: cache, readScope: "scope" });
  await view(0);
  await vi.waitFor(() =>
    expect(container.textContent).toContain("same commit 0"),
  );
  await act(async () => rows()[0].click());
  await vi.waitFor(() => expect(fileButtons()[0]).toBeDefined());
  await act(async () => fileButtons()[0].click());
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1),
  );
  await view(1);
  expect(api.readGitHistory).toHaveBeenCalledTimes(1);
  expect(api.readGitCommitDetail).toHaveBeenCalledTimes(1);
  expect(api.readGitCommitComparison).toHaveBeenCalledTimes(1);
  now = 5_000;
  await view(2);
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(2),
  );
  expect(api.readGitHistory).toHaveBeenCalledTimes(2);
  expect(api.readGitCommitDetail).toHaveBeenCalledTimes(2);
  await act(async () => button(REFRESH, container).click());
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledTimes(3),
  );
  expect(api.readGitHistory).toHaveBeenCalledTimes(3);
  expect(api.readGitCommitDetail).toHaveBeenCalledTimes(3);
});

it("limits history to a path, preselects its file and resets on clearing", async () => {
  vi.mocked(api.readGitHistory).mockImplementation(
    async (_projectId, _roots, _offset, path) =>
      page(["head"], commits(path ? "filtered" : "full", 2), false),
  );
  vi.mocked(api.readGitCommitDetail).mockImplementation(async (_id, oid) => ({
    oid,
    parent: null,
    files: ["app/a.ts", "app/src/file.ts"].map((path) =>
      gitFile(path, { actionable: false, deleted: 1 }),
    ),
  }));
  vi.mocked(api.readGitCommitComparison).mockResolvedValue(comparisonFixture);
  const onClearPath = vi.fn();
  const cache = createGitReadCache();
  const view = (path: string | null) =>
    render({
      readCache: cache,
      readScope: "scope",
      path,
      gitPath: path === null ? null : `app/${path}`,
      onClearPath,
    });
  await view(null);
  await vi.waitFor(() =>
    expect(container.textContent).toContain("full commit 0"),
  );

  await view("src/file.ts");
  await vi.waitFor(() =>
    expect(container.textContent).toContain("filtered commit 0"),
  );
  expect(container.textContent).not.toContain("full commit 0");
  expect(api.readGitHistory).toHaveBeenLastCalledWith(
    "p1",
    null,
    0,
    "src/file.ts",
  );
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenLastCalledWith(
      "p1",
      "filtered-0",
      "app/src/file.ts",
    ),
  );
  await act(async () =>
    button("Afficher tout l’historique", container).click(),
  );
  expect(onClearPath).toHaveBeenCalledTimes(1);

  await view(null);
  expect(container.textContent).toContain("full commit 0");
  expect(container.querySelector(".git-history-filter")).toBeNull();
});

it("applies a commit request made while clearing the path filter", async () => {
  vi.mocked(api.readGitHistory).mockImplementation(
    async (_projectId, _roots, _offset, path) =>
      page(["head"], commits(path ? "filtered" : "full", 2), false),
  );
  vi.mocked(api.readGitCommitDetail).mockImplementation(emptyDetail);
  const view = (
    path: string | null,
    requestedOid: string | null,
    requestToken?: object,
  ) =>
    render({
      path,
      gitPath: path,
      requestedOid,
      requestToken,
      onClearPath: vi.fn(),
    });
  await view("src/file.ts", null);
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenLastCalledWith(
      "p1",
      "filtered-0",
    ),
  );

  await view(null, "full-1", {});
  await vi.waitFor(() =>
    expect(api.readGitCommitDetail).toHaveBeenLastCalledWith("p1", "full-1"),
  );
  await vi.waitFor(() =>
    expect(rows()[1]?.getAttribute("aria-pressed")).toBe("true"),
  );
  expect(container.textContent).toContain("full commit 1");
});

it("preselects a file renamed away from the filtered path", async () => {
  vi.mocked(api.readGitHistory).mockResolvedValue(
    page(["head"], commits("filtered", 1), false),
  );
  vi.mocked(api.readGitCommitDetail).mockImplementation(async (_id, oid) => ({
    oid,
    parent: null,
    files: [
      gitFile("README.md", { actionable: false, deleted: 1 }),
      gitFile("lib/a.ts", {
        oldPath: "src/a.ts",
        indexStatus: "R",
        actionable: false,
        deleted: 1,
      }),
    ],
  }));
  vi.mocked(api.readGitCommitComparison).mockResolvedValue(comparisonFixture);
  await render({
    readCache: createGitReadCache(),
    readScope: "scope",
    path: "src",
    gitPath: "src",
    onClearPath: vi.fn(),
  });
  await vi.waitFor(() =>
    expect(api.readGitCommitComparison).toHaveBeenCalledWith(
      "p1",
      "filtered-0",
      "lib/a.ts",
    ),
  );
  expect(api.readGitCommitComparison).not.toHaveBeenCalledWith(
    "p1",
    "filtered-0",
    "README.md",
  );
});
