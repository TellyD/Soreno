// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesignFrame, DesignTarget } from "../../domain/design";
import { DESIGN_ZOOM_STEP } from "../../domain/designCanvas";
import { button } from "../ui/testButton";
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
  const event = new KeyboardEvent(type, { bubbles: true, ...init });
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
