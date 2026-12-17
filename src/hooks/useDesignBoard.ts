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
  type DesignHtmlChange,
  type DesignPasteSource,
} from "../domain/designHistory";
import { errorMessage } from "../domain/errors";
import { useAppLanguage } from "../i18n/I18nProvider";
import { localizeBackendError } from "../i18n/backendErrors";
import { notifyError } from "../notifications";
import { effectSubscription } from "./effectSubscription";
import { designFrameCache } from "./useDesignFrames";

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
  const language = useAppLanguage();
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
  // Read since the board was selected: frames shown from before may predate an agent's writes.
  const [framesRead, setFramesRead] = useState<{
    boardId: string | null;
    read: boolean;
  }>({ boardId, read: false });
  if (framesRead.boardId !== boardId) setFramesRead({ boardId, read: false });
  const framesFresh = framesRead.boardId === boardId && framesRead.read;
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
  // Mounted on `loaded`, the gallery waits for queued writes however it is reached, the open board's deletion included: its previews read once at mount.
  const [shownGallery, setShownGallery] = useState(inGallery);
  if (shownGallery !== inGallery) {
    setShownGallery(inGallery);
    if (inGallery && pending.current > 0) setLoaded(false);
  }
  // A board read before shows its last frames at once; the read below refreshes them.
  if (
    boardId &&
    loadedFrames.boardId !== boardId &&
    designFrameCache.has(boardId)
  )
    showFrames({ boardId, frames: designFrameCache.get(boardId)! });

  function showFrames(next: LoadedFrames) {
    loadedRef.current = next;
    setLoadedFrames(next);
    if (next.boardId) designFrameCache.set(next.boardId, next.frames);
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
        setFramesRead({ boardId, read: true });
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

  /** `failed`: reports the error instead of the notification. */
  function schedule(
    work: () => Promise<void>,
    failed: (message: string) => void = notifyError,
  ) {
    pending.current += 1;
    const run = queue.current
      .then(work)
      .catch((reason) => {
        const message = errorMessage(reason);
        failed(
          (language && localizeBackendError(message, language)) ?? message,
        );
      })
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
  function scheduleInTurn(
    work: () => Promise<void>,
    failed?: (message: string) => void,
  ) {
    drawingLater.current += 1;
    const run = schedule(work, failed);
    void run.then(() => {
      drawingLater.current -= 1;
    });
    return run;
  }
  /** Draws the change now, or at its turn while queued work has yet to draw: a later draw must not cover it. */
  function scheduleChange(
    show: () => void,
    work: () => Promise<void>,
    failed?: (message: string) => void,
  ) {
    if (drawingLater.current > 0)
      return scheduleInTurn(async () => {
        show();
        await work();
      }, failed);
    show();
    return schedule(work, failed);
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

  function showMove(boardId: string, patches: api.DesignFramePatch[]) {
    const next = new Map(patches.map((item) => [item.id, item]));
    setFrames(boardId, (list) =>
      list.map((item) => {
        const patch = next.get(item.id);
        return patch ? { ...item, ...patch } : item;
      }),
    );
  }
  // A failed write keeps the drawn board: later queued writes still run as drawn, then the board is read again once the queue drains.
  async function written<T>(write: Promise<T>) {
    try {
      return await write;
    } catch (reason) {
      reloadSkipped.current = true;
      throw reason;
    }
  }
  // All or none: a block moved between two frames must never show in both or neither. A screen already off `before` is read again once the queue drains.
  function showHtml(id: string, changes: readonly DesignHtmlChange[]) {
    const shown = new Map(framesOf(id).map((frame) => [frame.id, frame.html]));
    if (!changes.every((change) => shown.get(change.id) === change.before)) {
      reloadSkipped.current = true;
      return;
    }
    const next = new Map(changes.map((change) => [change.id, change.after]));
    setFrames(id, (list) =>
      list.map((item) => {
        const html = next.get(item.id);
        return html === undefined ? item : { ...item, html };
      }),
    );
  }
  /** Hides the frame; the returned step deletes it and resolves with the frame as the server deleted it. */
  function removeFrame(id: string, frameId: string) {
    setFrames(id, (list) => list.filter((item) => item.id !== frameId));
    return () => written(api.deleteDesignFrame(id, frameId));
  }
  // Changes requested meanwhile draw after it: they cannot be covered by its answer.
  async function restoreFrame(frame: DesignFrame) {
    if (!framesOf(frame.boardId).some((item) => item.id === frame.id))
      setFrames(frame.boardId, (list) =>
        [...list, frame].sort((left, right) => left.z - right.z),
      );
    const saved = await written(api.restoreDesignFrame(frame));
    setFrames(frame.boardId, (list) =>
      list.map((item) => (item.id === saved.id ? saved : item)),
    );
    return saved;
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
    return scheduleChange(
      () => {
        if (nudge) patches = patchesNow();
        if (patches.length) showMove(id, patches);
      },
      async () => {
        if (!patches.length) return;
        // Frames the agent deleted meanwhile are missing from `before`.
        const before = await written(api.updateDesignFrames(patches));
        const byId = new Map(patches.map((patch) => [patch.id, patch]));
        // The server's geometry may already be the gesture's, after an earlier failed move say.
        const changes = before.flatMap((frame) => {
          const after = { ...frame, ...byId.get(frame.id) };
          return GESTURE_FIELDS.some((key) => frame[key] !== after[key])
            ? [{ before: frame, after }]
            : [];
        });
        if (changes.length) record(id, { kind: "update", changes });
      },
    );
  }
  /** One or two frames of the open board in one undoable step; refused whole when the agent rewrote one meanwhile. `source`: where a pasted block comes from, for its assets. `failed`: reports a refused write instead of the notification. */
  function editFrameHtml(
    changes: readonly DesignHtmlChange[],
    source?: DesignPasteSource,
    failed?: (message: string) => void,
  ) {
    if (!boardId) return Promise.resolve();
    const id = boardId;
    const edits = changes.filter(({ before, after }) => before !== after);
    if (!edits.length) return Promise.resolve();
    const write = async () => {
      await written(api.editDesignFrameHtml(id, edits, source));
      record(id, { kind: "html", changes: edits });
    };
    // Another board's assets load only once the write linked them: drawn earlier, they would fail to load for good.
    if (source && source.boardId !== id)
      return scheduleInTurn(async () => {
        await write();
        showHtml(id, edits);
      }, failed);
    return scheduleChange(() => showHtml(id, edits), write, failed);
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
      record(id, { kind: "duplicate", frames: [created] });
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
      if (entry.kind === "html") {
        const changes = forward
          ? entry.changes
          : entry.changes.map(({ id, before, after }) => ({
              id,
              before: after,
              after: before,
            }));
        showHtml(id, changes);
        // Assets copied by a paste stay linked to the board for redo.
        try {
          await written(api.editDesignFrameHtml(id, changes));
        } catch (reason) {
          if (!errorMessage(reason).startsWith("[Design/frameChanged]"))
            putBack(entry);
          throw reason;
        }
        writeHistory(id, settleDesignHistory(historyOf(id), direction, entry));
        return;
      }
      if (entry.kind === "update") {
        // Check at replay time: undoing a local deletion can restore a frame first.
        const present = new Set(loaded.frames.map((frame) => frame.id));
        const changes = entry.changes.filter(({ before }) =>
          present.has(before.id),
        );
        if (!changes.length) return;
        // Only the gesture's fields: undoing a move must not undo an agent's later resize, nor persist a pending move.
        const patches = changes.map(({ before, after }) =>
          forward ? patchOf(before, after) : patchOf(after, before),
        );
        showMove(id, patches);
        let updated: Set<string>;
        try {
          const before = await written(api.updateDesignFrames(patches));
          updated = new Set(before.map((frame) => frame.id));
        } catch (reason) {
          // A failed update keeps its entry: the reload that follows drops the frames an agent deleted meanwhile.
          putBack(entry);
          throw reason;
        }
        // A frame the backend skipped is gone: a later frame reusing its id must not follow the history.
        const kept = changes.filter(({ before }) => updated.has(before.id));
        if (kept.length)
          writeHistory(
            id,
            settleDesignHistory(historyOf(id), direction, {
              kind: "update",
              changes: kept,
            }),
          );
        return;
      }
      const { kind, frames } = entry;
      const restoring = (kind === "delete") !== forward;
      // The inverse restores the frames as the server deleted them, agent edits included.
      const batch = await runEach(
        restoring
          ? frames.map((frame) => () => restoreFrame(frame))
          : frames.map((frame) => removeFrame(id, frame.id)),
      );
      // A full board or a failed write may pass later; a deleted board or an id taken leaves the entry, so its replay never touches another frame.
      if (restoring && batch.retry.length)
        putBack({ kind, frames: batch.retry.map((index) => frames[index]) });
      if (batch.done.length)
        writeHistory(
          id,
          settleDesignHistory(historyOf(id), direction, {
            kind,
            frames: batch.done,
          }),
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
    framesFresh,
    selectBoard: setSelectedId,
    createBoard,
    renameBoard,
    setBoardLaunch,
    deleteBoard,
    updateFrames,
    tidyFrames,
    duplicateFrame,
    deleteFrames,
    editFrameHtml,
    undo: () => replay("undo"),
    redo: () => replay("redo"),
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
  };
}
