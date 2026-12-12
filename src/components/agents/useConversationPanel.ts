import { useId, useLayoutEffect, useRef, useState } from "react";

export function useConversationPanel() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (open) toggleRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  return { open, id, toggleRef, toggle: () => setOpen(!open) };
}
