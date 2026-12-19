import { expect, it } from "vitest";
import { visibleIssueAgentPresets, type AgentSession } from "./agentSessions";
import { mergeConflictAgent, mergeConflictPrompt } from "./mergeConflictAgent";

const session = (
  id: string,
  projectId: string,
  executable: string,
  createdAt: string,
): AgentSession => ({
  id,
  projectId,
  name: id,
  executable,
  args: [],
  createdAt,
});

it("suggests the last agent used across projects, then the newest visible session, never an arbitrary default", () => {
  const sessions = [
    session("old", "worktree", "/opt/bin/claude.cmd", "2026-01-01T00:00:00Z"),
    session("shell", "worktree", "", "2026-01-03T00:00:00Z"),
    session("hidden", "worktree", "pi", "2026-01-04T00:00:00Z"),
    session("other", "main", "codex", "2026-01-05T00:00:00Z"),
  ];

  const presets = visibleIssueAgentPresets(["pi"]);
  expect(mergeConflictAgent(sessions, presets, "omp")).toBe("omp");
  expect(mergeConflictAgent(sessions, presets, "pi")).toBe("codex");
  const filtered = visibleIssueAgentPresets(["pi", "codex"]);
  expect(mergeConflictAgent(sessions, filtered, null)).toBe("claude");
  expect(mergeConflictAgent([], presets, null)).toBeNull();
});

it("keeps double quotes out of the prompt, which Windows PowerShell launchers reject", () => {
  const prompt = mergeConflictPrompt({ branch: "feature", base: "main" });
  expect(prompt).not.toContain('"');
  expect(prompt).toContain("`feature`");
  expect(prompt).toContain("`main`");

  const quoted = mergeConflictPrompt({ branch: 'a"b', base: "main" });
  expect(quoted).not.toContain('"');
  expect(quoted).toContain("`main`");
});
