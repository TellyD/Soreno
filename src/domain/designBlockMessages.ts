/** Messages between a frame's block editor (frameBlocks.ts) and DesignBlockTools, over a private MessagePort. */
import type { DesignPasteSource } from "./designHistory";

export type DesignBlock = { html: string; fonts: string[] };
export type DesignBlockSelection = {
  parent: boolean;
  text: boolean;
  before: boolean;
  after: boolean;
};
/** The dragged block's box, relative to the pointer. `free`: moved by offset rather than reordered. */
export type DesignDragPreview = {
  left: number;
  top: number;
  width: number;
  height: number;
  free: boolean;
};
/** Scroll offsets by element path from the body; a null path is the page. */
export type DesignScrollPosition = [
  path: number[] | null,
  x: number,
  y: number,
][];
/** A saved document and where to resume in it once reloaded. */
export type DesignBlockRestore = {
  html: string;
  scroll: DesignScrollPosition;
  path: number[] | null;
  move?: number;
};

export type DesignBlockReport =
  | {
      type: "select";
      selection: DesignBlockSelection | null;
      restored?: boolean;
    }
  | { type: "copy"; block: DesignBlock }
  | { type: "exit" | "cancel" | "focus" | "edit" | "ready" }
  | { type: "draft"; text: string }
  /** A text edit ended unsaved; `text` if it was changed but can't be applied. */
  | { type: "done"; text?: string }
  | { type: "start"; preview: DesignDragPreview }
  | {
      type: "transfer";
      serial: number;
      block: DesignBlock;
      without: string;
      scroll: DesignScrollPosition;
    }
  | { type: "drag" | "drop"; x: number; y: number }
  | ({
      type: "change";
      source?: DesignPasteSource;
      text?: string;
    } & DesignBlockRestore);

/** Commands on the selected block. */
export type DesignBlockAction =
  "parent" | "text" | "copy" | "delete" | "duplicate" | "before" | "after";

/** A dragged pointer over a frame, in its coordinates. */
type DesignBlockPointer = {
  serial: number;
  x: number;
  y: number;
  preview: DesignDragPreview;
};

export type DesignBlockCommand =
  | {
      type: "init";
      html: string;
      path: number[] | null;
      /** Set when the frame resumes a saved document: restores its scroll and selection. */
      scroll?: DesignScrollPosition;
      reveal: boolean;
    }
  | { type: "clear" | "end" | "hide" }
  | { type: "transfer"; serial: number }
  | ({ type: "drag"; local: boolean } & DesignBlockPointer)
  | ({ type: "drop"; local: true } & DesignBlockPointer)
  | ({ type: "drop"; local: false; block: DesignBlock } & DesignBlockPointer)
  | { type: "paste"; boardId: string; block: DesignBlock }
  | { type: DesignBlockAction };
