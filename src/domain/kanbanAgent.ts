import {
  agentPresets,
  agentProviderLabel,
  agentProviderOf,
  agentSessionActivity,
  agentSessionDisplayName,
  type AgentSession,
  type AgentSessionActivity,
  type AgentSessionKanbanIssue,
  type AgentSessionStatus,
} from "./agentSessions";
import type { KanbanSource } from "./kanban";

export type KanbanIssueAgentRequest = {
  issue: {
    source: KanbanSource;
    id: string;
    identifier: string;
    title: string;
    branchName: string;
  };
  projectId: string;
  executable: string;
  presetName: string;
  worktree: boolean;
  /** False keeps the Kanban view on screen while the session starts in the rail. */
  open: boolean;
  /** A group overview target: the agent starts in a new multi-repo task picked in a dialog. */
  task?: boolean;
};

export type KanbanIssueAgentTarget = Omit<KanbanIssueAgentRequest, "issue">;

export type KanbanIssueAgentSession = {
  session: AgentSession;
  name: string;
  activity: AgentSessionActivity;
  /** Its tab was closed; the session is kept to be reopened from the issue. */
  closed: boolean;
  projectName: string;
};

type KanbanIssueAgents = {
  live: ReadonlyMap<string, KanbanIssueAgentSession>;
  ended: ReadonlyMap<string, AgentSessionKanbanIssue>;
};

export function kanbanIssueAgents(
  links: readonly AgentSessionKanbanIssue[],
  sessions: readonly AgentSession[],
  statuses: readonly AgentSessionStatus[],
  closedSessionIds: ReadonlySet<string>,
  terminalTitles: Readonly<Record<string, string>>,
): KanbanIssueAgents {
  const sessionsById = new Map(
    sessions.map((session) => [session.id, session]),
  );
  const statusesById = new Map(
    statuses.map((status) => [status.sessionId, status]),
  );
  const live = new Map<string, KanbanIssueAgentSession>();
  const ended = new Map<string, AgentSessionKanbanIssue>();
  for (const link of links) {
    if (link.sessionId === null) {
      ended.set(link.issueId, link);
      continue;
    }
    const session = sessionsById.get(link.sessionId);
    const status = session && statusesById.get(session.id);
    if (session)
      live.set(link.issueId, {
        session,
        // Same name as the session's tab: OMP reports its title in the status, other CLIs in the terminal title.
        name: agentSessionDisplayName(
          session,
          status?.conversation?.name || terminalTitles[session.id],
          link,
        ),
        activity: agentSessionActivity(status),
        closed: closedSessionIds.has(session.id),
        projectName: link.projectName,
      });
  }
  return { live, ended };
}

export type KanbanCommentTarget = {
  sessionId: string;
  name: string;
  executable: string;
  /** The issue's own linked session. */
  linkedToIssue: boolean;
};

/**
 * Running agents that may receive an issue comment: the issue's own session alone while it
 * runs, otherwise the agents of the issue's project.
 */
export function kanbanCommentTargets(
  linked: KanbanIssueAgentSession | undefined,
  projectId: string | undefined,
  sessions: readonly AgentSession[],
  statuses: readonly AgentSessionStatus[],
  terminalTitles: Readonly<Record<string, string>>,
  issueSessions: readonly AgentSessionKanbanIssue[],
): KanbanCommentTarget[] {
  const statusesById = new Map(
    statuses.map((status) => [status.sessionId, status]),
  );
  const running = (session: AgentSession) =>
    session.kind !== "service" &&
    agentProviderOf(session.executable) !== null &&
    statusesById.get(session.id)?.state === "running";
  if (linked && running(linked.session))
    return [
      {
        sessionId: linked.session.id,
        name: linked.name,
        executable: linked.session.executable,
        linkedToIssue: true,
      },
    ];
  return sessions
    .filter(
      (session) =>
        session.projectId === projectId &&
        session.id !== linked?.session.id &&
        running(session),
    )
    .map((session) => ({
      sessionId: session.id,
      name: agentSessionDisplayName(
        session,
        statusesById.get(session.id)?.conversation?.name ||
          terminalTitles[session.id],
        issueSessions.find((link) => link.sessionId === session.id),
      ),
      executable: session.executable,
      linkedToIssue: false,
    }));
}

export type KanbanIssueLaunch = { prompt: string };

export function kanbanIssueLaunch(
  issue: Pick<KanbanIssueAgentRequest["issue"], "identifier" | "title">,
): KanbanIssueLaunch {
  return {
    prompt: `Work on issue ${issue.identifier}: ${issue.title.trim()}. Read it first with \`soreno issue show ${issue.identifier}\` (Soreno CLI: \`soreno --help\`).`,
  };
}

/**
 * Agent-facing text, English like the launch prompt; its first line leads a session's message list,
 * and a single line is typed into the agent's prompt as is.
 */
export function kanbanCommentRequest(
  issue: { identifier: string; title: string },
  comment: { body: string },
): string {
  const body = comment.body.trim();
  const head = `Soreno: comment on ${issue.identifier}: ${body.split("\n")[0]}`;
  const tail = [
    `(Issue ${issue.identifier}: ${issue.title}.)`,
    "Act on this comment for the issue you are working on; if you disagree or need more information, say so in your reply.",
  ].join(" ");
  return body.includes("\n")
    ? [head, "", "Comment:", body, "", tail].join("\n")
    : `${head} ${tail}`;
}

/**
 * Agent-facing line sent when a running session is linked to an issue afterwards, usually to track
 * the work under way: it learns where to read the issue.
 */
export function kanbanIssueAssignment(issue: {
  identifier: string;
  title: string;
}): string {
  return `Soreno: this session is now linked to issue ${issue.identifier} (${issue.title}), context for your current work: do not start on it unless the user asks; read it with \`soreno issue show ${issue.identifier}\` when you need it.`;
}

/** Agent-facing line sent once a session is unlinked from its issue. */
export function kanbanIssueRelease(identifier: string): string {
  return `Soreno: this session is no longer linked to issue ${identifier}.`;
}

// Comments have no author, so the posting agent is named in the body itself.
const AGENT_SIGNATURE_PATTERN = /\n\s*— ([^\n]+) via Soreno\s*$/;

type KanbanAgentComment = {
  name: string;
  executable: string;
  /** The body without its signature. */
  body: string;
};

export function kanbanAgentComment(body: string): KanbanAgentComment | null {
  const match = AGENT_SIGNATURE_PATTERN.exec(body);
  if (!match) return null;
  const name = match[1].trim();
  return {
    // The backend signs with the provider's executable name, e.g. `omp`.
    name: agentProviderLabel(name),
    executable:
      agentPresets.find((preset) => preset.name === name)?.executable ?? name,
    body: body.slice(0, match.index).trimEnd(),
  };
}
