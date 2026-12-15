import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../data/designApi";
import type {
  DesignBoard,
  DesignFrame,
  DesignFrameGeometry,
  DesignLaunch,
} from "../domain/design";
import { designTidy, GESTURE_FIELDS } from "../domain/designCanvas";
import {
  emptyDesignHistory,
  recordDesignAction,
  settleDesignHistory,
  takeDesignHistory,
  type DesignHistory,
  type DesignHistoryDirection,
  type DesignHistoryEntry,
} from "../domain/designHistory";
import { errorMessage } from "../domain/errors";
import { notifyError } from "../notifications";
import { effectSubscription } from "./effectSubscription";

// Undo history lives as long as the app runs: it survives board switches and the view's unmounts.
const histories = new Map<string, DesignHistory>();

function patchOf(
  from: DesignFrameGeometry,
  to: DesignFrameGeometry,
): api.DesignFramePatch {
  const patch: api.DesignFramePatch = { boardId: to.boardId, id: to.id };
  for (const key of GESTURE_FIELDS)
    if (from[key] !== to[key]) patch[key] = to[key];
  return patch;
}

type LoadedFrames = { boardId: string | null; frames: DesignFrame[] };

/** Runs every step in order, even after a failure: what succeeded, the failed steps a retry may still pass, and the first error. */
async function runEach<T>(steps: readonly (() => Promise<T>)[]) {
  const batch: { done: T[]; retry: number[]; error?: { reason: unknown } } = {
    done: [],
    retry: [],
  };
  for (const [index, step] of steps.entries())
    try {
      batch.done.push(await step());
    } catch (reason) {
      batch.error ??= { reason };
      // shortcut: the backend tells a taken id or a deleted board only by its message; match an error code once it sends one.
      if (
        !/A frame already has this ID\.|Board not found\./.test(
          errorMessage(reason),
        )
      )
        batch.retry.push(index);
    }
  return batch;
}

/** A geometry change drawn before its write settles, with what its fields showed before it. */
type ShownMove = {
  boardId: string;
  patches: api.DesignFramePatch[];
  before: Map<string, api.DesignFramePatch>;
  nudge: boolean;
};

/** The app's close guard registration, as `AgentWorkspace` receives it. */
type RegisterTransitionGuard = (guard: {
  prepare: () => Promise<boolean>;
  hasPendingWork: () => boolean;
}) => () => void;

/** Design boards, and the frames of the open one kept in sync with the agent's writes. */
export function useDesignBoard(
  visible: boolean,
  registerTransitionGuard?: RegisterTransitionGuard,
) {
  const [boards, setBoards] = useState<DesignBoard[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Keyed by board, so a switch never shows the previous board's frames.
  const [loadedFrames, setLoadedFrames] = useState<LoadedFrames>({
    boardId: null,
    frames: [],
  });
  // Written with the state: queued work reads the latest frames even before React renders them.
  const loadedRef = useRef(loadedFrames);
  const board = boards.find((item) => item.id === selectedId) ?? null;
  const boardId = board?.id ?? null;
  const frames = loadedFrames.boardId === boardId ? loadedFrames.frames : [];
  // A deleted open board leaves `selectedId` set: the gallery shows all the same.
  const inGallery = boardId === null;
  // Every frame write and history replay joins one queue when requested, its history entry included.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  // A read older than the last settled work is dropped and redone once the queue drains.
  const revision = useRef(0);
  const reloadSkipped = useRef(false);
  const reloadRef = useRef<() => Promise<void>>(async () => {});
  // Queued work that draws only at its turn: replays, and changes requested behind them, so the screen follows request order.
  const drawingLater = useRef(0);
  // Bumped once a board creation, rename or deletion settles: a list read before it may miss it.
  const boardsRevision = useRef(0);
  // A list read once stays shown when a later read fails.
  const listed = useRef(false);
  // Read since Design was last shown, opening a board needs no read: the gallery reads it again on return.
  const listFresh = useRef(false);
  // Drawn geometry changes, in queue order, until their write settles.
  const shownMoves = useRef(new Set<ShownMove>());
  // Frames hidden by a deletion until it settles: a refused one puts back its copy, rebased by refused moves.
  const shownRemovals = useRef(new Set<DesignFrame>());
  // Mounted on `loaded`, the gallery waits for queued writes however it is reached, the open board's deletion included: its previews read once at mount.
  const [shownGallery, setShownGallery] = useState(inGallery);
  if (shownGallery !== inGallery) {
    setShownGallery(inGallery);
    if (inGallery && pending.current > 0) setLoaded(false);
  }

  function showFrames(next: LoadedFrames) {
    loadedRef.current = next;
    setLoadedFrames(next);
  }
  function setFrames(
    id: string,
    update: (frames: DesignFrame[]) => DesignFrame[],
  ) {
    const current = loadedRef.current;
    if (current.boardId === id)
      showFrames({ boardId: id, frames: update(current.frames) });
  }
  const framesOf = (id: string) =>
    loadedRef.current.boardId === id ? loadedRef.current.frames : [];

  useEffect(() => {
    if (!visible) {
      listFresh.current = false;
      return;
    }
    if (!inGallery && listFresh.current) return;
    let request = 0;
    let disposed = false;
    let unsubscribe = () => {};
    const load = async (): Promise<void> => {
      const current = ++request;
      const startedAt = boardsRevision.current;
      try {
        const list = await api.loadDesignBoards();
        if (disposed || current !== request) return;
        if (boardsRevision.current !== startedAt) return load();
        listed.current = true;
        listFresh.current = true;
        setBoards(list);
        setLoaded(true);
      } catch (reason) {
        if (disposed) return;
        notifyError(errorMessage(reason));
        // A gallery held for queued writes shows the list it had.
        if (listed.current) setLoaded(true);
      }
    };
    const start = () => {
      // In the gallery, an agent's write moves its board's date and rank.
      if (inGallery)
        unsubscribe = effectSubscription(
          api.listenDesignFramesChanged(() => void load()),
        ).dispose;
      void load();
    };
    // Local writes send no event: back in the gallery, the list and its previews read once queued writes have settled.
    if (inGallery && pending.current > 0)
      void drained().then(() => {
        if (!disposed) start();
      });
    else start();
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [visible, inGallery]);

  useEffect(() => {
    if (!boardId) return;
    let request = 0;
    const reload = async () => {
      const current = ++request;
      const startedAt = revision.current;
      try {
        const list = await api.loadDesignFrames(boardId);
        if (subscription.disposed || current !== request) return;
        if (revision.current !== startedAt || pending.current > 0) {
          // The read predates the last mutation: redo it once the queue drains, or now if it already has.
          if (pending.current > 0) reloadSkipped.current = true;
          else void reload();
          return;
        }
        showFrames({ boardId, frames: list });
      } catch (reason) {
        if (!subscription.disposed) notifyError(errorMessage(reason));
      }
    };
    reloadRef.current = reload;
    // Read only once subscribed: a frame written before registration would be missed.
    const subscription = effectSubscription(
      api.listenDesignFramesChanged((changed) => {
        if (changed === boardId) void reload();
      }),
    );
    void subscription.ready.then(() => {
      if (!subscription.disposed) void reload();
    });
    return subscription.dispose;
  }, [boardId]);

  function schedule(work: () => Promise<void>) {
    pending.current += 1;
    const run = queue.current
      .then(work)
      .catch((reason) => notifyError(errorMessage(reason)))
      .then(() => {
        // Settling invalidates reads started while this work ran.
        revision.current += 1;
        pending.current -= 1;
        if (pending.current === 0 && reloadSkipped.current) {
          reloadSkipped.current = false;
          void reloadRef.current();
        }
      });
    queue.current = run;
    return run;
  }
  async function drained() {
    while (pending.current > 0) await queue.current;
  }
  function scheduleInTurn(work: () => Promise<void>) {
    drawingLater.current += 1;
    const run = schedule(work);
    void run.then(() => {
      drawingLater.current -= 1;
    });
    return run;
  }
  /** Draws the change now, or at its turn while queued work has yet to draw: a later draw must not cover it. */
  function scheduleChange(show: () => void, work: () => Promise<void>) {
    if (drawingLater.current > 0)
      return scheduleInTurn(async () => {
        show();
        await work();
      });
    show();
    return schedule(work);
  }

  // Closing waits for every queued frame write and replay: one queued behind another must still reach the backend.
  useEffect(
    () =>
      registerTransitionGuard?.({
        hasPendingWork: () => pending.current > 0,
        prepare: async () => {
          await drained();
          return true;
        },
      }),
    [registerTransitionGuard],
  );

  const [, setHistoryRevision] = useState(0);
  const historyOf = (id: string | null) =>
    (id && histories.get(id)) || emptyDesignHistory;
  function writeHistory(id: string, next: DesignHistory) {
    histories.set(id, next);
    setHistoryRevision((value) => value + 1);
  }
  function record(id: string, entry: DesignHistoryEntry) {
    writeHistory(id, recordDesignAction(historyOf(id), entry));
  }

  const changeBoards = useCallback(async <T>(work: () => Promise<T>) => {
    try {
      return await work();
    } finally {
      boardsRevision.current += 1;
    }
  }, []);
  const createBoard = useCallback(
    async (
      name: string,
      autoNamed: boolean,
      projectId: string | null,
      executable: string,
      launch: DesignLaunch,
    ) => {
      const created = await changeBoards(() =>
        api.createDesignBoard(name, autoNamed, projectId, executable, launch),
      );
      // A gallery read may have listed it already.
      setBoards((list) => [
        created,
        ...list.filter((item) => item.id !== created.id),
      ]);
      setSelectedId(created.id);
      return created;
    },
    [changeBoards],
  );
  const renameBoard = useCallback(
    async (id: string, name: string) => {
      const renamed = await changeBoards(() => api.renameDesignBoard(id, name));
      setBoards((list) =>
        list.map((item) => (item.id === id ? renamed : item)),
      );
    },
    [changeBoards],
  );
  const setBoardLaunch = useCallback(
    async (id: string, launch: DesignLaunch) => {
      const saved = await changeBoards(() =>
        api.setDesignBoardLaunch(id, launch),
      );
      setBoards((list) => list.map((item) => (item.id === id ? saved : item)));
    },
    [changeBoards],
  );
  const deleteBoard = useCallback(
    async (id: string) => {
      await changeBoards(() => api.deleteDesignBoard(id));
      histories.delete(id);
      // Work queued before the deletion may still record an entry for it.
      void queue.current.then(() => histories.delete(id));
      setBoards((list) => list.filter((item) => item.id !== id));
    },
    [changeBoards],
  );

  function showMove(
    boardId: string,
    patches: api.DesignFramePatch[],
    nudge: boolean,
  ) {
    const before = new Map<string, api.DesignFramePatch>();
    const next = new Map(patches.map((item) => [item.id, item]));
    setFrames(boardId, (list) =>
      list.map((item) => {
        const patch = next.get(item.id);
        if (!patch) return item;
        const previous: api.DesignFramePatch = { boardId, id: item.id };
        for (const key of GESTURE_FIELDS)
          if (key in patch) previous[key] = item[key];
        before.set(item.id, previous);
        return { ...item, ...patch };
      }),
    );
    const move = { boardId, patches, before, nudge };
    shownMoves.current.add(move);
    return move;
  }

  // Rebase later gestures on the refused move's starting position, including their own rollback.
  function rollback(move: ShownMove) {
    const restored = move.before;
    for (const later of shownMoves.current) {
      if (later === move || later.boardId !== move.boardId) continue;
      for (const patch of later.patches) {
        const values = restored.get(patch.id);
        const previous = later.before.get(patch.id);
        if (!values || !previous) continue;
        for (const key of GESTURE_FIELDS) {
          const base = values[key];
          const from = previous[key];
          const to = patch[key];
          if (base === undefined || from === undefined || to === undefined)
            continue;
          previous[key] = base;
          if (later.nudge) patch[key] = base + (to - from);
          values[key] = patch[key];
        }
      }
    }
    for (const frame of shownRemovals.current) {
      const patch = frame.boardId === move.boardId && restored.get(frame.id);
      if (patch) Object.assign(frame, patch);
    }
    setFrames(move.boardId, (list) =>
      list.map((item) => {
        const patch = restored.get(item.id);
        return patch ? { ...item, ...patch } : item;
      }),
    );
  }
  /** Each frame's geometry from before the write. */
  async function writeMove(move: ShownMove) {
    try {
      return await api.updateDesignFrames(move.patches);
    } catch (reason) {
      rollback(move);
      // A later queued move may still succeed. Recover the committed board after all writes.
      reloadSkipped.current = true;
      throw reason;
    } finally {
      shownMoves.current.delete(move);
    }
  }
  /** Hides the frame; the returned step deletes it and resolves with the frame as the server deleted it. */
  function removeFrame(id: string, frameId: string) {
    const shown = framesOf(id).find((item) => item.id === frameId);
    // A copy: a refused earlier move rebases it in place.
    const previous = shown && { ...shown };
    if (previous) shownRemovals.current.add(previous);
    setFrames(id, (list) => list.filter((item) => item.id !== frameId));
    return async () => {
      try {
        return await api.deleteDesignFrame(id, frameId);
      } catch (reason) {
        if (previous)
          setFrames(id, (list) =>
            list.some((item) => item.id === frameId)
              ? list
              : [...list, previous].sort((left, right) => left.z - right.z),
          );
        throw reason;
      } finally {
        if (previous) shownRemovals.current.delete(previous);
      }
    };
  }
  // Changes requested meanwhile draw after it: they cannot be covered by its answer.
  async function restoreFrame(frame: DesignFrame) {
    const inserted = !framesOf(frame.boardId).some(
      (item) => item.id === frame.id,
    );
    if (inserted)
      setFrames(frame.boardId, (list) =>
        [...list, frame].sort((left, right) => left.z - right.z),
      );
    try {
      const saved = await api.restoreDesignFrame(frame);
      setFrames(frame.boardId, (list) =>
        list.map((item) => (item.id === saved.id ? saved : item)),
      );
      return saved;
    } catch (reason) {
      if (inserted)
        setFrames(frame.boardId, (list) =>
          list.filter((item) => item.id !== frame.id),
        );
      throw reason;
    }
  }

  /** `nudge`: the frames move by this offset from where they stand at the change's turn, a queued undo's result included. */
  function updateFrames(
    gestures: readonly DesignFrameGeometry[],
    nudge?: { dx: number; dy: number },
  ) {
    if (!boardId || !gestures.length) return Promise.resolve();
    const id = boardId;
    const patchesNow = () => {
      const current = new Map(framesOf(id).map((frame) => [frame.id, frame]));
      // Only what the gesture changed: sending the rest would overwrite an agent's concurrent edit.
      return gestures.flatMap((item) => {
        const reference = item.boardId === id && current.get(item.id);
        if (!reference) return [];
        const patch = patchOf(
          reference,
          nudge
            ? {
                ...reference,
                x: reference.x + nudge.dx,
                y: reference.y + nudge.dy,
              }
            : item,
        );
        return GESTURE_FIELDS.some((key) => key in patch) ? [patch] : [];
      });
    };
    let patches = nudge ? [] : patchesNow();
    if (!nudge && !patches.length) return Promise.resolve();
    let move: ShownMove | undefined;
    return scheduleChange(
      () => {
        if (nudge) patches = patchesNow();
        if (patches.length) move = showMove(id, patches, !!nudge);
      },
      async () => {
        if (!move) return;
        // A refused earlier move may have shifted this nudge's patches.
        const before = await writeMove(move);
        // The server's geometry may already be the gesture's, after an earlier failed move say.
        const changed = before.flatMap((frame, index) => {
          const after = { ...frame, ...patches[index] };
          return GESTURE_FIELDS.some((key) => frame[key] !== after[key])
            ? [{ before: frame, after }]
            : [];
        });
        if (changed.length)
          record(id, {
            kind: "update",
            before: changed.map((pair) => pair.before),
            after: changed.map((pair) => pair.after),
          });
      },
    );
  }
  function tidyFrames() {
    return boardId
      ? updateFrames(designTidy(framesOf(boardId)))
      : Promise.resolve();
  }
  /** `paste`: the copied frame's board and where it lands on this one. */
  function duplicateFrame(
    frameId: string,
    paste?: Pick<DesignFrame, "boardId" | "x" | "y">,
  ) {
    if (!boardId) return Promise.resolve();
    const id = boardId;
    return schedule(async () => {
      const created = await api.duplicateDesignFrame(id, frameId, paste);
      setFrames(id, (list) =>
        list.some((item) => item.id === created.id) ? list : [...list, created],
      );
      record(id, { kind: "duplicate", frame: created });
    });
  }
  /** One gesture, one undoable action. The server's copies, not the screen's: the agent may have rewritten a frame while the queue was busy. */
  function deleteFrames(frameIds: readonly string[]) {
    if (!boardId) return Promise.resolve();
    const id = boardId;
    const shown = new Set(framesOf(id).map((item) => item.id));
    const ids = [...new Set(frameIds)].filter((frameId) => shown.has(frameId));
    if (!ids.length) return Promise.resolve();
    let removals: (() => Promise<DesignFrame>)[] = [];
    return scheduleChange(
      () => {
        removals = ids.map((frameId) => removeFrame(id, frameId));
      },
      async () => {
        const batch = await runEach(removals);
        // A refused frame must not lose the others' undo.
        if (batch.done.length)
          record(id, { kind: "delete", frames: batch.done });
        if (batch.error) throw batch.error.reason;
      },
    );
  }

  // The entry is taken when the replay runs, once its predecessor has settled, a failed undo put back on top included.
  function replay(direction: DesignHistoryDirection) {
    const id = boardId;
    return scheduleInTurn(async () => {
      const loaded = loadedRef.current;
      if (!id || loaded.boardId !== id) return;
      const taken = takeDesignHistory(historyOf(id), direction);
      if (!taken) return;
      writeHistory(id, taken.history);
      const { entry } = taken;
      const forward = direction === "redo";
      // Settling in the opposite direction puts an entry back on the stack it was taken from.
      const putBack = (kept: DesignHistoryEntry) =>
        writeHistory(
          id,
          settleDesignHistory(historyOf(id), forward ? "undo" : "redo", kept),
        );
      if (entry.kind === "update") {
        // Check at replay time: undoing a local deletion can restore a frame first.
        const present = new Set(loaded.frames.map((frame) => frame.id));
        const before = entry.before.filter((frame) => present.has(frame.id));
        if (!before.length) return;
        const after =
          before.length === entry.before.length
            ? entry.after
            : entry.after.filter((frame) => present.has(frame.id));
        // Only the gesture's fields: undoing a move must not undo an agent's later resize, nor persist a pending move.
        const patches = before.map((frame, index) =>
          forward ? patchOf(frame, after[index]) : patchOf(after[index], frame),
        );
        try {
          await writeMove(showMove(id, patches, false));
        } catch (reason) {
          // A failed update keeps its entry: the reload that follows drops the frames an agent deleted meanwhile.
          putBack(entry);
          throw reason;
        }
        writeHistory(
          id,
          settleDesignHistory(historyOf(id), direction, {
            kind: "update",
            before,
            after,
          }),
        );
        return;
      }
      const frames = entry.kind === "delete" ? entry.frames : [entry.frame];
      const withFrames = (list: readonly DesignFrame[]): DesignHistoryEntry =>
        entry.kind === "delete"
          ? { kind: "delete", frames: list }
          : { kind: "duplicate", frame: list[0] };
      const restoring = (entry.kind === "delete") !== forward;
      // The inverse restores the frames as the server deleted them, agent edits included.
      const batch = await runEach(
        restoring
          ? frames.map((frame) => () => restoreFrame(frame))
          : frames.map((frame) => removeFrame(id, frame.id)),
      );
      // A full board or a failed write may pass later; a deleted board or an id taken leaves the entry, so its replay never touches another frame.
      if (restoring && batch.retry.length)
        putBack(withFrames(batch.retry.map((index) => frames[index])));
      if (batch.done.length)
        writeHistory(
          id,
          settleDesignHistory(historyOf(id), direction, withFrames(batch.done)),
        );
      if (batch.error) throw batch.error.reason;
    });
  }
  const history = historyOf(boardId);

  return {
    boards,
    loaded,
    board,
    frames,
    selectBoard: setSelectedId,
    createBoard,
    renameBoard,
    setBoardLaunch,
    deleteBoard,
    updateFrames,
    tidyFrames,
    duplicateFrame,
    deleteFrames,
    undo: () => replay("undo"),
    redo: () => replay("redo"),
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
  };
}
