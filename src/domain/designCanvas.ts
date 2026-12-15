import type { DesignFrame, DesignTarget } from "./design";

/** Screen = board × scale + (x, y), in the canvas's pixels. */
export type DesignView = { x: number; y: number; scale: number };
type DesignRect = Pick<DesignFrame, "x" | "y" | "width" | "height">;
/** Edges a resize handle moves: n, s, e, w or a corner such as "se". */
export type DesignHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const DESIGN_FRAME_MIN = 120;
// design_update_frames refuses larger frames.
const DESIGN_FRAME_MAX = 4096;
const DESIGN_ZOOM_MIN = 0.05;
export const DESIGN_ZOOM_MAX = 4;
export const DESIGN_ZOOM_STEP = 1.25;

const clampScale = (scale: number) =>
  Math.min(DESIGN_ZOOM_MAX, Math.max(DESIGN_ZOOM_MIN, scale));

export const designFrameSize = (value: number) =>
  Math.round(Math.min(DESIGN_FRAME_MAX, Math.max(DESIGN_FRAME_MIN, value)));

/** `view` zoomed to `scale`, the canvas point (`px`, `py`) staying over the same board point. */
export function designZoomAt(
  view: DesignView,
  scale: number,
  px: number,
  py: number,
): DesignView {
  const next = clampScale(scale);
  const ratio = next / view.scale;
  return {
    x: px - (px - view.x) * ratio,
    y: py - (py - view.y) * ratio,
    scale: next,
  };
}

/** The scale after a Ctrl+wheel or a trackpad pinch of `deltaY`. */
export const designWheelScale = (scale: number, deltaY: number) =>
  scale * Math.exp(-deltaY / 300);

function designBounds(frames: readonly DesignRect[]) {
  return {
    left: Math.min(...frames.map((frame) => frame.x)),
    top: Math.min(...frames.map((frame) => frame.y)),
    right: Math.max(...frames.map((frame) => frame.x + frame.width)),
    bottom: Math.max(...frames.map((frame) => frame.y + frame.height)),
  };
}

/** `frames` moved together so their bounds are centered in a `width` × `height` canvas showing `view`. */
export function designPasteAt<T extends DesignRect>(
  frames: readonly T[],
  view: DesignView,
  width: number,
  height: number,
): T[] {
  if (!frames.length) return [];
  const { left, top, right, bottom } = designBounds(frames);
  const dx = Math.round((width / 2 - view.x) / view.scale - (left + right) / 2);
  const dy = Math.round(
    (height / 2 - view.y) / view.scale - (top + bottom) / 2,
  );
  return frames.map((frame) => ({
    ...frame,
    x: frame.x + dx,
    y: frame.y + dy,
  }));
}

/** The view showing every frame in a `width` × `height` canvas, never above 100% nor below `minScale`. */
export function designFitView(
  frames: readonly DesignRect[],
  width: number,
  height: number,
  padding = 48,
  minScale = DESIGN_ZOOM_MIN,
): DesignView {
  if (!frames.length) return { x: width / 2, y: height / 2, scale: 1 };
  const { left, top, right, bottom } = designBounds(frames);
  const scale = Math.min(
    DESIGN_ZOOM_MAX,
    Math.max(
      minScale,
      Math.min(
        1,
        Math.max(1, width - 2 * padding) / (right - left),
        Math.max(1, height - 2 * padding) / (bottom - top),
      ),
    ),
  );
  return {
    x: (width - (right - left) * scale) / 2 - left * scale,
    y: (height - (bottom - top) * scale) / 2 - top * scale,
    scale,
  };
}

/** `rect` with the edges of `handle` dragged by (`dx`, `dy`) board units, within the frame size bounds. */
export function designResize(
  rect: DesignRect,
  handle: DesignHandle,
  dx: number,
  dy: number,
): DesignRect {
  let { x, y, width, height } = rect;
  if (handle.includes("e")) width = designFrameSize(width + dx);
  if (handle.includes("s")) height = designFrameSize(height + dy);
  // The opposite edge stays put.
  if (handle.includes("w")) {
    width = designFrameSize(rect.width - dx);
    x = rect.x + rect.width - width;
  }
  if (handle.includes("n")) {
    height = designFrameSize(rect.height - dy);
    y = rect.y + rect.height - height;
  }
  return { x: Math.round(x), y: Math.round(y), width, height };
}

/** An alignment line: axis "x" is vertical at x = `position`, from `start` to `end` along y; "y" the reverse. */
export type DesignGuide = {
  axis: "x" | "y";
  position: number;
  start: number;
  end: number;
};

const thirds = (start: number, size: number) => [
  start,
  start + size / 2,
  start + size,
];

/** The anchors that snap on one axis: all three for a move, only the dragged edges for a resize. */
function snapAnchors(
  start: number,
  size: number,
  handle: DesignHandle | null,
  low: string,
  high: string,
) {
  if (!handle) return thirds(start, size);
  return [
    ...(handle.includes(low) ? [start] : []),
    ...(handle.includes(high) ? [start + size] : []),
  ];
}

function closestSnap(
  anchors: readonly number[],
  targets: readonly number[],
  threshold: number,
) {
  let best: number | null = null;
  for (const anchor of anchors)
    for (const target of targets) {
      const delta = target - anchor;
      if (
        Math.abs(delta) <= threshold &&
        (best === null || Math.abs(delta) < Math.abs(best))
      )
        best = delta;
    }
  return best;
}

/**
 * `rect`, moved (`handle` null) or resized by `handle`, snapped within `threshold` board units to the
 * left/centre/right and top/middle/bottom of `others`, with the guides of the alignments it reaches.
 */
export function designSnap(
  rect: DesignRect,
  others: readonly DesignRect[],
  threshold: number,
  handle: DesignHandle | null,
): { rect: DesignRect; guides: DesignGuide[] } {
  const dx = closestSnap(
    snapAnchors(rect.x, rect.width, handle, "w", "e"),
    others.flatMap((other) => thirds(other.x, other.width)),
    threshold,
  );
  const dy = closestSnap(
    snapAnchors(rect.y, rect.height, handle, "n", "s"),
    others.flatMap((other) => thirds(other.y, other.height)),
    threshold,
  );
  // Through designResize: the size bounds win over a snap, the opposite edge stays put.
  const snapped = handle
    ? designResize(rect, handle, dx ?? 0, dy ?? 0)
    : { ...rect, x: rect.x + (dx ?? 0), y: rect.y + (dy ?? 0) };
  const guides: DesignGuide[] = [];
  for (const axis of ["x", "y"] as const) {
    if ((axis === "x" ? dx : dy) === null) continue;
    const [at, size, across, length, low, high] =
      axis === "x"
        ? (["x", "width", "y", "height", "w", "e"] as const)
        : (["y", "height", "x", "width", "n", "s"] as const);
    for (const position of snapAnchors(
      snapped[at],
      snapped[size],
      handle,
      low,
      high,
    )) {
      // Half a unit: resizing rounds an edge snapped to a centre.
      const matched = others.filter((other) =>
        thirds(other[at], other[size]).some(
          (anchor) => Math.abs(anchor - position) <= 0.5,
        ),
      );
      if (!matched.length) continue;
      const spans = [snapped, ...matched];
      guides.push({
        axis,
        position,
        start: Math.min(...spans.map((span) => span[across])),
        end: Math.max(...spans.map((span) => span[across] + span[length])),
      });
    }
  }
  return { rect: snapped, guides };
}

/** The target Escape leaves for: element → its frame → the board. */
export function designEscapeTarget(target: DesignTarget): DesignTarget {
  return target.kind === "element"
    ? { kind: "frame", frameIds: [target.frameId] }
    : { kind: "board" };
}

/** `frame` raised above every other frame, unchanged when already on top. */
export function designBringToFront(
  frames: readonly DesignFrame[],
  frame: DesignFrame,
): DesignFrame {
  const top = Math.max(
    ...frames.filter((other) => other.id !== frame.id).map(({ z }) => z),
  );
  return frame.z > top ? frame : { ...frame, z: top + 1 };
}

/** The fields a canvas gesture changes. */
export const GESTURE_FIELDS = ["x", "y", "width", "height", "z"] as const;

/** `after`'s changes from `before` (same ids, same order) applied to the `latest` version of each frame; frames gone from `latest` are dropped. */
export function designMergeGesture(
  latest: readonly DesignFrame[],
  before: readonly DesignFrame[],
  after: readonly DesignFrame[],
): DesignFrame[] {
  return after.flatMap((frame, index) => {
    const current = latest.find(({ id }) => id === frame.id);
    if (!current) return [];
    const merged = { ...current };
    for (const field of GESTURE_FIELDS)
      if (frame[field] !== before[index][field]) merged[field] = frame[field];
    return [merged];
  });
}

function designReadingRows<T extends DesignRect>(frames: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (const frame of [...frames].sort((a, b) => a.y - b.y)) {
    const row = rows[rows.length - 1];
    if (row && frame.y < row[0].y + row[0].height / 2) row.push(frame);
    else rows.push([frame]);
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x));
}

/** `frames` row by row, top to bottom then left to right; a frame starting above a row's first frame's middle joins that row. */
export function designReadingOrder<T extends DesignRect>(
  frames: readonly T[],
): T[] {
  return designReadingRows(frames).flat();
}

// FRAME_GAP in design.rs, the gap the agent's frames are placed with.
const DESIGN_FRAME_GAP = 80;

type DesignArrangement =
  | "left"
  | "centerX"
  | "right"
  | "top"
  | "centerY"
  | "bottom"
  | "row"
  | "column";

function designLine<T extends DesignRect>(
  ordered: readonly T[],
  direction: "row" | "column",
): T[] {
  const row = direction === "row";
  let x = row ? ordered[0].x : Math.min(...ordered.map((frame) => frame.x));
  let y = row ? Math.min(...ordered.map((frame) => frame.y)) : ordered[0].y;
  return ordered.flatMap((frame) => {
    const moved = frame.x === x && frame.y === y ? [] : [{ ...frame, x, y }];
    if (row) x += frame.width + DESIGN_FRAME_GAP;
    else y += frame.height + DESIGN_FRAME_GAP;
    return moved;
  });
}

/** Only moved frames, relative to the selection's bounds. */
export function designArrange<T extends DesignRect>(
  frames: readonly T[],
  arrangement: DesignArrangement,
): T[] {
  if (frames.length < 2) return [];
  if (arrangement === "row" || arrangement === "column") {
    const ordered = [...frames].sort((a, b) =>
      arrangement === "row" ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x,
    );
    return designLine(ordered, arrangement);
  }
  const { left, top, right, bottom } = designBounds(frames);
  return frames.flatMap((frame) => {
    let { x, y } = frame;
    switch (arrangement) {
      case "left":
        x = left;
        break;
      case "centerX":
        x = (left + right - frame.width) / 2;
        break;
      case "right":
        x = right - frame.width;
        break;
      case "top":
        y = top;
        break;
      case "centerY":
        y = (top + bottom - frame.height) / 2;
        break;
      case "bottom":
        y = bottom - frame.height;
        break;
    }
    return x === frame.x && y === frame.y ? [] : [{ ...frame, x, y }];
  });
}

// shortcut: after alignment any frame of a row can become its reference, so a next-row frame starting within half of a taller, lower frame's height joins the row on the next read; break y ties by height if users hit it.
/** The frames a tidy-up moves, at their new place: each row keeps its order, starts at its leftmost frame and top, one gap apart. */
export function designTidy<T extends DesignRect>(frames: readonly T[]): T[] {
  return designReadingRows(frames).flatMap((row) => designLine(row, "row"));
}
