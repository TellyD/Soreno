import { expect, it } from "vitest";
import type { AgentProjectWorktreeGroup } from "../domain/agentSessions";
import { mergePartialWorktreeGroups } from "./agentWorktreeTopology";

const primary = {
  id: "primary",
  name: "Primary",
  path: "/projects/primary",
  environment: { kind: "local" as const, distribution: null },
};
const alias = {
  ...primary,
  id: "alias",
  name: "Alias",
  path: "/projects/linked",
};
const fullGroup: AgentProjectWorktreeGroup = {
  repositoryProjectId: primary.id,
  projectIds: [primary.id, alias.id],
  worktrees: [
    {
      path: primary.path,
      head: "a".repeat(40),
      branch: "main",
      projectIds: [primary.id],
    },
    {
      path: alias.path,
      head: "b".repeat(40),
      branch: "linked",
      projectIds: [alias.id],
    },
    {
      path: "/projects/removed",
      head: "c".repeat(40),
      branch: "removed",
      projectIds: [],
    },
  ],
};
const partialGroup: AgentProjectWorktreeGroup = {
  ...fullGroup,
  projectIds: [primary.id],
  worktrees: [
    fullGroup.worktrees[0],
    { ...fullGroup.worktrees[1], projectIds: [] },
  ],
};

it("keeps worktree project associations only for paths present in a partial snapshot", () => {
  expect(
    mergePartialWorktreeGroups([fullGroup], [partialGroup], [primary, alias]),
  ).toEqual([
    {
      ...partialGroup,
      projectIds: [primary.id, alias.id],
      worktrees: [
        fullGroup.worktrees[0],
        { ...fullGroup.worktrees[1], projectIds: [alias.id] },
      ],
    },
  ]);
});

const linkedOnly = {
  repositoryProjectId: alias.id,
  projectIds: [alias.id],
  worktrees: [
    { ...fullGroup.worktrees[0], projectIds: [] },
    fullGroup.worktrees[1],
  ],
};

it("keeps the main representative when its probe is still pending", () => {
  const [group] = mergePartialWorktreeGroups(
    [fullGroup],
    [linkedOnly],
    [primary, alias],
  );
  expect(group.repositoryProjectId).toBe(primary.id);
  expect(group.worktrees[0].projectIds).toEqual([primary.id]);
});

it("keeps one repository across partial probes using different SSH keys on the same machine", () => {
  const environment = (identityFile: string) => ({
    kind: "ssh" as const,
    distribution: null,
    ssh: { host: "dev", user: "git", port: 22, identityFile, hostKey: null },
  });
  const linked = { ...alias, environment: environment("/keys/linked") };
  const nested = { ...linked, id: "nested", path: `${linked.path}/nested` };
  const projects = [
    { ...primary, environment: environment("/keys/main") },
    linked,
    nested,
  ];
  const first = mergePartialWorktreeGroups([fullGroup], [linkedOnly], projects);
  const nestedOnly = {
    repositoryProjectId: nested.id,
    projectIds: [nested.id],
    worktrees: [
      linkedOnly.worktrees[0],
      { ...linkedOnly.worktrees[1], projectIds: [nested.id] },
    ],
  };
  const groups = mergePartialWorktreeGroups(first, [nestedOnly], projects);
  expect(groups).toMatchObject([
    {
      repositoryProjectId: primary.id,
      worktrees: [
        { projectIds: [primary.id] },
        { projectIds: [nested.id, alias.id] },
      ],
    },
  ]);
});

it.each([
  { status: "missing", missing: [primary.id], disconnected: [] },
  { status: "disconnected", missing: [], disconnected: [primary.id] },
])(
  "keeps the available representative when the main project is $status",
  ({ missing, disconnected }) => {
    const [group] = mergePartialWorktreeGroups(
      [fullGroup],
      [linkedOnly],
      [primary, alias],
      missing,
      disconnected,
    );
    expect(group.repositoryProjectId).toBe(alias.id);
    expect(group.worktrees[0].projectIds).toEqual([primary.id]);
  },
);

it("keeps aliases with their checkout when a subfolder becomes a repository in either order", () => {
  const nested = { ...primary, path: `${primary.path}/nested` };
  const sibling = { ...primary, id: "sibling" };
  const known = {
    ...fullGroup,
    projectIds: [primary.id, sibling.id, alias.id],
    worktrees: [
      { ...fullGroup.worktrees[0], projectIds: [primary.id, sibling.id] },
      fullGroup.worktrees[1],
    ],
  };
  const independent = {
    repositoryProjectId: nested.id,
    projectIds: [nested.id],
    worktrees: [{ ...fullGroup.worktrees[0], path: nested.path }],
  };
  const original = {
    ...linkedOnly,
    projectIds: [alias.id, sibling.id],
    worktrees: [
      { ...fullGroup.worktrees[0], projectIds: [sibling.id] },
      fullGroup.worktrees[1],
    ],
  };
  for (const updates of [
    [linkedOnly, independent],
    [independent, linkedOnly],
  ]) {
    const groups = mergePartialWorktreeGroups([known], updates, [
      nested,
      sibling,
      alias,
    ]);
    expect(groups).toContainEqual(independent);
    expect(groups).toContainEqual(original);
  }
});

it("does not merge groups sharing a path from a different environment", () => {
  const remote = {
    ...alias,
    id: "remote",
    environment: { kind: "wsl" as const, distribution: "Ubuntu" },
  };
  const remoteGroup: AgentProjectWorktreeGroup = {
    repositoryProjectId: remote.id,
    projectIds: [remote.id],
    worktrees: [{ ...fullGroup.worktrees[0], projectIds: [remote.id] }],
  };
  const update = { ...partialGroup, projectIds: [] };
  expect(
    mergePartialWorktreeGroups([remoteGroup], [update], [primary, remote]),
  ).toEqual([remoteGroup, update]);
});
