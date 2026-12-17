// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesignFrame, DesignTarget } from "../../domain/design";
import { DESIGN_ZOOM_STEP } from "../../domain/designCanvas";
import { clearNotifications, getNotifications } from "../../notifications";
import { button } from "../ui/testButton";
import { stubModalSelector } from "../ui/testTopLayer";
import { setInputValue } from "../ui/testInput";
import { DesignCanvas } from "./DesignCanvas";

vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: "light" }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.setPointerCapture = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

// jsdom has no PointerEvent: its pointer fields are set on a mouse event.
const pointer = (
  type: string,
  target: Element,
  clientX: number,
  clientY: number,
  { pointerId, pointerType, ...options }: PointerEventInit = {},
) =>
  act(() => {
    target.dispatchEvent(
      Object.assign(
        new MouseEvent(type, { bubbles: true, clientX, clientY, ...options }),
        { pointerId, pointerType },
      ),
    );
  });

function keyboard(
  type: "keydown" | "keyup",
  target: Element,
  init: KeyboardEventInit,
) {
  const event = new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function makeFrame(
  id: string,
  overrides: Partial<DesignFrame> = {},
): DesignFrame {
  return {
    boardId: "b",
    id,
    title: id,
    html: "",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
    ...overrides,
  };
}

type EditorProps = Extract<
  ComponentProps<typeof DesignCanvas>,
  { readOnly?: false }
>;

function renderEditor(
  props: Pick<EditorProps, "frames" | "viewKey"> & Partial<EditorProps>,
  key?: string,
) {
  root.render(
    <DesignCanvas
      key={key}
      target={{ kind: "board" }}
      onTargetChange={vi.fn()}
      mode="canvas"
      onModeChange={vi.fn()}
      onFrameChange={vi.fn()}
      onEditHtml={vi.fn()}
      onDuplicate={vi.fn()}
      onPasteFrames={vi.fn()}
      onDelete={vi.fn()}
      {...props}
    />,
  );
}

function viewportSize(width: number, height: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    height,
  );
}

const frameElement = (title: string) =>
  container.querySelector<HTMLElement>(
    `[role="group"][aria-label="${title}"]`,
  )!;
const frameLabel = (title: string) =>
  frameElement(title).querySelector(".design-canvas-frame-label")!;
const world = () =>
  container.querySelector<HTMLElement>(".design-canvas-world")!;
const scale = () =>
  Number(/scale\(([^)]+)\)/.exec(world().style.transform)?.[1]);

it("commits a frame drag once, at its end, in board units", () => {
  const frame = makeFrame("home", {
    title: "Home",
    html: "<p>Hi</p>",
    x: 10,
    y: 20,
  });
  const onFrameChange = vi.fn();
  const renderFrame = (current: DesignFrame) =>
    act(() =>
      renderEditor({
        frames: [current],
        viewKey: "drag",
        target: { kind: "frame", frameIds: ["home"] },
        onFrameChange,
      }),
    );
  renderFrame(frame);
  const label = frameLabel("Home");
  const viewport = container.querySelector('[role="region"]')!;
  pointer("pointerdown", label, 100, 100);
  pointer("pointermove", viewport, 130, 90);
  pointer("pointermove", viewport, 150, 140);
  expect(onFrameChange).not.toHaveBeenCalled();
  pointer("pointerup", viewport, 150, 140);
  const moved = { ...frame, x: 60, y: 60 };
  expect(onFrameChange).toHaveBeenCalledExactlyOnceWith([moved]);
  renderFrame(moved);

  // A resize arriving mid-drag, from the agent say, survives the drag's commit.
  onFrameChange.mockClear();
  pointer("pointerdown", label, 100, 100);
  pointer("pointermove", viewport, 120, 100);
  const resized = { ...moved, width: 900, title: "Renamed" };
  renderFrame(resized);
  pointer("pointermove", viewport, 140, 100);
  pointer("pointerup", viewport, 140, 100);
  expect(onFrameChange).toHaveBeenCalledWith([{ ...resized, x: 100 }]);

  // Back at its origin, a drag changes nothing: the board keeps its frames, the agent's width shows.
  pointer("pointerdown", label, 100, 100);
  pointer("pointermove", viewport, 130, 100);
  const widened = { ...resized, width: 1200 };
  renderFrame(widened);
  pointer("pointermove", viewport, 100, 100);
  pointer("pointerup", viewport, 100, 100);
  expect(onFrameChange).toHaveBeenLastCalledWith([widened]);
  const shown = frameElement("Renamed");
  expect(shown.style.width).toBe("1200px");
  expect(shown.style.left).toBe("60px");
});

it("edits one dimension without moving the frame, and lets Escape discard the edit", () => {
  const frame = makeFrame("home", { title: "Home", x: 10.5, y: -30 });
  const onFrameChange = vi.fn();
  const onTargetChange = vi.fn();
  act(() =>
    renderEditor({
      frames: [frame],
      viewKey: "dimensions",
      target: { kind: "frame", frameIds: ["home"] },
      onTargetChange,
      onFrameChange,
      shortcuts: true,
    }),
  );
  const width = container.querySelector<HTMLInputElement>(
    '[aria-label="design.canvas.width"]',
  )!;
  const edit = (value: string, key: string) =>
    act(() => {
      width.focus();
      setInputValue(width, value);
      width.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  edit("800", "Escape");
  expect(width.value).toBe("400");
  edit("", "Enter");
  edit("300px", "Enter");
  expect(onFrameChange).not.toHaveBeenCalled();
  expect(onTargetChange).not.toHaveBeenCalled();
  edit("5000", "Enter");
  expect(onFrameChange).toHaveBeenCalledExactlyOnceWith([
    { ...frame, width: 4096 },
  ]);
  expect(document.activeElement).toBe(
    container.querySelector('[role="region"]'),
  );
});

it("adds and removes frames with Shift+click, and drags the selection as one", () => {
  const frames = [0, 400, 800].map((x, i) =>
    makeFrame("abc"[i], { x, width: 200, height: 200 }),
  );
  let target: DesignTarget = { kind: "frame", frameIds: ["a"] };
  const onTargetChange = vi.fn((next: DesignTarget) => {
    target = next;
    render();
  });
  const onFrameChange = vi.fn();
  const onDelete = vi.fn();
  const render = () =>
    renderEditor({
      frames,
      viewKey: "multi",
      target,
      onTargetChange,
      onFrameChange,
      onDelete,
    });
  act(render);
  const viewport = container.querySelector('[role="region"]')!;
  const press = (id: string, shiftKey: boolean) =>
    pointer("pointerdown", frameLabel(id), 10, 10, { button: 0, shiftKey });
  press("c", true);
  pointer("pointerup", viewport, 10, 10);
  press("b", true);
  pointer("pointerup", viewport, 10, 10);
  expect(target).toEqual({ kind: "frame", frameIds: ["a", "c", "b"] });
  press("c", true);
  pointer("pointerup", viewport, 10, 10);
  expect(target).toEqual({ kind: "frame", frameIds: ["a", "b"] });
  onFrameChange.mockClear();

  press("b", false);
  pointer("pointermove", viewport, 30, 50);
  pointer("pointerup", viewport, 30, 50);
  expect(onFrameChange).toHaveBeenCalledOnce();
  const moved = onFrameChange.mock.calls[0][0] as DesignFrame[];
  expect(moved.map(({ id, x, y }) => ({ id, x, y }))).toEqual([
    { id: "b", x: 420, y: 40 },
    { id: "a", x: 20, y: 40 },
  ]);
  expect(target).toEqual({ kind: "frame", frameIds: ["a", "b"] });

  // One action for the selection, without moving c.
  onFrameChange.mockClear();
  act(() => button("design.canvas.column", container).click());
  expect(onFrameChange).toHaveBeenCalledExactlyOnceWith([
    { ...frames[1], x: 0, y: 280 },
  ]);

  // A plain click without a drag keeps only the clicked frame.
  press("a", false);
  pointer("pointerup", viewport, 10, 10);
  expect(target).toEqual({ kind: "frame", frameIds: ["a"] });

  // A width typed on a, then a press on b: a's width is validated once, before its field goes.
  onFrameChange.mockClear();
  const width = container.querySelector<HTMLInputElement>(
    '[aria-label="design.canvas.width"]',
  )!;
  act(() => {
    width.focus();
    setInputValue(width, "800");
  });
  press("b", false);
  expect(onFrameChange).toHaveBeenCalledExactlyOnceWith([
    { ...frames[0], width: 800 },
  ]);
  expect(target).toEqual({ kind: "frame", frameIds: ["b"] });
  pointer("pointerup", viewport, 10, 10);
  press("a", false);
  pointer("pointerup", viewport, 10, 10);

  // A deselecting press's release, even outside the canvas, still lets a later focus select the frame.
  press("b", true);
  pointer("pointerup", viewport, 10, 10);
  const capture = vi.mocked(HTMLElement.prototype.setPointerCapture);
  capture.mockClear();
  press("b", true);
  expect(target).toEqual({ kind: "frame", frameIds: ["a"] });
  const captor = capture.mock.contexts[0] as Element | undefined;
  pointer("pointerup", captor ?? document.body, 10, 10);
  act(() => frameElement("b").focus());
  expect(target).toEqual({ kind: "frame", frameIds: ["b"] });

  // Deleting the selection keeps its target: the prompt bar asks for another rather than widening to the board.
  onTargetChange.mockClear();
  keyboard("keydown", frameElement("b"), { key: "Delete" });
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["b"]);
  expect(onTargetChange).not.toHaveBeenCalled();

  // Select all then Delete: one call, one undo step, however many frames.
  onDelete.mockClear();
  keyboard("keydown", viewport, { key: "a", ctrlKey: true });
  keyboard("keydown", viewport, { key: "Delete" });
  expect(target).toEqual({ kind: "frame", frameIds: ["a", "b", "c"] });
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["a", "b", "c"]);
});

it("selects intersecting frames in either direction after zooming and panning, without moving them", () => {
  viewportSize(596, 396);
  const frames = ["a", "b", "c"].map((id, i) =>
    makeFrame(id, { x: i * 400, width: 200, height: 200, z: i }),
  );
  const onFrameChange = vi.fn();
  const onTargetChange = vi.fn();
  const render = (target: DesignTarget) =>
    act(() =>
      renderEditor({
        frames,
        viewKey: "marquee",
        target,
        onTargetChange,
        onFrameChange,
      }),
    );
  const selectedC: DesignTarget = { kind: "frame", frameIds: ["c"] };
  render(selectedC);
  const viewport = container.querySelector('[role="region"]')!;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
    new DOMRect(50, 25, 596, 396),
  );
  pointer("pointerdown", viewport, 100, 100, { button: 1 });
  pointer("pointermove", viewport, 150, 110);
  pointer("pointerup", viewport, 150, 110);
  // At 50%, a starts at (148, 183), b at (348, 183), c at (548, 183).
  pointer("pointerdown", viewport, 460, 300);
  pointer("pointermove", viewport, 240, 240);
  expect(onTargetChange).not.toHaveBeenCalled();
  pointer("pointerup", viewport, 240, 240);
  expect(onTargetChange).toHaveBeenCalledExactlyOnceWith({
    kind: "frame",
    frameIds: ["a", "b"],
  });

  pointer("pointerdown", viewport, 130, 170, { shiftKey: true });
  pointer("pointermove", viewport, 350, 240);
  pointer("pointerup", viewport, 350, 240);
  expect(onTargetChange).toHaveBeenLastCalledWith({
    kind: "frame",
    frameIds: ["a", "b", "c"],
  });

  onTargetChange.mockClear();
  for (const cancel of ["Escape", "pointercancel"]) {
    pointer("pointerdown", viewport, 130, 170);
    pointer("pointermove", viewport, 350, 240);
    if (cancel === "Escape") keyboard("keydown", viewport, { key: "Escape" });
    else pointer("pointercancel", viewport, 350, 240);
    pointer("pointerup", viewport, 350, 240);
  }
  expect(onTargetChange).not.toHaveBeenCalled();
  pointer("pointerdown", viewport, 260, 100);
  pointer("pointermove", viewport, 340, 300);
  pointer("pointerup", viewport, 340, 300);
  expect(onTargetChange).toHaveBeenCalledExactlyOnceWith({ kind: "board" });
  expect(onFrameChange).not.toHaveBeenCalled();

  // Shift adding nothing keeps the target: a picked element or deleted frames do not widen.
  onTargetChange.mockClear();
  for (const target of [
    { kind: "element", frameId: "c", selector: "p", outerHTML: "<p></p>" },
    { kind: "frame", frameIds: ["gone"] },
  ] satisfies DesignTarget[]) {
    render(target);
    pointer("pointerdown", viewport, 260, 100, { shiftKey: true });
    pointer("pointermove", viewport, 340, 300);
    pointer("pointerup", viewport, 340, 300);
  }
  expect(onTargetChange).not.toHaveBeenCalled();

  // Scrolled by a Tab focus, the marquee still maps to the board; the wheel, a pinch and Tab neither move nor retarget it.
  render(selectedC);
  Object.defineProperties(viewport, {
    scrollLeft: { value: 100, configurable: true },
    scrollTop: { value: 50, configurable: true },
  });
  const transform = world().style.transform;
  const frameA = frameElement("a");
  const ab = { kind: "frame", frameIds: ["a", "b"] };
  // Unscrolled, this box would reach a alone on x and no frame on y.
  pointer("pointerdown", viewport, 320, 100);
  pointer("pointermove", viewport, 140, 175);
  for (const shiftKey of [false, true]) {
    const tab = keyboard("keydown", viewport, {
      cancelable: true,
      key: "Tab",
      shiftKey,
    });
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(viewport);
  }
  act(() => {
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
    viewport.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -100, ctrlKey: true }),
    );
    // A touch long press opens no menu, so nothing retargets behind the marquee.
    frameA.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    frameA.focus();
  });
  expect(document.activeElement).toBe(viewport);
  expect(onTargetChange).not.toHaveBeenCalled();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  pointer("pointerup", viewport, 140, 175);
  expect(world().style.transform).toBe(transform);
  expect(onTargetChange).toHaveBeenCalledExactlyOnceWith(ab);

  // Escape after Tab cancels without the focused frame becoming the target.
  onTargetChange.mockClear();
  pointer("pointerdown", viewport, 320, 100);
  pointer("pointermove", viewport, 140, 175);
  act(() => frameA.focus());
  keyboard("keydown", frameA, { key: "Escape" });
  pointer("pointerup", viewport, 140, 175);
  expect(onTargetChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(viewport);

  // A finger landing during a pen's marquee neither selects, pans nor ends it.
  const pen = { pointerId: 1, pointerType: "pen" };
  const finger = { pointerId: 2, pointerType: "touch" };
  pointer("pointerdown", viewport, 320, 100, pen);
  pointer("pointermove", viewport, 140, 175, pen);
  pointer("pointerdown", frameLabel("c"), 600, 300, finger);
  pointer("pointermove", viewport, 700, 400, finger);
  pointer("pointerup", viewport, 700, 400, finger);
  pointer("lostpointercapture", viewport, 700, 400, finger);
  expect(onTargetChange).not.toHaveBeenCalled();
  expect(world().style.transform).toBe(transform);
  pointer("pointerup", viewport, 140, 175, pen);
  expect(onTargetChange).toHaveBeenCalledExactlyOnceWith(ab);

  // A finger's long press on a frame outlived by the marquee opens no menu after it.
  onTargetChange.mockClear();
  vi.useFakeTimers();
  try {
    pointer("pointerdown", viewport, 320, 100, pen);
    pointer("pointermove", viewport, 140, 175, pen);
    act(() => {
      frameA.dispatchEvent(
        Object.assign(new Event("touchstart", { bubbles: true }), {
          touches: [{ clientX: 160, clientY: 190 }],
        }),
      );
    });
    pointer("pointerup", viewport, 140, 175, pen);
    act(() => vi.advanceTimersByTime(1000));
  } finally {
    vi.useRealTimers();
  }
  expect(onTargetChange).toHaveBeenCalledExactlyOnceWith(ab);
  expect(document.querySelector('[role="menu"]')).toBeNull();

  // Alone, a finger still pans.
  onTargetChange.mockClear();
  pointer("pointerdown", viewport, 360, 250, finger);
  pointer("pointermove", viewport, 400, 250, finger);
  pointer("pointerup", viewport, 400, 250, finger);
  expect(world().style.transform).not.toBe(transform);
  expect(onTargetChange).not.toHaveBeenCalled();

  // A WebKit pinch held through a marquee zooms only by what it adds after it.
  const gestureEvent = (type: string, scale: number) =>
    act(() => {
      viewport.dispatchEvent(
        Object.assign(new Event(type), { scale, clientX: 300, clientY: 200 }),
      );
    });
  const before = scale();
  pointer("pointerdown", viewport, 320, 100, pen);
  pointer("pointermove", viewport, 140, 175, pen);
  gestureEvent("gesturestart", 1);
  gestureEvent("gesturechange", 2);
  pointer("pointerup", viewport, 140, 175, pen);
  expect(scale()).toBe(before);
  gestureEvent("gesturechange", 2.2);
  expect(scale()).toBeCloseTo(before * 1.1);
});

it("pastes frames copied on one board onto an empty one, at the view centre, and keeps that view as they arrive", () => {
  viewportSize(1000, 800);
  const frame = (boardId: string, id: string, x = 500) =>
    makeFrame(id, {
      boardId,
      html: `<p>${id}</p>`,
      x,
      y: 500,
      width: 200,
      height: 100,
    });
  const onPasteFrames = vi.fn();
  const render = (
    boardId: string,
    frames: DesignFrame[],
    target: DesignTarget,
  ) =>
    act(() =>
      renderEditor(
        {
          frames,
          viewKey: `paste-${boardId}`,
          target,
          onPasteFrames,
          shortcuts: true,
        },
        boardId,
      ),
    );
  const press = (target: Element, key: string) =>
    keyboard("keydown", target, { key, ctrlKey: true });
  render("one", [frame("one", "home"), frame("one", "about", 900)], {
    kind: "frame",
    frameIds: ["home", "about"],
  });
  press(frameElement("home"), "c");
  render("two", [], { kind: "board" });
  const before = world().style.transform;
  // Focus outside the canvas, as after switching boards.
  press(document.body, "v");
  // The 1000 × 800 canvas at 100% is centred on board point (500, 400).
  // Only the layout is copied: each frame's HTML is read again when pasted.
  expect(onPasteFrames).toHaveBeenCalledExactlyOnceWith([
    { id: "home", boardId: "one", x: 200, y: 350, width: 200, height: 100 },
    { id: "about", boardId: "one", x: 600, y: 350, width: 200, height: 100 },
  ]);
  // The first pasted frame arriving alone does not refit the never-fitted board onto it.
  render("two", [{ ...frame("two", "home"), x: 200, y: 350 }], {
    kind: "board",
  });
  expect(world().style.transform).toBe(before);
});

it("commits a nudge when focus leaves, then nudges the newly selected frame", () => {
  const frames = [
    makeFrame("a", { width: 200, height: 200 }),
    makeFrame("b", { x: 400, width: 200, height: 200 }),
  ];
  const onFrameChange = vi.fn();
  const render = (frameId: string) =>
    act(() =>
      renderEditor({
        frames,
        viewKey: "nudge",
        target: { kind: "frame", frameIds: [frameId] },
        onFrameChange,
      }),
    );
  render("a");
  const a = frameElement("a");
  const b = frameElement("b");
  act(() => a.focus());
  keyboard("keydown", a, { key: "ArrowDown" });
  const prompt = document.createElement("textarea");
  document.body.append(prompt);
  act(() => prompt.focus());
  expect(onFrameChange).toHaveBeenCalledWith([{ ...frames[0], y: 1 }], {
    dx: 0,
    dy: 1,
  });
  render("b");
  keyboard("keydown", b, { key: "ArrowRight" });
  // Selecting A while B's arrow is still held saves B before A moves.
  render("a");
  keyboard("keydown", a, { key: "ArrowUp" });
  expect(onFrameChange).toHaveBeenLastCalledWith([{ ...frames[1], x: 401 }], {
    dx: 1,
    dy: 0,
  });
  expect(a.style.top).toBe("-1px");
  keyboard("keyup", a, { key: "ArrowUp" });
  expect(onFrameChange).toHaveBeenLastCalledWith([{ ...frames[0], y: -1 }], {
    dx: 0,
    dy: -1,
  });
  expect(onFrameChange).toHaveBeenCalledTimes(3);
  // The preview ends with the commit, even before the committed frames come back.
  expect(a.style.top).toBe("0px");
  prompt.remove();
});

it("only pans, zooms and presents a read-only preview: a frame drag moves the view, Delete keeps the frame", () => {
  viewportSize(1000, 800);
  const frame = makeFrame("home", {
    title: "Home",
    html: "<p>Hi</p>",
    x: 10,
    y: 20,
  });
  act(() =>
    root.render(
      <DesignCanvas readOnly visible viewKey="read-only" frames={[frame]} />,
    ),
  );
  const element = frameElement("Home");
  const viewport = container.querySelector('[role="region"]')!;
  const before = world().style.transform;

  pointer("pointerdown", frameLabel("Home"), 100, 100);
  pointer("pointermove", viewport, 150, 140);
  pointer("pointerup", viewport, 150, 140);
  act(() => element.focus());
  keyboard("keydown", element, { key: "Delete" });

  expect(element.style.left).toBe("10px");
  expect(world().style.transform).not.toBe(before);
  expect(container.querySelectorAll(".design-canvas-frame")).toHaveLength(1);
  // A read-only preview runs only the picker: no inline prototype scripts, no forms.
  const iframe = element.querySelector("iframe")!;
  expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
  expect(iframe.srcdoc).toMatch(/script-src [^;]+;/);
  expect(iframe.srcdoc).not.toMatch(/script-src [^;]*'unsafe-inline'/);

  // Zoom keys act only with focus in the preview: a terminal beside it keeps "!".
  const press = (target: Element, init: KeyboardEventInit) =>
    keyboard("keydown", target, init);
  const panned = world().style.transform;
  press(document.body, { key: "!", code: "Digit1", shiftKey: true });
  expect(world().style.transform).toBe(panned);
  press(viewport, { key: "!", code: "Digit1", shiftKey: true });
  expect(world().style.transform).toBe(before);
  const fitted = scale();
  press(viewport, { key: "=", code: "Equal", ctrlKey: true });
  expect(scale()).toBeCloseTo(fitted * DESIGN_ZOOM_STEP);
  const zoomed = world().style.transform;

  // The preview presents on its own; once the window is covered, its keys work from anywhere.
  const stopPresentingButton = () =>
    container.querySelector<HTMLButtonElement>(
      '[aria-label="design.canvas.stopPresenting"]',
    );
  act(() => button("design.canvas.present", container).click());
  expect(button("design.canvas.nextFrame", container).disabled).toBe(true);
  press(document.body, { key: "Escape" });
  expect(stopPresentingButton()).toBeNull();
  expect(world().style.transform).toBe(zoomed);
  press(document.body, { key: "f" });
  expect(stopPresentingButton()).toBeNull();
  press(viewport, { key: "f" });
  expect(stopPresentingButton()).not.toBeNull();

  // A hidden panel keeps its size: leaving the screen ends the presentation and frees the window's keys.
  act(() =>
    root.render(
      <DesignCanvas
        readOnly
        visible={false}
        viewKey="read-only"
        frames={[frame]}
      />,
    ),
  );
  expect(stopPresentingButton()).toBeNull();
  press(document.body, { key: "f" });
  press(document.body, { key: "Escape" });
  expect(stopPresentingButton()).toBeNull();
  act(() =>
    root.render(
      <DesignCanvas readOnly visible viewKey="read-only" frames={[frame]} />,
    ),
  );
  expect(stopPresentingButton()).toBeNull();
});

it("fits a board's first frames once, then keeps its view across remounts", () => {
  viewportSize(1000, 800);
  const frames = [
    makeFrame("wide", { title: "Wide", width: 2000, height: 1000 }),
  ];
  const mount = (viewKey: string, shown: readonly DesignFrame[]) =>
    act(() =>
      root.render(
        <DesignCanvas readOnly visible viewKey={viewKey} frames={shown} />,
      ),
    );
  const transform = () => world().style.transform;
  const remount = () => {
    act(() => root.unmount());
    root = createRoot(container);
  };

  // An empty board keeps no view: its first frames are fitted on the next visit.
  mount("empty-first", []);
  remount();
  mount("empty-first", frames);
  const fitted = transform();
  const fittedScale = scale();
  expect(fittedScale).toBeLessThan(1);

  // A user's view survives a reload that shows no frame at first.
  remount();
  mount("kept", frames);
  expect(transform()).toBe(fitted);
  act(() => button("design.canvas.zoomIn", container).click());
  expect(scale()).toBeCloseTo(fittedScale * DESIGN_ZOOM_STEP);
  const zoomed = transform();
  remount();
  mount("kept", []);
  mount("kept", frames);
  expect(transform()).toBe(zoomed);
});

it("zooms, fits and toggles target/interact modes from board-wide keys, not while typing", () => {
  viewportSize(1000, 800);
  const onModeChange = vi.fn();
  act(() =>
    renderEditor({
      frames: [makeFrame("wide", { title: "Wide", width: 2000, height: 1000 })],
      viewKey: "shortcuts",
      onModeChange,
      shortcuts: true,
    }),
  );
  const press = (init: KeyboardEventInit, target: Element = document.body) =>
    keyboard("keydown", target, init);
  press({ key: "!", code: "Digit0", shiftKey: true });
  expect(scale()).toBe(1);
  press({ key: "!", code: "Digit1", shiftKey: true });
  const fitted = world().style.transform;
  const fittedScale = scale();
  expect(fittedScale).toBeLessThan(1);
  press({ key: "=", code: "Equal", ctrlKey: true });
  expect(scale()).toBeCloseTo(fittedScale * DESIGN_ZOOM_STEP);
  // A scrolled viewport (Tab to an offscreen frame) refits from its unscrolled origin.
  const viewport = container.querySelector<HTMLElement>(
    ".design-canvas-viewport",
  )!;
  viewport.scrollLeft = 120;
  viewport.scrollTop = 900;
  press({ key: "!", code: "Digit1", shiftKey: true });
  expect(world().style.transform).toBe(fitted);
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([0, 0]);
  const prompt = document.createElement("textarea");
  document.body.append(prompt);
  press({ key: "t", code: "KeyT" }, prompt);
  press({ key: "i", code: "KeyI" }, prompt);
  expect(onModeChange).not.toHaveBeenCalled();
  press({ key: "t", code: "KeyT" });
  expect(onModeChange).toHaveBeenCalledWith("target");
  press({ key: "t", code: "KeyT", repeat: true });
  expect(onModeChange).toHaveBeenCalledOnce();
  press({ key: "i", code: "KeyI" });
  expect(onModeChange).toHaveBeenLastCalledWith("interact");
  prompt.remove();
});

it("presents frames in reading order from the selection: arrows step through them without moving any nor retargeting, F and Escape end it", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  const frames = [
    makeFrame("second", { x: 500 }),
    makeFrame("first", { y: 10, z: 2 }),
  ];
  const onTargetChange = vi.fn();
  const onFrameChange = vi.fn();
  const onPresentingChange = vi.fn();
  const render = (target: DesignTarget, presenting = true) =>
    act(() =>
      renderEditor({
        frames,
        viewKey: "present",
        target,
        onTargetChange,
        onFrameChange,
        shortcuts: true,
        presenting,
        onPresentingChange,
      }),
    );
  const presented = () =>
    container.querySelector<HTMLElement>('[role="toolbar"] [role="status"]')
      ?.title;
  // A click without a move on the topmost frame leaves a live copy that once looped the slide fit.
  render({ kind: "frame", frameIds: ["second"] }, false);
  const label = frameLabel("first");
  pointer("pointerdown", label, 100, 100);
  pointer("pointerup", label, 100, 100);
  expect(onTargetChange).toHaveBeenLastCalledWith({
    kind: "frame",
    frameIds: ["first"],
  });
  onTargetChange.mockClear();
  render({ kind: "frame", frameIds: ["second"] });
  expect(presented()).toBe("second");
  const shown = frameElement("first");
  const press = (type: "keydown" | "keyup", key: string) =>
    keyboard(type, shown, { key });
  press("keydown", "ArrowLeft");
  press("keyup", "ArrowLeft");
  expect(presented()).toBe("first");
  // A target set from outside meanwhile, a restored prompt's say, leaves the slide.
  render({ kind: "frame", frameIds: ["second"] });
  expect(presented()).toBe("first");
  press("keydown", "f");
  press("keydown", "Escape");
  expect(onPresentingChange.mock.calls).toEqual([[false], [false]]);

  // Without a single selected frame, it starts on the first one, still leaving the target alone.
  for (const target of [
    { kind: "board" },
    { kind: "frame", frameIds: ["second", "first"] },
  ] as DesignTarget[]) {
    render(target, false);
    render(target);
    expect(presented()).toBe("first");
    press("keydown", "ArrowRight");
    expect(presented()).toBe("second");
  }
  expect(onTargetChange).not.toHaveBeenCalled();
  expect(onFrameChange).not.toHaveBeenCalled();
});

it("returns slide focus to the edit selection without retargeting or stealing outside focus", () => {
  const frames = [makeFrame("first"), makeFrame("second", { x: 500 })];
  const onTargetChange = vi.fn();
  const onDelete = vi.fn();
  const render = (target: DesignTarget, presenting: boolean) =>
    act(() =>
      renderEditor({
        frames,
        viewKey: "present-focus",
        target,
        onTargetChange,
        onDelete,
        shortcuts: true,
        presenting,
        onPresentingChange: vi.fn(),
      }),
    );
  const presentOn = (target: DesignTarget, focused: () => HTMLElement) => {
    render(target, false);
    render(target, true);
    act(() => frameElement("second").focus());
    act(() => focused().focus());
    render(target, false);
  };

  // Left on Second while First is edited: Delete then acts on the frame focused, First.
  const first: DesignTarget = { kind: "frame", frameIds: ["first"] };
  presentOn(first, () => frameElement("second"));
  expect(document.activeElement).toBe(frameElement("first"));
  keyboard("keydown", document.activeElement!, { key: "Delete" });
  expect(onDelete.mock.calls).toEqual([[["first"]]]);
  // Nothing selected to edit: the canvas region takes the focus.
  presentOn({ kind: "board" }, () => frameElement("second"));
  expect(document.activeElement).toBe(
    container.querySelector('[role="region"]'),
  );
  // Focus elsewhere, or on a slide the selection holds, stays put.
  const outside = document.createElement("button");
  document.body.append(outside);
  presentOn(first, () => outside);
  expect(document.activeElement).toBe(outside);
  outside.remove();
  presentOn({ kind: "frame", frameIds: ["first", "second"] }, () =>
    frameElement("second"),
  );
  expect(document.activeElement).toBe(frameElement("second"));
  expect(onTargetChange).not.toHaveBeenCalled();

  // A read-only preview has no edit selection to return to.
  act(() =>
    root.render(
      <DesignCanvas readOnly visible viewKey="present-focus" frames={frames} />,
    ),
  );
  act(() => button("design.canvas.present", container).click());
  act(() => frameElement("second").focus());
  act(() => button("design.canvas.stopPresenting", container).click());
  expect(document.activeElement).toBe(frameElement("second"));
});

it("switches between interact and target without reloading srcDoc, ignoring picks in interact mode", () => {
  const frame = makeFrame("proto", {
    title: "Prototype",
    html: "<button>Open</button>",
  });
  const onTargetChange = vi.fn();
  const onModeChange = vi.fn();
  const render = (mode: "canvas" | "target" | "interact", presenting = false) =>
    act(() =>
      renderEditor({
        frames: [frame],
        viewKey: "modes",
        target: presenting
          ? { kind: "frame", frameIds: ["proto"] }
          : { kind: "board" },
        onTargetChange,
        mode,
        onModeChange,
        presenting,
      }),
    );
  render("interact");
  const iframe = container.querySelector("iframe")!;
  const initialSrcDoc = iframe.srcdoc;
  expect(iframe.style.pointerEvents).toBe("");
  expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  expect(iframe.srcdoc).toMatch(/script-src [^;]*'unsafe-inline'/);
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  const report = (data: unknown) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { source: iframe.contentWindow, data }),
      );
    });
  const pick = () =>
    report({
      type: "soreno-frame-pick",
      path: "body > button",
      html: "<button>Open</button>",
    });

  // Prototype scripts cannot forge a pick outside target mode.
  pick();
  expect(onTargetChange).not.toHaveBeenCalled();

  // Escape relayed from inside the frame leaves interact mode.
  report({ type: "soreno-frame-escape" });
  expect(onModeChange).toHaveBeenCalledWith("canvas");

  render("target");
  expect(iframe.srcdoc).toBe(initialSrcDoc);
  expect(postMessage).toHaveBeenCalledWith(
    { type: "soreno-frame-mode", mode: "target" },
    "*",
  );
  pick();
  expect(onTargetChange).toHaveBeenCalledWith({
    kind: "element",
    frameId: "proto",
    selector: "body > button",
    outerHTML: "<button>Open</button>",
  });

  // Presenting from target mode stops picking: a click would retarget the next prompt.
  onTargetChange.mockClear();
  render("target", true);
  expect(postMessage).toHaveBeenLastCalledWith(
    { type: "soreno-frame-mode", mode: "canvas" },
    "*",
  );
  expect(iframe.style.pointerEvents).toBe("none");
  pick();
  expect(onTargetChange).not.toHaveBeenCalled();
  render("interact", true);
  expect(iframe.style.pointerEvents).toBe("");
});

it("isolates block edits from prototype scripts and never deletes or duplicates the whole frame in block mode", () => {
  const frame = makeFrame("home", { html: "<html><body>Home</body></html>" });
  const onDelete = vi.fn();
  const onDuplicate = vi.fn();
  const onEditHtml = vi.fn();
  const onModeChange = vi.fn();
  const render = (mode: "interact" | "blocks") =>
    act(() =>
      renderEditor({
        viewKey: "block-edits",
        frames: [frame],
        mode,
        onModeChange,
        shortcuts: true,
        target: { kind: "frame", frameIds: [frame.id] },
        onDelete,
        onDuplicate,
        onEditHtml,
      }),
    );
  render("interact");
  const painted = container.querySelector("iframe")!;
  const prototype = painted.contentWindow;
  act(() => {
    painted.dispatchEvent(new Event("load"));
  });
  render("blocks");
  // The previous document stays visible during loading but can no longer receive input.
  expect(painted.contentWindow).toBe(prototype);
  expect(painted.hasAttribute("inert")).toBe(true);
  const editor = container.querySelector<HTMLIFrameElement>(
    "iframe[data-block-token]",
  )!;
  expect(editor.srcdoc).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  const connect = (source: Window | null, token: string) => {
    const port = {
      onmessage: null,
      postMessage: vi.fn(),
      close: vi.fn(),
    } as unknown as MessagePort;
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          data: { type: "soreno-blocks", token },
          ports: [port],
        }),
      );
    });
    return port;
  };
  const token = editor.dataset.blockToken!;
  expect(connect(prototype, token).onmessage).toBeNull();
  expect(connect(editor.contentWindow, "stale").onmessage).toBeNull();
  const port = connect(editor.contentWindow, token);
  const report = (data: unknown) =>
    act(() => {
      port.onmessage!.call(port, new MessageEvent("message", { data }));
    });
  report({ type: "select", selection: blockSelection });
  keyboard("keydown", frameElement("home"), { key: "d", ctrlKey: true });
  keyboard("keydown", frameElement("home"), { key: "Delete" });
  expect(onDelete).not.toHaveBeenCalled();
  expect(onDuplicate).not.toHaveBeenCalled();
  const after = "<html><body></body></html>";
  const scroll = [[null, 0, 200]];
  report({ type: "change", html: after, path: null, scroll });
  expect(onEditHtml.mock.lastCall?.[0]).toEqual([
    { id: frame.id, before: frame.html, after },
  ]);
  keyboard("keydown", frameElement("home"), { key: "v" });
  expect(onModeChange).toHaveBeenCalledWith("canvas");
});

it("shows both documents of a block move together once both are painted", () => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 0;
  });
  const render = (
    frames: DesignFrame[],
    mode: EditorProps["mode"] = "blocks",
  ) => act(() => renderEditor({ viewKey: "move", frames, mode }));
  const load = (title: string) =>
    act(() => {
      frameElement(title)
        .querySelector("iframe:not([inert])")!
        .dispatchEvent(new Event("load"));
    });
  const switching = (title: string) =>
    !!frameElement(title).querySelector("iframe[inert]");
  render([
    makeFrame("a", { html: "<p>A</p><p>Moved</p>" }),
    makeFrame("b", { html: "<p>B</p>" }),
  ]);
  load("a");
  load("b");

  render([
    makeFrame("a", { html: "<p>A</p>" }),
    makeFrame("b", { html: "<p>B</p><p>Moved</p>" }),
  ]);
  load("a");
  // The block would be missing from both frames until the other one loads.
  expect(switching("a")).toBe(true);
  expect(switching("b")).toBe(true);
  load("b");
  expect(switching("a")).toBe(false);
  expect(switching("b")).toBe(false);

  // Replacing the document still loading keeps the pair together.
  render([
    makeFrame("a", { html: "<p>A</p><p>Moved</p>" }),
    makeFrame("b", { html: "<p>B</p>" }),
  ]);
  load("a");
  render([
    makeFrame("a", { html: "<p>A</p><p>Moved</p>" }),
    makeFrame("b", { html: "<p>B</p><p>Other</p>" }),
  ]);
  expect(switching("a")).toBe(true);
  load("b");
  expect(switching("a")).toBe(false);
  expect(switching("b")).toBe(false);

  // So does a mode switch before both are painted.
  render([
    makeFrame("a", { html: "<p>A</p>" }),
    makeFrame("b", { html: "<p>B</p><p>Moved</p>" }),
  ]);
  load("a");
  render(
    [
      makeFrame("a", { html: "<p>A</p>" }),
      makeFrame("b", { html: "<p>B</p><p>Moved</p>" }),
    ],
    "target",
  );
  load("a");
  expect(switching("a")).toBe(true);
  load("b");
  expect(switching("a")).toBe(false);
  expect(switching("b")).toBe(false);

  // A later change of one frame alone never waits for the others.
  render([
    makeFrame("a", { html: "<p>A2</p>" }),
    makeFrame("b", { html: "<p>B</p><p>Moved</p>" }),
  ]);
  load("a");
  expect(switching("a")).toBe(false);

  // A frame removed before it loads no longer holds back the other one.
  render([
    makeFrame("a", { html: "<p>A3</p>" }),
    makeFrame("b", { html: "<p>B2</p>" }),
  ]);
  load("a");
  expect(switching("a")).toBe(true);
  render([makeFrame("a", { html: "<p>A3</p>" })]);
  expect(switching("a")).toBe(false);
});

it("only moves a frame by its title in block mode, even while its document switches", () => {
  const onFrameChange = vi.fn();
  const render = (html: string) =>
    act(() =>
      renderEditor({
        viewKey: "blocks-body",
        frames: [makeFrame("home", { html })],
        mode: "blocks",
        onFrameChange,
      }),
    );
  render("<p>First</p>");
  act(() => {
    container.querySelector("iframe")!.dispatchEvent(new Event("load"));
  });
  render("<p>Second</p>");
  const viewport = container.querySelector('[role="region"]')!;
  const drag = (target: Element) => {
    pointer("pointerdown", target, 100, 100);
    pointer("pointermove", viewport, 150, 140);
    pointer("pointerup", viewport, 150, 140);
  };
  // The inert document lets the press reach the frame's body.
  drag(frameElement("home"));
  expect(onFrameChange).not.toHaveBeenCalled();
  drag(frameLabel("home"));
  expect(onFrameChange).toHaveBeenCalledOnce();
});

it("leaves letters and arrows to a focused select", () => {
  const onModeChange = vi.fn();
  act(() =>
    renderEditor({
      viewKey: "combobox",
      frames: [makeFrame("home")],
      onModeChange,
      shortcuts: true,
    }),
  );
  const trigger = document.createElement("button");
  trigger.setAttribute("role", "combobox");
  container.append(trigger);
  for (const key of ["v", "b", "t", "i"]) keyboard("keydown", trigger, { key });
  expect(onModeChange).not.toHaveBeenCalled();
  keyboard("keydown", document.body, { key: "b" });
  expect(onModeChange).toHaveBeenCalledExactlyOnceWith("blocks");
});

it("describes the block keys of a frame in block mode", () => {
  const render = (mode: EditorProps["mode"]) =>
    act(() =>
      renderEditor({ viewKey: "hint", frames: [makeFrame("home")], mode }),
    );
  const hint = () =>
    document.getElementById(
      frameElement("home").getAttribute("aria-describedby")!,
    )!.textContent;
  render("canvas");
  const frameHint = hint();
  render("blocks");
  expect(hint()).toBeTruthy();
  expect(hint()).not.toBe(frameHint);
});

it("keeps the previous block layout visible until the new one loads", () => {
  const render = (html: string) =>
    act(() =>
      renderEditor({
        viewKey: "reorder",
        frames: [makeFrame("home", { html })],
        mode: "blocks",
      }),
    );
  render("<p>First</p><p>Second</p>");
  const original = container.querySelector("iframe")!;
  const initialDocument = original.srcdoc;
  act(() => {
    original.dispatchEvent(new Event("load"));
  });
  render("<p>Second</p><p>First</p>");
  expect(original.isConnected).toBe(true);
  expect(original.srcdoc).toBe(initialDocument);
  expect(original.hasAttribute("inert")).toBe(true);
  const replacement = container.querySelector<HTMLIFrameElement>(
    "iframe:not([inert])",
  )!;
  expect(replacement.srcdoc).toContain("<p>Second</p><p>First</p>");
});

function renderBlocks(frame: DesignFrame, props: Partial<EditorProps> = {}) {
  act(() =>
    renderEditor({
      viewKey: "block-session",
      frames: [frame],
      mode: "blocks",
      shortcuts: true,
      target: { kind: "frame", frameIds: [frame.id] },
      ...props,
    }),
  );
  return connectBlocks(
    container.querySelector<HTMLIFrameElement>("iframe[data-block-token]")!,
  );
}

function connectBlocks(iframe: HTMLIFrameElement) {
  const postMessage = vi.fn();
  const port = {
    onmessage: null,
    postMessage,
    close: vi.fn(),
  } as unknown as MessagePort;
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "soreno-blocks", token: iframe.dataset.blockToken },
        ports: [port],
      }),
    );
  });
  return {
    postMessage,
    report: (data: unknown) =>
      act(() => {
        port.onmessage!.call(port, new MessageEvent("message", { data }));
      }),
  };
}

// Unlisted computed properties read as empty.
const blockStyle = () => ({
  label: "p",
  computed: new Proxy<Record<string, string>>(
    { display: "block", position: "static" },
    { get: (values, key: string) => values[key] ?? "" },
  ),
  inline: {},
  parent: { display: "block", flexDirection: "row" },
  fonts: [],
  colors: [],
});

const blockSelection = {
  parent: true,
  text: true,
  before: true,
  after: true,
  style: blockStyle(),
  target: { selector: "body > p:nth-of-type(1)", outerHTML: "<p>A</p>" },
};

it("never retargets nor takes focus from the prompt on a block restore or save, only on a click", () => {
  const frame = makeFrame("home", { html: "<p>A</p><p>B</p>" });
  const onTargetChange = vi.fn();
  const onEditHtml = vi.fn();
  const prompt = document.createElement("textarea");
  document.body.append(prompt);
  try {
    const { report } = renderBlocks(frame, {
      onTargetChange,
      onEditHtml,
      target: { kind: "board" },
    });
    prompt.focus();
    // Restored after another frame was chosen: ignored, the target stays.
    report({ type: "select", restored: true, selection: blockSelection });
    expect(button("design.blocks.before", container).disabled).toBe(true);
    expect(onTargetChange).not.toHaveBeenCalled();
    // A picked block is the prompt's target.
    report({ type: "select", selection: blockSelection });
    expect(onTargetChange).toHaveBeenCalledWith(
      { kind: "element", frameId: "home", ...blockSelection.target },
      undefined,
    );
    const after = "<p>B</p><p>A</p>";
    report({ type: "change", html: after, path: [0], scroll: [] });
    expect(onEditHtml.mock.lastCall?.[0]).toEqual([
      { id: "home", before: frame.html, after },
    ]);
    expect(document.activeElement).toBe(prompt);
    report({ type: "focus" });
    expect(document.activeElement).toBe(
      container.querySelector('[aria-label="design.canvas.label"]'),
    );
  } finally {
    prompt.remove();
  }
});

it("retargets the frame once its targeted block is gone, forwards a restore in that frame as restored, never one from another frame", () => {
  const frame = makeFrame("home", { html: "<p>A</p><p>B</p>" });
  const onTargetChange = vi.fn();
  const element = {
    kind: "element",
    frameId: "home",
    ...blockSelection.target,
  } as DesignTarget;
  const { report } = renderBlocks(frame, {
    onTargetChange,
    target: element,
  });
  report({ type: "change", html: "<p>B</p>", path: null, scroll: [] });
  expect(onTargetChange).toHaveBeenCalledWith(
    { kind: "frame", frameIds: ["home"] },
    true,
  );
  const retarget = (target: DesignTarget) =>
    act(() =>
      renderEditor({
        viewKey: "block-session",
        frames: [frame],
        mode: "blocks",
        shortcuts: true,
        onTargetChange,
        target,
      }),
    );
  // A block moved or pasted into the targeted frame: its restore aims the prompt at it.
  retarget({ kind: "frame", frameIds: ["home"] });
  onTargetChange.mockClear();
  report({ type: "select", restored: true, selection: blockSelection });
  expect(onTargetChange).toHaveBeenCalledExactlyOnceWith(element, true);
  // The canvas moved on to another frame.
  retarget({ kind: "board" });
  onTargetChange.mockClear();
  report({ type: "select", restored: true, selection: blockSelection });
  expect(onTargetChange).not.toHaveBeenCalled();
});

it("keeps block edit keys within the canvas and never pastes without a copied block", () => {
  const { postMessage, report } = renderBlocks(
    makeFrame("home", { html: "<p>A</p>" }),
  );
  report({ type: "ready" });
  report({ type: "select", selection: blockSelection });
  postMessage.mockClear();
  const thread = document.createElement("div");
  thread.tabIndex = 0;
  document.body.append(thread);
  try {
    for (const key of ["Delete", "ArrowUp", "Escape"])
      expect(keyboard("keydown", thread, { key }).defaultPrevented).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
  } finally {
    thread.remove();
  }
  const paste = keyboard("keydown", frameElement("home"), {
    key: "v",
    ctrlKey: true,
  });
  expect(paste.defaultPrevented).toBe(false);
  expect(postMessage).not.toHaveBeenCalled();
  keyboard("keydown", frameElement("home"), { key: "Delete" });
  expect(postMessage).toHaveBeenCalledWith({ type: "delete" });
  postMessage.mockClear();
  keyboard("keydown", frameElement("home"), { key: "Enter" });
  expect(postMessage).not.toHaveBeenCalled();
  keyboard("keydown", frameElement("home"), { key: "Enter", shiftKey: true });
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "parent" });
});

const textOffer = () => {
  const offers = getNotifications();
  const offer = offers[offers.length - 1];
  return offer?.action?.label === "design.blocks.copyText" ? offer : undefined;
};

it("keeps the frame being typed into through an agent rewrite, then offers to copy the unsaved text instead of applying it", async () => {
  clearNotifications();
  const writeText = vi
    .fn()
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  try {
    const frame = makeFrame("home", { html: "<p>Old</p>" });
    const onEditHtml = vi.fn();
    const { report } = renderBlocks(frame, { onEditHtml });
    report({ type: "select", selection: blockSelection });
    report({ type: "edit" });
    const rewrite = (mode: EditorProps["mode"] = "blocks") =>
      act(() =>
        renderEditor({
          viewKey: "block-session",
          frames: [{ ...frame, html: "<p>Agent</p>" }],
          mode,
          shortcuts: true,
          target: { kind: "frame", frameIds: [frame.id] },
          onEditHtml,
        }),
      );
    rewrite();
    const editor = () =>
      container.querySelector<HTMLIFrameElement>("iframe:not([inert])")!;
    expect(editor().srcdoc).toContain("<p>Old</p>");
    report({
      type: "change",
      html: "<p>Draft</p>",
      text: "Draft",
      path: [0],
      scroll: [],
    });
    expect(onEditHtml).not.toHaveBeenCalled();
    expect(textOffer()?.message).toBe("design.blocks.conflict");
    rewrite();
    expect(editor().srcdoc).toContain("<p>Agent</p>");
    // Outlives leaving block mode, and nothing is copied without asking.
    rewrite("canvas");
    expect(writeText).not.toHaveBeenCalled();
    act(() => textOffer()!.action!.onAction());
    expect(writeText).toHaveBeenCalledWith("Draft");
    // A refused copy offers the text again.
    await vi.waitFor(() =>
      expect(textOffer()?.message).toBe("design.blocks.copyFailed"),
    );
    act(() => textOffer()!.action!.onAction());
    expect(writeText).toHaveBeenLastCalledWith("Draft");
  } finally {
    delete (navigator as { clipboard?: unknown }).clipboard;
    clearNotifications();
  }
});

it("offers the typed text when its write is refused later or its frame is deleted mid-typing, without retargeting", () => {
  clearNotifications();
  try {
    const frame = makeFrame("home", { html: "<p>Old</p>" });
    const onEditHtml = vi.fn();
    const onTargetChange = vi.fn();
    const { report } = renderBlocks(frame, {
      onEditHtml,
      onTargetChange,
      target: { kind: "board" },
    });
    report({ type: "edit" });
    report({
      type: "change",
      html: "<p>Typed</p>",
      text: "Typed",
      path: [0],
      scroll: [],
    });
    // Ended by a click elsewhere, say on another frame: the target stays.
    expect(onTargetChange).not.toHaveBeenCalled();
    const failed = onEditHtml.mock.lastCall![2] as (message: string) => void;
    expect(textOffer()).toBeUndefined();
    act(() => failed("HTML changed."));
    expect(textOffer()?.message).toBe("design.blocks.notSaved");
    expect(getNotifications()).toHaveLength(1);

    clearNotifications();
    report({ type: "edit" });
    report({ type: "draft", text: "Half" });
    act(() =>
      renderEditor({
        viewKey: "block-session",
        frames: [],
        mode: "blocks",
        shortcuts: true,
        onEditHtml,
      }),
    );
    expect(textOffer()?.message).toBe("design.blocks.lost");
  } finally {
    clearNotifications();
  }
});

it("keeps the typed text through other reports until the frame ends the edit, and offers text it can't apply", () => {
  clearNotifications();
  try {
    const frame = makeFrame("home", { html: "<p>Old</p>" });
    const close = () =>
      act(() =>
        renderEditor({
          viewKey: "block-session",
          frames: [],
          mode: "blocks",
          shortcuts: true,
        }),
      );
    let { report } = renderBlocks(frame);
    report({ type: "edit" });
    report({ type: "draft", text: "Half" });
    for (const type of ["focus", "ready", "cancel"]) report({ type });
    report({ type: "select", selection: blockSelection });
    close();
    expect(textOffer()?.message).toBe("design.blocks.lost");

    clearNotifications();
    ({ report } = renderBlocks(frame));
    report({ type: "edit" });
    report({ type: "draft", text: "Typed" });
    // Changed, but the authored text differs from the rendered one.
    report({ type: "done", text: "Typed" });
    expect(textOffer()?.message).toBe("design.blocks.unmatched");
    // Escape or no change: nothing to offer once the frame goes away.
    report({ type: "edit" });
    report({ type: "draft", text: "Old" });
    report({ type: "done" });
    close();
    expect(getNotifications()).toHaveLength(1);
  } finally {
    clearNotifications();
  }
});

it("returns focus to the canvas from either document of a block move once it is validated, never from elsewhere", () => {
  const a = makeFrame("a", { html: "<p>A</p><p>Moved</p>" });
  const b = makeFrame("b", { html: "<p>B</p>" });
  const onEditHtml = vi.fn();
  act(() =>
    renderEditor({
      viewKey: "block-move",
      frames: [a, b],
      mode: "blocks",
      shortcuts: true,
      onEditHtml,
    }),
  );
  const editor = (title: string) =>
    frameElement(title).querySelector<HTMLIFrameElement>(
      "iframe[data-block-token]",
    )!;
  const source = connectBlocks(editor("a"));
  const destination = connectBlocks(editor("b"));
  const without = "<p>A</p>";
  const after = "<p>B</p><p>Moved</p>";
  const move = () => {
    source.report({
      type: "start",
      preview: { left: 0, top: 0, width: 10, height: 10, free: false },
    });
    source.report({ type: "drop", x: 0, y: 0 });
    const { serial } = source.postMessage.mock.lastCall![0];
    source.report({
      type: "transfer",
      serial,
      block: { html: "<p>Moved</p>", fonts: [] },
      without,
      scroll: [],
    });
    return serial as number;
  };
  const moved = (serial: number) =>
    destination.report({
      type: "change",
      html: after,
      path: [1],
      scroll: [],
      move: serial,
    });
  const prompt = document.createElement("textarea");
  document.body.append(prompt);
  // jsdom has no layout: the release lands on the destination.
  Object.defineProperty(document, "elementFromPoint", {
    value: () => editor("b"),
    configurable: true,
  });
  try {
    act(() => editor("a").focus());
    const serial = move();
    moved(serial + 1);
    expect(onEditHtml).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor("a"));
    moved(serial);
    expect(onEditHtml.mock.lastCall?.[0]).toEqual([
      { id: "b", before: b.html, after },
      { id: "a", before: a.html, after: without },
    ]);
    expect(document.activeElement).toBe(
      container.querySelector('[aria-label="design.canvas.label"]'),
    );

    prompt.focus();
    moved(move());
    expect(onEditHtml).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(prompt);
  } finally {
    prompt.remove();
    Reflect.deleteProperty(document, "elementFromPoint");
  }
});

it("holds block commands until the frame acknowledges its restore", () => {
  const { postMessage, report } = renderBlocks(
    makeFrame("home", { html: "<p>A</p>" }),
  );
  report({ type: "select", restored: true, selection: blockSelection });
  postMessage.mockClear();
  const remove = button(
    "design.canvas.delete",
    container.querySelector(".design-block-tools")!,
  );
  act(() => remove.click());
  expect(
    keyboard("keydown", frameElement("home"), { key: "Delete" })
      .defaultPrevented,
  ).toBe(false);
  expect(postMessage).not.toHaveBeenCalled();
  report({ type: "ready" });
  expect(
    keyboard("keydown", frameElement("home"), { key: "Delete" })
      .defaultPrevented,
  ).toBe(true);
  expect(postMessage).toHaveBeenCalledWith({ type: "delete" });
});

it("edits the selected block's styles from the inspector, one save at a time, without its keys acting on the block", () => {
  const frame = makeFrame("home", { html: "<p>A</p>" });
  const { postMessage, report } = renderBlocks(frame);
  report({ type: "ready" });
  report({ type: "select", selection: blockSelection });
  postMessage.mockClear();
  const inspector = container.querySelector<HTMLElement>(
    '[aria-label="design.inspector.label"]',
  )!;
  const field = (label: string) =>
    inspector.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const commit = (label: string, value: string) => {
    act(() => field(label).focus());
    act(() => setInputValue(field(label), value));
    keyboard("keydown", field(label), { key: "Enter" });
  };
  commit("design.inspector.padding.vertical", "24");
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({
    type: "style",
    changes: { "padding-top": "24px", "padding-bottom": "24px" },
    commit: true,
  });
  // A key on an inspector control stays there.
  const flex = button("design.inspector.display.flex", inspector);
  expect(keyboard("keydown", flex, { key: "Delete" }).defaultPrevented).toBe(
    false,
  );
  expect(postMessage).toHaveBeenCalledOnce();

  // Until the frame reloads with the saved style, later commits wait, merged.
  commit("design.inspector.padding.horizontal", "8");
  commit("design.inspector.margin.vertical", "4");
  expect(postMessage).toHaveBeenCalledOnce();
  const reloaded = connectBlocks(
    container.querySelector<HTMLIFrameElement>("iframe[data-block-token]")!,
  );
  reloaded.report({
    type: "select",
    restored: true,
    selection: { ...blockSelection, style: blockStyle() },
  });
  expect(reloaded.postMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "style" }),
  );
  reloaded.report({ type: "ready" });
  expect(reloaded.postMessage).toHaveBeenLastCalledWith({
    type: "style",
    changes: {
      "padding-left": "8px",
      "padding-right": "8px",
      "margin-top": "4px",
      "margin-bottom": "4px",
    },
    commit: true,
  });

  // A style the frame couldn't save reloads nothing: the next one isn't held for a reload.
  reloaded.report({ type: "unchanged" });
  reloaded.postMessage.mockClear();
  commit("design.inspector.padding.vertical", "12");
  expect(reloaded.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: "style",
    changes: { "padding-top": "12px", "padding-bottom": "12px" },
    commit: true,
  });
});

it("previews a picked color while the picker is open, saves it on close and drops it on Escape", async () => {
  stubModalSelector();
  const frame = makeFrame("home", { html: "<p>A</p>" });
  const onModeChange = vi.fn();
  const { postMessage, report } = renderBlocks(frame, { onModeChange });
  report({ type: "ready" });
  report({ type: "select", selection: blockSelection });
  const pick = () => {
    act(() => button("design.inspector.color").click());
    // react-colorful reads keyCode.
    keyboard("keydown", document.querySelector('[aria-label="Color"]')!, {
      key: "ArrowUp",
      keyCode: 38,
    });
  };
  postMessage.mockClear();
  pick();
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "style", commit: false }),
  );
  // Board shortcuts stay off while focus is in the picker.
  keyboard("keydown", document.querySelector('[aria-label="Color"]')!, {
    key: "b",
  });
  expect(onModeChange).not.toHaveBeenCalled();
  keyboard("keydown", document.querySelector('[aria-label="Color"]')!, {
    key: "Escape",
  });
  expect(postMessage).toHaveBeenLastCalledWith({ type: "revert" });

  postMessage.mockClear();
  pick();
  act(() => button("design.inspector.colorDone").click());
  expect(postMessage).toHaveBeenLastCalledWith({
    type: "style",
    changes: { color: expect.stringMatching(/^#[\da-f]{6}$/) },
    commit: true,
  });
  // The popup unmounts a frame after closing: done while `:modal` is still stubbed.
  await act(() => new Promise(requestAnimationFrame));
});

it("keeps the edited block selected through undo and redo of its style", () => {
  const before = "<p>A</p>";
  const after = '<p style="width: 320px;">A</p>';
  const frame = makeFrame("home", { html: before });
  const { report } = renderBlocks(frame);
  report({ type: "ready" });
  report({ type: "select", selection: blockSelection });
  // As a resize handle saves, without going through the inspector.
  report({
    type: "change",
    html: after,
    path: [0, 1],
    scroll: [],
    restyled: true,
  });
  const show = (html: string) => {
    act(() =>
      renderEditor({
        viewKey: "block-session",
        frames: [{ ...frame, html }],
        mode: "blocks",
        shortcuts: true,
        target: { kind: "frame", frameIds: [frame.id] },
      }),
    );
    return connectBlocks(
      container.querySelector<HTMLIFrameElement>(
        "iframe[data-block-token]:not([inert])",
      )!,
    ).postMessage;
  };
  const init = { type: "init", path: [0, 1] };
  expect(show(after)).toHaveBeenCalledWith(expect.objectContaining(init));
  // Undo, then redo: each document comes back with the block selected.
  expect(show(before)).toHaveBeenCalledWith(expect.objectContaining(init));
  expect(show(after)).toHaveBeenCalledWith(expect.objectContaining(init));
});

it("saves a label drag released after the frame reloads", () => {
  const frame = makeFrame("home", { html: "<p>A</p>" });
  const { report } = renderBlocks(frame);
  report({ type: "ready" });
  report({ type: "select", selection: blockSelection });
  const field = (label: string) =>
    container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  act(() => field("design.inspector.padding.vertical").focus());
  act(() => setInputValue(field("design.inspector.padding.vertical"), "24"));
  keyboard("keydown", field("design.inspector.padding.vertical"), {
    key: "Enter",
  });
  const handle = field("design.inspector.width").parentElement!.querySelector(
    ".design-inspector-scrub",
  )!;
  pointer("pointerdown", handle, 0, 0, { pointerId: 1 });
  pointer("pointermove", handle, 5, 0, { pointerId: 1 });
  const reloaded = connectBlocks(
    container.querySelector<HTMLIFrameElement>("iframe[data-block-token]")!,
  );
  reloaded.report({
    type: "select",
    restored: true,
    selection: { ...blockSelection, style: blockStyle() },
  });
  reloaded.report({ type: "ready" });
  pointer("pointerup", handle, 5, 0, { pointerId: 1 });
  expect(reloaded.postMessage).toHaveBeenLastCalledWith({
    type: "style",
    changes: { width: expect.any(String) },
    commit: true,
  });
});

it("marks only the frames the agent is reworking as busy", () => {
  act(() =>
    renderEditor({
      frames: [makeFrame("a"), makeFrame("b")],
      viewKey: "busy",
      busyFrameIds: new Set(["b"]),
    }),
  );
  expect(frameElement("a").getAttribute("aria-busy")).toBeNull();
  expect(frameElement("b").getAttribute("aria-busy")).toBe("true");
});

it("keeps the clicked board's focus ring hidden across a window switch", () => {
  act(() => renderEditor({ frames: [], viewKey: "ring" }));
  const viewport = container.querySelector<HTMLElement>('[role="region"]')!;
  const pointerMode = () => "pointer" in viewport.parentElement!.dataset;
  pointer("pointerdown", viewport, 10, 10, { button: 2 });
  act(() => viewport.focus());
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => viewport.blur());
  expect(pointerMode()).toBe(true);
  act(() => viewport.focus());
  hasFocus.mockReturnValue(true);
  act(() => viewport.blur());
  expect(pointerMode()).toBe(false);
});
