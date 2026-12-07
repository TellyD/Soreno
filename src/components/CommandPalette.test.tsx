// @vitest-environment jsdom
import { Moon, Settings, TerminalSquare } from "lucide-react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandPalette, type PaletteCommand } from "./CommandPalette";
import { setInputValue } from "./ui/testInput";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("runs the command picked from the filtered list with the keyboard", async () => {
  const command = (id: string, label: string, icon = TerminalSquare) =>
    ({ id, label, group: "sessions", icon, run: () => {} }) as PaletteCommand;
  const commands = [
    command("new", "Nouvelle session"),
    command("next", "Session suivante"),
    command("theme", "Passer au thème sombre", Moon),
    {
      ...command("settings", "Ouvrir les paramètres", Settings),
      chord: "mod+,",
    },
  ];
  const onRun = vi.fn();
  await act(async () =>
    root.render(
      <CommandPalette
        commands={commands}
        recent={["settings"]}
        onClose={() => {}}
        onRun={onRun}
      />,
    ),
  );
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
  expect(document.activeElement).toBe(input);
  expect(
    document.querySelector('[aria-selected="true"]')?.textContent,
  ).toContain("Ouvrir les paramètres");

  await act(async () => setInputValue(input, "sess"));
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  expect(onRun).toHaveBeenCalledWith(commands[0]);

  await act(async () =>
    root.render(
      <CommandPalette
        commands={commands.slice(1)}
        recent={["settings"]}
        onClose={() => {}}
        onRun={onRun}
      />,
    ),
  );
  expect(
    document.querySelector('[aria-selected="true"]')?.textContent,
  ).toContain("Session suivante");
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  expect(onRun).toHaveBeenLastCalledWith(commands[1]);
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        keyCode: 229,
        bubbles: true,
      }),
    );
  });
  expect(onRun).toHaveBeenCalledTimes(2);

  await act(async () => setInputValue(input, "exporter"));
  expect(document.querySelector('[role="status"]')).not.toBeNull();
  expect(document.querySelector('[role="option"]')).toBeNull();
});
