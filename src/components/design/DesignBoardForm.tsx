import { useEffect, useId, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  readPreference,
  writePreference,
} from "../../data/localStoragePreference";
import { listCodexModels, type CodexModel } from "../../data/codexApi";
import {
  agentLaunchPresets,
  agentProviderOf,
  type AgentProject,
} from "../../domain/agentSessions";
import {
  designEfforts,
  designModelOptions,
  type DesignBoard,
} from "../../domain/design";
import { useI18n } from "../../i18n";
import { useAppSettings } from "../../settings";
import { FormDialog } from "../agents/AgentForms";
import { AgentProjectIcon } from "../agents/AgentProjectIcon";
import { AgentProviderIcon } from "../agents/AgentProviderIcon";
import { useAgentStrings } from "../agents/agentStrings";
import { kanbanProjectOptions } from "../kanban/KanbanIssueFieldControls";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";

// The CLIs that resume their conversation with a changed reasoning level or model.
const designPresets = agentLaunchPresets.filter(({ executable }) =>
  ["claude", "codex"].includes(executable),
);

// The last new board's project, agent, model and reasoning, preselected for the next one.
const DEFAULTS_KEY = "soreno.design.boardDefaults.v1";
type DesignBoardDefaults = {
  projectId?: unknown;
  executable?: unknown;
  model?: unknown;
  effort?: unknown;
};

function readDefaults(): DesignBoardDefaults {
  try {
    return JSON.parse(readPreference(DEFAULTS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export type DesignBoardFormValues = {
  name: string;
  /** No name typed: the first prompt names the board. */
  autoNamed: boolean;
  projectId: string | null;
  executable: string;
  /** Null keeps the agent's configured reasoning level. */
  effort: string | null;
  /** Null keeps the agent's configured model. */
  model: string | null;
};

/** A design agent's reasoning and model choices, `""` keeping the CLI's own; no models for other agents. */
export function useDesignLaunchOptions(
  executable: string,
  model: string | null,
) {
  const { t } = useI18n();
  const { thinkingLevels } = useAgentStrings().conversation;
  const codex = agentProviderOf(executable) === "codex";
  const [codexModels, setCodexModels] = useState<CodexModel[]>([]);
  // shortcut: the local Codex cache only, so a Codex board on an SSH or WSL project without one offers only the default model; list models in the board's environment if users hit it.
  useEffect(() => {
    if (codex) void listCodexModels().then(setCodexModels);
  }, [codex]);
  const models = designModelOptions(executable, codexModels, model);
  return {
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
  onCancel: () => void;
  onSubmit: (values: DesignBoardFormValues) => void;
}) {
  const { t } = useI18n();
  const { thinking, model: modelLabel } = useAgentStrings().conversation;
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
  const { effortOptions, modelOptions } = useDesignLaunchOptions(
    executable,
    model || null,
  );

  return createPortal(
    <FormDialog
      title={board ? t("design.editTitle") : t("design.newBoard")}
      submitLabel={board ? t("design.save") : t("design.create")}
      busy={pending}
      pending={pending}
      submitDisabled={!!board && !name.trim()}
      returnFocusRef={returnFocusRef}
      onCancel={onCancel}
      onSubmit={() => {
        const typed = name.trim();
        if (!board)
          writePreference(
            DEFAULTS_KEY,
            JSON.stringify({
              projectId: fixedProject?.id ?? projectId,
              executable,
              model,
              effort,
            }),
          );
        onSubmit({
          name: typed || t("design.untitled"),
          autoNamed: !board && !typed,
          projectId: fixedProject?.id ?? (projectId || null),
          executable,
          effort: effort || null,
          model: model || null,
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
              />
            </>
          ) : null}
          <label htmlFor={`${id}-effort`}>{thinking}</label>
          <Select
            id={`${id}-effort`}
            value={effort}
            options={effortOptions}
            onValueChange={setEffort}
          />
        </>
      )}
    </FormDialog>,
    document.body,
  );
}
