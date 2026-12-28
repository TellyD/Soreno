import type { RefObject } from "react";
import * as api from "../../data/agentSessionsApi";
import * as designApi from "../../data/designApi";
import {
  defaultAgentArgs,
  groupOverviewProjectId,
  ompConversationExecutable,
  sessionLaunchBlocked,
  type AgentProject,
  type AgentProjectWorktree,
  type AgentProjectWorktreeGroup,
  type AgentSession,
  type AgentSessionCreateRequest,
  type AgentWorkspace,
  agentProviderLabel,
} from "../../domain/agentSessions";
import {
  railWorktreeGroups,
  uniqueAgentSessionName,
} from "../../domain/agentWorkspaceView";
import {
  designAgentSessionName,
  designBranchName,
  designLaunchPrompt,
  type DesignAgentRequest,
} from "../../domain/design";
import { errorMessage } from "../../domain/errors";
import type { Execute } from "../../hooks/useAgentSessions";
import { useAppSettings } from "../../settings";
import { kanbanErrorCode } from "../../domain/kanban";
import {
  kanbanIssueLaunch,
  type KanbanIssueAgentRequest,
} from "../../domain/kanbanAgent";
import { useAgentStrings } from "./agentStrings";
import { useGitStrings } from "./gitStrings";
import { issueWorktreeProject } from "./issueWorktreeProject";
import {
  formatOperationError,
  LocalizedOperationError,
} from "./operationError";
import type {
  AgentLaunch,
  StartAgentSession,
} from "./useAgentSessionLifecycle";

/** Creates, links and starts the agent a Kanban issue, a Design board or another agent hands work to. */
export function useLinkedAgentLaunch({
  closing,
  current,
  missingProjectIds,
  orderedProjects,
  groupByProjectId,
  branches,
  execute,
  start,
  selectSession,
  rememberWorktreeProject,
  refreshBranches,
}: {
  closing: RefObject<boolean>;
  current: RefObject<{ workspace: AgentWorkspace }>;
  missingProjectIds: readonly string[];
  orderedProjects: readonly AgentProject[];
  groupByProjectId: ReadonlyMap<string, AgentProjectWorktreeGroup>;
  branches: Readonly<Record<string, string | null>>;
  execute: Execute;
  start: StartAgentSession;
  selectSession: (session: AgentSession) => Promise<boolean>;
  rememberWorktreeProject: (
    repositoryProjectId: string,
    projectId: string,
    worktree: Omit<AgentProjectWorktree, "projectIds">,
  ) => void;
  refreshBranches: () => void;
}) {
  const s = useAgentStrings();
  const gitStrings = useGitStrings();
  const { settings } = useAppSettings();

  // Rejects with localized text, or a coded Kanban error the board translates: the board shows
  // it instead of the workspace notification.
  async function runIssueAgentStep<T>(work: () => Promise<T>) {
    const run = await execute(() =>
      work().then(
        (value) => ({ done: true as const, value }),
        (failure: unknown) => ({ done: false as const, failure }),
      ),
    );
    if (run.outcome !== "done")
      throw new LocalizedOperationError(s.issueAgentBusy);
    const step = run.value;
    if (step.done) {
      if (run.ok) return step.value;
      throw new LocalizedOperationError(s.workspaceLoadError);
    }
    const { failure } = step;
    if (kanbanErrorCode(errorMessage(failure))) throw failure;
    throw new LocalizedOperationError(
      failure instanceof LocalizedOperationError
        ? failure.message
        : formatOperationError(s, { message: errorMessage(failure) }),
    );
  }

  async function startLinkedAgent({
    projectId,
    executable,
    name,
    worktree,
    branchName,
    open,
    link,
    launch,
  }: {
    projectId: string;
    executable: string;
    name: string;
    worktree: boolean;
    branchName: string;
    open: boolean;
    link?: (sessionId: string) => Promise<void>;
    launch: AgentLaunch | null;
  }) {
    if (closing.current) throw new LocalizedOperationError(s.issueAgentBusy);
    const { projects, groups = [] } = current.current.workspace;
    const overview = groups.find(
      (group) => groupOverviewProjectId(group) === projectId,
    );
    const prepared =
      overview && !overview.groupProjectId
        ? await runIssueAgentStep(() =>
            api.prepareAgentGroupProject(overview.id),
          )
        : undefined;
    const source =
      projects.find((project) => project.id === projectId) ?? prepared;
    if (!source || missingProjectIds.includes(projectId))
      throw new LocalizedOperationError(s.issueAgentProjectUnavailable);
    if (sessionLaunchBlocked(current.current.workspace, projectId))
      throw new LocalizedOperationError(s.issueAgentProjectDisconnected);
    const session: AgentSession = {
      id: crypto.randomUUID(),
      projectId,
      name,
      executable,
      args: defaultAgentArgs(settings.agentPresetArgs, executable),
      ...(executable === ompConversationExecutable && {
        kind: "conversation" as const,
      }),
      createdAt: new Date().toISOString(),
    };
    await runIssueAgentStep(async () => {
      // A group overview folder is not a Git repository: run in it directly.
      if (worktree && !overview) {
        // The worktree needs Git on the server before the session can wake it.
        let group;
        if (
          (current.current.workspace.dormantProjectIds ?? []).includes(
            projectId,
          )
        ) {
          await api.setAgentProjectConnected(projectId, true);
          // Topology discovery skipped the dormant project: read it now that it is awake.
          const { groups } = await api.listAgentWorktrees();
          group = railWorktreeGroups(groups, orderedProjects).find((item) =>
            item.projectIds.includes(source.id),
          );
        }
        session.projectId = (
          await issueWorktreeProject({
            projects: current.current.workspace.projects,
            source,
            branch: branchName,
            group: group ?? groupByProjectId.get(source.id),
            branches,
            gitStrings,
            onCreated: (repositoryProjectId, projectId, worktree) => {
              rememberWorktreeProject(repositoryProjectId, projectId, worktree);
              refreshBranches();
            },
          })
        ).id;
      }
      await api.saveAgentSession(session);
      if (link) {
        await link(session.id);
        return;
      }
      try {
        if (!(await start(session, undefined, launch)))
          throw new LocalizedOperationError(s.issueAgentProjectDisconnected);
      } catch (reason) {
        // Its prompt is never persisted: reopening it would start a bare agent.
        await api.deleteAgentSession(session.id).catch(() => {});
        throw reason;
      }
    });
    if (link)
      await runIssueAgentStep(async () => {
        await start(session, undefined, launch);
      });
    if (open) await selectSession(session);
  }

  async function startIssueAgent({
    issue,
    ...target
  }: KanbanIssueAgentRequest) {
    await startLinkedAgent({
      ...target,
      name: `${issue.identifier} · ${target.presetName}`,
      branchName: issue.branchName,
      link: (sessionId) =>
        api.linkAgentSessionKanbanIssue(sessionId, {
          source: issue.source,
          id: issue.id,
          identifier: issue.identifier,
          title: issue.title,
        }),
      launch: kanbanIssueLaunch(issue),
    });
  }

  async function startDesignAgent({
    board,
    frames,
    instructions,
    ...target
  }: DesignAgentRequest) {
    await startLinkedAgent({
      ...target,
      name: designAgentSessionName(board.name, target.presetName),
      branchName: designBranchName(board),
      link: (sessionId) => designApi.linkDesignSession(sessionId, board.id),
      launch: {
        prompt: designLaunchPrompt(board.name),
        designFrames: {
          boardId: board.id,
          frameIds: frames.map((frame) => frame.id),
          instructions: instructions.trim() || null,
        },
      },
    });
  }

  async function startRequestedAgent({
    projectId,
    executable,
    prompt,
  }: AgentSessionCreateRequest) {
    await startLinkedAgent({
      projectId,
      executable,
      name: uniqueAgentSessionName(
        current.current.workspace.sessions,
        projectId,
        agentProviderLabel(executable),
      ),
      worktree: false,
      branchName: "",
      open: false,
      launch: prompt === null ? null : { prompt },
    });
  }

  return { startIssueAgent, startDesignAgent, startRequestedAgent };
}
