import { ChevronRight, type LucideIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  commandSections,
  rankCommands,
  type CommandMatch,
  type PaletteEntry,
} from "../domain/commandPalette";
import { isImeComposing, listNavigation } from "../domain/keyboard";
import { useI18n } from "../i18n";
import { chordKeys } from "./shortcutKeys";
import { DialogOverlay, DialogSurface } from "./ui/Dialog";
import { Input } from "./ui/Input";
import { useDismissibleLayer } from "./ui/useDismissibleLayer";
import "./agents/QuickOpenDialog.css";
import "./CommandPalette.css";

export type PaletteCommand = PaletteEntry & {
  icon: LucideIcon;
  chord?: string;
  run: () => void;
};

export function highlight(label: string, ranges: [number, number][]) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    parts.push(
      label.slice(at, start),
      <mark key={start}>{label.slice(start, end)}</mark>,
    );
    at = end;
  }
  parts.push(label.slice(at));
  return parts;
}

export function CommandPalette({
  commands,
  recent,
  onClose,
  onRun,
}: {
  commands: readonly PaletteCommand[];
  recent: readonly string[];
  onClose: () => void;
  onRun: (command: PaletteCommand) => void;
}) {
  const { t } = useI18n();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const surfaceRef = useDismissibleLayer<HTMLElement>(true, onClose);
  const filtering = query.trim() !== "";
  const sections = filtering ? [] : commandSections(commands, recent);
  const matches: CommandMatch<PaletteCommand>[] = filtering
    ? rankCommands(commands, query)
    : sections.flatMap((section) =>
        section.commands.map((command) => ({ command, ranges: [] })),
      );
  const activeIndex = Math.max(
    0,
    matches.findIndex((match) => match.command.id === activeId),
  );
  const active = matches[activeIndex]?.command;

  useEffect(() => {
    document
      .getElementById(`${listId}-option-${activeIndex}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, query, listId]);

  function option({ command, ranges }: CommandMatch<PaletteCommand>) {
    const index = matches.findIndex((match) => match.command === command);
    const Icon = command.icon;
    const keys = command.chord ? chordKeys(command.chord, t) : null;
    return (
      <div
        aria-selected={index === activeIndex}
        className="command-palette-option"
        id={`${listId}-option-${index}`}
        key={command.id}
        role="option"
        onClick={() => onRun(command)}
        onMouseEnter={() => setActiveId(command.id)}
      >
        <Icon size={14} aria-hidden="true" />
        <span className="command-palette-label">
          <strong>{highlight(command.label, ranges)}</strong>
          {filtering ? (
            <span>{t(`commandPalette.group.${command.group}`)}</span>
          ) : null}
        </span>
        {keys ? (
          <kbd className="command-palette-chord" aria-label={keys.label}>
            {keys.caps.map((cap, capIndex) => (
              <kbd key={capIndex}>{cap}</kbd>
            ))}
          </kbd>
        ) : null}
      </div>
    );
  }

  return (
    <DialogOverlay className="quick-open-overlay">
      <DialogSurface
        aria-label={t("commandPalette.title")}
        className="quick-open-dialog"
        ref={surfaceRef}
      >
        <Input
          autoComplete="off"
          aria-activedescendant={
            active ? `${listId}-option-${activeIndex}` : undefined
          }
          aria-autocomplete="list"
          aria-controls={active ? listId : undefined}
          aria-expanded={!!active}
          autoFocus
          className="quick-open-input"
          placeholder={t("commandPalette.placeholder")}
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
            const move = listNavigation(event.key, matches.length);
            if (move) {
              event.preventDefault();
              setActiveId(matches[move(activeIndex)].command.id);
            } else if (event.key === "Enter" && active) {
              event.preventDefault();
              onRun(active);
            }
          }}
        />
        <div className="quick-open-results">
          {matches.length === 0 ? (
            <p className="quick-open-status" role="status">
              {t("commandPalette.empty")}
            </p>
          ) : (
            <div
              aria-label={t("commandPalette.title")}
              id={listId}
              role="listbox"
            >
              {filtering
                ? matches.map(option)
                : sections.map(({ group, commands }) => (
                    <div
                      aria-labelledby={`${listId}-${group}`}
                      className="command-palette-section"
                      key={group}
                      role="group"
                    >
                      <div
                        className="command-palette-heading"
                        id={`${listId}-${group}`}
                      >
                        {t(`commandPalette.group.${group}`)}
                      </div>
                      {commands.map((command) =>
                        option({ command, ranges: [] }),
                      )}
                    </div>
                  ))}
            </div>
          )}
        </div>
      </DialogSurface>
    </DialogOverlay>
  );
}
