import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../data/automationsApi";
import type {
  AgentAutomation,
  AgentAutomationInput,
} from "../domain/automations";
import { useBackendErrorFormatter } from "./useBackendErrorFormatter";
import { notifyError } from "../notifications";

const VISIBLE_REFRESH_INTERVAL = 30_000;
// Outside the view only the activity bar count needs them.
const BACKGROUND_REFRESH_INTERVAL = 300_000;

const replaced = (list: AgentAutomation[], next: AgentAutomation) =>
  list.some((item) => item.sessionId === next.sessionId)
    ? list.map((item) => (item.sessionId === next.sessionId ? next : item))
    : [...list, next];

export type AgentAutomationsState = {
  automations: AgentAutomation[];
  loaded: boolean;
  save: (input: AgentAutomationInput) => Promise<AgentAutomation>;
  remove: (sessionId: string, forgetLocally: boolean) => Promise<void>;
  run: (sessionId: string) => Promise<void>;
  markSeen: (sessionId: string) => Promise<void>;
};

/**
 * Automations and their last runs, read from the servers of `connectedProjectIds`: often while
 * `visible`, rarely otherwise. Dormant projects are never listed there: reading must not wake a server.
 */
export function useAgentAutomations(
  enabled: boolean,
  visible: boolean,
  connectedProjectIds: readonly string[],
): AgentAutomationsState {
  const formatError = useBackendErrorFormatter();
  const [automations, setAutomations] = useState<AgentAutomation[]>([]);
  const [loaded, setLoaded] = useState(false);
  const refreshKey = connectedProjectIds.join("\n");
  const lastPass = useRef<{ key: string; at: number } | null>(null);

  // Opening or leaving the view rereads the local list, which also retries a failed first read.
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void api.loadAgentAutomations().then(
      (list) => {
        if (!current) return;
        setAutomations(list);
        setLoaded(true);
      },
      (reason) => notifyError(formatError(reason)),
    );
    return () => {
      current = false;
    };
  }, [enabled, visible]);

  // shortcut: a read still pending when the view opens or closes is not awaited by the next pass, and a pass
  // checks `document.hidden` only before starting; share the in-flight pass if slow servers pile reads up.
  // One pass at a time, then the next one later: a slow server never stacks reads.
  useEffect(() => {
    if (!enabled || !loaded || !refreshKey) return;
    const interval = visible
      ? VISIBLE_REFRESH_INTERVAL
      : BACKGROUND_REFRESH_INTERVAL;
    let current = true;
    let timer: number | undefined;
    const refresh = async () => {
      lastPass.current = { key: refreshKey, at: Date.now() };
      // A hidden window reads nothing; the next pass after it shows again catches up.
      if (!document.hidden)
        for (const projectId of refreshKey.split("\n")) {
          try {
            const list = await api.refreshAgentAutomations(projectId);
            if (current) setAutomations(list);
          } catch (reason) {
            // Keyed: an unreachable server keeps one notice, not one per pass.
            if (current)
              notifyError(formatError(reason), {
                key: `automations-refresh:${projectId}`,
              });
          }
          if (!current) return;
        }
      if (current) timer = window.setTimeout(refresh, interval);
    };
    // Switching between the view and the rest waits out the current interval; a new server reads now.
    const previous = lastPass.current;
    const wait =
      previous?.key === refreshKey ? previous.at + interval - Date.now() : 0;
    if (wait > 0) timer = window.setTimeout(refresh, wait);
    else void refresh();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [enabled, visible, loaded, refreshKey]);

  const save = useCallback(async (input: AgentAutomationInput) => {
    const saved = await api.saveAgentAutomation(input);
    setAutomations((list) => replaced(list, saved));
    return saved;
  }, []);
  const remove = useCallback(
    async (sessionId: string, forgetLocally: boolean) => {
      await api.deleteAgentAutomation(sessionId, forgetLocally);
      setAutomations((list) =>
        list.filter((item) => item.sessionId !== sessionId),
      );
    },
    [],
  );
  const run = useCallback(async (sessionId: string) => {
    const updated = await api.runAgentAutomation(sessionId);
    setAutomations((list) => replaced(list, updated));
  }, []);
  const markSeen = useCallback(async (sessionId: string) => {
    const updated = await api.markAgentAutomationSeen(sessionId);
    setAutomations((list) => replaced(list, updated));
  }, []);

  return { automations, loaded, save, remove, run, markSeen };
}
