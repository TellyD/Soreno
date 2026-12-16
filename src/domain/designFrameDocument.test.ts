// @ts-expect-error jsdom ships no type declarations in this repo.
import { JSDOM } from "jsdom";
import { transformWithEsbuild } from "vite";
import { afterEach, expect, it } from "vitest";
import pickerSource from "../components/design/framePicker.ts?raw";
import blocksSource from "../components/design/frameBlocks.ts?raw";
import { designFrameDocument, designFramePick } from "./designFrameDocument";

// As the frames run them: compiled alone, like the `frameScripts` Vite plugin does.
const [framePicker, frameBlocks] = await Promise.all(
  [pickerSource, blocksSource].map(
    async (source) => (await transformWithEsbuild(source, "frame.ts")).code,
  ),
);

it("keeps inline scripts blocked by default, allows them when enabled, and always blocks loads and form actions", () => {
  const picker = "http://localhost:1420/src/components/design/framePicker.ts";
  const html =
    '  <!DOCTYPE html>\n<html><img src="https://example.com/x.png"><script>alert(1)</script>';
  const staticDoc = designFrameDocument(html, picker, "dark");
  expect(staticDoc).toMatch(
    /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src (\S+);/,
  );
  // The static policy names the picker alone: inline scripts stay blocked in previews.
  expect(staticDoc).toContain(`script-src ${picker};`);
  expect(staticDoc).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  expect(staticDoc).toContain("form-action 'none'");
  expect(staticDoc).toContain(`<script src="${picker}"`);
  expect(staticDoc).toMatch(/<!doctype/gi);
  expect(staticDoc.match(/<!doctype/gi)).toHaveLength(1);
  expect(staticDoc.match(/<base target="_blank">/g)).toHaveLength(1);

  const interactiveDoc = designFrameDocument(html, picker, "dark", true);
  expect(interactiveDoc).toContain(`script-src ${picker} 'unsafe-inline';`);
  expect(interactiveDoc).not.toContain("'unsafe-eval'");
  expect(interactiveDoc).toContain("default-src 'none';");
  expect(interactiveDoc).toContain("form-action 'none'");
});

it("resolves repeated assets only at render time and limits their use to board images and fonts", () => {
  const hash = "ab".repeat(32);
  const base = "design-media://localhost/3f9a0c2e7b1d4e8fa6c5b2d1e0f9a8b7/";
  const html = `<img src='soreno-asset:${hash}'><style>body{background:url(soreno-asset:${hash})}</style>`;
  const doc = new JSDOM(
    designFrameDocument(
      html,
      "tauri://localhost/picker.js",
      "light",
      true,
      base,
    ),
  ).window.document;
  const policy = doc.querySelector("meta").content;
  expect(policy).toContain(`img-src data: ${base}; font-src data: ${base};`);
  expect(policy).not.toMatch(/script-src[^;]*design-media/);
  expect(doc.querySelector("img").src).toBe(base + hash);
  expect(doc.querySelector("style").textContent).toContain(
    `url(${base}${hash})`,
  );
});

type Block = { html: string; fonts: string[] };
type Report = {
  type: string;
  html: string;
  block: Block;
  selection?: {
    style: {
      label: string;
      computed: Record<string, string>;
      inline: Record<string, string>;
    };
  } | null;
  move?: number;
  source?: { boardId: string; hashes: string[] };
};
const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

/** A frame running the block editor; `html` is the stored document, `live` its rendering. */
function blockFrame(live: string, html = live, assets = "") {
  const { window } = new JSDOM(live, { runScripts: "outside-only" });
  const channel = new MessageChannel();
  opened.push(() => {
    channel.port1.close();
    channel.port2.close();
    window.close();
  });
  const style = window.document.createElement("style");
  style.textContent = "@font-face {font-family: x} a {}";
  window.document.head.append(style);
  const [fontRule, styleRule] = style.sheet.cssRules;
  style.remove();
  Object.assign(window, {
    // jsdom parses these rules but doesn't expose all their constructors globally.
    CSSFontFaceRule: fontRule.constructor,
    CSSStyleRule: styleRule.constructor,
    CSS: { escape: (value: string) => value },
    matchMedia: (query: string) => ({ matches: !query.includes("print") }),
    MessageChannel: class {
      constructor() {
        return channel;
      }
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    postMessage() {},
  });
  // jsdom has no layout: a box starts at its declared offsets.
  window.Element.prototype.getBoundingClientRect = function () {
    const css = window.getComputedStyle(this);
    const left = parseFloat(css.left) || 0;
    const top = parseFloat(css.top) || 0;
    return { left, top, right: left, bottom: top, width: 0, height: 0 };
  };
  window.Element.prototype.setPointerCapture = () => {};
  window.document.elementFromPoint = () => null;
  Object.defineProperty(window.document, "currentScript", {
    value: { dataset: { token: "editor", assets } },
  });
  window.eval(frameBlocks);
  const port = channel.port2;
  let resolve: ((report: Report) => void) | undefined;
  let picked: ((report: Report) => void) | undefined;
  port.onmessage = ({ data }: MessageEvent<Report>) => {
    if (data.type === "select") picked?.(data);
    else if (data.type !== "ready") resolve?.(data);
  };
  port.postMessage({ type: "init", html });
  return {
    document: window.document,
    parse: (text: string) =>
      new window.DOMParser().parseFromString(text, "text/html"),
    /** Resolves with the selection's report. */
    select(element: unknown) {
      const report = new Promise<Report>((done) => (picked = done));
      window.document.elementFromPoint = () => element;
      for (const type of ["pointerdown", "pointerup"])
        window.document.body.dispatchEvent(
          Object.assign(
            new window.Event(type, { bubbles: true, cancelable: true }),
            {
              button: 0,
              isPrimary: true,
              pointerId: 1,
              clientX: 0,
              clientY: 0,
            },
          ),
        );
      return report;
    },
    reply(message: object) {
      return new Promise<Report>((done) => {
        resolve = done;
        port.postMessage(message);
      });
    },
  };
}

it("pastes a copied card under the frame limit, reusing the destination's fonts and photo unless a rule can override it", async () => {
  const photo = `url("data:image/png;base64,${"A".repeat(90000)}")`;
  const font = `@font-face {font-family: Example; src: url("data:font/woff2;base64,${"B".repeat(20000)}");}`;
  const [photoHash, fontHash, otherHash] = ["ab", "cd", "ef"].map((pair) =>
    pair.repeat(32),
  );
  const base = "design-media://localhost/source/";
  const card = (assets: string) =>
    `<html><head><style>${font}@font-face {font-family: Example; src: url("${assets}${fontHash}");} aside {font-family: Example} .people {background-image: ${photo}}</style></head><body><aside><img src="${assets}${photoHash}"><span class="people"></span></aside></body></html>`;
  const source = blockFrame(card(base), card("soreno-asset:"), base);
  source.select(source.document.querySelector("aside"));
  const { block } = await source.reply({ type: "copy" });
  const destination = (rules: string, body = "") =>
    `<html><head><style>${font}.people {background-image: ${photo}}${rules}</style></head><body${body}><main>${"x".repeat(350000)}<img src="soreno-asset:${otherHash}"></main></body></html>`;

  const target = blockFrame(destination(""));
  const change = await target.reply({ type: "paste", boardId: "cards", block });
  // Only the assets the card carries, not those already in the destination.
  expect(change.source).toEqual({
    boardId: "cards",
    hashes: [photoHash, fontHash],
  });
  expect(new TextEncoder().encode(change.html).length).toBeLessThan(512 * 1024);
  expect(change.html.match(/data:font/g)).toHaveLength(1);
  expect(change.html.match(/data:image/g)).toHaveLength(1);
  expect(change.html).toContain(`soreno-asset:${fontHash}`);
  expect(
    target.parse(change.html).querySelector("aside .people"),
  ).not.toBeNull();

  const overridden = blockFrame(
    destination(
      ".contrast .people {background-image: none}",
      ' class="contrast"',
    ),
  );
  const kept = await overridden.reply({
    type: "paste",
    boardId: "cards",
    block,
  });
  expect(kept.html.match(/data:image/g)).toHaveLength(2);
});

/** The image an element shows inline, through the custom property an ancestor defines. */
function inlineImage(element: HTMLElement) {
  const value = element.style.getPropertyValue("background-image");
  const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (!name) return value;
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const defined = at.style.getPropertyValue(name);
    if (defined) return defined;
  }
  return value;
}

it("reuses a destination's photo repeated in a pasted block, carries other repeats once, and copies its parent without nesting them", async () => {
  const photo = `url("data:image/png;base64,${"A".repeat(90000)}")`;
  const icon = `url("data:image/png;base64,${"C".repeat(2000)}")`;
  const source = blockFrame(
    `<style>.tile {background-image: ${photo}} .icon {background-image: ${icon}}</style><aside>${'<span class="tile"></span>'.repeat(6)}${'<i class="icon"></i>'.repeat(3)}</aside>`,
  );
  source.select(source.document.querySelector("aside"));
  const { block } = await source.reply({ type: "copy" });
  expect(block.html.match(/data:image/g)).toHaveLength(2);
  const page = (body: string) =>
    `<html><head><style>.tile {background-image: ${photo}}</style></head><body><p>${"x".repeat(350000)}</p>${body}</body></html>`;
  const expectImages = (html: string, parse: (text: string) => Document) => {
    // The destination's photo, and the icon once.
    expect(new TextEncoder().encode(html).length).toBeLessThan(512 * 1024);
    expect(html.match(/data:image/g)).toHaveLength(2);
    for (const el of parse(html).querySelectorAll<HTMLElement>(".icon"))
      expect(inlineImage(el)).toBe(icon);
  };

  const target = blockFrame(page("<main><h2>Team</h2></main>"));
  target.select(target.document.querySelector("h2"));
  const { html } = await target.reply({ type: "paste", boardId: "b", block });
  expectImages(html, target.parse);

  // Copying the pasted block's parent: one variable per image, each resolving to its URL.
  const pasted = blockFrame(html);
  pasted.select(pasted.document.querySelector("main"));
  const { block: parent } = await pasted.reply({ type: "copy" });
  expect(parent.html.match(/data:image/g)).toHaveLength(2);
  const copy = pasted.parse(parent.html);
  for (const el of copy.querySelectorAll<HTMLElement>(".tile"))
    expect(inlineImage(el)).toBe(photo);
  for (const el of copy.querySelectorAll<HTMLElement>(".icon"))
    expect(inlineImage(el)).toBe(icon);

  const again = blockFrame(page(""));
  const repasted = await again.reply({
    type: "paste",
    boardId: "b",
    block: parent,
  });
  expectImages(repasted.html, again.parse);
});

it("pastes a photo referenced thousands of times and an SVG using a color variable without copying them per use", async () => {
  const photo = `url("data:image/png;base64,${"A".repeat(256 * 1024)}")`;
  const icon = `url("data:image/svg+xml,%3Csvg fill=%27var(--color)%27/%3E")`;
  const layers = Array(9000).fill("var(--soreno-image-0)").join(", ");
  const html = `<div style='--soreno-image-0: ${photo}; --soreno-image-1: ${icon}'><i style="background-image: ${layers}"></i><b style="background-image: var(--soreno-image-1)"></b><b style="background-image: var(--soreno-image-1)"></b></div>`;
  expect(new TextEncoder().encode(html).length).toBeLessThan(512 * 1024);

  const target = blockFrame("<main></main>");
  const change = await target.reply({
    type: "paste",
    boardId: "b",
    block: { html, fonts: [] },
  });
  expect(new TextEncoder().encode(change.html).length).toBeLessThan(512 * 1024);
  expect(change.html.match(/data:image\/png/g)).toHaveLength(1);
  const doc = target.parse(change.html);
  const icons = doc.querySelectorAll("b");
  expect(icons).toHaveLength(2);
  for (const el of icons) expect(inlineImage(el)).toBe(icon);

  // A root without any style.
  const plain = await blockFrame("<main></main>").reply({
    type: "paste",
    boardId: "b",
    block: { html: "<p>Plain</p>", fonts: [] },
  });
  expect(plain.html).toContain("<p>Plain</p>");
});

it("carries only the fonts shown on screen and reuses only what the destination shows there", async () => {
  const photo = `url("data:image/png;base64,${"A".repeat(2000)}")`;
  const face = (family: string, letter: string) =>
    `@font-face {font-family: ${family}; src: url("data:font/woff2;base64,${letter.repeat(2000)}");}`;
  const source = blockFrame(
    `<style>@media screen {${face("Shown", "S")}} @media print {${face("Printed", "P")}} aside {font-family: Shown, Printed} .people {background-image: ${photo}}</style><aside><span class="people"></span></aside>`,
  );
  source.select(source.document.querySelector("aside"));
  const { block } = await source.reply({ type: "copy" });
  expect(block.fonts.join()).toContain("Shown");
  expect(block.fonts.join()).not.toContain("Printed");

  const target = blockFrame(
    `<html><head><style>@media print {${face("Shown", "S")}}</style><style id="photos">.people {background-image: ${photo}}</style></head><body><main></main></body></html>`,
  );
  target.document.getElementById("photos").sheet.disabled = true;
  const { html } = await target.reply({ type: "paste", boardId: "b", block });
  expect(html.match(/data:font/g)).toHaveLength(2);
  expect(html.match(/data:image/g)).toHaveLength(2);
});

it("refuses a row pasted or dropped outside a table, and pastes it into another table", async () => {
  const source = blockFrame(
    "<table><tbody><tr><td>Alice</td><td><button>Edit</button></td></tr></tbody></table>",
  );
  source.select(source.document.querySelector("td"));
  const { block } = await source.reply({ type: "copy" });

  const outside = blockFrame("<main><div>Bob</div></main>");
  outside.select(outside.document.querySelector("div"));
  expect(await outside.reply({ type: "paste", boardId: "b", block })).toEqual({
    type: "cancel",
  });

  const table = blockFrame(
    "<table><tbody><tr><td>Bob</td></tr></tbody></table>",
  );
  table.select(table.document.querySelector("td"));
  const { html } = await table.reply({ type: "paste", boardId: "b", block });
  const rows = table.parse(html).querySelectorAll("tr");
  expect(Array.from(rows, (row: Element) => row.textContent)).toEqual([
    "Bob",
    "AliceEdit",
  ]);

  const local = blockFrame(
    "<table><tbody><tr><td>Alice</td></tr></tbody></table><div>Bob</div>",
  );
  local.select(local.document.querySelector("tr"));
  local.document.elementFromPoint = () => local.document.querySelector("div");
  expect(
    await local.reply({
      type: "drop",
      local: true,
      serial: 1,
      x: 0,
      y: 0,
      preview: { left: 0, top: 0, width: 0, height: 0, free: false },
    }),
  ).toEqual({ type: "cancel" });
});

it("drops a fixed block dragged from another frame where it is released", async () => {
  const source = blockFrame(
    '<nav style="position: fixed; left: 1000px; top: 20px; width: 100px">Menu</nav>',
  );
  source.select(source.document.querySelector("nav"));
  const { block } = await source.reply({ type: "transfer", serial: 7 });
  const target = blockFrame("<main>Phone</main>");
  const change = await target.reply({
    type: "drop",
    local: false,
    serial: 7,
    x: 50,
    y: 60,
    preview: { left: -10, top: -5, width: 100, height: 40, free: true },
    block,
  });
  expect(change.move).toBe(7);
  // Same board: nothing to import.
  expect(change.source).toBeUndefined();
  const nav = target.parse(change.html).querySelector("nav");
  expect([nav.style.left, nav.style.top]).toEqual(["40px", "55px"]);
});

it("copies hidden menus, unfilled shapes and authored sizes as they render", async () => {
  const source = blockFrame(
    '<style>.menu {display: none} path {fill: none}</style><nav><ul class="menu"><li>Settings</li></ul><svg><path d="M0 0h9"></path></svg></nav>',
  );
  source.select(source.document.querySelector("nav"));
  const { block } = await source.reply({ type: "copy" });
  const copy = source.parse(block.html);
  expect(copy.querySelector(".menu").style.getPropertyValue("display")).toBe(
    "none",
  );
  expect(copy.querySelector("path").style.getPropertyValue("fill")).toBe(
    "none",
  );

  const sized = blockFrame(
    '<style>.card {width: 50%} .avatar {width: 40px; height: 40px}</style><section class="card"><span class="avatar"></span><p>Text</p><img src="data:image/png;base64,AA"></section>',
  );
  // jsdom has no layout: every box resolves to 640px, as a laid-out page would report.
  const view = sized.document.defaultView!;
  const computed = view.getComputedStyle.bind(view);
  view.getComputedStyle = (element: Element) => {
    const css = computed(element);
    return new Proxy(css, {
      get: (target, key) =>
        key === "getPropertyValue"
          ? (name: string) =>
              name === "width" ? "640px" : target.getPropertyValue(name)
          : Reflect.get(target, key),
    });
  };
  sized.select(sized.document.querySelector("section"));
  const { block: card } = await sized.reply({ type: "copy" });
  const pasted = sized.parse(card.html);
  // Only a media keeps its rendered size: the rest follows its new container.
  expect(
    ["section", ".avatar", "p", "img"].map(
      (selector) => pasted.querySelector(selector).style.width,
    ),
  ).toEqual(["50%", "40px", "", "640px"]);
});

it("duplicates an element with an id without losing its #id style, its templates or copying global rules", async () => {
  const frame = blockFrame(
    '<style>#card {padding: 24px} #title {margin: 0}</style><div id="card"><h1 id="title">Hi</h1><template><p>Later</p></template></div>',
  );
  frame.select(frame.document.querySelector("#card"));
  const { html } = await frame.reply({ type: "duplicate" });
  const doc = frame.parse(html);
  expect(doc.querySelector("#card-2").style.getPropertyValue("padding")).toBe(
    "24px",
  );
  // #title no longer matches the copy: its zero margin must override the heading's native one.
  expect(doc.querySelector("#title-2").style.getPropertyValue("margin")).toBe(
    "0px",
  );
  expect(doc.querySelector("#card-2 template").innerHTML).toBe("<p>Later</p>");
  expect(doc.querySelectorAll("style")).toHaveLength(1);
});

it("reports the selected block's style, previews changes reversibly and saves committed ones", async () => {
  const frame = blockFrame(
    '<style>p {margin-top: 10px}</style><p class="lead" style="color: red; padding-top: 4px">Hi</p>',
  );
  const p = frame.document.querySelector("p")!;
  const { selection } = await frame.select(p);
  expect(selection!.style.label).toBe("p.lead");
  expect(selection!.style.inline).toEqual({
    color: "red",
    "padding-top": "4px",
  });
  expect(selection!.style.computed["margin-top"]).toBe("10px");

  // A preview changes only the rendering: the next report is the copy, not a change.
  frame.reply({
    type: "style",
    changes: { "padding-top": "30px" },
    commit: false,
  });
  expect((await frame.reply({ type: "copy" })).type).toBe("copy");
  expect(p.style.paddingTop).toBe("30px");
  frame.reply({ type: "revert" });
  await frame.reply({ type: "copy" });
  expect(p.getAttribute("style")).toBe("color: red; padding-top: 4px");

  const { html } = await frame.reply({
    type: "style",
    changes: { "margin-left": "12px", color: "", background: "blue" },
    commit: true,
  });
  const saved = frame.parse(html).querySelector("p")!;
  expect(saved.getAttribute("style")).toBe(
    "padding-top: 4px; margin-left: 12px;",
  );
});

it("takes only well-formed picker reports", () => {
  expect(
    designFramePick({
      type: "soreno-frame-pick",
      path: "main > button",
      html: "x".repeat(3000),
    }),
  ).toEqual({
    type: "pick",
    target: { selector: "main > button", outerHTML: "x".repeat(2048) },
  });
  // The page itself stands for the whole frame.
  expect(designFramePick({ type: "soreno-frame-pick", path: "" })).toEqual({
    type: "pick",
    target: null,
  });
  expect(designFramePick({ type: "other", path: "a" })).toBeNull();
  expect(designFramePick("soreno-frame-pick")).toBeNull();
  expect(
    designFramePick({ type: "soreno-frame-zoom", deltaY: -3, x: 10, y: 20 }),
  ).toEqual({ type: "zoom", deltaY: -3, x: 10, y: 20 });
  expect(
    designFramePick({ type: "soreno-frame-zoom", deltaY: -3, x: 10, y: "20" }),
  ).toBeNull();
  expect(designFramePick({ type: "soreno-frame-escape" })).toEqual({
    type: "escape",
  });
});

it("relays Escape only when the prototype did not cancel it, even from handlers added on DOMContentLoaded", async () => {
  const dom = new JSDOM("<!DOCTYPE html><body><p>proto</p></body>", {
    runScripts: "outside-only",
  });
  const window = dom.window;
  try {
    const posted: unknown[] = [];
    // The top frame is its own parent, so the picker's parent.postMessage lands here.
    window.postMessage = (data: unknown) => posted.push(data);
    // Rendezvous on the real timer: the prototype below swaps window.setTimeout.
    const nativeSetTimeout = window.setTimeout.bind(window);
    Object.assign(window, { RTCPeerConnection: function () {} });
    const loaded = new Promise((resolve) =>
      window.document.addEventListener("DOMContentLoaded", resolve),
    );
    window.eval(framePicker);
    expect(Reflect.get(window, "RTCPeerConnection")).toBeUndefined();
    expect(
      Object.getOwnPropertyDescriptor(window, "RTCPeerConnection")
        ?.configurable,
    ).toBe(false);
    // Same names as the picker's locals: a leak out of its IIFE would throw a redeclaration error.
    window.eval(`
      let mode = "open";
      let selected = 1;
      window.modalOpen = true;
      // A synchronous timer would run the picker's check before this handler cancels Escape.
      window.setTimeout = (fn) => { fn(); return 0; };
      document.addEventListener("DOMContentLoaded", () => {
        addEventListener("keydown", (e) => {
          if (e.key === "Escape" && window.modalOpen) e.preventDefault();
        });
      });
    `);
    await loaded;
    const setMode = (mode: string) =>
      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: { type: "soreno-frame-mode", mode },
          source: window,
        }),
      );
    const escape = async () => {
      window.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          key: "Escape",
          cancelable: true,
        }),
      );
      await new Promise((resolve) => nativeSetTimeout(resolve, 0));
    };

    setMode("interact");
    await escape();
    expect(posted).toEqual([]);

    window.modalOpen = false;
    await escape();
    expect(posted).toEqual([{ type: "soreno-frame-escape" }]);

    setMode("canvas");
    await escape();
    expect(posted).toHaveLength(1);
  } finally {
    window.close();
  }
});
