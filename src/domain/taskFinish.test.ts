import { describe, expect, it } from "vitest";
import type { AgentTaskMemberStatus } from "./agentSessions";
import type { ForgeRemote } from "./forge";
import {
  canDeleteTaskBranches,
  canRemoveTaskWorktrees,
  planTaskFinish,
  taskFinishChoice,
  taskFinishReady,
  taskFinishRequestUrl,
  type TaskFinishChoice,
  type TaskFinishMember,
} from "./taskFinish";

const status = (
  id: string,
  change: Partial<AgentTaskMemberStatus> = {},
): AgentTaskMemberStatus => ({
  worktreeProjectId: id,
  sourceProjectId: `source-${id}`,
  branch: "feat/x",
  head: "a".repeat(40),
  base: "main",
  ahead: 2,
  changes: 0,
  operation: null,
  ...change,
});
const github: ForgeRemote = {
  kind: "github",
  host: "github.com",
  path: "acme/app",
  remote: "origin",
  webUrl: "https://github.com/acme/app",
};
const member = (
  value: AgentTaskMemberStatus,
  choice: TaskFinishChoice | null,
  forge: ForgeRemote | null = github,
): TaskFinishMember => ({ status: value, forge, choice });

describe("taskFinishChoice", () => {
  it.each([
    ["a forge pushes and opens a PR", status("a"), github, undefined, "push"],
    ["no forge merges", status("a"), null, undefined, "merge"],
    [
      "no forge nor base is ignored",
      status("a", { base: null }),
      null,
      undefined,
      "ignore",
    ],
    [
      "a detached repository is ignored",
      status("a", { branch: null }),
      github,
      "merge",
      "ignore",
    ],
    ["no commits do nothing", status("a", { ahead: 0 }), github, "merge", null],
    [
      "a push without forge falls back to the default",
      status("a"),
      null,
      "push",
      "merge",
    ],
    [
      "uncommitted changes block",
      status("a", { changes: 2 }),
      github,
      "push",
      null,
    ],
    [
      "an ongoing operation blocks",
      status("a", { operation: "merge" }),
      github,
      undefined,
      null,
    ],
    [
      "a blocked repository can be kept",
      status("a", { changes: 1, ahead: 0 }),
      github,
      "keep",
      "keep",
    ],
    ["only a blocked repository is kept", status("a"), github, "keep", "push"],
  ] as const)("%s", (_, value, forge, picked, expected) => {
    expect(taskFinishChoice(value, forge, picked)).toBe(expected);
  });

  it("is not ready while a blocked repository is neither committed nor kept", () => {
    const dirty = status("b", { changes: 1 });
    expect(
      taskFinishReady([member(status("a"), "push"), member(dirty, null)]),
    ).toBe(false);
    expect(
      taskFinishReady([member(status("a"), "push"), member(dirty, "keep")]),
    ).toBe(true);
  });
});

describe("an unknown base", () => {
  // The source main checkout is detached: `ahead` is 0 whatever the branch holds.
  const unknown = status("a", { base: null, ahead: 0 });

  it("offers a push or ignore, never treating the branch as empty", () => {
    expect(taskFinishChoice(unknown, github, undefined)).toBe("push");
    expect(taskFinishChoice(unknown, github, "merge")).toBe("push");
    expect(taskFinishChoice(unknown, null, undefined)).toBe("ignore");
  });

  it("pushes without a PR, and deletes its branch only once pushed", () => {
    const pushed = member(unknown, "push");
    expect(
      planTaskFinish([pushed], { remove: true, deleteBranches: true }),
    ).toEqual([
      { kind: "push", member: pushed },
      { kind: "remove", deleteBranches: true },
    ]);
    expect(canDeleteTaskBranches([member(unknown, "ignore")])).toBe(false);
  });
});

describe("planTaskFinish", () => {
  it("pushes then opens the request per repository, merges, and removes last", () => {
    const pushed = member(status("a"), "push");
    const merged = member(status("b"), "merge");
    const empty = member(status("c", { ahead: 0 }), null);
    expect(
      planTaskFinish([pushed, merged, empty], {
        remove: true,
        deleteBranches: true,
      }),
    ).toEqual([
      { kind: "push", member: pushed },
      { kind: "request", member: pushed },
      { kind: "merge", member: merged },
      { kind: "remove", deleteBranches: true },
    ]);
  });

  it.each([
    ["ignored", "ignore", true],
    ["kept", "keep", false],
  ] as const)(
    "never deletes branches when a repository is %s",
    (_, choice, removable) => {
      const members = [
        member(status("a"), "merge"),
        member(status("b", { changes: choice === "keep" ? 1 : 0 }), choice),
      ];
      expect(canDeleteTaskBranches(members)).toBe(false);
      expect(canRemoveTaskWorktrees(members)).toBe(removable);
      expect(
        planTaskFinish(members, { remove: true, deleteBranches: true }).pop(),
      ).toEqual(
        removable
          ? { kind: "remove", deleteBranches: false }
          : { kind: "merge", member: members[0] },
      );
    },
  );

  it("keeps the worktrees while a detached repository has commits", () => {
    const detached = status("b", { branch: null });
    const members = [
      member(status("a"), "merge"),
      member(detached, taskFinishChoice(detached, github, undefined)),
    ];
    expect(members[1].choice).toBe("ignore");
    expect(canRemoveTaskWorktrees(members)).toBe(false);
    expect(
      planTaskFinish(members, { remove: true, deleteBranches: false }),
    ).toEqual([{ kind: "merge", member: members[0] }]);
    expect(
      canRemoveTaskWorktrees([
        member(status("a"), "merge"),
        member(status("b", { branch: null, ahead: 0 }), null),
      ]),
    ).toBe(true);
  });
});

describe("taskFinishRequestUrl", () => {
  it("encodes branch names in a GitHub compare URL, keeping their slashes", () => {
    expect(taskFinishRequestUrl(github, "release/1.0", "feat/a#b c")).toBe(
      "https://github.com/acme/app/compare/release/1.0...feat/a%23b%20c?expand=1",
    );
  });

  it("encodes branch names in a GitLab new merge request URL", () => {
    expect(
      taskFinishRequestUrl(
        {
          ...github,
          kind: "gitlab",
          webUrl: "https://gitlab.com/acme/app",
        },
        "main",
        "feat/a&b",
      ),
    ).toBe(
      "https://gitlab.com/acme/app/-/merge_requests/new?merge_request[source_branch]=feat%2Fa%26b&merge_request[target_branch]=main",
    );
  });
});
