import { expect, it } from "vitest";
import {
  commandSections,
  parseRecentCommands,
  rankCommands,
  rememberCommand,
  type PaletteEntry,
} from "./commandPalette";

const commands: PaletteEntry[] = [
  {
    id: "settings",
    label: "Ouvrir les paramètres",
    group: "app",
    keywords: "réglages",
  },
  { id: "close", label: "Fermer l’onglet de session", group: "sessions" },
  { id: "next", label: "Session suivante", group: "sessions" },
  { id: "issue", label: "Afficher l’issue de la session", group: "display" },
  { id: "theme", label: "Passer au thème sombre", group: "display" },
  { id: "tasks", label: "Vue des tâches", group: "views" },
];
const ids = (query: string) =>
  rankCommands(commands, query).map(({ command }) => command.id);

it.each([
  // Label start, then word starts by group then catalog order.
  ["sess", ["next", "issue", "close"]],
  // A later word start beats an earlier substring.
  ["a", ["issue", "theme", "tasks", "next", "settings"]],
  // Accents and case are ignored.
  ["THEME", ["theme"]],
  ["the\u0300me", ["theme"]],
  ["reglages", ["settings"]],
  // Letters in order rank after any contiguous match.
  ["psb", ["theme"]],
  ["exporter", []],
])("ranks %s", (query, expected) => {
  expect(ids(query)).toEqual(expected);
});

it("highlights matched letters in the original label", () => {
  const [match] = rankCommands(commands, "thème");
  expect(match.ranges).toEqual([[10, 15]]);
  expect(rankCommands(commands, "psb")[0].ranges).toEqual([
    [0, 1],
    [2, 3],
    [19, 20],
  ]);
});

it("lists recent commands first without repeating them in their group", () => {
  expect(
    commandSections(commands, ["next", "gone"]).map(({ group, commands }) => [
      group,
      commands.map(({ id }) => id),
    ]),
  ).toEqual([
    ["recent", ["next"]],
    ["views", ["tasks"]],
    ["display", ["issue", "theme"]],
    ["sessions", ["close"]],
    ["app", ["settings"]],
  ]);
});

it("keeps the three latest distinct commands", () => {
  expect(rememberCommand(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
  expect(rememberCommand(["a", "b", "c"], "d")).toEqual(["d", "a", "b"]);
  expect(parseRecentCommands('["a", 1, "b", "c", "d"]')).toEqual([
    "a",
    "b",
    "c",
  ]);
  expect(parseRecentCommands("{")).toEqual([]);
  expect(parseRecentCommands('{"a":1}')).toEqual([]);
});
