import {
  compareByName,
  designProjectId,
  agentEnvironmentKey,
  orderAgentItems,
  agentProjectNameFromPath,
  pinnedAgentItemsFirst,
  sameAgentMachine,
  type AgentEnvironment,
  type AgentProject,
  type AgentProjectGroupRecord,
  type AgentProjectWorktree,
  type AgentProjectWorktreeGroup,
  type AgentSession,
  type AgentSessionStatus,
  type AgentTask,
  type AgentWorkspace,
} from "./agentSessions";
import {
  agentReturnAt,
  agentSnoozed,
  inboxTime,
  type AgentInboxRecords,
} from "./agentInbox";
import type { ProjectService } from "./projectServices";

export const worktreeName = (
  worktree: AgentProjectWorktree,
  branch = worktree.branch,
) => branch ?? agentProjectNameFromPath(worktree.path);

/** The agents space without Design boards' sessions and synthetic project; statuses stay for the Design view. */
export function agentsSpaceWorkspace(
  workspace: AgentWorkspace,
): AgentWorkspace {
  return {
    ...workspace,
    projects: workspace.projects.filter(({ id }) => id !== designProjectId),
    sessions: workspace.sessions.filter(
      (session) => !session.design && session.projectId !== designProjectId,
    ),
  };
}

/**
 * Keeps only known projects; the repository falls back to the first surviving member.
 * A task's worktrees join their repository right away: the topology poll lists them only later.
 */
export function railWorktreeGroups(
  groups: readonly AgentProjectWorktreeGroup[],
  projects: readonly AgentProject[],
  tasks: readonly AgentTask[] = [],
): AgentProjectWorktreeGroup[] {
  const known = new Map(projects.map((project) => [project.id, project]));
  const result = groups.flatMap((group) => {
    const projectIds = group.projectIds.filter((id) => known.has(id));
    if (projectIds.length === 0) return [];
    const repositoryProjectId = projectIds.includes(group.repositoryProjectId)
      ? group.repositoryProjectId
      : projectIds[0];
    // Checkout ownership still protects linked sessions while a project is loading.
    return [{ ...group, projectIds, repositoryProjectId }];
  });
  for (const task of tasks)
    for (const { sourceProjectId, worktreeProjectId } of task.members) {
      const worktree = known.get(worktreeProjectId);
      if (
        !worktree ||
        !known.has(sourceProjectId) ||
        result.some((group) => group.projectIds.includes(worktreeProjectId))
      )
        continue;
      // A repository the poll skipped (dormant, not read yet) gets its group here.
      let index = result.findIndex((group) =>
        group.projectIds.includes(sourceProjectId),
      );
      if (index === -1)
        index =
          result.push({
            repositoryProjectId: sourceProjectId,
            projectIds: [sourceProjectId],
            // The rail reads the first worktree as the main checkout; the source's branch is unknown here.
            worktrees: [
              {
                path: known.get(sourceProjectId)!.path,
                head: "",
                branch: null,
                projectIds: [sourceProjectId],
              },
            ],
          }) - 1;
      const group = result[index];
      const listed = group.worktrees.some(
        (item) => item.path === worktree.path,
      );
      result[index] = {
        ...group,
        projectIds: [...group.projectIds, worktreeProjectId],
        worktrees: listed
          ? group.worktrees.map((item) =>
              item.path === worktree.path
                ? {
                    ...item,
                    projectIds: [...item.projectIds, worktreeProjectId],
                  }
                : item,
            )
          : [
              ...group.worktrees,
              {
                path: worktree.path,
                head: "",
                branch: task.branch,
                projectIds: [worktreeProjectId],
              },
            ],
      };
    }
  return result;
}

/** A worktree with agents also marks its repository, which represents it in the rail. */
export function projectIdsWithAgents(
  sessions: readonly AgentSession[],
  closedSessionIds: ReadonlySet<string>,
  worktreeGroups: readonly AgentProjectWorktreeGroup[],
): Set<string> {
  const ids = new Set(
    sessions.flatMap((session) =>
      session.kind === "service" || closedSessionIds.has(session.id)
        ? []
        : [session.projectId],
    ),
  );
  for (const group of worktreeGroups)
    if (group.projectIds.some((id) => ids.has(id)))
      ids.add(group.repositoryProjectId);
  return ids;
}

/** Tabs in project order, pinned first. */
export function visibleAgentSessions({
  projects,
  sessions,
  tabOrder,
  pinnedIds,
  hiddenIds,
  closedIds,
}: {
  projects: readonly AgentProject[];
  sessions: readonly AgentSession[];
  tabOrder: Readonly<Record<string, string[]>>;
  pinnedIds: ReadonlySet<string>;
  hiddenIds: ReadonlySet<string>;
  closedIds: ReadonlySet<string>;
}): AgentSession[] {
  return projects
    .flatMap((project) =>
      pinnedAgentItemsFirst(
        orderAgentItems(
          sessions.filter(
            (session) =>
              session.projectId === project.id && session.kind !== "service",
          ),
          Object.prototype.hasOwnProperty.call(tabOrder, project.id)
            ? tabOrder[project.id]
            : [],
        ),
        pinnedIds,
      ),
    )
    .filter(
      (session) => !hiddenIds.has(session.id) && !closedIds.has(session.id),
    );
}

/**
 * Rail priority view, after T3 Code's thread list: snoozed, then settled, then pinned in
 * manual order; the rest is active, last returned first, so a new turn brings it on top.
 */
export function agentPrioritySections(
  sessions: readonly AgentSession[],
  {
    records,
    pinnedIds,
    now,
  }: {
    records: AgentInboxRecords;
    /** In manual order. */
    pinnedIds: ReadonlySet<string>;
    now: number;
  },
) {
  const pinned: AgentSession[] = [];
  const active: AgentSession[] = [];
  const snoozed: AgentSession[] = [];
  const settled: AgentSession[] = [];
  for (const session of sessions) {
    const record = records[session.id];
    if (agentSnoozed(record, now)) snoozed.push(session);
    else if (record?.settledAt) settled.push(session);
    else if (pinnedIds.has(session.id)) pinned.push(session);
    else active.push(session);
  }
  const newestFirst =
    (at: (session: AgentSession) => number) =>
    (left: AgentSession, right: AgentSession) =>
      at(right) - at(left) || left.id.localeCompare(right.id);
  const pinOrder = new Map([...pinnedIds].map((id, index) => [id, index]));
  return {
    pinned: pinned.sort((a, b) => pinOrder.get(a.id)! - pinOrder.get(b.id)!),
    active: active.sort(
      newestFirst((session) => agentReturnAt(session, records[session.id])),
    ),
    snoozed: snoozed.sort(
      (a, b) =>
        inboxTime(records[a.id]?.snoozedUntil) -
        inboxTime(records[b.id]?.snoozedUntil),
    ),
    settled: settled.sort(
      newestFirst((session) => inboxTime(records[session.id]?.settledAt)),
    ),
  };
}

/**
 * Projects an inbox limited to a rail entry covers: `project:<id>` with its worktrees, or
 * `group:<id>` with its overview, members, their worktrees and its tasks. Null once the entry is gone.
 */
export function inboxScopeProjectIds(
  scope: string,
  {
    projects,
    groups,
    worktreeGroups,
    tasks,
  }: {
    projects: readonly AgentProject[];
    groups: readonly AgentProjectGroupRecord[];
    worktreeGroups: readonly AgentProjectWorktreeGroup[];
    tasks: readonly AgentTask[];
  },
): Set<string> | null {
  const withWorktrees = (id: string) =>
    worktreeGroups.find((group) => group.projectIds.includes(id))
      ?.projectIds ?? [id];
  const separator = scope.indexOf(":");
  const kind = scope.slice(0, separator);
  const id = scope.slice(separator + 1);
  if (kind === "project")
    return projects.some((project) => project.id === id)
      ? new Set(withWorktrees(id))
      : null;
  const group =
    kind === "group" ? groups.find((item) => item.id === id) : undefined;
  if (!group) return null;
  return new Set([
    ...(group.groupProjectId ? [group.groupProjectId] : []),
    ...group.projectIds.flatMap(withWorktrees),
    ...tasks
      .filter((task) => task.groupId === id)
      .map((task) => task.projectId),
  ]);
}

/** Service sessions missing from the manifest stay listed but cannot be launched again. */
export function agentServiceCatalog(
  manifestServices: readonly ProjectService[],
  serviceSessions: readonly AgentSession[],
  fallbackCwd: string,
): { services: ProjectService[]; launchableServiceIds: Set<string> } {
  const byId = new Map(
    manifestServices.map((service) => [service.id, service]),
  );
  const launchableServiceIds = new Set(byId.keys());
  for (const session of serviceSessions) {
    const id = session.serviceId;
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      id,
      label: session.name,
      cwd: session.workingDirectory ?? fallbackCwd,
      executable: session.executable,
      args: session.args,
    });
  }
  return { services: [...byId.values()], launchableServiceIds };
}

/**
 * Services follow the selected project's manual group, in group order; a selected
 * worktree of a grouped repository joins the group right after its repository.
 * A selected task reads its group's manifests and runs its own services.
 */
export function servicesScope(
  selected: AgentProject | undefined,
  groups: readonly AgentProjectGroupRecord[],
  worktreeGroups: readonly AgentProjectWorktreeGroup[],
  projects: readonly AgentProject[],
  tasks: readonly AgentTask[] = [],
): { key: string; projects: AgentProject[]; task?: AgentTask } | null {
  if (!selected) return null;
  const task = tasks.find((item) => item.projectId === selected.id);
  const repositoryId =
    worktreeGroups.find((group) => group.projectIds.includes(selected.id))
      ?.repositoryProjectId ?? selected.id;
  const group = groups.find((item) =>
    task
      ? item.id === task.groupId
      : item.groupProjectId === selected.id ||
        item.projectIds.includes(repositoryId),
  );
  const insertWorktree =
    !task &&
    group &&
    group.groupProjectId !== selected.id &&
    !group.projectIds.includes(selected.id);
  const members = group
    ? group.projectIds.flatMap((id) => {
        const member = projects.filter((project) => project.id === id);
        return insertWorktree && id === repositoryId
          ? [...member, selected]
          : member;
      })
    : task
      ? []
      : [selected];
  return {
    key: task ? `task:${task.id}` : group ? `group:${group.id}` : selected.id,
    projects: members.filter((project) => project.environment.kind === "ssh"),
    ...(task ? { task } : {}),
  };
}

export type SshConnectionState =
  "offline" | "dormant" | "starting" | "unknown" | "active" | "error" | "idle";

export function sshConnectionState({
  disconnected,
  dormant,
  sessions,
  statusOf,
  startingSessionId,
  failedSessionId,
  statusesUnreadable,
}: {
  disconnected: boolean;
  /** Not reached since launch; a starting session still shows as starting. */
  dormant: boolean;
  sessions: readonly AgentSession[];
  statusOf: (id: string) => AgentSessionStatus | undefined;
  startingSessionId: string | null;
  /** Session whose launch failed with a still displayed error. */
  failedSessionId: string | null;
  statusesUnreadable: boolean;
}): { state: SshConnectionState; activeCount: number } {
  const statuses = sessions.map((session) => statusOf(session.id));
  const activeCount = statuses.filter(
    (status) => status?.state === "running",
  ).length;
  const state: SshConnectionState = disconnected
    ? "offline"
    : sessions.some((session) => session.id === startingSessionId)
      ? "starting"
      : dormant
        ? "dormant"
        : statusesUnreadable || statuses.some((status) => !status)
          ? "unknown"
          : activeCount > 0
            ? "active"
            : sessions.some((session) => session.id === failedSessionId) ||
                statuses.some(
                  (status) =>
                    status?.state === "exited" &&
                    !status.detached &&
                    status.exitCode !== null &&
                    status.exitCode !== 0,
                )
              ? "error"
              : "idle";
  return { state, activeCount };
}

export function uniqueAgentSessionName(
  sessions: readonly AgentSession[],
  projectId: string,
  baseName: string,
): string {
  const names = new Set(
    sessions
      .filter((session) => session.projectId === projectId)
      .map((session) => session.name),
  );
  let name = baseName;
  for (let number = 2; names.has(name); number++)
    name = `${baseName} ${number}`;
  return name;
}

/** Only explicit checkout ownership allows a different SSH key on the same machine. */
export function findWorktreeProject(
  projects: readonly AgentProject[],
  group: AgentProjectWorktreeGroup | undefined,
  worktreePath: string,
  environment: AgentEnvironment,
): AgentProject | undefined {
  const environmentKey = agentEnvironmentKey(environment);
  const associatedIds =
    group?.worktrees.find((worktree) => worktree.path === worktreePath)
      ?.projectIds ?? [];
  let owner: AgentProject | undefined;
  for (const id of associatedIds) {
    const project = projects.find((item) => item.id === id);
    if (!project) continue;
    if (agentEnvironmentKey(project.environment) === environmentKey)
      return project;
    if (!owner && sameAgentMachine(project.environment, environment))
      owner = project;
  }
  return (
    owner ??
    projects.find(
      (project) =>
        project.path === worktreePath &&
        agentEnvironmentKey(project.environment) === environmentKey,
    )
  );
}

/** Repositories and group overviews an issue or Design agent can start in, by name: never a worktree or a missing project. */
export function agentLaunchProjects(
  listedProjects: readonly AgentProject[],
  missingProjectIds: readonly string[],
  groupByProjectId: ReadonlyMap<string, AgentProjectWorktreeGroup>,
  groupOverviewProjects: readonly AgentProject[],
): AgentProject[] {
  return [
    ...listedProjects.filter(
      (project) =>
        !missingProjectIds.includes(project.id) &&
        (groupByProjectId.get(project.id)?.repositoryProjectId ??
          project.id) === project.id,
    ),
    ...groupOverviewProjects,
  ].sort(compareByName);
}

/** Repository projects of the same machine, those likely on `branch` first. */
export function issueWorktreeCandidates(
  projects: readonly AgentProject[],
  source: AgentProject,
  group: AgentProjectWorktreeGroup | undefined,
  branches: Readonly<Record<string, string | null | undefined>>,
  branch: string,
): AgentProject[] {
  const repositoryProjectIds = group?.projectIds ?? [source.id];
  const environment = agentEnvironmentKey(source.environment);
  const likely: AgentProject[] = [];
  const unlikely: AgentProject[] = [];
  for (const project of projects) {
    if (
      !repositoryProjectIds.includes(project.id) ||
      agentEnvironmentKey(project.environment) !== environment
    )
      continue;
    const onBranch =
      branches[project.id] !== undefined
        ? branches[project.id] === branch
        : !!group?.worktrees.some(
            (worktree) =>
              worktree.branch === branch &&
              worktree.projectIds.includes(project.id),
          );
    (onBranch ? likely : unlikely).push(project);
  }
  return [...likely, ...unlikely];
}
