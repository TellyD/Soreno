import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Circle,
  CircleAlert,
  CircleCheck,
  ExternalLink,
  LoaderCircle,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  mergeAgentTaskMember,
  readAgentTaskFinishStatus,
  sendAgentSessionMessage,
} from "../../data/agentSessionsApi";
import { readForgeRemote } from "../../data/forgeApi";
import {
  pushGitRemote,
  readGitRemotes,
  readGitRepository,
} from "../../data/projectGitApi";
import { gitErrorMessage } from "../../domain/projectGit";
import type {
  AgentProject,
  AgentTask,
  AgentTaskMemberStatus,
} from "../../domain/agentSessions";
import { errorMessage } from "../../domain/errors";
import { useBackendErrorFormatter } from "../../hooks/useBackendErrorFormatter";
import type { ForgeRemote } from "../../domain/forge";
import {
  canDeleteTaskBranches,
  canRemoveTaskWorktrees,
  planTaskFinish,
  taskCommitRequest,
  taskFinishChoice,
  taskFinishFailureRequest,
  taskFinishOptions,
  taskFinishReady,
  taskBaseUnknown,
  taskDetachedCommits,
  taskFinishRequestUrl,
  taskMemberBlocked,
  type TaskFinishChoice,
  type TaskFinishMember,
  type TaskFinishStep,
} from "../../domain/taskFinish";
import { notifyError } from "../../notifications";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { DialogOverlay, DialogSurface } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { LoadingState } from "../ui/LoadingState";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { useDismissibleLayer } from "../ui/useDismissibleLayer";
import { AgentProjectIcon } from "./AgentProjectIcon";
import { useAgentStrings } from "./agentStrings";
import {
  formatOperationError,
  LocalizedOperationError,
} from "./operationError";
import "./TaskDialog.css";
import "./TaskFinishDialog.css";

type Loaded = {
  statuses: AgentTaskMemberStatus[];
  forges: (ForgeRemote | null)[];
};
type StepState = {
  state: "pending" | "active" | "done" | "failed";
  detail?: string;
  url?: string;
};
type Run = {
  steps: TaskFinishStep[];
  states: StepState[];
  outcome: "running" | "done" | "failed";
  /** Raw failure handed to the agent. */
  failure?: { action: string; path: string | null; message: string };
};

/** A member's commits ahead of its base, and what still blocks finishing it. */
export function TaskMemberStatusText({
  status,
}: {
  status: AgentTaskMemberStatus;
}) {
  const s = useAgentStrings();
  const { ahead, base, changes, operation } = status;
  return (
    <>
      {taskBaseUnknown(status)
        ? s.finishTaskBaseUnknown
        : s.finishTaskAhead(ahead, base)}
      {changes > 0 || operation ? (
        <>
          {" · "}
          <span className="task-finish-warning">
            {operation
              ? s.finishTaskOperation(operation)
              : s.finishTaskChanges(changes)}
          </span>
        </>
      ) : null}
    </>
  );
}

export function TaskFinishDialog({
  task,
  subtitle,
  projects,
  agent,
  onRemove,
  onRunningChange,
  onClose,
}: {
  task: AgentTask;
  subtitle: string;
  projects: readonly AgentProject[];
  /** The task's running agent that requests are sent to. */
  agent: { sessionId: string; name: string } | null;
  /** The task deletion path; resolves false when nothing was deleted. */
  /** `expectedHeads` makes the removal refuse a worktree that moved, e.g. committed while its agent stopped. */
  onRemove: (
    deleteBranches: boolean,
    expectedHeads: Record<string, string | null>,
  ) => Promise<boolean>;
  /** Lets the workspace hold the app open while pushes and merges run. */
  onRunningChange: (running: boolean) => void;
  onClose: () => void;
}) {
  const s = useAgentStrings();
  const formatError = useBackendErrorFormatter();
  const titleId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, TaskFinishChoice>>({});
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [remove, setRemove] = useState(true);
  const [deleteBranches, setDeleteBranches] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const generation = useRef(0);
  const running = run?.outcome === "running";
  const ref = useDismissibleLayer<HTMLElement>(true, () => {
    if (!running) onClose();
  });
  useEffect(() => {
    onRunningChange(running);
    return () => onRunningChange(false);
  }, [onRunningChange, running]);

  const project = (id: string) => projects.find((item) => item.id === id);
  const name = (status: AgentTaskMemberStatus) =>
    project(status.sourceProjectId)?.name ?? status.sourceProjectId;
  const path = (status: AgentTaskMemberStatus) =>
    project(status.worktreeProjectId)?.path ?? status.worktreeProjectId;

  const load = useCallback(async () => {
    const request = ++generation.current;
    setLoadError(null);
    try {
      const [statuses, forges] = await Promise.all([
        readAgentTaskFinishStatus(task.id),
        Promise.all(
          task.members.map(({ worktreeProjectId }) =>
            readForgeRemote(worktreeProjectId).catch(() => null),
          ),
        ),
      ]);
      if (request === generation.current) setLoaded({ statuses, forges });
    } catch (reason) {
      if (request === generation.current) setLoadError(formatError(reason));
    }
  }, [task]);
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);

  const members: TaskFinishMember[] = (loaded?.statuses ?? []).map(
    (status, index) => {
      const forge = loaded!.forges[index] ?? null;
      return {
        status,
        forge,
        choice: taskFinishChoice(
          status,
          forge,
          picked[status.worktreeProjectId],
        ),
      };
    },
  );
  const removable = canRemoveTaskWorktrees(members);
  const detached = members.filter(({ status }) => taskDetachedCommits(status));
  const branchesDeletable = canDeleteTaskBranches(members);
  const blocked = members.filter(
    ({ status, choice }) => taskMemberBlocked(status) && choice !== "keep",
  );
  const plan = planTaskFinish(members, { remove, deleteBranches });
  // A run with no step would only report « finished » without doing anything.
  const ready = !!loaded && taskFinishReady(members) && plan.length > 0;

  const pick = (status: AgentTaskMemberStatus, choice: TaskFinishChoice) =>
    setPicked((current) => ({
      ...current,
      [status.worktreeProjectId]: choice,
    }));

  async function ask(status: AgentTaskMemberStatus) {
    if (!agent) return;
    try {
      await sendAgentSessionMessage(
        agent.sessionId,
        crypto.randomUUID(),
        taskCommitRequest(name(status), path(status), status.operation),
      );
      setAsked((current) => new Set(current).add(status.worktreeProjectId));
    } catch (reason) {
      notifyError(formatError(reason));
    }
  }

  function describe(step: TaskFinishStep) {
    if (step.kind === "remove")
      return { label: s.finishTaskStepRemove, path: null };
    const { status } = step.member;
    const label =
      step.kind === "push"
        ? s.finishTaskStepPush(status.branch!, name(status))
        : step.kind === "request"
          ? s.finishTaskStepRequest(name(status))
          : s.finishTaskStepMerge(status.base!, name(status));
    return { label, path: path(status) };
  }

  async function perform(
    step: TaskFinishStep,
    heads: Map<string, string | null>,
  ): Promise<StepState> {
    if (step.kind === "remove") {
      // Agents work until the removal: a commit or change made since the start would be lost.
      const current = await readAgentTaskFinishStatus(task.id);
      const changed = members.filter(({ status, choice }) => {
        const now = current.find(
          (item) => item.worktreeProjectId === status.worktreeProjectId,
        );
        return (
          !now ||
          now.head !== heads.get(status.worktreeProjectId) ||
          taskMemberBlocked(now) ||
          // Its branch is force-deleted: commits the source branch no longer holds would be lost.
          (step.deleteBranches &&
            choice !== "push" &&
            choice !== "merge" &&
            (now.ahead !== 0 || taskBaseUnknown(now))) ||
          // Removing the worktree would leave its commits on no branch.
          taskDetachedCommits(now)
        );
      });
      if (changed.length > 0)
        throw new LocalizedOperationError(
          s.finishTaskChangedDuringRun(
            changed.map(({ status }) => name(status)).join(", "),
          ),
        );
      if (!(await onRemove(step.deleteBranches, Object.fromEntries(heads))))
        throw new LocalizedOperationError(s.finishTaskRemoveFailed);
      return { state: "done" };
    }
    const { status, forge } = step.member;
    const projectId = status.worktreeProjectId;
    if (step.kind === "merge") {
      const merged = await mergeAgentTaskMember(
        task.id,
        projectId,
        status.head!,
        status.base!,
      );
      // A moved base is first merged into the worktree: the branch gets a new commit.
      heads.set(projectId, merged ?? status.head);
      return { state: "done" };
    }
    if (step.kind === "push") {
      const [repository, remotes] = await Promise.all([
        readGitRepository(projectId),
        readGitRemotes(projectId),
      ]);
      if (
        repository.branch !== status.branch ||
        repository.head !== status.head
      )
        throw new LocalizedOperationError(
          s.finishTaskChangedSinceOpen(name(status)),
        );
      // The forge remote was read from these remotes.
      // shortcut: pushes to the forge remote, which is `upstream` in a fork setup, so a read-only upstream fails the push; pick the writable remote and a cross-fork PR URL if fork users need it.
      const remote = remotes.find(({ name }) => name === forge!.remote)!;
      // Named like the local branch, never like its upstream: that may be the base.
      await pushGitRemote(
        projectId,
        remote.name,
        status.branch!,
        remote.pushUrl || remote.url,
        repository.version,
      );
      return { state: "done", detail: `${name(status)} → ${remote.name}` };
    }
    const url = taskFinishRequestUrl(forge!, status.base!, status.branch!);
    await openUrl(url);
    return {
      state: "done",
      detail: s.finishTaskRequestLink(name(status), status.base!),
      url,
    };
  }

  async function start() {
    const steps = plan;
    const states: StepState[] = steps.map(() => ({ state: "pending" }));
    const update = (patch: Partial<Run>) =>
      setRun({ steps, states: [...states], outcome: "running", ...patch });
    const heads = new Map(
      members.map(({ status }) => [status.worktreeProjectId, status.head]),
    );
    update({});
    for (const [index, step] of steps.entries()) {
      states[index] = { state: "active" };
      update({});
      try {
        states[index] = await perform(step, heads);
      } catch (reason) {
        const message =
          reason instanceof LocalizedOperationError
            ? reason.message
            : formatOperationError(s, { message: gitErrorMessage(reason) });
        states[index] = { state: "failed", detail: message };
        const { label, path } = describe(step);
        update({
          outcome: "failed",
          failure: {
            action: label,
            path,
            // Git rejections are `{ code, message }`: the agent needs the backend's text.
            message:
              reason &&
              typeof reason === "object" &&
              "message" in reason &&
              typeof reason.message === "string"
                ? reason.message
                : errorMessage(reason),
          },
        });
        return;
      }
    }
    update({ outcome: "done" });
  }

  async function askResolve() {
    if (!agent || !run?.failure) return;
    const { action, path, message } = run.failure;
    try {
      await sendAgentSessionMessage(
        agent.sessionId,
        crypto.randomUUID(),
        taskFinishFailureRequest(action, path, message),
      );
      onClose();
    } catch (reason) {
      notifyError(formatError(reason));
    }
  }

  const summary = (() => {
    if (blocked.length > 0)
      return (
        <span className="task-finish-warning">
          {s.finishTaskBlocked(
            blocked.map(({ status }) => name(status)).join(", "),
          )}
        </span>
      );
    if (plan.length === 0) return s.finishTaskNothingToDo;
    const count = (kind: TaskFinishStep["kind"]) =>
      plan.filter((step) => step.kind === kind).length;
    return s.finishTaskSummary(count("request"), count("merge"));
  })();

  const actions = (member: TaskFinishMember) => {
    const { status } = member;
    if (member.choice === "keep")
      return (
        <>
          <span className="task-finish-muted">{s.finishTaskKept}</span>
          <Button
            size="small"
            onClick={() =>
              setPicked((current) => {
                const { [status.worktreeProjectId]: _, ...rest } = current;
                return rest;
              })
            }
          >
            {s.cancel}
          </Button>
        </>
      );
    if (taskMemberBlocked(status))
      return (
        <>
          {agent && asked.has(status.worktreeProjectId) ? (
            <>
              <span className="task-finish-muted">
                <LoaderCircle
                  className="app-loading-spinner"
                  size={13}
                  aria-hidden="true"
                />
                {s.finishTaskCommitting(agent.name)}
              </span>
              <Button size="small" onClick={() => void load()}>
                {s.finishTaskCheck}
              </Button>
            </>
          ) : agent ? (
            <Button size="small" onClick={() => void ask(status)}>
              {s.finishTaskAskAgent}
            </Button>
          ) : null}
          <Button size="small" onClick={() => pick(status, "keep")}>
            {s.finishTaskKeep}
          </Button>
        </>
      );
    if (!member.choice)
      return <span className="task-finish-muted">{s.finishTaskNothing}</span>;
    return (
      <SegmentedControl aria-label={s.finishTaskChoiceLabel(name(status))}>
        {taskFinishOptions(status, member.forge).map((choice) => (
          <SegmentedControlItem
            key={choice}
            selected={member.choice === choice}
            onClick={() => pick(status, choice)}
          >
            {choice === "push"
              ? status.base
                ? s.finishTaskPush
                : s.finishTaskPushOnly
              : choice === "merge"
                ? s.finishTaskMerge(status.base!)
                : s.finishTaskIgnore}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    );
  };

  const stepIcon = (state: StepState["state"]) =>
    state === "done" ? (
      <CircleCheck size={14} aria-hidden="true" />
    ) : state === "failed" ? (
      <CircleAlert size={14} aria-hidden="true" />
    ) : state === "active" ? (
      <LoaderCircle
        className="app-loading-spinner"
        size={14}
        aria-hidden="true"
      />
    ) : (
      <Circle size={14} aria-hidden="true" />
    );

  const title = !run
    ? s.finishTaskTitle(task.branch)
    : run.outcome === "done"
      ? s.finishTaskDone(task.branch)
      : run.outcome === "failed"
        ? s.finishTaskFailed(task.branch)
        : s.finishTaskRunning(task.branch);

  return (
    <DialogOverlay>
      <DialogSurface
        className="form-dialog task-dialog task-finish-dialog"
        ref={ref}
        aria-labelledby={titleId}
        aria-busy={running || undefined}
      >
        <header>
          <div>
            <h2 id={titleId}>{title}</h2>
            <p>{subtitle}</p>
          </div>
          <IconButton
            aria-label={run ? s.dismiss : s.cancel}
            disabled={running}
            onClick={onClose}
          >
            <X />
          </IconButton>
        </header>
        {run ? (
          <div className="form-dialog-body">
            <ol className="task-finish-steps">
              {run.steps.map((step, index) => {
                const { state, detail, url } = run.states[index];
                return (
                  <li
                    key={index}
                    className="task-finish-step"
                    data-state={state}
                  >
                    {stepIcon(state)}
                    <span>
                      <span className="task-finish-step-label">
                        {describe(step).label}
                      </span>
                      {url ? (
                        <button
                          type="button"
                          className="task-finish-link"
                          onClick={() => void openUrl(url)}
                        >
                          {detail}
                          <ExternalLink size={11} aria-hidden="true" />
                        </button>
                      ) : detail ? (
                        <span
                          className="task-finish-step-detail"
                          role={state === "failed" ? "alert" : undefined}
                        >
                          {detail}
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ol>
            {run.outcome === "failed" ? (
              <p className="task-finish-note task-finish-failure">
                {s.finishTaskFailedNote}
              </p>
            ) : run.outcome === "done" &&
              run.steps.some((step) => step.kind === "request") ? (
              <p className="task-finish-note">{s.finishTaskDoneNote}</p>
            ) : null}
          </div>
        ) : (
          <div className="form-dialog-body">
            <span className="task-dialog-label-row">{s.taskRepositories}</span>
            {loadError !== null ? (
              <div className="task-finish-load-error" role="alert">
                <p>{s.finishTaskLoadFailed}</p>
                <p>{loadError}</p>
                <Button size="small" onClick={() => void load()}>
                  {s.retry}
                </Button>
              </div>
            ) : !loaded ? (
              <LoadingState>{s.finishTaskLoading}</LoadingState>
            ) : (
              <ul className="task-finish-list">
                {members.map((member) => {
                  const source = project(member.status.sourceProjectId);
                  return (
                    <li
                      key={member.status.worktreeProjectId}
                      className="task-finish-row"
                    >
                      {source ? (
                        <AgentProjectIcon project={source} size={15} />
                      ) : (
                        <span />
                      )}
                      <span className="task-finish-repository">
                        <strong>{name(member.status)}</strong>
                        <span>
                          <TaskMemberStatusText status={member.status} />
                        </span>
                      </span>
                      <span className="task-finish-actions">
                        {actions(member)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            <span className="task-dialog-label-row">{s.finishTaskThen}</span>
            <label className="task-finish-option">
              <Checkbox
                checked={remove && removable}
                disabled={!removable}
                onCheckedChange={setRemove}
              />
              <span>
                {s.finishTaskRemove}
                <small>
                  {removable
                    ? s.finishTaskRemoveHint
                    : detached.length > 0
                      ? s.finishTaskRemoveDetached(
                          detached.map(({ status }) => name(status)).join(", "),
                        )
                      : s.finishTaskRemoveKept}
                </small>
              </span>
            </label>
            <label className="task-finish-option">
              <Checkbox
                checked={deleteBranches && remove && branchesDeletable}
                disabled={!remove || !branchesDeletable}
                onCheckedChange={setDeleteBranches}
              />
              <span>
                {s.finishTaskDeleteBranches}
                {branchesDeletable ? null : (
                  <small>{s.finishTaskDeleteBranchesHint}</small>
                )}
              </span>
            </label>
          </div>
        )}
        <footer>
          {run ? (
            <>
              <Button
                variant={run.outcome === "failed" ? "secondary" : "primary"}
                disabled={running}
                startIcon={
                  running ? (
                    <LoaderCircle className="app-loading-spinner" />
                  ) : undefined
                }
                onClick={onClose}
              >
                {s.dismiss}
              </Button>
              {run.outcome === "failed" && agent ? (
                <Button variant="primary" onClick={() => void askResolve()}>
                  {s.finishTaskAskResolve}
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <span className="task-dialog-summary">
                {loaded ? summary : null}
              </span>
              <Button onClick={onClose}>{s.cancel}</Button>
              <Button
                variant="primary"
                disabled={!ready}
                onClick={() => void start()}
              >
                {s.finishTask}
              </Button>
            </>
          )}
        </footer>
      </DialogSurface>
    </DialogOverlay>
  );
}
