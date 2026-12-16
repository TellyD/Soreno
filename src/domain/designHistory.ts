import type { DesignFrame, DesignFrameGeometry } from "./design";

/** A manual edit of one frame's whole HTML document. */
export type DesignHtmlChange = { id: string; before: string; after: string };
/** The board a pasted block comes from, and the asset hashes the block itself brings. */
export type DesignPasteSource = { boardId: string; hashes: string[] };

export type DesignHistoryEntry =
  | {
      kind: "update";
      changes: readonly {
        before: DesignFrameGeometry;
        after: DesignFrameGeometry;
      }[];
    }
  | { kind: "duplicate" | "delete"; frames: readonly DesignFrame[] }
  | { kind: "html"; changes: readonly DesignHtmlChange[] };

export type DesignHistory = {
  undo: readonly DesignHistoryEntry[];
  redo: readonly DesignHistoryEntry[];
};

export type DesignHistoryDirection = "undo" | "redo";

export const DESIGN_HISTORY_LIMIT = 100;
/** HTML documents a stack keeps: a board's frame capacity, so a whole-board deletion stays undoable. */
export const DESIGN_HISTORY_FRAME_LIMIT = 500;
export const emptyDesignHistory: DesignHistory = { undo: [], redo: [] };

/** The latest entries within both limits; the newest one always stays. */
function capped(entries: readonly DesignHistoryEntry[]) {
  let start = Math.max(entries.length - DESIGN_HISTORY_LIMIT, 0);
  let frames = 0;
  for (let index = entries.length - 1; index >= start; index -= 1) {
    const entry = entries[index];
    if (entry.kind === "html") frames += entry.changes.length * 2;
    else if (entry.kind !== "update") frames += entry.frames.length;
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
