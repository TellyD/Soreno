import { useEffect } from "react";

export function useNativeShortcutSuppression() {
  useEffect(() => {
    function disableNativeContextMenu(event: MouseEvent) {
      event.preventDefault();
    }
    function disableNativeShortcut(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      const browserShortcut =
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        (key === "r" ||
          key === "g" ||
          (!event.shiftKey && (key === "f" || key === "p")));
      if (browserShortcut || key === "f3" || key === "f5") {
        event.preventDefault();
      }
    }

    document.addEventListener("contextmenu", disableNativeContextMenu);
    document.addEventListener("keydown", disableNativeShortcut);

    return () => {
      document.removeEventListener("contextmenu", disableNativeContextMenu);
      document.removeEventListener("keydown", disableNativeShortcut);
    };
  }, []);
}
