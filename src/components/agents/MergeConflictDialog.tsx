import { useState } from "react";
import {
  visibleIssueAgentPresets,
  type AgentLaunchPreset,
  type AgentProvider,
  type AgentSession,
} from "../../domain/agentSessions";
import {
  mergeConflictAgent,
  type GitMergeConflict,
} from "../../domain/mergeConflictAgent";
import { useLastAgentPreset } from "../../hooks/useKanbanController";
import { useAppSettings } from "../../settings";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { AgentPresetSelect } from "./AgentPresetSelect";
import { useAgentStrings } from "./agentStrings";

export function MergeConflictDialog({
  conflict,
  sessions,
  lastAgent,
  disabled,
  onCancel,
  onConfirm,
}: {
  conflict: GitMergeConflict;
  sessions: readonly AgentSession[];
  lastAgent: AgentProvider | null;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: (agent: AgentLaunchPreset) => void;
}) {
  const s = useAgentStrings();
  const { settings } = useAppSettings();
  const presets = visibleIssueAgentPresets(settings.hiddenAgentPresets);
  const [lastPreset] = useLastAgentPreset();
  const [executable, setExecutable] = useState(
    () => mergeConflictAgent(sessions, presets, lastAgent) ?? lastPreset,
  );
  const preset = presets.find((item) => item.executable === executable);

  return (
    <ConfirmationDialog
      title={s.resolveConflictsWithAgent}
      description={s.mergeConflictDescription(conflict.branch, conflict.base)}
      cancelLabel={s.cancel}
      closeLabel={s.cancel}
      confirmLabel={s.startAgent}
      confirmVariant="primary"
      confirmDisabled={disabled || !preset}
      onCancel={onCancel}
      onConfirm={() => preset && onConfirm(preset)}
    >
      <div className="confirmation-dialog-option">
        <AgentPresetSelect
          presets={presets}
          preset={preset}
          onChange={setExecutable}
        />
      </div>
    </ConfirmationDialog>
  );
}
