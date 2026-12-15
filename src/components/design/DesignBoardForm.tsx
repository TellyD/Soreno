import { useEffect, useId, useMemo, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  readPreference,
  writePreference,
  writeStoredJson,
} from "../../data/localStoragePreference";
import { ompModels } from "../../data/agentConversationApi";
import { listCodexModels } from "../../data/codexApi";
import { agentConversationModels } from "../../domain/agentConversation";
import {
  agentLaunchPresets,
  agentProviderOf,
  designProjectId,
  type AgentProject,
} from "../../domain/agentSessions";
import {
  designEfforts,
  designModelOptions,
  type DesignBoard,
  type DesignLaunch,
  type DesignModelOption,
} from "../../domain/design";
import { useBackendErrorFormatter } from "../../hooks/useBackendErrorFormatter";
import { useI18n } from "../../i18n";
import { useAppSettings } from "../../settings";
import { FormDialog } from "../agents/AgentForms";
import { AgentProjectIcon } from "../agents/AgentProjectIcon";
import { modelSelectOptions } from "../agents/AgentConversationComposer";
import { AgentProviderIcon } from "../agents/AgentProviderIcon";
import { useAgentStrings } from "../agents/agentStrings";
import { kanbanProjectOptions } from "../kanban/KanbanIssueFieldControls";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { DesignSkills } from "./DesignSkills";

// The CLIs that resume their conversation with a changed reasoning level or model.
const designPresets = agentLaunchPresets.filter(({ executable }) =>
  ["claude", "codex", "omp"].includes(executable),
);

// The last new board's project, agent, model and reasoning, preselected for the next one.
const DEFAULTS_KEY = "soreno.design.boardDefaults.v1";
type DesignBoardDefaults = {
  projectId?: unknown;
  executable?: unknown;
  model?: unknown;
  effort?: unknown;
  ompSkills?: unknown;
};

function readDefaults(): DesignBoardDefaults {
  try {
    return JSON.parse(readPreference(DEFAULTS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function rememberDesignSkills(ompSkills: string[]) {
  writeStoredJson(DEFAULTS_KEY, { ...readDefaults(), ompSkills });
}

export type DesignBoardFormValues = {
  name: string;
  /** No name typed: the first prompt names the board. */
  autoNamed: boolean;
  projectId: string | null;
  executable: string;
  launch: DesignLaunch;
};

/** A design agent's reasoning and model choices, `""` keeping the CLI's own; no models for other agents. */
export function useDesignLaunchOptions(
  executable: string,
  model: string | null,
  /** Where OMP lists its models, with that project's configuration. */
  projectId: string,
  /** An SSH project not reached yet: OMP lists its models once it connects. */
  dormant: boolean,
) {
  const { t } = useI18n();
  const formatError = useBackendErrorFormatter();
  const { thinkingLevels, modelSearch, noModel } =
    useAgentStrings().conversation;
  const provider = agentProviderOf(executable);
  const notConnected = provider === "omp" && dormant;
  const ompProject = provider === "omp" && !dormant ? projectId : null;
  const source = provider === "codex" ? "codex" : ompProject;
  const [listed, setListed] = useState<
    | { source: string; models: DesignModelOption[] }
    | { source: string; error: unknown }
    | null
  >(null);
  useEffect(() => {
    // shortcut: the local Codex cache only, so a Codex board on an SSH or WSL project without one offers only the default model; list models in the board's environment if users hit it.
    const request =
      provider === "codex"
        ? listCodexModels().then((models) =>
            models.map(({ id, displayName }) => ({
              value: id,
              label: displayName,
            })),
          )
        : ompProject
          ? ompModels(ompProject).then((value) =>
              modelSelectOptions(agentConversationModels(value)),
            )
          : null;
    if (!request || !source) return;
    let current = true;
    request.then(
      (models) => {
        if (current) setListed({ source, models });
      },
      (error: unknown) => {
        if (current) setListed({ source, error });
      },
    );
    return () => {
      current = false;
    };
  }, [provider, ompProject, source]);
  const loaded = listed && listed.source === source ? listed : null;
  // Per project even while it is unreachable, so a disconnection keeps the name.
  const cacheSource =
    provider === "codex" ? "codex" : provider === "omp" ? projectId : null;
  const labelKey =
    cacheSource && model
      ? `soreno.design.modelLabel:${provider}:${cacheSource}:${model}`
      : null;
  const catalog = loaded && "models" in loaded ? loaded.models : null;
  const listedLabel = catalog?.find(({ value }) => value === model)?.label;
  // Codex names a model by its id when it has none: not a name to keep.
  const listedName = listedLabel !== model ? listedLabel : undefined;
  // A valid catalog without the model: its remembered name may be stale.
  const missing = !!catalog && listedLabel === undefined;
  useEffect(() => {
    if (labelKey && (listedName || missing))
      writePreference(labelKey, listedName ?? null);
  }, [labelKey, listedName, missing]);

  // Keep the selected name across board openings, never a stale list of available models.
  const cachedLabel = useMemo(
    () =>
      listedName || missing || !labelKey ? null : readPreference(labelKey),
    [listedName, missing, labelKey],
  );
  // Still loading, with no name to show: the picker shows only the status, so the form must not send it.
  const modelHidden = !!(source && !loaded && model && !cachedLabel);
  const models = catalog
    ? designModelOptions(
        executable,
        cachedLabel && listedLabel === model
          ? catalog.map((option) =>
              option.value === model
                ? { ...option, label: cachedLabel }
                : option,
            )
          : catalog,
        model,
      )
    : model && cachedLabel
      ? [{ value: model, label: cachedLabel }]
      : modelHidden
        ? []
        : designModelOptions(executable, [], model);
  // `omp models` takes seconds: say it is loading, or why it failed, rather than offering only the default.
  const status = notConnected
    ? { label: t("design.modelsNotConnected") }
    : !source
      ? null
      : !loaded
        ? { label: t("design.modelsLoading") }
        : "error" in loaded
          ? {
              label: t("design.modelsUnavailable"),
              description: formatError(loaded.error),
            }
          : null;
  // No model name holds a NUL: this value never matches one.
  const statusValue = modelHidden && model ? model : "\0status";
  return {
    notConnected,
    modelHidden,
    // Codex and OMP list every model their providers serve.
    modelSearch:
      provider === "claude"
        ? undefined
        : { placeholder: modelSearch, empty: noModel },
    effortOptions: [
      { value: "", label: t("design.effortDefault") },
      ...designEfforts.map((level) => ({
        value: level,
        label: thinkingLevels[level],
      })),
    ],
    modelOptions: models && [
      { value: "", label: t("design.modelDefault") },
      ...models,
      ...(status ? [{ value: statusValue, disabled: true, ...status }] : []),
    ],
  };
}

/** New board or edit, portalled above the board's stacked toolbar, drawer and prompt bar. */
export function DesignBoardForm({
  board,
  projects,
  fixedProject,
  overviewProjectIds = new Set<string>(),
  pending,
  returnFocusRef,
  dormantProjectIds = [],
  onConnectProject,
  onCancel,
  onSubmit,
}: {
  /** Edits this board; creates one when absent. */
  board?: DesignBoard;
  /** Projects a new board can pick, besides none. */
  projects: readonly AgentProject[];
  /** Group overviews among `projects`, listed first. */
  overviewProjectIds?: ReadonlySet<string>;
  /** A new board's project, shown instead of the picker. */
  fixedProject?: AgentProject;
  pending: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** SSH projects not reached yet; the form offers to connect one. */
  dormantProjectIds?: readonly string[];
  onConnectProject?: (projectId: string) => Promise<void>;
  onCancel: () => void;
  onSubmit: (values: DesignBoardFormValues) => void;
}) {
  const { t } = useI18n();
  const s = useAgentStrings();
  const { thinking, model: modelLabel } = s.conversation;
  const { settings } = useAppSettings();
  const id = useId();
  const shown = designPresets.filter(
    ({ executable }) => !settings.hiddenAgentPresets.includes(executable),
  );
  const presets = shown.length ? shown : designPresets;
  const [defaults] = useState(readDefaults);
  const [name, setName] = useState(board?.name ?? "");
  // The picker's choice only: a fixed project is read at submit, as it may change while open.
  const [projectId, setProjectId] = useState(() =>
    projects.some((project) => project.id === defaults.projectId)
      ? (defaults.projectId as string)
      : "",
  );
  const [executable, setExecutable] = useState<string>(
    () =>
      presets.find((preset) => preset.executable === defaults.executable)
        ?.executable ?? presets[0].executable,
  );
  const [model, setModel] = useState(() =>
    defaults.executable === executable && typeof defaults.model === "string"
      ? defaults.model
      : "",
  );
  const [effort, setEffort] = useState(
    () => designEfforts.find((level) => level === defaults.effort) ?? "",
  );
  const [ompSkills, setOmpSkills] = useState<string[]>(() =>
    Array.isArray(defaults.ompSkills)
      ? defaults.ompSkills.filter((name) => typeof name === "string")
      : [],
  );
  const targetProject = fixedProject?.id ?? (projectId || null);
  // shortcut: a new board without a project lists OMP models from the Design project, missing until a first such board exists; list them locally if users hit it.
  const launchProjectId = targetProject ?? designProjectId;
  const {
    notConnected,
    modelHidden,
    modelSearch,
    effortOptions,
    modelOptions,
  } = useDesignLaunchOptions(
    // Renaming shows no launch options: no `omp models` run for it.
    board ? "" : executable,
    model || null,
    launchProjectId,
    dormantProjectIds.includes(launchProjectId),
  );
  const [connecting, setConnecting] = useState(false);

  return createPortal(
    <FormDialog
      title={board ? t("design.renameTitle") : t("design.newBoard")}
      submitLabel={board ? t("design.save") : t("design.create")}
      busy={pending}
      pending={pending}
      submitDisabled={(!!board && !name.trim()) || modelHidden}
      returnFocusRef={returnFocusRef}
      onCancel={onCancel}
      onSubmit={() => {
        const typed = name.trim();
        if (!board)
          writeStoredJson(DEFAULTS_KEY, {
            projectId: targetProject,
            executable,
            model,
            effort,
            ompSkills: executable === "omp" ? ompSkills : defaults.ompSkills,
          });
        onSubmit({
          name: typed || t("design.untitled"),
          autoNamed: !board && !typed,
          projectId: targetProject,
          executable,
          launch: {
            effort: effort || null,
            model: model || null,
            skills: executable === "omp" ? ompSkills : [],
          },
        });
      }}
    >
      {board ? null : (
        <p className="agent-form-hint">{t("design.newBoardDescription")}</p>
      )}
      <label htmlFor={`${id}-name`}>
        {board ? t("design.field.name") : t("design.field.nameOptional")}
      </label>
      <Input
        id={`${id}-name`}
        maxLength={100}
        value={name}
        placeholder={board ? undefined : t("design.namePlaceholder")}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {board ? null : (
        <>
          {fixedProject ? (
            <>
              <span className="design-dialog-label">
                {t("design.field.project")}
              </span>
              <span className="design-dialog-value">
                <AgentProjectIcon project={fixedProject} size={14} />
                {fixedProject.name}
              </span>
            </>
          ) : (
            <>
              <label htmlFor={`${id}-project`}>
                {t("design.field.project")}
              </label>
              <Select
                id={`${id}-project`}
                value={projectId}
                options={[
                  { value: "", label: t("design.noProject") },
                  ...kanbanProjectOptions(
                    projects,
                    projects,
                    overviewProjectIds,
                    t("kanban.project.local"),
                    t("kanban.project.overview"),
                  ),
                ]}
                onValueChange={setProjectId}
              />
            </>
          )}
          <label htmlFor={`${id}-agent`}>{t("design.field.agent")}</label>
          <Select
            id={`${id}-agent`}
            value={executable}
            options={presets.map((preset) => ({
              value: preset.executable,
              label: preset.name,
              icon: (
                <AgentProviderIcon executable={preset.executable} size={14} />
              ),
            }))}
            onValueChange={(value) => {
              setExecutable(value);
              setModel("");
            }}
          />
          {modelOptions ? (
            <>
              <label htmlFor={`${id}-model`}>{modelLabel}</label>
              <Select
                id={`${id}-model`}
                value={model}
                options={modelOptions}
                onValueChange={setModel}
                search={modelSearch}
              />
              {notConnected && onConnectProject ? (
                <p className="agent-form-hint design-dialog-connect">
                  {t("design.modelsConnectHint")}
                  <Button
                    size="small"
                    disabled={connecting}
                    aria-busy={connecting || undefined}
                    onClick={() => {
                      setConnecting(true);
                      void onConnectProject(launchProjectId).finally(() =>
                        setConnecting(false),
                      );
                    }}
                  >
                    {connecting ? s.connecting : s.connect}
                  </Button>
                </p>
              ) : null}
            </>
          ) : null}
          <label htmlFor={`${id}-effort`}>{thinking}</label>
          <Select
            id={`${id}-effort`}
            value={effort}
            options={effortOptions}
            onValueChange={setEffort}
          />
          {executable === "omp" ? (
            <DesignSkills
              projectId={targetProject}
              value={ompSkills}
              onChange={setOmpSkills}
              disabled={pending || notConnected}
            />
          ) : null}
        </>
      )}
    </FormDialog>,
    document.body,
  );
}
