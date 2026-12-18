/*
 * Session inbox rules adapted from T3 Code (packages/client-runtime/src/state/
 * threadList.ts, threadInbox.ts and threadSettled.ts).
 *
 * MIT License
 *
 * Copyright (c) 2026 T3 Tools Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import {
  agentSessionActivity,
  type AgentSession,
  type AgentSessionActivity,
  type AgentSessionStatus,
} from "./agentSessions";

export type AgentInboxRecord = {
  settledAt?: string;
  /** Last reactivation: left Settled by hand or with a new turn. */
  unsettledAt?: string;
  snoozedAt?: string;
  snoozedUntil?: string;
  turnStartedAt?: string;
  turnEndedAt?: string;
  /** Overrides the global auto-settle default for this session. */
  autoSettle?: "never" | "on";
  /** A snooze that ended early; a scheduled one reads from `snoozedUntil` once past. */
  wokeAt?: string;
};

export type AgentInboxRecords = Readonly<Record<string, AgentInboxRecord>>;

export type AgentInbox = {
  /** Start of tracking: activity before it is unknown, so inactivity counts from here at the earliest. */
  since: string;
  records: AgentInboxRecords;
};

/** In-memory only: turns are dated from the transitions seen while the app runs. */
export type AgentInboxTracking = {
  activities: ReadonlyMap<string, AgentSessionActivity>;
  /** Start of the turn under way; unknown when it began before the app saw it. */
  turnStarts: ReadonlyMap<string, number>;
  /** Sessions stopped mid-turn, until their next transition: a reattach resumes that turn. */
  cut: ReadonlySet<string>;
};

export const emptyAgentInboxTracking: AgentInboxTracking = {
  activities: new Map(),
  turnStarts: new Map(),
  cut: new Set(),
};

/** A wait belongs to the turn it interrupts. */
const ongoingTurn = (activity: AgentSessionActivity) =>
  activity === "working" || activity === "awaiting";

/** A turn already under way when first seen: its start is known only if no end followed it. */
const knownTurnStart = (record: AgentInboxRecord | undefined) => {
  const start = inboxTime(record?.turnStartedAt);
  return start > inboxTime(record?.turnEndedAt) ? start : undefined;
};

const AUTO_SETTLE_INACTIVE_MS = 7 * 24 * 60 * 60_000;

export const agentAutoSettles = (
  record: AgentInboxRecord | undefined,
  byDefault: boolean,
) => (record?.autoSettle ? record.autoSettle === "on" : byDefault);
export const SETTLED_INITIAL_COUNT = 10;
export const SETTLED_PAGE_COUNT = 25;
/** A wake so far out it never comes; the session stays snoozed until woken. */
export const INDEFINITE_SNOOZE_UNTIL = "9999-12-31T23:59:59.000Z";

export const inboxTime = (iso: string | undefined) => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : 0;
};

export const agentSnoozed = (
  record: AgentInboxRecord | undefined,
  now: number,
) => inboxTime(record?.snoozedUntil) > now;

/** When the session last came back: creation, reactivation, or the start or end of its last turn. */
export const agentReturnAt = (
  session: AgentSession,
  record: AgentInboxRecord | undefined,
) =>
  Math.max(
    inboxTime(session.createdAt),
    inboxTime(record?.unsettledAt),
    inboxTime(record?.turnStartedAt),
    inboxTime(record?.turnEndedAt),
  );

/** When a snooze ended without the user waking it, until the session is seen. */
export function agentWokeAt(
  record: AgentInboxRecord | undefined,
  now: number,
): string | null {
  if (record?.wokeAt) return record.wokeAt;
  return record?.snoozedUntil && inboxTime(record.snoozedUntil) <= now
    ? record.snoozedUntil
    : null;
}

/** Ends the snooze; the session reads as woken until seen. */
const awake = (
  { snoozedAt: _at, snoozedUntil, ...record }: AgentInboxRecord,
  at: string,
  now: number,
): AgentInboxRecord =>
  snoozedUntil
    ? {
        ...record,
        wokeAt: inboxTime(snoozedUntil) > now ? at : snoozedUntil,
      }
    : record;

/** Clears the woken mark of the sessions the user is looking at. */
export function seeAgentInbox(
  records: AgentInboxRecords,
  ids: Iterable<string>,
  now: number,
): AgentInboxRecords {
  let next: Record<string, AgentInboxRecord> | null = null;
  for (const id of ids) {
    const record = records[id];
    if (!agentWokeAt(record, now)) continue;
    const {
      wokeAt: _wokeAt,
      snoozedAt: _snoozedAt,
      snoozedUntil: _snoozedUntil,
      ...seen
    } = record;
    next ??= { ...records };
    next[id] = seen;
  }
  return next ?? records;
}

/**
 * Applies one status refresh. A new turn reactivates a settled session; a new turn,
 * a new wait or a failed turn wakes a snoozed one. Records of removed sessions go.
 */
export function observeAgentInbox(
  records: AgentInboxRecords,
  tracking: AgentInboxTracking,
  statuses: ReadonlyMap<string, AgentSessionStatus>,
  sessionIds: ReadonlySet<string>,
  now: number,
): { records: AgentInboxRecords; tracking: AgentInboxTracking } {
  const at = new Date(now).toISOString();
  const activities = new Map<string, AgentSessionActivity>();
  const turnStarts = new Map<string, number>();
  const cut = new Set<string>();
  let next: Record<string, AgentInboxRecord> | null = null;
  const update = (
    id: string,
    change: (record: AgentInboxRecord) => AgentInboxRecord,
  ) => {
    next ??= { ...records };
    next[id] = change(next[id] ?? {});
  };
  for (const id of Object.keys(records))
    if (!sessionIds.has(id)) {
      next ??= { ...records };
      delete next[id];
    }
  for (const id of sessionIds) {
    const status = statuses.get(id);
    const previous = tracking.activities.get(id);
    const reported = agentSessionActivity(status);
    // Missing status or unknown activity is not a transition.
    const activity =
      previous !== undefined && (status === undefined || reported === "running")
        ? previous
        : reported;
    // An unknown first activity leaves the session untracked so its next known one is a first observation.
    if (previous === undefined && activity === "running") continue;
    activities.set(id, activity);
    // A reattached SSH run goes on with the turn its lost connection cut off.
    // shortcut: a run that ends while detached and a scheduled run that replaces it before the reattach read as that turn going on; compare the host's run id if automations hit it.
    // shortcut: a turn first seen under way keeps an unknown start in tracking, yet resuming it after a cut takes the record's older turnStartedAt; carry the tracked start in `cut` if durations look wrong.
    const resumed =
      previous === "stopped" &&
      tracking.cut.has(id) &&
      status?.reattached === true &&
      ongoingTurn(activity);
    const turnStart = ongoingTurn(activity)
      ? previous === undefined
        ? knownTurnStart(records[id])
        : resumed
          ? inboxTime(records[id]?.turnStartedAt) || undefined
          : ongoingTurn(previous)
            ? tracking.turnStarts.get(id)
            : now
      : undefined;
    if (turnStart !== undefined) turnStarts.set(id, turnStart);
    // shortcut: a turn that starts and fails between two polls leaves the activity unchanged, so it neither dates the turn nor wakes a snooze; compare turnEnd too if instant failures show up.
    if (previous === undefined || previous === activity) {
      if (tracking.cut.has(id)) cut.add(id);
      continue;
    }
    const ongoing = ongoingTurn(previous);
    if (ongoing && activity === "stopped") cut.add(id);
    // Answering a wait resumes the same turn; a wait seen before any work starts one.
    if (resumed) update(id, ({ turnEndedAt: _ended, ...record }) => record);
    else if (!ongoing && ongoingTurn(activity))
      update(id, ({ settledAt, ...record }) => ({
        ...awake(record, at, now),
        turnStartedAt: at,
        ...(settledAt ? { unsettledAt: at } : {}),
      }));
    if (activity === "working") continue;
    // A wait belongs to its turn.
    if (activity === "awaiting" || (ongoing && status?.turnEnd === "failed"))
      update(id, (record) => ({ ...awake(record, at, now), turnEndedAt: at }));
    else if (ongoing) update(id, (record) => ({ ...record, turnEndedAt: at }));
  }
  return {
    records: next ?? records,
    tracking: { activities, turnStarts, cut },
  };
}

/**
 * Sessions to settle: 7 days without activity, or a pull request of their branch
 * merged or closed. Never one that works, waits, is snoozed or holds an unread turn.
 */
export function agentAutoSettleIds(
  sessions: readonly AgentSession[],
  { since, records }: AgentInbox,
  now: number,
  byDefault: boolean,
  blocked: (id: string) => boolean,
  closedRequests: (session: AgentSession) => readonly { createdAt: string }[],
): string[] {
  return sessions.flatMap((session) => {
    const record = records[session.id];
    if (
      record?.settledAt ||
      !agentAutoSettles(record, byDefault) ||
      agentSnoozed(record, now) ||
      blocked(session.id)
    )
      return [];
    // shortcut: a pull request opened before the session or its reactivation never settles it, as closing dates are not read; read them if such sessions linger.
    const linkedAfter = Math.max(
      inboxTime(session.createdAt),
      inboxTime(record?.unsettledAt),
    );
    const inactive =
      now - Math.max(agentReturnAt(session, record), inboxTime(since)) >=
      AUTO_SETTLE_INACTIVE_MS;
    return inactive ||
      closedRequests(session).some(
        (request) => inboxTime(request.createdAt) > linkedAfter,
      )
      ? [session.id]
      : [];
  });
}

export const agentSettledDeadline = (settledAt: string, days: number) =>
  inboxTime(settledAt) + days * 86_400_000;

/** Sessions settled `days` days ago or more, to delete for good; 0 days deletes none, a snoozed one stays. */
export function agentExpiredSettledIds(
  sessions: readonly AgentSession[],
  records: AgentInboxRecords,
  now: number,
  days: number,
  kept: (session: AgentSession) => boolean,
): string[] {
  if (!(days > 0)) return [];
  return sessions.flatMap((session) => {
    const record = records[session.id];
    return record?.settledAt &&
      now >= agentSettledDeadline(record.settledAt, days) &&
      !agentSnoozed(record, now) &&
      !kept(session)
      ? [session.id]
      : [];
  });
}

export type AgentSnoozePresetId =
  "hour" | "hours" | "evening" | "tomorrow" | "week" | "indefinitely";

/** Soonest first; this evening only while it is ahead. */
export function agentSnoozePresets(
  now: Date,
): { id: AgentSnoozePresetId; until: string }[] {
  const at = (days: number, hours: number) => {
    // Calendar days rather than 24 h steps, which land on the wrong day across DST changes.
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hours, 0, 0, 0);
    return date;
  };
  const evening = at(0, 18);
  const presets: { id: AgentSnoozePresetId; until: Date }[] = [
    { id: "hour", until: new Date(now.getTime() + 60 * 60_000) },
    { id: "hours", until: new Date(now.getTime() + 3 * 60 * 60_000) },
    ...(evening > now ? [{ id: "evening" as const, until: evening }] : []),
    { id: "tomorrow", until: at(1, 9) },
    { id: "week", until: at((8 - now.getDay()) % 7 || 7, 9) },
  ];
  return [
    ...presets.map(({ id, until }) => ({ id, until: until.toISOString() })),
    { id: "indefinitely", until: INDEFINITE_SNOOZE_UNTIL },
  ];
}

export type AgentCustomSnooze =
  | { mode: "date"; date: string; time: string }
  | { mode: "duration"; amount: string; unit: "minutes" | "hours" | "days" };

const pad = (value: number, length = 2) => String(value).padStart(length, "0");
export const localDate = (date: Date) =>
  `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const localTime = (date: Date) =>
  `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** The wake time, or null when it is invalid or not ahead. */
export function resolveAgentCustomSnooze(
  input: AgentCustomSnooze,
  now: Date,
): string | null {
  let wake: Date;
  if (input.mode === "duration") {
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const unit = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
    wake = new Date(now.getTime() + amount * unit[input.unit]);
  } else {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
      !/^\d{2}:\d{2}$/.test(input.time)
    )
      return null;
    wake = new Date(`${input.date}T${input.time}:00`);
    // Rejects rolled-over dates and local times skipped by a DST change.
    if (localDate(wake) !== input.date || localTime(wake) !== input.time)
      return null;
  }
  return Number.isFinite(wake.getTime()) && wake.getTime() > now.getTime()
    ? wake.toISOString()
    : null;
}

export type AgentInboxSpan = {
  count: number;
  unit: "minute" | "hour" | "day";
};

const largestUnit = (
  minutes: number,
  round: (value: number) => number,
): AgentInboxSpan =>
  minutes < 60
    ? { count: minutes, unit: "minute" }
    : minutes < 24 * 60
      ? { count: round(minutes / 60), unit: "hour" }
      : { count: round(minutes / (24 * 60)), unit: "day" };

export const agentTimeLeft = (
  until: number,
  now: number,
  minimumMinutes = 0,
): AgentInboxSpan =>
  largestUnit(
    Math.max(minimumMinutes, Math.ceil((until - now) / 60_000)),
    Math.ceil,
  );

/** Time left before waking, rounded up; null for an indefinite snooze. */
export function agentSnoozeLeft(
  until: string,
  now: number,
): AgentInboxSpan | null {
  const wake = inboxTime(until);
  if (wake >= inboxTime(INDEFINITE_SNOOZE_UNTIL)) return null;
  return agentTimeLeft(wake, now, 1);
}

/** Time since `at`, rounded down; null under a minute. */
export function agentInboxAge(at: number, now: number): AgentInboxSpan | null {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? null : largestUnit(minutes, Math.floor);
}
