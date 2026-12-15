// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesignFrame } from "../../domain/design";
import { setInputValue } from "../ui/testInput";
import { DesignSelectionTools } from "./DesignSelectionTools";

vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("keeps a typed dimension while the frame is resized elsewhere", () => {
  const frame: DesignFrame = {
    boardId: "b",
    id: "home",
    title: "Home",
    html: "",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    z: 1,
    updatedAt: "",
  };
  const onChange = vi.fn();
  const canvas = document.createElement("div");
  canvas.tabIndex = 0;
  document.body.append(canvas);
  const render = (current: DesignFrame) =>
    act(() =>
      root.render(
        <DesignSelectionTools
          selection={[current]}
          onChange={onChange}
          focusCanvas={() => canvas.focus()}
        />,
      ),
    );
  const width = () =>
    container.querySelector<HTMLInputElement>(
      '[aria-label="design.canvas.width"]',
    )!;
  const key = (name: string) =>
    act(() => {
      width().dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true }),
      );
    });
  render(frame);
  const input = width();

  // Focused but untouched, the field follows the agent's resize.
  act(() => input.focus());
  render({ ...frame, width: 500 });
  expect(input.value).toBe("500");
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);

  // Typing survives a concurrent resize; Escape then shows the latest width, unwritten.
  act(() => setInputValue(input, "800"));
  render({ ...frame, width: 600, height: 700 });
  expect(width()).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("800");
  key("Escape");
  expect(input.value).toBe("600");
  expect(onChange).not.toHaveBeenCalled();

  // Enter commits the typed width over every other field's latest value.
  act(() => {
    input.focus();
    setInputValue(input, "800");
  });
  const latest = { ...frame, width: 650, height: 750, title: "Renamed" };
  render(latest);
  expect(input.value).toBe("800");
  key("Enter");
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...latest, width: 800 }]);
  expect(document.activeElement).toBe(canvas);
  canvas.remove();
});
