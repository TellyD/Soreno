import { useEffect, useState } from "react";
import { loadDesignConversation } from "../data/designApi";
import type { DesignConversationEntry } from "../domain/design";

/** The board's conversation, reloaded whenever `revision` changes. */
export function useDesignConversation(boardId: string, revision: string) {
  const [loaded, setLoaded] = useState<{
    boardId: string;
    entries: DesignConversationEntry[];
  } | null>(null);

  useEffect(() => {
    let disposed = false;
    loadDesignConversation(boardId).then(
      (entries) => {
        if (!disposed) setLoaded({ boardId, entries });
      },
      // The conversation keeps its last lines; the next revision reads again.
      () => undefined,
    );
    return () => {
      disposed = true;
    };
  }, [boardId, revision]);

  return loaded?.boardId === boardId ? loaded.entries : [];
}
