import {
  ExternalLink,
  GitBranch,
  LoaderCircle,
  Play,
  QrCode,
  RefreshCw,
  Square,
  TerminalSquare,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  AgentSession,
  AgentSessionStatus,
} from "../../domain/agentSessions";
import {
  projectServiceKey,
  type ProjectService,
} from "../../domain/projectServices";
import { Button } from "../ui/Button";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { useAgentStrings } from "./agentStrings";
import { browserServiceUrl } from "./useServiceUrlOpener";
import "./ProjectServicesPanel.css";

export type ProjectServicesSection = {
  projectId: string;
  projectName: string;
  services: ProjectService[];
  launchableServiceIds: ReadonlySet<string>;
  sessions: AgentSession[];
  serviceBranches: Readonly<Record<string, string | null>>;
  /** Labels of the task services each service calls: why it runs in the task. */
  serviceCalls?: Readonly<Record<string, readonly string[]>>;
  disconnected: boolean;
  /** A task's section: its services run on base ports shifted by this offset. */
  portOffset?: number;
};

export type ProjectServicesPanelProps = {
  sections: ProjectServicesSection[];
  statuses: AgentSessionStatus[];
  pendingServiceKeys: ReadonlySet<string>;
  selectedServiceKey: string;
  terminal?: ReactNode;
  disabled?: boolean;
  /** Name each section, even a single one, when the scope is a project group. */
  grouped?: boolean;
  onServiceChange: (projectId: string, serviceId: string) => void;
  onStartServices: (projectId: string, services: ProjectService[]) => void;
  onStopServices: (projectId: string, services: ProjectService[]) => void;
  onRestartService: (projectId: string, service: ProjectService) => void;
  /** Connects a disconnected section's SSH project. */
  connectAction?: (projectId: string, size?: "small") => ReactNode;
  /** Row action for a running service whose `url` is http(s). */
  onOpenUrl?: (projectId: string, service: ProjectService) => void;
  /** Row action for a running service whose `url` uses another scheme. */
  onShowQr?: (projectId: string, service: ProjectService) => void;
  /** Labels of runs that no session of this Soreno owns, holding the ports of stopped services. */
  orphanLabels?: readonly string[];
  onStopOrphans?: () => void;
};

export function ProjectServicesPanel({
  sections,
  statuses,
  pendingServiceKeys,
  selectedServiceKey,
  terminal,
  disabled = false,
  grouped = false,
  onServiceChange,
  onStartServices,
  onStopServices,
  onRestartService,
  connectAction,
  onOpenUrl,
  onShowQr,
  orphanLabels = [],
  onStopOrphans,
}: ProjectServicesPanelProps) {
  const [confirmingOrphans, setConfirmingOrphans] = useState(false);
  const s = useAgentStrings();
  const statusBySession = new Map(
    statuses.map((status) => [status.sessionId, status]),
  );
  const operating = pendingServiceKeys.size > 0;
  const orderedSections = sections.map((section) => {
    const sessionByService = new Map(
      section.sessions.flatMap((session) =>
        session.serviceId ? [[session.serviceId, session] as const] : [],
      ),
    );
    return {
      ...section,
      services: [...section.services].sort((left, right) =>
        left.label.localeCompare(right.label),
      ),
      statusFor: (serviceId: string) => {
        const session = sessionByService.get(serviceId);
        return session ? statusBySession.get(session.id) : undefined;
      },
    };
  });
  const selectedService =
    orderedSections.flatMap((section) =>
      section.services.filter(
        (service) =>
          projectServiceKey(section.projectId, service.id) ===
          selectedServiceKey,
      ),
    )[0] ?? orderedSections[0]?.services[0];

  const bulk = (section: (typeof orderedSections)[number]) => {
    const startableServices = section.services.filter(
      (service) =>
        section.launchableServiceIds.has(service.id) &&
        section.statusFor(service.id)?.state !== "running",
    );
    const runningServices = section.services.filter(
      (service) => section.statusFor(service.id)?.state === "running",
    );
    const commandsDisabled = disabled || section.disconnected || operating;
    // Mixed states offer both: starting what is stopped never hides stopping what runs.
    return (
      <span className="project-services-bulk-actions">
        {operating ? (
          <LoaderCircle
            size={13}
            className="app-loading-spinner"
            aria-hidden="true"
          />
        ) : null}
        {startableServices.length > 0 || runningServices.length === 0 ? (
          <button
            type="button"
            className="project-services-bulk"
            disabled={commandsDisabled || startableServices.length === 0}
            onClick={() =>
              onStartServices(section.projectId, startableServices)
            }
          >
            {s.startAllServices}
          </button>
        ) : null}
        {runningServices.length > 0 ? (
          <button
            type="button"
            className="project-services-bulk"
            disabled={commandsDisabled}
            onClick={() => onStopServices(section.projectId, runningServices)}
          >
            {s.stopAllServices}
          </button>
        ) : null}
      </span>
    );
  };

  const list = (section: (typeof orderedSections)[number]) => (
    <ul className="project-services-list">
      {section.services.map((service) => {
        const key = projectServiceKey(section.projectId, service.id);
        const selected = key === selectedServiceKey;
        const status = section.statusFor(service.id);
        const pending = pendingServiceKeys.has(key);
        const running = status?.state === "running";
        const branch = section.serviceBranches[service.id];
        const calls = section.serviceCalls?.[service.id]?.join(", ");
        const launchable = section.launchableServiceIds.has(service.id);
        const commandsDisabled = disabled || section.disconnected;
        const toggleAvailable =
          !section.disconnected && (running || launchable);
        const restartAvailable = !section.disconnected && launchable;
        const stateLabel = pending
          ? s.servicePending
          : running
            ? s.serviceRunning
            : status?.state === "exited"
              ? s.serviceStopped
              : s.serviceReady;
        return (
          <li className={selected ? "is-selected" : undefined} key={key}>
            <button
              type="button"
              className="project-services-service-select"
              aria-current={selected ? "true" : undefined}
              aria-pressed={selected}
              aria-label={s.showServiceLogs(service.label)}
              onClick={() => onServiceChange(section.projectId, service.id)}
            >
              <span className="project-services-service-title">
                <span className="project-services-state-icon">
                  {pending ? (
                    <LoaderCircle
                      size={13}
                      className="app-loading-spinner"
                      role="status"
                      aria-label={stateLabel}
                    />
                  ) : (
                    <span
                      className={`agent-status-dot is-${status?.state ?? "idle"}`}
                      aria-hidden="true"
                    />
                  )}
                </span>
                <span className="project-services-service-name">
                  {service.label}
                </span>
              </span>
              <span className="project-services-service-meta">
                <span className="project-services-status">
                  {stateLabel}
                  {!pending &&
                  status?.state === "exited" &&
                  status.exitCode !== null
                    ? ` · ${s.serviceExitCode(status.exitCode)}`
                    : null}
                </span>
                {service.port ? (
                  <span className="project-services-port">
                    {s.servicePort(service.port)}
                  </span>
                ) : null}
              </span>
              {/* Own line so a long branch keeps the full row width before it gets cut. */}
              {branch || calls ? (
                <span className="project-services-service-meta">
                  {branch ? (
                    <span className="project-services-branch" title={branch}>
                      <GitBranch size={11} aria-hidden="true" />
                      <span>{branch}</span>
                    </span>
                  ) : null}
                  {calls ? (
                    <span
                      className="project-services-calls"
                      title={s.taskServiceCalls(calls)}
                    >
                      {s.taskServiceCalls(calls)}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </button>
            <div className="project-services-actions">
              {service.url
                ? (() => {
                    const browser = !!browserServiceUrl(service.url);
                    const action = browser ? onOpenUrl : onShowQr;
                    if (!action) return null;
                    const label = browser
                      ? s.openServiceUrl(service.label)
                      : s.showServiceQr(service.label);
                    return (
                      <IconButton
                        size="small"
                        aria-label={label}
                        title={label}
                        disabled={disabled || section.disconnected || !running}
                        onClick={() => action(section.projectId, service)}
                      >
                        {browser ? <ExternalLink /> : <QrCode />}
                      </IconButton>
                    );
                  })()
                : null}
              <IconButton
                size="small"
                className={`project-services-toggle${running ? " is-running" : ""}${toggleAvailable ? " is-operation-lockable" : ""}`}
                aria-label={
                  running
                    ? s.stopService(service.label)
                    : s.startService(service.label)
                }
                title={
                  running
                    ? s.stopService(service.label)
                    : s.startService(service.label)
                }
                disabled={
                  commandsDisabled || pending || (!running && !launchable)
                }
                onClick={() =>
                  running
                    ? onStopServices(section.projectId, [service])
                    : onStartServices(section.projectId, [service])
                }
              >
                {running ? <Square /> : <Play />}
              </IconButton>
              <IconButton
                size="small"
                className={`project-services-restart${restartAvailable ? " is-operation-lockable" : ""}`}
                aria-label={s.restartService(service.label)}
                title={s.restartService(service.label)}
                disabled={commandsDisabled || pending || !launchable}
                onClick={() => onRestartService(section.projectId, service)}
              >
                <RefreshCw />
              </IconButton>
            </div>
          </li>
        );
      })}
    </ul>
  );

  const disconnectedSection = sections.find((section) => section.disconnected);
  return (
    <section className="project-services-panel" aria-label={s.services}>
      {disconnectedSection ? (
        <div className="project-services-disconnected" role="status">
          <span>{s.servicesDisconnected}</span>
          {connectAction?.(disconnectedSection.projectId, "small")}
        </div>
      ) : null}
      {orphanLabels.length > 0 && onStopOrphans ? (
        <div className="project-services-disconnected" role="status">
          <span>{s.orphanRunsNotice(orphanLabels.join(", "))}</span>
          <Button
            size="small"
            disabled={disabled}
            onClick={() => setConfirmingOrphans(true)}
          >
            {s.stopOrphanRuns}
          </Button>
        </div>
      ) : null}
      {confirmingOrphans && onStopOrphans
        ? createPortal(
            <ConfirmationDialog
              title={s.stopOrphanRunsTitle}
              description={s.stopOrphanRunsDescription}
              cancelLabel={s.cancel}
              closeLabel={s.cancel}
              confirmLabel={s.stopOrphanRuns}
              confirmDisabled={disabled}
              onCancel={() => setConfirmingOrphans(false)}
              onConfirm={() => {
                setConfirmingOrphans(false);
                onStopOrphans();
              }}
            >
              <ul className="project-services-orphans">
                {orphanLabels.map((label, index) => (
                  <li key={index}>{label}</li>
                ))}
              </ul>
            </ConfirmationDialog>,
            document.body,
          )
        : null}

      <div className="project-services-body">
        <div className="project-services-list-pane">
          <header className="project-services-header">
            <strong>{s.services}</strong>
            {grouped || !orderedSections[0] ? null : bulk(orderedSections[0])}
          </header>
          <div className="project-services-scroll">
            {grouped
              ? orderedSections.map((section) => (
                  <section
                    className="project-services-section"
                    aria-label={section.projectName}
                    key={section.projectId}
                  >
                    <header className="project-services-section-header">
                      <span className="project-services-section-title">
                        <span>{section.projectName}</span>
                        {section.portOffset ? (
                          <span
                            className="project-services-port-offset"
                            title={s.taskPortOffset(section.portOffset)}
                          >
                            +{section.portOffset}
                          </span>
                        ) : null}
                      </span>
                      {bulk(section)}
                    </header>
                    {list(section)}
                  </section>
                ))
              : orderedSections.map(list)}
          </div>
        </div>
        <section
          className="project-services-logs"
          aria-label={`${s.serviceLogs} · ${selectedService?.label ?? ""}`}
        >
          {terminal ?? (
            <EmptyState
              fill
              headingLevel={3}
              icon={<TerminalSquare />}
              title={s.serviceNoLogs}
              description={s.serviceNoLogsDescription}
            />
          )}
        </section>
      </div>
    </section>
  );
}
