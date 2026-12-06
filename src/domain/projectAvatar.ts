import { graphemes, overviewGroupId, type AgentProject } from "./agentSessions";
import { paletteColorOptions } from "./palette";

const palette = Object.fromEntries(
  paletteColorOptions.map(({ id, color }) => [id, color]),
);
// Gray is too pale behind a white initial; red, lime and fuchsia are avatar-only.
// Interleaved so consecutive picks differ in hue.
const avatarColors = [
  palette.blue,
  palette.amber,
  palette.purple,
  palette.green,
  palette.pink,
  palette.teal,
  "#d64545",
  "#7a9a2e",
  "#b45cc8",
  palette.terracotta,
];

type AvatarItem = Pick<AgentProject, "id" | "color" | "icon" | "iconDataUrl">;
/** What the rail shows: groups with their member ids, then its project rows. */
export type AvatarRail = {
  groups: readonly (AvatarItem & { projectIds: readonly string[] })[];
  projects: readonly AvatarItem[];
};
type Target = "groups" | "projects";

export function projectAvatarColor(item: Pick<AvatarItem, "id" | "color">) {
  if (item.color) return item.color;
  // An overview hashes its group's id so both show the same color.
  const id = overviewGroupId(item.id) ?? item.id;
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) | 0;
  return avatarColors[Math.abs(hash) % avatarColors.length];
}

function countColors(items: readonly AvatarItem[]) {
  const counts = new Map(avatarColors.map((color) => [color, 0]));
  for (const item of items) {
    if (item.iconDataUrl || (item.icon && !item.color)) continue;
    const color = projectAvatarColor(item);
    const used = counts.get(color);
    if (used !== undefined) counts.set(color, used + 1);
  }
  return counts;
}

// Least used among the neighbors, ties broken by the least used on the whole rail.
function leastUsed(near: readonly AvatarItem[], all: readonly AvatarItem[]) {
  const nearCounts = countColors(near);
  const allCounts = countColors(all);
  return avatarColors.reduce((best, color) =>
    (nearCounts.get(color)! - nearCounts.get(best)! ||
      allCounts.get(color)! - allCounts.get(best)!) < 0
      ? color
      : best,
  );
}

// A group's neighbors are itself and its members; otherwise the groups and ungrouped projects.
function neighborhood<T extends AvatarItem>(
  rail: {
    groups: readonly (T & { projectIds: readonly string[] })[];
    projects: readonly T[];
  },
  groupId: string | null,
): { target: Target; item: T }[] {
  const group = rail.groups.find(({ id }) => id === groupId);
  if (group)
    return [
      { target: "groups", item: group },
      ...rail.projects
        .filter(({ id }) => group.projectIds.includes(id))
        .map((item) => ({ target: "projects" as const, item })),
    ];
  const grouped = new Set(rail.groups.flatMap(({ projectIds }) => projectIds));
  return [
    ...rail.groups.map((item) => ({ target: "groups" as const, item })),
    ...rail.projects
      .filter(({ id }) => !grouped.has(id))
      .map((item) => ({ target: "projects" as const, item })),
  ];
}

/** Color for a new project in `groupId`, or for a new top-level project or group. */
export function nextProjectColor(rail: AvatarRail, groupId: string | null) {
  return leastUsed(
    neighborhood(rail, groupId).map(({ item }) => item),
    [...rail.groups, ...rail.projects],
  );
}

/** Color for a reset row: unlike its neighbors, and for a group its members too. */
export function resetProjectColor(rail: AvatarRail, id: string) {
  const near = rail.groups.some((group) => group.id === id)
    ? [...neighborhood(rail, null), ...neighborhood(rail, id)]
    : neighborhood(
        rail,
        rail.groups.find(({ projectIds }) => projectIds.includes(id))?.id ??
          null,
      );
  const others = (item: AvatarItem) => item.id !== id;
  return leastUsed(
    near.map(({ item }) => item).filter(others),
    [...rail.groups, ...rail.projects].filter(others),
  );
}

/** Colors to persist so rail neighbors never share one: missing or repeated colors (first row kept), or only missing ones. */
export function avatarColorFixes(rail: AvatarRail, onlyMissing = false) {
  const copy = {
    groups: rail.groups.map((group) => ({ ...group })),
    projects: rail.projects.map((project) => ({ ...project })),
  };
  const fixes: { target: Target; id: string; color: string }[] = [];
  // shortcut: top-level rows go groups then projects, not the user's section order, and repeated manual colors outside avatarColors (gray) are kept; follow the rail sections if the wrong row of a pair changes.
  for (const groupId of [null, ...copy.groups.map(({ id }) => id)]) {
    const seen: AvatarItem[] = [];
    const rows = neighborhood(copy, groupId);
    for (const { target, item } of rows) {
      const repeated =
        !onlyMissing &&
        !!item.color &&
        (countColors(seen).get(item.color) ?? 0) > 0;
      if (!item.icon && !item.iconDataUrl && (!item.color || repeated)) {
        // Rows still without a color are about to get one: they do not weigh on the choice.
        // Filling only missing colors keeps later rows, so they count too.
        item.color = leastUsed(
          onlyMissing
            ? rows.map(({ item }) => item).filter(({ color }) => color)
            : seen,
          [...copy.groups, ...copy.projects].filter(({ color }) => color),
        );
        fixes.push({ target, id: item.id, color: item.color });
      }
      seen.push(item);
    }
  }
  return fixes;
}

export function projectInitial(name: string): string {
  let first = "";
  for (const segment of graphemes(name.trim())) {
    if (/[\p{L}\p{N}]/u.test(segment)) return segment.toLocaleUpperCase();
    first ||= segment;
  }
  return first;
}
