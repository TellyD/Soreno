// Runs only in the sandbox with prototype scripts disabled. The live DOM is for measuring,
// never for saving: the policy, resolved asset URLs and editing controls aren't authored HTML.
import type {
  DesignBlock,
  DesignBlockCommand,
  DesignBlockReport,
  DesignBlockStyle,
  DesignScrollPosition,
  DesignStyleChanges,
  DesignStyleProperty,
} from "../../domain/designBlockMessages";
import type { DesignPasteSource } from "../../domain/designHistory";

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;
type Point = Pick<DOMRect, "left" | "top">;
type Extra = {
  text?: string;
  move?: number;
  source?: DesignPasteSource;
  restyled?: true;
};
type Source = {
  doc: Document;
  positions: [node: Element | null, x: number, y: number][];
};
type Press = {
  id: number;
  x: number;
  y: number;
  free: boolean;
  element: Element | null;
  dragging?: boolean;
};
type Side = "top" | "right" | "bottom" | "left";
type Edges = Pick<DOMRect, Side>;
type Zone =
  | { kind: "margin" | "padding"; side: Side }
  | { kind: "gap" }
  | { kind: "size"; side: "right" | "bottom" | "corner" };
// A handle dragged on the selected block; `done`: cancelled, waiting for the release.
type Grab = {
  id: number;
  x: number;
  y: number;
  zone: Zone;
  property: string;
  start: number;
  width: number;
  height: number;
  extraX: number;
  extraY: number;
  changes?: DesignStyleChanges;
  done?: boolean;
};

(() => {
  const { token, assets } = document.currentScript!.dataset;
  if (!token) return;
  const { port1: port, port2 } = new MessageChannel();
  const send = (data: DesignBlockReport) => port.postMessage(data);
  // `restoring`: the selection and scroll to restore once loaded; the parent sends commands only after "ready".
  // `clicked`: a press that selected, for the click that hands the keyboard to the canvas.
  let html = "";
  let selected: Element | null = null;
  let press: Press | null = null;
  let editing: HTMLSpanElement | null = null;
  let restoring: Extract<DesignBlockCommand, { type: "init" }> | null = null;
  let clicked = false;
  const hidden = "script, style, template, meta, link, noscript";
  const overlay = document.createElement("soreno-outline");
  overlay.style.cssText =
    "all:initial;position:fixed;pointer-events:none;z-index:2147483647;display:none";
  const hover = overlay.cloneNode() as HTMLElement;
  const line = overlay.cloneNode() as HTMLElement;
  const ghost = overlay.cloneNode() as HTMLElement;
  ghost.style.background = "rgba(47, 94, 196, 0.12)";
  line.style.background = "#2f5ec4";
  // Frame pixels per screen pixel: the canvas zoom scales this document, its chrome keeps its screen size.
  let inverse = 1;
  function outlines() {
    overlay.style.outline = `${inverse}px solid #2f5ec4`;
    ghost.style.outline = `${inverse}px solid #2f5ec4`;
    hover.style.outline = `${inverse}px dashed #2f5ec4`;
    Object.assign(badge.style, {
      font: `${11 * inverse}px/${16 * inverse}px system-ui,sans-serif`,
      padding: `0 ${4 * inverse}px`,
      borderRadius: `${3 * inverse}px`,
    });
  }
  function place(box: HTMLElement, rect: Box | null | undefined | false) {
    if (!rect) {
      box.style.display = "none";
      return;
    }
    const { left, top, width, height } = rect;
    Object.assign(box.style, {
      display: "block",
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
  }
  function follow() {
    place(hover, null);
    // A box-less block (display: none) stays selected but gets no outline or handles.
    const rect =
      !!selected?.getClientRects().length && selected.getBoundingClientRect();
    place(overlay, rect);
    handles(!editing && !press?.dragging && rect);
  }
  const scrolled = new Set<Element>();
  addEventListener(
    "scroll",
    ({ target }) => {
      if (target instanceof Element && document.body.contains(target)) {
        if (target.scrollLeft || target.scrollTop) scrolled.add(target);
        else scrolled.delete(target);
      }
      follow();
    },
    true,
  );
  addEventListener("resize", follow);
  const observer = new ResizeObserver(follow);
  function path(element: Element | null) {
    const steps: number[] = [];
    while (element && element !== element.ownerDocument.body) {
      steps.unshift(
        Array.prototype.indexOf.call(element.parentElement!.children, element),
      );
      element = element.parentElement;
    }
    return steps;
  }
  const at = (doc: Document, steps: number[]) =>
    steps.reduce<Element | undefined>(
      (el, index) => el?.children[index],
      doc.body,
    );
  // The authored node `element` renders, or null where the rendering diverged from the stored HTML.
  function twin(doc: Document, element: Element) {
    const node = at(doc, path(element));
    return node?.tagName === element.tagName &&
      node.getElementsByTagName("*").length ===
        element.getElementsByTagName("*").length
      ? node
      : null;
  }
  function original(): Source {
    const doc = new DOMParser().parseFromString(html, "text/html");
    // A move can change a scroll container's path; track its node in the editable copy.
    const positions: Source["positions"] = [[null, scrollX, scrollY]];
    for (const el of scrolled) {
      const node = at(doc, path(el));
      if (node) positions.push([node, el.scrollLeft, el.scrollTop]);
    }
    return { doc, positions };
  }
  const serialize = (doc: Document) =>
    (doc.doctype ? "<!doctype html>\n" : "") + doc.documentElement.outerHTML;
  function scrollPosition(
    positions: Source["positions"],
  ): DesignScrollPosition {
    return positions
      .filter(([node]) => !node || node.isConnected)
      .map(([node, x, y]) => [node && path(node), x, y]);
  }
  function save(
    { doc, positions }: Source,
    node: Element | null,
    extra?: Extra,
  ) {
    send({
      type: "change",
      html: serialize(doc),
      path: node ? path(node) : null,
      scroll: scrollPosition(positions),
      ...extra,
    });
  }
  function sibling(
    element: Element,
    direction: "previousElementSibling" | "nextElementSibling",
  ) {
    let next = element[direction];
    while (next?.matches(hidden)) next = next[direction];
    return next;
  }
  function textIn(element: Node) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (
        node.data.trim() &&
        !node.parentElement!.closest(`${hidden}, svg, textarea, select`) &&
        node.parentElement!.getClientRects().length
      )
        return node;
    }
  }
  // Same selector as framePicker.ts builds for the live prototype (frame scripts compile alone, so it can't be shared).
  function selector(element: Element) {
    const parts: string[] = [];
    let node: Element | null = element;
    for (
      ;
      node && node !== document.body && node !== document.documentElement;
      node = node.parentElement
    ) {
      if (node.id) {
        parts.unshift(`${node.localName}#${CSS.escape(node.id)}`);
        break;
      }
      const classes = [...node.classList]
        .slice(0, 2)
        .map((name) => `.${CSS.escape(name)}`)
        .join("");
      const { localName } = node;
      const twins = node.parentElement
        ? [...node.parentElement.children].filter(
            (child) => child.localName === localName,
          )
        : [];
      parts.unshift(
        localName +
          classes +
          (twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : ""),
      );
    }
    return (node === document.body ? "body > " : "") + parts.join(" > ");
  }
  function select(element: Element | null, restored?: boolean) {
    if (element !== selected) revert();
    observer.disconnect();
    selected = element;
    if (selected) observer.observe(selected);
    follow();
    send({
      type: "select",
      restored,
      selection: selected
        ? {
            parent: selected.parentElement !== document.body,
            text: !!textIn(selected),
            before: !!sibling(selected, "previousElementSibling"),
            after: !!sibling(selected, "nextElementSibling"),
            style: styleOf(selected),
            target: {
              selector: selector(selected).slice(0, 500),
              outerHTML: (assets
                ? selected.outerHTML.split(assets).join("soreno-asset:")
                : selected.outerHTML
              ).slice(0, 2048),
            },
          }
        : null,
    });
  }
  function hit(x: number, y: number) {
    let el = document.elementFromPoint(x, y);
    // Handles sit over the page, also while a drop is on its way: look through them.
    if (el && zones.has(el as HTMLElement)) {
      for (const zone of zones.keys()) zone.style.pointerEvents = "none";
      el = document.elementFromPoint(x, y);
      for (const zone of zones.keys()) zone.style.pointerEvents = "auto";
    }
    if (!el || el === document.body || !document.body.contains(el)) return null;
    const leaf =
      el.closest("button, select, a, label") || el.closest("svg") || el;
    const row = leaf.closest("li, article, aside, [role='listitem'], tr");
    return row && !selected?.contains(leaf) ? row : leaf;
  }
  function editText(text: Text | null | undefined) {
    if (!text || editing) return;
    const parent = text.parentElement!;
    const index = Array.prototype.indexOf.call(parent.childNodes, text);
    const span = document.createElement("span");
    span.contentEditable = "plaintext-only";
    span.style.cssText = `user-select:text;cursor:text;outline:${inverse}px solid #2f5ec4`;
    span.textContent = text.data;
    editing = span;
    text.replaceWith(span);
    follow();
    // The parent keeps this document mounted until the edit ends, whatever the agent writes.
    send({ type: "edit" });
    span.addEventListener(
      "blur",
      () => {
        const value = span.textContent!;
        span.replaceWith(text);
        editing = null;
        follow();
        const source = original();
        const node = twin(source.doc, parent)?.childNodes[index] as
          Text | undefined;
        if (
          value === text.data ||
          node?.nodeType !== Node.TEXT_NODE ||
          node.data !== text.data
        ) {
          // The rendered text isn't the authored one (e.g. a resolved asset URL): the typed text can't be saved.
          send({ type: "done", text: value === text.data ? undefined : value });
          // Restored: a click on another frame that ended the edit keeps its target.
          select(selected, true);
          // Enter or Escape, not a click elsewhere: the shortcuts come back.
          if (document.hasFocus()) send({ type: "focus" });
          return;
        }
        node.data = value;
        save(source, twin(source.doc, selected!), { text: value });
      },
      { once: true },
    );
    // The parent keeps the typed text: it outlives this document if the frame goes away.
    span.addEventListener("input", () =>
      send({ type: "draft", text: span.textContent! }),
    );
    span.addEventListener("keydown", (event) => {
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") span.textContent = text.data;
      span.blur();
    });
    span.focus();
    getSelection()!.selectAllChildren(span);
  }

  // Every DesignStyleProperty: the compiler flags one missing here.
  const styleKeys: Record<DesignStyleProperty, true> = {
    display: true,
    "flex-direction": true,
    "flex-wrap": true,
    "justify-content": true,
    "align-items": true,
    "align-content": true,
    "row-gap": true,
    "column-gap": true,
    "grid-template-columns": true,
    "grid-template-rows": true,
    "grid-auto-flow": true,
    "justify-items": true,
    "align-self": true,
    "justify-self": true,
    "flex-grow": true,
    "flex-shrink": true,
    "flex-basis": true,
    order: true,
    "grid-column": true,
    "grid-row": true,
    width: true,
    height: true,
    "min-width": true,
    "max-width": true,
    "min-height": true,
    "max-height": true,
    "box-sizing": true,
    overflow: true,
    "margin-top": true,
    "margin-right": true,
    "margin-bottom": true,
    "margin-left": true,
    "padding-top": true,
    "padding-right": true,
    "padding-bottom": true,
    "padding-left": true,
    position: true,
    top: true,
    right: true,
    bottom: true,
    left: true,
    "z-index": true,
    transform: true,
    "font-family": true,
    "font-size": true,
    "font-weight": true,
    "font-style": true,
    "line-height": true,
    "letter-spacing": true,
    "text-align": true,
    "text-transform": true,
    "text-decoration-line": true,
    color: true,
    "background-color": true,
    opacity: true,
    "border-top-width": true,
    "border-right-width": true,
    "border-bottom-width": true,
    "border-left-width": true,
    "border-top-style": true,
    "border-right-style": true,
    "border-bottom-style": true,
    "border-left-style": true,
    "border-top-color": true,
    "border-right-color": true,
    "border-bottom-color": true,
    "border-left-color": true,
    "border-top-left-radius": true,
    "border-top-right-radius": true,
    "border-bottom-right-radius": true,
    "border-bottom-left-radius": true,
  };
  const styleProperties = Object.keys(styleKeys) as DesignStyleProperty[];
  // As firstFontFamily in designBlockStyle.ts: a quoted name may hold commas and quotes.
  const firstFamily = (families: string) => {
    const match = /^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(families);
    return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
  };
  function styleOf(element: Element): DesignBlockStyle {
    const css = getComputedStyle(element);
    const own = (element as HTMLElement).style;
    const computed = {} as DesignBlockStyle["computed"];
    const inline: DesignStyleChanges = {};
    for (const key of styleProperties) {
      computed[key] = css.getPropertyValue(key);
      const value = own?.getPropertyValue(key);
      if (value) inline[key] = value;
    }
    // shortcut: the direct parent, so a `display: contents` wrapper hides flex/grid child controls; skip such wrappers if frames use them.
    const layout = getComputedStyle(element.parentElement!);
    const fonts = new Set<string>();
    for (const rule of rules())
      if (rule instanceof CSSFontFaceRule && active(rule))
        fonts.add(firstFamily(rule.style.getPropertyValue("font-family")));
    fonts.add(firstFamily(css.fontFamily));
    fonts.add(firstFamily(getComputedStyle(document.body).fontFamily));
    fonts.delete("");
    const counts = new Map<string, number>();
    // Includes html and body: backgrounds don't inherit, so the page's would be missed.
    for (const node of [
      document.documentElement,
      document.body,
      ...document.body.querySelectorAll("*"),
    ]) {
      if (node.localName.startsWith("soreno-") || node.matches(hidden))
        continue;
      const { color, backgroundColor } = getComputedStyle(node);
      for (const value of [color, backgroundColor])
        // Skips zero alpha only, `rgba(0, 0, 0, 0)` or `… / 0)`, not `rgb(255, 0, 0)`.
        if (!/^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(value))
          counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const { id, classList } = element;
    return {
      label:
        element.tagName.toLowerCase() +
        (id ? `#${id}` : classList.length ? `.${classList[0]}` : ""),
      computed,
      inline,
      parent: { display: layout.display, flexDirection: layout.flexDirection },
      fonts: [...fonts],
      colors: [...counts]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16)
        .map(([value]) => value),
    };
  }
  // Only known properties with plausible values: the rest of the message is ignored.
  function styleChanges(changes: unknown) {
    const valid: DesignStyleChanges = {};
    if (changes && typeof changes === "object")
      for (const [key, value] of Object.entries(changes))
        if (
          Object.prototype.hasOwnProperty.call(styleKeys, key) &&
          typeof value === "string" &&
          value.length <= 4096
        )
          valid[key as DesignStyleProperty] = value;
    return valid;
  }
  // The live block's style attribute before the first uncommitted preview.
  let previewed: { element: Element; style: string | null } | null = null;
  // shortcut: a stylesheet `!important` rule still beats the inline value, so such an edit saves but shows no change; raise its priority if frames use important rules.
  function apply(element: Element, changes: DesignStyleChanges) {
    const { style } = element as HTMLElement;
    for (const [key, value] of Object.entries(changes))
      if (value) style.setProperty(key, value, style.getPropertyPriority(key));
      else style.removeProperty(key);
  }
  function preview(changes: DesignStyleChanges) {
    previewed ??= {
      element: selected!,
      style: selected!.getAttribute("style"),
    };
    apply(selected!, changes);
    follow();
  }
  function revert() {
    if (!previewed) return;
    const { element, style } = previewed;
    previewed = null;
    if (style === null) element.removeAttribute("style");
    else element.setAttribute("style", style);
    follow();
  }
  // Shown at once, saved as one undo step; the reload then reports the fresh style.
  function commit(changes: DesignStyleChanges) {
    revert();
    preview(changes);
    const source = original();
    const node = twin(source.doc, selected!);
    const before = node?.getAttribute("style");
    if (node) apply(node, changes);
    if (node && node.getAttribute("style") !== before) {
      previewed = null;
      return save(source, node, { restyled: true });
    }
    // A rendering that diverged from the stored HTML, or nothing changed: the parent resyncs.
    revert();
    select(selected, true);
    send({ type: "unchanged" });
  }

  // On-canvas box model of the selected block: dragging a strip or square previews, releasing commits.
  // shortcut: strips are laid out from the transformed bounding box with untransformed sizes; map through the transform if rotated or scaled blocks need handles.
  // shortcut: strips ignore ancestor overflow clipping, so a block cut off by a scroll container keeps handles over the content past it; clip them if users grab the wrong block.
  const sides = ["top", "right", "bottom", "left"] as const;
  const vertical = (side: Side) => side === "top" || side === "bottom";
  const grip = 6;
  const tints = {
    margin: "246, 178, 107",
    padding: "147, 196, 125",
    gap: "190, 120, 220",
  };
  const zones = new Map<HTMLElement, Zone>();
  const gaps: HTMLElement[] = [];
  let lit: Element | null = null;
  // The pointer is over the selected block or its handles: strips tint only then, to keep the design readable.
  let near = false;
  let grab: Grab | null = null;
  const badge = overlay.cloneNode() as HTMLElement;
  badge.style.cssText += ";color:#fff;background:#2f5ec4;white-space:nowrap";
  outlines();
  function zone(spec: Zone, cursor: string) {
    const el = document.createElement("soreno-handle");
    // The page's `body *` grab cursor doesn't reach outside the body.
    el.style.cssText = `all:initial;position:fixed;z-index:2147483647;display:none;box-sizing:border-box;pointer-events:auto;touch-action:none;cursor:${cursor}`;
    el.addEventListener("pointerenter", () => {
      lit = el;
      follow();
    });
    el.addEventListener("pointerleave", () => {
      lit = null;
      follow();
    });
    zones.set(el, spec);
    return el;
  }
  for (const kind of ["margin", "padding"] as const)
    for (const side of sides)
      zone({ kind, side }, vertical(side) ? "row-resize" : "col-resize");
  zone({ kind: "size", side: "right" }, "ew-resize");
  zone({ kind: "size", side: "bottom" }, "ns-resize");
  zone({ kind: "size", side: "corner" }, "nwse-resize");
  function paint(el: HTMLElement, kind: keyof typeof tints, size: number) {
    el.style.background =
      el === lit
        ? `rgba(${tints[kind]}, 0.6)`
        : size > 0 && (near || grab)
          ? `rgba(${tints[kind]}, 0.3)`
          : "transparent";
  }
  // A side's strip `t` thick along `edges`, inside or outside them, spanning `from` to `to` on the other axis.
  function strip(
    edges: Edges,
    side: Side,
    t: number,
    inward: boolean,
    from: number,
    to: number,
  ): Box {
    const at =
      (side === "top" || side === "left") === inward
        ? edges[side]
        : edges[side] - t;
    const span = Math.max(0, to - from);
    return vertical(side)
      ? { left: from, top: at, width: span, height: t }
      : { left: at, top: from, width: t, height: span };
  }
  function handles(rect: DOMRect | false | undefined) {
    if (!rect) {
      for (const el of zones.keys()) place(el, null);
      return;
    }
    const css = getComputedStyle(selected!);
    const px = (key: string) =>
      Math.max(0, parseFloat(css.getPropertyValue(key)) || 0);
    const inner = {
      left: rect.left + px("border-left-width"),
      top: rect.top + px("border-top-width"),
      right: rect.right - px("border-right-width"),
      bottom: rect.bottom - px("border-bottom-width"),
    };
    for (const [el, spec] of zones) {
      if (spec.kind === "gap") continue;
      if (spec.kind === "size") {
        const x =
          spec.side === "bottom" ? rect.left + rect.width / 2 : rect.right;
        const y =
          spec.side === "right" ? rect.top + rect.height / 2 : rect.bottom;
        el.style.border = `${inverse}px solid #2f5ec4`;
        el.style.background = el === lit ? "#2f5ec4" : "#fff";
        const square = 7 * inverse;
        // Non-replaced inline boxes ignore width and height.
        place(
          el,
          (css.display !== "inline" ||
            selected!.matches(
              "img,svg,video,canvas,iframe,embed,object,audio,input,select,textarea",
            )) && {
            left: x - square / 2,
            top: y - square / 2,
            width: square,
            height: square,
          },
        );
        continue;
      }
      const { kind, side } = spec;
      const size = px(`${kind}-${side}`);
      const t = Math.max(size, grip * inverse);
      paint(el, kind, size);
      place(
        el,
        kind === "margin"
          ? vertical(side)
            ? strip(rect, side, t, false, rect.left, rect.right)
            : strip(rect, side, t, false, rect.top, rect.bottom)
          : vertical(side)
            ? strip(inner, side, t, true, inner.left, inner.right)
            : strip(
                inner,
                side,
                t,
                true,
                inner.top + px("padding-top"),
                inner.bottom - px("padding-bottom"),
              ),
      );
    }
    let used = 0;
    if (css.display.endsWith("flex")) {
      const row = css.flexDirection.startsWith("row");
      const size = px(row ? "column-gap" : "row-gap");
      // shortcut: the first 100 children only, in DOM order (`order` ignored); measure all if long flex lists need gap handles.
      const items = [...selected!.children]
        .slice(0, 100)
        .filter(
          (child) =>
            !child.matches(hidden) &&
            !/^(absolute|fixed)$/.test(getComputedStyle(child).position),
        )
        .map((child) => child.getBoundingClientRect())
        .filter((box) => box.width || box.height);
      for (let index = 1; index < items.length; index++) {
        const [a, b] = [items[index - 1], items[index]].sort((p, q) =>
          row ? p.left - q.left : p.top - q.top,
        );
        // Not on the same flex line.
        if (
          row
            ? a.top >= b.bottom || b.top >= a.bottom
            : a.left >= b.right || b.left >= a.right
        )
          continue;
        const from = row ? a.right : a.bottom;
        const to = row ? b.left : b.top;
        if (to < from - 1) continue;
        const t = Math.max(to - from, grip * inverse);
        const at = (from + to - t) / 2;
        const start = row ? Math.min(a.top, b.top) : Math.min(a.left, b.left);
        const end = row
          ? Math.max(a.bottom, b.bottom)
          : Math.max(a.right, b.right);
        let el = gaps[used++];
        if (!el) {
          el = zone({ kind: "gap" }, "");
          gaps.push(el);
          document.documentElement.append(el);
        }
        el.style.cursor = row ? "col-resize" : "row-resize";
        paint(el, "gap", size);
        place(
          el,
          row
            ? { left: at, top: start, width: t, height: end - start }
            : { left: start, top: at, width: end - start, height: t },
        );
      }
    }
    for (const el of gaps.slice(used)) place(el, null);
  }
  function startGrab(event: PointerEvent, zone: Zone) {
    revert();
    const css = getComputedStyle(selected!);
    const px = (key: string) => parseFloat(css.getPropertyValue(key)) || 0;
    const content = css.boxSizing === "content-box";
    const property =
      zone.kind === "gap"
        ? css.flexDirection.startsWith("row")
          ? "column-gap"
          : "row-gap"
        : zone.kind === "size"
          ? ""
          : `${zone.kind}-${zone.side}`;
    const rect = selected!.getBoundingClientRect();
    const width = parseFloat(css.width);
    const height = parseFloat(css.height);
    grab = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      zone,
      property,
      // shortcut: a percentage gap stays a percentage in computed style, so its drag starts from that number as pixels; resolve it if frames use % gaps.
      start: property ? px(property) : 0,
      // The used `width` already follows box-sizing; a non-replaced inline box reports `auto`.
      width: Number.isFinite(width) ? width : rect.width,
      height: Number.isFinite(height) ? height : rect.height,
      extraX: content
        ? px("padding-left") +
          px("padding-right") +
          px("border-left-width") +
          px("border-right-width")
        : 0,
      extraY: content
        ? px("padding-top") +
          px("padding-bottom") +
          px("border-top-width") +
          px("border-bottom-width")
        : 0,
    };
    (event.target as Element).setPointerCapture(event.pointerId);
  }
  // Pointer deltas are frame CSS pixels: the canvas zoom is already applied to them.
  function resize(event: PointerEvent) {
    const g = grab!;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (!g.changes && Math.hypot(dx, dy) < 3) return;
    const { zone } = g;
    const changes: DesignStyleChanges = {};
    let label: string;
    if (zone.kind === "size") {
      const w0 = g.width + g.extraX;
      const h0 = g.height + g.extraY;
      let w = w0 + (zone.side === "bottom" ? 0 : dx);
      let h = h0 + (zone.side === "right" ? 0 : dy);
      // shortcut: Shift keeps the border-box ratio, so a content-box image with padding or borders drifts from its own ratio; constrain content sizes if padded images get resized.
      if (zone.side === "corner" && event.shiftKey && w0 && h0) {
        if (Math.abs(dx) / w0 > Math.abs(dy) / h0) h = (w * h0) / w0;
        else w = (h * w0) / h0;
      }
      const width = Math.max(0, Math.round(w - g.extraX));
      const height = Math.max(0, Math.round(h - g.extraY));
      if (zone.side !== "bottom") changes.width = `${width}px`;
      if (zone.side !== "right") changes.height = `${height}px`;
      label =
        zone.side === "corner"
          ? `${width} × ${height}`
          : zone.side === "right"
            ? `width ${width}`
            : `height ${height}`;
    } else {
      const side =
        zone.kind === "gap"
          ? g.property === "column-gap"
            ? "left"
            : "top"
          : zone.side;
      const first = side === "top" || side === "left";
      // Padding follows its inner edge, margin its outer edge.
      const sign = zone.kind === "margin" ? (first ? -1 : 1) : first ? 1 : -1;
      let value = Math.round(g.start + sign * (vertical(side) ? dy : dx));
      if (zone.kind !== "margin") value = Math.max(0, value);
      const across = sides[(sides.indexOf(side) + 2) % 4];
      const keys =
        zone.kind === "gap"
          ? [g.property]
          : sides
              .filter(
                (other) =>
                  event.shiftKey ||
                  other === side ||
                  (event.altKey && other === across),
              )
              .map((other) => `${zone.kind}-${other}`);
      for (const key of keys)
        changes[key as DesignStyleProperty] = `${value}px`;
      label = `${zone.kind !== "gap" && event.shiftKey ? zone.kind : g.property} ${value}`;
    }
    g.changes = changes;
    revert();
    preview(changes);
    badge.textContent = label;
    Object.assign(badge.style, {
      display: "block",
      left: `${event.clientX + 12}px`,
      top: `${event.clientY + 12}px`,
    });
  }
  // Escape or clear: the release that follows must not start anything.
  function abort() {
    if (grab) grab.done = true;
    place(badge, null);
    revert();
  }
  function letGo() {
    grab = null;
    place(badge, null);
    revert();
  }

  // Carry the rendered appearance without importing broad stylesheet rules into another screen.
  const properties = (
    "display position float box-sizing width height min-width min-height max-width max-height " +
    "margin padding border border-radius background background-image color font-family font-size font-style font-weight line-height " +
    "letter-spacing text-align text-decoration white-space text-transform vertical-align overflow opacity " +
    "object-fit object-position flex flex-flow gap grid-template-columns grid-template-rows grid-column grid-row " +
    "align-items align-self justify-content justify-items justify-self list-style transform fill stroke stroke-width"
  ).split(" ");
  const sizes = new Set(
    "width height min-width min-height max-width max-height".split(" "),
  );
  // shortcut: the last matching rule wins whatever its specificity or !important; resolve the cascade if pasted sizes come out wrong.
  function authoredSize(
    element: HTMLElement,
    matched: CSSStyleRule[],
    key: string,
  ) {
    let value = element.style.getPropertyValue(key);
    for (let index = matched.length - 1; !value && index >= 0; index--)
      value = matched[index].style.getPropertyValue(key);
    return value;
  }
  function* rules(list?: CSSRuleList): Generator<CSSRule> {
    if (!list) {
      for (const sheet of document.styleSheets) yield* rules(sheet.cssRules);
      return;
    }
    for (const rule of list) {
      yield rule;
      const { cssRules } = rule as Partial<CSSGroupingRule>;
      // Media and similar groups, not nested style rules whose `&` selectors can't be matched alone.
      if (cssRules && !(rule instanceof CSSStyleRule)) yield* rules(cssRules);
    }
  }
  function stored(css: string) {
    return assets ? css.split(assets).join("soreno-asset:") : css;
  }
  const matches = (media: MediaList | undefined) =>
    !media?.length || matchMedia(media.mediaText).matches;
  // Whether a rule applies on screen now: not in a disabled or print-only sheet, nor in a group that fails.
  function active(rule: CSSRule) {
    for (let at = rule.parentRule; at; at = at.parentRule) {
      const { media, conditionText } = at as Partial<CSSMediaRule>;
      if (
        media
          ? !matches(media)
          : conditionText !== undefined && !CSS.supports(conditionText)
      )
        return false;
    }
    const sheet = rule.parentStyleSheet;
    return !sheet?.disabled && matches(sheet?.media);
  }
  // Repeats of an embedded image share one custom property: the root's, so nothing nested can shadow it.
  const imageVariable = /var\((--soreno-image-\d+)\)/g;
  const embedded = /url\("data:[^"]*"\)|url\(data:[^)]*\)/g;
  // Moves every image definition to the root, one per URL, and renames references to it:
  // a URL is never copied per use, since thousands of references fit in the 512 KiB.
  // Returns the shared names by URL.
  function ungroup(root: HTMLElement) {
    const styled = [root, ...root.querySelectorAll<HTMLElement>("[style]")];
    const urls = new Map<string, string>();
    const defined = new Map<Element, Map<string, string>>();
    for (const el of styled)
      for (const name of Array.from(el.style ?? [])) {
        if (!name.startsWith("--soreno-image-")) continue;
        const url = el.style.getPropertyValue(name);
        el.style.removeProperty(name);
        // One naming another image variable would resolve against the renamed ones.
        if (url.includes("var(--soreno-image-")) continue;
        if (!urls.has(url)) urls.set(url, `--soreno-image-${urls.size}`);
        if (!defined.has(el)) defined.set(el, new Map());
        defined.get(el)!.set(name, urls.get(url)!);
      }
    for (const el of styled) {
      const style = el.getAttribute("style");
      if (!style?.includes("var(--soreno-image-")) continue;
      el.setAttribute(
        "style",
        style.replace(imageVariable, (ref: string, name: string) => {
          for (
            let at: HTMLElement | null = el;
            at;
            at = at === root ? null : at.parentElement
          ) {
            const shared = defined.get(at)?.get(name);
            if (shared) return `var(${shared})`;
          }
          return ref;
        }),
      );
    }
    for (const [url, name] of urls) root.style.setProperty(name, url);
    return urls;
  }
  // Whether `value`, its image variables resolved by `names`, reads exactly `image`, without building it.
  function resolves(value: string, image: string, names: Map<string, string>) {
    let at = 0;
    let last = 0;
    for (const { 0: ref, 1: name, index } of value.matchAll(imageVariable)) {
      const text = value.slice(last, index);
      const url = names.get(name);
      if (!url || !image.startsWith(text, at)) return false;
      at += text.length;
      if (at + url.length > image.length || !image.startsWith(url, at))
        return false;
      at += url.length;
      last = index + ref.length;
    }
    const rest = value.slice(last);
    return at + rest.length === image.length && image.startsWith(rest, at);
  }
  // Inline each repeated embedded image once, on the root: every repeat counts against the 512 KiB.
  // Works per property, so a shorthand never hides an image behind a variable. Expects `ungroup` first.
  function group(root: HTMLElement) {
    const styled = [root, ...root.querySelectorAll<HTMLElement>("[style]")];
    const names = new Map<string, string>();
    for (const name of Array.from(root.style ?? []))
      if (name.startsWith("--soreno-image-")) {
        names.set(root.style.getPropertyValue(name), name);
        root.style.removeProperty(name);
      }
    const counts = new Map<string, number>();
    for (const el of styled)
      for (const name of Array.from(el.style ?? []))
        for (const [url] of el.style.getPropertyValue(name).matchAll(embedded))
          counts.set(url, (counts.get(url) ?? 0) + 1);
    for (const [url, count] of counts)
      if (count > 1 && !names.has(url))
        names.set(url, `--soreno-image-${names.size}`);
    for (const el of styled)
      for (const name of Array.from(el.style ?? [])) {
        const value = el.style.getPropertyValue(name);
        if (!value.includes("data:")) continue;
        const shared = value.replace(embedded, (url) =>
          names.has(url) ? `var(${names.get(url)})` : url,
        );
        if (shared !== value)
          el.style.setProperty(
            name,
            shared,
            el.style.getPropertyPriority(name),
          );
      }
    const used = new Set<string>();
    for (const el of styled)
      for (const [, name] of (el.getAttribute("style") ?? "").matchAll(
        imageVariable,
      ))
        used.add(name);
    for (const [url, name] of names)
      if (used.has(name)) root.style.setProperty(name, url);
  }
  // `inert`: a duplicate in the same frame keeps its templates, never its scripts or global styles.
  function snapshot(node: Element, inert?: boolean): DesignBlock {
    const clone = node.cloneNode(true) as HTMLElement;
    const source = [
      selected!,
      ...selected!.querySelectorAll("*"),
    ] as HTMLElement[];
    const copies = [clone, ...clone.querySelectorAll<HTMLElement>("*")];
    const families = new Set<string>();
    // Sizes as authored, except a media's own: a computed px width would pin the block to its source container.
    const sized = [...rules()].filter(
      (rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule &&
        active(rule) &&
        [...sizes].some((key) => rule.style.getPropertyValue(key)),
    );
    for (const [index, item] of source.entries()) {
      const css = getComputedStyle(item);
      const copy = copies[index];
      if (!copy.style || copy.matches(hidden)) continue;
      families.add(css.fontFamily);
      const media = item.matches("img, svg, video, canvas, iframe");
      const matched = media
        ? []
        : sized.filter((rule) => item.matches(rule.selectorText));
      for (const key of properties) {
        const value =
          !media && sizes.has(key)
            ? authoredSize(item, matched, key)
            : css.getPropertyValue(key);
        if (
          value &&
          value !== "normal" &&
          // A hidden menu or an unfilled shape must stay so.
          (value !== "none" || key === "display" || key === "fill") &&
          value !== "auto" &&
          // A zero margin can come from an #id rule the copy no longer matches, over native margins.
          (value !== "0px" || key === "margin") &&
          value !== "static"
        )
          copy.style.setProperty(key, stored(value));
      }
      if (css.position !== "static") copy.style.inset = css.inset;
    }
    const fonts: string[] = [];
    // Only faces shown on screen: one under @media print isn't the font there.
    for (const rule of rules()) {
      if (!(rule instanceof CSSFontFaceRule) || !active(rule)) continue;
      const family = rule.style
        .getPropertyValue("font-family")
        .replace(/["']/g, "");
      if (!family) continue;
      // shortcut: shared family prefixes can include an unused face; match whole names if this blocks pastes near the size limit.
      if ([...families].some((value) => value.includes(family)))
        fonts.push(stored(rule.cssText));
    }
    for (const child of clone.querySelectorAll(
      inert ? "script, style, meta, link" : hidden,
    ))
      child.remove();
    // A block pasted earlier inside this one brings its own image variables: share them on this root.
    ungroup(clone);
    group(clone);
    return { html: clone.outerHTML, fonts };
  }
  function insertCopy(
    doc: Document,
    node: Element,
    reference: Element | null | undefined,
    before: boolean,
  ) {
    // Duplicate IDs otherwise redirect labels, ARIA and local SVG references to the original.
    const ids = new Map<string, string>();
    const elements = [node, ...node.querySelectorAll("*")];
    for (const element of elements) {
      if (!element.id || !doc.getElementById(element.id)) continue;
      const old = element.id;
      let suffix = 2;
      while (
        doc.getElementById(`${old}-${suffix}`) ||
        node.querySelector(`[id="${CSS.escape(`${old}-${suffix}`)}"]`)
      )
        suffix++;
      element.id = `${old}-${suffix}`;
      ids.set(old, element.id);
    }
    if (ids.size)
      for (const element of elements) {
        for (const attr of element.attributes) {
          if (
            /^(for|aria-labelledby|aria-describedby|aria-controls|list)$/.test(
              attr.name,
            )
          )
            attr.value = attr.value
              .split(" ")
              .map((id) => ids.get(id) ?? id)
              .join(" ");
          else if (attr.value.includes("#"))
            attr.value = attr.value.replace(
              /(url\(["']?#|^#)([^\s"')]+)/g,
              (_: string, prefix: string, id: string) =>
                prefix + (ids.get(id) ?? id),
            );
        }
      }
    if (!reference) doc.body.append(node);
    else if (before) reference.before(node);
    else reference.after(node);
  }
  // Moves a positioned block so its box starts at `point`, measured on a live probe.
  function pin(node: HTMLElement, point: Point) {
    node.style.right = node.style.bottom = "auto";
    const probe = document.importNode(node, true);
    // An animated `left` would still report its old box on the second measure.
    probe.style.transition = "none";
    document.body.append(probe);
    try {
      const box = probe.getBoundingClientRect();
      const css = getComputedStyle(probe);
      probe.style.left = `${Math.round((parseFloat(css.left) || 0) + point.left - box.left)}px`;
      probe.style.top = `${Math.round((parseFloat(css.top) || 0) + point.top - box.top)}px`;
      const placed = probe.getBoundingClientRect();
      // A containing block that ignores these coordinates can't show the block where it was dropped.
      if (
        Math.abs(placed.left - point.left) > 1 ||
        Math.abs(placed.top - point.top) > 1
      )
        return false;
      node.style.left = probe.style.left;
      node.style.top = probe.style.top;
      return true;
    } finally {
      probe.remove();
    }
  }
  // What the saved HTML would lose on reload under `parent`, like a row outside a table.
  function lost(doc: Document, parent: Element) {
    const reparsed = new DOMParser().parseFromString(
      serialize(doc),
      "text/html",
    );
    return at(reparsed, path(parent))?.outerHTML !== parent.outerHTML;
  }
  function paste(
    source: Source,
    block: DesignBlock,
    reference: Element | null | undefined,
    before: boolean,
    extra?: Extra,
    point?: Point | false,
  ) {
    const { doc } = source;
    // A template parses any root, a table row included, as the source document did.
    const template = doc.createElement("template");
    template.innerHTML = block.html;
    const node = template.content.firstElementChild as HTMLElement | null;
    if (!node || template.content.childNodes.length !== 1)
      return send({ type: "cancel" });
    const pinned = point && /^(absolute|fixed)$/.test(node.style.position);
    if (pinned) reference = null;
    insertCopy(doc, node, reference, before);
    if (lost(doc, node.parentElement!) || (pinned && !pin(node, point)))
      return send({ type: "cancel" });
    // Compare each photo with the destination's rules before sharing repeats.
    const shared = new Map(
      Array.from(ungroup(node), ([url, name]) => [name, url]),
    );
    // Shared embedded fonts and photos can already account for most of a frame's 512 KiB.
    const fonts = new Set(block.fonts);
    const images = [
      node,
      ...node.querySelectorAll<HTMLElement>("[style]"),
    ].filter((el) =>
      /data:|var\(--soreno-image-/.test(el.style?.backgroundImage ?? ""),
    );
    if (fonts.size || images.length) {
      // The stylesheet photo replaces the inline one only if no other matching rule can override it.
      const same = new Set<HTMLElement>();
      const other = new Set<HTMLElement>();
      for (const rule of rules()) {
        if (rule instanceof CSSFontFaceRule && active(rule))
          fonts.delete(stored(rule.cssText));
        if (!(rule instanceof CSSStyleRule) || !images.length) continue;
        const image = rule.style.getPropertyValue("background-image");
        if (!image) continue;
        for (const el of images)
          if (el.matches(rule.selectorText))
            (!rule.parentRule &&
            active(rule) &&
            resolves(el.style.backgroundImage, image, shared)
              ? same
              : other
            ).add(el);
      }
      for (const el of images)
        if (same.has(el) && !other.has(el))
          el.style.removeProperty("background-image");
    }
    group(node);
    for (const font of fonts) {
      const style = doc.createElement("style");
      style.textContent = font;
      doc.head.append(style);
    }
    save(source, node, extra);
  }

  function destination({
    x,
    y,
    local,
  }: {
    x: number;
    y: number;
    local: boolean;
  }) {
    let ref: Element | null | undefined = hit(x, y);
    if (local && selected?.contains(ref)) return null;
    if (local && selected && ref && selected.parentElement!.contains(ref)) {
      const parent = selected.parentElement!;
      if (ref === parent) {
        const children = [...parent.children].filter(
          (child) => !child.matches(hidden),
        );
        const layout = getComputedStyle(parent);
        const row =
          layout.display.includes("flex") &&
          layout.flexDirection.startsWith("row");
        ref =
          children.find((child) => {
            const box = child.getBoundingClientRect();
            return row ? box.right >= x : box.bottom >= y;
          }) ?? children[children.length - 1];
      } else {
        while (ref.parentElement !== parent) ref = ref.parentElement!;
      }
    } else if (ref) {
      ref = ref.closest("li, article, aside, [role='listitem'], tr") || ref;
      while (
        ref.parentElement !== document.body &&
        getComputedStyle(ref).display === "inline"
      )
        ref = ref.parentElement!;
    }
    if (!ref) {
      const children = [...document.body.children].filter(
        (child) => !child.matches(hidden),
      );
      ref =
        children.find((child) => child.getBoundingClientRect().bottom >= y) ??
        children[children.length - 1];
    }
    if (local && (ref === selected || selected?.contains(ref))) return null;
    const box = (ref || document.body).getBoundingClientRect();
    const layout = getComputedStyle(ref?.parentElement || document.body);
    const horizontal =
      layout.display.includes("flex") && layout.flexDirection.startsWith("row");
    const before = horizontal
      ? x < box.left + box.width / 2
      : y < box.top + box.height / 2;
    const rect = horizontal
      ? {
          left: (before ? box.left : box.right) - inverse,
          top: box.top,
          width: 2 * inverse,
          height: box.height,
        }
      : {
          left: box.left,
          top: (before || !ref ? box.top : box.bottom) - inverse,
          width: box.width,
          height: 2 * inverse,
        };
    return { ref, before, rect };
  }
  function drop(data: Extract<DesignBlockCommand, { type: "drag" | "drop" }>) {
    const { x, y, preview } = data;
    const free = data.local && preview.free;
    const dest = free ? null : destination(data);
    const dragging = data.type === "drag";
    place(line, dragging && dest ? dest.rect : null);
    place(
      ghost,
      dragging
        ? { ...preview, left: x + preview.left, top: y + preview.top }
        : null,
    );
    if (dragging) return;
    if ((!dest && !free) || (data.local && !selected))
      return send({ type: "cancel" });
    const source = original();
    const { doc } = source;
    const extra = { move: data.serial };
    // Without a destination here, the drop is free.
    if (!dest) {
      const node = twin(doc, selected!);
      if (!node) return send({ type: "cancel" });
      const box = selected!.getBoundingClientRect();
      const dx = Math.round(x + preview.left - box.left);
      const dy = Math.round(y + preview.top - box.top);
      const transform = getComputedStyle(selected!).transform;
      const matrix = new DOMMatrix(
        transform === "none" ? undefined : transform,
      );
      matrix.m41 += dx;
      matrix.m42 += dy;
      (node as HTMLElement).style.transform = matrix.toString();
      return save(source, node, extra);
    }
    const ref = dest.ref && twin(doc, dest.ref);
    if (dest.ref && !ref) return send({ type: "cancel" });
    if (!data.local)
      return paste(
        source,
        data.block,
        ref,
        dest.before,
        extra,
        preview.free && { left: x + preview.left, top: y + preview.top },
      );
    const node = twin(doc, selected!);
    if (
      !ref ||
      !node ||
      node.contains(ref) ||
      (dest.before ? ref.previousElementSibling : ref.nextElementSibling) ===
        node
    )
      return send({ type: "cancel" });
    const from = node.parentElement;
    if (dest.before) ref.before(node);
    else ref.after(node);
    // A reorder keeps its parent's structure; only a new parent can lose it on reload.
    if (node.parentElement !== from && lost(doc, node.parentElement!))
      return send({ type: "cancel" });
    save(source, node, extra);
  }
  function restore() {
    const { scroll, path, reveal } = restoring!;
    restoring = null;
    // Only resuming inits restore: they carry a scroll.
    for (const [steps, left, top] of scroll!) {
      const container = steps ? at(document, steps) : window;
      container?.scrollTo({ left, top, behavior: "instant" });
    }
    const node = path && at(document, path);
    if (node) {
      // A pointer drop sets the position; revealing overflow would pan the whole frame.
      if (reveal)
        node.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        });
      select(node, true);
      // The load event can precede the first layout: computed sizes then read "auto".
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (selected === node) select(node, true);
        }),
      );
    }
    send({ type: "ready" });
  }
  port.onmessage = ({ data }: MessageEvent<DesignBlockCommand>) => {
    switch (data.type) {
      case "init":
        html = data.html;
        if (!data.scroll) return send({ type: "ready" });
        restoring = data;
        // Images above the drop can still change the scroll range.
        if (document.readyState === "complete") restore();
        else addEventListener("load", restore, { once: true });
        return;
      case "clear":
        // Another frame was selected before this one loaded: only its scroll comes back.
        if (restoring) restoring.path = null;
        abort();
        selected = null;
        observer.disconnect();
        follow();
        return;
      case "transfer": {
        if (!selected) return send({ type: "cancel" });
        const { doc, positions } = original();
        const node = twin(doc, selected);
        if (!node) return send({ type: "cancel" });
        const block = snapshot(node);
        node.remove();
        send({
          type: "transfer",
          serial: data.serial,
          block,
          without: serialize(doc),
          scroll: scrollPosition(positions),
        });
        return;
      }
      case "end":
        press = null;
        return follow();
      case "hide":
        place(ghost, null);
        return place(line, null);
      case "zoom":
        if (!(data.scale > 0)) return;
        inverse = 1 / data.scale;
        outlines();
        if (editing) editing.style.outline = `${inverse}px solid #2f5ec4`;
        return follow();
      case "drag":
      case "drop":
        // Never into a text being typed: its document is kept until the edit ends.
        if (!editing) return drop(data);
        if (data.type === "drop") send({ type: "cancel" });
        return;
    }
    if (editing) return;
    if (data.type === "paste") {
      const source = original();
      // Only assets the block carries: the destination may already reference others.
      const hashes = new Set(
        Array.from(
          [data.block.html, ...data.block.fonts]
            .join(" ")
            .matchAll(/soreno-asset:([a-f0-9]{64})/g),
          ([, hash]) => hash,
        ),
      );
      const reference = selected && twin(source.doc, selected);
      if (selected && !reference) return send({ type: "cancel" });
      return paste(source, data.block, reference, false, {
        source: { boardId: data.boardId, hashes: [...hashes] },
      });
    }
    if (!selected) return;
    if (data.type === "revert") return revert();
    if (data.type === "style") {
      const changes = styleChanges(data.changes);
      if (Object.keys(changes).length)
        (data.commit ? commit : preview)(changes);
      return;
    }
    if (data.type === "parent")
      return select(
        selected.parentElement === document.body
          ? selected
          : selected.parentElement,
      );
    if (data.type === "text") return editText(textIn(selected));
    const source = original();
    const { doc } = source;
    const node = twin(doc, selected);
    if (!node) return;
    switch (data.type) {
      case "copy":
        return send({ type: "copy", block: snapshot(node) });
      case "delete":
        node.remove();
        return save(source, null);
      case "duplicate": {
        // Renamed IDs no longer match #id rules: the copy carries its rendered style instead.
        if (node.id || node.querySelector("[id]"))
          return paste(source, snapshot(node, true), node, false);
        const copy = node.cloneNode(true) as Element;
        insertCopy(doc, copy, node, false);
        return save(source, copy);
      }
      case "before":
      case "after": {
        const previous = data.type === "before";
        const neighbor = sibling(
          node,
          previous ? "previousElementSibling" : "nextElementSibling",
        );
        if (!neighbor) return;
        if (previous) neighbor.before(node);
        else neighbor.after(node);
        return save(source, node);
      }
    }
  };

  addEventListener(
    "pointerdown",
    (event) => {
      clicked = false;
      // The port queues the first gesture even if the original HTML is still in transit.
      if (event.button || !event.isPrimary || editing) return;
      event.preventDefault();
      const spec = zones.get(event.target as HTMLElement);
      if (spec && selected) return startGrab(event, spec);
      const element = hit(event.clientX, event.clientY);
      press = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        free: event.altKey,
        element,
      };
      (event.target as Element).setPointerCapture(event.pointerId);
    },
    true,
  );
  addEventListener("pointermove", (event) => {
    if (grab) {
      if (!grab.done && event.pointerId === grab.id) resize(event);
      return;
    }
    if (editing) return;
    const { clientX: x, clientY: y } = event;
    if (!press) {
      if (event.buttons & 1) {
        place(hover, null);
        return send({ type: "drag", x, y });
      }
      const element = hit(x, y);
      const over =
        zones.has(event.target as HTMLElement) ||
        !!(element && selected?.contains(element));
      if (over !== near) {
        near = over;
        follow();
      }
      place(hover, element !== selected && element?.getBoundingClientRect());
      return;
    }
    if (event.pointerId !== press.id || !press.element) return;
    if (!press.dragging) {
      if (Math.hypot(x - press.x, y - press.y) < 5) return;
      press.dragging = true;
      revert();
      select(selected?.contains(press.element) ? selected : press.element);
      const box = selected!.getBoundingClientRect();
      send({
        type: "start",
        preview: {
          left: box.left - press.x,
          top: box.top - press.y,
          width: box.width,
          height: box.height,
          free:
            press.free ||
            ["absolute", "fixed"].includes(
              getComputedStyle(selected!).position,
            ),
        },
      });
    }
    send({ type: "drag", x, y });
  });
  addEventListener("pointerup", (event) => {
    if (grab) {
      if (event.pointerId !== grab.id) return;
      const { changes, done } = grab;
      grab = null;
      place(badge, null);
      if (done) return;
      if (changes) return commit(changes);
      // A click without a drag selects what the handle covers, as without handles.
      select(hit(event.clientX, event.clientY));
      clicked = true;
      return;
    }
    // shortcut: a release delivered here mid-edit can leave a drag pending; cancel explicitly if a WebView bypasses capture.
    if (editing || !event.isPrimary || event.button) return;
    if (!press || press.dragging)
      send({ type: "drop", x: event.clientX, y: event.clientY });
    else {
      select(press.element);
      clicked = true;
    }
    press = null;
    follow();
  });
  function cancel() {
    if (grab) letGo();
    if (press?.dragging) send({ type: "cancel" });
    press = null;
    follow();
  }
  addEventListener("lostpointercapture", () => {
    if (grab) letGo();
    press = null;
    follow();
  });
  addEventListener("pointercancel", cancel);
  addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || editing) return;
    if (grab) abort();
    else if (press) cancel();
    else send({ type: "exit" });
  });
  addEventListener(
    "click",
    (event) => {
      if (editing) return;
      event.preventDefault();
      // Not on a double click's second press: the canvas taking focus would close its text editor.
      if (clicked && event.detail === 1) send({ type: "focus" });
      clicked = false;
    },
    true,
  );
  addEventListener("dblclick", (event) => {
    const zone = zones.get(event.target as HTMLElement);
    if (editing || !selected || (zone && zone.kind !== "padding")) return;
    const { clientX: x, clientY: y } = event;
    // Padding strips cover the text of a block without padding: look through them.
    if (zone) for (const z of zones.keys()) z.style.pointerEvents = "none";
    const text =
      document.caretPositionFromPoint?.(x, y)?.offsetNode ??
      document.caretRangeFromPoint?.(x, y)?.startContainer;
    const target = zone ? document.elementFromPoint(x, y) : event.target;
    if (zone) for (const z of zones.keys()) z.style.pointerEvents = "auto";
    editText(
      text?.nodeType === Node.TEXT_NODE &&
        selected.contains(text) &&
        !text.parentElement!.closest("svg, select, textarea")
        ? (text as Text)
        : ((target && textIn(target as Node)) ?? textIn(selected)),
    );
  });
  document.addEventListener("mouseleave", () => {
    near = false;
    follow();
  });
  document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent =
      "body, body * {cursor: grab !important; user-select: none; touch-action: none} body *:disabled {pointer-events:none !important} body [contenteditable=plaintext-only] {cursor:text !important;user-select:text}";
    document.documentElement.append(
      style,
      overlay,
      hover,
      ghost,
      line,
      ...zones.keys(),
      badge,
    );
    parent.postMessage({ type: "soreno-blocks", token }, "*", [port2]);
  });
})();
