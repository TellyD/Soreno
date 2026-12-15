// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjectGit } from "./useProjectGit";
import * as api from "../data/projectGitApi";
import { createGitReadCache, gitReadKeys } from "../data/gitReadCache";
import type { GitReadCache } from "../data/gitReadCache";
import type { AgentEnvironment } from "../domain/agentSessions";
import type {
  GitComparison,
  GitContent,
  GitRepository,
  GitSide,
} from "../domain/projectGit";
import { deferred } from "../testing/deferred";
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../data/projectGitApi", () => ({
  readGitRepository: vi.fn(),
  readGitComparison: vi.fn(),
}));
const repository = (version: string): GitRepository => ({
  availability: "ready",
  identity: { root: "/repo", gitDir: "/repo/.git", commonDir: "/repo/.git" },
  version,
  head: null,
  branch: "main",
  upstream: null,
  ahead: 0,
  behind: 0,
  operation: null,
  mergeMessage: null,
  files: [],
  limited: false,
  truncated: false,
});
const content = (text: string): GitContent => ({
  text,
  oid: null,
  size: text.length,
  mode: "100644",
  reason: null,
});
const comparison = (
  path: string,
  version = "1",
  text = path,
): GitComparison => ({
  path,
  oldPath: null,
  version,
  before: content(text),
  after: content(text),
});
let root: Root,
  host: HTMLDivElement,
  state: ReturnType<typeof useProjectGit>,
  renderedDiffs: (GitComparison | null)[],
  renderedLoadings: boolean[];
function Harness({
  id,
  visible,
  onMutation,
  readCache,
  readScope,
  environmentKind,
  initialRepository,
  suspended,
}: {
  id: string | undefined;
  visible: boolean;
  onMutation?: (projectId?: string, branch?: string | null) => void;
  readCache?: GitReadCache;
  readScope?: string;
  environmentKind?: AgentEnvironment["kind"];
  initialRepository?: GitRepository;
  suspended?: boolean;
}) {
  state = useProjectGit(
    id,
    visible,
    onMutation,
    readCache,
    readScope,
    environmentKind,
    initialRepository,
    suspended,
  );
  renderedDiffs.push(state.diff);
  renderedLoadings.push(state.loading);
  return null;
}
async function render(props: Partial<Parameters<typeof Harness>[0]> = {}) {
  await act(async () => root.render(<Harness id="a" visible {...props} />));
}
async function select(path: string, side: GitSide = "unstaged") {
  await act(async () => state.updateDraft({ selection: { path, side } }));
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.mocked(api.readGitRepository).mockResolvedValue(repository("1"));
  renderedDiffs = [];
  renderedLoadings = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
it("reports loading synchronously on mount and project changes until each first read settles", async () => {
  const readA = deferred<GitRepository>();
  const readB = deferred<GitRepository>();
  vi.mocked(api.readGitRepository)
    .mockReturnValueOnce(readA.promise)
    .mockReturnValueOnce(readB.promise);
  await render();
  expect(renderedLoadings[0]).toBe(true);
  expect(state.loading).toBe(true);
  expect(state.repo).toBeNull();
  await act(async () => readA.resolve(repository("a")));
  expect(state.loading).toBe(false);

  const firstBRender = renderedLoadings.length;
  await render({ id: "b" });
  expect(renderedLoadings[firstBRender]).toBe(true);
  expect(state.loading).toBe(true);
  expect(state.repo).toBeNull();
  await act(async () => readB.resolve(repository("b")));
  expect(state.loading).toBe(false);
  expect(state.repo?.version).toBe("b");
});
it.each([false, true])(
  "handles a missing project before loading and after clearing selection (visible=%s)",
  async (visible) => {
    await render({ id: undefined, visible });
    expect(state.repo).toBeNull();
    expect(state.diff).toBeNull();
    expect(state.stale).toBe(false);
    expect(state.loading).toBe(false);
    expect(api.readGitRepository).not.toHaveBeenCalled();
    expect(api.readGitComparison).not.toHaveBeenCalled();

    vi.mocked(api.readGitComparison).mockResolvedValueOnce(comparison("a.ts"));
    await render();
    await select("a.ts");
    expect(state.diff?.path).toBe("a.ts");
    await render({ id: undefined, visible });
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(state.repo).toBeNull();
    expect(state.diff).toBeNull();
    expect(state.diffLoading).toBe(false);
    expect(state.stale).toBe(false);
    expect(api.readGitRepository).toHaveBeenCalledTimes(1);
    expect(api.readGitComparison).toHaveBeenCalledTimes(1);
  },
);
it("polls only while visible and preserves each project's draft", async () => {
  await render();
  expect(api.readGitRepository).toHaveBeenCalledTimes(1);
  await act(async () => state.updateDraft({ message: "reviewed" }));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  await render({ visible: false });
  await act(async () => vi.advanceTimersByTimeAsync(9000));
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  await render({ id: "b" });
  expect(state.draft.message).toBe("");
  await render();
  expect(state.draft.message).toBe("reviewed");
});
it.each([
  [
    "a truncated status",
    () =>
      vi.mocked(api.readGitRepository).mockResolvedValue({
        ...repository("huge"),
        limited: true,
        truncated: true,
      }),
  ],
  [
    "an oversized status",
    () =>
      vi
        .mocked(api.readGitRepository)
        .mockRejectedValue({ code: "outputTooLarge" }),
  ],
])(
  "pauses automatic refresh after %s until an explicit refresh clears it",
  async (_, huge) => {
    huge();
    await render();
    expect(state.autoRefreshPaused).toBe(true);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(api.readGitRepository).toHaveBeenCalledTimes(1);

    await act(async () => state.refresh());
    expect(api.readGitRepository).toHaveBeenCalledTimes(2);
    expect(state.autoRefreshPaused).toBe(true);

    vi.mocked(api.readGitRepository).mockResolvedValue(repository("2"));
    await act(async () => state.refresh());
    expect(state.autoRefreshPaused).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(api.readGitRepository).toHaveBeenCalledTimes(4);
  },
);
it("forces a cached truncated status to be read again when the panel reopens", async () => {
  const cache = createGitReadCache();
  vi.mocked(api.readGitRepository).mockResolvedValue({
    ...repository("huge"),
    limited: true,
    truncated: true,
  });
  const show = (visible: boolean) =>
    render({ visible, readCache: cache, readScope: "scope" });
  await show(true);
  expect(state.autoRefreshPaused).toBe(true);
  await show(false);
  vi.mocked(api.readGitRepository).mockResolvedValue(repository("small"));
  await show(true);
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  expect(state.autoRefreshPaused).toBe(false);
});
it("rereads a cached truncated scope after another scope paused", async () => {
  const cache = createGitReadCache();
  vi.mocked(api.readGitRepository).mockResolvedValue({
    ...repository("huge"),
    limited: true,
    truncated: true,
  });
  const show = (id: string) =>
    render({ id, readCache: cache, readScope: `scope-${id}` });
  await show("a");
  await show("b");
  await show("a");
  const ids = vi.mocked(api.readGitRepository).mock.calls.map(([id]) => id);
  expect(ids).toEqual(["a", "b", "a"]);
});
it("stops loading after dismissing an oversized first read", async () => {
  vi.mocked(api.readGitRepository).mockRejectedValue({
    code: "outputTooLarge",
  });
  await render();
  expect(state.autoRefreshPaused).toBe(true);
  await act(async () => state.dismissError());
  expect(state.repo).toBeNull();
  expect(state.loading).toBe(false);
});
it("shows a persisted SSH snapshot while revalidating it immediately", async () => {
  const freshRead = deferred<GitRepository>();
  vi.mocked(api.readGitRepository).mockReturnValueOnce(freshRead.promise);
  await render({
    id: "ssh",
    readScope: "scope",
    environmentKind: "ssh",
    initialRepository: repository("persisted"),
  });
  expect(state.repo?.version).toBe("persisted");
  expect(state.hasFreshStatus).toBe(false);
  expect(state.revalidating).toBe(true);
  expect(state.loading).toBe(true);
  expect(api.readGitRepository).toHaveBeenCalledOnce();
  await act(async () => freshRead.resolve(repository("fresh")));
  expect(state.repo?.version).toBe("fresh");
  expect(state.hasFreshStatus).toBe(true);
  expect(state.revalidating).toBe(false);
});

it("preserves Git state while suspended and forces a hidden refresh on resume", async () => {
  const cache = createGitReadCache();
  vi.mocked(api.readGitComparison).mockResolvedValueOnce(
    comparison("a.ts", "1", "kept"),
  );
  const show = (suspended: boolean, visible = !suspended) =>
    render({
      id: "ssh",
      visible,
      readCache: cache,
      readScope: "scope",
      environmentKind: "ssh",
      suspended,
    });

  await show(false);
  await act(async () =>
    state.updateDraft({
      message: "keep draft",
      selection: { path: "a.ts", side: "unstaged" },
    }),
  );
  vi.mocked(api.readGitRepository).mockRejectedValueOnce(
    new Error("Disconnected"),
  );
  await act(async () => state.refresh());
  expect(state.error?.message).toBe("Disconnected");

  const statusRead = deferred<GitRepository>();
  const comparisonRead = deferred<GitComparison>();
  vi.mocked(api.readGitRepository).mockReturnValueOnce(statusRead.promise);
  vi.mocked(api.readGitComparison).mockReturnValueOnce(comparisonRead.promise);
  let pendingStatus!: Promise<void>;
  let pendingComparison!: Promise<void>;
  await act(async () => {
    pendingStatus = state.refresh();
    pendingComparison = state.loadComparison();
    await Promise.resolve();
  });
  await show(true);
  await act(async () => {
    statusRead.resolve(repository("ignored"));
    comparisonRead.resolve(comparison("a.ts", "ignored", "ignored"));
    await Promise.all([pendingStatus, pendingComparison]);
  });

  expect(state.repo?.version).toBe("1");
  expect(cache.peek("scope", gitReadKeys.repository)).toBeUndefined();
  expect(state.draft.message).toBe("keep draft");
  expect(state.diff?.before.text).toBe("kept");
  expect(state.error?.message).toBe("Disconnected");
  const repositoryReads = vi.mocked(api.readGitRepository).mock.calls.length;
  const comparisonReads = vi.mocked(api.readGitComparison).mock.calls.length;
  const work = vi.fn(async () => undefined);
  await act(async () => {
    await state.refresh();
    await state.loadComparison();
    await state.mutate(work);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(api.readGitRepository).toHaveBeenCalledTimes(repositoryReads);
  expect(api.readGitComparison).toHaveBeenCalledTimes(comparisonReads);
  expect(work).not.toHaveBeenCalled();

  vi.mocked(api.readGitRepository).mockResolvedValueOnce(repository("2"));
  await show(false, false);
  expect(api.readGitRepository).toHaveBeenCalledTimes(repositoryReads + 1);
  expect(state.repo?.version).toBe("2");
  expect(state.error).toBeNull();
});

it("revalidates a hidden SSH snapshot once after disconnecting and reconnecting", async () => {
  const firstRead = deferred<GitRepository>();
  const secondRead = deferred<GitRepository>();
  vi.mocked(api.readGitRepository)
    .mockReturnValueOnce(firstRead.promise)
    .mockReturnValueOnce(secondRead.promise);
  const show = (id: string | undefined) =>
    render({
      id,
      visible: false,
      readScope: id ? "scope" : undefined,
      environmentKind: "ssh",
      initialRepository: repository("persisted"),
    });

  await show(undefined);
  expect(api.readGitRepository).not.toHaveBeenCalled();
  await show("ssh");
  expect(state.repo?.version).toBe("persisted");
  expect(state.hasFreshStatus).toBe(false);
  expect(api.readGitRepository).toHaveBeenCalledOnce();
  await act(async () => firstRead.resolve(repository("fresh")));
  expect(state.repo?.version).toBe("fresh");
  expect(state.hasFreshStatus).toBe(true);

  await show(undefined);
  expect(state.hasFreshStatus).toBe(false);
  await show("ssh");
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  expect(state.hasFreshStatus).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  expect(state.hasFreshStatus).toBe(false);
  await act(async () => secondRead.resolve(repository("reconnected")));
  expect(state.repo?.version).toBe("reconnected");
  expect(state.hasFreshStatus).toBe(true);
});

it("prefetches a hidden project once without starting its polling loop", async () => {
  await render({ id: "ssh-hidden", visible: false, environmentKind: "ssh" });
  expect(api.readGitRepository).toHaveBeenCalledOnce();
  expect(state.repo?.version).toBe("1");
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(api.readGitRepository).toHaveBeenCalledOnce();
});

it("polls SSH repositories less often without delaying the initial read", async () => {
  await render({ id: "ssh", environmentKind: "ssh" });
  expect(api.readGitRepository).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(9_999));
  expect(api.readGitRepository).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
});
it("reuses scoped status synchronously on A to B to A and isolates a changed path or environment", async () => {
  const cache = createGitReadCache();
  vi.mocked(api.readGitRepository).mockImplementation(async () =>
    repository(String(vi.mocked(api.readGitRepository).mock.calls.length)),
  );
  const show = (readScope: string) =>
    render({ id: "same", readCache: cache, readScope });
  await show('["same","/a","local",null]');
  expect(state.repo?.version).toBe("1");
  await show('["same","/b","wsl","Ubuntu"]');
  expect(state.repo?.version).toBe("2");
  const renderCount = renderedLoadings.length;
  await show('["same","/a","local",null]');
  expect(renderedLoadings[renderCount]).toBe(false);
  expect(state.repo?.version).toBe("1");
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
});

it("reports a branch read only when the repository was actually read", async () => {
  const cache = createGitReadCache();
  await cache.read("scope", gitReadKeys.repository, async () => ({
    ...repository("cached"),
    branch: "stale",
  }));
  await render({ readCache: cache, readScope: "scope" });
  expect(api.readGitRepository).not.toHaveBeenCalled();
  expect(state.repo?.version).toBe("cached");
  expect(state.hasFreshStatus).toBe(true);
  expect(state.branchRead).toBeNull();

  const startedAt = Date.now();
  await act(async () => state.refresh());
  expect(api.readGitRepository).toHaveBeenCalledOnce();
  expect(state.branchRead).toEqual({
    projectId: "a",
    branch: "main",
    startedAt,
  });
});

it("invalidates mutable reads and increments revision after an explicit same-version refresh", async () => {
  const cache = createGitReadCache();
  const scope = "scope";
  await cache.read(scope, gitReadKeys.branches, async () => ["cached"]);
  await render({ readCache: cache, readScope: scope });
  expect(state.revision).toBe(0);
  await act(async () => state.refresh());
  expect(cache.peek(scope, gitReadKeys.branches)).toBeUndefined();
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  expect(state.repo?.version).toBe("1");
  expect(state.revision).toBe(1);
});

it("does not invalidate mutable reads or increment revision during normal polling", async () => {
  const cache = createGitReadCache();
  const scope = "scope";
  await cache.read(scope, gitReadKeys.branches, async () => ["cached"]);
  await render({ readCache: cache, readScope: scope });
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(cache.peek(scope, gitReadKeys.branches)).toEqual(["cached"]);
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  expect(state.revision).toBe(0);
});

it("does not publish an explicit refresh completed for an old scope", async () => {
  const cache = createGitReadCache();
  await render({ id: "same", readCache: cache, readScope: "scope-a" });
  const oldRead = deferred<GitRepository>();
  vi.mocked(api.readGitRepository).mockReturnValueOnce(oldRead.promise);
  let pending!: Promise<void>;
  await act(async () => {
    pending = state.refresh();
    await Promise.resolve();
  });
  vi.mocked(api.readGitRepository).mockResolvedValue(repository("scope-b"));
  await render({ id: "same", readCache: cache, readScope: "scope-b" });
  await act(async () => {
    oldRead.resolve(repository("1"));
    await pending;
  });
  expect(state.repo?.version).toBe("scope-b");
  expect(state.revision).toBe(0);
});

it("invalidates mutable scoped reads before and after a failed mutation", async () => {
  const cache = createGitReadCache();
  const scope = "scope";
  const seeded: [string, unknown][] = [
    [gitReadKeys.branches, ["before"]],
    [gitReadKeys.history("head", 50), "before"],
    [gitReadKeys.commitDetail("mutable"), "before"],
    [gitReadKeys.commitComparison("mutable", "a.ts"), "before"],
  ];
  for (const [key, value] of seeded)
    await cache.read(scope, key, async () => value);
  await render({ readCache: cache, readScope: scope });
  await act(async () =>
    state.mutate(async () => {
      await cache.read(scope, gitReadKeys.remotes, async () => ["during"]);
      throw new Error("failed");
    }),
  );
  for (const [key] of seeded) expect(cache.peek(scope, key)).toBeUndefined();
  expect(cache.peek(scope, gitReadKeys.remotes)).toBeUndefined();
  expect(cache.peek(scope, gitReadKeys.repository)).toEqual(repository("1"));
  expect(state.error?.message).toBe("failed");
});

it("ignores delayed status from a previous project", async () => {
  const oldStatus = deferred<GitRepository>();
  vi.mocked(api.readGitRepository).mockReturnValueOnce(oldStatus.promise);
  await render();
  await render({ id: "b" });
  await act(async () => oldStatus.resolve(repository("old-a")));
  expect(state.repo?.version).toBe("1");
});
it("reloads the selected diff once when polling finds a new repository version", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(
    async (_id, path, _side, version) => comparison(path, version, version),
  );
  await render();
  await select("a.ts");
  expect(api.readGitComparison).toHaveBeenLastCalledWith(
    "a",
    "a.ts",
    "unstaged",
    "1",
  );
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(api.readGitComparison).toHaveBeenCalledTimes(1);

  vi.mocked(api.readGitRepository).mockResolvedValue(repository("2"));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(api.readGitComparison).toHaveBeenCalledTimes(2);
  expect(api.readGitComparison).toHaveBeenLastCalledWith(
    "a",
    "a.ts",
    "unstaged",
    "2",
  );
  expect(state.diff?.version).toBe("2");
  expect(state.stale).toBe(false);
});
it("keeps the newest diff when repository versions change faster than comparison responses", async () => {
  let repositoryVersion = "1";
  const versionTwo = deferred<GitComparison>();
  vi.mocked(api.readGitRepository).mockImplementation(async () =>
    repository(repositoryVersion),
  );
  vi.mocked(api.readGitComparison).mockImplementation(
    async (_id, path, _side, version) =>
      version === "2" ? versionTwo.promise : comparison(path, version, version),
  );
  await render();
  await select("a.ts");

  repositoryVersion = "2";
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(api.readGitComparison).toHaveBeenLastCalledWith(
    "a",
    "a.ts",
    "unstaged",
    "2",
  );
  expect(state.diff?.version).toBe("1");
  repositoryVersion = "3";
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(state.diff?.version).toBe("3");
  await act(async () => versionTwo.resolve(comparison("a.ts", "2", "late")));
  expect(state.diff?.version).toBe("3");
  expect(
    vi.mocked(api.readGitComparison).mock.calls.map((call) => call[3]),
  ).toEqual(["1", "2", "3"]);
});
it("reloads comparisons only when the selection changes or reload is explicit", async () => {
  const firstComparison = deferred<GitComparison>();
  vi.mocked(api.readGitComparison)
    .mockReturnValueOnce(firstComparison.promise)
    .mockImplementation(async (_id, path) => comparison(path, "1", "hello"));
  await render();
  await select("a.ts");
  await select("a.ts");
  expect(api.readGitComparison).toHaveBeenCalledTimes(1);
  await act(async () =>
    firstComparison.resolve(comparison("a.ts", "1", "hello")),
  );
  await select("a.ts");
  expect(api.readGitComparison).toHaveBeenCalledTimes(1);
  await select("a.ts", "staged");
  expect(api.readGitComparison).toHaveBeenNthCalledWith(
    2,
    "a",
    "a.ts",
    "staged",
    "1",
  );
  await act(async () => state.loadComparison());
  expect(api.readGitComparison).toHaveBeenNthCalledWith(
    3,
    "a",
    "a.ts",
    "staged",
    "1",
  );
});
it("reuses a same-version file synchronously when revisiting it", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(async (_id, path, side) =>
    comparison(path, "1", `${side}:${path}`),
  );
  await render();
  await select("a.ts");
  await select("b.ts");
  const renderCount = renderedDiffs.length;
  await select("a.ts");
  expect(renderedDiffs[renderCount]?.before.text).toBe("unstaged:a.ts");
  expect(state.diff?.before.text).toBe("unstaged:a.ts");
  expect(api.readGitComparison).toHaveBeenCalledTimes(2);
});
it("isolates project caches even when repository versions and paths match", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(async (id, path) =>
    comparison(path, "1", id),
  );
  await render();
  await select("same.ts");
  await render({ id: "b" });
  const renderCount = renderedDiffs.length;
  await select("same.ts");
  expect(renderedDiffs[renderCount]).toBeNull();
  expect(state.diff?.before.text).toBe("b");
  expect(api.readGitComparison).toHaveBeenCalledTimes(2);
});
it("shows a stale cached revisit while revalidating it", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(async (_id, path) =>
    comparison(path, "1", `old:${path}`),
  );
  await render();
  await select("a.ts");
  await select("b.ts");
  vi.mocked(api.readGitRepository).mockResolvedValue(repository("2"));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  const freshComparison = deferred<GitComparison>();
  vi.mocked(api.readGitComparison).mockReturnValueOnce(freshComparison.promise);
  const renderCount = renderedDiffs.length;
  await select("a.ts");
  expect(renderedDiffs[renderCount]?.before.text).toBe("old:a.ts");
  expect(state.diff?.before.text).toBe("old:a.ts");
  expect(state.stale).toBe(true);
  expect(state.diffLoading).toBe(true);
  expect(api.readGitComparison).toHaveBeenLastCalledWith(
    "a",
    "a.ts",
    "unstaged",
    "2",
  );
  await act(async () =>
    freshComparison.resolve(comparison("a.ts", "2", "new:a.ts")),
  );
  expect(state.diff?.before.text).toBe("new:a.ts");
  expect(state.stale).toBe(false);
});
it("forces explicit comparison refreshes while retaining the old diff pending", async () => {
  vi.mocked(api.readGitComparison).mockResolvedValueOnce(
    comparison("a.ts", "1", "old"),
  );
  await render();
  await select("a.ts");
  const freshComparison = deferred<GitComparison>();
  vi.mocked(api.readGitComparison).mockReturnValueOnce(freshComparison.promise);
  let pending!: Promise<void>;
  await act(async () => {
    pending = state.loadComparison();
    await Promise.resolve();
  });
  expect(api.readGitComparison).toHaveBeenCalledTimes(2);
  expect(state.diff?.before.text).toBe("old");
  expect(state.diffLoading).toBe(true);
  await act(async () => {
    freshComparison.resolve(comparison("a.ts", "1", "fresh"));
    await pending;
  });
  expect(state.diff?.before.text).toBe("fresh");
});
it("clears stale-path refreshes from cache and permits a same-click retry", async () => {
  vi.mocked(api.readGitComparison).mockResolvedValueOnce(
    comparison("a.ts", "1", "old"),
  );
  await render();
  await select("a.ts");
  vi.mocked(api.readGitComparison).mockRejectedValueOnce({
    code: "stalePath",
    message: "File disappeared",
  });
  const reads = vi.mocked(api.readGitRepository).mock.calls.length;
  await act(async () => state.loadComparison());
  expect(state.diff).toBeNull();
  expect(state.error).toBeNull();
  expect(api.readGitRepository).toHaveBeenCalledTimes(reads + 1);
  vi.mocked(api.readGitComparison).mockResolvedValueOnce(
    comparison("a.ts", "1", "restored"),
  );
  await select("a.ts");
  expect(api.readGitComparison).toHaveBeenCalledTimes(3);
  expect(state.diff?.before.text).toBe("restored");
});
it("re-reads the status without an error when a newer status drops the selection", async () => {
  vi.mocked(api.readGitComparison)
    .mockResolvedValueOnce(comparison("a.ts", "1", "version one"))
    .mockRejectedValueOnce({ code: "stalePath", message: "File disappeared" });
  await render();
  await select("a.ts");
  expect(state.diff?.before.text).toBe("version one");

  vi.mocked(api.readGitRepository).mockResolvedValue(repository("2"));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(api.readGitComparison).toHaveBeenLastCalledWith(
    "a",
    "a.ts",
    "unstaged",
    "2",
  );
  expect(state.diff).toBeNull();
  expect(state.error).toBeNull();
});

it("retains the current diff after a transport error and permits a same-click retry", async () => {
  vi.mocked(api.readGitComparison).mockResolvedValueOnce(
    comparison("a.ts", "1", "old"),
  );
  await render();
  await select("a.ts");
  vi.mocked(api.readGitComparison).mockRejectedValueOnce({
    message: "SSH connection lost",
  });
  await act(async () => state.loadComparison());
  expect(state.diff?.before.text).toBe("old");
  expect(state.error?.message).toBe("SSH connection lost");

  vi.mocked(api.readGitComparison).mockResolvedValueOnce(
    comparison("a.ts", "1", "fresh"),
  );
  await select("a.ts");
  expect(api.readGitComparison).toHaveBeenCalledTimes(3);
  expect(state.diff?.before.text).toBe("fresh");
});
it("retries a failed comparison on the next version without duplicating the active read", async () => {
  const retry = deferred<GitComparison>();
  vi.mocked(api.readGitComparison)
    .mockRejectedValueOnce({ message: "Diff failed" })
    .mockReturnValueOnce(retry.promise);
  await render();
  await select("a.ts");
  expect(state.diff).toBe(null);
  expect(state.error?.message).toBe("Diff failed");

  vi.mocked(api.readGitRepository).mockResolvedValue(repository("2"));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(state.repo?.version).toBe("2");
  expect(state.error).toBe(null);
  expect(api.readGitComparison).toHaveBeenNthCalledWith(
    2,
    "a",
    "a.ts",
    "unstaged",
    "2",
  );
  await select("a.ts");
  expect(api.readGitComparison).toHaveBeenCalledTimes(2);

  await act(async () => retry.resolve(comparison("a.ts", "2")));
  expect(state.diff?.version).toBe("2");
});
it("publishes a successful mutation only after its status read and skips branch invalidation on the same branch", async () => {
  const onMutation = vi.fn();
  await render({ onMutation });
  const mutationRead = deferred<GitRepository>();
  vi.mocked(api.readGitRepository).mockReturnValueOnce(mutationRead.promise);
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = state.mutate(() => Promise.resolve("done"));
    await Promise.resolve();
  });
  expect(api.readGitRepository).toHaveBeenCalledTimes(2);
  expect(state.revision).toBe(0);
  expect(onMutation).not.toHaveBeenCalled();
  await act(async () => {
    mutationRead.resolve(repository("2"));
    await pending;
  });
  expect(state.repo?.version).toBe("2");
  expect(state.revision).toBe(1);
  expect(onMutation).not.toHaveBeenCalled();
});
it("publishes the fresh branch after status confirms it changed", async () => {
  const events: string[] = [];
  const onMutation = vi.fn(() => events.push("callback"));
  await render({ onMutation });
  vi.mocked(api.readGitRepository).mockImplementationOnce(async () => {
    events.push("status");
    return { ...repository("2"), branch: "feature" };
  });
  await act(async () => {
    await state.mutate(() => Promise.resolve("done"));
  });
  expect(events).toEqual(["status", "callback"]);
  expect(onMutation).toHaveBeenCalledWith("a", "feature");
  expect(state.repo?.branch).toBe("feature");
});
it("falls back to branch invalidation after navigation or a failed post-mutation read", async () => {
  const onMutation = vi.fn();
  await render({ onMutation });
  const mutation = deferred<void>();
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = state.mutate(() => mutation.promise);
  });
  vi.mocked(api.readGitRepository).mockResolvedValue(repository("project-b"));
  await render({ id: "b", onMutation });
  await act(async () => {
    mutation.resolve();
    await pending;
  });
  expect(state.repo?.version).toBe("project-b");
  expect(onMutation).toHaveBeenNthCalledWith(1, "a", undefined);

  vi.mocked(api.readGitRepository).mockRejectedValueOnce({
    message: "refresh failed",
  });
  await act(async () => {
    await state.mutate(() => Promise.resolve("done"));
  });
  expect(onMutation).toHaveBeenNthCalledWith(2, "b", undefined);
});
it("locks every mutation after close preparation until cancellation without reporting pending work", async () => {
  await render();
  const work = vi.fn().mockResolvedValue("done");
  expect(state.hasPendingMutation()).toBe(false);
  expect(state.prepareClose()).toBe(true);
  expect(state.isBusy()).toBe(true);
  await act(async () => {
    expect(await state.mutate(work)).toBeUndefined();
  });
  expect(work).not.toHaveBeenCalled();
  expect(state.hasPendingMutation()).toBe(false);
  state.cancelClose();
  expect(state.isBusy()).toBe(false);
  await act(async () => {
    expect(await state.mutate(work)).toBe("done");
  });
  expect(work).toHaveBeenCalledOnce();
});
it("clears only the captured project's unchanged committed message", async () => {
  await render();
  await act(async () => state.updateDraft({ message: "committed" }));
  const clearA = state.clearCommittedMessage;
  await act(async () => state.updateDraft({ message: "new draft" }));
  await act(async () => clearA("committed"));
  expect(state.draft.message).toBe("new draft");
  await render({ id: "b" });
  await act(async () => state.updateDraft({ message: "project b" }));
  await act(async () => clearA("new draft"));
  expect(state.draft.message).toBe("project b");
  await render();
  expect(state.draft.message).toBe("");
});
it("loads a selection deferred by a mutation once while retaining project selections", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(
    async (_id, path, _side, version) => comparison(path, version),
  );
  await render();
  const mutation = deferred<void>();
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = state.mutate(() => mutation.promise);
  });
  await select("a.ts");
  expect(api.readGitComparison).not.toHaveBeenCalled();
  await act(async () => {
    mutation.resolve();
    await pending;
  });
  expect(api.readGitComparison).toHaveBeenCalledExactlyOnceWith(
    "a",
    "a.ts",
    "unstaged",
    "1",
  );
  expect(state.diff?.path).toBe("a.ts");
  await render({ id: "b" });
  await select("b.ts", "staged");
  await render();
  expect(state.draft.selection).toEqual({ path: "a.ts", side: "unstaged" });
});
it("waits for a mutation to finish before reloading the same selection", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(
    async (_id, path, _side, version) => comparison(path, version, version),
  );
  await render();
  await select("a.ts");
  const mutation = deferred<void>();
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = state.mutate(() => mutation.promise);
  });
  expect(api.readGitComparison).toHaveBeenCalledTimes(1);

  vi.mocked(api.readGitRepository).mockResolvedValue(repository("2"));
  await act(async () => {
    mutation.resolve();
    await pending;
  });
  expect(api.readGitComparison).toHaveBeenCalledTimes(2);
  expect(api.readGitComparison).toHaveBeenLastCalledWith(
    "a",
    "a.ts",
    "unstaged",
    "2",
  );
  expect(state.diff?.version).toBe("2");
});
it("does not read a hidden comparison and reloads it after reopening", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(
    async (_id, path, _side, version) => comparison(path, version, version),
  );
  await render();
  await select("a.ts");
  await render({ visible: false });
  vi.mocked(api.readGitRepository).mockResolvedValue(repository("2"));
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(api.readGitRepository).toHaveBeenCalledTimes(1);
  expect(api.readGitComparison).toHaveBeenCalledTimes(1);

  await render();
  expect(api.readGitComparison).toHaveBeenCalledTimes(2);
  expect(api.readGitComparison).toHaveBeenLastCalledWith(
    "a",
    "a.ts",
    "unstaged",
    "2",
  );
  expect(state.diff?.version).toBe("2");
});
it("serializes clicks and preserves errors and draft after an uncertain mutation", async () => {
  await render();
  await act(async () => state.updateDraft({ message: "keep" }));
  const mutation = deferred<never>();
  const work = vi.fn(() => mutation.promise);
  let first!: Promise<unknown>;
  await act(async () => {
    first = state.mutate(work);
  });
  await act(async () => {
    await state.mutate(work);
  });
  expect(work).toHaveBeenCalledTimes(1);
  await act(async () => {
    mutation.reject({ message: "timeout", uncertain: true });
    await first;
  });
  expect(state.error?.uncertain).toBe(true);
  expect(state.draft.message).toBe("keep");
  expect(state.busy).toBe(false);
});
it("keeps ordinary mutation failures through refresh and project navigation", async () => {
  await render();
  await act(async () =>
    state.mutate(() => Promise.reject({ message: "Hook refused" })),
  );
  expect(state.error?.message).toBe("Hook refused");
  await render({ id: "b" });
  expect(state.error).toBe(null);
  await render();
  expect(state.error?.message).toBe("Hook refused");
  await act(async () => state.dismissError());
  expect(state.error).toBe(null);
});
it("preserves mutation and read diagnostics until each one is resolved", async () => {
  await render();
  vi.mocked(api.readGitRepository).mockRejectedValueOnce({
    message: "Reload failed",
  });
  await act(async () =>
    state.mutate(() => Promise.reject({ message: "Push refused" })),
  );
  expect(state.error).toEqual({
    message: "Push refused",
    uncertain: false,
    source: "mutation",
    readError: "Reload failed",
  });

  await act(async () => state.dismissError());
  expect(state.error).toEqual({
    message: "Reload failed",
    uncertain: false,
    source: "read",
  });

  vi.mocked(api.readGitRepository).mockRejectedValueOnce({
    message: "Still unreadable",
  });
  await act(async () =>
    state.mutate(() => Promise.reject({ message: "Push refused again" })),
  );
  expect(state.error?.readError).toBe("Still unreadable");
  await act(async () => state.refresh());
  expect(state.error).toEqual({
    message: "Push refused again",
    uncertain: false,
    source: "mutation",
  });
});
it("retains a mutation error for its source project if navigation occurs during the operation", async () => {
  await render();
  const mutation = deferred<never>();
  const work = vi.fn(() => mutation.promise);
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = state.mutate(work);
  });
  expect(work).toHaveBeenCalledOnce();
  await render({ id: "b" });
  await act(async () => {
    mutation.reject({ message: "Source failed" });
    await pending;
  });
  expect(state.error).toBe(null);
  await render();
  expect(state.error?.message).toBe("Source failed");
});
it("ignores delayed comparisons after selection changes and clears deleted-file previews", async () => {
  const goneComparison = deferred<GitComparison>();
  vi.mocked(api.readGitComparison).mockReturnValueOnce(goneComparison.promise);
  await render();
  await select("gone.ts");
  vi.mocked(api.readGitComparison).mockRejectedValue({
    code: "stalePath",
    message: "File disappeared",
  });
  await select("next.ts");
  await act(async () =>
    goneComparison.resolve(comparison("gone.ts", "1", "old")),
  );
  expect(state.diff).toBe(null);
  expect(state.error).toBeNull();
});
it("invalidates the origin project's comparison cache before a failed mutation", async () => {
  vi.mocked(api.readGitComparison).mockImplementation(async (_id, path) =>
    comparison(path),
  );
  await render();
  await select("a.ts");
  await select("b.ts");
  await act(async () =>
    state.mutate(() => Promise.reject({ message: "Rejected" })),
  );
  await select("a.ts");
  expect(api.readGitComparison).toHaveBeenCalledTimes(3);
});
it("does not cache a late response from an abandoned selection", async () => {
  const lateComparison = deferred<GitComparison>();
  vi.mocked(api.readGitComparison)
    .mockReturnValueOnce(lateComparison.promise)
    .mockImplementation(async (_id, path) =>
      comparison(path, "1", `fresh:${path}`),
    );
  await render();
  await select("a.ts");
  await select("b.ts");
  await act(async () =>
    lateComparison.resolve(comparison("a.ts", "1", "late")),
  );
  const renderCount = renderedDiffs.length;
  await select("a.ts");
  expect(renderedDiffs[renderCount]).toBeNull();
  expect(api.readGitComparison).toHaveBeenCalledTimes(3);
  expect(state.diff?.before.text).toBe("fresh:a.ts");
});
it("coalesces focus refreshes without creating additional polling loops", async () => {
  await render();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
  });
  const count = vi.mocked(api.readGitRepository).mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(api.readGitRepository).toHaveBeenCalledTimes(count + 2);
});
it("shows failed reads without representing them as loading or a clean repository", async () => {
  vi.mocked(api.readGitRepository).mockRejectedValue({
    message: "Git missing",
  });
  await render();
  expect(state.repo).toBe(null);
  expect(state.error?.message).toBe("Git missing");
  expect(state.loading).toBe(false);
});
