import type { DesignFrame, DesignFrameGeometry } from "./design";

export type DesignHistoryEntry =
  | {
      kind: "update";
      before: readonly DesignFrameGeometry[];
      after: readonly DesignFrameGeometry[];
    }
  | { kind: "duplicate"; frame: DesignFrame }
  | { kind: "delete"; frames: readonly DesignFrame[] };

export type DesignHistory = {
  undo: readonly DesignHistoryEntry[];
  redo: readonly DesignHistoryEntry[];
};

export type DesignHistoryDirection = "undo" | "redo";

export const DESIGN_HISTORY_LIMIT = 100;
/** Frame snapshots, HTML included, a stack keeps: a board's capacity, so a whole-board deletion stays undoable. */
export const DESIGN_HISTORY_FRAME_LIMIT = 500;
export const emptyDesignHistory: DesignHistory = { undo: [], redo: [] };

/** The latest entries within both limits; the newest one always stays. */
function capped(entries: readonly DesignHistoryEntry[]) {
  let start = Math.max(entries.length - DESIGN_HISTORY_LIMIT, 0);
  let frames = 0;
  for (let index = entries.length - 1; index >= start; index -= 1) {
    const entry = entries[index];
    frames +=
      entry.kind === "delete"
        ? entry.frames.length
        : entry.kind === "duplicate"
          ? 1
          : 0;
    if (frames > DESIGN_HISTORY_FRAME_LIMIT && index < entries.length - 1) {
      start = index + 1;
      break;
    }
  }
  return entries.slice(start);
}

/** A new user action: it becomes the next undo and makes the redone ones unreachable. */
export function recordDesignAction(
  history: DesignHistory,
  entry: DesignHistoryEntry,
): DesignHistory {
  return { undo: capped([...history.undo, entry]), redo: [] };
}

/** Takes the entry to replay; until settled it is in neither stack, so a failure simply drops it. */
export function takeDesignHistory(
  history: DesignHistory,
  direction: DesignHistoryDirection,
): { entry: DesignHistoryEntry; history: DesignHistory } | null {
  const stack = history[direction];
  const entry = stack[stack.length - 1];
  if (!entry) return null;
  return { entry, history: { ...history, [direction]: stack.slice(0, -1) } };
}

/** A replayed entry moves to the opposite stack. */
export function settleDesignHistory(
  history: DesignHistory,
  direction: DesignHistoryDirection,
  entry: DesignHistoryEntry,
): DesignHistory {
  const other = direction === "undo" ? "redo" : "undo";
  return { ...history, [other]: capped([...history[other], entry]) };
}
