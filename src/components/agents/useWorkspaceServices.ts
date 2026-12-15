import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type {
  AgentProject,
  AgentProjectWorktreeGroup,
  AgentSession,
  AgentTask,
  AgentWorkspace,
} from "../../domain/agentSessions";
import {
  agentServiceCatalog,
  servicesScope,
} from "../../domain/agentWorkspaceView";
import {
  isMacOS,
  isModalOpen,
  isPanelToggleChord,
} from "../../domain/keyboard";
import {
  portReferences,
  resolveServices,
  type ProjectService,
  type ServiceScope,
} from "../../domain/projectServices";
import {
  listLiveServiceSessions,
  listOrphanRuns,
  stopOrphanRuns,
  type OrphanRun,
} from "../../data/agentSessionsApi";
import { usePersistedValue } from "../../hooks/usePersistedValue";
import {
  useProjectServices,
  type ProjectServicesState,
} from "../../hooks/useProjectServices";
import { writeStoredJson } from "../../data/localStoragePreference";
import {
  readServiceTrust,
  readServiceViews,
  serviceTrustKey,
  serviceViewsKey,
  type ServiceView,
} from "./agentWorkspaceStorage";

type ServiceTrustRequest = {
  kind: "start" | "restart";
  projectId: string;
  services: ProjectService[];
};
type ServiceSource = {
  /** Owner of the service sessions: a manifest's project, or the selected task's project. */
  project: AgentProject;
  name: string;
  sessions: AgentSession[];
  services: ProjectService[];
  launchableServiceIds: Set<string>;
  serviceBranches: Readonly<Record<string, string | null>>;
  /** A task's services: labels of the task services each one calls. */
  serviceCalls?: Readonly<Record<string, string[]>>;
  disconnected: boolean;
  /** Manifests whose trust the first start asks for; null while one is not loaded. */
  trustIndexes: (string | null)[];
  trustServices: ProjectService[];
  task?: AgentTask;
};

const serviceTrustIndex = (
  project: AgentProject,
  state: ProjectServicesState,
) =>
  state.version
    ? JSON.stringify([
        project.id,
        project.environment.ssh?.host ?? null,
        project.environment.ssh?.user ?? null,
        project.environment.ssh?.port ?? null,
        project.path,
        state.version,
      ])
    : null;

const taskServiceScope = (
  task: AgentTask,
  projectById: (id: string) => AgentProject | undefined,
): ServiceScope => ({
  offset: task.portOffset,
  worktreePaths: Object.fromEntries(
    task.members.flatMap((member) => {
      const source = projectById(member.sourceProjectId);
      const worktree = projectById(member.worktreeProjectId);
      return source && worktree ? [[source.path, worktree.path]] : [];
    }),
  ),
  excluded: task.excludedServices,
});

/** Tasks with services to run from their group's manifests: only those can start task services. */
export function useTasksWithServices(
  workspace: AgentWorkspace,
  orderedProjects: readonly AgentProject[],
): ReadonlySet<string> {
  const projectById = (id: string) =>
    orderedProjects.find((project) => project.id === id);
  const tasks = workspace.tasks ?? [];
  const members = (task: AgentTask) =>
    (workspace.groups ?? [])
      .find((group) => group.id === task.groupId)
      ?.projectIds.flatMap((id) => projectById(id) ?? []) ?? [];
  // shortcut: this cache is separate from the dock's, so a manifest fixed then retried in the dock only shows « Start the worktree services » in the rail once its target list changes; share the manifest state if users notice.
  const manifests = useProjectServices(
    [...new Set(tasks.flatMap(members))],
    workspace.disconnectedProjectIds,
  );
  return new Set(
    tasks.flatMap((task) => {
      const scope = taskServiceScope(task, projectById);
      return members(task).some((project) =>
        resolveServices(
          manifests.stateOf(project).manifest ?? { services: [] },
          scope,
        ).some(({ role }) => role === "task-code"),
      )
        ? [task.id]
        : [];
    }),
  );
}

/** Services of the selected project's scope: their dock, its persisted view and the trust asked before a first start. */
export function useWorkspaceServices({
  selectedProject,
  workspace,
  worktreeGroups,
  orderedProjects,
  closedSessionIds,
  hidden,
  boardSelected,
  busy,
  isBusy,
  startServices,
  restartService,
  reattachServices,
  bumpRevision,
  setFailedConnectProjectId,
  setLaunchFailed,
  setFocusRequest,
}: {
  selectedProject: AgentProject | undefined;
  workspace: AgentWorkspace;
  worktreeGroups: readonly AgentProjectWorktreeGroup[];
  orderedProjects: readonly AgentProject[];
  closedSessionIds: ReadonlySet<string>;
  hidden: boolean;
  boardSelected: boolean;
  busy: boolean;
  isBusy: () => boolean;
  startServices: (
    projectId: string,
    services: readonly ProjectService[],
  ) => Promise<boolean>;
  restartService: (
    projectId: string,
    service: ProjectService,
  ) => Promise<boolean>;
  reattachServices: (
    projectId: string,
    sessionIds: readonly string[],
  ) => Promise<boolean>;
  bumpRevision: (id: string) => void;
  setFailedConnectProjectId: (id: string | null) => void;
  setLaunchFailed: (id: string | null) => void;
  setFocusRequest: Dispatch<SetStateAction<number>>;
}) {
  const [serviceViews, setServiceViews] = useState(readServiceViews);
  const [trustRequest, setTrustRequest] = useState<ServiceTrustRequest | null>(
    null,
  );
  const [trustPending, setTrustPending] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const target = servicesScope(
    selectedProject,
    workspace.groups ?? [],
    worktreeGroups,
    orderedProjects,
    workspace.tasks,
  );
  const key = target?.key;
  const projectServices = useProjectServices(
    target?.projects ?? [],
    workspace.disconnectedProjectIds,
  );
  const error = target?.projects
    .map((project) => projectServices.stateOf(project).error)
    .find(Boolean);
  const loading = !!target?.projects.some(
    (project) => projectServices.stateOf(project).loading,
  );
  const disconnected = (projectId: string) =>
    (workspace.disconnectedProjectIds ?? []).includes(projectId);
  const serviceSessions = (projectId: string) =>
    workspace.sessions.filter(
      (session) =>
        session.projectId === projectId &&
        session.kind === "service" &&
        !!session.serviceId &&
        !closedSessionIds.has(session.id),
    );
  const task = target?.task;
  const projectById = (id: string) =>
    orderedProjects.find((project) => project.id === id);
  const scope: ServiceScope = task
    ? taskServiceScope(task, projectById)
    : { offset: 0 };
  const taskServices: ProjectService[] = [];
  const taskLaunchable = new Set<string>();
  const taskBranches: Record<string, string | null> = {};
  const taskCalls: Record<string, string[]> = {};
  const taskTrust: (string | null)[] = [];
  // Approving a manifest trusts all its services, so the dialog lists them all.
  const taskTrustServices: ProjectService[] = [];
  const memberSources: ServiceSource[] = (target?.projects ?? []).flatMap(
    (project) => {
      const state = projectServices.stateOf(project);
      const resolved = resolveServices(
        state.manifest ?? { services: [] },
        scope,
      );
      const inTask = resolved.filter(({ role }) => role === "task-code");
      if (task && inTask.length > 0) {
        taskTrust.push(serviceTrustIndex(project, state));
        taskTrustServices.push(...resolved.map(({ service }) => service));
        // shortcut: more than 64 port-bearing services in one task section fail the busy-port check, batch the check if a group gets that big
        // shortcut: ids are unique per manifest only, the first manifest wins a clash; key task services by manifest if groups reuse ids.
        for (const { service, sourceService, role, unlaunchable } of inTask) {
          if (taskServices.some((item) => item.id === service.id)) continue;
          taskServices.push(service);
          if (!unlaunchable) taskLaunchable.add(service.id);
          taskBranches[service.id] =
            role === "task-code"
              ? task.branch
              : (state.serviceBranches[service.id] ?? null);
          taskCalls[service.id] = portReferences(sourceService).flatMap(
            (id) =>
              inTask.find((item) => item.service.id === id)?.service.label ??
              [],
          );
        }
      }
      const own = resolved.filter(
        ({ role }) => role === "main" || role === "shared",
      );
      // Main-environment runs of the task's services belong to another scope.
      const sessions = serviceSessions(project.id).filter(
        (session) =>
          !inTask.some(({ service }) => service.id === session.serviceId),
      );
      const { services, launchableServiceIds } = agentServiceCatalog(
        own.map(({ service }) => service),
        sessions,
        project.path,
      );
      for (const { service, unlaunchable } of own)
        if (unlaunchable) launchableServiceIds.delete(service.id);
      return services.length > 0
        ? [
            {
              project,
              name: project.name,
              sessions,
              services,
              launchableServiceIds,
              serviceBranches: state.serviceBranches,
              disconnected: disconnected(project.id),
              trustIndexes: [serviceTrustIndex(project, state)],
              trustServices: (task
                ? resolveServices(state.manifest ?? { services: [] }, {
                    offset: 0,
                  })
                : resolved
              ).map(({ service }) => service),
            },
          ]
        : [];
    },
  );
  const taskProject = task && projectById(task.projectId);
  const taskSessions = taskProject ? serviceSessions(taskProject.id) : [];
  const taskCatalog =
    taskProject &&
    agentServiceCatalog(taskServices, taskSessions, taskProject.path);
  const sources: ServiceSource[] = [
    ...(task && taskProject && taskCatalog && taskCatalog.services.length > 0
      ? [
          {
            project: taskProject,
            name: task.branch,
            sessions: taskSessions,
            services: taskCatalog.services,
            launchableServiceIds: new Set(
              [...taskCatalog.launchableServiceIds].filter((id) =>
                taskLaunchable.has(id),
              ),
            ),
            serviceBranches: taskBranches,
            serviceCalls: taskCalls,
            disconnected: disconnected(taskProject.id),
            trustIndexes: taskTrust,
            trustServices: taskTrustServices,
            task,
          },
        ]
      : []),
    ...memberSources,
  ];
  const available = sources.length > 0;
  const view = key ? serviceViews[key] : undefined;
  const open = available && !!view?.open;
  const running = (source: ServiceSource, serviceId: string) =>
    source.sessions.some(
      (session) =>
        session.serviceId === serviceId &&
        workspace.statuses.some(
          (status) =>
            status.sessionId === session.id && status.state === "running",
        ),
    );
  const count = sources.reduce(
    (count, source) => count + source.services.length,
    0,
  );
  const runningCount = sources.reduce(
    (count, source) =>
      count +
      source.services.filter((service) => running(source, service.id)).length,
    0,
  );
  // Views stored before group scopes keep their service under the project's own key.
  const selectedProjectId = view?.projectId ?? key;
  const selectedSource =
    sources.find(
      (source) =>
        source.project.id === selectedProjectId &&
        source.services.some((service) => service.id === view?.serviceId),
    ) ?? sources[0];
  const selectedService =
    selectedSource?.services.find(
      (service) => service.id === view?.serviceId,
    ) ?? selectedSource?.services[0];
  const selectedSession = selectedSource?.sessions.find(
    (session) => session.serviceId === selectedService?.id,
  );
  const selectedStatus = workspace.statuses.find(
    (status) => status.sessionId === selectedSession?.id,
  );

  // Runs left on the server while Soreno was closed show idle until attached; attaching runs no new command.
  const detached = sources.flatMap((source) => {
    const project = source.project;
    if (
      project.environment.kind !== "ssh" ||
      source.disconnected ||
      (workspace.dormantProjectIds ?? []).includes(project.id)
    )
      return [];
    const sessionIds = source.sessions
      .filter(
        (session) =>
          source.services.some((service) => service.id === session.serviceId) &&
          !workspace.statuses.some(
            (status) =>
              status.sessionId === session.id && status.state === "running",
          ),
      )
      .map((session) => session.id);
    return sessionIds.length > 0
      ? [[project.id, sessionIds] as [string, string[]]]
      : [];
  });
  const detachedKey =
    key && !loading && detached.length > 0
      ? JSON.stringify([key, detached])
      : null;
  const reattachRef = useRef(reattachServices);
  reattachRef.current = reattachServices;
  useEffect(() => {
    if (!detachedKey) return;
    let current = true;
    const [, pending] = JSON.parse(detachedKey) as [
      string,
      [string, string[]][],
    ];
    // shortcut: a probe answered while another operation runs reattaches nothing until the idle set changes; retry if that shows.
    for (const [projectId, sessionIds] of pending)
      void listLiveServiceSessions(projectId, sessionIds).then(
        (live) => {
          // The bump runs even once this effect is stale: reattaching itself flips the rows to running.
          if (current && live.length > 0)
            void reattachRef
              .current(projectId, live)
              .then(() => live.forEach(bumpRevision));
        },
        // An unreachable server leaves the rows idle; ▶ still reports it.
        () => undefined,
      );
    return () => {
      current = false;
    };
  }, [detachedKey]);

  // Runs another Soreno (or a lost database) left on the server hold the ports of the dock's services.
  const orphanProjectIds = [
    ...new Set(
      sources
        .filter(
          ({ project }) =>
            project.environment.kind === "ssh" &&
            !disconnected(project.id) &&
            !(workspace.dormantProjectIds ?? []).includes(project.id),
        )
        .map((source) => source.project.id),
    ),
  ];
  const orphanScopeKey =
    key && orphanProjectIds.length > 0
      ? JSON.stringify([key, orphanProjectIds])
      : null;
  // Released while an operation runs, so the scan repeats once starts and stops end.
  const orphanFetchKey = !loading && !busy ? orphanScopeKey : null;
  const [orphanScan, setOrphanScan] = useState<{
    key: string;
    runs: Record<string, OrphanRun[]>;
  } | null>(null);
  useEffect(() => {
    if (!orphanFetchKey) return;
    let current = true;
    const [, projectIds] = JSON.parse(orphanFetchKey) as [string, string[]];
    void Promise.allSettled(projectIds.map(listOrphanRuns)).then((results) => {
      if (!current) return;
      // An unreachable server shows no notice; its rows still report busy ports on start.
      setOrphanScan({
        key: orphanFetchKey,
        runs: Object.fromEntries(
          results.map((result, index) => [
            projectIds[index],
            result.status === "fulfilled" ? result.value : [],
          ]),
        ),
      });
    });
    return () => {
      current = false;
    };
  }, [orphanFetchKey]);
  // shortcut: soreno-host cuts labels at 120 characters, so a longer « project · service » label never matches; normalize like remote_host.rs if such names appear.
  const orphans = new Map<string, OrphanRun & { projectId: string }>();
  if (orphanScan && orphanScan.key === orphanScopeKey)
    for (const source of sources)
      for (const run of orphanScan.runs[source.project.id] ?? [])
        if (
          source.services.some(
            (service) =>
              run.label === `${source.project.name} · ${service.label}` &&
              !running(source, service.id),
          )
        )
          orphans.set(run.key, { ...run, projectId: source.project.id });

  async function stopOrphans() {
    const keysByProject = new Map<string, string[]>();
    for (const { projectId, key } of orphans.values())
      keysByProject.set(projectId, [
        ...(keysByProject.get(projectId) ?? []),
        key,
      ]);
    for (const [projectId, keys] of keysByProject)
      await stopOrphanRuns(projectId, keys);
  }

  usePersistedValue(serviceViewsKey, serviceViews);

  const viewKey = available ? key : undefined;
  function toggleOpen() {
    if (!viewKey) return;
    if (
      open &&
      document
        .getElementById("agent-services-dock")
        ?.contains(document.activeElement)
    )
      toggleRef.current?.focus();
    setServiceViews((current) => ({
      ...current,
      [viewKey]: {
        ...(current[viewKey] ?? { open: false }),
        open: !open,
      },
    }));
  }
  const toggleOpenRef = useRef(toggleOpen);
  toggleOpenRef.current = toggleOpen;
  useEffect(() => {
    if (hidden || boardSelected || !viewKey) return;
    // Capture phase: a focused terminal would otherwise send the chord as input.
    function toggleServices(event: KeyboardEvent) {
      if (!isPanelToggleChord(event, "j", isMacOS) || isModalOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      toggleOpenRef.current();
    }
    document.addEventListener("keydown", toggleServices, true);
    return () => document.removeEventListener("keydown", toggleServices, true);
  }, [hidden, boardSelected, viewKey]);

  function setView(changes: Partial<ServiceView>) {
    if (!key) return;
    setServiceViews((current) => ({
      ...current,
      [key]: {
        ...(current[key] ?? { open: false }),
        ...changes,
      },
    }));
  }

  async function run(request: ServiceTrustRequest) {
    const source = sources.find(
      (item) => item.project.id === request.projectId,
    );
    if (!source || source.disconnected || isBusy()) return false;
    setFailedConnectProjectId(null);
    setLaunchFailed(null);
    const existingSessionIds = request.services.flatMap((service) => {
      const session = source.sessions.find(
        (item) => item.serviceId === service.id,
      );
      return session ? [session.id] : [];
    });
    const succeeded =
      request.kind === "restart"
        ? await restartService(source.project.id, request.services[0])
        : await startServices(source.project.id, request.services);
    existingSessionIds.forEach(bumpRevision);
    if (succeeded) setFocusRequest((value) => value + 1);
    return succeeded;
  }

  function requestStart(request: ServiceTrustRequest) {
    const source = sources.find(
      (item) => item.project.id === request.projectId,
    );
    if (
      !source ||
      source.trustIndexes.some((index) => index === null) ||
      source.disconnected ||
      isBusy() ||
      request.services.length === 0
    )
      return;
    const approvals = readServiceTrust();
    if (source.trustIndexes.every((index) => approvals.has(index!)))
      void run(request);
    else setTrustRequest(request);
  }

  async function confirmTrust() {
    const request = trustRequest;
    const source = sources.find(
      (item) => item.project.id === request?.projectId,
    );
    if (
      !request ||
      !source ||
      source.trustIndexes.some((index) => index === null)
    )
      return;
    setTrustPending(true);
    try {
      const approvals = readServiceTrust();
      source.trustIndexes.forEach((index) => approvals.add(index!));
      writeStoredJson(serviceTrustKey, [...approvals].slice(-1024));
      setTrustRequest(null);
      await run(request);
    } finally {
      setTrustPending(false);
    }
  }

  function cancelTrust() {
    if (!trustPending) setTrustRequest(null);
  }

  return {
    orphans: [...orphans.values()],
    stopOrphans,
    key,
    error,
    loading,
    retry: projectServices.retry,
    sources,
    available,
    open,
    count,
    runningCount,
    selectedSource,
    selectedService,
    selectedSession,
    selectedStatus,
    toggleRef,
    setView,
    toggleOpen,
    requestStart,
    trustRequest,
    trustPending,
    confirmTrust,
    cancelTrust,
  };
}
