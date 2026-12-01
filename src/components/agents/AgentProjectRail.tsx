import { ContextMenu } from "@base-ui/react/context-menu";
import {
  ChevronRight,
  Folder,
  FolderPlus,
  Folders,
  GitBranch,
  GitMerge,
  Inbox,
  LayoutGrid,
  LoaderCircle,
  Palette,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import {
  Fragment,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  agentProjectNameFromPath,
  agentEnvironmentLabel,
  agentProviderLabel,
  agentProviderOf,
  groupCollapseKey,
  sessionLaunchBlocked,
  type agentPresets,
  type AgentProject,
  type AgentProjectAppearance,
  type AgentProjectWorktree,
  type AgentProjectWorktreeGroup,
  type AgentSession,
  type AgentSessionStatus,
  type AgentWorkspace,
} from "../../domain/agentSessions";
import type { AgentSessionAttention } from "../../domain/agentAttention";
import { agentPrioritySections } from "../../domain/agentWorkspaceView";
import { NavItem } from "../SidebarNav";
import { IconButton } from "../ui/IconButton";
import { MenuItem } from "../ui/Menu";
import type { AgentProjectGroup } from "./AgentForms";
import {
  agentRailLayout,
  AgentProjectList,
  type AgentProjectGroupRenderProps,
  type AgentProjectRenderProps,
} from "./AgentProjectList";
import { AgentProjectIcon } from "./AgentProjectIcon";
import { AgentProjectAppearancePopover } from "./AgentProjectAppearancePopover";
import { AgentProviderIcon } from "./AgentProviderIcon";
import {
  NewProjectMenu,
  NewSessionMenu,
  ProjectViewControls,
  RowContextMenu,
} from "./AgentWorkspaceMenus";
import type { Confirmation } from "./agentConfirmation";
import { useAgentStrings } from "./agentStrings";
import { useGitStrings } from "./gitStrings";
import {
  readHiddenRailDetails,
  readNewestSessionsFirst,
  readPriorityView,
  writeHiddenRailDetails,
  writeNewestSessionsFirst,
  writePriorityView,
} from "./agentWorkspaceStorage";

type AgentProjectRailForm = (
  | { kind: "project"; project?: AgentProject }
  | { kind: "clone" }
  | { kind: "group"; group?: AgentProjectGroup }
) & { fromMenu?: boolean };

type AgentProjectRailProps = {
  hidden: boolean;
  /** Rendered in the app sidebar rather than inside the workspace. */
  embedded: boolean;
  closing: boolean;
  serviceOperating: boolean;
  savingFavorite: boolean;
  movingProject: boolean;
  workspace: AgentWorkspace;
  /** Rail entries after the "only with agents" filter. */
  projects: AgentProject[];
  groups: AgentProjectGroup[];
  /** Every manual group, offered as move targets. */
  projectGroups: AgentProjectGroup[];
  worktreeGroups: AgentProjectWorktreeGroup[];
  orderedProjects: AgentProject[];
  railProjects: AgentProject[];
  sectionOrder: string[];
  hiddenProjectCount: number;
  visibleSessions: AgentSession[];
  /** Session shown in the terminal surface, if the rail should mark it. */
  activeSessionId: string | undefined;
  selectedProjectId: string | undefined;
  branches: Record<string, string | null>;
  branchError: string | null;
  collapsed: ReadonlySet<string>;
  onlyWithAgents: boolean;
  quickWorktreeLoadingProjectId: string | null;
  startingSessionId: string | null;
  statusOf: (id: string) => AgentSessionStatus | undefined;
  isWorking: (id: string) => boolean;
  attentionOf: (id: string) => AgentSessionAttention | null;
  statusLabel: (id: string) => string;
  sessionName: (session: AgentSession) => string;
  hasLoaded: boolean;
  loading: boolean;
  refreshing: boolean;
  disabled: boolean;
  navigationDisabled: boolean;
  reorderDisabled: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  addProjectRef: RefObject<HTMLButtonElement | null>;
  onCollapsedChange: Dispatch<SetStateAction<Set<string>>>;
  onOnlyWithAgentsChange: (value: boolean) => void;
  onSelectProject: (project: AgentProject) => Promise<boolean>;
  onSelectSession: (session: AgentSession) => void;
  onCloseSession: (session: AgentSession) => void;
  pinnedSessionIds: ReadonlySet<string>;
  onOpenForm: (form: AgentProjectRailForm) => void;
  onClone: () => void;
  onAsk: (confirmation: Confirmation) => void;
  /** Menu move: restores focus to the moved row. */
  onMoveProjectToGroup: (projectId: string, groupId: string | null) => void;
  onDropProjectInGroup: (projectId: string, groupId: string | null) => void;
  onOpenExternalWorktree: (
    repositoryProjectId: string,
    worktree: AgentProjectWorktree,
    transferNavigationFocus?: boolean,
  ) => Promise<void>;
  onRequestQuickWorktree: (project: AgentProject) => Promise<void>;
  onCreateSession: (
    project: AgentProject,
    preset: (typeof agentPresets)[number],
  ) => Promise<void>;
  onOpenGroupOverview: (group: AgentProjectGroup) => Promise<void>;
  onCreateGroupSession: (
    group: AgentProjectGroup,
    preset: (typeof agentPresets)[number],
  ) => Promise<void>;
  onReorderProjects: (projectIds: string[]) => void;
  onSectionOrderChange: (sectionIds: string[]) => void;
  onDeleteGroup: (group: AgentProjectGroup) => void;
  onSaveProjectAppearance: (
    projectId: string,
    change: AgentProjectAppearance,
  ) => Promise<boolean>;
  onSaveGroupAppearance: (
    groupId: string,
    change: AgentProjectAppearance,
  ) => Promise<boolean>;
  sessionActions: (session: AgentSession) => ReactNode;
};

export function AgentProjectRail({
  hidden,
  embedded,
  closing,
  serviceOperating,
  savingFavorite,
  movingProject,
  workspace,
  projects,
  groups,
  projectGroups,
  worktreeGroups,
  orderedProjects,
  railProjects,
  sectionOrder,
  hiddenProjectCount,
  visibleSessions: allVisibleSessions,
  activeSessionId,
  selectedProjectId: railSelectedProjectId,
  branches,
  branchError,
  collapsed,
  onlyWithAgents,
  quickWorktreeLoadingProjectId,
  startingSessionId,
  statusOf,
  isWorking,
  attentionOf,
  statusLabel,
  sessionName,
  hasLoaded,
  loading,
  refreshing,
  disabled,
  navigationDisabled,
  reorderDisabled,
  returnFocusRef,
  addProjectRef,
  onCollapsedChange: setCollapsed,
  onOnlyWithAgentsChange,
  onSelectProject: selectProject,
  onSelectSession: selectSession,
  onCloseSession: closeSession,
  pinnedSessionIds,
  onOpenForm: openForm,
  onClone,
  onAsk: ask,
  onMoveProjectToGroup: moveProjectToGroup,
  onDropProjectInGroup,
  onOpenExternalWorktree: openExternalWorktree,
  onRequestQuickWorktree: requestQuickWorktree,
  onCreateSession: createSession,
  onOpenGroupOverview: openGroupOverview,
  onCreateGroupSession: createGroupSession,
  onReorderProjects,
  onSectionOrderChange,
  onDeleteGroup,
  onSaveProjectAppearance,
  onSaveGroupAppearance,
  sessionActions,
}: AgentProjectRailProps) {
  const s = useAgentStrings();
  const gitStrings = useGitStrings();
  const sessionTriggers = useRef(
    new Map<string, { current: HTMLButtonElement | null }>(),
  );
  const sessionTrigger = (id: string) => {
    let trigger = sessionTriggers.current.get(id);
    if (!trigger) {
      trigger = { current: null };
      sessionTriggers.current.set(id, trigger);
    }
    return trigger;
  };
  const [appearanceTarget, setAppearanceTarget] = useState<{
    kind: "project" | "group";
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [priorityView, setPriorityView] = useState(readPriorityView);
  const [hiddenDetails, setHiddenDetails] = useState(readHiddenRailDetails);
  const [newestFirst, setNewestFirst] = useState(readNewestSessionsFirst);
  const visibleSessions = hiddenDetails.has("terminals")
    ? allVisibleSessions.filter(
        (session) => agentProviderOf(session.executable) !== null,
      )
    : allVisibleSessions;
  const busy = (id: string) => startingSessionId === id || isWorking(id);
  const railLayout = agentRailLayout({
    projects,
    groups,
    worktreeGroups,
    sectionOrder,
  });
  // Tree display order: overview, then each repository followed by its worktrees.
  // shortcut: when the main checkout is gone and a later worktree represents the group, its sessions rank before earlier worktrees; rank by worktree rows only if that setup shows up.
  const railRank = new Map<string, number>();
  for (const section of railLayout.railSections)
    for (const id of [
      ...(section.group?.groupProjectId ? [section.group.groupProjectId] : []),
      ...section.projects.flatMap((project) => [
        project.id,
        ...(railLayout.worktreeGroupByProjectId
          .get(project.id)
          ?.worktrees.flatMap((worktree) => worktree.projectIds) ?? []),
      ]),
    ])
      if (!railRank.has(id)) railRank.set(id, railRank.size);
  const isLive = (id: string) => busy(id) || statusOf(id)?.state === "running";
  const priority = agentPrioritySections(
    [...visibleSessions].sort((a, b) =>
      newestFirst
        ? Date.parse(b.createdAt) - Date.parse(a.createdAt)
        : (railRank.get(a.projectId) ?? railRank.size) -
          (railRank.get(b.projectId) ?? railRank.size),
    ),
    attentionOf,
    busy,
    isLive,
  );
  const appearanceItem =
    appearanceTarget?.kind === "group"
      ? projectGroups.find((group) => group.id === appearanceTarget.id)
      : appearanceTarget &&
        workspace.projects.find(
          (project) => project.id === appearanceTarget.id,
        );
  function openAppearance(kind: "project" | "group", id: string) {
    const row = returnFocusRef.current?.getBoundingClientRect();
    setAppearanceTarget({
      kind,
      id,
      x: (row?.left ?? 0) + 18,
      y: (row?.bottom ?? 0) + 4,
    });
  }
  const allProjectsCollapsed =
    orderedProjects.length > 0 &&
    orderedProjects.every((project) => collapsed.has(project.id)) &&
    projectGroups.every((group) => group.collapsed);
  const activeSessionProjectId = workspace.sessions.find(
    (session) => session.id === activeSessionId,
  )?.projectId;
  const projectRunning = (id: string) =>
    workspace.sessions.some(
      (session) =>
        session.projectId === id && statusOf(session.id)?.state === "running",
    );
  const projectActions = (
    project: AgentProject,
    manualGroup?: AgentProjectGroup,
    railProject = false,
    reorderActions?: ReactNode,
  ) => (
    <>
      <ContextMenu.Item
        nativeButton
        render={<MenuItem leading={<Pencil />} />}
        onClick={() => openForm({ kind: "project", project, fromMenu: true })}
      >
        {s.editProject}
      </ContextMenu.Item>
      <ContextMenu.Item
        nativeButton
        render={<MenuItem leading={<Palette />} />}
        onClick={() => openAppearance("project", project.id)}
      >
        {s.customizeProject}
      </ContextMenu.Item>
      {railProject ? (
        <>
          {manualGroup ? (
            <ContextMenu.Item
              nativeButton
              render={<MenuItem leading={<X />} />}
              onClick={() => moveProjectToGroup(project.id, null)}
            >
              {s.removeFromGroup}
            </ContextMenu.Item>
          ) : null}
          {projectGroups
            .filter((group) => group.id !== manualGroup?.id)
            .map((group) => (
              <ContextMenu.Item
                key={group.id}
                nativeButton
                render={<MenuItem leading={<Folder />} />}
                onClick={() => moveProjectToGroup(project.id, group.id)}
              >
                {s.moveToGroup(group.name)}
              </ContextMenu.Item>
            ))}
        </>
      ) : null}
      {reorderActions}
      <ContextMenu.Item
        nativeButton
        disabled={projectRunning(project.id)}
        render={
          <MenuItem
            danger
            leading={<Trash2 />}
            title={projectRunning(project.id) ? s.stopFirst : undefined}
          />
        }
        onClick={() => ask({ kind: "project", project, fromMenu: true })}
      >
        {s.removeProject}
      </ContextMenu.Item>
    </>
  );
  const worktreeActions = (
    group: AgentProjectWorktreeGroup,
    worktree: AgentProjectWorktree,
    registered = false,
  ) => {
    const repositoryProjectId = group.repositoryProjectId;
    const projects = worktree.projectIds.flatMap(
      (id) => orderedProjects.find((item) => item.id === id) ?? [],
    );
    const base = group.worktrees[0]?.branch;
    const branch = worktree.branch;
    return (
      <>
        {registered ? null : (
          <ContextMenu.Item
            nativeButton
            render={<MenuItem leading={<Folder />} />}
            onClick={() =>
              void openExternalWorktree(repositoryProjectId, worktree, true)
            }
          >
            {s.openWorktree}
          </ContextMenu.Item>
        )}
        {branch && base && branch !== base ? (
          <ContextMenu.Item
            nativeButton
            render={<MenuItem leading={<GitMerge />} />}
            onClick={() =>
              ask({
                kind: "worktree",
                repositoryProjectId,
                worktree,
                projects,
                merge: { branch, base },
                fromMenu: true,
              })
            }
          >
            {s.mergeWorktree(base)}
          </ContextMenu.Item>
        ) : null}
        <ContextMenu.Item
          nativeButton
          render={<MenuItem danger leading={<Trash2 />} />}
          onClick={() =>
            ask({
              kind: "worktree",
              repositoryProjectId,
              worktree,
              projects,
              fromMenu: true,
            })
          }
        >
          {s.removeWorktree}
        </ContextMenu.Item>
      </>
    );
  };
  const activityList = (project: AgentProject) => {
    const sessions = visibleSessions.filter(
      (session) => session.projectId === project.id,
    );
    return sessions.length > 0 ? (
      <ul
        className="agent-activity-list"
        aria-label={`${s.activity} · ${project.name}`}
      >
        {sessions.map((session) => (
          <li
            key={session.id}
            className="agent-activity-item"
            data-session-id={session.id}
          >
            <RowContextMenu
              className="agent-session-pane"
              disabled={disabled}
              returnFocusRef={returnFocusRef}
              actions={() => sessionActions(session)}
            >
              <button
                type="button"
                className="agent-activity-session"
                title={agentProviderLabel(session.executable)}
                aria-current={
                  activeSessionId === session.id ? "page" : undefined
                }
                disabled={navigationDisabled}
                onClick={() => selectSession(session)}
              >
                {startingSessionId === session.id || isWorking(session.id) ? (
                  <LoaderCircle
                    size={12}
                    className="app-loading-spinner"
                    role="status"
                    aria-label={statusLabel(session.id)}
                  />
                ) : (
                  <span
                    className={`agent-status-dot is-${attentionOf(session.id) ?? statusOf(session.id)?.state ?? "idle"}`}
                    aria-hidden="true"
                  />
                )}
                <AgentProviderIcon executable={session.executable} />
                <span className="agent-activity-name">
                  {sessionName(session)}
                </span>
                <span className="sr-only">
                  {startingSessionId === session.id
                    ? s.startingShort
                    : statusLabel(session.id)}
                </span>
              </button>
              {pinnedSessionIds.has(session.id) ? null : (
                <IconButton
                  size="small"
                  className="agent-activity-close"
                  aria-label={`${s.closeSession} · ${sessionName(session)}`}
                  title={s.closeSession}
                  disabled={disabled}
                  onClick={() => closeSession(session)}
                >
                  <X aria-hidden="true" />
                </IconButton>
              )}
            </RowContextMenu>
          </li>
        ))}
      </ul>
    ) : null;
  };
  const collapsedActivity = (projectIds: readonly string[]) => {
    const sessions = visibleSessions.filter((session) =>
      projectIds.includes(session.projectId),
    );
    const activeSessions = sessions.filter(
      (session) =>
        startingSessionId === session.id ||
        statusOf(session.id)?.state === "running",
    );
    const busySession = activeSessions.find(
      (session) => startingSessionId === session.id || isWorking(session.id),
    );
    const marks = sessions.map((session) => attentionOf(session.id));
    const attention = marks.includes("awaiting")
      ? "awaiting"
      : marks.includes("unread")
        ? "unread"
        : null;
    const count = activeSessions.length;
    if (count === 0 && !attention) return null;
    const label = [
      count > 0 ? s.groupActiveAgents(count) : null,
      busySession
        ? statusLabel(busySession.id)
        : attention
          ? s[attention]
          : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      label,
      badge: (
        <span
          className={`agent-project-activity${busySession ? " is-working" : ""}`}
          role="status"
          aria-label={label}
        >
          {busySession ? (
            <LoaderCircle
              size={11}
              className="app-loading-spinner"
              aria-hidden="true"
            />
          ) : (
            <span
              className={`agent-status-dot is-${attention ?? "running"}`}
              aria-hidden="true"
            />
          )}
          {count > 0 ? <span aria-hidden="true">{count}</span> : null}
        </span>
      ),
    };
  };
  const renderProject = ({
    project,
    manualGroup,
    worktreeGroup: group,
    reorderActions,
  }: AgentProjectRenderProps) => {
    const groupProjectIds = group?.projectIds ?? [project.id];
    const expanded = !groupProjectIds.some((id) => collapsed.has(id));
    const activity = expanded ? null : collapsedActivity(groupProjectIds);
    const branch = branches[project.id];
    const environmentTitle = agentEnvironmentLabel(
      project.environment,
      s.local,
    );
    const environment =
      project.environment.kind === "ssh" ? s.ssh : environmentTitle;
    let branchTitle: string | null | undefined = branch;
    let branchStatus: ReactNode = null;
    if (branch === null) {
      branchTitle = s.branchUnavailable;
      branchStatus = (
        <>
          <GitBranch size={12} aria-hidden="true" />
          <span>{s.branchUnavailable}</span>
        </>
      );
    } else if (branch) {
      branchStatus = (
        <>
          <GitBranch size={12} aria-hidden="true" />
          <span>{branch}</span>
        </>
      );
    } else if (!branchError) {
      branchStatus = (
        <LoaderCircle
          size={12}
          className="app-loading-spinner"
          role="status"
          aria-label={s.branchLoading}
        />
      );
    }
    const linkedWorktrees = !expanded && group ? group.worktrees.length - 1 : 0;
    const details = [
      hiddenDetails.has("host") ? null : <span>{environment}</span>,
      hiddenDetails.has("branch") ? null : branchStatus,
      linkedWorktrees === 0 ? null : (
        <span className="agent-project-worktree-count">
          {s.worktreeCount(linkedWorktrees)}
        </span>
      ),
    ].filter(Boolean);
    const worktreeLabel = (
      worktree: AgentProjectWorktree,
      branch: string | null | undefined,
      detail?: string,
    ) => {
      // Backend hints detached HEAD as "HEAD @ <sha>", fresher than the polled topology head.
      const liveHead = branch?.startsWith("HEAD @ ") ? branch.slice(7) : null;
      const name = liveHead !== null ? null : (branch ?? worktree.branch);
      const details = [
        name ? null : liveHead || worktree.head.slice(0, 7),
        name ? null : agentProjectNameFromPath(worktree.path),
        detail,
      ].filter(Boolean);
      return (
        <>
          <span className="agent-worktree-name">{name ?? s.detachedHead}</span>
          {details.length > 0 ? (
            <span className="agent-worktree-detail">{details.join(" · ")}</span>
          ) : null}
        </>
      );
    };
    // The main checkout's sessions sit under the project row; only other checkouts become nodes.
    const ownsMainCheckout =
      !group || !!group.worktrees[0]?.projectIds.includes(project.id);
    const worktreeNodes =
      group && expanded
        ? group.worktrees.flatMap((worktree, worktreeIndex) =>
            worktree.projectIds.length > 0 ? (
              worktree.projectIds.flatMap((projectId) => {
                if (worktreeIndex === 0 && projectId === project.id) return [];
                const worktreeProject = orderedProjects.find(
                  (item) => item.id === projectId,
                );
                if (!worktreeProject) return [];
                return (
                  <div className="agent-worktree" key={projectId}>
                    <RowContextMenu
                      disabled={disabled}
                      returnFocusRef={returnFocusRef}
                      actions={() =>
                        worktreeIndex === 0
                          ? projectActions(
                              worktreeProject,
                              projectGroups.find((manualGroup) =>
                                manualGroup.projectIds.includes(projectId),
                              ),
                              railProjects.some(
                                (railProject) =>
                                  railProject.id === worktreeProject.id,
                              ),
                            )
                          : worktreeActions(group, worktree, true)
                      }
                    >
                      <div className="agent-worktree-row">
                        <NavItem
                          className="agent-worktree-select"
                          title={worktree.path}
                          icon={
                            <span
                              className={`agent-worktree-node${activeSessionProjectId === projectId ? " is-active" : ""}`}
                            />
                          }
                          isSelected={railSelectedProjectId === projectId}
                          label={worktreeLabel(worktree, branches[projectId])}
                          onSelect={() => selectProject(worktreeProject)}
                        />
                        <NewSessionMenu
                          projectName={worktreeProject.name}
                          size="small"
                          disabled={
                            disabled ||
                            sessionLaunchBlocked(workspace, projectId)
                          }
                          returnFocusRef={returnFocusRef}
                          triggerRef={sessionTrigger(projectId)}
                          onPreset={(preset) =>
                            void createSession(worktreeProject, preset)
                          }
                        />
                      </div>
                    </RowContextMenu>
                    {activityList(worktreeProject)}
                  </div>
                );
              })
            ) : (
              <div className="agent-worktree" key={worktree.path}>
                <RowContextMenu
                  disabled={disabled}
                  returnFocusRef={returnFocusRef}
                  actions={() =>
                    worktreeIndex === 0 ? (
                      <ContextMenu.Item
                        nativeButton
                        render={<MenuItem leading={<Folder />} />}
                        onClick={() =>
                          void openExternalWorktree(
                            group.repositoryProjectId,
                            worktree,
                            true,
                          )
                        }
                      >
                        {s.openWorktree}
                      </ContextMenu.Item>
                    ) : (
                      worktreeActions(group, worktree)
                    )
                  }
                >
                  <div className="agent-worktree-row">
                    <NavItem
                      className="agent-worktree-select"
                      title={worktree.path}
                      icon={<span className="agent-worktree-node" />}
                      isSelected={false}
                      label={worktreeLabel(
                        worktree,
                        undefined,
                        s.externalWorktree,
                      )}
                      onSelect={() =>
                        void openExternalWorktree(
                          group.repositoryProjectId,
                          worktree,
                        )
                      }
                    />
                  </div>
                </RowContextMenu>
              </div>
            ),
          )
        : [];
    const mainActivity =
      expanded && ownsMainCheckout ? activityList(project) : null;
    return (
      <>
        <RowContextMenu
          disabled={disabled}
          returnFocusRef={returnFocusRef}
          actions={() =>
            projectActions(project, manualGroup, true, reorderActions)
          }
        >
          <div className="agent-project-row">
            <NavItem
              className="agent-project-select"
              title={[
                project.path,
                environmentTitle,
                branchTitle,
                activity?.label,
              ]
                .filter(Boolean)
                .join(" · ")}
              icon={<AgentProjectIcon project={project} size={15} />}
              isSelected={
                ownsMainCheckout && railSelectedProjectId === project.id
              }
              label={
                <>
                  <span className="agent-project-heading">
                    <span className="agent-project-name">{project.name}</span>
                    {activity?.badge}
                  </span>
                  {details.length > 0 ? (
                    <span className="agent-project-details">
                      {details.map((detail, index) => (
                        <Fragment key={index}>
                          {index > 0 ? (
                            <span
                              className="agent-project-separator"
                              aria-hidden="true"
                            >
                              ·
                            </span>
                          ) : null}
                          {detail}
                        </Fragment>
                      ))}
                    </span>
                  ) : null}
                </>
              }
              onSelect={() =>
                void (async () => {
                  if (!(await selectProject(project))) return;
                  setCollapsed((values) => {
                    const next = new Set(values);
                    groupProjectIds.forEach((id) =>
                      expanded ? next.add(id) : next.delete(id),
                    );
                    return next;
                  });
                })()
              }
            />
            {branch === null ? null : (
              <IconButton
                size="small"
                aria-label={`${gitStrings.createWorktree} · ${project.name}`}
                title={gitStrings.createWorktree}
                aria-busy={
                  quickWorktreeLoadingProjectId === project.id || undefined
                }
                disabled={
                  disabled ||
                  branches[project.id] == null ||
                  sessionLaunchBlocked(workspace, project.id)
                }
                onClick={(event) => {
                  returnFocusRef.current = event.currentTarget;
                  void requestQuickWorktree(project);
                }}
              >
                {quickWorktreeLoadingProjectId === project.id ? (
                  <LoaderCircle
                    className="app-loading-spinner"
                    aria-hidden="true"
                  />
                ) : (
                  <FolderPlus aria-hidden="true" />
                )}
              </IconButton>
            )}
            <NewSessionMenu
              projectName={project.name}
              size="small"
              disabled={disabled || sessionLaunchBlocked(workspace, project.id)}
              returnFocusRef={returnFocusRef}
              triggerRef={sessionTrigger(project.id)}
              onPreset={(preset) => void createSession(project, preset)}
            />
            <IconButton
              className="agent-project-toggle"
              size="small"
              aria-label={`${expanded ? s.collapse : s.expand} · ${project.name}`}
              aria-expanded={expanded}
              onClick={() =>
                setCollapsed((values) => {
                  const next = new Set(values);
                  groupProjectIds.forEach((id) =>
                    expanded ? next.add(id) : next.delete(id),
                  );
                  return next;
                })
              }
            >
              <ChevronRight aria-hidden="true" />
            </IconButton>
          </div>
        </RowContextMenu>
        {worktreeNodes.length > 0 ? (
          <div className="agent-worktree-list">
            {mainActivity ? (
              <div className="agent-worktree-main">{mainActivity}</div>
            ) : null}
            {worktreeNodes}
          </div>
        ) : (
          mainActivity
        )}
      </>
    );
  };
  const toggleGroup = (group: AgentProjectGroup) =>
    setCollapsed((current) => {
      const next = new Set(current);
      const key = groupCollapseKey(group.id);
      if (next.has(key)) {
        next.delete(key);
        // Expanding a group always reveals its overview sessions, even after "collapse all".
        if (group.groupProjectId) next.delete(group.groupProjectId);
      } else next.add(key);
      return next;
    });
  const renderGroup = ({
    group,
    count,
    actions,
  }: AgentProjectGroupRenderProps) => {
    const groupProject = workspace.projects.find(
      (project) => project.id === group.groupProjectId,
    );
    const hasOverview =
      !!groupProject || group.projectIds.length > 0 || count > 0;
    const anchor =
      groupProject ??
      workspace.projects.find((project) => project.id === group.projectIds[0]);
    const environmentTitle = anchor
      ? agentEnvironmentLabel(anchor.environment, s.local)
      : null;
    const environment =
      anchor?.environment.kind === "ssh" ? s.ssh : environmentTitle;
    // Worktree projects hide under their repository row, which is the only one stored in the group.
    // shortcut: with incomplete worktree topology, a worktree still saved in another group also counts there; mirror AgentProjectList's repository filter if it shows up.
    const memberIds = group.projectIds.flatMap(
      (id) =>
        worktreeGroups.find((worktree) => worktree.projectIds.includes(id))
          ?.projectIds ?? [id],
    );
    const activeAgents = workspace.sessions.filter(
      (session) =>
        (session.projectId === groupProject?.id ||
          memberIds.includes(session.projectId)) &&
        isWorking(session.id),
    ).length;
    // Hidden sessions: the whole group when collapsed, else only the overview's own list.
    const activity = collapsedActivity(
      group.collapsed
        ? [...(groupProject ? [groupProject.id] : []), ...memberIds]
        : groupProject && collapsed.has(groupProject.id)
          ? [groupProject.id]
          : [],
    );
    const summary = !hiddenDetails.has("groupSummary");
    const details = [
      summary && hasOverview ? s.groupOverview : null,
      hiddenDetails.has("host") ? null : environment,
      summary ? s.groupProjectCount(count) : null,
      summary && activeAgents > 0 ? s.groupActiveAgents(activeAgents) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const overviewName = `${s.groupOverview} · ${group.name}`;
    return (
      <>
        <RowContextMenu
          disabled={disabled || loading}
          returnFocusRef={returnFocusRef}
          actions={() => actions}
        >
          <div className="agent-project-row">
            <NavItem
              className="agent-project-select"
              title={
                [environmentTitle, activity?.label]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              icon={
                <AgentProjectIcon
                  project={group}
                  size={15}
                  fallback={Folders}
                />
              }
              isSelected={
                !!groupProject && railSelectedProjectId === groupProject.id
              }
              label={
                <>
                  <span className="agent-project-heading">
                    <span className="agent-project-name">{group.name}</span>
                    {activity?.badge}
                  </span>
                  {details ? (
                    <span className="agent-project-details">
                      <span>{details}</span>
                    </span>
                  ) : null}
                </>
              }
              onSelect={() => toggleGroup(group)}
            />
            <IconButton
              size="small"
              aria-label={`${s.openGroupOverview} · ${group.name}`}
              title={s.openGroupOverview}
              disabled={disabled || !hasOverview}
              onClick={() => void openGroupOverview(group)}
            >
              <LayoutGrid aria-hidden="true" />
            </IconButton>
            <NewSessionMenu
              projectName={overviewName}
              size="small"
              disabled={
                disabled ||
                group.projectIds.length === 0 ||
                (!!groupProject &&
                  sessionLaunchBlocked(workspace, groupProject.id))
              }
              returnFocusRef={returnFocusRef}
              triggerRef={sessionTrigger(group.id)}
              onPreset={(preset) => void createGroupSession(group, preset)}
            />
            <IconButton
              className="agent-project-group-toggle"
              data-group-id={group.id}
              size="small"
              aria-label={`${group.collapsed ? s.expandGroup : s.collapseGroup} · ${group.name}`}
              aria-expanded={!group.collapsed}
              onClick={() => toggleGroup(group)}
            >
              <ChevronRight aria-hidden="true" />
            </IconButton>
          </div>
        </RowContextMenu>
        {group.collapsed ? null : !hasOverview ? (
          <button
            className="agent-group-empty-action"
            type="button"
            disabled={disabled}
            onClick={() => openForm({ kind: "group", group })}
          >
            {s.addProject}
          </button>
        ) : groupProject && !collapsed.has(groupProject.id) ? (
          activityList(groupProject)
        ) : null}
      </>
    );
  };
  const prioritySession = (session: AgentSession) => {
    const project = workspace.projects.find(
      (item) => item.id === session.projectId,
    );
    const overviewGroup = projectGroups.find(
      (group) => group.groupProjectId === session.projectId,
    );
    const mark = attentionOf(session.id);
    const branch = hiddenDetails.has("branch")
      ? null
      : branches[session.projectId];
    const showProject = !hiddenDetails.has("project");
    const context = [
      overviewGroup && !hiddenDetails.has("groupSummary")
        ? s.groupOverview
        : null,
      project && !hiddenDetails.has("host")
        ? project.environment.kind === "ssh"
          ? s.ssh
          : agentEnvironmentLabel(project.environment, s.local)
        : null,
      overviewGroup && !hiddenDetails.has("groupSummary")
        ? s.groupProjectCount(
            railLayout.groupedRailProjects.find(
              (item) => item.group.id === overviewGroup.id,
            )?.projects.length ?? 0,
          )
        : null,
      branch ? "" : null,
    ]
      .filter((part) => part != null)
      // Each part follows the project name, so the first one drops its separator without it.
      .map((part, index) =>
        showProject || index > 0 ? `· ${part}`.trim() : part,
      )
      .join(" ");
    return (
      <li key={session.id}>
        <RowContextMenu
          disabled={disabled}
          returnFocusRef={returnFocusRef}
          actions={() => sessionActions(session)}
        >
          <button
            type="button"
            className="agent-priority-session"
            title={agentProviderLabel(session.executable)}
            aria-current={activeSessionId === session.id ? "page" : undefined}
            disabled={navigationDisabled}
            onClick={() => selectSession(session)}
          >
            {mark ? (
              <span
                className={`agent-status-dot is-${mark}`}
                aria-hidden="true"
              />
            ) : busy(session.id) ? (
              <LoaderCircle
                size={12}
                className="app-loading-spinner"
                aria-hidden="true"
              />
            ) : (
              <span
                className={`agent-status-dot is-${isLive(session.id) ? "running" : (statusOf(session.id)?.state ?? "idle")}`}
                aria-hidden="true"
              />
            )}
            <AgentProviderIcon executable={session.executable} />
            <span className="agent-priority-name">{sessionName(session)}</span>
            {mark ? (
              <span className="agent-priority-reason" data-attention={mark}>
                {mark === "awaiting"
                  ? s.notificationAwaiting
                  : s.notificationFinished}
              </span>
            ) : null}
            <span className="sr-only">
              {startingSessionId === session.id
                ? s.startingShort
                : statusLabel(session.id)}
            </span>
            <span className="agent-priority-context">
              {showProject ? <span>{project?.name}</span> : null}
              {context ? <span>{context}</span> : null}
              {branch ? (
                <>
                  <GitBranch size={10} aria-hidden="true" />
                  <span>{branch}</span>
                </>
              ) : null}
            </span>
          </button>
        </RowContextMenu>
      </li>
    );
  };
  const priorityList = (
    <div className="agent-priority-list">
      {priority.toHandle.length > 0 ? (
        <section aria-labelledby="agent-priority-to-handle">
          <h3 id="agent-priority-to-handle" className="agent-priority-heading">
            {s.toHandle}
          </h3>
          <ul className="agent-priority-sessions">
            {priority.toHandle.map(prioritySession)}
          </ul>
        </section>
      ) : null}
      {priority.live.length > 0 ? (
        <section aria-labelledby="agent-priority-live">
          <h3 id="agent-priority-live" className="agent-priority-heading">
            {s.inProgress(priority.live.length)}
          </h3>
          <ul className="agent-priority-sessions">
            {priority.live.map(prioritySession)}
          </ul>
        </section>
      ) : null}
      {!onlyWithAgents && priority.idle.length > 0 ? (
        <section aria-labelledby="agent-priority-idle">
          <h3 id="agent-priority-idle" className="agent-priority-heading">
            {s.inactiveSessions(priority.idle.length)}
          </h3>
          <ul className="agent-priority-sessions">
            {priority.idle.map(prioritySession)}
          </ul>
        </section>
      ) : null}
      {priority.toHandle.length +
        priority.live.length +
        (onlyWithAgents ? 0 : priority.idle.length) ===
      0 ? (
        <p className="agent-priority-empty">{s.priorityEmpty}</p>
      ) : null}
    </div>
  );
  const priorityLabel =
    priority.toHandle.length > 0
      ? `${s.priorityView} · ${s.toHandle} · ${priority.toHandle.length}`
      : s.priorityView;
  const setStatusGrouping = (value: boolean) => {
    setPriorityView(value);
    writePriorityView(value);
  };
  return (
    <aside
      className={`agent-rail${embedded ? " agent-rail-embedded" : ""}`}
      data-launching={startingSessionId !== null || undefined}
      data-closing={closing || undefined}
      data-saving-favorite={savingFavorite || undefined}
      data-moving-project={movingProject || undefined}
      data-service-operating={serviceOperating || undefined}
      hidden={hidden}
      aria-label={s.projects}
    >
      <header className="agent-rail-header section-title">
        <h2>{embedded ? s.projects : s.title}</h2>
        <div className="agent-rail-actions">
          <IconButton
            className="agent-priority-toggle"
            aria-label={priorityLabel}
            aria-pressed={priorityView}
            title={priorityLabel}
            selected={priorityView}
            onClick={() => setStatusGrouping(!priorityView)}
          >
            <Inbox aria-hidden="true" />
            {priority.toHandle.length > 0 ? (
              <span
                className="agent-priority-mark"
                // Awaiting sessions come first, so the first mark is the most urgent.
                data-attention={attentionOf(priority.toHandle[0].id)}
                aria-hidden="true"
              />
            ) : null}
          </IconButton>
          {hasLoaded && orderedProjects.length === 0 ? null : (
            <ProjectViewControls
              filterDisabled={loading || orderedProjects.length === 0}
              collapseDisabled={
                disabled || loading || orderedProjects.length === 0
              }
              allCollapsed={allProjectsCollapsed}
              statusGrouping={priorityView}
              onStatusGroupingChange={setStatusGrouping}
              newestFirst={newestFirst}
              onNewestFirstChange={(value) => {
                setNewestFirst(value);
                writeNewestSessionsFirst(value);
              }}
              onlyWithAgents={onlyWithAgents}
              onOnlyWithAgentsChange={onOnlyWithAgentsChange}
              hiddenDetails={hiddenDetails}
              onHiddenDetailsChange={(value) => {
                setHiddenDetails(value);
                writeHiddenRailDetails(value);
              }}
              onToggleCollapseAll={() =>
                setCollapsed(
                  new Set(
                    allProjectsCollapsed
                      ? []
                      : [
                          ...projectGroups.map((group) =>
                            groupCollapseKey(group.id),
                          ),
                          ...orderedProjects.map((project) => project.id),
                        ],
                  ),
                )
              }
            />
          )}
          <NewProjectMenu
            disabled={disabled || loading}
            sections={
              agentRailLayout({
                projects: railProjects,
                groups: projectGroups,
                worktreeGroups,
                sectionOrder,
              }).railSections
            }
            sessionDisabled={(project) =>
              sessionLaunchBlocked(workspace, project.id)
            }
            onSession={(project, preset) => void createSession(project, preset)}
            returnFocusRef={returnFocusRef}
            triggerRef={addProjectRef}
            onOpen={() => openForm({ kind: "project", fromMenu: true })}
            onGroup={() => openForm({ kind: "group", fromMenu: true })}
            onClone={onClone}
          />
        </div>
      </header>
      {priorityView && hasLoaded && orderedProjects.length > 0 ? (
        priorityList
      ) : (
        <AgentProjectList
          projects={projects}
          groups={groups}
          worktreeGroups={worktreeGroups}
          hasLoaded={hasLoaded}
          loading={loading}
          refreshing={refreshing}
          reorderDisabled={reorderDisabled || onlyWithAgents}
          sectionOrder={sectionOrder}
          renderProject={renderProject}
          renderGroup={renderGroup}
          onOpenGroupOverview={(group) => void openGroupOverview(group)}
          onReorder={onReorderProjects}
          onSectionOrderChange={onSectionOrderChange}
          onEditGroup={(group) =>
            openForm({ kind: "group", group, fromMenu: true })
          }
          onCustomizeGroup={(group) => openAppearance("group", group.id)}
          onDeleteGroup={onDeleteGroup}
          onMoveProjectToGroup={onDropProjectInGroup}
        />
      )}
      {onlyWithAgents && !loading && !priorityView ? (
        <footer className="agent-rail-filter-notice" role="status">
          <span>{s.hiddenProjects(hiddenProjectCount)}</span>
          <button
            type="button"
            className="agent-rail-filter-reset"
            onClick={() => onOnlyWithAgentsChange(false)}
          >
            {s.showAllProjects}
          </button>
        </footer>
      ) : null}
      {appearanceTarget && appearanceItem && !hidden ? (
        <AgentProjectAppearancePopover
          key={`${appearanceTarget.kind}:${appearanceTarget.id}`}
          project={appearanceItem}
          x={appearanceTarget.x}
          y={appearanceTarget.y}
          disabled={disabled}
          onSave={
            appearanceTarget.kind === "group"
              ? onSaveGroupAppearance
              : onSaveProjectAppearance
          }
          onClose={() => {
            setAppearanceTarget(null);
            returnFocusRef.current?.focus();
          }}
        />
      ) : null}
    </aside>
  );
}
