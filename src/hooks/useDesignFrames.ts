import { useEffect, useReducer } from "react";
import * as api from "../data/designApi";
import type { DesignFrame } from "../domain/design";
import { effectSubscription } from "./effectSubscription";

// Last frames read per board: a remounted view shows them at once while a fresh read runs.
// shortcut: never evicted, bound it if many large boards make memory grow.
export const designFrameCache = new Map<string, DesignFrame[]>();
const previewCache = new Map<string, DesignFrame[]>();

/** A board's frames for a read-only view, reloaded when its agent writes one and whenever it turns `live`; null until first read. */
export function useDesignFrames(
  boardId: string | null,
  preview = false,
  live = true,
) {
  const cache = preview ? previewCache : designFrameCache;
  const [, refresh] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    if (!boardId || !live) return;
    let request = 0;
    const reload = async () => {
      const current = ++request;
      try {
        const frames = await api.loadDesignFrames(boardId, preview);
        if (subscription.disposed || current !== request) return;
        cache.set(boardId, frames);
        refresh();
      } catch {
        // The preview keeps its last frames; the board view reports errors.
      }
    };
    // Read only once subscribed: a frame written before registration would be missed.
    const subscription = effectSubscription(
      api.listenDesignFramesChanged((changed) => {
        if (changed === boardId) void reload();
      }),
    );
    void subscription.ready.then(() => {
      if (!subscription.disposed) void reload();
    });
    return subscription.dispose;
  }, [boardId, preview, live]);

  return boardId ? (cache.get(boardId) ?? null) : null;
}
