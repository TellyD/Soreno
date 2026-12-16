import {
  ArrowDown,
  ArrowUp,
  Check,
  ClipboardPaste,
  Copy,
  CopyPlus,
  CornerLeftUp,
  TextCursorInput,
  Trash2,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { writeClipboardText } from "../../data/clipboard";
import type { DesignFrame } from "../../domain/design";
import type {
  DesignHtmlChange,
  DesignPasteSource,
} from "../../domain/designHistory";
import {
  isImeComposing,
  isModalOpen,
  isTextFieldTarget,
} from "../../domain/keyboard";
import { useI18n } from "../../i18n";
import { notifyError } from "../../notifications";
import { IconButton } from "../ui/IconButton";

export type EditFrameHtml = (
  changes: readonly DesignHtmlChange[],
  source?: DesignPasteSource,
  /** Reports a refused write instead of the error notification; never sent to the backend. */
  failed?: (message: string) => void,
) => void;

type Block = { html: string; fonts: string[] };
type Connection = { port: MessagePort; token: string; frame: DesignFrame };
type Selection = {
  parent: boolean;
  text: boolean;
  before: boolean;
  after: boolean;
};
type DragPreview = {
  left: number;
  top: number;
  width: number;
  height: number;
  free: boolean;
};
type ScrollPosition = [path: number[] | null, x: number, y: number][];
type Restore = {
  html: string;
  scroll: ScrollPosition;
  path: number[] | null;
  move?: number;
};
type Report =
  | { type: "select"; selection: Selection | null; restored?: true }
  | { type: "copy"; block: Block }
  | { type: "exit" | "cancel" | "focus" | "edit" | "ready" }
  | { type: "draft"; text: string }
  /** A text edit ended unsaved; `text` if it was changed but can't be applied. */
  | { type: "done"; text?: string }
  | { type: "start"; preview: DragPreview }
  | {
      type: "transfer";
      serial: number;
      block: Block;
      without: string;
      scroll: ScrollPosition;
    }
  | { type: "drag" | "drop"; x: number; y: number }
  | ({ type: "change"; source?: DesignPasteSource; text?: string } & Restore);

// A block snapshot survives switching boards, independently of the system clipboard.
let clipboard: { boardId: string; block: Block } | undefined;
let unsaved = 0;

export function DesignBlockTools({
  frames,
  iframes,
  active,
  selectedId,
  onSelect,
  focusCanvas,
  onInlineEdit,
  onEdit,
  onExit,
}: {
  frames: readonly DesignFrame[];
  iframes: Map<string, HTMLIFrameElement>;
  active: boolean;
  selectedId?: string;
  /** Targets the frame, without moving focus: a restore or save must not take it from the prompt. */
  onSelect: (id: string) => void;
  focusCanvas: () => void;
  /** The frame as its inline text edit started, or null once it ends: its document must stay mounted meanwhile. */
  onInlineEdit: (frame: DesignFrame | null) => void;
  onEdit: EditFrameHtml;
  onExit: () => void;
}) {
  const { t } = useI18n();
  const ports = useRef(new Map<string, Connection>()).current;
  const [picked, setPicked] = useState<{
    id: string;
    selection: Selection;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  // Connections whose document acknowledged its init and restore: commands sent earlier would be dropped.
  const [ready, setReady] = useState<ReadonlySet<Connection>>(() => new Set());
  // The frame being typed into and its typed text, if changed: kept outside React so nothing renders per key.
  const inline = useRef<{ id: string; text?: string } | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const restore = useRef(new Map<string, Restore>()).current;
  const drag = useRef<{
    source: Connection;
    preview: DragPreview;
    over?: Connection;
    drop?: { x: number; y: number };
    without?: Restore;
    serial: number;
  } | null>(null);
  const serial = useRef(0);
  const selection = picked?.id === selectedId ? picked?.selection : null;
  const connected = selectedId ? ports.get(selectedId) : undefined;
  const live = connected && ready.has(connected) ? connected : undefined;

  function unready(connection: Connection) {
    setReady((current) => {
      if (!current.has(connection)) return current;
      const next = new Set(current);
      next.delete(connection);
      return next;
    });
  }

  // Unsaved typed text stays reachable after its frame, the mode or the board went away; never copied without asking.
  function offerText(text: string, message: string) {
    notifyError(message, {
      key: `design-text:${++unsaved}`,
      keep: true,
      action: {
        label: t("design.blocks.copyText"),
        onAction: () =>
          void writeClipboardText(text).catch(() =>
            offerText(text, t("design.blocks.copyFailed")),
          ),
      },
    });
  }

  function cancelDrag() {
    drag.current?.over?.port.postMessage({ type: "hide" });
    drag.current?.source.port.postMessage({ type: "end" });
    drag.current = null;
  }

  function endInline(id: string) {
    if (inline.current?.id !== id) return;
    inline.current = null;
    onInlineEdit(null);
  }

  /** The document being typed into went away before its edit ended. */
  function loseInline(id: string) {
    const text = inline.current?.id === id ? inline.current.text : undefined;
    endInline(id);
    if (text !== undefined) offerText(text, t("design.blocks.lost"));
  }

  function receive(connection: Connection, data: Report) {
    const { frame, token } = connection;
    const { id, boardId } = frame;
    const iframe = iframes.get(id);
    if (
      !iframe ||
      iframe.dataset.blockToken !== token ||
      ports.get(id) !== connection
    )
      return;
    // Only an explicit end: focus, selection or drag reports may arrive mid-typing.
    if (
      data.type === "done" ||
      (data.type === "change" && data.text !== undefined)
    )
      endInline(id);
    switch (data.type) {
      case "ready":
        setReady((current) => new Set(current).add(connection));
        break;
      case "draft":
        if (inline.current?.id === id) inline.current.text = data.text;
        break;
      case "select":
        // The user may have moved on before the frame loaded: a restore never retargets.
        if (data.restored) {
          if (id === selectedId)
            setPicked(
              data.selection ? { id, selection: data.selection } : null,
            );
          break;
        }
        cancelDrag();
        setPicked(data.selection ? { id, selection: data.selection } : null);
        setCopied(false);
        onSelect(id);
        break;
      case "copy":
        clipboard = { boardId, block: data.block };
        setCopied(true);
        break;
      case "exit":
        onExit();
        break;
      case "focus":
        focusCanvas();
        break;
      case "edit":
        inline.current = { id };
        onInlineEdit(frame);
        break;
      case "done":
        if (data.text !== undefined)
          offerText(data.text, t("design.blocks.unmatched"));
        break;
      case "cancel":
        cancelDrag();
        break;
      case "start":
        cancelDrag();
        drag.current = {
          source: connection,
          preview: data.preview,
          serial: ++serial.current,
        };
        break;
      case "transfer": {
        const move = drag.current;
        if (
          move?.serial !== data.serial ||
          move.source !== connection ||
          !move.drop
        )
          return;
        move.without = { html: data.without, scroll: data.scroll, path: null };
        move.over?.port.postMessage({
          type: "drop",
          preview: move.preview,
          serial: move.serial,
          ...move.drop,
          block: data.block,
        });
        break;
      }
      case "drag":
      case "drop": {
        const move = drag.current;
        if (!move || move.drop) return;
        // Some WebViews deliver the release in the destination despite pointer capture.
        const rect = iframe.getBoundingClientRect();
        const x = rect.left + (data.x * rect.width) / iframe.offsetWidth;
        const y = rect.top + (data.y * rect.height) / iframe.offsetHeight;
        const hit = document.elementFromPoint(x, y);
        let over: Connection | undefined;
        let element: HTMLIFrameElement | undefined;
        for (const [key, candidate] of iframes)
          if (candidate === hit) {
            over = ports.get(key);
            element = candidate;
            break;
          }
        if (move.over !== over) move.over?.port.postMessage({ type: "hide" });
        move.over = over;
        if (!over || !element) {
          if (data.type === "drop") cancelDrag();
          return;
        }
        const box = element.getBoundingClientRect();
        const point = {
          x: ((x - box.left) * element.offsetWidth) / box.width,
          y: ((y - box.top) * element.offsetHeight) / box.height,
        };
        // Measuring and cloning the subtree is only necessary for a cross-frame drop.
        if (data.type === "drop" && over !== move.source) {
          move.drop = point;
          move.source.port.postMessage({
            type: "transfer",
            serial: move.serial,
          });
        } else {
          over.port.postMessage({
            type: data.type,
            serial: move.serial,
            local: over === move.source,
            preview: move.preview,
            ...point,
          });
        }
        break;
      }
      case "change": {
        // Focus left in a replaced document, or on a toolbar button the reload disables, would fall out of the canvas.
        // Not another frame's: a click there may have ended this edit.
        const focused = document.activeElement;
        const keepFocus = (...replaced: (Element | undefined)[]) => {
          if (
            focused &&
            (replaced.includes(focused) || toolbar.current?.contains(focused))
          )
            focusCanvas();
        };
        const { text } = data;
        if (
          text !== undefined &&
          frames.find((item) => item.id === id)?.html !== frame.html
        ) {
          keepFocus(iframe);
          offerText(text, t("design.blocks.conflict"));
          return;
        }
        const changes = [{ id, before: frame.html, after: data.html }];
        let replaced: HTMLIFrameElement | undefined;
        if (data.move !== undefined) {
          const move = drag.current;
          if (move?.serial !== data.move || move.over !== connection) return;
          cancelDrag();
          const source = move.source.frame;
          if (source.id !== id) {
            replaced = iframes.get(source.id);
            if (
              !move.without ||
              replaced?.dataset.blockToken !== move.source.token
            )
              return;
            restore.set(source.id, move.without);
            changes.push({
              id: source.id,
              before: source.html,
              after: move.without.html,
            });
          }
        }
        // A move from another frame replaces its document too.
        keepFocus(iframe, replaced);
        if (data.html === frame.html) return;
        restore.set(id, data);
        // A text edit ends on blur, maybe from a click on another frame: it never retargets.
        if (text === undefined || id === selectedId)
          setPicked((current) =>
            current && data.path ? { id, selection: current.selection } : null,
          );
        if (text === undefined) onSelect(id);
        onEdit(
          changes,
          data.source,
          text === undefined
            ? undefined
            : (message) =>
                offerText(text, t("design.blocks.notSaved", { message })),
        );
      }
    }
  }

  useLayoutEffect(() => {
    for (const [id, connection] of ports) {
      if (iframes.get(id)?.dataset.blockToken !== connection.token) {
        connection.port.close();
        ports.delete(id);
        unready(connection);
        loseInline(id);
        if (picked?.id === id && !restore.get(id)?.path) setPicked(null);
      } else {
        connection.port.onmessage = ({ data }) => receive(connection, data);
      }
    }
    // Only the static document knows this token. Never accept edits from prototype scripts.
    function connect(event: MessageEvent) {
      if (event.data?.type !== "soreno-blocks" || !event.ports[0]) return;
      const frame = frames.find(
        ({ id }) => iframes.get(id)?.contentWindow === event.source,
      );
      if (!frame) return;
      const token = iframes.get(frame.id)?.dataset.blockToken;
      if (!token || token !== event.data.token) return;
      const port = event.ports[0];
      const connection = { frame, port, token };
      const previous = ports.get(frame.id);
      if (previous) {
        previous.port.close();
        unready(previous);
      }
      ports.set(frame.id, connection);
      port.onmessage = ({ data }) => receive(connection, data);
      const next = restore.get(frame.id);
      restore.delete(frame.id);
      const resume = next?.html === frame.html;
      if (next?.path && !resume && picked?.id === frame.id) setPicked(null);
      port.postMessage({
        type: "init",
        html: frame.html,
        path: resume && selectedId === frame.id && next.path,
        scroll: resume && next.scroll,
        reveal: next?.move === undefined,
      });
    }
    function outside(event: PointerEvent) {
      if (!drag.current || drag.current.drop) return;
      if (event.type !== "pointermove" || !event.buttons) cancelDrag();
      else {
        drag.current.over?.port.postMessage({ type: "hide" });
        drag.current.over = undefined;
      }
    }
    window.addEventListener("message", connect);
    window.addEventListener("pointermove", outside);
    window.addEventListener("pointerup", outside);
    window.addEventListener("pointercancel", outside);
    return () => {
      window.removeEventListener("message", connect);
      window.removeEventListener("pointermove", outside);
      window.removeEventListener("pointerup", outside);
      window.removeEventListener("pointercancel", outside);
    };
  });
  useLayoutEffect(
    () => () => {
      for (const { port } of ports.values()) port.close();
      ports.clear();
      // Leaving block mode or the board: the parent drops the kept document itself.
      if (inline.current?.text !== undefined)
        offerText(inline.current.text, t("design.blocks.lost"));
      inline.current = null;
    },
    [ports],
  );
  useLayoutEffect(() => {
    for (const [id, { port }] of ports)
      if (id !== selectedId) port.postMessage({ type: "clear" });
    if (picked && picked.id !== selectedId) setPicked(null);
  }, [ports, selectedId]);

  function action(type: string) {
    if (type === "exit") return onExit();
    if (!live) return;
    if (type === "paste") {
      if (clipboard) live.port.postMessage({ type, ...clipboard });
    } else if (selection) live.port.postMessage({ type });
  }
  useLayoutEffect(() => {
    // Only within the canvas and this toolbar: arrows and Delete stay native in the thread.
    const root = toolbar.current?.closest<HTMLElement>(".design-canvas");
    if (!active || !root) return;
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.shiftKey ||
        isImeComposing(event) ||
        isTextFieldTarget(event.target) ||
        isModalOpen()
      )
        return;
      const command = event.metaKey || event.ctrlKey;
      const keys: Record<string, string> = command
        ? { c: "copy", v: "paste", d: "duplicate" }
        : {
            Delete: "delete",
            Backspace: "delete",
            ArrowUp: "before",
            ArrowDown: "after",
            Escape: "exit",
          };
      const type = keys[command ? event.key.toLowerCase() : event.key];
      if (
        !type ||
        // Left to the page until the frame can act on it.
        (type !== "exit" && !live) ||
        (type === "copy" && getSelection()?.isCollapsed === false) ||
        (type === "paste" && !clipboard)
      )
        return;
      event.preventDefault();
      if (!event.repeat) action(type);
    }
    root.addEventListener("keydown", key);
    return () => root.removeEventListener("keydown", key);
  });

  const buttons = [
    ["parent", CornerLeftUp, selection?.parent],
    ["text", TextCursorInput, selection?.text],
    ["before", ArrowUp, selection?.before],
    ["after", ArrowDown, selection?.after],
    ["copy", copied ? Check : Copy, selection],
    ["paste", ClipboardPaste, clipboard && selectedId],
    ["duplicate", CopyPlus, selection],
    ["delete", Trash2, selection],
    ["exit", X, true],
  ] as const;
  return (
    <div
      ref={toolbar}
      className="design-canvas-toolbar design-canvas-selection design-block-tools"
      role="toolbar"
      aria-label={t("design.canvas.blocks")}
    >
      {!selection && (
        <span className="design-canvas-toolbar-position">
          {t("design.blocks.hint")}
        </span>
      )}
      {buttons.map(([type, Icon, enabled]) => {
        if (!selection && type !== "exit" && !(type === "paste" && enabled))
          return null;
        const label = t(
          type === "delete" || type === "duplicate"
            ? `design.canvas.${type}`
            : `design.blocks.${type}`,
        );
        return (
          <IconButton
            key={type}
            size="small"
            title={label}
            aria-label={label}
            disabled={!enabled || (type !== "exit" && !live)}
            onClick={() => action(type)}
          >
            <Icon />
          </IconButton>
        );
      })}
    </div>
  );
}
