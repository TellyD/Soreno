import { useEffect, useRef, useState } from "react";
import { readForgeRequests } from "../../data/forgeApi";
import {
  agentAutoSettleIds,
  agentAutoSettles,
  agentExpiredSettledIds,
  emptyAgentInboxTracking,
  inboxTime,
  observeAgentInbox,
  seeAgentInbox,
  type AgentInbox,
  type AgentInboxRecord,
  type AgentInboxRecords,
} from "../../domain/agentInbox";
import type {
  AgentSession,
  AgentSessionStatus,
} from "../../domain/agentSessions";
import type { ForgeRequestSummary } from "../../domain/forge";
import { isMacOS } from "../../domain/keyboard";
import { dismissNotification, notifyInfo } from "../../notifications";
import { writeStoredJson } from "../../data/localStoragePreference";
import type { AgentStrings } from "./agentStrings";
import { agentInboxKey, readAgentInbox } from "./agentWorkspaceStorage";

const autoSettleIntervalMs = 15 * 60_000;
const undoMs = 5_000;
const undoKey = "agent-inbox:undo";

type AgentInboxOptions = {
  /** Until the workspace loads, the session list is unknown and records must stay. */
  ready: boolean;
  sessions: readonly AgentSession[];
  statuses: ReadonlyMap<string, AgentSessionStatus>;
  /** Auto-settle for sessions without their own choice. */
  autoSettleByDefault: boolean;
  /** Until the settings load, the default is unknown: nothing is settled automatically. */
  autoSettleReady: boolean;
  /** Working, waiting or unread: never settled automatically. */
  autoSettleBlocked: (id: string) => boolean;
  /** Where the session's pull requests are read, when its checkout is on a branch. */
  pullRequestScope: (
    session: AgentSession,
  ) => { projectId: string; branch: string } | null;
  undoLabel: string;
  /** Sessions on screen: seeing one clears its woken mark. */
  displayed: ReadonlySet<string>;
  /** Days before a settled session is deleted; 0 keeps them. */
  settledRetentionDays: number;
  settledProtection: (
    session: AgentSession,
  ) => keyof AgentStrings["settledProtection"] | null;
  deleteSettled: (ids: string[]) => void;
};

export type AgentInboxControls = {
  records: AgentInboxRecords;
  settledRetentionDays: number | null;
  settledProtection: AgentInboxOptions["settledProtection"];
  now: number;
  /** Start of the turn under way, when the app saw it begin. */
  turnStartedAt: (id: string) => number | undefined;
  offerUndo: (message: string, revert: () => void) => void;
  settle: (ids: readonly string[], message: string) => void;
  unsettle: (ids: readonly string[]) => void;
  snooze: (id: string, until: string, message: string) => void;
  wake: (ids: readonly string[]) => void;
  /** Clears the woken mark, as seeing the session does. */
  see: (ids: readonly string[]) => void;
  setAutoSettle: (id: string, never: boolean) => void;
};

/** Settled and snoozed sessions, turn dates and auto-settlement, persisted locally. */
export function useAgentInbox(options: AgentInboxOptions): AgentInboxControls {
  const { ready, sessions, statuses } = options;
  const [inbox, setInbox] = useState(readAgentInbox);
  const inboxRef = useRef(inbox);
  const tracking = useRef(emptyAgentInboxTracking);
  const [now, setNow] = useState(Date.now);
  const latest = useRef(options);
  latest.current = options;
  const undo = useRef<(() => void) | null>(null);
  const undoTimer = useRef<number | undefined>(undefined);

  function commit(change: (inbox: AgentInbox) => AgentInbox) {
    const next = change(inboxRef.current);
    if (next === inboxRef.current) return;
    inboxRef.current = next;
    setInbox(next);
  }
  function update(
    ids: readonly string[],
    change: (record: AgentInboxRecord) => AgentInboxRecord | undefined,
  ) {
    commit((current) => {
      const records = { ...current.records };
      for (const id of ids) {
        const record = change(records[id] ?? {});
        if (record) records[id] = record;
        else delete records[id];
      }
      return { ...current, records };
    });
  }
  function offerUndo(message: string, revert: () => void) {
    window.clearTimeout(undoTimer.current);
    const run = () => {
      if (undo.current !== run) return;
      undo.current = null;
      window.clearTimeout(undoTimer.current);
      dismissNotification(undoKey);
      revert();
    };
    undo.current = run;
    notifyInfo(message, {
      key: undoKey,
      action: { label: latest.current.undoLabel, onAction: run },
    });
    undoTimer.current = window.setTimeout(() => {
      if (undo.current === run) undo.current = null;
      dismissNotification(undoKey);
    }, undoMs);
  }
  /** Applies a change, then offers to restore the fields it changed, keeping later updates. */
  function undoable(
    ids: readonly string[],
    message: string,
    fields: readonly ("settledAt" | "snoozedAt" | "snoozedUntil" | "wokeAt")[],
    change: (record: AgentInboxRecord) => AgentInboxRecord,
  ) {
    const previous = ids.map((id) => inboxRef.current.records[id] ?? {});
    update(ids, change);
    offerUndo(message, () => {
      let index = 0;
      update(ids, (current) => {
        const before = previous[index++];
        const record = { ...current };
        for (const field of fields) {
          if (before[field] === undefined) delete record[field];
          else record[field] = before[field];
        }
        return Object.keys(record).length > 0 ? record : undefined;
      });
    });
  }
  const settled =
    (at: string) =>
    ({
      snoozedAt: _snoozedAt,
      snoozedUntil: _snoozedUntil,
      wokeAt: _wokeAt,
      ...record
    }: AgentInboxRecord): AgentInboxRecord => ({ ...record, settledAt: at });

  useEffect(() => writeStoredJson(agentInboxKey, inbox), [inbox]);

  function see(ids: Iterable<string>) {
    commit((current) => {
      const records = seeAgentInbox(current.records, ids, Date.now());
      return records === current.records ? current : { ...current, records };
    });
  }
  const displayedKey = [...options.displayed].join("\n");
  useEffect(() => see(options.displayed), [displayedKey, inbox, now]);

  useEffect(() => {
    if (!ready) return;
    const at = Date.now();
    const observed = observeAgentInbox(
      inboxRef.current.records,
      tracking.current,
      statuses,
      new Set(sessions.map(({ id }) => id)),
      at,
    );
    tracking.current = observed.tracking;
    commit((current) =>
      observed.records === current.records
        ? current
        : { ...current, records: observed.records },
    );
    setNow(at);
  }, [ready, sessions, statuses]);

  // Re-places rows when a snooze wakes; an hourly check covers far wakes.
  useEffect(() => {
    const next = Math.min(
      ...Object.values(inbox.records)
        .map(({ snoozedUntil }) => inboxTime(snoozedUntil))
        .filter((deadline) => deadline > now),
    );
    if (next === Infinity) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(next - Date.now(), 3_600_000),
    );
    return () => window.clearTimeout(timer);
  }, [inbox, now]);

  // Ages and snooze labels move with the clock even when no poll changes the statuses.
  useEffect(() => {
    let timer: number;
    const schedule = () => {
      timer = window.setTimeout(
        () => {
          setNow(Date.now());
          schedule();
        },
        60_000 - (Date.now() % 60_000),
      );
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!ready || !options.autoSettleReady) return;
    let disposed = false;
    async function autoSettle() {
      const {
        sessions,
        autoSettleByDefault,
        autoSettleBlocked,
        pullRequestScope,
      } = latest.current;
      const expired = agentExpiredSettledIds(
        sessions,
        inboxRef.current.records,
        Date.now(),
        latest.current.settledRetentionDays,
        (session) => latest.current.settledProtection(session) !== null,
      );
      if (expired.length > 0) latest.current.deleteSettled(expired);
      // shortcut: the exclusion reads the raw status, so a working session caught on an unknown-activity poll during a check can be settled; also test the tracked activity if that shows up.
      const scopes = new Map(
        sessions.flatMap((session) => {
          const record = inboxRef.current.records[session.id];
          const scope =
            record?.settledAt ||
            !agentAutoSettles(record, autoSettleByDefault) ||
            autoSettleBlocked(session.id)
              ? null
              : pullRequestScope(session);
          return scope ? [[session.id, scope] as const] : [];
        }),
      );
      const projectIds = [
        ...new Set([...scopes.values()].map(({ projectId }) => projectId)),
      ];
      // No forge, no login or no network: only the inactivity rule applies.
      // shortcut: only the 50 most recently created closed requests are read, so in a busy repository an older request closed late is missed; filter the forge request by branch if settlements go missing.
      const results = await Promise.allSettled(
        projectIds.map((id) => readForgeRequests(id, "closed", "")),
      );
      if (disposed) return;
      const requests = new Map<string, ForgeRequestSummary[]>(
        projectIds.map((id, index) => {
          const result = results[index];
          return [id, result.status === "fulfilled" ? result.value : []];
        }),
      );
      const at = Date.now();
      // shortcut: scopes are read before the forge answers, so a branch switched meanwhile is judged on its old branch's pull requests; re-read the scope here if a wrong settle shows up.
      const ids = agentAutoSettleIds(
        latest.current.sessions,
        inboxRef.current,
        at,
        latest.current.autoSettleByDefault,
        latest.current.autoSettleBlocked,
        (session) => {
          const scope = scopes.get(session.id);
          return scope
            ? (requests.get(scope.projectId) ?? []).filter(
                (request) =>
                  request.sourceBranch === scope.branch &&
                  !request.crossRepository,
              )
            : [];
        },
      );
      if (ids.length > 0) {
        update(ids, settled(new Date(at).toISOString()));
        setNow(at);
      }
    }
    void autoSettle();
    const timer = window.setInterval(
      () => void autoSettle(),
      autoSettleIntervalMs,
    );
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [ready, options.autoSettleReady, options.autoSettleByDefault]);

  useEffect(() => {
    // Ctrl+Z belongs to the terminal, text fields and dialogs: only the rail or an unfocused window undoes.
    function handleUndo(event: KeyboardEvent) {
      const focused = document.activeElement;
      if (
        !undo.current ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "z" ||
        !(isMacOS ? event.metaKey : event.ctrlKey) ||
        (focused &&
          focused !== document.body &&
          (!focused.closest(".agent-rail") ||
            focused.matches("input, textarea, select, [contenteditable]") ||
            focused.closest("[aria-modal='true']")))
      )
        return;
      event.preventDefault();
      undo.current();
    }
    document.addEventListener("keydown", handleUndo);
    return () => {
      document.removeEventListener("keydown", handleUndo);
      window.clearTimeout(undoTimer.current);
    };
  }, []);

  return {
    records: inbox.records,
    settledRetentionDays: options.autoSettleReady
      ? options.settledRetentionDays
      : null,
    settledProtection: options.settledProtection,
    now,
    turnStartedAt: (id: string) => tracking.current.turnStarts.get(id),
    offerUndo,
    // The countdown reads `now`: it starts from the settlement instant, not the last tick.
    settle: (ids: readonly string[], message: string) => {
      const at = Date.now();
      undoable(
        ids,
        message,
        ["settledAt", "snoozedAt", "snoozedUntil", "wokeAt"],
        settled(new Date(at).toISOString()),
      );
      setNow(at);
    },
    unsettle: (ids: readonly string[]) =>
      update(ids, ({ settledAt: _settledAt, ...record }) => ({
        ...record,
        unsettledAt: new Date().toISOString(),
      })),
    snooze: (id: string, until: string, message: string) =>
      undoable(
        [id],
        message,
        ["snoozedAt", "snoozedUntil", "wokeAt"],
        ({ wokeAt: _wokeAt, ...record }) => ({
          ...record,
          snoozedAt: new Date().toISOString(),
          snoozedUntil: until,
        }),
      ),
    wake: (ids: readonly string[]) =>
      update(
        ids,
        ({
          snoozedAt: _snoozedAt,
          snoozedUntil: _snoozedUntil,
          wokeAt: _wokeAt,
          ...record
        }) => record,
      ),
    see,
    // Only a choice that differs from the default is stored, so the session follows later default changes otherwise.
    setAutoSettle: (id: string, never: boolean) =>
      update([id], ({ autoSettle: _autoSettle, ...record }) =>
        never === latest.current.autoSettleByDefault
          ? { ...record, autoSettle: never ? "never" : "on" }
          : record,
      ),
  };
}
