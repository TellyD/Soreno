import type { Dispatch, RefObject, SetStateAction } from "react";
import * as api from "../../data/agentSessionsApi";
import {
  agentProviderOf,
  sessionLaunchBlocked,
  type AgentProvider,
  type AgentSession,
  type AgentSessionStatus,
  type AgentWorkspace,
} from "../../domain/agentSessions";
import type { DesignLaunchFrames } from "../../domain/design";
import type { Execute } from "../../hooks/useAgentSessions";
import { useAgentStrings } from "./agentStrings";
import { LocalizedOperationError } from "./operationError";

/** A launch prompt with its Design frames, attached as instructions.md. */
export type AgentLaunch = {
  prompt: string;
  designFrames?: DesignLaunchFrames | null;
};
export type StartAgentSession = (
  session: AgentSession,
  known?: AgentSessionStatus,
  launch?: AgentLaunch | null,
) => Promise<AgentSessionStatus | undefined>;

/** Starts agent processes, publishes their running status at once and waits for their exit. */
export function useAgentSessionLifecycle({
  current,
  closing,
  lastAgent,
  isBusy,
  execute,
  fullWorkspace,
  updateStatuses,
  bumpRevision,
  setStartingSessionId,
  setFocusRequest,
  setLaunchFailed,
}: {
  current: RefObject<{ workspace: AgentWorkspace }>;
  closing: RefObject<boolean>;
  lastAgent: RefObject<AgentProvider | null>;
  isBusy: () => boolean;
  execute: Execute;
  fullWorkspace: AgentWorkspace;
  updateStatuses: (statuses: AgentSessionStatus[]) => void;
  bumpRevision: (id: string) => void;
  setStartingSessionId: (id: string | null) => void;
  setFocusRequest: Dispatch<SetStateAction<number>>;
  setLaunchFailed: (id: string | null) => void;
}) {
  const s = useAgentStrings();

  async function start(
    session: AgentSession,
    known = current.current.workspace.statuses.find(
      (status) => status.sessionId === session.id,
    ),
    launch: AgentLaunch | null = null,
  ) {
    const { id } = session;
    if (sessionLaunchBlocked(current.current.workspace, session.projectId))
      return;
    await (launch
      ? api.startAgentSession(
          id,
          undefined,
          undefined,
          launch.prompt,
          launch.designFrames,
        )
      : api.startAgentSession(id));
    const runningStatus: AgentSessionStatus = {
      ...known,
      sessionId: id,
      state: "running",
      exitCode: null,
      missingExecutable: false,
      working: null,
    };
    updateStatuses([
      ...current.current.workspace.statuses.filter(
        (status) => status.sessionId !== id,
      ),
      runningStatus,
    ]);
    bumpRevision(id);
    // Terminals and Forge logins have no provider: only agents count as last used.
    const provider = agentProviderOf(session.executable);
    if (provider) lastAgent.current = provider;
    return runningStatus;
  }

  async function launch(session: AgentSession, focusOnSuccess = true) {
    if (
      closing.current ||
      isBusy() ||
      sessionLaunchBlocked(current.current.workspace, session.projectId)
    )
      return;
    setStartingSessionId(session.id);
    try {
      if (
        (
          await execute(async () => {
            const statuses = await api.listAgentStatuses();
            updateStatuses(statuses);
            const status = statuses.find(
              (status) => status.sessionId === session.id,
            );
            if (status?.state !== "running") await start(session, status);
          })
        ).ok
      ) {
        if (focusOnSuccess) setFocusRequest((value) => value + 1);
      } else setLaunchFailed(session.id);
    } finally {
      setStartingSessionId(null);
    }
  }

  async function waitForExit(id: string) {
    const deadline = Date.now() + 5000;
    while (true) {
      const statuses = await api.listAgentStatuses();
      updateStatuses(statuses);
      const status = statuses.find((item) => item.sessionId === id);
      if (status?.state !== "running") return status;
      if (Date.now() >= deadline)
        throw new LocalizedOperationError(s.stopTimeout);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async function stopProjectSessions(projectIds: string[]) {
    const statuses = await api.listAgentStatuses();
    updateStatuses(statuses);
    // Hidden Design sessions hold the folder too: removal must stop them as well.
    const running = fullWorkspace.sessions.filter(
      (session) =>
        projectIds.includes(session.projectId) &&
        statuses.some(
          (status) =>
            status.sessionId === session.id && status.state === "running",
        ),
    );
    await Promise.all(
      running.map((session) => api.stopAgentSession(session.id)),
    );
    await Promise.all(running.map((session) => waitForExit(session.id)));
  }

  return { start, launch, waitForExit, stopProjectSessions };
}
