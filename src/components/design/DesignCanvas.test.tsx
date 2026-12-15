// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesignFrame, DesignTarget } from "../../domain/design";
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

it("commits a frame drag once, at its end, in board units", () => {
  const frame: DesignFrame = {
    boardId: "b",
    id: "home",
    title: "Home",
    html: "<p>Hi</p>",
    x: 10,
    y: 20,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
  };
  const onFrameChange = vi.fn();
  const renderFrame = (current: DesignFrame) =>
    act(() =>
      root.render(
        <DesignCanvas
          frames={[current]}
          viewKey="drag"
          target={{ kind: "frame", frameIds: ["home"] }}
          onTargetChange={vi.fn()}
          mode="canvas"
          onModeChange={vi.fn()}
          onFrameChange={onFrameChange}
          onDuplicate={vi.fn()}
          onPasteFrames={vi.fn()}
          onDelete={vi.fn()}
        />,
      ),
    );
  renderFrame(frame);
  const label = container.querySelector(".design-canvas-frame-label")!;
  const viewport = container.querySelector('[role="region"]')!;
  pointer("pointerdown", label, 100, 100);
  pointer("pointermove", viewport, 130, 90);
  pointer("pointermove", viewport, 150, 140);
  expect(onFrameChange).not.toHaveBeenCalled();
  pointer("pointerup", viewport, 150, 140);
  expect(onFrameChange).toHaveBeenCalledOnce();
  const moved = { ...frame, x: 60, y: 60 };
  expect(onFrameChange).toHaveBeenCalledWith([moved]);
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
  const shown = container.querySelector<HTMLElement>(".design-canvas-frame")!;
  expect(shown.style.width).toBe("1200px");
  expect(shown.style.left).toBe("60px");
});

it("edits one dimension without moving the frame, and lets Escape discard the edit", () => {
  const frame: DesignFrame = {
    boardId: "b",
    id: "home",
    title: "Home",
    html: "",
    x: 10.5,
    y: -30,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
  };
  const onFrameChange = vi.fn();
  const onTargetChange = vi.fn();
  act(() =>
    root.render(
      <DesignCanvas
        frames={[frame]}
        viewKey="dimensions"
        target={{ kind: "frame", frameIds: ["home"] }}
        onTargetChange={onTargetChange}
        mode="canvas"
        onModeChange={vi.fn()}
        onFrameChange={onFrameChange}
        onDuplicate={vi.fn()}
        onPasteFrames={vi.fn()}
        onDelete={vi.fn()}
        shortcuts
      />,
    ),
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
  const frame = (id: string, x: number): DesignFrame => ({
    boardId: "b",
    id,
    title: id,
    html: "",
    x,
    y: 0,
    width: 200,
    height: 200,
    z: 1,
    updatedAt: "",
  });
  const frames = [frame("a", 0), frame("b", 400), frame("c", 800)];
  let target: DesignTarget = { kind: "frame", frameIds: ["a"] };
  const onTargetChange = vi.fn((next: DesignTarget) => {
    target = next;
    render();
  });
  const onFrameChange = vi.fn();
  const onDelete = vi.fn();
  const render = () =>
    root.render(
      <DesignCanvas
        frames={frames}
        viewKey="multi"
        target={target}
        onTargetChange={onTargetChange}
        mode="canvas"
        onModeChange={vi.fn()}
        onFrameChange={onFrameChange}
        onDuplicate={vi.fn()}
        onPasteFrames={vi.fn()}
        onDelete={onDelete}
      />,
    );
  act(render);
  const label = (id: string) =>
    container.querySelector(`[aria-label="${id}"] .design-canvas-frame-label`)!;
  const viewport = container.querySelector('[role="region"]')!;
  const press = (id: string, shiftKey: boolean) =>
    pointer("pointerdown", label(id), 10, 10, { button: 0, shiftKey });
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
  act(() =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="design.canvas.column"]')!
      .click(),
  );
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
  act(() => container.querySelector<HTMLElement>('[aria-label="b"]')!.focus());
  expect(target).toEqual({ kind: "frame", frameIds: ["b"] });

  // Deleting the selection keeps its target: the prompt bar asks for another rather than widening to the board.
  onTargetChange.mockClear();
  act(() => {
    container
      .querySelector('[aria-label="b"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Delete" }),
      );
  });
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["b"]);
  expect(onTargetChange).not.toHaveBeenCalled();

  // Select all then Delete: one call, one undo step, however many frames.
  onDelete.mockClear();
  for (const key of ["a", "Delete"])
    act(() => {
      viewport.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key,
          ctrlKey: key === "a",
        }),
      );
    });
  expect(target).toEqual({ kind: "frame", frameIds: ["a", "b", "c"] });
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["a", "b", "c"]);
});

it("selects intersecting frames in either direction after zooming and panning, without moving them", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(596);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(396);
  const frames = ["a", "b", "c"].map((id, i) => ({
    boardId: "b",
    id,
    title: id,
    html: "",
    x: i * 400,
    y: 0,
    width: 200,
    height: 200,
    z: i,
    updatedAt: "",
  }));
  const onFrameChange = vi.fn();
  const onTargetChange = vi.fn();
  const render = (target: DesignTarget) =>
    act(() =>
      root.render(
        <DesignCanvas
          frames={frames}
          viewKey="marquee"
          target={target}
          onTargetChange={onTargetChange}
          mode="canvas"
          onModeChange={vi.fn()}
          onFrameChange={onFrameChange}
          onDuplicate={vi.fn()}
          onPasteFrames={vi.fn()}
          onDelete={vi.fn()}
        />,
      ),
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
    if (cancel === "Escape")
      act(() => {
        viewport.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
        );
      });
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
  const world = container.querySelector<HTMLElement>(".design-canvas-world")!;
  const transform = world.style.transform;
  const frameA = container.querySelector<HTMLElement>('[aria-label="a"]')!;
  const ab = { kind: "frame", frameIds: ["a", "b"] };
  // Unscrolled, this box would reach a alone on x and no frame on y.
  pointer("pointerdown", viewport, 320, 100);
  pointer("pointermove", viewport, 140, 175);
  for (const shiftKey of [false, true]) {
    const tab = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Tab",
      shiftKey,
    });
    act(() => {
      viewport.dispatchEvent(tab);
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
  expect(world.style.transform).toBe(transform);
  expect(onTargetChange).toHaveBeenCalledExactlyOnceWith(ab);

  // Escape after Tab cancels without the focused frame becoming the target.
  onTargetChange.mockClear();
  pointer("pointerdown", viewport, 320, 100);
  pointer("pointermove", viewport, 140, 175);
  act(() => frameA.focus());
  act(() => {
    frameA.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
    );
  });
  pointer("pointerup", viewport, 140, 175);
  expect(onTargetChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(viewport);

  // A finger landing during a pen's marquee neither selects, pans nor ends it.
  const pen = { pointerId: 1, pointerType: "pen" };
  const finger = { pointerId: 2, pointerType: "touch" };
  pointer("pointerdown", viewport, 320, 100, pen);
  pointer("pointermove", viewport, 140, 175, pen);
  pointer(
    "pointerdown",
    container.querySelector('[aria-label="c"] .design-canvas-frame-label')!,
    600,
    300,
    finger,
  );
  pointer("pointermove", viewport, 700, 400, finger);
  pointer("pointerup", viewport, 700, 400, finger);
  pointer("lostpointercapture", viewport, 700, 400, finger);
  expect(onTargetChange).not.toHaveBeenCalled();
  expect(world.style.transform).toBe(transform);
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
  expect(world.style.transform).not.toBe(transform);
  expect(onTargetChange).not.toHaveBeenCalled();

  // A WebKit pinch held through a marquee zooms only by what it adds after it.
  const gestureEvent = (type: string, scale: number) =>
    act(() => {
      viewport.dispatchEvent(
        Object.assign(new Event(type), { scale, clientX: 300, clientY: 200 }),
      );
    });
  const zoom = () => Number(world.style.getPropertyValue("--design-scale"));
  const before = zoom();
  pointer("pointerdown", viewport, 320, 100, pen);
  pointer("pointermove", viewport, 140, 175, pen);
  gestureEvent("gesturestart", 1);
  gestureEvent("gesturechange", 2);
  pointer("pointerup", viewport, 140, 175, pen);
  expect(zoom()).toBe(before);
  gestureEvent("gesturechange", 2.2);
  expect(zoom()).toBeCloseTo(before * 1.1);
});

it("pastes frames copied on one board onto an empty one, at the view centre, and keeps that view as they arrive", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  const frame = (boardId: string, id: string, x = 500): DesignFrame => ({
    boardId,
    id,
    title: id,
    html: `<p>${id}</p>`,
    x,
    y: 500,
    width: 200,
    height: 100,
    z: 1,
    updatedAt: "",
  });
  const onPasteFrames = vi.fn();
  const render = (
    boardId: string,
    frames: DesignFrame[],
    target: DesignTarget,
  ) =>
    act(() =>
      root.render(
        <DesignCanvas
          key={boardId}
          frames={frames}
          viewKey={`paste-${boardId}`}
          target={target}
          onTargetChange={vi.fn()}
          mode="canvas"
          onModeChange={vi.fn()}
          onFrameChange={vi.fn()}
          onDuplicate={vi.fn()}
          onPasteFrames={onPasteFrames}
          onDelete={vi.fn()}
          shortcuts
        />,
      ),
    );
  const press = (target: Element, key: string) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key, ctrlKey: true }),
      );
    });
  render("one", [frame("one", "home"), frame("one", "about", 900)], {
    kind: "frame",
    frameIds: ["home", "about"],
  });
  press(container.querySelector(".design-canvas-frame")!, "c");
  render("two", [], { kind: "board" });
  const world = container.querySelector<HTMLElement>(".design-canvas-world")!;
  const before = world.style.transform;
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
  expect(world.style.transform).toBe(before);
});

it("commits a nudge when focus leaves, then nudges the newly selected frame", () => {
  const frame = (id: string, x: number): DesignFrame => ({
    boardId: "b",
    id,
    title: id,
    html: "",
    x,
    y: 0,
    width: 200,
    height: 200,
    z: 1,
    updatedAt: "",
  });
  const frames = [frame("a", 0), frame("b", 400)];
  const onFrameChange = vi.fn();
  const render = (frameId: string) =>
    act(() =>
      root.render(
        <DesignCanvas
          frames={frames}
          viewKey="nudge"
          target={{ kind: "frame", frameIds: [frameId] }}
          onTargetChange={vi.fn()}
          mode="canvas"
          onModeChange={vi.fn()}
          onFrameChange={onFrameChange}
          onDuplicate={vi.fn()}
          onPasteFrames={vi.fn()}
          onDelete={vi.fn()}
        />,
      ),
    );
  const key = (type: string, target: Element, key: string) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key }));
    });
  render("a");
  const [a, b] = container.querySelectorAll<HTMLElement>(
    ".design-canvas-frame",
  );
  act(() => a.focus());
  key("keydown", a, "ArrowDown");
  const prompt = document.createElement("textarea");
  document.body.append(prompt);
  act(() => prompt.focus());
  expect(onFrameChange).toHaveBeenCalledWith([{ ...frames[0], y: 1 }], {
    dx: 0,
    dy: 1,
  });
  render("b");
  key("keydown", b, "ArrowRight");
  // Selecting A while B's arrow is still held saves B before A moves.
  render("a");
  key("keydown", a, "ArrowUp");
  expect(onFrameChange).toHaveBeenLastCalledWith([{ ...frames[1], x: 401 }], {
    dx: 1,
    dy: 0,
  });
  expect(a.style.top).toBe("-1px");
  key("keyup", a, "ArrowUp");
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
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  const frame: DesignFrame = {
    boardId: "b",
    id: "home",
    title: "Home",
    html: "<p>Hi</p>",
    x: 10,
    y: 20,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
  };
  act(() =>
    root.render(
      <DesignCanvas readOnly visible viewKey="read-only" frames={[frame]} />,
    ),
  );
  const element = container.querySelector<HTMLElement>(".design-canvas-frame")!;
  const world = container.querySelector<HTMLElement>(".design-canvas-world")!;
  const viewport = container.querySelector('[role="region"]')!;
  const before = world.style.transform;

  pointer(
    "pointerdown",
    element.querySelector(".design-canvas-frame-label")!,
    100,
    100,
  );
  pointer("pointermove", viewport, 150, 140);
  pointer("pointerup", viewport, 150, 140);
  act(() => element.focus());
  act(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Delete" }),
    );
  });

  expect(element.style.left).toBe("10px");
  expect(world.style.transform).not.toBe(before);
  expect(container.querySelectorAll(".design-canvas-frame")).toHaveLength(1);
  expect(container.querySelector(".design-canvas-handle")).toBeNull();
  // A read-only preview runs only the picker: no inline prototype scripts, no forms.
  const iframe = element.querySelector("iframe")!;
  expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
  expect(iframe.srcdoc).toMatch(/script-src [^;]+;/);
  expect(iframe.srcdoc).not.toMatch(/script-src [^;]*'unsafe-inline'/);

  // Zoom keys act only with focus in the preview: a terminal beside it keeps "!".
  const press = (target: Element, init: KeyboardEventInit) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, ...init }),
      );
    });
  const panned = world.style.transform;
  press(document.body, { key: "!", code: "Digit1", shiftKey: true });
  expect(world.style.transform).toBe(panned);
  press(viewport, { key: "!", code: "Digit1", shiftKey: true });
  expect(world.style.transform).toBe(before);
  press(viewport, { key: "=", code: "Equal", ctrlKey: true });
  expect(world.style.transform).toContain("scale(1.25)");

  // The preview presents on its own; once the window is covered, its keys work from anywhere.
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  act(() => button("design.canvas.present")!.click());
  expect(button("design.canvas.nextFrame")!.disabled).toBe(true);
  press(document.body, { key: "Escape" });
  expect(button("design.canvas.stopPresenting")).toBeNull();
  expect(world.style.transform).toContain("scale(1.25)");
  press(document.body, { key: "f" });
  expect(button("design.canvas.stopPresenting")).toBeNull();
  press(viewport, { key: "f" });
  expect(button("design.canvas.stopPresenting")).not.toBeNull();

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
  expect(button("design.canvas.stopPresenting")).toBeNull();
  press(document.body, { key: "f" });
  press(document.body, { key: "Escape" });
  expect(button("design.canvas.stopPresenting")).toBeNull();
  act(() =>
    root.render(
      <DesignCanvas readOnly visible viewKey="read-only" frames={[frame]} />,
    ),
  );
  expect(button("design.canvas.stopPresenting")).toBeNull();
});

it("fits a board's first frames once, then keeps its view across remounts", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  const frames: DesignFrame[] = [
    {
      boardId: "b",
      id: "wide",
      title: "Wide",
      html: "",
      x: 0,
      y: 0,
      width: 2000,
      height: 1000,
      z: 1,
      updatedAt: "",
    },
  ];
  const mount = (viewKey: string, shown: readonly DesignFrame[]) =>
    act(() =>
      root.render(
        <DesignCanvas readOnly visible viewKey={viewKey} frames={shown} />,
      ),
    );
  const transform = () =>
    container.querySelector<HTMLElement>(".design-canvas-world")!.style
      .transform;
  const remount = () => {
    act(() => root.unmount());
    root = createRoot(container);
  };

  // An empty board keeps no view: its first frames are fitted on the next visit.
  mount("empty-first", []);
  remount();
  mount("empty-first", frames);
  expect(transform()).toContain("scale(0.452)");

  // A user's view survives a reload that shows no frame at first.
  remount();
  mount("kept", frames);
  expect(transform()).toContain("scale(0.452)");
  act(() =>
    container
      .querySelector<HTMLElement>('[aria-label="design.canvas.zoomIn"]')!
      .click(),
  );
  const zoomed = transform();
  expect(zoomed).not.toContain("scale(0.452)");
  remount();
  mount("kept", []);
  mount("kept", frames);
  expect(transform()).toBe(zoomed);
});

it("zooms, fits and toggles target/interact modes from board-wide keys, not while typing", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  const frame: DesignFrame = {
    boardId: "b",
    id: "wide",
    title: "Wide",
    html: "",
    x: 0,
    y: 0,
    width: 2000,
    height: 1000,
    z: 1,
    updatedAt: "",
  };
  const onModeChange = vi.fn();
  act(() =>
    root.render(
      <DesignCanvas
        frames={[frame]}
        viewKey="shortcuts"
        target={{ kind: "board" }}
        onTargetChange={vi.fn()}
        mode="canvas"
        onModeChange={onModeChange}
        onFrameChange={vi.fn()}
        onDuplicate={vi.fn()}
        onPasteFrames={vi.fn()}
        onDelete={vi.fn()}
        shortcuts
      />,
    ),
  );
  const transform = () =>
    container.querySelector<HTMLElement>(".design-canvas-world")!.style
      .transform;
  const press = (init: KeyboardEventInit, target: Element = document.body) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, ...init }),
      );
    });
  press({ key: "!", code: "Digit0", shiftKey: true });
  expect(transform()).toContain("scale(1)");
  press({ key: "!", code: "Digit1", shiftKey: true });
  expect(transform()).toContain("scale(0.452)");
  press({ key: "=", code: "Equal", ctrlKey: true });
  expect(transform()).toContain("scale(0.565");
  // A scrolled viewport (Tab to an offscreen frame) refits from its unscrolled origin.
  const viewport = container.querySelector<HTMLElement>(
    ".design-canvas-viewport",
  )!;
  viewport.scrollLeft = 120;
  viewport.scrollTop = 900;
  press({ key: "!", code: "Digit1", shiftKey: true });
  expect(transform()).toContain("scale(0.452)");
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
  const frame = (id: string, x: number, y: number): DesignFrame => ({
    boardId: "b",
    id,
    title: id,
    html: "",
    x,
    y,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
  });
  const frames = [frame("second", 500, 0), { ...frame("first", 0, 10), z: 2 }];
  const onTargetChange = vi.fn();
  const onFrameChange = vi.fn();
  const onPresentingChange = vi.fn();
  const render = (target: DesignTarget, presenting = true) =>
    act(() =>
      root.render(
        <DesignCanvas
          frames={frames}
          viewKey="present"
          target={target}
          onTargetChange={onTargetChange}
          mode="canvas"
          onModeChange={vi.fn()}
          onFrameChange={onFrameChange}
          onDuplicate={vi.fn()}
          onPasteFrames={vi.fn()}
          onDelete={vi.fn()}
          shortcuts
          presenting={presenting}
          onPresentingChange={onPresentingChange}
        />,
      ),
    );
  const presented = () =>
    container.querySelector<HTMLElement>('[role="toolbar"] [role="status"]')
      ?.title;
  // A click without a move on the topmost frame leaves a live copy that once looped the slide fit.
  render({ kind: "frame", frameIds: ["second"] }, false);
  const label = container.querySelector(
    '[aria-label="first"] .design-canvas-frame-label',
  )!;
  pointer("pointerdown", label, 100, 100);
  pointer("pointerup", label, 100, 100);
  expect(onTargetChange).toHaveBeenLastCalledWith({
    kind: "frame",
    frameIds: ["first"],
  });
  onTargetChange.mockClear();
  render({ kind: "frame", frameIds: ["second"] });
  expect(presented()).toBe("second");
  const shown = container.querySelector('[aria-label="first"]')!;
  const press = (type: string, key: string) =>
    act(() => {
      shown.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key }));
    });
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
  const frame = (id: string, x: number): DesignFrame => ({
    boardId: "b",
    id,
    title: id,
    html: "",
    x,
    y: 0,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
  });
  const frames = [frame("first", 0), frame("second", 500)];
  const onTargetChange = vi.fn();
  const onDelete = vi.fn();
  const render = (target: DesignTarget, presenting: boolean) =>
    act(() =>
      root.render(
        <DesignCanvas
          frames={frames}
          viewKey="present-focus"
          target={target}
          onTargetChange={onTargetChange}
          mode="canvas"
          onModeChange={vi.fn()}
          onFrameChange={vi.fn()}
          onDuplicate={vi.fn()}
          onPasteFrames={vi.fn()}
          onDelete={onDelete}
          shortcuts
          presenting={presenting}
          onPresentingChange={vi.fn()}
        />,
      ),
    );
  const element = (id: string) =>
    container.querySelector<HTMLElement>(`[aria-label="${id}"]`)!;
  const presentOn = (target: DesignTarget, focused: () => HTMLElement) => {
    render(target, false);
    render(target, true);
    act(() => element("second").focus());
    act(() => focused().focus());
    render(target, false);
  };

  // Left on Second while First is edited: Delete then acts on the frame focused, First.
  const first: DesignTarget = { kind: "frame", frameIds: ["first"] };
  presentOn(first, () => element("second"));
  expect(document.activeElement).toBe(element("first"));
  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Delete" }),
    );
  });
  expect(onDelete.mock.calls).toEqual([[["first"]]]);
  // Nothing selected to edit: the canvas region takes the focus.
  presentOn({ kind: "board" }, () => element("second"));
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
    element("second"),
  );
  expect(document.activeElement).toBe(element("second"));
  expect(onTargetChange).not.toHaveBeenCalled();

  // A read-only preview has no edit selection to return to.
  act(() =>
    root.render(
      <DesignCanvas readOnly visible viewKey="present-focus" frames={frames} />,
    ),
  );
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  act(() => button("design.canvas.present").click());
  act(() => element("second").focus());
  act(() => button("design.canvas.stopPresenting").click());
  expect(document.activeElement).toBe(element("second"));
});

it("switches between interact and target without reloading srcDoc, ignoring picks in interact mode", () => {
  const frame: DesignFrame = {
    boardId: "b",
    id: "proto",
    title: "Prototype",
    html: "<button>Open</button>",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
  };
  const onTargetChange = vi.fn();
  const onModeChange = vi.fn();
  const render = (mode: "canvas" | "target" | "interact", presenting = false) =>
    act(() =>
      root.render(
        <DesignCanvas
          frames={[frame]}
          viewKey="modes"
          target={
            presenting
              ? { kind: "frame", frameIds: ["proto"] }
              : { kind: "board" }
          }
          onTargetChange={onTargetChange}
          mode={mode}
          onModeChange={onModeChange}
          onFrameChange={vi.fn()}
          onDuplicate={vi.fn()}
          onPasteFrames={vi.fn()}
          onDelete={vi.fn()}
          presenting={presenting}
        />,
      ),
    );
  render("interact");
  const iframe = container.querySelector("iframe")!;
  const initialSrcDoc = iframe.srcdoc;
  expect(iframe.style.pointerEvents).toBe("");
  expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  expect(iframe.srcdoc).toMatch(/script-src [^;]*'unsafe-inline'/);
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");

  // Prototype scripts cannot forge a pick outside target mode.
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: {
          type: "soreno-frame-pick",
          path: "body > button",
          html: "<button>Open</button>",
        },
      }),
    );
  });
  expect(onTargetChange).not.toHaveBeenCalled();

  // Escape relayed from inside the frame leaves interact mode.
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "soreno-frame-escape" },
      }),
    );
  });
  expect(onModeChange).toHaveBeenCalledWith("canvas");

  render("target");
  expect(iframe.srcdoc).toBe(initialSrcDoc);
  expect(postMessage).toHaveBeenCalledWith(
    { type: "soreno-frame-mode", mode: "target" },
    "*",
  );
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: {
          type: "soreno-frame-pick",
          path: "body > button",
          html: "<button>Open</button>",
        },
      }),
    );
  });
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
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: {
          type: "soreno-frame-pick",
          path: "body > button",
          html: "<button>Open</button>",
        },
      }),
    );
  });
  expect(onTargetChange).not.toHaveBeenCalled();
  render("interact", true);
  expect(iframe.style.pointerEvents).toBe("");
});

it("marks only the frames the agent is reworking as busy", () => {
  const frame = (id: string): DesignFrame => ({
    boardId: "b",
    id,
    title: id,
    html: "",
    x: 0,
    y: 0,
    width: 200,
    height: 200,
    z: 1,
    updatedAt: "",
  });
  act(() =>
    root.render(
      <DesignCanvas
        frames={[frame("a"), frame("b")]}
        viewKey="busy"
        target={{ kind: "board" }}
        onTargetChange={vi.fn()}
        mode="canvas"
        onModeChange={vi.fn()}
        onFrameChange={vi.fn()}
        onDuplicate={vi.fn()}
        onPasteFrames={vi.fn()}
        onDelete={vi.fn()}
        busyFrameIds={new Set(["b"])}
      />,
    ),
  );
  const busy = [
    ...container.querySelectorAll<HTMLElement>('[role="group"]'),
  ].map((element) => [element.getAttribute("aria-label"), element.ariaBusy]);
  expect(busy).toEqual([
    ["a", null],
    ["b", "true"],
  ]);
});
