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
  DesignBlock,
  DesignBlockAction,
  DesignBlockCommand,
  DesignBlockReport,
  DesignBlockRestore,
  DesignBlockSelection,
  DesignDragPreview,
  DesignStyleChanges,
} from "../../domain/designBlockMessages";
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
import { DesignBlockInspector } from "./DesignBlockInspector";

export type EditFrameHtml = (
  changes: readonly DesignHtmlChange[],
  source?: DesignPasteSource,
  /** Reports a refused write instead of the error notification; never sent to the backend. */
  failed?: (message: string) => void,
) => void;

type Connection = { port: MessagePort; token: string; frame: DesignFrame };

// The port carries anything: this keeps every command to the frame's protocol.
const post = (connection: Connection, command: DesignBlockCommand) =>
  connection.port.postMessage(command);

// A block snapshot survives switching boards, independently of the system clipboard.
let clipboard: { boardId: string; block: DesignBlock } | undefined;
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
  scale,
}: {
  frames: readonly DesignFrame[];
  iframes: Map<string, HTMLIFrameElement>;
  active: boolean;
  selectedId?: string;
  /** Targets the frame, or its picked block, without moving focus: a restore or save must not take it from the prompt. */
  onSelect: (
    id: string,
    block?: DesignBlockSelection["target"],
    restored?: boolean,
  ) => void;
  focusCanvas: () => void;
  /** The frame as its inline text edit started, or null once it ends: its document must stay mounted meanwhile. */
  onInlineEdit: (frame: DesignFrame | null) => void;
  onEdit: EditFrameHtml;
  onExit: () => void;
  /** The canvas zoom: each frame keeps its selection chrome at screen size. */
  scale: number;
}) {
  const { t } = useI18n();
  const ports = useRef(new Map<string, Connection>()).current;
  const [picked, setPicked] = useState<{
    id: string;
    selection: DesignBlockSelection;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  // Counts blocks the user picked, not restores: each pick opens a fresh inspector, without the last block's toggles.
  const [picks, setPicks] = useState(0);
  // Connections whose document acknowledged its init and restore: commands sent earlier would be dropped.
  const [ready, setReady] = useState<ReadonlySet<Connection>>(() => new Set());
  // The frame being typed into and its typed text, if changed: kept outside React so nothing renders per key.
  const inline = useRef<{ id: string; text?: string } | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLElement>(null);
  // A committed style reloads its frame, whose document would then save without it: later commits wait for the reload.
  const saving = useRef<Connection | null>(null);
  const queued = useRef<{ id: string; changes: DesignStyleChanges } | null>(
    null,
  );
  const restore = useRef(new Map<string, DesignBlockRestore>()).current;
  // Where to resume each document a block edit saved or replaced, so undo and redo keep the selected block.
  // shortcut: keyed by HTML alone, so redoing edit A after undoing a later edit B of another block reselects B, and deleted frames keep their entries until Blocks mode closes; key by history step if users notice.
  const seen = useRef(
    new Map<string, Map<string, DesignBlockRestore>>(),
  ).current;
  const drag = useRef<{
    source: Connection;
    preview: DesignDragPreview;
    over?: Connection;
    drop?: { x: number; y: number };
    without?: DesignBlockRestore;
    serial: number;
  } | null>(null);
  const serial = useRef(0);
  const selection = picked?.id === selectedId ? picked?.selection : null;
  const connected = selectedId ? ports.get(selectedId) : undefined;
  const live = connected && ready.has(connected) ? connected : undefined;

  function remember(id: string, at: DesignBlockRestore) {
    const kept = seen.get(id) ?? new Map<string, DesignBlockRestore>();
    kept.delete(at.html);
    kept.set(at.html, at);
    // Enough for a run of undos; the oldest document goes first.
    if (kept.size > 50) kept.delete(kept.keys().next().value!);
    seen.set(id, kept);
  }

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
    const move = drag.current;
    if (move?.over) post(move.over, { type: "hide" });
    if (move) post(move.source, { type: "end" });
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

  function receive(connection: Connection, data: DesignBlockReport) {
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
        post(connection, { type: "zoom", scale });
        break;
      case "draft":
        if (inline.current?.id === id) inline.current.text = data.text;
        break;
      case "select":
        // The user may have moved on before the frame loaded: a restore never retargets another frame.
        if (data.restored) {
          if (id === selectedId) {
            setPicked(
              data.selection ? { id, selection: data.selection } : null,
            );
            // The saved block's fresh HTML for the prompt.
            onSelect(id, data.selection?.target, true);
          }
          break;
        }
        cancelDrag();
        // shortcut: a commit queued behind a reload is dropped when another block is picked, or Blocks mode closed, before it lands; send it with its block's path if fast pickers lose edits.
        queued.current = null;
        setPicks((count) => count + 1);
        setPicked(data.selection ? { id, selection: data.selection } : null);
        setCopied(false);
        onSelect(id, data.selection?.target);
        break;
      case "unchanged":
        // No reload follows: the next style goes out at once.
        if (saving.current === connection) {
          saving.current = null;
          flush(connection);
        }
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
        if (move.over)
          post(move.over, {
            type: "drop",
            local: false,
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
        if (move.over && move.over !== over) post(move.over, { type: "hide" });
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
          post(move.source, { type: "transfer", serial: move.serial });
        } else {
          const pointer = {
            serial: move.serial,
            preview: move.preview,
            ...point,
          };
          // A release here is over its own frame: another frame's goes through "transfer".
          post(
            over,
            data.type === "drop"
              ? { type: "drop", local: true, ...pointer }
              : { type: "drag", local: over === move.source, ...pointer },
          );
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
        if (data.html === frame.html) {
          // Nothing to reload: the frame takes the next style at once.
          if (saving.current === connection) {
            saving.current = null;
            flush(connection);
          }
          return;
        }
        restore.set(id, data);
        remember(id, data);
        // A style or text edit keeps the document's structure: its block sits at the same path before it.
        if (data.restyled || text !== undefined)
          remember(id, {
            html: frame.html,
            scroll: data.scroll,
            path: data.path,
          });
        // A text edit ends on blur, maybe from a click on another frame: it never retargets.
        if (text === undefined || id === selectedId)
          setPicked((current) =>
            current && data.path ? { id, selection: current.selection } : null,
          );
        // Within the selected frame, a block still selected stays the prompt's target; a gone one resets it like a restore, never over a prompt aimed elsewhere.
        if (text === undefined && (id !== selectedId || !data.path))
          onSelect(id, undefined, id === selectedId);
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
        const html = frames.find((frame) => frame.id === id)?.html;
        if (
          picked?.id === id &&
          !restore.get(id)?.path &&
          !(html !== undefined && seen.get(id)?.get(html)?.path)
        )
          setPicked(null);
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
      const saved = restore.get(frame.id);
      restore.delete(frame.id);
      // Not the saved document: an undo or redo may bring back one seen earlier.
      const next =
        saved?.html === frame.html
          ? saved
          : seen.get(frame.id)?.get(frame.html);
      if (saved?.path && !next?.path && picked?.id === frame.id)
        setPicked(null);
      post(connection, {
        type: "init",
        html: frame.html,
        path: next && selectedId === frame.id ? next.path : null,
        scroll: next?.scroll,
        reveal: saved?.move === undefined,
      });
    }
    function outside(event: PointerEvent) {
      if (!drag.current || drag.current.drop) return;
      if (event.type !== "pointermove" || !event.buttons) cancelDrag();
      else {
        if (drag.current.over) post(drag.current.over, { type: "hide" });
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
    for (const [id, connection] of ports)
      if (id !== selectedId) post(connection, { type: "clear" });
    if (picked && picked.id !== selectedId) setPicked(null);
  }, [ports, selectedId]);

  useLayoutEffect(() => {
    for (const connection of ready) post(connection, { type: "zoom", scale });
    // Only a zoom: a newly ready frame gets it with its ready report.
  }, [scale]);

  function flush(connection: Connection) {
    const next = queued.current;
    queued.current = null;
    if (next?.id === connection.frame.id) style(next.changes, true);
  }
  useLayoutEffect(() => {
    if (live && saving.current !== live) flush(live);
  }, [live]);

  function style(changes: DesignStyleChanges, commit: boolean) {
    if (live && saving.current !== live && selection) {
      post(live, { type: "style", changes, commit });
      if (commit) saving.current = live;
    } else if (commit && selectedId)
      queued.current = {
        id: selectedId,
        changes: {
          ...(queued.current?.id === selectedId && queued.current.changes),
          ...changes,
        },
      };
  }

  function revert() {
    if (live && saving.current !== live) post(live, { type: "revert" });
  }
  // The inspector's drag listeners outlive their render: they must reach the current connection.
  const latest = useRef({ style, revert });
  latest.current = { style, revert };

  function action(type: DesignBlockAction | "paste" | "exit") {
    if (type === "exit") return onExit();
    if (!live) return;
    if (type === "paste") {
      if (clipboard) post(live, { type, ...clipboard });
    } else if (selection) post(live, { type });
  }
  useLayoutEffect(() => {
    // Only within the canvas and this toolbar: arrows and Delete stay native in the thread.
    const root = toolbar.current?.closest<HTMLElement>(".design-canvas");
    if (!active || !root) return;
    function key(event: KeyboardEvent) {
      const command = event.metaKey || event.ctrlKey;
      if (
        event.defaultPrevented ||
        event.altKey ||
        (event.shiftKey && command) ||
        isImeComposing(event) ||
        isTextFieldTarget(event.target) ||
        inspector.current?.contains(event.target as Node) ||
        isModalOpen()
      )
        return;
      const keys: Record<string, DesignBlockAction | "paste" | "exit"> = command
        ? { c: "copy", v: "paste", d: "duplicate" }
        : {
            Delete: "delete",
            Backspace: "delete",
            ArrowUp: "before",
            ArrowDown: "after",
            Escape: "exit",
            "Shift+Enter": "parent",
          };
      const type =
        keys[
          command
            ? event.key.toLowerCase()
            : (event.shiftKey ? "Shift+" : "") + event.key
        ];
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
    <>
      <div
        ref={toolbar}
        className="design-canvas-toolbar design-canvas-selection design-block-tools"
        role="toolbar"
        aria-label={t("design.canvas.blocks")}
      >
        {buttons.map(([type, Icon, enabled]) => {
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
              // Not gated on `live`: each save or undo reloads the frame and would blink the toolbar; `action` drops a click until it reconnects.
              disabled={!enabled}
              onClick={() => action(type)}
            >
              <Icon />
            </IconButton>
          );
        })}
      </div>
      <DesignBlockInspector
        key={picks}
        ref={inspector}
        style={selection?.style ?? null}
        onPreview={(changes) => latest.current.style(changes, false)}
        onCommit={(changes) => latest.current.style(changes, true)}
        onRevert={() => latest.current.revert()}
      />
    </>
  );
}
