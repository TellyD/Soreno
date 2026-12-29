import type { AgentConversationCommandToken } from "./agentConversationCommands";
import { agentProviderOf } from "./agentSessions";

export type AgentAutomationInput = {
  sessionId: string;
  prompt: string;
  /** 1 (Monday) to 7 (Sunday), ascending, without duplicates. */
  weekdays: number[];
  /** `HH:MM` in `timeZone`. */
  time: string;
  timeZone: string;
  enabled: boolean;
};

export type AgentAutomationRun = {
  /** Unix seconds, on the server's clock. */
  at: number;
  outcome: "started" | "skipped" | "failed";
  exitCode: number | null;
  /** The started run still lives on the server. */
  running: boolean;
  /** Why a run was skipped; null for other runs and older records. */
  reason: "working" | "blocked" | "attached" | "done" | "unknown" | null;
  trigger: "timer" | "manual";
  /** Final reply to the scheduled prompt, independent of the terminal's lifetime. */
  summary?: string | null;
  reportId?: string;
};

export type AgentAutomation = AgentAutomationInput & {
  /** The server's latest runs, newest first, as last read. */
  runs: AgentAutomationRun[];
  /** The first of `runs`. */
  lastRun: AgentAutomationRun | null;
  seenRunAt: number | null;
};

/** The latest runs, newest first; a row saved before the run history has only its last one. */
export function automationRecentRuns(
  automation: AgentAutomation,
  limit: number,
): AgentAutomationRun[] {
  const runs = automation.runs.length
    ? automation.runs
    : automation.lastRun
      ? [automation.lastRun]
      : [];
  return runs.slice(0, limit);
}

type AutomationRunState =
  "never" | "running" | "finished" | "skipped" | "missingAgent" | "failed";

// Mirrors MISSING_EXECUTABLE_EXIT_CODE in src-tauri/src/agent_sessions.rs.
const MISSING_AGENT_EXIT_CODE = 209;

export function automationRunState(
  run: AgentAutomationRun | null,
): AutomationRunState {
  if (!run) return "never";
  if (run.outcome === "skipped") return "skipped";
  if (run.outcome === "failed") return "failed";
  if (run.running) return "running";
  if (run.exitCode === MISSING_AGENT_EXIT_CODE) return "missingAgent";
  return run.exitCode ? "failed" : "finished";
}

/** A run the user has not opened since it started; a skipped run changed nothing. */
export function automationUnread(automation: AgentAutomation): boolean {
  const run = automation.lastRun;
  return (
    !!run && run.outcome !== "skipped" && run.at > (automation.seenRunAt ?? 0)
  );
}

/** The next scheduled start after `now`, as systemd computes it in the automation's `timeZone`. */
export function nextAutomationRun(
  automation: Pick<
    AgentAutomationInput,
    "weekdays" | "time" | "timeZone" | "enabled"
  >,
  now: Date,
): Date | null {
  if (!automation.enabled) return null;
  const [hours, minutes] = automation.time.split(":").map(Number);
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: automation.timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    // A zone saved from a machine whose ICU knows it, unknown to this WebView.
    return null;
  }
  // The zone's wall clock at `instant`, as UTC milliseconds.
  const wallClock = (instant: number) => {
    const part = Object.fromEntries(
      format.formatToParts(instant).map(({ type, value }) => [type, +value]),
    );
    return Date.UTC(
      part.year,
      part.month - 1,
      part.day,
      part.hour,
      part.minute,
      part.second,
    );
  };
  const today = new Date(wallClock(now.getTime()));
  for (let offset = 0; offset <= 7; offset += 1) {
    const wall = Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() + offset,
      hours,
      minutes,
    );
    if (!automation.weekdays.includes(new Date(wall).getUTCDay() || 7))
      continue;
    // The zone's offset is read again at the start itself, which may follow a DST change.
    // shortcut: a time repeated when clocks go back resolves to its second occurrence, while systemd
    // fires the first, so the next run shows one hour late that night; resolve both if users schedule then.
    const guess = wall - (wallClock(wall) - wall);
    const start = wall - (wallClock(guess) - guess);
    if (start > now.getTime()) return new Date(start);
  }
  return null;
}

/**
 * A scheduled start passed since the last known run: while its server is not read, the history may lack it.
 * shortcut: also counts starts systemd never fired, those before a schedule moved or resumed after that run
 * and those in the hour a DST change skips or repeats, so the notice can show until the next run, hence the
 * UI's "may"; store when the history was last read if that misleads.
 */
export function automationHistoryStale(
  automation: AgentAutomation,
  now: Date,
): boolean {
  const { lastRun } = automation;
  const due =
    lastRun && nextAutomationRun(automation, new Date(lastRun.at * 1000));
  return !!due && due <= now;
}

/** How the agent's CLI invokes a skill from a message: prefix and name for the `/` completion. */
export function automationSkillToken(
  executable: string,
  skill: string,
): { prefix: string; name: string } {
  const provider = agentProviderOf(executable);
  // Codex takes `$skill` and rejects `/skill` (openai/codex#11817); Pi and OMP namespace skills.
  if (provider === "codex") return { prefix: "$", name: skill };
  if (provider === "pi" || provider === "omp")
    return { prefix: "/", name: `skill:${skill}` };
  return { prefix: "/", name: skill };
}

/**
 * The skill being typed before `caret`, where the agent's CLI reads one: Codex reads `$skill`
 * anywhere; OMP reads `/skill:` tokens in prose unless the prompt opens with another command;
 * Claude Code chains up to six skills at the very start; Pi reads one, at the very start.
 */
export function automationSkillAt(
  executable: string,
  text: string,
  caret: number,
): AgentConversationCommandToken | null {
  const match = /(^|\s)\/([^\s/]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  const start = match.index + match[1].length;
  const before = text.slice(0, start);
  const provider = agentProviderOf(executable);
  // Only OMP trims the prompt; Pi and Claude Code receive it as typed.
  const trimmed = before.trimStart();
  const read =
    provider === "codex" ||
    (provider === "omp"
      ? !(trimmed.startsWith("/") && !trimmed.startsWith("/skill:"))
      : start === 0 || (provider !== "pi" && /^(\/\S+\s+){1,5}$/.test(before)));
  return read ? { start, query: match[2] } : null;
}

/** Automations whose last run awaits the user: unread, or failed even once read. */
export function automationsNeedingAttention(
  automations: readonly AgentAutomation[],
): number {
  return automations.filter((automation) => {
    const state = automationRunState(automation.lastRun);
    return (
      automationUnread(automation) ||
      state === "failed" ||
      state === "missingAgent"
    );
  }).length;
}
