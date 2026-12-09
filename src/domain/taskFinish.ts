import type { AgentTaskMemberStatus } from "./agentSessions";
import type { ForgeRemote } from "./forge";

/** `push` pushes the branch then opens its PR/MR creation page. */
export type TaskFinishChoice = "push" | "merge" | "ignore" | "keep";

export type TaskFinishMember = {
  status: AgentTaskMemberStatus;
  forge: ForgeRemote | null;
  choice: TaskFinishChoice | null;
};

export type TaskFinishStep =
  | { kind: "push"; member: TaskFinishMember }
  | { kind: "request"; member: TaskFinishMember }
  | { kind: "merge"; member: TaskFinishMember }
  | { kind: "remove"; deleteBranches: boolean };

/** Uncommitted changes or an ongoing operation: the agent commits first, or the repository is kept. */
export const taskMemberBlocked = ({
  changes,
  operation,
}: AgentTaskMemberStatus) => changes > 0 || !!operation;

/** Commits without a known base: the source main checkout is on no branch, so `ahead` says nothing. */
export const taskBaseUnknown = ({ base, head }: AgentTaskMemberStatus) =>
  base === null && head !== null;

const nothingToPublish = (status: AgentTaskMemberStatus) =>
  status.ahead === 0 && !taskBaseUnknown(status);

/** Commits on a detached HEAD: removing the worktree would leave them on no branch. */
export const taskDetachedCommits = (status: AgentTaskMemberStatus) =>
  status.branch === null && status.head !== null && !nothingToPublish(status);

/** Choices offered to a clean member with commits, the default first. */
export function taskFinishOptions(
  status: AgentTaskMemberStatus,
  forge: ForgeRemote | null,
): TaskFinishChoice[] {
  return [
    ...(forge && status.branch ? (["push"] as const) : []),
    // The backend merges only a branch, never a detached HEAD.
    ...(status.base && status.head && status.branch
      ? (["merge"] as const)
      : []),
    "ignore",
  ];
}

/** What runs for a member: null while it is blocked, or when it has nothing to publish. */
export function taskFinishChoice(
  status: AgentTaskMemberStatus,
  forge: ForgeRemote | null,
  picked: TaskFinishChoice | undefined,
): TaskFinishChoice | null {
  if (taskMemberBlocked(status)) return picked === "keep" ? "keep" : null;
  if (nothingToPublish(status)) return null;
  const options = taskFinishOptions(status, forge);
  return picked && options.includes(picked) ? picked : options[0];
}

export const taskFinishReady = (members: readonly TaskFinishMember[]) =>
  members.every(
    ({ status, choice }) => !taskMemberBlocked(status) || choice === "keep",
  );

/** A kept repository's changes, or commits outside any branch, would be lost by the deletion. */
export const canRemoveTaskWorktrees = (members: readonly TaskFinishMember[]) =>
  members.every(
    ({ status, choice }) => choice !== "keep" && !taskDetachedCommits(status),
  );

/** Only branches whose commits this run pushes or merges: the deletion may force it. */
export const canDeleteTaskBranches = (members: readonly TaskFinishMember[]) =>
  canRemoveTaskWorktrees(members) &&
  members.every(
    ({ status, choice }) =>
      nothingToPublish(status) || choice === "push" || choice === "merge",
  );

export function planTaskFinish(
  members: readonly TaskFinishMember[],
  { remove, deleteBranches }: { remove: boolean; deleteBranches: boolean },
): TaskFinishStep[] {
  const steps = members.flatMap((member): TaskFinishStep[] =>
    member.choice === "push"
      ? [
          { kind: "push", member },
          // Without a base there is no PR target.
          ...(member.status.base ? [{ kind: "request", member } as const] : []),
        ]
      : member.choice === "merge"
        ? [{ kind: "merge", member }]
        : [],
  );
  return remove && canRemoveTaskWorktrees(members)
    ? [
        ...steps,
        {
          kind: "remove",
          deleteBranches: deleteBranches && canDeleteTaskBranches(members),
        },
      ]
    : steps;
}

const pathSegments = (branch: string) =>
  branch.split("/").map(encodeURIComponent).join("/");

/** The forge page creating a PR/MR from `branch` into `base`. */
export function taskFinishRequestUrl(
  { kind, webUrl }: ForgeRemote,
  base: string,
  branch: string,
) {
  switch (kind) {
    case "github":
      return `${webUrl}/compare/${pathSegments(base)}...${pathSegments(branch)}?expand=1`;
    case "gitlab":
      return `${webUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(branch)}&merge_request[target_branch]=${encodeURIComponent(base)}`;
  }
}

export const taskCommitRequest = (
  repository: string,
  path: string,
  operation: string | null,
) =>
  [
    `Soreno: the worktree is being finished, but ${repository} (${path}) is not clean.`,
    operation
      ? `Complete or abort the ongoing ${operation} there, then commit the pending changes on its current branch.`
      : "Commit the pending changes there on its current branch.",
    "Leave no uncommitted or untracked files in that repository, then say when it is done.",
  ].join("\n");

export const taskFinishFailureRequest = (
  action: string,
  path: string | null,
  error: string,
) =>
  [
    `Soreno: finishing the worktree failed while running: ${action}.`,
    ...(path ? [`Repository: ${path}`] : []),
    "",
    "Error:",
    error,
    "",
    "Resolve it there (for a merge conflict, complete the merge and commit it), then say when it is done so the worktree can be finished again.",
  ].join("\n");
