export const commandGroups = [
  "views",
  "display",
  "notes",
  "sessions",
  "search",
  "app",
] as const;
export type CommandGroup = (typeof commandGroups)[number];

export type PaletteEntry = {
  id: string;
  label: string;
  group: CommandGroup;
  keywords?: string;
};

export type CommandMatch<T> = { command: T; ranges: [number, number][] };

const recentLimit = 3;

// One folded character per source character, so match ranges index the label.
function fold(text: string) {
  let folded = "";
  for (const char of text) {
    const base = char.normalize("NFD")[0].toLowerCase()[0];
    folded += char.length === 2 ? base + char[1] : base;
  }
  return folded;
}

function matchLabel(
  label: string,
  query: string,
): { rank: number; ranges: [number, number][] } | null {
  const folded = fold(label);
  const first = folded.indexOf(query);
  if (first >= 0) {
    let word = first;
    while (word > 0 && !/[\s’'(-]/.test(folded[word - 1]))
      word = folded.indexOf(query, word + 1);
    const index = word >= 0 ? word : first;
    return {
      rank: index === 0 ? 4 : word >= 0 ? 3 : 2,
      ranges: [[index, index + query.length]],
    };
  }
  const ranges: [number, number][] = [];
  let next = 0;
  for (let at = 0; at < folded.length && next < query.length; at++) {
    if (folded[at] !== query[next]) continue;
    const last = ranges[ranges.length - 1];
    if (last?.[1] === at) last[1] = at + 1;
    else ranges.push([at, at + 1]);
    next++;
  }
  return next === query.length ? { rank: 1, ranges } : null;
}

/** Label start, then word start, substring, letters in order, keywords; ties keep group then catalog order. */
export function rankCommands<T extends PaletteEntry>(
  commands: readonly T[],
  query: string,
): CommandMatch<T>[] {
  const folded = fold(query.trim().normalize("NFC"));
  return commands
    .flatMap((command, index) => {
      const match =
        matchLabel(command.label, folded) ??
        (command.keywords && fold(command.keywords).includes(folded)
          ? { rank: 0, ranges: [] }
          : null);
      return match ? [{ command, index, ...match }] : [];
    })
    .sort(
      (a, b) =>
        b.rank - a.rank ||
        commandGroups.indexOf(a.command.group) -
          commandGroups.indexOf(b.command.group) ||
        a.index - b.index,
    )
    .map(({ command, ranges }) => ({ command, ranges }));
}

/** Recent commands first, then every group in order, without repeating a recent one. */
export function commandSections<T extends PaletteEntry>(
  commands: readonly T[],
  recent: readonly string[],
): { group: CommandGroup | "recent"; commands: T[] }[] {
  const recentCommands = recent.flatMap((id) =>
    commands.filter((command) => command.id === id),
  );
  return [
    { group: "recent" as const, commands: recentCommands },
    ...commandGroups.map((group) => ({
      group,
      commands: commands.filter(
        (command) => command.group === group && !recent.includes(command.id),
      ),
    })),
  ].filter((section) => section.commands.length > 0);
}

export function rememberCommand(recent: readonly string[], id: string) {
  return [id, ...recent.filter((other) => other !== id)].slice(0, recentLimit);
}

export function parseRecentCommands(stored: string | null): string[] {
  try {
    const value: unknown = JSON.parse(stored ?? "[]");
    return Array.isArray(value)
      ? value
          .filter((id): id is string => typeof id === "string")
          .slice(0, recentLimit)
      : [];
  } catch {
    return [];
  }
}
