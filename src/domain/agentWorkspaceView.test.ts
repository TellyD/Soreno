import { expect, it } from "vitest";
import {
  designProjectId,
  type AgentEnvironment,
  type AgentProject,
  type AgentProjectWorktreeGroup,
  type AgentSession,
  type AgentSessionStatus,
} from "./agentSessions";
import {
  agentPrioritySections,
  agentLaunchProjects,
  agentServiceCatalog,
  agentsSpaceWorkspace,
  findWorktreeProject,
  issueWorktreeCandidates,
  projectIdsWithAgents,
  railWorktreeGroups,
  sshConnectionState,
  uniqueAgentSessionName,
  servicesScope,
  inboxScopeProjectIds,
  visibleAgentSessions,
} from "./agentWorkspaceView";

const local: AgentEnvironment = { kind: "local", distribution: null };
const wsl: AgentEnvironment = { kind: "wsl", distribution: "Ubuntu" };
const project = (
  id: string,
  environment = local,
  path = `/${id}`,
): AgentProject => ({ id, name: id, path, environment });
const session = (
  id: string,
  projectId: string,
  extra: Partial<AgentSession> = {},
): AgentSession => ({
  id,
  projectId,
  name: id,
  executable: "pi",
  args: [],
  createdAt: "",
  ...extra,
});
const status = (
  sessionId: string,
  state: AgentSessionStatus["state"],
  exitCode: number | null = null,
): AgentSessionStatus => ({ sessionId, state, exitCode });
const group = (
  repositoryProjectId: string,
  projectIds: string[],
  worktrees: AgentProjectWorktreeGroup["worktrees"] = [],
): AgentProjectWorktreeGroup => ({
  repositoryProjectId,
  projectIds,
  worktrees,
});

it("filters group members but preserves checkout ownership for unloaded projects", () => {
  const checkout = {
    path: "/wt",
    head: "h",
    branch: "b",
    projectIds: ["gone"],
  };
  expect(
    railWorktreeGroups(
      [group("gone", ["gone", "b", "c"], [checkout]), group("x", ["x"])],
      [project("b"), project("c")],
    ),
  ).toEqual([group("b", ["b", "c"], [checkout])]);
});

it("attaches a new task's worktree to its repository before the topology poll lists it", () => {
  const task = {
    id: "t1",
    groupId: "g1",
    projectId: "task-t1",
    branch: "feat/x",
    portOffset: 100,
    excludedServices: [],
    members: [{ sourceProjectId: "api", worktreeProjectId: "w1" }],
    createdAt: "",
  };
  const listed = { path: "/tasks/feat-x/api", head: "abc", branch: "feat/x" };
  expect(
    railWorktreeGroups(
      [group("api", ["api"]), group("web", ["web"])],
      [project("api"), project("web"), project("w1", local, listed.path)],
      [task],
    ),
  ).toEqual([
    group(
      "api",
      ["api", "w1"],
      [{ path: listed.path, head: "", branch: "feat/x", projectIds: ["w1"] }],
    ),
    group("web", ["web"]),
  ]);
  // Once the poll lists it, the listed entry is kept as is.
  expect(
    railWorktreeGroups(
      [group("api", ["api", "w1"], [{ ...listed, projectIds: ["w1"] }])],
      [project("api"), project("w1", local, listed.path)],
      [task],
    ),
  ).toEqual([group("api", ["api", "w1"], [{ ...listed, projectIds: ["w1"] }])]);
  // A repository the poll has not read yet still gets its task worktree, after its main checkout.
  expect(
    railWorktreeGroups(
      [],
      [project("api"), project("w1", local, listed.path)],
      [task],
    ),
  ).toEqual([
    group(
      "api",
      ["api", "w1"],
      [
        { path: "/api", head: "", branch: null, projectIds: ["api"] },
        { path: listed.path, head: "", branch: "feat/x", projectIds: ["w1"] },
      ],
    ),
  ]);
});

it("counts agents of a worktree for its repository, not services or closed sessions", () => {
  const ids = projectIdsWithAgents(
    [
      session("agent", "worktree"),
      session("service", "services", { kind: "service", serviceId: "web" }),
      session("closed", "closed"),
    ],
    new Set(["closed"]),
    [group("repository", ["repository", "worktree"])],
  );

  expect([...ids].sort()).toEqual(["repository", "worktree"]);
});

it("launches agents in repositories and overviews by name, never in a worktree or a missing project", () => {
  const repository = group("repository", ["repository", "worktree"]);
  expect(
    agentLaunchProjects(
      [
        project("zeta"),
        project("repository"),
        project("worktree"),
        project("missing"),
      ],
      ["missing"],
      new Map([
        ["repository", repository],
        ["worktree", repository],
      ]),
      [project("Overview")],
    ).map(({ id }) => id),
  ).toEqual(["Overview", "repository", "zeta"]);
});

it("orders tabs per project with pins first", () => {
  const sessions = [
    session("a1", "a"),
    session("a2", "a"),
    session("a3", "a"),
    session("b1", "b"),
    session("hidden", "b"),
    session("closed", "b"),
    session("svc", "b", { kind: "service", serviceId: "web" }),
  ];

  expect(
    visibleAgentSessions({
      projects: [project("b"), project("a")],
      sessions,
      tabOrder: { a: ["a3", "a1", "a2"] },
      pinnedIds: new Set(["a2"]),
      hiddenIds: new Set(["hidden"]),
      closedIds: new Set(["closed"]),
    }).map((value) => value.id),
  ).toEqual(["b1", "a2", "a3", "a1"]);
});

it("places snoozed, settled then pinned sessions, active ones last returned first", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  const ago = (minutes: number) =>
    new Date(now - minutes * 60_000).toISOString();
  const sections = agentPrioritySections(
    [
      session("old", "a", { createdAt: ago(300) }),
      session("returned", "a", { createdAt: ago(400) }),
      session("new", "b", { createdAt: ago(100) }),
      session("pinB", "a"),
      session("pinA", "b"),
      session("pinnedSettled", "a"),
      session("settledSnoozed", "a"),
      session("snoozeEnded", "a", { createdAt: ago(500) }),
      session("restarted", "a"),
      session("workingPinned", "a"),
      session("settledOld", "a"),
      session("settledNew", "a"),
      session("wakesLater", "a"),
    ],
    {
      records: {
        returned: { turnEndedAt: ago(10) },
        restarted: { turnStartedAt: ago(1) },
        pinnedSettled: { settledAt: ago(5) },
        settledSnoozed: { settledAt: ago(5), snoozedUntil: ago(-60) },
        snoozeEnded: { snoozedUntil: ago(1) },
        settledOld: { settledAt: ago(50) },
        settledNew: { settledAt: ago(20) },
        wakesLater: { snoozedUntil: ago(-120) },
      },
      pinnedIds: new Set(["pinA", "pinB", "pinnedSettled", "workingPinned"]),
      now,
    },
  );
  const ids = (sessions: AgentSession[]) => sessions.map(({ id }) => id);

  expect(ids(sections.pinned)).toEqual(["pinA", "pinB", "workingPinned"]);
  expect(ids(sections.active)).toEqual([
    "restarted",
    "returned",
    "new",
    "old",
    "snoozeEnded",
  ]);
  expect(ids(sections.snoozed)).toEqual(["settledSnoozed", "wakesLater"]);
  expect(ids(sections.settled)).toEqual([
    "pinnedSettled",
    "settledNew",
    "settledOld",
  ]);
});

it("keeps Design boards' sessions and project out of the agents space", () => {
  const view = agentsSpaceWorkspace({
    projects: [project("a"), project(designProjectId)],
    sessions: [
      session("agent", "a"),
      session("board-in-project", "a", { design: true }),
      session("board", designProjectId, { design: true }),
    ],
    statuses: [status("board", "running")],
  });

  expect(view.projects.map(({ id }) => id)).toEqual(["a"]);
  expect(view.sessions.map(({ id }) => id)).toEqual(["agent"]);
  expect(view.statuses).toEqual([status("board", "running")]);
});

it("keeps orphan service sessions listed but not launchable", () => {
  const manifest = [
    { id: "web", label: "Web", cwd: "/app", executable: "npm", args: [] },
  ];
  const { services, launchableServiceIds } = agentServiceCatalog(
    manifest,
    [
      session("web-session", "p", { kind: "service", serviceId: "web" }),
      session("old", "p", {
        kind: "service",
        serviceId: "worker",
        executable: "node",
        args: ["worker.js"],
      }),
    ],
    "/project",
  );

  expect(services).toEqual([
    manifest[0],
    {
      id: "worker",
      label: "old",
      cwd: "/project",
      executable: "node",
      args: ["worker.js"],
    },
  ]);
  expect([...launchableServiceIds]).toEqual(["web"]);
});

it("scopes services to the selected project's group, a worktree joining after its repository", () => {
  const ssh: AgentEnvironment = {
    kind: "ssh",
    distribution: null,
    ssh: {
      host: "h",
      user: "u",
      port: 22,
      identityFile: null,
      hostKey: null,
    },
  };
  const projects = [
    project("api", ssh),
    project("api-wt", ssh),
    project("docs", ssh),
    project("notes"),
    project("overview", ssh),
    project("alone", ssh),
  ];
  const byId = (id: string) => projects.find((item) => item.id === id);
  const groups = [
    {
      id: "g",
      name: "G",
      projectIds: ["api", "docs", "notes"],
      groupProjectId: "overview",
    },
  ];
  const worktrees = [group("api", ["api", "api-wt"])];
  const scope = (id: string) => {
    const result = servicesScope(byId(id), groups, worktrees, projects);
    return result && [result.key, result.projects.map(({ id }) => id)];
  };

  expect(scope("docs")).toEqual(["group:g", ["api", "docs"]]);
  expect(scope("api-wt")).toEqual(["group:g", ["api", "api-wt", "docs"]]);
  expect(scope("overview")).toEqual(["group:g", ["api", "docs"]]);
  expect(scope("alone")).toEqual(["alone", ["alone"]]);
  expect(servicesScope(undefined, groups, worktrees, projects)).toBeNull();
});

it("limits the inbox to a repository with its worktrees, or to a whole group, and drops a vanished entry", () => {
  const projects = ["api", "api-wt", "docs", "alone"].map((id) => project(id));
  const groups = [
    {
      id: "g",
      name: "G",
      projectIds: ["api", "docs"],
      groupProjectId: "overview",
    },
  ];
  const worktreeGroups = [group("api", ["api", "api-wt"])];
  const tasks = [
    {
      id: "t",
      groupId: "g",
      projectId: "task-t",
      branch: "b",
      portOffset: 1,
      excludedServices: [],
      members: [],
      createdAt: "",
    },
    {
      id: "u",
      groupId: "other",
      projectId: "task-u",
      branch: "c",
      portOffset: 2,
      excludedServices: [],
      members: [],
      createdAt: "",
    },
  ];
  const scope = (value: string) => {
    const ids = inboxScopeProjectIds(value, {
      projects,
      groups,
      worktreeGroups,
      tasks,
    });
    return ids && [...ids].sort();
  };

  expect(scope("project:api")).toEqual(["api", "api-wt"]);
  expect(scope("project:alone")).toEqual(["alone"]);
  expect(scope("group:g")).toEqual([
    "api",
    "api-wt",
    "docs",
    "overview",
    "task-t",
  ]);
  expect(scope("project:gone")).toBeNull();
  expect(scope("group:gone")).toBeNull();
});

it.each([
  ["offline", { disconnected: true }],
  ["starting", { startingSessionId: "a" }],
  ["dormant", { dormant: true }],
  ["starting", { dormant: true, startingSessionId: "a" }],
  ["offline", { disconnected: true, dormant: true }],
  ["unknown", { statusesUnreadable: true }],
  ["unknown", { statuses: [status("a", "idle")] }],
  ["active", { failedSessionId: "b" }],
  ["error", { statuses: [status("a", "idle"), status("b", "exited", 1)] }],
  [
    "error",
    {
      failedSessionId: "a",
      statuses: [status("a", "idle"), status("b", "idle")],
    },
  ],
  ["idle", { statuses: [status("a", "exited", 0), status("b", "idle")] }],
  // A run that ended on the server while away is the agent's failure, not the connection's.
  [
    "idle",
    {
      statuses: [
        status("a", "idle"),
        { ...status("b", "exited", 1), detached: true },
      ],
    },
  ],
] as const)("classifies the SSH connection as %s", (expected, input) => {
  const statuses: readonly AgentSessionStatus[] =
    "statuses" in input
      ? input.statuses
      : [status("a", "running"), status("b", "idle")];
  const { state } = sshConnectionState({
    disconnected: false,
    dormant: false,
    startingSessionId: null,
    failedSessionId: null,
    statusesUnreadable: false,
    ...input,
    sessions: [session("a", "p"), session("b", "p")],
    statusOf: (id) => statuses.find((value) => value.sessionId === id),
  });

  expect(state).toBe(expected);
});

it("numbers session names within the project only", () => {
  const sessions = [
    session("1", "p", { name: "Codex" }),
    session("2", "p", { name: "Codex 2" }),
    session("3", "other", { name: "Codex 3" }),
  ];

  expect(uniqueAgentSessionName(sessions, "p", "Codex")).toBe("Codex 3");
  expect(uniqueAgentSessionName(sessions, "other", "Codex")).toBe("Codex");
});

it("prefers the project associated with a worktree on the same machine", () => {
  const worktrees = group(
    "repo",
    ["repo", "linked", "linux"],
    [{ path: "/wt", head: "h", branch: "b", projectIds: ["linux", "linked"] }],
  );
  const projects = [
    project("path-match", local, "/wt"),
    project("linux", wsl, "/wt"),
    project("linked", local, "/elsewhere"),
  ];

  const find = (
    environment: AgentEnvironment,
    worktreeGroup: AgentProjectWorktreeGroup | undefined,
  ) => findWorktreeProject(projects, worktreeGroup, "/wt", environment)?.id;

  expect(find(local, worktrees)).toBe("linked");
  expect(find(wsl, worktrees)).toBe("linux");
  expect(find(local, undefined)).toBe("path-match");
});

it("allows another SSH key only for an explicit owner and prefers an exact owner", () => {
  const ssh = (identityFile: string, host = "server"): AgentEnvironment => ({
    kind: "ssh",
    distribution: null,
    ssh: { host, user: "dev", port: 22, identityFile, hostKey: null },
  });
  const environment = ssh("/repo-key");
  const other = project("other", ssh("/repo-key", "elsewhere"), "/wt");
  const owner = project("owner", ssh("/other-key"), "/wt");
  const exact = project("exact", environment, "/wt");
  const find = (...projectIds: string[]) =>
    findWorktreeProject(
      [other, owner, exact],
      group(
        "repo",
        ["repo", ...projectIds],
        [{ path: "/wt", head: "h", branch: "b", projectIds }],
      ),
      "/wt",
      environment,
    );

  expect(find("other", "owner", "exact")).toBe(exact);
  expect(find("other", "owner")).toBe(owner);
  expect(find("other")).toBe(exact);
  expect(
    findWorktreeProject([owner], undefined, "/wt", environment),
  ).toBeUndefined();
});

it("ranks issue worktree candidates by cached branch before worktree metadata", () => {
  const source = project("repo");
  const worktrees = group(
    "repo",
    ["repo", "cached-other", "meta", "remote"],
    [
      { path: "/meta", head: "h", branch: "fix", projectIds: ["meta"] },
      {
        path: "/cached",
        head: "h",
        branch: "fix",
        projectIds: ["cached-other"],
      },
    ],
  );
  const projects = [
    source,
    project("cached-other"),
    project("meta"),
    project("remote", wsl),
    project("stranger"),
  ];

  expect(
    issueWorktreeCandidates(
      projects,
      source,
      worktrees,
      { repo: "main", "cached-other": "main" },
      "fix",
    ).map((value) => value.id),
  ).toEqual(["meta", "repo", "cached-other"]);
});
