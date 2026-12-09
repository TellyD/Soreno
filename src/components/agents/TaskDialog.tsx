import { Check, LoaderCircle, X } from "lucide-react";
import { useId, useState, type RefObject } from "react";
import {
  visibleAgentPresets,
  visibleIssueAgentPresets,
  type agentPresets,
  type AgentProject,
  type AgentTask,
  type AgentTaskInput,
} from "../../domain/agentSessions";
import {
  resolveServices,
  type ResolvedService,
} from "../../domain/projectServices";
import { useLastAgentPreset } from "../../hooks/useKanbanController";
import { useProjectServices } from "../../hooks/useProjectServices";
import { useAppSettings } from "../../settings";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { DialogOverlay, DialogSurface } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { useDismissibleLayer } from "../ui/useDismissibleLayer";
import type { AgentProjectGroup } from "./AgentForms";
import { AgentProjectIcon } from "./AgentProjectIcon";
import { AgentProviderIcon } from "./AgentProviderIcon";
import { useAgentStrings } from "./agentStrings";
import { branchFolderName, splitRoot } from "./GitWorktreeDialog";
import "./TaskDialog.css";

export type TaskRequest = {
  input: AgentTaskInput;
  preset: (typeof agentPresets)[number];
  startServices: boolean;
};

/** Mirrors the backend: the smallest multiple of 100 no other task of the group uses. */
export function nextTaskPortOffset(tasks: readonly AgentTask[]) {
  const used = new Set(tasks.map((task) => task.portOffset));
  let offset = 100;
  while (used.has(offset)) offset += 100;
  return offset;
}

export function TaskDialog({
  group,
  members,
  tasks,
  branches,
  disconnectedProjectIds,
  pending,
  error,
  returnFocusRef,
  issue,
  executable: initialExecutable,
  onCancel,
  onEdit,
  onCreate,
}: {
  group: AgentProjectGroup;
  /** Group members, in group order. */
  members: AgentProject[];
  /** The group's existing tasks. */
  tasks: readonly AgentTask[];
  branches: Readonly<Record<string, string | null>>;
  disconnectedProjectIds?: readonly string[];
  pending: boolean;
  /** A failed creation: the draft stays, to edit or retry. */
  error: string | null;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** A Kanban issue the task is for: prefills the draft, then its agent starts in the task. */
  issue?: { branch: string; subtitle: string; executable: string };
  /** The agent picked before opening, e.g. in the new session launcher. */
  executable?: string;
  onCancel: () => void;
  onEdit: () => void;
  onCreate: (request: TaskRequest) => void;
}) {
  const s = useAgentStrings();
  const { settings } = useAppSettings();
  // An issue agent needs an executable: no Terminal, as the issue picker.
  const presets: readonly (typeof agentPresets)[number][] = issue
    ? visibleIssueAgentPresets(settings.hiddenAgentPresets)
    : visibleAgentPresets(settings.hiddenAgentPresets);
  const titleId = useId();
  const branchId = useId();
  const parentId = useId();
  const folderId = useId();
  const [id] = useState(() => crypto.randomUUID());
  const [branch, setBranch] = useState(issue?.branch ?? "");
  const [repositoryIds, setRepositoryIds] = useState<string[]>([]);
  const [parent, setParent] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [lastPreset, setLastPreset] = useLastAgentPreset();
  const [executable, setExecutable] = useState<string>(
    issue?.executable ??
      [initialExecutable, lastPreset]
        .map((candidate) =>
          presets.find((item) => item.executable === candidate),
        )
        .find(Boolean)?.executable ??
      presets[0]?.executable ??
      "",
  );
  const [startServices, setStartServices] = useState(true);
  const projectServices = useProjectServices(members, disconnectedProjectIds);
  const ref = useDismissibleLayer<HTMLElement>(true, () => {
    if (!pending) onCancel();
  });

  const picked = members.filter((member) => repositoryIds.includes(member.id));
  const anchor = picked[0] ?? members[0];
  const parentPath =
    parent ?? (anchor ? splitRoot(anchor.path).parentPath : "");
  const folderName = folder ?? branchFolderName(branch.trim());
  const separator =
    parentPath.includes("\\") && !parentPath.includes("/") ? "\\" : "/";
  const taskFolder = `${parentPath.replace(/[\\/]+$/, "")}${separator}${folderName}`;
  const offset = nextTaskPortOffset(tasks);
  const manifests = members.flatMap((member) => {
    const manifest = projectServices.stateOf(member).manifest;
    return manifest && manifest.services.length > 0 ? [manifest] : [];
  });
  // A missing manifest means no services; an unreadable one would silently drop its services and callers.
  const unreadable = members.flatMap((member) => {
    const { manifest, error } = projectServices.stateOf(member);
    return error && !manifest ? [{ member, error }] : [];
  });
  // shortcut: a base port pushed past 65535 by the task offset is counted but never started; surface ResolvedService.unlaunchable in the dialog if real manifests reach it.
  const resolved = manifests.flatMap((manifest) =>
    resolveServices(manifest, {
      offset,
      worktreePaths: Object.fromEntries(
        picked.map((project) => [
          project.path,
          `${taskFolder}${separator}${splitRoot(project.path).folderName}`,
        ]),
      ),
      excluded: [],
    }),
  );
  const code = resolved.filter(({ role }) => role === "task-code");
  const shared = resolved.filter(({ role }) => role === "shared");
  const preset =
    presets.find((item) => item.executable === executable) ?? presets[0];
  // Until the manifests are read the relaunched set is empty, which would drop the switch's intent.
  const servicesPending =
    startServices &&
    (unreadable.length > 0 ||
      members.some((member) => projectServices.stateOf(member).loading));
  const disabled =
    pending ||
    !!error ||
    !branch.trim() ||
    picked.length === 0 ||
    !parentPath.trim() ||
    !folderName.trim() ||
    !preset ||
    servicesPending;

  const submit = () => {
    setLastPreset(preset!.executable);
    onCreate({
      input: {
        id,
        groupId: group.id,
        branch: branch.trim(),
        parentPath: parentPath.trim(),
        folderName: folderName.trim(),
        sourceProjectIds: picked.map((project) => project.id),
        excludedServices: [],
      },
      preset: preset!,
      startServices: startServices && code.length > 0,
    });
  };

  const port = ({ sourceService, service }: ResolvedService) => (
    <span className="task-dialog-service-port">
      {sourceService.port === undefined ? (
        s.taskServiceNoPort
      ) : (
        <>
          {sourceService.port} → <b>{service.port ?? "—"}</b>
        </>
      )}
    </span>
  );

  const service = (item: ResolvedService) => (
    <div className="task-dialog-service" key={item.service.id}>
      <span className="task-dialog-service-lock">
        <Check size={14} aria-hidden="true" />
      </span>
      <span className="task-dialog-service-name">
        <strong>{item.service.label}</strong>
      </span>
      {port(item)}
    </div>
  );

  return (
    <DialogOverlay>
      <DialogSurface
        className="form-dialog task-dialog"
        ref={ref}
        returnFocusRef={returnFocusRef}
        aria-labelledby={titleId}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled) submit();
          }}
        >
          <header>
            <div>
              <h2 id={titleId}>{error ? s.taskCreateFailed : s.newTask}</h2>
              <p>{issue?.subtitle ?? group.name}</p>
            </div>
            <IconButton
              aria-label={s.cancel}
              disabled={pending}
              onClick={onCancel}
            >
              <X />
            </IconButton>
          </header>
          <fieldset className="form-dialog-body" disabled={pending || !!error}>
            <label htmlFor={branchId}>{s.taskBranch}</label>
            <Input
              id={branchId}
              autoFocus
              spellCheck={false}
              value={branch}
              onChange={(event) => setBranch(event.currentTarget.value)}
            />
            <div className="task-dialog-folder">
              <span>
                <label htmlFor={parentId}>{s.taskParent}</label>
                <Input
                  id={parentId}
                  spellCheck={false}
                  value={parentPath}
                  onChange={(event) => setParent(event.currentTarget.value)}
                />
              </span>
              <span>
                <label htmlFor={folderId}>{s.taskFolder}</label>
                <Input
                  id={folderId}
                  spellCheck={false}
                  value={folderName}
                  onChange={(event) => setFolder(event.currentTarget.value)}
                />
              </span>
            </div>
            <p className="task-dialog-hint" title={taskFolder}>
              {taskFolder}
            </p>
            <div className="task-dialog-label-row">
              <span>{s.taskRepositories}</span>
              <span>
                {picked.length > 0
                  ? s.taskRepositoriesSelected(picked.length)
                  : s.taskRepositoriesHint}
              </span>
            </div>
            <div className="task-dialog-repositories">
              {members.map((member) => (
                <label key={member.id} className="task-dialog-repository">
                  <Checkbox
                    checked={repositoryIds.includes(member.id)}
                    onCheckedChange={(checked) =>
                      setRepositoryIds((current) =>
                        checked
                          ? members
                              .map((item) => item.id)
                              .filter(
                                (item) =>
                                  item === member.id || current.includes(item),
                              )
                          : current.filter((item) => item !== member.id),
                      )
                    }
                  />
                  <AgentProjectIcon project={member} size={15} />
                  <strong className="task-dialog-repository-name">
                    {member.name}
                  </strong>
                  {branches[member.id] ? (
                    <span className="task-dialog-repository-branch">
                      {branches[member.id]}
                    </span>
                  ) : null}
                </label>
              ))}
            </div>
            <span className="task-dialog-label-row">{s.taskAgent}</span>
            <Select
              aria-label={s.taskAgent}
              value={preset?.executable ?? ""}
              startIcon={
                preset ? (
                  <AgentProviderIcon executable={preset.executable} />
                ) : undefined
              }
              options={presets.map((item) => ({
                value: item.executable,
                label: item.name,
                icon: <AgentProviderIcon executable={item.executable} />,
              }))}
              onValueChange={setExecutable}
            />
            {manifests.length > 0 || unreadable.length > 0 ? (
              <>
                <div className="task-dialog-label-row">
                  <span>{s.taskEnvironment}</span>
                  <span>{s.taskPorts(offset)}</span>
                </div>
                <div className="task-dialog-environment">
                  <label className="task-dialog-switch">
                    <span className="task-dialog-switch-text">
                      <strong>{s.taskServicesSwitch}</strong>
                    </span>
                    <Switch
                      checked={startServices}
                      onCheckedChange={setStartServices}
                    />
                  </label>
                  {startServices && unreadable.length > 0 ? (
                    <div className="task-dialog-environment-error" role="alert">
                      <p>
                        {s.taskServicesManifestFailed(
                          unreadable
                            .map(({ member }) => member.name)
                            .join(", "),
                        )}
                      </p>
                      {unreadable.map(({ member, error }) => (
                        <p key={member.id}>{error}</p>
                      ))}
                      <Button size="small" onClick={projectServices.retry}>
                        {s.retry}
                      </Button>
                    </div>
                  ) : code.length === 0 ? (
                    <p className="task-dialog-environment-empty">
                      {picked.length > 0
                        ? s.taskServicesNone
                        : s.taskServicesPick}
                    </p>
                  ) : startServices ? (
                    <div className="task-dialog-services">
                      <span className="task-dialog-services-label">
                        {s.taskServicesCode}
                      </span>
                      {code.map(service)}
                      {shared.length > 0 ? (
                        <p className="task-dialog-services-shared">
                          {s.taskServicesShared(
                            shared
                              .map(({ service }) => service.label)
                              .join(", "),
                          )}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}
            {error ? (
              <p className="task-dialog-error" role="alert">
                {error}
              </p>
            ) : null}
          </fieldset>
          <footer>
            <span className="task-dialog-summary">
              {picked.length > 0
                ? s.taskFooter(picked.length, startServices ? code.length : 0)
                : null}
            </span>
            {error ? (
              <>
                <Button onClick={onEdit}>{s.editTask}</Button>
                <Button
                  variant="primary"
                  disabled={servicesPending}
                  onClick={submit}
                >
                  {s.retry}
                </Button>
              </>
            ) : (
              <>
                <Button disabled={pending} onClick={onCancel}>
                  {s.cancel}
                </Button>
                <Button
                  aria-busy={pending || undefined}
                  type="submit"
                  variant="primary"
                  disabled={disabled}
                  startIcon={
                    pending ? (
                      <LoaderCircle className="app-loading-spinner" />
                    ) : undefined
                  }
                >
                  {issue ? s.createTaskAndStartAgent : s.createTask}
                </Button>
              </>
            )}
          </footer>
        </form>
      </DialogSurface>
    </DialogOverlay>
  );
}
