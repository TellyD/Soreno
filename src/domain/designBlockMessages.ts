/** Messages between a frame's block editor (frameBlocks.ts) and DesignBlockTools, over a private MessagePort. */
import type { DesignPasteSource } from "./designHistory";

export type DesignBlock = { html: string; fonts: string[] };

/** CSS longhands the inspector reads and edits on the selected block. */
export type DesignStyleProperty =
  | "display"
  | "flex-direction"
  | "flex-wrap"
  | "justify-content"
  | "align-items"
  | "align-content"
  | "row-gap"
  | "column-gap"
  | "grid-template-columns"
  | "grid-template-rows"
  | "grid-auto-flow"
  | "justify-items"
  | "align-self"
  | "justify-self"
  | "flex-grow"
  | "flex-shrink"
  | "flex-basis"
  | "order"
  | "grid-column"
  | "grid-row"
  | "width"
  | "height"
  | "min-width"
  | "max-width"
  | "min-height"
  | "max-height"
  | "box-sizing"
  | "overflow"
  | "margin-top"
  | "margin-right"
  | "margin-bottom"
  | "margin-left"
  | "padding-top"
  | "padding-right"
  | "padding-bottom"
  | "padding-left"
  | "position"
  | "top"
  | "right"
  | "bottom"
  | "left"
  | "z-index"
  | "transform"
  | "font-family"
  | "font-size"
  | "font-weight"
  | "font-style"
  | "line-height"
  | "letter-spacing"
  | "text-align"
  | "text-transform"
  | "text-decoration-line"
  | "color"
  | "background-color"
  | "opacity"
  | "border-top-width"
  | "border-right-width"
  | "border-bottom-width"
  | "border-left-width"
  | "border-top-style"
  | "border-right-style"
  | "border-bottom-style"
  | "border-left-style"
  | "border-top-color"
  | "border-right-color"
  | "border-bottom-color"
  | "border-left-color"
  | "border-top-left-radius"
  | "border-top-right-radius"
  | "border-bottom-right-radius"
  | "border-bottom-left-radius";

/** Inline declarations to set on the selected block; "" removes one, falling back to the stylesheet. */
export type DesignStyleChanges = Partial<Record<DesignStyleProperty, string>>;

export type DesignBlockStyle = {
  /** The tag with its id or first class, e.g. "section.hero". */
  label: string;
  computed: Record<DesignStyleProperty, string>;
  /** Declared on the block itself; the rest comes from the stylesheet. */
  inline: DesignStyleChanges;
  /** The parent's layout: flex and grid children get their own options. */
  parent: { display: string; flexDirection: string };
  /** Families the document declares with @font-face or renders. */
  fonts: string[];
  /** The document's most rendered colors, most frequent first. */
  colors: string[];
};

export type DesignBlockSelection = {
  parent: boolean;
  text: boolean;
  before: boolean;
  after: boolean;
  style: DesignBlockStyle;
  /** The block as the agent's prompt targets it. */
  target: { selector: string; outerHTML: string };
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
  /** A style commit that saved nothing: no reload follows. */
  | { type: "unchanged" }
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
      /** A style commit: the document keeps its structure, so `path` also holds before it. */
      restyled?: true;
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
  /** Drops the styles previewed since the last commit. */
  | { type: "clear" | "end" | "hide" | "revert" }
  /** The canvas zoom, so the selection chrome keeps its screen size. */
  | { type: "zoom"; scale: number }
  /** `commit: false` previews on the rendered block only; `true` also saves into the document. */
  | { type: "style"; changes: DesignStyleChanges; commit: boolean }
  | { type: "transfer"; serial: number }
  | ({ type: "drag"; local: boolean } & DesignBlockPointer)
  | ({ type: "drop"; local: true } & DesignBlockPointer)
  | ({ type: "drop"; local: false; block: DesignBlock } & DesignBlockPointer)
  | { type: "paste"; boardId: string; block: DesignBlock }
  | { type: DesignBlockAction };
