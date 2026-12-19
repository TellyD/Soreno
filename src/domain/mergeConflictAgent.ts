import {
  agentProviderOf,
  type AgentLaunchPreset,
  type AgentProvider,
  type AgentSession,
} from "./agentSessions";

/** A worktree merge left in progress on conflicts, in the Soreno projects of that worktree. */
export type GitMergeConflict = {
  projectIds: readonly string[];
  branch: string;
  base: string;
};

export function mergeConflictPrompt({
  branch,
  base,
}: Pick<GitMergeConflict, "branch" | "base">): string {
  // Ref names may contain `"`, which Windows PowerShell launchers reject: such names are described instead.
  const quotedBranch = branch.includes('"');
  const branchRef = quotedBranch
    ? "this worktree's branch (its `HEAD`)"
    : `\`${branch}\``;
  const baseRef = base.includes('"')
    ? "the branch recorded in `MERGE_HEAD`"
    : `\`${base}\``;
  const mergedBranch = quotedBranch ? branchRef : `branch ${branchRef}`;
  return [
    `Soreno could not merge ${mergedBranch} into ${baseRef}: merging ${baseRef} into this worktree stopped on conflicts, and that merge is still in progress here.`,
    `Resolve every conflicted file listed by \`git status\`, keeping the intent of both ${branchRef} and ${baseRef}, and leave no conflict marker. Run the checks relevant to the files you touched, stage the resolved files, then conclude the merge with \`git commit --no-edit\`.`,
    "Do not abort the merge, rebase, reset or push. If a conflict needs a decision you cannot infer from the code and history, stop and ask me.",
    `Once the merge is committed, tell me so I can merge ${branchRef} into ${baseRef} again from Soreno.`,
  ].join("\n\n");
}

export function mergeConflictAgent(
  sessions: readonly AgentSession[],
  presets: readonly AgentLaunchPreset[],
  lastAgent: AgentProvider | null,
): AgentProvider | null {
  if (presets.some(({ executable }) => executable === lastAgent))
    return lastAgent;

  let latest: AgentProvider | null = null;
  let createdAt = "";
  for (const session of sessions) {
    if (session.kind === "service" || session.createdAt <= createdAt) continue;
    const provider = agentProviderOf(session.executable);
    if (presets.some(({ executable }) => executable === provider)) {
      latest = provider;
      createdAt = session.createdAt;
    }
  }
  return latest;
}
