import { describe, expect, it } from "vitest";
import type {
  AgentSession,
  AgentSessionKanbanIssue,
  AgentSessionStatus,
} from "./agentSessions";
import {
  kanbanAgentComment,
  kanbanCommentRequest,
  kanbanCommentTargets,
  kanbanIssueAgents,
  kanbanIssueLaunch,
} from "./kanbanAgent";

const issue = { identifier: "TEL-1", title: "  Fix login  " };
const prompt = kanbanIssueLaunch(issue).prompt;

it("names the issue on one line and points to the CLI to read it", () => {
  expect(prompt).toContain("TEL-1: Fix login.");
  expect(prompt).toContain("`soreno issue show TEL-1`");
  expect(prompt).not.toContain("\n");
});

it("never starts with an option or file-reference character", () => {
  for (const title of ["-rf /", "@file"])
    expect(kanbanIssueLaunch({ identifier: "-X", title }).prompt).not.toMatch(
      /^[-@]/,
    );
});

describe("kanbanCommentRequest", () => {
  const issue = { identifier: "ACM-1", title: "Fix vault lock" };

  it("leads with the comment's first line, then quotes the whole comment", () => {
    const text = kanbanCommentRequest(issue, {
      body: " Peux-tu couvrir WSL ?\nEt ajouter un test. ",
    });
    expect(text.split("\n")[0]).toBe(
      "Soreno: comment on ACM-1: Peux-tu couvrir WSL ?",
    );
    expect(text).toContain(
      "Comment:\nPeux-tu couvrir WSL ?\nEt ajouter un test.\n\n(Issue ACM-1: Fix vault lock.)",
    );
  });

  it("keeps a one-line comment on one line, typed into the agent's prompt as is", () => {
    const text = kanbanCommentRequest(issue, { body: "Merci" });
    expect(text).toMatch(/^Soreno: comment on ACM-1: Merci /);
    expect(text).not.toContain("\n");
  });
});

describe("kanbanCommentTargets", () => {
  const session = (
    id: string,
    patch: Partial<AgentSession> = {},
  ): AgentSession => ({
    id,
    projectId: "web",
    name: id,
    executable: "claude",
    args: [],
    createdAt: "2026-09-27T10:00:00.000Z",
    ...patch,
  });
  const running = (sessionId: string): AgentSessionStatus => ({
    sessionId,
    state: "running",
    exitCode: null,
  });
  const linkedAgent = (
    linked: AgentSession,
    statuses: AgentSessionStatus[],
    terminalTitles: Record<string, string> = {},
  ) => {
    const link: AgentSessionKanbanIssue = {
      source: "local",
      issueId: "issue",
      issueIdentifier: "ACM-1",
      issueTitle: "Login",
      sessionId: linked.id,
      sessionName: linked.name,
      executable: linked.executable,
      projectName: "Web",
      startedAt: "2026-09-27T10:00:00.000Z",
      endedAt: null,
      endReason: null,
      mergedInto: null,
    };
    return kanbanIssueAgents(
      [link],
      [linked],
      statuses,
      new Set(),
      terminalTitles,
    ).live.get("issue");
  };

  it("names the linked agent as its tab: custom name, then OMP's title, then the issue over Claude's title", () => {
    const linked = session("linked");
    const titles = { linked: "Soreno file" };
    const status = {
      ...running("linked"),
      conversation: {
        provider: "omp" as const,
        sessionId: "c1",
        sessionFile: null,
        name: "Finish the steps",
      },
    };
    expect(linkedAgent(linked, [running("linked")], titles)?.name).toBe(
      "ACM-1 · Login",
    );
    expect(
      linkedAgent({ ...linked, executable: "omp-conversation" }, [status])
        ?.name,
    ).toBe("Finish the steps");
    expect(
      linkedAgent({ ...linked, customName: "Renamed" }, [status], titles)?.name,
    ).toBe("Renamed");
  });

  it("sends only to the issue's running session, else to its project's running agents", () => {
    const linked = session("linked", {
      projectId: "other",
      customName: "Renamed",
    });
    const targets = kanbanCommentTargets(
      linkedAgent(linked, [running("linked")]),
      "web",
      [
        session("pi", { executable: "pi" }),
        session("shell", { executable: "" }),
        session("stopped"),
        session("service", { kind: "service" }),
        session("elsewhere", { projectId: "api" }),
        linked,
      ],
      ["linked", "pi", "shell", "service", "elsewhere"].map(running),
      {},
      [],
    );
    expect(targets).toEqual([
      {
        sessionId: "linked",
        name: "Renamed",
        executable: "claude",
        linkedToIssue: true,
      },
    ]);
    expect(
      kanbanCommentTargets(
        linkedAgent(linked, []),
        "web",
        [
          session("pi", { executable: "pi" }),
          session("shell", { executable: "" }),
          session("stopped"),
          session("service", { kind: "service" }),
          session("elsewhere", { projectId: "api" }),
          linked,
        ],
        ["pi", "shell", "service", "elsewhere"].map(running),
        { pi: "Fix login" },
        [],
      ),
    ).toEqual([
      {
        sessionId: "pi",
        name: "Fix login",
        executable: "pi",
        linkedToIssue: false,
      },
    ]);
  });

  it("offers no stopped linked session and nothing without a project", () => {
    expect(
      kanbanCommentTargets(
        linkedAgent(session("linked"), []),
        undefined,
        [session("pi")],
        [running("pi")],
        {},
        [],
      ),
    ).toEqual([]);
  });
});

describe("agent comment signature", () => {
  it("labels comments the backend signs with an executable name", () => {
    expect(kanbanAgentComment("Rewrote it.\n\n— claude via Soreno")).toEqual({
      name: "Claude Code",
      executable: "claude",
      body: "Rewrote it.",
    });
    expect(
      kanbanAgentComment("Rewrote it.\n\n— omp-conversation via Soreno")?.name,
    ).toBe("Chat (OMP)");
  });

  it("survives whitespace normalization but ignores a mid-body mention", () => {
    expect(kanbanAgentComment("Done.\n— Pi via Soreno\n")?.name).toBe("Pi");
    expect(kanbanAgentComment("See\n— Pi via Soreno\nfor details")).toBeNull();
    expect(kanbanAgentComment("Posted — Pi via Soreno")).toBeNull();
  });
});
