import type { agentPresets } from "../../domain/agentSessions";
import { Select } from "../ui/Select";
import { AgentProviderIcon } from "./AgentProviderIcon";
import { useAgentStrings } from "./agentStrings";

type Preset = (typeof agentPresets)[number];

export function AgentPresetSelect({
  presets,
  preset,
  onChange,
}: {
  presets: readonly Preset[];
  preset: Preset | undefined;
  onChange: (executable: string) => void;
}) {
  const s = useAgentStrings();
  return (
    <Select
      aria-label={s.taskAgent}
      value={preset?.executable ?? ""}
      valueLabel={preset ? undefined : s.chooseAgent}
      startIcon={preset && <AgentProviderIcon executable={preset.executable} />}
      options={presets.map(({ executable, name }) => ({
        value: executable,
        label: name,
        icon: <AgentProviderIcon executable={executable} />,
      }))}
      onValueChange={onChange}
    />
  );
}
