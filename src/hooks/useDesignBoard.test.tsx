// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as api from "../data/designApi";
import type { DesignBoard, DesignFrame } from "../domain/design";
import { notifyError } from "../notifications";
import { deferred } from "../testing/deferred";
import { useDesignBoard } from "./useDesignBoard";

vi.mock("../data/designApi", () => ({
  loadDesignBoards: vi.fn(),
  deleteDesignBoard: vi.fn(),
  renameDesignBoard: vi.fn(),
  loadDesignFrames: vi.fn(),
  listenDesignFramesChanged: vi.fn(),
  updateDesignFrames: vi.fn(),
  deleteDesignFrame: vi.fn(),
  duplicateDesignFrame: vi.fn(),
  restoreDesignFrame: vi.fn(),
  editDesignFrameHtml: vi.fn(),
}));
vi.mock("../notifications", () => ({ notifyError: vi.fn() }));

const board: DesignBoard = {
  id: "b",
  name: "Board",
  projectId: null,
  sessionId: "s",
  createdAt: "",
  updatedAt: "",
  effort: null,
  model: null,
  skills: [],
  autoNamed: false,
};
const frame = (id: string, extra: Partial<DesignFrame> = {}): DesignFrame => ({
  boardId: "b",
  id,
  title: id,
  html: `<p>${id}</p>`,
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  z: 1,
  updatedAt: "",
  ...extra,
});

let container: HTMLDivElement;
let root: Root;
let hook: ReturnType<typeof useDesignBoard>;
let framesChanged: (boardId: string) => void;
let guard: { prepare: () => Promise<boolean>; hasPendingWork: () => boolean };
const registerGuard = (value: typeof guard) => {
  guard = value;
  return () => {};
};

let visible = true;

function Probe() {
  hook = useDesignBoard(visible, registerGuard);
  return null;
}

async function show(value: boolean) {
  visible = value;
  await act(async () => root.render(<Probe />));
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  visible = true;
  vi.mocked(api.loadDesignBoards).mockResolvedValue([board]);
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a"), frame("c")]);
  vi.mocked(api.listenDesignFramesChanged).mockImplementation(
    async (onChange) => {
      framesChanged = onChange;
      return () => {};
    },
  );
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
  await act(async () => hook.selectBoard("b"));
});

afterEach(async () => {
  // Undo history survives unmounts and belongs to the board.
  await act(async () => hook.deleteBoard(board.id));
  await act(async () => root.unmount());
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const ids = () => hook.frames.map(({ id }) => id);

it("does not resurrect a deleted frame from a read started before or during the deletion", async () => {
  const staleRead = deferred<DesignFrame[]>();
  vi.mocked(api.loadDesignFrames).mockReturnValueOnce(staleRead.promise);
  vi.mocked(api.deleteDesignFrame).mockResolvedValue(frame("a"));
  await act(async () => framesChanged("b"));

  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("c")]);
  await act(async () => hook.deleteFrames(["a"]));
  await act(async () => staleRead.resolve([frame("a"), frame("c")]));

  expect(ids()).toEqual(["c"]);

  // The read starts while the deletion is pending and answers once the queue has drained.
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a"), frame("c")]);
  await act(async () => framesChanged("b"));
  const deletion = deferred<DesignFrame>();
  const midRead = deferred<DesignFrame[]>();
  vi.mocked(api.deleteDesignFrame).mockReturnValueOnce(deletion.promise);
  let done: Promise<void> = Promise.resolve();
  await act(async () => {
    done = hook.deleteFrames(["a"]);
  });
  vi.mocked(api.loadDesignFrames).mockReturnValueOnce(midRead.promise);
  await act(async () => framesChanged("b"));
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("c")]);
  await act(async () => {
    deletion.resolve(frame("a"));
    await done;
  });
  await act(async () => midRead.resolve([frame("a"), frame("c")]));

  expect(ids()).toEqual(["c"]);
});

it("moves the frame and keeps the title and HTML the agent rewrote during the gesture", async () => {
  const gesture = { ...hook.frames[0], x: 120 };
  const rewritten = frame("a", { title: "New", html: "<p>new</p>" });
  vi.mocked(api.loadDesignFrames).mockResolvedValue([rewritten, frame("c")]);
  await act(async () => framesChanged("b"));
  vi.mocked(api.updateDesignFrames).mockResolvedValue([rewritten]);

  await act(async () => hook.updateFrames([gesture]));

  expect(hook.frames[0]).toMatchObject({
    title: "New",
    html: "<p>new</p>",
    x: 120,
  });
});

it("redoes a read that a save outdated after the save queue has drained", async () => {
  const staleRead = deferred<DesignFrame[]>();
  vi.mocked(api.loadDesignFrames).mockReturnValueOnce(staleRead.promise);
  await act(async () => framesChanged("b"));
  vi.mocked(api.updateDesignFrames).mockResolvedValue([frame("a")]);
  await act(async () => hook.updateFrames([{ ...hook.frames[0], x: 30 }]));

  vi.mocked(api.loadDesignFrames).mockResolvedValue([
    frame("a", { x: 30 }),
    frame("c"),
    frame("created"),
  ]);
  await act(async () => staleRead.resolve([frame("a"), frame("c")]));

  expect(ids()).toEqual(["a", "c", "created"]);
  expect(hook.frames[0].x).toBe(30);
});

it("keeps the newer move when an older save of the same frame fails", async () => {
  const first = deferred<DesignFrame[]>();
  vi.mocked(api.updateDesignFrames)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce([frame("a")])
    .mockResolvedValueOnce([frame("a", { x: 90 })]);
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a", { x: 90 })]);
  const start = hook.frames[0];
  let saves: Promise<void>[] = [];
  await act(async () => {
    saves = [
      hook.updateFrames([{ ...start, x: 50 }]),
      hook.updateFrames([{ ...start, x: 90 }]),
    ];
  });
  await act(async () => {
    first.reject(new Error("refused"));
    await Promise.all(saves);
  });

  expect(hook.frames[0].x).toBe(90);
  await act(async () => hook.undo());
  expect(hook.frames[0].x).toBe(0);
});

it("undoes and redoes a tidy only for frames surviving an agent deletion", async () => {
  const a = frame("a", { y: 30 });
  const c = frame("c", { x: 100 });
  vi.mocked(api.loadDesignFrames).mockResolvedValue([a, c]);
  await act(async () => framesChanged("b"));
  vi.mocked(api.updateDesignFrames)
    .mockResolvedValueOnce([a, c])
    .mockResolvedValueOnce([c])
    .mockResolvedValueOnce([c]);
  await act(async () => hook.tidyFrames());
  const tidied = { ...hook.frames[1], width: 900 };

  vi.mocked(api.loadDesignFrames).mockResolvedValue([tidied]);
  await act(async () => framesChanged("b"));
  await act(async () => hook.undo());
  expect(hook.frames).toEqual([{ ...c, width: 900 }]);
  expect(hook.canRedo).toBe(true);

  // Even if the missing id returns, it wasn't part of the undo.
  vi.mocked(api.loadDesignFrames).mockResolvedValue([a, { ...c, width: 900 }]);
  await act(async () => framesChanged("b"));
  await act(async () => hook.redo());
  expect(hook.frames).toEqual([a, tidied]);
  expect(notifyError).not.toHaveBeenCalled();
});

it("keeps agent edits and deletions outside the undo history of a duplicate", async () => {
  const copy = frame("a-copy", { x: 40, y: 40, z: 2 });
  vi.mocked(api.duplicateDesignFrame).mockResolvedValue(copy);
  await act(async () => hook.duplicateFrame("a"));
  const rewritten = { ...copy, html: "<p>agent</p>" };
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a"), rewritten]);
  await act(async () => framesChanged("b"));
  expect(ids()).toEqual(["a", "a-copy"]);

  vi.mocked(api.deleteDesignFrame).mockResolvedValue(rewritten);
  await act(async () => hook.undo());
  expect(ids()).toEqual(["a"]);
  vi.mocked(api.restoreDesignFrame).mockImplementation(async (sent) => sent);
  await act(async () => hook.redo());

  expect(api.restoreDesignFrame).toHaveBeenCalledExactlyOnceWith(rewritten);
});

it("undoes a deletion by restoring the frame as the server deleted it and redoes it by deleting again", async () => {
  // The screen still shows the old HTML; the agent's rewrite only reached the server.
  const deleted = frame("a", { title: "Accueil", html: "<p>agent</p>", z: 3 });
  vi.mocked(api.loadDesignFrames).mockResolvedValue([
    frame("a", { title: "Accueil", z: 3 }),
    frame("c"),
  ]);
  await act(async () => framesChanged("b"));
  vi.mocked(api.deleteDesignFrame).mockResolvedValue(deleted);
  await act(async () => hook.deleteFrames(["a"]));
  expect(ids()).toEqual(["c"]);

  const restored = deferred<DesignFrame>();
  vi.mocked(api.restoreDesignFrame).mockReturnValue(restored.promise);
  let undo: Promise<void> = Promise.resolve();
  await act(async () => {
    undo = hook.undo();
  });
  expect(api.restoreDesignFrame).toHaveBeenCalledExactlyOnceWith(deleted);
  await act(async () => {
    restored.resolve(deleted);
    await undo;
  });
  expect(hook.frames).toContainEqual(deleted);
  expect(hook.canRedo).toBe(true);

  await act(async () => hook.redo());
  expect(api.deleteDesignFrame).toHaveBeenLastCalledWith("b", "a");
  expect(ids()).toEqual(["c"]);
});

it("moves a block between two frames in one write, one undo and one redo, without rereading the board", async () => {
  const move = [
    { id: "a", before: "<p>a</p>", after: "<p></p>" },
    { id: "c", before: "<p>c</p>", after: "<p>c</p><p>a</p>" },
    { id: "a", before: "<p></p>", after: "<p></p>" },
  ];
  const write = deferred<void>();
  vi.mocked(api.editDesignFrameHtml).mockReturnValueOnce(write.promise);
  let edit: Promise<void> = Promise.resolve();
  await act(async () => {
    edit = hook.editFrameHtml(move);
  });
  expect(hook.frames.map(({ html }) => html)).toEqual([
    "<p></p>",
    "<p>c</p><p>a</p>",
  ]);
  // The no-op change is left out.
  expect(api.editDesignFrameHtml).toHaveBeenCalledExactlyOnceWith(
    "b",
    move.slice(0, 2),
    undefined,
  );
  const reads = vi.mocked(api.loadDesignFrames).mock.calls.length;
  await act(async () => {
    write.resolve();
    await edit;
  });
  // Only the HTML changed: nothing derived to read back.
  expect(api.loadDesignFrames).toHaveBeenCalledTimes(reads);
  expect(hook.canUndo).toBe(true);

  vi.mocked(api.editDesignFrameHtml).mockResolvedValue();
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a"), frame("c")]);
  await act(async () => hook.undo());
  expect(vi.mocked(api.editDesignFrameHtml).mock.lastCall?.[1]).toEqual([
    { id: "a", before: "<p></p>", after: "<p>a</p>" },
    { id: "c", before: "<p>c</p><p>a</p>", after: "<p>c</p>" },
  ]);
  expect(hook.frames.map(({ html }) => html)).toEqual(["<p>a</p>", "<p>c</p>"]);

  vi.mocked(api.editDesignFrameHtml).mockRejectedValueOnce("Database busy");
  await act(async () => hook.redo());
  expect(hook.canRedo).toBe(true);
  vi.mocked(api.loadDesignFrames).mockResolvedValue([
    frame("a", { html: "<p></p>" }),
    frame("c", { html: "<p>c</p><p>a</p>" }),
  ]);
  await act(async () => hook.redo());
  expect(hook.frames.map(({ html }) => html)).toEqual([
    "<p></p>",
    "<p>c</p><p>a</p>",
  ]);
  expect(hook.canUndo).toBe(true);
  expect(hook.canRedo).toBe(false);
});

it("draws a block pasted from another board only once its write linked the assets, and later changes after it", async () => {
  const write = deferred<void>();
  vi.mocked(api.editDesignFrameHtml).mockReturnValueOnce(write.promise);
  vi.mocked(api.editDesignFrameHtml).mockResolvedValue();
  const source = { boardId: "other", hashes: ["h"] };
  const paste = { id: "a", before: "<p>a</p>", after: "<p>a</p><img>" };
  const later = { id: "c", before: "<p>c</p>", after: "<p>c2</p>" };
  let edits: Promise<void>[] = [];
  await act(async () => {
    edits = [hook.editFrameHtml([paste], source), hook.editFrameHtml([later])];
  });
  expect(api.editDesignFrameHtml).toHaveBeenCalledExactlyOnceWith(
    "b",
    [paste],
    source,
  );
  expect(hook.frames.map(({ html }) => html)).toEqual(["<p>a</p>", "<p>c</p>"]);

  await act(async () => {
    write.resolve();
    await Promise.all(edits);
  });
  expect(hook.frames.map(({ html }) => html)).toEqual([
    "<p>a</p><img>",
    "<p>c2</p>",
  ]);
  expect(hook.canUndo).toBe(true);
});

it("never draws a cross-board paste whose write failed", async () => {
  vi.mocked(api.editDesignFrameHtml).mockRejectedValueOnce("Database busy");
  await act(async () =>
    hook.editFrameHtml(
      [{ id: "a", before: "<p>a</p>", after: "<p>pasted</p>" }],
      { boardId: "other", hashes: [] },
    ),
  );
  expect(notifyError).toHaveBeenLastCalledWith("Database busy");
  expect(hook.frames.map(({ html }) => html)).toEqual(["<p>a</p>", "<p>c</p>"]);
  expect(hook.canUndo).toBe(false);
});

it("reports a refused HTML edit only to its own callback when one is given", async () => {
  vi.mocked(api.editDesignFrameHtml).mockRejectedValueOnce("HTML changed.");
  const failed = vi.fn();
  await act(async () =>
    hook.editFrameHtml(
      [{ id: "a", before: "<p>a</p>", after: "<p>typed</p>" }],
      undefined,
      failed,
    ),
  );
  expect(failed).toHaveBeenCalledWith("HTML changed.");
  expect(notifyError).not.toHaveBeenCalled();
  expect(hook.canUndo).toBe(false);
});

it("records no refused HTML edit and drops an undo the agent's rewrite refuses, showing the backend's frames", async () => {
  const agent = [frame("a", { html: "<p>agent</p>" }), frame("c")];
  vi.mocked(api.editDesignFrameHtml).mockRejectedValueOnce("HTML changed.");
  vi.mocked(api.loadDesignFrames).mockResolvedValue(agent);
  await act(async () =>
    hook.editFrameHtml([{ id: "a", before: "<p>a</p>", after: "<p>x</p>" }]),
  );
  expect(notifyError).toHaveBeenLastCalledWith("HTML changed.");
  expect(hook.frames).toEqual(agent);
  expect(hook.canUndo).toBe(false);

  // Edited from the agent's version, then the agent rewrites the frame again before the undo.
  vi.mocked(api.editDesignFrameHtml).mockResolvedValueOnce();
  const edited = [frame("a", { html: "<p>mine</p>" }), frame("c")];
  vi.mocked(api.loadDesignFrames).mockResolvedValue(edited);
  await act(async () =>
    hook.editFrameHtml([
      { id: "a", before: "<p>agent</p>", after: "<p>mine</p>" },
    ]),
  );
  const rewritten = [frame("a", { html: "<p>again</p>" }), frame("c")];
  vi.mocked(api.loadDesignFrames).mockResolvedValue(rewritten);
  await act(async () => framesChanged("b"));
  vi.mocked(api.editDesignFrameHtml).mockRejectedValueOnce(
    "[Design/frameChanged] HTML changed.",
  );

  await act(async () => hook.undo());
  // Never drawn over the agent's rewrite, and not retried.
  expect(hook.frames).toEqual(rewritten);
  expect(hook.canUndo).toBe(false);
  expect(hook.canRedo).toBe(false);
});

it("lets Soreno close only once every queued frame write has reached the backend", async () => {
  const first = deferred<DesignFrame[]>();
  const second = deferred<DesignFrame[]>();
  vi.mocked(api.updateDesignFrames)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const start = hook.frames[0];
  await act(async () => {
    void hook.updateFrames([{ ...start, x: 50 }]);
    void hook.updateFrames([{ ...start, x: 90 }]);
  });
  expect(guard.hasPendingWork()).toBe(true);

  await act(async () => hook.selectBoard(null));
  let closed = false;
  const prepared = guard.prepare().then((ready) => (closed = ready));
  await act(async () => first.resolve([start]));
  expect(closed).toBe(false);

  await act(async () => second.resolve([{ ...start, x: 50 }]));
  await prepared;
  expect(closed).toBe(true);
  expect(guard.hasPendingWork()).toBe(false);
});

it("keeps an undone move over the restore answer when undoing a move and its deletion in a row", async () => {
  vi.mocked(api.updateDesignFrames)
    .mockResolvedValueOnce([frame("a")])
    .mockResolvedValueOnce([frame("a", { x: 50 })]);
  await act(async () => hook.updateFrames([{ ...hook.frames[0], x: 50 }]));
  vi.mocked(api.deleteDesignFrame).mockResolvedValue(frame("a", { x: 50 }));
  await act(async () => hook.deleteFrames(["a"]));

  const restored = deferred<DesignFrame>();
  vi.mocked(api.restoreDesignFrame).mockReturnValue(restored.promise);
  let undos: Promise<void>[] = [];
  await act(async () => {
    undos = [hook.undo()];
  });
  await act(async () => {
    undos.push(hook.undo());
  });
  await act(async () => {
    restored.resolve(frame("a", { x: 50 }));
    await Promise.all(undos);
  });

  expect(api.updateDesignFrames).toHaveBeenLastCalledWith([
    { boardId: "b", id: "a", x: 0 },
  ]);
  expect(hook.frames.find(({ id }) => id === "a")?.x).toBe(0);
});

it("undoes a tidy whose frame the agent deleted before the screen read it", async () => {
  const a = frame("a", { y: 30 });
  const c = frame("c", { x: 100 });
  vi.mocked(api.loadDesignFrames).mockResolvedValue([a, c]);
  await act(async () => framesChanged("b"));
  vi.mocked(api.updateDesignFrames)
    .mockResolvedValueOnce([a, c])
    // The backend skips the deleted frame.
    .mockResolvedValueOnce([{ ...a, y: 0 }]);
  await act(async () => hook.tidyFrames());

  await act(async () => hook.undo());
  expect(api.updateDesignFrames).toHaveBeenLastCalledWith([
    { boardId: "b", id: "a", y: 30 },
    { boardId: "b", id: "c", x: 100 },
  ]);
  expect(hook.frames[0]).toEqual(a);
  expect(notifyError).not.toHaveBeenCalled();
  expect([hook.canUndo, hook.canRedo]).toEqual([false, true]);

  // The agent recreates a frame under the deleted id: the redo leaves it alone.
  vi.mocked(api.loadDesignFrames).mockResolvedValue([a, frame("c")]);
  await act(async () => framesChanged("b"));
  vi.mocked(api.updateDesignFrames).mockResolvedValueOnce([a]);
  await act(async () => hook.redo());
  expect(api.updateDesignFrames).toHaveBeenLastCalledWith([
    { boardId: "b", id: "a", y: 0 },
  ]);
});

it("keeps the most recent group move on top when two quick undos fail", async () => {
  const update = vi.mocked(api.updateDesignFrames);
  const positions = (x: number) => [frame("a", { x }), frame("c", { x })];
  update
    .mockResolvedValueOnce(positions(0))
    .mockResolvedValueOnce(positions(20));
  await act(async () => hook.updateFrames(positions(20)));
  await act(async () => hook.updateFrames(positions(40)));
  const failure = deferred<DesignFrame[]>();
  update
    .mockReturnValueOnce(failure.promise)
    .mockRejectedValueOnce(new Error("database is locked"));
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a", { x: 40 })]);
  await act(async () => {
    const undos = [hook.undo(), hook.undo()];
    await Promise.resolve();
    failure.reject(new Error("database is locked"));
    await Promise.all(undos);
  });
  update.mockResolvedValueOnce([frame("a", { x: 40 })]);
  await act(async () => hook.undo());
  expect(hook.frames).toEqual([frame("a", { x: 20 })]);
});

it("undoes a resize without persisting a concurrent move that fails", async () => {
  const move = deferred<DesignFrame[]>();
  vi.mocked(api.updateDesignFrames)
    .mockResolvedValueOnce([frame("a")])
    .mockReturnValueOnce(move.promise)
    .mockResolvedValueOnce([frame("a", { width: 500 })]);
  await act(async () => hook.updateFrames([{ ...hook.frames[0], width: 500 }]));
  await act(async () => {
    void hook.updateFrames(hook.frames.map((item) => ({ ...item, x: 70 })));
  });
  expect(api.updateDesignFrames).toHaveBeenLastCalledWith([
    { boardId: "b", id: "a", x: 70 },
    { boardId: "b", id: "c", x: 70 },
  ]);

  let undo: Promise<void> = Promise.resolve();
  await act(async () => {
    undo = hook.undo();
  });
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a")]);
  await act(async () => {
    move.reject(new Error("database is locked"));
    await undo;
  });

  expect(api.updateDesignFrames).toHaveBeenLastCalledWith([
    { boardId: "b", id: "a", width: 400 },
  ]);
  expect(hook.frames).toEqual([frame("a")]);
});

it("saves a move made behind two queued undos last and closes only once it is saved", async () => {
  const update = vi.mocked(api.updateDesignFrames);
  update
    .mockResolvedValueOnce([frame("a")])
    .mockResolvedValueOnce([frame("c")]);
  await act(async () => hook.updateFrames([{ ...hook.frames[0], x: 50 }]));
  await act(async () => hook.updateFrames([{ ...hook.frames[1], x: 30 }]));
  const firstUndo = deferred<DesignFrame[]>();
  const move = deferred<DesignFrame[]>();
  update
    .mockReturnValueOnce(firstUndo.promise)
    .mockResolvedValueOnce([frame("a", { x: 50 })])
    .mockReturnValueOnce(move.promise);
  await act(async () => {
    void hook.undo();
    void hook.undo();
    void hook.updateFrames([{ ...hook.frames[0], x: 200 }]);
  });
  let closed = false;
  const prepared = guard.prepare().then((ready) => (closed = ready));
  await act(async () => firstUndo.resolve([frame("c", { x: 30 })]));
  expect(closed).toBe(false);

  await act(async () => {
    move.resolve([frame("a")]);
    await prepared;
  });
  expect(closed).toBe(true);
  expect(update.mock.calls.slice(2)).toEqual([
    [[{ boardId: "b", id: "c", x: 0 }]],
    [[{ boardId: "b", id: "a", x: 0 }]],
    [[{ boardId: "b", id: "a", x: 200 }]],
  ]);
  expect(hook.frames.find(({ id }) => id === "a")?.x).toBe(200);
  expect(hook.canRedo).toBe(false);
});

it("draws changes requested behind queued undos in request order, every axis kept", async () => {
  const update = vi.mocked(api.updateDesignFrames);
  update
    .mockResolvedValueOnce([frame("a")])
    .mockResolvedValueOnce([frame("c")]);
  await act(async () => hook.updateFrames([{ ...hook.frames[0], x: 50 }]));
  await act(async () => hook.updateFrames([{ ...hook.frames[1], x: 30 }]));
  const firstUndo = deferred<DesignFrame[]>();
  update
    .mockReturnValueOnce(firstUndo.promise)
    .mockResolvedValueOnce([frame("a", { x: 50 })])
    .mockResolvedValueOnce([frame("c")])
    .mockResolvedValueOnce([frame("c", { x: 70 })]);
  vi.mocked(api.deleteDesignFrame).mockResolvedValue(frame("a"));
  await act(async () => {
    void hook.undo();
    void hook.undo();
    void hook.updateFrames([{ ...hook.frames[1], x: 70 }]);
    void hook.updateFrames([{ ...hook.frames[1], y: 40 }]);
    void hook.deleteFrames(["a"]);
  });
  // Only the first undo has started: the deletion must not hide the second undo's frame.
  expect(hook.frames).toEqual([frame("a", { x: 50 }), frame("c")]);

  let closed = false;
  const prepared = guard.prepare().then((ready) => (closed = ready));
  await act(async () => {
    firstUndo.resolve([frame("c", { x: 30 })]);
    await prepared;
  });
  expect(closed).toBe(true);
  expect(update.mock.calls.slice(2)).toEqual([
    [[{ boardId: "b", id: "c", x: 0 }]],
    [[{ boardId: "b", id: "a", x: 0 }]],
    [[{ boardId: "b", id: "c", x: 70 }]],
    [[{ boardId: "b", id: "c", y: 40 }]],
  ]);
  expect(api.deleteDesignFrame).toHaveBeenCalledExactlyOnceWith("b", "a");
  expect(hook.frames).toEqual([frame("c", { x: 70, y: 40 })]);

  // With nothing left to draw first, a gesture shows at once.
  const resize = deferred<DesignFrame[]>();
  update.mockReturnValueOnce(resize.promise);
  const previous = hook.frames[0];
  await act(async () => {
    void hook.updateFrames([{ ...previous, width: 500 }]);
  });
  expect(hook.frames[0].width).toBe(500);
  await act(async () => resize.resolve([previous]));
});

it("moves each nudge queued behind an undo from where the previous one left the frame", async () => {
  const update = vi.mocked(api.updateDesignFrames);
  update.mockResolvedValueOnce([frame("a")]);
  await act(async () => hook.updateFrames([{ ...hook.frames[0], x: 50 }]));
  const undo = deferred<DesignFrame[]>();
  update
    .mockReturnValueOnce(undo.promise)
    .mockResolvedValueOnce([frame("a")])
    .mockResolvedValueOnce([frame("a", { x: 1 })]);
  let done: Promise<unknown> = Promise.resolve();
  await act(async () => {
    // The canvas still shows the frame where it stood before the undo.
    const nudge = () => hook.updateFrames([hook.frames[0]], { dx: 1, dy: 0 });
    done = Promise.all([hook.undo(), nudge(), nudge()]);
  });
  await act(async () => {
    undo.resolve([frame("a", { x: 50 })]);
    await done;
  });

  expect(update.mock.calls.slice(1)).toEqual([
    [[{ boardId: "b", id: "a", x: 0 }]],
    [[{ boardId: "b", id: "a", x: 1 }]],
    [[{ boardId: "b", id: "a", x: 2 }]],
  ]);
  expect(hook.frames[0]).toEqual(frame("a", { x: 2 }));
});

it("undoes a move, its frame's deletion and another move in a row", async () => {
  const update = vi.mocked(api.updateDesignFrames);
  update
    .mockResolvedValueOnce([frame("a")])
    .mockResolvedValueOnce([frame("c")])
    .mockResolvedValue([]);
  await act(async () => hook.updateFrames([{ ...hook.frames[0], x: 50 }]));
  vi.mocked(api.deleteDesignFrame).mockResolvedValue(frame("a", { x: 50 }));
  await act(async () => hook.deleteFrames(["a"]));
  await act(async () => hook.updateFrames([{ ...hook.frames[0], x: 30 }]));
  vi.mocked(api.restoreDesignFrame).mockImplementation(async (sent) => sent);

  await act(async () => {
    await Promise.all([hook.undo(), hook.undo(), hook.undo()]);
  });

  expect(update).toHaveBeenLastCalledWith([{ boardId: "b", id: "a", x: 0 }]);
  expect(ids().sort()).toEqual(["a", "c"]);
  expect(hook.frames.every(({ x }) => x === 0)).toBe(true);
  expect(hook.canUndo).toBe(false);
});

it("sends the changes queued behind a refused write as drawn, then shows the backend's frames", async () => {
  const update = vi.mocked(api.updateDesignFrames);
  const refused = deferred<DesignFrame[]>();
  update
    .mockReturnValueOnce(refused.promise)
    .mockResolvedValueOnce([frame("a")])
    .mockResolvedValueOnce([frame("a", { x: 51 })]);
  vi.mocked(api.deleteDesignFrame).mockRejectedValue(new Error("refused"));
  const saves: Promise<void>[] = [];
  await act(async () => {
    saves.push(hook.updateFrames([{ ...hook.frames[0], x: 50 }]));
  });
  await act(async () => {
    saves.push(hook.updateFrames([hook.frames[0]], { dx: 1, dy: 0 }));
  });
  await act(async () => {
    saves.push(hook.updateFrames([{ ...hook.frames[0], width: 500 }]));
  });
  await act(async () => {
    saves.push(hook.deleteFrames(["c"]));
  });
  expect(ids()).toEqual(["a"]);

  const saved = [frame("a", { x: 51, width: 500 }), frame("c", { y: 80 })];
  vi.mocked(api.loadDesignFrames).mockResolvedValue(saved);
  await act(async () => {
    refused.reject(new Error("refused"));
    await Promise.all(saves);
  });

  expect(update.mock.calls).toEqual([
    [[{ boardId: "b", id: "a", x: 50 }]],
    [[{ boardId: "b", id: "a", x: 51 }]],
    [[{ boardId: "b", id: "a", width: 500 }]],
  ]);
  expect(api.deleteDesignFrame).toHaveBeenCalledExactlyOnceWith("b", "c");
  expect(hook.frames).toEqual(saved);
});

it("records no undo for a move that puts back a failed one and keeps the redo", async () => {
  const update = vi.mocked(api.updateDesignFrames);
  update
    .mockResolvedValueOnce([frame("c")])
    .mockResolvedValueOnce([frame("c", { x: 30 })]);
  await act(async () => hook.updateFrames([{ ...hook.frames[1], x: 30 }]));
  await act(async () => hook.undo());
  const failed = deferred<DesignFrame[]>();
  update
    .mockReturnValueOnce(failed.promise)
    .mockResolvedValueOnce([frame("a")]);
  const start = hook.frames[0];

  await act(async () => {
    const moves = [hook.updateFrames([{ ...start, x: 50 }])];
    moves.push(hook.updateFrames([{ ...start, x: 0 }]));
    failed.reject(new Error("refused"));
    await Promise.all(moves);
  });

  expect(update).toHaveBeenLastCalledWith([{ boardId: "b", id: "a", x: 0 }]);
  expect(hook.canUndo).toBe(false);
  expect(hook.canRedo).toBe(true);
});

it("keeps an undo refused by a full board and drops one whose frame id is taken", async () => {
  vi.mocked(api.deleteDesignFrame).mockImplementation(async (_, id) =>
    frame(id),
  );
  await act(async () => hook.deleteFrames(["a"]));
  await act(async () => hook.deleteFrames(["c"]));
  // The agent's frame holds the id "c".
  const taken = frame("c", { title: "agent" });
  vi.mocked(api.loadDesignFrames).mockResolvedValue([taken]);
  vi.mocked(api.restoreDesignFrame)
    .mockRejectedValueOnce("A frame already has this ID.")
    .mockRejectedValueOnce(
      "the board already holds 500 frames; reuse an existing id.",
    )
    .mockImplementationOnce(async (sent) => sent);

  await act(async () => hook.undo());
  expect(hook.frames).toEqual([taken]);
  expect(hook.canUndo).toBe(true);
  await act(async () => hook.undo());
  expect(hook.frames).toEqual([taken]);
  expect(hook.canUndo).toBe(true);
  await act(async () => hook.undo());
  expect(api.restoreDesignFrame).toHaveBeenLastCalledWith(frame("a"));
  expect(ids()).toEqual(["c", "a"]);
  expect(hook.canUndo).toBe(false);
});

it("deletes 101 frames as one action that one undo restores and one redo deletes again", async () => {
  const many = Array.from({ length: 101 }, (_, index) =>
    frame(String(index), { z: index }),
  );
  vi.mocked(api.loadDesignFrames).mockResolvedValue(many);
  await act(async () => framesChanged("b"));
  vi.mocked(api.deleteDesignFrame).mockImplementation(async (_, id) =>
    frame(id, { z: Number(id), html: `<p>server ${id}</p>` }),
  );
  vi.mocked(api.restoreDesignFrame).mockImplementation(async (sent) => sent);

  await act(async () => hook.deleteFrames(many.map(({ id }) => id)));
  expect(api.deleteDesignFrame).toHaveBeenCalledTimes(101);
  expect(ids()).toEqual([]);

  await act(async () => hook.undo());
  expect(api.restoreDesignFrame).toHaveBeenCalledTimes(101);
  expect(api.restoreDesignFrame).toHaveBeenCalledWith(
    frame("0", { z: 0, html: "<p>server 0</p>" }),
  );
  expect(ids()).toEqual(many.map(({ id }) => id));
  expect([hook.canUndo, hook.canRedo]).toEqual([false, true]);

  await act(async () => hook.redo());
  expect(api.deleteDesignFrame).toHaveBeenCalledTimes(202);
  expect(ids()).toEqual([]);
  expect([hook.canUndo, hook.canRedo]).toEqual([true, false]);
});

it("keeps a deletion's successes undoable when one of its frames is refused", async () => {
  vi.mocked(api.deleteDesignFrame).mockImplementation(async (_, id) => {
    if (id === "a") throw new Error("frame a is locked");
    return frame(id);
  });
  vi.mocked(api.restoreDesignFrame).mockImplementation(async (sent) => sent);
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a")]);

  await act(async () => hook.deleteFrames(["a", "c"]));
  expect(notifyError).toHaveBeenCalledWith("frame a is locked");
  expect(ids()).toEqual(["a"]);

  await act(async () => hook.undo());
  expect(api.restoreDesignFrame).toHaveBeenCalledExactlyOnceWith(frame("c"));
  expect(ids().sort()).toEqual(["a", "c"]);
  expect(hook.canUndo).toBe(false);
});

it("splits a partly refused undo: restored frames redo, full-board ones stay undoable, a taken id is dropped", async () => {
  vi.mocked(api.loadDesignFrames).mockResolvedValue([
    frame("a"),
    frame("c"),
    frame("e"),
  ]);
  await act(async () => framesChanged("b"));
  vi.mocked(api.deleteDesignFrame).mockImplementation(async (_, id) =>
    frame(id),
  );
  await act(async () => hook.deleteFrames(["a", "c", "e"]));
  // The agent's frame holds the id "a".
  const taken = frame("a", { title: "agent" });
  vi.mocked(api.loadDesignFrames).mockResolvedValue([taken, frame("e")]);
  vi.mocked(api.restoreDesignFrame)
    .mockRejectedValueOnce("A frame already has this ID.")
    .mockRejectedValueOnce(
      "the board already holds 500 frames; reuse an existing id.",
    )
    .mockImplementation(async (sent) => sent);

  await act(async () => hook.undo());
  expect(hook.frames).toEqual([taken, frame("e")]);
  expect([hook.canUndo, hook.canRedo]).toEqual([true, true]);

  // The redo deletes only what the undo restored, never the frame that holds the taken id.
  vi.mocked(api.deleteDesignFrame).mockClear();
  await act(async () => hook.redo());
  expect(api.deleteDesignFrame).toHaveBeenCalledExactlyOnceWith("b", "e");
  expect(hook.frames).toEqual([taken]);

  await act(async () => hook.undo());
  await act(async () => hook.undo());
  expect(api.restoreDesignFrame).toHaveBeenLastCalledWith(frame("c"));
  expect(ids().sort()).toEqual(["a", "c", "e"]);
  expect(hook.canUndo).toBe(false);
});

it("keeps restores failed by a temporary error undoable, never a deleted board's, and restores them on the next undo", async () => {
  vi.mocked(api.loadDesignFrames).mockResolvedValue([
    frame("a"),
    frame("c"),
    frame("e"),
  ]);
  await act(async () => framesChanged("b"));
  vi.mocked(api.deleteDesignFrame).mockImplementation(async (_, id) =>
    frame(id),
  );
  await act(async () => hook.deleteFrames(["a", "c", "e"]));
  vi.mocked(api.loadDesignFrames).mockResolvedValue([frame("a")]);
  const diskFull = deferred<DesignFrame>();
  vi.mocked(api.restoreDesignFrame)
    .mockImplementationOnce(async (sent) => sent)
    .mockReturnValueOnce(diskFull.promise)
    .mockRejectedValueOnce("Board not found.");

  let undo: Promise<void> = Promise.resolve();
  await act(async () => {
    undo = hook.undo();
  });
  await act(async () => {
    diskFull.reject(new Error("database or disk is full"));
    await undo;
  });
  expect(notifyError).toHaveBeenCalledWith("database or disk is full");
  expect(ids()).toEqual(["a"]);
  expect([hook.canUndo, hook.canRedo]).toEqual([true, true]);

  vi.mocked(api.restoreDesignFrame).mockClear();
  vi.mocked(api.restoreDesignFrame).mockImplementation(async (sent) => sent);
  await act(async () => hook.undo());
  expect(api.restoreDesignFrame).toHaveBeenCalledExactlyOnceWith(frame("c"));
  expect(ids().sort()).toEqual(["a", "c"]);
  expect(hook.canUndo).toBe(false);
});

it("drops the history of a board deleted while a deletion of its frames is partly done", async () => {
  const second = deferred<DesignFrame>();
  vi.mocked(api.deleteDesignFrame)
    .mockResolvedValueOnce(frame("a"))
    .mockReturnValueOnce(second.promise);
  let deletion: Promise<void> = Promise.resolve();
  await act(async () => {
    deletion = hook.deleteFrames(["a", "c"]);
  });
  expect(api.deleteDesignFrame).toHaveBeenCalledTimes(2);

  await act(async () => hook.deleteBoard("b"));
  await act(async () => {
    second.resolve(frame("c"));
    await deletion;
  });

  // A board listed again under the same id opens with no undo.
  await act(async () => hook.selectBoard(null));
  await act(async () => hook.selectBoard("b"));
  expect(hook.board?.id).toBe("b");
  expect(hook.canUndo).toBe(false);
});

it("refreshes board dates and ranks in the gallery without undoing a rename", async () => {
  const other = { ...board, id: "o", name: "Other" };
  const boardIds = () => hook.boards.map(({ id }) => id);
  vi.mocked(api.loadDesignBoards).mockResolvedValue([other, board]);
  await act(async () => hook.selectBoard(null));
  expect(boardIds()).toEqual(["o", "b"]);

  // An agent writes to the board twice; the first read answers last.
  const stale = deferred<DesignBoard[]>();
  vi.mocked(api.loadDesignBoards)
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce([board, other]);
  await act(async () => framesChanged("b"));
  await act(async () => framesChanged("b"));
  await act(async () => stale.resolve([other, board]));
  expect(boardIds()).toEqual(["b", "o"]);

  // A read started before a rename settles is redone.
  const renamed = { ...board, name: "Renamed" };
  const beforeRename = deferred<DesignBoard[]>();
  vi.mocked(api.loadDesignBoards)
    .mockReturnValueOnce(beforeRename.promise)
    .mockResolvedValue([renamed, other]);
  vi.mocked(api.renameDesignBoard).mockResolvedValue(renamed);
  await act(async () => framesChanged("b"));
  await act(async () => hook.renameBoard("b", "Renamed"));
  await act(async () => beforeRename.resolve([board, other]));
  expect(hook.boards).toEqual([renamed, other]);
});

it("holds the gallery until queued pastes settle and its list is read, and follows agent writes once the open board is deleted", async () => {
  const other = { ...board, id: "o", name: "Other" };
  const load = vi.mocked(api.loadDesignBoards);
  load.mockResolvedValue([board, other]);
  await act(async () => hook.selectBoard(null));
  await act(async () => hook.selectBoard("b"));
  const paste = deferred<DesignFrame>();
  vi.mocked(api.duplicateDesignFrame).mockReturnValueOnce(paste.promise);
  await act(async () => {
    void hook.duplicateFrame("a");
  });
  load.mockClear();
  // Opening a board reads no list; deleting it while A's paste is queued reaches the gallery too.
  await act(async () => hook.selectBoard("o"));
  expect(load).not.toHaveBeenCalled();
  load.mockResolvedValue([board]);
  await act(async () => hook.deleteBoard("o"));
  // Unmounted until then, the gallery's previews read the pasted frames too.
  expect(hook.loaded).toBe(false);
  expect(load).not.toHaveBeenCalled();
  await act(async () => paste.resolve(frame("a-copy")));
  expect(hook.loaded).toBe(true);
  expect(load).toHaveBeenCalledOnce();

  // A read failing once the queue drains shows the gallery it had.
  await act(async () => hook.selectBoard("b"));
  const second = deferred<DesignFrame>();
  vi.mocked(api.duplicateDesignFrame).mockReturnValueOnce(second.promise);
  await act(async () => {
    void hook.duplicateFrame("a");
  });
  load.mockRejectedValueOnce(new Error("offline"));
  await act(async () => hook.selectBoard(null));
  expect(hook.loaded).toBe(false);
  await act(async () => second.resolve(frame("a-copy-2")));
  expect(notifyError).toHaveBeenCalledWith("offline");
  expect(hook.loaded).toBe(true);
  expect(hook.boards).toEqual([board]);

  await act(async () => hook.selectBoard("b"));
  load.mockResolvedValue([]);
  await act(async () => hook.deleteBoard("b"));
  load.mockClear();
  await act(async () => framesChanged("o"));
  expect(load).toHaveBeenCalledOnce();
});

it("shows the gallery it had when its read fails after Design was hidden during a paste", async () => {
  const load = vi.mocked(api.loadDesignBoards);
  const paste = deferred<DesignFrame>();
  vi.mocked(api.duplicateDesignFrame).mockReturnValueOnce(paste.promise);
  await act(async () => {
    void hook.duplicateFrame("a");
  });
  await act(async () => hook.selectBoard(null));
  expect(hook.loaded).toBe(false);
  await show(false);
  await act(async () => paste.resolve(frame("a-copy")));
  load.mockRejectedValueOnce(new Error("offline"));
  await show(true);

  expect(notifyError).toHaveBeenCalledWith("offline");
  expect(hook.loaded).toBe(true);
  expect(hook.boards).toEqual([board]);

  // Shown again inside a board, Design reads the list again, once.
  await act(async () => hook.selectBoard("b"));
  await show(false);
  load.mockClear();
  await show(true);
  expect(load).toHaveBeenCalledOnce();
});
