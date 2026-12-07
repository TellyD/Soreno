import { useEffect, useRef, useState } from "react";
import {
  emptyNavigationHistory,
  recordLocation,
  settleStep,
  stepHistory,
  type NavigationHistory,
  type NavigationResult,
} from "../domain/navigationHistory";

const isMacOS = import.meta.env.TAURI_ENV_PLATFORM === "darwin";

export type NavigationControls = {
  canGoBack: boolean;
  canGoForward: boolean;
  /** False when there is no location that way. */
  go: (step: -1 | 1) => boolean;
};

/** Back and forward through the locations shown; `null` while the location is still loading. */
export function useNavigationHistory<T>(
  location: T | null,
  navigate: (location: T) => Promise<NavigationResult>,
): NavigationControls {
  const [history, setHistoryState] = useState<NavigationHistory<T>>(
    emptyNavigationHistory,
  );
  const historyRef = useRef(history);
  const setHistory = (next: NavigationHistory<T>) => {
    historyRef.current = next;
    setHistoryState(next);
  };
  const locationRef = useRef(location);
  locationRef.current = location;
  // A step lands through intermediate locations: only where it ends is recorded.
  const stepping = useRef(false);
  const locationKey = location === null ? null : JSON.stringify(location);
  useEffect(() => {
    if (location !== null && !stepping.current)
      setHistory(recordLocation(historyRef.current, location, Date.now()));
  }, [locationKey]);

  const go = (step: -1 | 1): boolean => {
    if (stepping.current) return true;
    const from = historyRef.current;
    const stepped = stepHistory(from, step, Date.now());
    if (stepped === from) return false;
    stepping.current = true;
    setHistory(stepped);
    void navigate(from.entries[stepped.index])
      .catch((): NavigationResult => "refused")
      .then((result) => {
        stepping.current = false;
        if (historyRef.current !== stepped) return;
        const settled = settleStep(
          from,
          step,
          result,
          locationRef.current,
          Date.now(),
        );
        setHistory(settled);
        // A gone location is skipped: the step goes on to the next one that way.
        if (result === "missing" && goRef.current(step)) return;
        if (result === "shown") return;
        // The screen may have moved before the step failed: what is shown becomes a new entry, now or when it renders.
        const shown = locationRef.current;
        const unsettled = { ...settled, changedAt: -Infinity };
        setHistory(
          shown === null
            ? unsettled
            : recordLocation(unsettled, shown, Date.now()),
        );
      });
    return true;
  };
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    // Bubble phase: editors (outdent, indent) and the terminal (Ctrl+[ as Escape) keep keys they handle.
    function goFromKeyboard(event: KeyboardEvent) {
      // Physical keys too: AZERTY types "[" and "]" with AltGr, so Ctrl+^ and Ctrl+$ stand in.
      const step =
        event.key === "[" || event.code === "BracketLeft"
          ? -1
          : event.key === "]" || event.code === "BracketRight"
            ? 1
            : null;
      if (
        step === null ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        (isMacOS
          ? !event.metaKey || event.ctrlKey
          : !event.ctrlKey || event.metaKey) ||
        document.querySelector('[aria-modal="true"]') ||
        !goRef.current(step)
      )
        return;
      event.preventDefault();
    }
    // Mouse back (3) and forward (4); wry synthesizes them on Linux and macOS.
    function goFromMouse(event: MouseEvent) {
      if (event.button !== 3 && event.button !== 4) return;
      // The webview would otherwise step its own history, including a Design frame's.
      event.preventDefault();
      if (!document.querySelector('[aria-modal="true"]'))
        goRef.current(event.button === 3 ? -1 : 1);
    }
    document.addEventListener("keydown", goFromKeyboard);
    document.addEventListener("mouseup", goFromMouse);
    return () => {
      document.removeEventListener("keydown", goFromKeyboard);
      document.removeEventListener("mouseup", goFromMouse);
    };
  }, []);

  return {
    canGoBack: history.index > 0,
    canGoForward: history.index < history.entries.length - 1,
    go,
  };
}
