import { describe, expect, it } from "vitest";
import {
  automationHistoryStale,
  automationRunState,
  automationUnread,
  automationSkillAt,
  automationSkillToken,
  automationsNeedingAttention,
  nextAutomationRun,
  type AgentAutomation,
} from "./automations";

const automation = (patch: Partial<AgentAutomation> = {}): AgentAutomation => ({
  sessionId: "s",
  prompt: "/revue",
  weekdays: [1, 2, 3, 4, 5],
  time: "08:00",
  timeZone: "Europe/Paris",
  enabled: true,
  runs: [],
  lastRun: null,
  seenRunAt: null,
  ...patch,
});

describe("nextAutomationRun", () => {
  // Friday 23 October 2026 in UTC; Paris leaves summer time (UTC+2) on Sunday 25 at 01:00 UTC.
  const friday = (hours: number, minutes = 0) =>
    new Date(Date.UTC(2026, 9, 23, hours, minutes));
  const everyDay = [1, 2, 3, 4, 5, 6, 7];

  it.each([
    ["later today", everyDay, "Europe/Paris", friday(5, 59), friday(6)],
    [
      "tomorrow once today's time passed",
      everyDay,
      "Europe/Paris",
      friday(6),
      new Date("2026-10-24T06:00Z"),
    ],
    [
      "Monday after a Friday run, in winter time",
      [1, 2, 3, 4, 5],
      "Europe/Paris",
      friday(7),
      new Date("2026-10-26T07:00Z"),
    ],
    [
      "the next of several days",
      [1, 3, 5],
      "Europe/Paris",
      friday(6, 1),
      new Date("2026-10-26T07:00Z"),
    ],
    [
      "the chosen day next week",
      [5],
      "Europe/Paris",
      friday(6, 1),
      new Date("2026-10-30T07:00Z"),
    ],
    [
      "Sunday as day 7, the day summer time ends",
      [7],
      "Europe/Paris",
      friday(7),
      new Date("2026-10-25T07:00Z"),
    ],
    [
      "Friday in a zone where it is still Thursday",
      [5],
      "America/New_York",
      friday(2),
      friday(12),
    ],
  ] as const)("finds %s", (_, weekdays, timeZone, now, expected) => {
    expect(
      nextAutomationRun(automation({ weekdays: [...weekdays], timeZone }), now),
    ).toEqual(expected);
  });

  it("has none in a zone this WebView does not know", () => {
    expect(
      nextAutomationRun(automation({ timeZone: "Mars/Olympus" }), friday(7)),
    ).toBeNull();
  });

  it("has none while paused", () => {
    expect(
      nextAutomationRun(automation({ enabled: false }), friday(7)),
    ).toBeNull();
  });
});

describe("automation runs", () => {
  const run = (patch: Partial<NonNullable<AgentAutomation["lastRun"]>>) => ({
    at: 100,
    outcome: "started" as const,
    exitCode: null,
    running: false,
    reason: null,
    trigger: "timer" as const,
    ...patch,
  });

  it.each([
    [null, "never"],
    [run({ running: true }), "running"],
    [run({ exitCode: 0 }), "finished"],
    [run({}), "finished"],
    [run({ exitCode: 209 }), "missingAgent"],
    [run({ exitCode: 1 }), "failed"],
    [run({ outcome: "failed", exitCode: 127 }), "failed"],
    [run({ outcome: "skipped" }), "skipped"],
  ] as const)("reads %j as %s", (lastRun, state) => {
    expect(automationRunState(lastRun)).toBe(state);
  });

  it("is unread until opened, except a skipped run", () => {
    expect(automationUnread(automation({ lastRun: run({}) }))).toBe(true);
    expect(
      automationUnread(automation({ lastRun: run({}), seenRunAt: 100 })),
    ).toBe(false);
    expect(
      automationUnread(
        automation({ lastRun: run({ at: 200 }), seenRunAt: 100 }),
      ),
    ).toBe(true);
    expect(
      automationUnread(automation({ lastRun: run({ outcome: "skipped" }) })),
    ).toBe(false);
  });
});

it.each([
  ["before the next start", "2026-10-26T06:59Z", {}, false],
  ["once a start passed", "2026-10-26T07:00Z", {}, true],
  ["while paused", "2026-10-27T12:00Z", { enabled: false }, false],
  ["without a known run", "2026-10-27T12:00Z", { lastRun: null }, false],
])("tells a Friday history is stale %s", (_, now, patch, stale) => {
  const lastRun = {
    at: Date.parse("2026-10-23T06:00:17Z") / 1000,
    outcome: "started" as const,
    exitCode: null,
    running: true,
    reason: null,
    trigger: "timer" as const,
  };
  expect(
    automationHistoryStale(automation({ lastRun, ...patch }), new Date(now)),
  ).toBe(stale);
});

it.each([
  ["claude", "/rev", true],
  ["claude", "/revue /rap", true],
  ["claude", "/a /b /c /d /e /f", true],
  ["claude", "/a /b /c /d /e /f /g", false],
  ["claude", "/revue puis /rap", false],
  ["/usr/local/bin/codex", "$revue puis /rap", true],
  ["/usr/local/bin/codex", "/compact puis /rap", true],
  ["omp", "/skill:revue puis /rap", true],
  ["omp", "relis puis /rap", true],
  ["omp", "/compact puis /rap", false],
  ["claude", " /rev", false],
  ["omp", "  /rev", true],
  ["pi", "  /rev", false],
  ["pi", "/skill:revue puis /rap", false],
])("for %s, completes the skill ending %j: %s", (executable, text, read) => {
  expect(automationSkillAt(executable, text, text.length) !== null).toBe(read);
});

it.each([
  ["claude", { prefix: "/", name: "revue" }],
  ["/usr/local/bin/codex", { prefix: "$", name: "revue" }],
  ["omp", { prefix: "/", name: "skill:revue" }],
  ["pi", { prefix: "/", name: "skill:revue" }],
])("writes a skill for %s as its CLI invokes it", (executable, token) => {
  expect(automationSkillToken(executable, "revue")).toEqual(token);
});

it("counts automations whose last run is unread or failed, even once read", () => {
  const lastRun = (exitCode: number | null, at = 100) => ({
    at,
    outcome: "started" as const,
    exitCode,
    running: false,
    reason: null,
    trigger: "timer" as const,
  });
  expect(
    automationsNeedingAttention([
      automation(),
      automation({ lastRun: lastRun(0), seenRunAt: 100 }),
      automation({ lastRun: lastRun(0, 200), seenRunAt: 100 }),
      automation({ lastRun: lastRun(1), seenRunAt: 100 }),
      automation({ lastRun: lastRun(209), seenRunAt: 100 }),
    ]),
  ).toBe(3);
});
