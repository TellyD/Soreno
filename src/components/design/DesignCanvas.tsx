import { ContextMenu } from "@base-ui/react/context-menu";
import {
  Blocks,
  ChevronLeft,
  ChevronRight,
  Copy,
  LoaderCircle,
  Maximize,
  MousePointerClick,
  Presentation,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  designTargetFrames,
  type DesignFrame,
  type DesignTarget,
} from "../../domain/design";
import {
  designFramePick,
  type DesignFrameMode,
} from "../../domain/designFrameDocument";
import {
  DESIGN_ZOOM_STEP,
  designBringToFront,
  designEscapeTarget,
  designFitView,
  designMergeGesture,
  designPasteAt,
  designReadingOrder,
  designResize,
  designSnap,
  designWheelScale,
  designZoomAt,
  type DesignGuide,
  type DesignHandle,
  type DesignView,
} from "../../domain/designCanvas";
import {
  isImeComposing,
  isMacOS,
  isModalOpen,
  isTextFieldTarget,
} from "../../domain/keyboard";
import { useI18n } from "../../i18n";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuSurface } from "../ui/Menu";
import {
  isContextMenuKey,
  openContextMenuFromKeyboard,
} from "../agents/contextMenuKeyboard";
import { DesignCanvasFrame, RevealBatch } from "./DesignCanvasFrame";
import { DesignBlockTools, type EditFrameHtml } from "./DesignBlockTools";
import { DesignSelectionTools } from "./DesignSelectionTools";
import "./DesignCanvas.css";

const HANDLES: DesignHandle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
// Targeting stays on T and a frame double-click: block selection already targets blocks for the agent.
const frameModes = [
  ["blocks", Blocks, "B"],
  ["interact", MousePointerClick, "I"],
] as const;
// Screen pixels within which a moved or resized edge snaps.
const SNAP_DISTANCE = 6;
const NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const SLIDE_STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  PageDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  PageUp: -1,
};

type Marquee = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type Gesture = { pointerX: number; pointerY: number; moved: boolean } & (
  | { kind: "pan"; view: DesignView; background: boolean }
  | {
      kind: "select";
      x: number;
      y: number;
      additive: boolean;
      /** The only pointer driving the marquee, from press to release. */
      pointerId: number;
    }
  | {
      kind: "frame";
      handle: DesignHandle | null;
      /** The pressed frame first, then the rest of the selection moving with it. */
      starts: DesignFrame[];
      /** `starts` before the pressed frame was raised: the gesture commits only what differs. */
      before: DesignFrame[];
      raised: boolean;
      current: DesignFrame[];
      /** A plain click on a frame of a multiple selection selects it alone, unless it drags. */
      collapse: boolean;
    }
);

export type CopiedFrame = Pick<
  DesignFrame,
  "id" | "boardId" | "x" | "y" | "width" | "height"
>;

type DesignCanvasEditing = {
  readOnly?: false;
  target: DesignTarget;
  /** `restored`: a background block restore, which must not retarget a prompt restored elsewhere. */
  onTargetChange: (target: DesignTarget, restored?: boolean) => void;
  /** Geometry/z/title committed once per gesture (drag end, resize end, bring to front); a nudge also gives its offset. */
  onFrameChange: (
    frames: DesignFrame[],
    nudge?: { dx: number; dy: number },
  ) => void;
  onEditHtml: EditFrameHtml;
  onDuplicate: (frameId: string) => void;
  /** Copied frames, maybe of another board, each at the position it lands on this one. */
  onPasteFrames: (frames: readonly CopiedFrame[]) => void;
  /** Once per gesture, for every frame it deletes. */
  onDelete: (frameIds: readonly string[]) => void;
  /** `target`: clicks pick an element; `interact`: clicks drive the frame's UI; `canvas`: pan/drag/resize. */
  mode: DesignFrameMode;
  onModeChange: (mode: DesignFrameMode) => void;
  /** Zoom, fit and mode keys listen on the whole document while true: the board is on screen. */
  shortcuts?: boolean;
  /** Frames the agent is reworking after a targeted prompt. */
  busyFrameIds?: ReadonlySet<string>;
  /** One frame at a time over the whole window, stepped through in reading order. */
  presenting?: boolean;
  onPresentingChange?: (presenting: boolean) => void;
  /** Board controls appended to the zoom toolbar. */
  toolbarEnd?: ReactNode;
};

const boardTarget: DesignTarget = { kind: "board" };
const ignore = () => {};
// Views survive remounts (tab or board switches) for the app's lifetime.
const savedViews = new Map<string, DesignView>();
// Shared by every board: a copy pastes onto another one.
// shortcut: only ids are pasted, the backend copies the source's current HTML and size, so a source resized since the copy lands off-centre and a deleted one fails; send the copied snapshot if users hit it.
let copiedFrames: readonly CopiedFrame[] = [];

/** A read-only canvas only pans, zooms and presents: no selection, edit or targeting. */
export function DesignCanvas(
  props: {
    frames: readonly DesignFrame[];
    /** Remembers the pan and zoom under this key; without a saved view, frames are fitted. */
    viewKey: string;
    /** Shown centered when there is no frame yet. */
    empty?: ReactNode;
  } & (
    | DesignCanvasEditing
    | {
        readOnly: true;
        /** The preview is on screen; its presentation ends when it leaves. */
        visible: boolean;
      }
  ),
) {
  const { frames, empty, viewKey } = props;
  const editor = props.readOnly ? null : props;
  // A read-only canvas presents on its own.
  const [ownPresenting, setOwnPresenting] = useState(false);
  // The presented frame, apart from the selection: stepping through slides never changes the prompt target.
  const [slideTarget, setSlideTarget] = useState<DesignTarget | null>(null);
  const presenting = editor ? !!editor.presenting : ownPresenting;
  if (presenting && !slideTarget) setSlideTarget(editor?.target ?? boardTarget);
  if (!presenting && slideTarget && editor) setSlideTarget(null);
  const onPresentingChange = editor
    ? (editor.onPresentingChange ?? ignore)
    : setOwnPresenting;
  const canPresent = !editor || !!editor.onPresentingChange;
  const target = (presenting && slideTarget) || editor?.target || boardTarget;
  // A presentation never targets: a click would change the next prompt's target.
  const mode: DesignFrameMode =
    !editor || (presenting && editor.mode !== "interact")
      ? "canvas"
      : editor.mode;
  const onTargetChange =
    editor && !presenting ? editor.onTargetChange : setSlideTarget;
  const onFrameChange = editor?.onFrameChange ?? ignore;
  const onDuplicate = editor?.onDuplicate ?? ignore;
  const onPasteFrames = editor?.onPasteFrames ?? ignore;
  const onDelete = editor?.onDelete ?? ignore;
  const setMode = editor?.onModeChange ?? ignore;
  const { t } = useI18n();
  const hintId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<DesignView>(
    () => savedViews.get(viewKey) ?? { x: 0, y: 0, scale: 1 },
  );
  const [size, setSize] = useState({ width: 0, height: 0 });
  // A hidden panel stays mounted with its size: only `visible` releases the window's keys.
  if (ownPresenting && props.readOnly && !props.visible)
    setOwnPresenting(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  // The block frame being typed into keeps its document: an agent rewrite would unmount the draft.
  const [inlineFrame, setInlineFrame] = useState<DesignFrame | null>(null);
  if (mode !== "blocks" && inlineFrame) setInlineFrame(null);
  // The frames being moved, resized or nudged, until the gesture is committed.
  const [live, setLive] = useState<DesignFrame[] | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const nudged = useRef<{
    before: DesignFrame[];
    after: DesignFrame[];
  } | null>(null);
  // The frame a press already selected: the focus that follows must not select it again.
  const pressed = useRef<string | null>(null);
  const [guides, setGuides] = useState<DesignGuide[]>([]);
  const fitted = useRef(savedViews.has(viewKey));
  const iframes = useRef(new Map<string, HTMLIFrameElement>());
  const frameElements = useRef(new Map<string, HTMLElement>());
  const shown = frames.map((frame) => {
    const moved = live?.find((item) => item.id === frame.id);
    return moved ? { ...moved, html: frame.html, title: frame.title } : frame;
  });
  const selection = designTargetFrames(shown, target);
  const selected = selection.length === 1 ? selection[0] : undefined;
  const slides = presenting ? designReadingOrder(shown) : [];
  const slide = slides.findIndex((frame) => frame.id === selected?.id);

  useEffect(() => setLive(null), [frames]);
  // Frames arrive together when one edit changes several, such as a block moved between frames.
  const revealBatch = useMemo(() => new RevealBatch(), [frames]);
  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () =>
      setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A saved view means the first fit is done: an unfitted view is never kept.
  useEffect(() => {
    if (fitted.current) savedViews.set(viewKey, view);
  }, [view, viewKey]);

  // Fits once per key, when the first frames arrive; afterwards the user's view stays,
  // even through the empty frames of a reload.
  useLayoutEffect(() => {
    if (!frames.length && !savedViews.has(viewKey)) fitted.current = false;
    if (fitted.current || !frames.length || !size.width) return;
    fitted.current = true;
    fit(frames);
  }, [frames, size, viewKey]);

  // The first frame by default, and none left ends the presentation.
  useEffect(() => {
    if (!presenting || selected) return;
    if (slides.length)
      onTargetChange({ kind: "frame", frameIds: [slides[0].id] });
    else onPresentingChange(false);
  });
  // Leaving brings back the board view the presentation started from.
  useLayoutEffect(() => {
    if (!presenting) return;
    const board = view;
    const key = viewKey;
    return () => {
      setView(board);
      // Also on unmount while presenting, so the saved view is not the slide.
      if (fitted.current) savedViews.set(key, board);
    };
  }, [presenting]);
  // Escape can leave focus on another slide. Delete must act on the visible edit selection.
  const wasPresenting = useRef(false);
  useLayoutEffect(() => {
    const leaving = wasPresenting.current && !presenting;
    wasPresenting.current = presenting;
    if (!leaving || !editor) return;
    for (const [id, element] of frameElements.current) {
      if (!element.contains(document.activeElement)) continue;
      if (selection.some((frame) => frame.id === id)) return;
      const kept = selection[0] && frameElements.current.get(selection[0].id);
      (kept ?? viewport.current)?.focus({ preventScroll: true });
      return;
    }
  }, [presenting]);
  // Primitives, not `selected`: a live drag copy is a new object every render.
  const presented = presenting ? selected : undefined;
  useLayoutEffect(() => {
    if (presented && size.width)
      setView(designFitView([presented], size.width, size.height));
  }, [
    presented?.id,
    presented?.x,
    presented?.y,
    presented?.width,
    presented?.height,
    size.width,
    size.height,
  ]);

  // Non-passive: the WebView would scroll or zoom the whole page otherwise.
  useEffect(() => {
    const element = viewport.current!;
    let pinch = 1;
    const point = (clientX: number, clientY: number) => {
      const box = element.getBoundingClientRect();
      return [clientX - box.left, clientY - box.top] as const;
    };
    function wheel(event: WheelEvent) {
      event.preventDefault();
      // The marquee previewed is the one released: the view holds still under it.
      if (gesture.current?.kind === "select") return;
      const [px, py] = point(event.clientX, event.clientY);
      const unit = event.deltaMode === 1 ? 16 : 1;
      if (event.ctrlKey || event.metaKey) {
        setView((current) =>
          designZoomAt(
            current,
            designWheelScale(current.scale, event.deltaY * unit),
            px,
            py,
          ),
        );
        return;
      }
      // Shift+wheel scrolls sideways where the system does not already turn it into deltaX.
      const sideways = event.shiftKey && !event.deltaX;
      const dx = (sideways ? event.deltaY : event.deltaX) * unit;
      const dy = (sideways ? 0 : event.deltaY) * unit;
      setView((current) => ({
        ...current,
        x: current.x - dx,
        y: current.y - dy,
      }));
    }
    // WebKit reports trackpad pinches as gesture events, not as Ctrl+wheel.
    function webkitGesture(event: Event) {
      event.preventDefault();
      const { scale, clientX, clientY } = event as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      if (event.type === "gesturestart") pinch = 1;
      const ratio = scale / pinch;
      pinch = scale;
      // After `pinch`: a pinch resumed past the marquee zooms from where it is, not from a stale scale.
      if (gesture.current?.kind === "select") return;
      const [px, py] = point(clientX, clientY);
      setView((current) =>
        designZoomAt(current, current.scale * ratio, px, py),
      );
    }
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("gesturestart", webkitGesture);
    element.addEventListener("gesturechange", webkitGesture);
    return () => {
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("gesturestart", webkitGesture);
      element.removeEventListener("gesturechange", webkitGesture);
    };
  }, []);

  useEffect(() => {
    function key(event: globalThis.KeyboardEvent) {
      if (event.code !== "Space") return;
      if (event.type === "keyup") setSpaceHeld(false);
      else if (!isTextFieldTarget(event.target)) setSpaceHeld(true);
    }
    const release = () => setSpaceHeld(false);
    addEventListener("keydown", key);
    addEventListener("keyup", key);
    addEventListener("blur", release);
    return () => {
      removeEventListener("keydown", key);
      removeEventListener("keyup", key);
      removeEventListener("blur", release);
    };
  }, []);

  useEffect(() => {
    function listen(event: MessageEvent) {
      // Only a mounted frame's window is accepted, and its payload is checked: frames are agent-written.
      // shortcut: messages are not authenticated by a private MessagePort; add one if prototype scripts ever interfere with targeting.
      const frameId = [...iframes.current].find(
        ([, iframe]) => iframe.contentWindow === event.source,
      )?.[0];
      if (!frameId) return;
      const pick = designFramePick(event.data);
      if (pick?.type === "zoom") {
        const frame = iframes.current.get(frameId)!.getBoundingClientRect();
        const box = viewport.current!.getBoundingClientRect();
        setView((current) =>
          designZoomAt(
            current,
            designWheelScale(current.scale, pick.deltaY),
            frame.left - box.left + pick.x * current.scale,
            frame.top - box.top + pick.y * current.scale,
          ),
        );
        return;
      }
      if (pick?.type === "escape") {
        if (mode === "blocks") return;
        if (!editor || mode === "canvas") return;
        frameElements.current.get(frameId)?.focus({ preventScroll: true });
        if (mode === "interact" || presenting) setMode("canvas");
        else {
          if (target.kind !== "element") setMode("canvas");
          onTargetChange(designEscapeTarget(target));
        }
        return;
      }
      if (pick?.type !== "pick" || !editor || mode !== "target") return;
      // Out of the frame first: the keyboard shortcuts listen here. Before the pick, or focusing would select the frame back.
      frameElements.current.get(frameId)?.focus({ preventScroll: true });
      onTargetChange(
        pick.target
          ? { kind: "element", frameId, ...pick.target }
          : { kind: "frame", frameIds: [frameId] },
      );
    }
    addEventListener("message", listen);
    return () => removeEventListener("message", listen);
  });

  // Canvas, targeting and interaction share a prototype; block edits use a script-free copy.
  useEffect(() => {
    for (const iframe of iframes.current.values())
      iframe.contentWindow?.postMessage(
        { type: "soreno-frame-mode", mode },
        "*",
      );
  }, [mode]);

  // The picker outlines the targeted element in its frame; other frames forget theirs.
  const targetFrame =
    editor?.target.kind === "element" ? editor.target.frameId : null;
  useEffect(() => {
    for (const [id, iframe] of iframes.current)
      if (id !== targetFrame)
        iframe.contentWindow?.postMessage("soreno-frame-clear", "*");
  }, [targetFrame]);

  const isSelected = (frame: DesignFrame) =>
    selection.some(({ id }) => id === frame.id);

  function inMarquee(box: Marquee, frame: DesignFrame, additive: boolean) {
    return (
      (frame.x < box.left + box.width &&
        frame.x + frame.width > box.left &&
        frame.y < box.top + box.height &&
        frame.y + frame.height > box.top) ||
      (additive && isSelected(frame))
    );
  }

  /** Keeps a selection the frame is already part of. */
  function select(frame: DesignFrame) {
    if (!isSelected(frame))
      onTargetChange({ kind: "frame", frameIds: [frame.id] });
  }

  function toggle(frame: DesignFrame) {
    const ids = selection.map(({ id }) => id);
    const next = isSelected(frame)
      ? ids.filter((id) => id !== frame.id)
      : [...ids, frame.id];
    onTargetChange(
      next.length ? { kind: "frame", frameIds: next } : boardTarget,
    );
  }

  function showSlide(index: number) {
    const frame = slides[index];
    if (frame) onTargetChange({ kind: "frame", frameIds: [frame.id] });
  }

  function zoomTo(scale: number) {
    setView((current) =>
      designZoomAt(current, scale, size.width / 2, size.height / 2),
    );
  }

  /** Fits `targets` under the controls a narrow board lays over the viewport top, its scroll-padding-top. */
  function fit(targets: readonly DesignFrame[]) {
    if (!targets.length) return;
    const element = viewport.current!;
    // The fitted view is in unscrolled viewport coordinates: a leftover scroll would offset it.
    element.scrollLeft = 0;
    element.scrollTop = 0;
    const top = parseFloat(getComputedStyle(element).scrollPaddingTop) || 0;
    const next = designFitView(targets, size.width, size.height - top);
    setView({ ...next, y: next.y + top });
  }

  /** Runs the board shortcut of `event`, if any; selection and targeting keys need an editor. */
  function runShortcut(event: globalThis.KeyboardEvent) {
    if (
      gesture.current?.kind === "select" ||
      event.altKey ||
      isImeComposing(event) ||
      isTextFieldTarget(event.target) ||
      isModalOpen()
    )
      return;
    const command = event.ctrlKey || event.metaKey;
    // A Select takes letters, arrows and Escape for its typeahead and list.
    if (
      !command &&
      event.target instanceof Element &&
      event.target.closest('[role="combobox"], [role="listbox"]')
    )
      return;
    let action: (() => void) | null = null;
    const step = presenting && !command ? SLIDE_STEPS[event.key] : undefined;
    if (step) action = () => showSlide(slide + step);
    else if (presenting && event.key === "Escape")
      action = () =>
        mode === "canvas" ? onPresentingChange(false) : setMode("canvas");
    else if (command) {
      const key = event.key.toLowerCase();
      // Selected text, such as a reply in the thread, keeps the native copy.
      if (
        key === "c" &&
        mode !== "blocks" &&
        editor &&
        !presenting &&
        selection.length &&
        getSelection()?.isCollapsed !== false
      )
        action = () => {
          // Not the frames themselves: their HTML would outlive the board.
          copiedFrames = selection.map(
            ({ id, boardId, x, y, width, height }) => ({
              id,
              boardId,
              x,
              y,
              width,
              height,
            }),
          );
        };
      else if (
        key === "v" &&
        mode !== "blocks" &&
        editor &&
        !presenting &&
        !event.repeat &&
        copiedFrames.length
      )
        action = () => {
          // The paste is placed in this view: a first fit on the first frame to arrive would move it.
          // shortcut: kept even when every copy fails, so the board's first agent frame is not fitted; report paste success here if users hit it.
          fitted.current = true;
          savedViews.set(viewKey, view);
          onPasteFrames(
            designPasteAt(copiedFrames, view, size.width, size.height),
          );
        };
      // Shift is allowed: "+" needs it on most layouts.
      else if (
        event.key === "=" ||
        event.key === "+" ||
        event.code === "Equal" ||
        event.code === "NumpadAdd"
      )
        action = () => zoomTo(view.scale * DESIGN_ZOOM_STEP);
      else if (
        event.key === "-" ||
        event.code === "Minus" ||
        event.code === "NumpadSubtract"
      )
        action = () => zoomTo(view.scale / DESIGN_ZOOM_STEP);
    } else if (event.shiftKey) {
      // Physical digits: Shift+1 is "!" on QWERTY and "1" on AZERTY.
      if (event.code === "Digit1") action = () => fit(shown);
      else if (event.code === "Digit0") action = () => zoomTo(1);
      else if (event.code === "Digit2" && editor) action = () => fit(selection);
    } else if (
      // Held mode keys toggle once; zoom keys keep repeating.
      !event.repeat &&
      frames.length
    ) {
      const key = event.key.toLowerCase();
      if (key === "v" && editor && !presenting)
        action = () => setMode("canvas");
      else if (key === "b" && editor && !presenting)
        action = () => setMode(mode === "blocks" ? "canvas" : "blocks");
      else if (key === "t" && editor && !presenting)
        action = () => setMode(mode === "target" ? "canvas" : "target");
      else if (key === "i" && editor)
        action = () => setMode(mode === "interact" ? "canvas" : "interact");
      else if (key === "f" && canPresent)
        action = () => onPresentingChange(!presenting);
    }
    if (!action) return;
    event.preventDefault();
    action();
  }

  // shortcut: keys other than Escape typed while focus is inside a frame's iframe never reach this document listener; relay more through framePicker.ts if keyboard users hit it.
  // A presentation covers the window: its keys work wherever focus is.
  // shortcut: Tab can still reach the controls a read-only presentation covers (the session terminal, which keeps arrows and Escape); trap focus or make them inert if keyboard users hit it.
  const shortcuts = !!editor?.shortcuts || presenting;
  useEffect(() => {
    if (!shortcuts) return;
    document.addEventListener("keydown", runShortcut);
    return () => document.removeEventListener("keydown", runShortcut);
  });

  function boardPoint(event: PointerEvent) {
    const element = viewport.current!;
    const rect = element.getBoundingClientRect();
    // Tabbing to an off-screen frame scrolls the viewport under the world.
    return {
      x: (event.clientX - rect.left + element.scrollLeft - view.x) / view.scale,
      y: (event.clientY - rect.top + element.scrollTop - view.y) / view.scale,
    };
  }

  /** Another pointer than the marquee's: a pen's marquee is never taken over by a finger. */
  function foreign(event: PointerEvent) {
    const current = gesture.current;
    return current?.kind === "select" && current.pointerId !== event.pointerId;
  }

  function selectionBox(
    start: Extract<Gesture, { kind: "select" }>,
    event: PointerEvent,
  ): Marquee {
    const { x, y } = boardPoint(event);
    return {
      left: Math.min(start.x, x),
      top: Math.min(start.y, y),
      width: Math.abs(x - start.x),
      height: Math.abs(y - start.y),
    };
  }

  function startBackground(event: PointerEvent, background: boolean) {
    const start = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      moved: false,
    };
    if (
      background &&
      editor &&
      mode === "canvas" &&
      event.pointerType !== "touch"
    ) {
      gesture.current = {
        ...start,
        kind: "select",
        ...boardPoint(event),
        additive: event.shiftKey || (isMacOS ? event.metaKey : event.ctrlKey),
        pointerId: event.pointerId,
      };
      viewport.current!.focus({ preventScroll: true });
    } else gesture.current = { ...start, kind: "pan", view, background };
    viewport.current!.setPointerCapture(event.pointerId);
  }

  function frameDown(
    event: PointerEvent,
    frame: DesignFrame,
    handle: DesignHandle | null,
  ) {
    // Events of the context menu's portal bubble here through React.
    if (!event.currentTarget.contains(event.target as Node) || foreign(event))
      return;
    event.stopPropagation();
    if (event.button === 1 || spaceHeld || !editor || presenting)
      return startBackground(event, false);
    // The body belongs to the block editor, even while a switching document lets presses through.
    if (
      mode === "blocks" &&
      !(event.target as Element).closest(".design-canvas-frame-label")
    )
      return;
    pressed.current = frame.id;
    const additive =
      event.button === 0 &&
      (event.shiftKey || (isMacOS ? event.metaKey : event.ctrlKey));
    const member = isSelected(frame);
    if (additive) toggle(frame);
    // A press on the selection still confirms it: the prompt target may have moved elsewhere since.
    else
      onTargetChange(member ? target : { kind: "frame", frameIds: [frame.id] });
    if (event.button !== 0) return;
    // On the frame, not the viewport: a viewport capture retargets the dblclick away from the frame.
    // Captured moves and ups still bubble to the viewport's handlers.
    // Even a deselecting press: its release outside the canvas must still clear `pressed`.
    // shortcut: a modifier press on a resize handle unmounts the handle and loses this capture, so a release outside the canvas leaves `pressed` set until the next press; capture on the frame element if keyboard selection misses after it.
    event.currentTarget.setPointerCapture(event.pointerId);
    if (additive && member) return;
    const start = designBringToFront(shown, frame);
    const others =
      additive || member ? selection.filter(({ id }) => id !== frame.id) : [];
    const starts = [start, ...others];
    gesture.current = {
      kind: "frame",
      pointerX: event.clientX,
      pointerY: event.clientY,
      moved: false,
      handle,
      starts,
      before: [frame, ...others],
      raised: start.z !== frame.z,
      current: starts,
      collapse: !additive && others.length > 0,
    };
    setLive(starts);
  }

  function pointerMove(event: PointerEvent) {
    const current = gesture.current;
    if (!current || foreign(event)) return;
    const dx = event.clientX - current.pointerX;
    const dy = event.clientY - current.pointerY;
    if (!current.moved && Math.hypot(dx, dy) < 3) return;
    current.moved = true;
    if (current.kind === "select") {
      setMarquee(selectionBox(current, event));
      return;
    }
    if (current.kind === "pan") {
      setView({
        ...current.view,
        x: current.view.x + dx,
        y: current.view.y + dy,
      });
      return;
    }
    const { starts, handle } = current;
    const [start] = starts;
    const bx = dx / view.scale;
    const by = dy / view.scale;
    const moved = {
      ...start,
      ...(handle
        ? designResize(start, handle, bx, by)
        : { x: Math.round(start.x + bx), y: Math.round(start.y + by) }),
    };
    // Alt turns snapping off for as long as it is held.
    const snap = event.altKey
      ? { rect: moved, guides: [] }
      : designSnap(
          moved,
          frames.filter((frame) => !starts.some(({ id }) => id === frame.id)),
          SNAP_DISTANCE / view.scale,
          handle,
        );
    const rect = { ...moved, ...snap.rect };
    // The rest of the selection follows the pressed frame's snapped move.
    current.current = [
      rect,
      ...starts.slice(1).map((frame) => ({
        ...frame,
        x: frame.x + rect.x - start.x,
        y: frame.y + rect.y - start.y,
      })),
    ];
    setLive(current.current);
    setGuides(snap.guides);
  }

  function pointerUp(event: PointerEvent) {
    if (foreign(event)) return;
    const current = gesture.current;
    gesture.current = null;
    pressed.current = null;
    setGuides([]);
    if (current?.kind === "select") {
      setMarquee(null);
      if (event.type !== "pointerup" || presenting || mode !== "canvas") return;
      if (!current.moved) {
        if (!current.additive) onTargetChange(boardTarget);
        return;
      }
      const box = selectionBox(current, event);
      const frameIds = shown
        .filter((frame) => inMarquee(box, frame, current.additive))
        .map(({ id }) => id);
      // Adding nothing keeps the target: an element or deleted one would widen.
      // An additive box holds the whole selection, so only a longer list adds frames.
      if (current.additive && frameIds.length === selection.length) return;
      onTargetChange(
        frameIds.length ? { kind: "frame", frameIds } : boardTarget,
      );
      return;
    }
    if (current?.kind === "pan" && !current.moved && current.background)
      onTargetChange({ kind: "board" });
    if (current?.kind !== "frame") return;
    const [start] = current.starts;
    if (current.moved) commitGesture(current.before, current.current);
    else if (current.raised) commitGesture(current.before, [start]);
    if (!current.moved && current.collapse)
      onTargetChange({ kind: "frame", frameIds: [start.id] });
  }

  function keyDown(event: KeyboardEvent) {
    if (
      presenting ||
      !editor ||
      !event.currentTarget.contains(event.target as Node) ||
      isTextFieldTarget(event.target) ||
      isImeComposing(event.nativeEvent)
    )
      return;
    if (gesture.current?.kind === "select") {
      // Tab would focus and scroll to a frame under the marquee, then retarget after it.
      if (event.key === "Tab") event.preventDefault();
      if (event.key === "Escape") {
        event.preventDefault();
        gesture.current = null;
        setMarquee(null);
      }
      return;
    }
    if (mode === "blocks") return;
    if (event.key === "Escape") {
      if (target.kind === "board" && mode === "canvas") return;
      event.preventDefault();
      if (mode === "interact") {
        setMode("canvas");
        return;
      }
      if (target.kind !== "element") setMode("canvas");
      onTargetChange(designEscapeTarget(target));
      return;
    }
    const command = event.ctrlKey || event.metaKey;
    if (
      command &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "a" &&
      frames.length &&
      mode === "canvas"
    ) {
      event.preventDefault();
      // The focused single-frame control may disappear with the selection.
      viewport.current?.focus({ preventScroll: true });
      onTargetChange({ kind: "frame", frameIds: frames.map(({ id }) => id) });
      return;
    }
    if (!selection.length) return;
    if ((event.key === "Delete" || event.key === "Backspace") && !command) {
      event.preventDefault();
      onDelete(selection.map(({ id }) => id));
    } else if (command && !event.altKey && event.key.toLowerCase() === "d") {
      event.preventDefault();
      // shortcut: each frame duplicated is its own undo step; record one history entry for the batch if users find it tedious.
      for (const frame of selection) onDuplicate(frame.id);
    } else if (NUDGES[event.key] && !command && !event.altKey) {
      event.preventDefault();
      const [dx, dy] = NUDGES[event.key];
      const step = event.shiftKey ? 10 : 1;
      const pending = nudged.current;
      // Another selection's pending nudge is saved first, never used as this one's base.
      if (
        pending &&
        (pending.after.length !== selection.length ||
          pending.after.some(
            (frame, index) => frame.id !== selection[index].id,
          ))
      )
        commitNudge();
      const base = nudged.current ?? { before: selection, after: selection };
      const after = base.after.map((frame) => ({
        ...frame,
        x: frame.x + dx * step,
        y: frame.y + dy * step,
      }));
      nudged.current = { before: base.before, after };
      setLive(after);
    }
  }

  function commitNudge() {
    const pending = nudged.current;
    if (!pending) return;
    nudged.current = null;
    setLive(null);
    const merged = designMergeGesture(frames, pending.before, pending.after);
    const [before] = pending.before;
    const [after] = pending.after;
    // The offset, not the position: a nudge drawn later, behind a queued undo, moves from where the undo leaves the frames.
    if (merged.length)
      onFrameChange(merged, {
        dx: after.x - before.x,
        dy: after.y - before.y,
      });
  }

  /** Only what the gesture changed, on the latest frames: a concurrent update of the rest survives. */
  function commitGesture(before: DesignFrame[], after: DesignFrame[]) {
    // A null gesture leaves `frames` as is: the effect clearing `live` would never run.
    setLive(null);
    const merged = designMergeGesture(frames, before, after);
    if (merged.length) onFrameChange(merged);
  }

  let grid = 24 * view.scale;
  while (grid < 12) grid *= 2;
  const panning = gesture.current?.kind === "pan" && gesture.current.moved;
  const adding = gesture.current?.kind === "select" && gesture.current.additive;
  return (
    <div
      className={`design-canvas${presenting ? " is-presenting" : ""}`}
      // Space/arrows after a click would turn on Chromium's :focus-visible; only Tab shows the ring.
      onPointerDownCapture={(event) => {
        event.currentTarget.dataset.pointer = "";
      }}
      onKeyDown={(event) => {
        if (event.key === "Tab") delete event.currentTarget.dataset.pointer;
        keyDown(event);
        // A read-only preview sits beside a terminal: its keys stay within the canvas.
        if (!editor && !presenting) runShortcut(event.nativeEvent);
      }}
      onKeyUp={(event) => {
        if (NUDGES[event.key]) commitNudge();
      }}
      // The arrow's keyup lands elsewhere once focus leaves the canvas.
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null))
          return;
        commitNudge();
        // Leaving the window keeps focus here: returning must not show the ring.
        if (!document.hasFocus()) return;
        // Tabbing back in starts outside the canvas, where the Tab keydown is not seen.
        delete event.currentTarget.dataset.pointer;
      }}
    >
      <div
        ref={viewport}
        onPointerDownCapture={() => {
          // A frame press can replace the dimension input before its native blur.
          const active = document.activeElement;
          if (
            active instanceof HTMLInputElement &&
            active.closest(".design-canvas-selection")
          )
            active.blur();
        }}
        className={`design-canvas-viewport${spaceHeld ? " is-grabbing" : ""}${panning ? " is-panning" : ""}`}
        role="region"
        tabIndex={0}
        aria-label={t("design.canvas.label")}
        style={{
          backgroundSize: `${grid}px ${grid}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
        onPointerDown={(event) => {
          if (
            event.button === 2 ||
            !event.currentTarget.contains(event.target as Node) ||
            foreign(event)
          )
            return;
          startBackground(
            event,
            event.button === 0 && !spaceHeld && !presenting,
          );
        }}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
        onLostPointerCapture={(event) => {
          if (gesture.current?.kind === "select") pointerUp(event);
        }}
      >
        <div
          className="design-canvas-world"
          style={
            {
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
              "--design-scale": view.scale,
              "--design-inverse": 1 / view.scale,
            } as CSSProperties
          }
        >
          {shown.map((frame) => {
            const frameSelected = marquee
              ? inMarquee(marquee, frame, adding)
              : isSelected(frame);
            const busy = !!editor?.busyFrameIds?.has(frame.id);
            return (
              <ContextMenu.Root
                key={frame.id}
                disabled={!editor || presenting || mode === "blocks"}
                onOpenChange={(open, details) => {
                  // A touch long press opens the menu apart from the ignored pointerdown.
                  if (open && gesture.current?.kind === "select")
                    details.cancel();
                  else if (open) select(frame);
                }}
              >
                <ContextMenu.Trigger
                  ref={(element: HTMLDivElement | null) => {
                    if (element) frameElements.current.set(frame.id, element);
                    else frameElements.current.delete(frame.id);
                  }}
                  className={`design-canvas-frame${frameSelected ? " is-selected" : ""}${busy ? " is-busy" : ""}`}
                  style={{
                    left: frame.x,
                    top: frame.y,
                    width: frame.width,
                    height: frame.height,
                    zIndex: frame.z,
                  }}
                  role="group"
                  tabIndex={0}
                  aria-label={frame.title}
                  aria-describedby={hintId}
                  aria-busy={busy || undefined}
                  onPointerDown={(event) => frameDown(event, frame, null)}
                  onTouchStart={(event) => {
                    // Its long-press timer would outlive a quicker marquee and retarget after it.
                    if (gesture.current?.kind === "select")
                      event.preventBaseUIHandler();
                  }}
                  onDoubleClick={() =>
                    presenting || mode === "blocks" || setMode("target")
                  }
                  onFocus={() => {
                    // During a marquee, focus stays on the view: Escape or Delete must not act on this frame.
                    if (gesture.current?.kind === "select")
                      viewport.current?.focus({ preventScroll: true });
                    else if (pressed.current !== frame.id) select(frame);
                  }}
                  onKeyDown={(event) => {
                    if (isContextMenuKey(event))
                      openContextMenuFromKeyboard(event, event.currentTarget);
                  }}
                >
                  <div
                    className="design-canvas-frame-label"
                    title={frame.title}
                  >
                    {busy ? (
                      <LoaderCircle
                        size={12}
                        className="app-loading-spinner"
                        aria-hidden="true"
                      />
                    ) : null}
                    {frame.title}
                  </div>
                  <DesignCanvasFrame
                    frame={
                      inlineFrame?.id === frame.id
                        ? { ...frame, html: inlineFrame.html }
                        : frame
                    }
                    mode={mode}
                    editable={!!editor}
                    spaceHeld={spaceHeld}
                    iframes={iframes.current}
                    batch={revealBatch}
                  />
                  {frameSelected &&
                  mode !== "blocks" &&
                  selection.length === 1 &&
                  !presenting &&
                  !marquee
                    ? HANDLES.map((handle) => (
                        <span
                          key={handle}
                          className={`design-canvas-handle is-${handle}`}
                          aria-hidden="true"
                          onPointerDown={(event) =>
                            frameDown(event, frame, handle)
                          }
                        />
                      ))
                    : null}
                </ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Positioner
                    className="design-canvas-menu-positioner"
                    collisionPadding={8}
                  >
                    <ContextMenu.Popup
                      render={<MenuSurface className="design-canvas-menu" />}
                    >
                      <ContextMenu.Item
                        nativeButton
                        render={<MenuItem leading={<Copy />} />}
                        // The whole selection when the frame is part of it.
                        onClick={() => {
                          for (const item of frameSelected
                            ? selection
                            : [frame])
                            onDuplicate(item.id);
                        }}
                      >
                        {t("design.canvas.duplicate")}
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        nativeButton
                        render={<MenuItem danger leading={<Trash2 />} />}
                        onClick={() =>
                          onDelete(
                            (frameSelected ? selection : [frame]).map(
                              ({ id }) => id,
                            ),
                          )
                        }
                      >
                        {t("design.canvas.delete")}
                      </ContextMenu.Item>
                    </ContextMenu.Popup>
                  </ContextMenu.Positioner>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            );
          })}
          {marquee ? (
            <span
              className="design-canvas-marquee"
              aria-hidden="true"
              style={marquee}
            />
          ) : null}
          {guides.map((guide) => (
            <span
              key={`${guide.axis}${guide.position}`}
              className={`design-canvas-guide is-${guide.axis}`}
              aria-hidden="true"
              style={
                guide.axis === "x"
                  ? {
                      left: guide.position,
                      top: guide.start,
                      height: guide.end - guide.start,
                    }
                  : {
                      top: guide.position,
                      left: guide.start,
                      width: guide.end - guide.start,
                    }
              }
            />
          ))}
        </div>
      </div>
      <span id={hintId} hidden>
        {t(
          mode === "blocks"
            ? "design.canvas.blockHint"
            : "design.canvas.frameHint",
        )}
      </span>
      {frames.length ? null : (
        <div className="design-canvas-empty">{empty}</div>
      )}
      {editor && mode === "blocks" ? (
        <DesignBlockTools
          frames={frames}
          iframes={iframes.current}
          active={!!editor.shortcuts}
          selectedId={selected?.id}
          onSelect={(id, block, restored) =>
            editor.onTargetChange(
              block
                ? { kind: "element", frameId: id, ...block }
                : { kind: "frame", frameIds: [id] },
              restored,
            )
          }
          focusCanvas={() => {
            const element = viewport.current;
            if (element?.parentElement)
              element.parentElement.dataset.pointer = "";
            element?.focus({ preventScroll: true });
          }}
          onInlineEdit={setInlineFrame}
          onEdit={editor.onEditHtml}
          onExit={() => setMode("canvas")}
          scale={view.scale}
        />
      ) : null}
      {editor && !presenting && mode === "canvas" && selection.length > 0 ? (
        <DesignSelectionTools
          selection={selection}
          onChange={onFrameChange}
          focusCanvas={() => viewport.current?.focus({ preventScroll: true })}
        />
      ) : null}
      <div
        className="design-canvas-toolbar"
        role="toolbar"
        aria-label={t("design.canvas.controls")}
      >
        {presenting ? (
          <>
            <IconButton
              size="small"
              aria-label={t("design.canvas.previousFrame")}
              title={t("design.canvas.previousFrame")}
              disabled={slide <= 0}
              onClick={() => showSlide(slide - 1)}
            >
              <ChevronLeft />
            </IconButton>
            <span
              className="design-canvas-toolbar-position"
              role="status"
              title={selected?.title}
            >
              {t("design.canvas.framePosition", {
                current: slide + 1,
                total: slides.length,
              })}
            </span>
            <IconButton
              size="small"
              aria-label={t("design.canvas.nextFrame")}
              title={t("design.canvas.nextFrame")}
              disabled={slide >= slides.length - 1}
              onClick={() => showSlide(slide + 1)}
            >
              <ChevronRight />
            </IconButton>
            <span
              className="design-canvas-toolbar-separator"
              aria-hidden="true"
            />
            <IconButton
              size="small"
              aria-label={t("design.canvas.stopPresenting")}
              title={t("design.canvas.stopPresenting")}
              onClick={() => onPresentingChange(false)}
            >
              <X />
            </IconButton>
          </>
        ) : (
          <>
            {editor ? (
              <>
                {frameModes.map(([tool, Icon, shortcut]) => {
                  const label = t(`design.canvas.${tool}`);
                  return (
                    <IconButton
                      key={tool}
                      size="small"
                      aria-label={label}
                      aria-keyshortcuts={shortcut}
                      title={`${label} (${shortcut})`}
                      aria-pressed={mode === tool}
                      selected={mode === tool}
                      disabled={!frames.length}
                      onClick={() => setMode(mode === tool ? "canvas" : tool)}
                    >
                      <Icon />
                    </IconButton>
                  );
                })}
                <span
                  className="design-canvas-toolbar-separator"
                  aria-hidden="true"
                />
              </>
            ) : null}
            <IconButton
              size="small"
              aria-label={t("design.canvas.zoomOut")}
              title={t("design.canvas.zoomOut")}
              onClick={() => zoomTo(view.scale / DESIGN_ZOOM_STEP)}
            >
              <ZoomOut />
            </IconButton>
            <Button
              size="small"
              aria-label={t("design.canvas.zoomReset")}
              title={t("design.canvas.zoomReset")}
              onClick={() => zoomTo(1)}
            >
              {t("design.canvas.zoomLevel", {
                percent: Math.round(view.scale * 100),
              })}
            </Button>
            <IconButton
              size="small"
              aria-label={t("design.canvas.zoomIn")}
              title={t("design.canvas.zoomIn")}
              onClick={() => zoomTo(view.scale * DESIGN_ZOOM_STEP)}
            >
              <ZoomIn />
            </IconButton>
            <span
              className="design-canvas-toolbar-separator"
              aria-hidden="true"
            />
            <IconButton
              size="small"
              aria-label={t("design.canvas.fit")}
              title={t("design.canvas.fit")}
              disabled={!frames.length}
              onClick={() => fit(shown)}
            >
              <Maximize />
            </IconButton>
            {canPresent ? (
              <IconButton
                size="small"
                aria-label={t("design.canvas.present")}
                title={t("design.canvas.present")}
                disabled={!frames.length}
                onClick={() => onPresentingChange(true)}
              >
                <Presentation />
              </IconButton>
            ) : null}
            {editor?.toolbarEnd ? (
              <>
                <span
                  className="design-canvas-toolbar-separator"
                  aria-hidden="true"
                />
                {editor.toolbarEnd}
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
