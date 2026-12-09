import { ChevronRight, GitBranchPlus, LayoutGrid } from "lucide-react";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  readPreference,
  writePreference,
} from "../../data/localStoragePreference";
import {
  agentPresets,
  visibleAgentPresets,
  type AgentProject,
} from "../../domain/agentSessions";
import { rankCommands, type CommandMatch } from "../../domain/commandPalette";
import { isImeComposing, listNavigation } from "../../domain/keyboard";
import { useAppSettings } from "../../settings";
import { highlight } from "../CommandPalette";
import { DialogOverlay, DialogSurface } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { useDismissibleLayer } from "../ui/useDismissibleLayer";
import type { AgentProjectGroup } from "./AgentForms";
import { AgentProjectIcon } from "./AgentProjectIcon";
import type { ProjectRailSection } from "./AgentProjectList";
import { AgentProviderIcon } from "./AgentProviderIcon";
import { useAgentStrings } from "./agentStrings";
import "./QuickOpenDialog.css";
import "../CommandPalette.css";
import "./NewSessionDialog.css";

type Preset = (typeof agentPresets)[number];

type Target = {
  id: string;
  label: string;
  group: "sessions";
  keywords?: string;
  section: string | null;
  /** A short explanation under the label, for entries whose name is not self-explanatory. */
  description?: string;
  icon: ReactNode;
  disabled: boolean;
  launch: (preset: Preset) => void;
};

const presetKey = "soreno.agents.new-session-preset.v1";

export function NewSessionDialog({
  sections,
  sessionDisabled,
  groupSessionDisabled,
  groupWorktreeDisabled,
  onSession,
  onGroupSession,
  onGroupWorktree,
  returnFocusRef,
  onClose,
}: {
  /** Non-empty rail sections in rail order. */
  sections: ProjectRailSection[];
  sessionDisabled: (project: AgentProject) => boolean;
  groupSessionDisabled: (group: AgentProjectGroup) => boolean;
  groupWorktreeDisabled: (group: AgentProjectGroup) => boolean;
  onSession: (project: AgentProject, preset: Preset) => void;
  onGroupSession: (group: AgentProjectGroup, preset: Preset) => void;
  /** Opens the new group worktree dialog with the chosen agent. */
  onGroupWorktree: (group: AgentProjectGroup, preset: Preset) => void;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const s = useAgentStrings();
  const { settings } = useAppSettings();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const surfaceRef = useDismissibleLayer<HTMLElement>(true, onClose);
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [executable, setExecutable] = useState(() => readPreference(presetKey));
  const presets = visibleAgentPresets(settings.hiddenAgentPresets);
  // Terminal is never hidden, so an agent hidden since it was stored falls back to a visible one.
  const preset =
    presets.find((candidate) => candidate.executable === executable) ??
    presets[0];

  const grouped = sections.map(({ id, group, projects }) => ({
    id,
    name: group?.name ?? null,
    targets: [
      ...(group
        ? [
            {
              id: `overview:${group.id}`,
              label: s.launchWholeGroup,
              description: s.launchWholeGroupHint(group.projectIds.length),
              group: "sessions" as const,
              keywords: `${group.name} ${s.groupOverview}`,
              section: group.name,
              icon: <LayoutGrid size={14} aria-hidden="true" />,
              disabled: groupSessionDisabled(group),
              launch: (chosen: Preset) => onGroupSession(group, chosen),
            },
            {
              id: `worktree:${group.id}`,
              label: s.newTask,
              description: s.launchWorktreeHint,
              group: "sessions" as const,
              keywords: `${group.name} worktree`,
              section: group.name,
              icon: <GitBranchPlus size={14} aria-hidden="true" />,
              disabled: groupWorktreeDisabled(group),
              launch: (chosen: Preset) => onGroupWorktree(group, chosen),
            },
          ]
        : []),
      ...projects.map((project) => ({
        id: project.id,
        label: project.name,
        group: "sessions" as const,
        keywords: group?.name,
        section: group?.name ?? null,
        icon: <AgentProjectIcon project={project} size={14} />,
        disabled: sessionDisabled(project),
        launch: (chosen: Preset) => onSession(project, chosen),
      })),
    ] satisfies Target[],
  }));
  const filtering = query.trim() !== "";
  const matches: CommandMatch<Target>[] = filtering
    ? rankCommands(
        grouped.flatMap((section) => section.targets),
        query,
      )
    : grouped.flatMap((section) =>
        section.targets.map((command) => ({ command, ranges: [] })),
      );
  const enabled = matches.filter(({ command }) => !command.disabled);
  const activeIndex = Math.max(
    0,
    enabled.findIndex(({ command }) => command.id === activeId),
  );
  const active = enabled[activeIndex]?.command;
  const activeOptionId = active ? `${listId}-${active.id}` : undefined;

  // shortcut: clearing a search keeps the same first option, so it stays offscreen behind a screenful of disconnected projects; add `query` to the deps if that shows up.
  useEffect(() => {
    if (activeOptionId)
      document
        .getElementById(activeOptionId)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [activeOptionId]);

  function launch(target: Target) {
    writePreference(presetKey, preset.executable);
    onClose();
    target.launch(preset);
  }

  function option({ command, ranges }: CommandMatch<Target>) {
    return (
      <div
        aria-disabled={command.disabled || undefined}
        aria-selected={command === active}
        className="command-palette-option"
        id={`${listId}-${command.id}`}
        key={command.id}
        role="option"
        onClick={command.disabled ? undefined : () => launch(command)}
        onMouseEnter={
          command.disabled ? undefined : () => setActiveId(command.id)
        }
      >
        {command.icon}
        <span className="command-palette-label">
          <strong>{highlight(command.label, ranges)}</strong>
          {filtering && command.section ? <span>{command.section}</span> : null}
          {command.description ? (
            <span className="new-session-description">
              {command.description}
            </span>
          ) : null}
        </span>
      </div>
    );
  }

  return (
    <DialogOverlay className="quick-open-overlay">
      <DialogSurface
        aria-label={s.newSession}
        className="quick-open-dialog"
        ref={surfaceRef}
        returnFocusRef={returnFocusRef}
      >
        <Input
          ref={inputRef}
          autoComplete="off"
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          aria-controls={matches.length > 0 ? listId : undefined}
          aria-expanded={matches.length > 0}
          autoFocus
          className="quick-open-input"
          placeholder={s.searchProjects}
          role="combobox"
          spellCheck={false}
          startIcon={<ChevronRight aria-hidden="true" />}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActiveId(null);
          }}
          onKeyDown={(event) => {
            if (isImeComposing(event.nativeEvent)) {
              event.stopPropagation();
              return;
            }
            const move = listNavigation(event.key, enabled.length);
            if (move) {
              event.preventDefault();
              setActiveId(enabled[move(activeIndex)].command.id);
            } else if (event.key === "Enter" && active) {
              event.preventDefault();
              launch(active);
            }
          }}
        />
        <SegmentedControl
          aria-label={s.taskAgent}
          className="new-session-agents"
        >
          {presets.map((candidate) => (
            <SegmentedControlItem
              key={candidate.executable}
              selected={candidate === preset}
              onClick={() => {
                setExecutable(candidate.executable);
                inputRef.current?.focus();
              }}
            >
              <AgentProviderIcon executable={candidate.executable} />
              {candidate.name}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <div className="quick-open-results">
          {matches.length === 0 ? (
            <p className="quick-open-status" role="status">
              {s.noMatchingProject}
            </p>
          ) : (
            <div aria-label={s.newSession} id={listId} role="listbox">
              {filtering
                ? matches.map(option)
                : grouped.map(({ id, name, targets }, index) => (
                    <Fragment key={id}>
                      {/* Ungrouped projects after a group would read as its members. */}
                      {index > 0 && (name || grouped[index - 1].name) ? (
                        <div className="new-session-separator" />
                      ) : null}
                      {name ? (
                        <div
                          aria-labelledby={`${listId}-${id}`}
                          className="command-palette-section"
                          role="group"
                        >
                          <div
                            className="command-palette-heading"
                            id={`${listId}-${id}`}
                          >
                            {name}
                          </div>
                          {targets.map((command) =>
                            option({ command, ranges: [] }),
                          )}
                        </div>
                      ) : (
                        targets.map((command) =>
                          option({ command, ranges: [] }),
                        )
                      )}
                    </Fragment>
                  ))}
            </div>
          )}
        </div>
      </DialogSurface>
    </DialogOverlay>
  );
}
