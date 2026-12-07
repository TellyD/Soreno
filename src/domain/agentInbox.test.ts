import { describe, expect, it } from "vitest";
import {
  agentAutoSettleIds,
  agentInboxAge,
  agentSnoozeLeft,
  agentWokeAt,
  agentSnoozePresets,
  emptyAgentInboxTracking,
  INDEFINITE_SNOOZE_UNTIL,
  observeAgentInbox,
  seeAgentInbox,
  resolveAgentCustomSnooze,
  WORKING_EXIT_GRACE_MS,
  type AgentInboxRecords,
  type AgentInboxTracking,
} from "./agentInbox";
import type { AgentSession, AgentSessionStatus } from "./agentSessions";
import { agentPrioritySections } from "./agentWorkspaceView";

type Activity = "working" | "waiting" | "awaiting" | "failed" | "unknown";

const statuses = (activities: Record<string, Activity>) =>
  new Map<string, AgentSessionStatus>(
    Object.entries(activities).map(([sessionId, activity]) => [
      sessionId,
      {
        sessionId,
        state: "running",
        exitCode: null,
        working:
          activity === "unknown"
            ? null
            : activity === "working" || activity === "awaiting",
        awaiting: activity === "awaiting",
        turnEnd: activity === "failed" ? "failed" : undefined,
      },
    ]),
  );

const session = (id: string, extra: Partial<AgentSession> = {}) => ({
  id,
  projectId: "p",
  name: id,
  executable: "claude",
  args: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

function observeAll(
  steps: [number, Record<string, Activity>][],
  records: AgentInboxRecords = {},
) {
  let state = { records, tracking: emptyAgentInboxTracking };
  for (const [now, activities] of steps)
    state = observeAgentInbox(
      state.records,
      state.tracking,
      statuses(activities),
      new Set(Object.keys(activities)),
      now,
    );
  return state;
}

describe("observeAgentInbox", () => {
  it("brings a session back on top of Active once its turn ends and the grace passes", () => {
    const start = Date.parse("2026-01-02T00:00:00Z");
    const sessions = [
      session("finished"),
      session("newer", { createdAt: "2026-01-01T12:00:00.000Z" }),
    ];
    const { records, tracking } = observeAll([
      [start, { finished: "waiting", newer: "waiting" }],
      [start + 1_000, { finished: "working", newer: "waiting" }],
      [start + 2_000, { finished: "waiting", newer: "waiting" }],
    ]);
    const place = (now: number, held: AgentInboxTracking) =>
      agentPrioritySections(sessions, {
        records,
        pinnedIds: new Set(),
        isWorking: (id) => (held.holds.get(id) ?? 0) > now,
        now,
      });

    expect(records.finished).toEqual({
      turnStartedAt: new Date(start + 1_000).toISOString(),
      turnEndedAt: new Date(start + 2_000).toISOString(),
    });
    expect(place(start + 2_500, tracking).working.map(({ id }) => id)).toEqual([
      "finished",
    ]);
    const after = start + 2_000 + WORKING_EXIT_GRACE_MS;
    expect(place(after, tracking).active.map(({ id }) => id)).toEqual([
      "finished",
      "newer",
    ]);
  });

  it("skips the grace when the turn waits for the user or fails", () => {
    const { tracking } = observeAll([
      [
        0,
        {
          waits: "working",
          fails: "working",
          ends: "working",
          answerFails: "awaiting",
          answerEnds: "awaiting",
        },
      ],
      [
        1,
        {
          waits: "awaiting",
          fails: "failed",
          ends: "waiting",
          answerFails: "failed",
          answerEnds: "waiting",
        },
      ],
    ]);

    expect([...tracking.holds.keys()]).toEqual(["ends"]);
  });

  it("keeps a turn through unknown activity", () => {
    const snoozed = {
      snoozedAt: "2026-01-01T00:00:00.000Z",
      snoozedUntil: "2099-01-01T00:00:00.000Z",
      turnStartedAt: "2026-01-01T00:00:00.000Z",
    };
    const settled = {
      settledAt: "2026-01-01T00:00:00.000Z",
      turnStartedAt: "2026-01-01T00:00:00.000Z",
    };
    const { records, tracking } = observeAll(
      [
        [
          0,
          {
            snoozed: "working",
            settled: "working",
            firstSnoozed: "unknown",
            firstSettled: "unknown",
          },
        ],
        [
          1,
          {
            snoozed: "unknown",
            settled: "unknown",
            firstSnoozed: "working",
            firstSettled: "working",
          },
        ],
        [
          2,
          {
            snoozed: "working",
            settled: "working",
            firstSnoozed: "working",
            firstSettled: "working",
          },
        ],
      ],
      {
        snoozed,
        settled,
        firstSnoozed: snoozed,
        firstSettled: { settledAt: settled.settledAt },
      },
    );

    expect(records).toEqual({
      snoozed,
      settled,
      firstSnoozed: snoozed,
      firstSettled: { settledAt: settled.settledAt },
    });
    expect(tracking.turnStarts.get("firstSnoozed")).toBe(
      Date.parse(snoozed.turnStartedAt),
    );
    expect(tracking.turnStarts.has("firstSettled")).toBe(false);
  });

  it("wakes a snoozed session on a new wait, a failed or a new turn, and reactivates a settled one", () => {
    const snoozed = {
      snoozedAt: "2026-01-01T00:00:00.000Z",
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    };
    const { records } = observeAll(
      [
        [
          0,
          {
            waits: "waiting",
            fails: "working",
            starts: "waiting",
            ends: "working",
            answered: "awaiting",
            stillWaiting: "awaiting",
            answerFails: "awaiting",
            answerEnds: "awaiting",
            settled: "waiting",
            settledWaits: "waiting",
            settledAnswer: "working",
          },
        ],
        [
          1,
          {
            waits: "awaiting",
            fails: "failed",
            starts: "working",
            ends: "waiting",
            answered: "working",
            stillWaiting: "awaiting",
            answerFails: "failed",
            answerEnds: "waiting",
            settled: "working",
            settledWaits: "awaiting",
            settledAnswer: "awaiting",
          },
        ],
      ],
      {
        waits: snoozed,
        fails: snoozed,
        starts: snoozed,
        ends: snoozed,
        answered: snoozed,
        stillWaiting: snoozed,
        answerFails: snoozed,
        answerEnds: snoozed,
        settled: { settledAt: "2026-01-01T00:00:00.000Z" },
        settledWaits: { settledAt: "2026-01-01T00:00:00.000Z" },
        settledAnswer: { settledAt: "2026-01-01T00:00:00.000Z" },
      },
    );
    const at = new Date(1).toISOString();

    // An early wake marks the session woken, until seen.
    expect(records.waits).toEqual({
      turnStartedAt: at,
      turnEndedAt: at,
      wokeAt: at,
    });
    expect(records.fails).toEqual({ turnEndedAt: at, wokeAt: at });
    expect(records.starts).toEqual({ turnStartedAt: at, wokeAt: at });
    // A finished turn or an answered wait leaves the snooze alone: only new requests wake.
    expect(records.ends).toEqual({ ...snoozed, turnEndedAt: at });
    expect(records.answered).toEqual(snoozed);
    expect(records.stillWaiting).toEqual(snoozed);
    expect(records.answerFails).toEqual({ turnEndedAt: at, wokeAt: at });
    expect(records.answerEnds).toEqual({ ...snoozed, turnEndedAt: at });
    expect(records.settled).toEqual({ turnStartedAt: at, unsettledAt: at });
    // Permission asked before the turn was seen working: still a new turn.
    expect(records.settledWaits).toEqual({
      turnStartedAt: at,
      turnEndedAt: at,
      unsettledAt: at,
    });
    expect(records.settledAnswer).toEqual({
      settledAt: "2026-01-01T00:00:00.000Z",
      turnEndedAt: at,
    });
  });

  it("tracks the start of the turn under way through its waits, unless it began unseen", () => {
    const { tracking } = observeAll(
      [
        [
          10_000,
          {
            seen: "waiting",
            resumed: "working",
            unseen: "working",
            ended: "working",
          },
        ],
        [
          11_000,
          {
            seen: "working",
            resumed: "awaiting",
            unseen: "working",
            ended: "waiting",
          },
        ],
        [
          12_000,
          {
            seen: "awaiting",
            resumed: "working",
            unseen: "working",
            ended: "waiting",
          },
        ],
      ],
      {
        resumed: { turnStartedAt: new Date(5_000).toISOString() },
        unseen: {
          turnStartedAt: new Date(1_000).toISOString(),
          turnEndedAt: new Date(7_000).toISOString(),
        },
      },
    );
    expect(Object.fromEntries(tracking.turnStarts)).toEqual({
      seen: 11_000,
      resumed: 5_000,
    });
  });

  it("continues the turn a lost SSH connection cut once its run is reattached", () => {
    const running = (
      sessionId: string,
      reattached: boolean,
      working = true,
    ) => ({
      sessionId,
      state: "running" as const,
      exitCode: null,
      working,
      reattached,
    });
    const exited = (sessionId: string) => ({
      sessionId,
      state: "exited" as const,
      exitCode: 255,
    });
    const ids = new Set(["reattached", "restarted", "finished"]);
    let state = {
      records: {} as AgentInboxRecords,
      tracking: emptyAgentInboxTracking,
    };
    for (const [now, step] of [
      [
        1_000,
        {
          reattached: running("reattached", false, false),
          restarted: running("restarted", false, false),
          finished: running("finished", false, false),
        },
      ],
      [
        1_500,
        {
          reattached: running("reattached", false, false),
          restarted: running("restarted", false, false),
          finished: running("finished", false),
        },
      ],
      [
        2_000,
        {
          reattached: running("reattached", false),
          restarted: running("restarted", false),
          finished: running("finished", false, false),
        },
      ],
      [
        3_000,
        {
          reattached: exited("reattached"),
          restarted: exited("restarted"),
          finished: exited("finished"),
        },
      ],
      [
        4_000,
        {
          reattached: running("reattached", true),
          restarted: running("restarted", false),
          finished: running("finished", true),
        },
      ],
    ] as const)
      state = observeAgentInbox(
        state.records,
        state.tracking,
        new Map<string, AgentSessionStatus>(Object.entries(step)),
        ids,
        now,
      );

    expect(state.records.reattached).toEqual({
      turnStartedAt: new Date(2_000).toISOString(),
    });
    expect(state.tracking.turnStarts.get("reattached")).toBe(2_000);
    expect(state.records.restarted).toEqual({
      turnStartedAt: new Date(4_000).toISOString(),
      turnEndedAt: new Date(3_000).toISOString(),
    });
    // A turn that ended before the cut is not resumed by one started meanwhile.
    expect(state.records.finished).toEqual({
      turnStartedAt: new Date(4_000).toISOString(),
      turnEndedAt: new Date(2_000).toISOString(),
    });
    expect(state.tracking.turnStarts.get("finished")).toBe(4_000);
  });

  it("drops records of removed sessions", () => {
    const { records } = observeAll([[0, { kept: "waiting" }]], {
      kept: { settledAt: "2026-01-01T00:00:00.000Z" },
      removed: { settledAt: "2026-01-01T00:00:00.000Z" },
    });

    expect(Object.keys(records)).toEqual(["kept"]);
  });

  it("reads a session as woken once its snooze ends, until it is seen", () => {
    const now = Date.parse("2026-01-02T00:00:00Z");
    const records: AgentInboxRecords = {
      expired: {
        snoozedAt: "2026-01-01T00:00:00.000Z",
        snoozedUntil: "2026-01-01T12:00:00.000Z",
      },
      pending: { snoozedUntil: "2026-01-03T00:00:00.000Z" },
      indefinite: { snoozedUntil: INDEFINITE_SNOOZE_UNTIL },
      early: {
        wokeAt: "2026-01-01T06:00:00.000Z",
        turnEndedAt: "2026-01-01T06:00:00.000Z",
      },
    };

    expect(
      Object.keys(records).filter((id) => agentWokeAt(records[id], now)),
    ).toEqual(["expired", "early"]);
    const seen = seeAgentInbox(records, ["expired", "early", "pending"], now);
    expect(seen.expired).toEqual({});
    expect(seen.early).toEqual({ turnEndedAt: "2026-01-01T06:00:00.000Z" });
    expect(seen.pending).toBe(records.pending);
    expect(seeAgentInbox(seen, ["expired", "early"], now)).toBe(seen);
  });
});

describe("agentAutoSettleIds", () => {
  const now = Date.parse("2026-03-01T00:00:00Z");
  const daysAgo = (days: number) =>
    new Date(now - days * 86_400_000).toISOString();
  const sessions = [
    "idle",
    "recent",
    "working",
    "unread",
    "never",
    "settled",
    "merged",
    "olderPullRequest",
    "reopened",
    "snoozed",
    "snoozeExpired",
  ].map((id) =>
    session(id, {
      createdAt: daysAgo(["merged", "olderPullRequest"].includes(id) ? 1 : 10),
    }),
  );
  const records: AgentInboxRecords = {
    recent: { turnEndedAt: daysAgo(2) },
    never: { autoSettle: "never" },
    settled: { settledAt: daysAgo(9) },
    reopened: { unsettledAt: daysAgo(1) },
    snoozed: { snoozedAt: daysAgo(1), snoozedUntil: daysAgo(-7) },
    snoozeExpired: { snoozedAt: daysAgo(3), snoozedUntil: daysAgo(1) },
  };
  const requests: Record<string, { createdAt: string }[]> = {
    merged: [{ createdAt: daysAgo(0.5) }],
    olderPullRequest: [{ createdAt: daysAgo(2) }],
    reopened: [{ createdAt: daysAgo(2) }],
  };
  const settle = (since: string) =>
    agentAutoSettleIds(
      sessions,
      { since, records },
      now,
      (id) => id === "working" || id === "unread",
      ({ id }) => requests[id] ?? [],
    );

  it("settles after 7 inactive days or a pull request closed since the session started, never a busy or snoozed one", () => {
    expect(settle(daysAgo(30))).toEqual(["idle", "merged", "snoozeExpired"]);
  });

  it("counts inactivity from the start of tracking at the earliest", () => {
    expect(settle(daysAgo(3))).toEqual(["merged"]);
  });
});

describe("snoozing", () => {
  it("offers this evening only while it is ahead and next week on a Monday", () => {
    const sunday = new Date(2026, 2, 1, 19, 30);
    const presets = agentSnoozePresets(sunday);

    expect(presets.map(({ id }) => id)).toEqual([
      "hour",
      "hours",
      "tomorrow",
      "week",
      "indefinitely",
    ]);
    expect(new Date(presets[3].until)).toEqual(new Date(2026, 2, 2, 9));
  });

  it("rounds a wake up and an age down to their largest unit", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const minutes = (count: number) => now + count * 60_000;

    expect(agentSnoozeLeft(new Date(minutes(61)).toISOString(), now)).toEqual({
      count: 2,
      unit: "hour",
    });
    expect(agentSnoozeLeft(INDEFINITE_SNOOZE_UNTIL, now)).toBeNull();
    expect(agentInboxAge(minutes(-119), now)).toEqual({
      count: 1,
      unit: "hour",
    });
    expect(agentInboxAge(minutes(-0.5), now)).toBeNull();
  });

  it("rejects custom wakes that are invalid or not ahead", () => {
    const now = new Date(2026, 0, 31, 12);
    const at = (date: string, time: string) =>
      resolveAgentCustomSnooze({ mode: "date", date, time }, now);
    const after = (amount: string) =>
      resolveAgentCustomSnooze(
        { mode: "duration", amount, unit: "hours" },
        now,
      );

    expect(at("2026-02-30", "09:00")).toBeNull();
    expect(at("2026-01-31", "11:00")).toBeNull();
    expect(at("2026-02-01", "09:00")).toBe(
      new Date(2026, 1, 1, 9).toISOString(),
    );
    expect(after("0")).toBeNull();
    expect(after("1.5")).toBe(
      new Date(now.getTime() + 90 * 60_000).toISOString(),
    );
  });
});
