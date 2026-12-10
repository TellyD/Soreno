import { useEffect, type RefObject } from "react";
import { isModalOpen } from "../../domain/keyboard";

export function useSessionShortcuts({
  showAdjacentSession,
  showNextAttentionSession,
  openLauncher,
}: {
  showAdjacentSession: RefObject<(step: 1 | -1) => boolean>;
  showNextAttentionSession: RefObject<() => void>;
  openLauncher: RefObject<() => boolean>;
}) {
  useEffect(() => {
    function handleSessionShortcut(event: KeyboardEvent) {
      if (event.isComposing || event.altKey || isModalOpen()) return;
      if (event.key === "Tab" && event.ctrlKey && !event.metaKey) {
        if (!showAdjacentSession.current(event.shiftKey ? -1 : 1)) return;
      } else if (
        event.shiftKey &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "u"
      ) {
        showNextAttentionSession.current();
      } else if (
        event.shiftKey &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "n"
      ) {
        if (!openLauncher.current()) return;
      } else return;
      event.preventDefault();
      event.stopPropagation();
    }
    document.addEventListener("keydown", handleSessionShortcut, true);
    return () =>
      document.removeEventListener("keydown", handleSessionShortcut, true);
  }, []);
}
