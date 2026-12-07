// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { NavigationResult } from "../domain/navigationHistory";
import {
  useNavigationHistory,
  type NavigationControls,
} from "./useNavigationHistory";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.useRealTimers());

it("stays put when refused, skips a gone location, ignores a slow step's intermediate locations and follows a screen that moved before a refusal", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  let controls!: NavigationControls;
  let settle!: (result: NavigationResult) => void;
  const navigate = vi.fn(
    (_location: string) =>
      new Promise<NavigationResult>((resolve) => (settle = resolve)),
  );
  function Harness({ location }: { location: string }) {
    controls = useNavigationHistory(location, navigate);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (location: string, at: number) =>
    act(() => {
      vi.setSystemTime(at);
      root.render(<Harness location={location} />);
    });
  try {
    ["a", "b", "c", "d"].forEach((location, i) => show(location, i * 1000));
    act(() => void controls.go(-1));
    await act(async () => settle("refused"));
    expect(controls.canGoForward).toBe(false);
    act(() => void controls.go(-1));
    expect(navigate).toHaveBeenLastCalledWith("c");
    await act(async () => settle("missing"));
    expect(navigate).toHaveBeenLastCalledWith("b");
    // A slow save: the view changes, then the note, over a second.
    show("b-view", 5000);
    expect(controls.go(-1)).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(3);
    show("b", 6000);
    await act(async () => settle("shown"));
    expect(controls.canGoBack).toBe(true);
    act(() => void controls.go(1));
    expect(navigate).toHaveBeenLastCalledWith("d");
    show("d", 7000);
    await act(async () => settle("shown"));
    // The view changes, then the save fails: back returns to where the step started.
    act(() => void controls.go(-1));
    show("b-view", 9000);
    await act(async () => settle("refused"));
    act(() => void controls.go(-1));
    expect(navigate).toHaveBeenLastCalledWith("d");
  } finally {
    act(() => root.unmount());
  }
});
