import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  LoaderCircle,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import {
  compareByName,
  agentLaunchPresets,
  ompConversationExecutable,
  type AgentProject,
  type AgentSession,
} from "../../domain/agentSessions";
import {
  automationHistoryStale,
  automationRecentRuns,
  automationRunState,
  automationUnread,
  nextAutomationRun,
  type AgentAutomation,
  type AgentAutomationInput,
  type AgentAutomationRun,
} from "../../domain/automations";
import { formatShortDateTime } from "../../domain/dateTime";
import { deriveNoteTitle } from "../../domain/notes";
import { useBackendErrorFormatter } from "../../hooks/useBackendErrorFormatter";
import type { AgentAutomationsState } from "../../hooks/useAgentAutomations";
import { useI18n } from "../../i18n";
import { notifyError } from "../../notifications";
import { AgentProjectIcon } from "../agents/AgentProjectIcon";
import { AgentProviderIcon } from "../agents/AgentProviderIcon";
import "../agents/AgentConversationTranscript.css";
import { MarkdownContent } from "../MarkdownContent";
import { Button } from "../ui/Button";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { CountBadge } from "../ui/CountBadge";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { TimeSelect } from "../ui/TimeSelect";
import { AutomationPromptField } from "./AutomationPromptField";
import "./AutomationsBoard.css";

const everyDay = [1, 2, 3, 4, 5, 6, 7];
const workdays = [1, 2, 3, 4, 5];
const HISTORY_SHOWN = 7;
// Pi, OMP, Codex, Claude Code: the CLIs a scheduled run can start with a first message.
const presets = agentLaunchPresets.filter(
  (preset) => preset.executable !== ompConversationExecutable,
);

type AutomationsBoardProps = {
  automationState: AgentAutomationsState;
  /** The board is the workspace's shown view; it stays mounted, hidden, otherwise. */
  visible: boolean;
  projects: AgentProject[];
  sessions: AgentSession[];
  /** Projects without automatic SSH access, dormant ones included. */
  disconnectedProjectIds: readonly string[];
  /** Explicitly disconnected: nothing reaches their server until reconnected. */
  blockedProjectIds: readonly string[];
  /** Creates the run's session, a favorite kept without a tab when closed; null on failure. */
  onCreateSession: (
    projectId: string,
    executable: string,
    name: string,
  ) => Promise<string | null>;
  onDeleteSession: (sessionId: string) => Promise<void>;
  /** Renames the automation's session; false when the workspace refused it. */
  onRenameSession: (sessionId: string, name: string) => Promise<boolean>;
  /** Resolves true when the session is shown and its project may launch. */
  onOpenSession: (sessionId: string) => Promise<boolean>;
  onConnectProject: (projectId: string) => void;
  connectingProjectId?: string;
  /** Opens the project form with SSH preselected. */
  onAddSshProject: () => void;
  /** Saving reaches a dormant server, which the workspace then shows connected. */
  onServerReached: () => void;
  /** The deleted automation no longer keeps its session closed. */
  onAutomationDeleted: (sessionId: string) => void;
};

type Draft = Omit<AgentAutomationInput, "sessionId" | "timeZone"> & {
  name: string;
  projectId: string;
  executable: string;
};

type Selection = { kind: "new" } | { kind: "edit"; sessionId: string } | null;

/** A saved schedule keeps its zone until its days or time change: a pause elsewhere must not move it. */
const scheduleTimeZone = (
  saved: AgentAutomationInput | undefined,
  draft: Pick<Draft, "weekdays" | "time">,
) =>
  saved &&
  saved.time === draft.time &&
  saved.weekdays.join() === draft.weekdays.join()
    ? saved.timeZone
    : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const sessionName = (session: AgentSession | undefined) =>
  session?.customName ?? session?.name ?? "";

// A visible but inactive window is not being read either: the user works elsewhere.
const onAttentionChange = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
  };
};
const windowAttended = () => !document.hidden && document.hasFocus();

export function AutomationsBoard({
  automationState,
  visible,
  projects,
  sessions,
  disconnectedProjectIds,
  blockedProjectIds,
  onCreateSession,
  onDeleteSession,
  onRenameSession,
  onOpenSession,
  onConnectProject,
  connectingProjectId,
  onAddSshProject,
  onServerReached,
  onAutomationDeleted,
}: AutomationsBoardProps) {
  const { t, locale } = useI18n();
  const sshProjects = projects
    .filter((project) => project.environment.kind === "ssh")
    .sort(compareByName);
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const { automations, loaded, save, remove, run, markSeen } = automationState;
  // A report counts as read only once someone can see it.
  const reading =
    useSyncExternalStore(onAttentionChange, windowAttended) && visible;
  const rows = automations.flatMap((automation) => {
    const session = sessionById.get(automation.sessionId);
    const project = session && projectById.get(session.projectId);
    return session && project ? [{ automation, session, project }] : [];
  });
  const [selection, setSelection] = useState<Selection>(null);
  const selected =
    selection?.kind === "edit"
      ? rows.find((row) => row.session.id === selection.sessionId)
      : undefined;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const now = new Date();
  // 1 January 2024 is a Monday.
  const weekdayLabel = (weekday: number, width: "long" | "short") =>
    new Intl.DateTimeFormat(locale, { weekday: width }).format(
      new Date(2024, 0, weekday),
    );
  const scheduleLabel = ({ weekdays, time }: AgentAutomationInput) => {
    const days = weekdays.join();
    const label =
      days === everyDay.join()
        ? t("automations.days.every")
        : days === workdays.join()
          ? t("automations.days.weekdays")
          : weekdays.map((day) => weekdayLabel(day, "short")).join(", ");
    return `${label} · ${time}`;
  };
  const dateLabel = (date: Date) =>
    formatShortDateTime(date.toISOString(), locale);
  const runLabel = (run: AgentAutomationRun | null, stale = false) => {
    const state = automationRunState(run);
    const date = run ? dateLabel(new Date(run.at * 1000)) : "";
    const reason = t(`automations.skip.${run?.reason ?? "unknown"}`);
    return {
      state,
      label: t(`automations.run.${stale ? "stale" : state}`, { date, reason }),
    };
  };

  return (
    <section aria-label={t("automations.title")} className="automations-board">
      <header className="board-header">
        <div className="board-header-title">
          <CalendarClock size={15} aria-hidden="true" />
          <h1>{t("automations.title")}</h1>
          {rows.length > 0 ? <CountBadge count={rows.length} /> : null}
        </div>
        <div className="automations-actions">
          <Button
            size="small"
            variant="primary"
            startIcon={<Plus />}
            disabled={sshProjects.length === 0}
            title={
              sshProjects.length === 0
                ? t("automations.noSshProject")
                : undefined
            }
            onClick={() => setSelection({ kind: "new" })}
          >
            {t("automations.new")}
          </Button>
        </div>
      </header>
      <div className="automations-body">
        {loaded && rows.length === 0 && selection?.kind !== "new" ? (
          <EmptyState
            fill
            actions={
              sshProjects.length > 0 ? (
                <Button
                  variant="primary"
                  startIcon={<Plus />}
                  onClick={() => setSelection({ kind: "new" })}
                >
                  {t("automations.new")}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  startIcon={<Plus />}
                  onClick={onAddSshProject}
                >
                  {t("automations.addSshProject")}
                </Button>
              )
            }
            icon={<CalendarClock />}
            title={t("automations.emptyTitle")}
            description={
              sshProjects.length === 0
                ? t("automations.noSshProject")
                : t("automations.emptyBody")
            }
          />
        ) : (
          <div className="automations-list">
            <div className="automations-row is-head" aria-hidden="true">
              <span>{t("automations.column.name")}</span>
              <span className="automations-column-project">
                {t("automations.column.project")}
              </span>
              <span className="automations-column-schedule">
                {t("automations.column.schedule")}
              </span>
              <span className="automations-column-next">
                {t("automations.column.next")}
              </span>
              <span>{t("automations.column.last")}</span>
            </div>
            <ul aria-label={t("automations.title")}>
              {rows.map(({ automation, session, project }) => {
                const disconnected = disconnectedProjectIds.includes(
                  project.id,
                );
                const connecting = connectingProjectId === project.id;
                const next = nextAutomationRun(automation, now);
                const stale =
                  disconnected && automationHistoryStale(automation, now);
                const last = runLabel(automation.lastRun, stale);
                const unread = automationUnread(automation);
                const hasHistory = !!automation.lastRun;
                const expanded = expandedId === session.id && hasHistory;
                const toggleLabel = t(
                  expanded
                    ? "automations.hideHistory"
                    : "automations.showHistory",
                  { name: sessionName(session) },
                );
                return (
                  <li key={session.id}>
                    <div className="automations-entry">
                      <button
                        type="button"
                        className={`automations-row${automation.enabled ? "" : " is-paused"}`}
                        aria-current={
                          selected?.session.id === session.id
                            ? "true"
                            : undefined
                        }
                        onClick={() => {
                          setSelection({ kind: "edit", sessionId: session.id });
                          setExpandedId(session.id);
                        }}
                      >
                        <span className="automations-name">
                          {unread ? (
                            <span
                              className="agent-status-dot is-unread"
                              role="img"
                              aria-label={t("automations.unread")}
                            />
                          ) : null}
                          <AgentProviderIcon
                            executable={session.executable}
                            size={14}
                          />
                          <span className="automations-ellipsis">
                            {sessionName(session)}
                          </span>
                          {automation.enabled ? null : (
                            <span className="automations-paused">
                              {t("automations.paused")}
                            </span>
                          )}
                        </span>
                        <span className="automations-where automations-column-project">
                          <AgentProjectIcon project={project} size={13} />
                          <span className="automations-ellipsis">
                            {project.name}
                          </span>
                        </span>
                        <span className="automations-column-schedule">
                          {scheduleLabel(automation)}
                        </span>
                        <span className="automations-column-next automations-muted">
                          {next ? dateLabel(next) : "—"}
                        </span>
                        <span
                          className={`automations-last is-${disconnected ? "disconnected" : last.state}`}
                          title={automation.lastRun ? last.label : undefined}
                        >
                          {disconnected && !automation.lastRun
                            ? t("automations.notConnected")
                            : last.label}
                        </span>
                      </button>
                      {hasHistory ? (
                        <IconButton
                          size="small"
                          className="automations-report-toggle"
                          aria-expanded={expanded}
                          aria-label={toggleLabel}
                          title={toggleLabel}
                          onClick={() =>
                            setExpandedId(expanded ? null : session.id)
                          }
                        >
                          {expanded ? <ChevronDown /> : <ChevronRight />}
                        </IconButton>
                      ) : null}
                      {disconnected ? (
                        // Keeps its label and size while connecting: a second click must not reach the row below.
                        <button
                          type="button"
                          className="automations-connect"
                          aria-busy={connecting || undefined}
                          disabled={!!connectingProjectId}
                          onClick={() => onConnectProject(project.id)}
                        >
                          {connecting ? (
                            <LoaderCircle
                              className="app-loading-spinner"
                              size={13}
                              aria-hidden="true"
                            />
                          ) : null}
                          {t("automations.connect")}
                        </button>
                      ) : null}
                    </div>
                    {expanded ? (
                      <AutomationHistory
                        automation={automation}
                        stale={stale}
                        reading={reading}
                        markSeen={markSeen}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {selection?.kind === "new" || selected ? (
          <AutomationDetail
            key={selected?.session.id ?? "new"}
            automation={selected?.automation}
            session={selected?.session}
            project={selected?.project}
            projectBlocked={
              !!selected && blockedProjectIds.includes(selected.project.id)
            }
            sshProjects={sshProjects.filter(
              (project) => !blockedProjectIds.includes(project.id),
            )}
            disconnectedProjectIds={disconnectedProjectIds}
            onConnectProject={onConnectProject}
            connectingProjectId={connectingProjectId}
            scheduleNext={(automation) => {
              const next = nextAutomationRun(automation, now);
              if (next) return dateLabel(next);
              return automation.enabled ? "—" : t("automations.paused");
            }}
            weekdayLabel={weekdayLabel}
            onClose={() => setSelection(null)}
            onSave={async (draft) => {
              const input = {
                prompt: draft.prompt,
                weekdays: draft.weekdays,
                time: draft.time,
                enabled: draft.enabled,
                timeZone: scheduleTimeZone(selected?.automation, draft),
              };
              if (selected) {
                const name = draft.name.trim();
                if (
                  name !== sessionName(selected.session) &&
                  !(await onRenameSession(selected.session.id, name))
                )
                  return;
                // shortcut: a rename alone stays local, so the server's unit description and run label keep
                // the old name until the schedule or prompt is next saved; resave there if those names matter.
                const saved = selected.automation;
                if (
                  input.prompt !== saved.prompt ||
                  input.weekdays.join() !== saved.weekdays.join() ||
                  input.time !== saved.time ||
                  input.enabled !== saved.enabled
                ) {
                  await save({ ...input, sessionId: selected.session.id });
                  onServerReached();
                }
                return;
              }
              const sessionId = await onCreateSession(
                draft.projectId,
                draft.executable,
                draft.name.trim(),
              );
              if (!sessionId) return;
              try {
                await save({ ...input, sessionId });
              } catch (reason) {
                await onDeleteSession(sessionId);
                throw reason;
              }
              onServerReached();
              // The user may have opened another automation while this one installed.
              // shortcut: a second creation form opened meanwhile is also `new`, so it is replaced; key the
              // form per creation if users start two creations back to back.
              setSelection((current) =>
                current?.kind === "new" ? { kind: "edit", sessionId } : current,
              );
            }}
            onOpenSession={async () => {
              if (!selected) return;
              const { automation, session } = selected;
              if (
                (await onOpenSession(session.id)) &&
                automationUnread(automation)
              )
                void markSeen(session.id).catch(() => undefined);
            }}
            onRun={async () => {
              if (!selected) return;
              await run(selected.session.id);
              onServerReached();
            }}
            onDelete={async (forgetLocally) => {
              if (!selected) return;
              await remove(selected.session.id, forgetLocally);
              onAutomationDeleted(selected.session.id);
              setSelection(null);
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

function AutomationHistory({
  automation,
  stale,
  reading,
  markSeen,
}: {
  automation: AgentAutomation;
  /** Its server is not read and may hold newer runs. */
  stale: boolean;
  /** Shown on screen: a report arriving behind the user waits for their return. */
  reading: boolean;
  markSeen: AgentAutomationsState["markSeen"];
}) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const runs = all
    ? automation.runs
    : automationRecentRuns(automation, HISTORY_SHOWN);
  const unread = automation.lastRun?.summary && automationUnread(automation);
  useEffect(() => {
    if (reading && unread)
      void markSeen(automation.sessionId).catch(() => undefined);
  }, [reading, unread, automation.sessionId, automation.lastRun?.at, markSeen]);

  return (
    <div className="automations-history">
      {stale ? (
        <p className="automations-stale">{t("automations.historyStale")}</p>
      ) : null}
      <ol aria-label={t("automations.historyTitle")}>
        {runs.map((run, index) => (
          <HistoryRun
            key={run.reportId ?? `${run.at}-${index}`}
            run={run}
            latest={index === 0}
          />
        ))}
      </ol>
      {automation.runs.length > HISTORY_SHOWN ? (
        <Button size="small" aria-expanded={all} onClick={() => setAll(!all)}>
          {all
            ? t("automations.recentRuns", { count: HISTORY_SHOWN })
            : t("automations.allRuns", { count: automation.runs.length })}
        </Button>
      ) : null}
    </div>
  );
}

function HistoryRun({
  run,
  latest,
}: {
  run: AgentAutomationRun;
  latest: boolean;
}) {
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? latest;
  const Icon = !run.summary ? Clock : open ? ChevronDown : ChevronRight;
  const state = automationRunState(run);
  const timestamp = new Date(run.at * 1000).toISOString();
  const line = (
    <>
      <Icon size={14} aria-hidden="true" />
      <time dateTime={timestamp}>{formatShortDateTime(timestamp, locale)}</time>
      <span className={`automations-last is-${state}`}>
        {t(`automations.history.${state}`, {
          reason: t(`automations.skip.${run.reason ?? "unknown"}`),
        })}
      </span>
      {run.summary && !open ? (
        <span className="automations-preview automations-ellipsis">
          {deriveNoteTitle(run.summary.slice(0, 256), "")}
        </span>
      ) : null}
      <span className="automations-trigger">
        {t(`automations.trigger.${run.trigger}`)}
      </span>
    </>
  );

  return (
    <li>
      {run.summary ? (
        <button
          type="button"
          className="automations-history-line"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
        >
          {line}
        </button>
      ) : (
        <div className="automations-history-line">{line}</div>
      )}
      {open && run.summary ? (
        <MarkdownContent
          className="agent-conversation-prose automations-report"
          content={run.summary}
        />
      ) : null}
    </li>
  );
}

type AutomationDetailProps = {
  automation?: AgentAutomation;
  session?: AgentSession;
  project?: AgentProject;
  projectBlocked: boolean;
  sshProjects: AgentProject[];
  /** Their server is not reached to list skills until connected. */
  disconnectedProjectIds: readonly string[];
  onConnectProject: (projectId: string) => void;
  connectingProjectId?: string;
  scheduleNext: (automation: AgentAutomationInput) => string;
  weekdayLabel: (weekday: number, width: "long" | "short") => string;
  onClose: () => void;
  onSave: (draft: Draft) => Promise<void>;
  onOpenSession: () => void;
  onRun: () => Promise<void>;
  onDelete: (forgetLocally: boolean) => Promise<void>;
};

function AutomationDetail({
  automation,
  session,
  project,
  projectBlocked,
  sshProjects,
  disconnectedProjectIds,
  onConnectProject,
  connectingProjectId,
  scheduleNext,
  weekdayLabel,
  onClose,
  onSave,
  onOpenSession,
  onRun,
  onDelete,
}: AutomationDetailProps) {
  const { t } = useI18n();
  const formatError = useBackendErrorFormatter();
  const id = useId();
  const initial: Draft = {
    name: sessionName(session),
    projectId: project?.id ?? sshProjects[0]?.id ?? "",
    executable: session?.executable ?? "claude",
    prompt: automation?.prompt ?? "",
    weekdays: automation?.weekdays ?? workdays,
    time: automation?.time ?? "08:00",
    enabled: automation?.enabled ?? true,
  };
  // shortcut: a name saved from this panel stays the draft's, so a later rename elsewhere is undone by
  // the next save here; reset the name to null once its save is confirmed if that sequence shows up.
  // null name follows the session's, which a rename elsewhere may change while the panel stays mounted.
  const [edits, setEdits] = useState<
    Omit<Draft, "name"> & { name: string | null }
  >({ ...initial, name: null });
  const draft: Draft = { ...edits, name: edits.name ?? initial.name };
  const [pending, setPending] = useState<"save" | "run" | "delete" | null>(
    null,
  );
  const removal = projectBlocked ? "forget" : "delete";
  const [confirmation, setConfirmation] = useState<typeof removal | null>(null);
  if (confirmation && confirmation !== removal) setConfirmation(null);
  const removalLabel = t(`automations.${removal}`);
  const editing = !!automation;
  const changed = JSON.stringify(draft) !== JSON.stringify(initial);
  const valid =
    draft.prompt.trim() !== "" &&
    draft.weekdays.length > 0 &&
    /^\d{2}:\d{2}$/.test(draft.time) &&
    draft.name.trim() !== "" &&
    (editing || draft.projectId !== "");
  const update = (changes: Partial<Draft>) =>
    setEdits((current) => ({ ...current, ...changes }));
  const perform = async (
    action: "save" | "run" | "delete",
    work: () => Promise<void>,
  ) => {
    setPending(action);
    try {
      await work();
    } catch (reason) {
      notifyError(formatError(reason));
    } finally {
      setPending(null);
    }
  };
  const busy = pending !== null;
  const connected =
    draft.projectId !== "" && !disconnectedProjectIds.includes(draft.projectId);
  const connecting = connectingProjectId === draft.projectId;
  const connectButton = (
    <Button
      size="small"
      disabled={busy || !!connectingProjectId}
      aria-busy={connecting || undefined}
      startIcon={
        connecting ? (
          <LoaderCircle className="app-loading-spinner" />
        ) : undefined
      }
      onClick={() => onConnectProject(draft.projectId)}
    >
      {t("automations.connect")}
    </Button>
  );

  return (
    <aside className="automations-detail" aria-labelledby={`${id}-title`}>
      <form
        className="automations-detail-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && valid && (changed || !editing))
            void perform("save", () => onSave(draft));
        }}
      >
        <div className="automations-detail-head">
          <h2 id={`${id}-title`}>
            {editing ? initial.name : t("automations.new")}
          </h2>
          {editing ? (
            // Applies at once, from the saved schedule: pausing never saves pending edits.
            <span className="automations-active">
              <span id={`${id}-active`}>{t("automations.field.active")}</span>
              <Switch
                aria-labelledby={`${id}-active`}
                checked={initial.enabled}
                disabled={busy}
                onCheckedChange={(enabled) =>
                  void perform("save", async () => {
                    await onSave({ ...initial, enabled });
                    update({ enabled });
                  })
                }
              />
            </span>
          ) : null}
          <IconButton
            size="small"
            aria-label={t("automations.close")}
            title={t("automations.close")}
            onClick={onClose}
          >
            <X />
          </IconButton>
        </div>
        <fieldset disabled={busy}>
          <label className="automations-section">
            <span className="automations-label">
              {t("automations.field.name")}
            </span>
            <Input
              size="small"
              value={draft.name}
              maxLength={120}
              onChange={(event) => update({ name: event.target.value })}
            />
          </label>
          {editing ? (
            <>
              <div className="automations-section">
                <p className="automations-label">
                  {t("automations.field.project")}
                </p>
                <div className="automations-property">
                  <AgentProjectIcon project={project} size={13} />
                  <span className="automations-ellipsis">{project?.name}</span>
                </div>
              </div>
              <div className="automations-section">
                <p className="automations-label">
                  {t("automations.field.agent")}
                </p>
                <div className="automations-property">
                  <AgentProviderIcon executable={draft.executable} size={14} />
                  {presets.find(
                    (preset) => preset.executable === draft.executable,
                  )?.name ?? draft.executable}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="automations-section">
                <span className="automations-label" id={`${id}-project`}>
                  {t("automations.field.project")}
                </span>
                <Select
                  size="small"
                  aria-labelledby={`${id}-project`}
                  value={draft.projectId}
                  options={sshProjects.map((item) => ({
                    value: item.id,
                    label: item.name,
                    description: item.environment.ssh?.host,
                    icon: <AgentProjectIcon project={item} size={14} />,
                  }))}
                  startIcon={
                    <AgentProjectIcon
                      project={sshProjects.find(
                        (item) => item.id === draft.projectId,
                      )}
                      size={14}
                    />
                  }
                  onValueChange={(projectId) => update({ projectId })}
                />
              </div>
              <div className="automations-section">
                <span className="automations-label" id={`${id}-agent`}>
                  {t("automations.field.agent")}
                </span>
                <Select
                  size="small"
                  aria-labelledby={`${id}-agent`}
                  value={draft.executable}
                  options={presets.map((preset) => ({
                    value: preset.executable,
                    label: preset.name,
                    icon: (
                      <AgentProviderIcon
                        executable={preset.executable}
                        size={14}
                      />
                    ),
                  }))}
                  onValueChange={(executable) => update({ executable })}
                />
              </div>
            </>
          )}
          <div className="automations-section">
            <span className="automations-label" id={`${id}-prompt`}>
              {t("automations.field.prompt")}
            </span>
            <AutomationPromptField
              value={draft.prompt}
              onChange={(prompt) => update({ prompt })}
              executable={draft.executable}
              projectId={connected ? draft.projectId : null}
              labelId={`${id}-prompt`}
              hintId={`${id}-prompt-hint`}
            />
            <span className="automations-hint" id={`${id}-prompt-hint`}>
              {t("automations.field.promptHint")}
            </span>
            {draft.projectId && !connected ? (
              <div className="automations-skills-connect">
                <span className="automations-hint">
                  {t("automations.skillsConnect")}
                </span>
                {connectButton}
              </div>
            ) : null}
          </div>
          <div className="automations-section">
            <span className="automations-label" id={`${id}-schedule`}>
              {t("automations.field.schedule")}
            </span>
            <div className="automations-time-row">
              <div
                role="group"
                aria-labelledby={`${id}-schedule`}
                className="automations-days"
              >
                {everyDay.map((day) => {
                  const selected = draft.weekdays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      className="automations-day"
                      aria-pressed={selected}
                      aria-label={weekdayLabel(day, "long")}
                      onClick={() =>
                        update({
                          weekdays: selected
                            ? draft.weekdays.filter((other) => other !== day)
                            : [...draft.weekdays, day].sort((a, b) => a - b),
                        })
                      }
                    >
                      {weekdayLabel(day, "short")}
                    </button>
                  );
                })}
              </div>
              <Button
                size="small"
                onClick={() => update({ weekdays: everyDay })}
              >
                {t("automations.days.every")}
              </Button>
              <Button
                size="small"
                onClick={() => update({ weekdays: workdays })}
              >
                {t("automations.days.weekdays")}
              </Button>
            </div>
            <div className="automations-time-row">
              <TimeSelect
                value={draft.time}
                hourLabel={t("automations.field.time")}
                minuteLabel={t("automations.field.minutes")}
                onChange={(time) => update({ time })}
              />
              <span className="automations-hint">
                {t("automations.field.timeZone", {
                  zone: scheduleTimeZone(automation, draft),
                })}
              </span>
            </div>
          </div>
          {editing ? null : (
            <div className="automations-switch-row">
              <span id={`${id}-active`}>{t("automations.field.active")}</span>
              <Switch
                aria-labelledby={`${id}-active`}
                checked={draft.enabled}
                onCheckedChange={(enabled) => update({ enabled })}
              />
            </div>
          )}
          <p className="automations-hint">{t("automations.serverHint")}</p>
          <div className="automations-form-actions">
            {editing ? (
              changed ? (
                <Button
                  size="small"
                  onClick={() => setEdits({ ...initial, name: null })}
                >
                  {t("automations.cancel")}
                </Button>
              ) : null
            ) : (
              <Button size="small" onClick={onClose}>
                {t("automations.cancel")}
              </Button>
            )}
            <Button
              size="small"
              type="submit"
              variant="primary"
              disabled={!valid || (editing && !changed)}
              aria-busy={pending === "save" || undefined}
            >
              {editing ? t("automations.save") : t("automations.create")}
            </Button>
          </div>
        </fieldset>
      </form>
      {automation ? (
        <>
          <div className="automations-section">
            <p className="automations-label">{t("automations.runs")}</p>
            <dl className="automations-runs">
              <dt>{t("automations.nextRun")}</dt>
              <dd>{scheduleNext(automation)}</dd>
            </dl>
          </div>
          <div className="automations-run-actions">
            <Button
              size="small"
              variant="primary"
              startIcon={<ExternalLink />}
              disabled={busy}
              onClick={onOpenSession}
            >
              {t("automations.openSession")}
            </Button>
            <Button
              size="small"
              startIcon={<Play />}
              disabled={busy}
              aria-busy={pending === "run" || undefined}
              onClick={() => void perform("run", onRun)}
            >
              {t("automations.runNow")}
            </Button>
          </div>
          <div className="automations-danger automations-section">
            {projectBlocked ? (
              <span className="automations-hint">
                {t("automations.reconnectToDelete")}
              </span>
            ) : null}
            <div className="automations-run-actions">
              {projectBlocked ? connectButton : null}
              <Button
                size="small"
                className="automations-delete"
                startIcon={<Trash2 />}
                disabled={busy}
                onClick={() => setConfirmation(removal)}
              >
                {removalLabel}
              </Button>
            </div>
          </div>
        </>
      ) : null}
      {confirmation ? (
        <ConfirmationDialog
          title={t(`automations.${confirmation}Title`, { name: initial.name })}
          description={t(`automations.${confirmation}Description`)}
          cancelLabel={t("automations.cancel")}
          closeLabel={t("automations.close")}
          confirmLabel={removalLabel}
          confirmDisabled={busy}
          cancelDisabled={busy}
          confirmPending={pending === "delete"}
          onCancel={() => setConfirmation(null)}
          onConfirm={() =>
            void perform("delete", () => onDelete(confirmation === "forget"))
          }
        />
      ) : null}
    </aside>
  );
}
