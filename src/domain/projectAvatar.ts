import {
  designProjectId,
  graphemes,
  overviewGroupId,
  type AgentProject,
} from "./agentSessions";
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

type AvatarItem = Pick<AgentProject, "id" | "color" | "iconDataUrl">;

export function projectAvatarColor(item: Pick<AvatarItem, "id" | "color">) {
  if (item.color) return item.color;
  // An overview hashes its group's id so both show the same color.
  const id = overviewGroupId(item.id) ?? item.id;
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) | 0;
  return avatarColors[Math.abs(hash) % avatarColors.length];
}

export function nextProjectColor({
  projects,
  groups = [],
}: {
  projects: readonly AvatarItem[];
  groups?: readonly AvatarItem[];
}): string {
  const counts = new Map(avatarColors.map((color) => [color, 0]));
  const count = (item: AvatarItem) => {
    if (item.iconDataUrl) return;
    const color = projectAvatarColor(item);
    const used = counts.get(color);
    if (used !== undefined) counts.set(color, used + 1);
  };
  for (const project of projects)
    if (overviewGroupId(project.id) === null) count(project);
  groups.forEach(count);
  return avatarColors.reduce((best, color) =>
    counts.get(color)! < counts.get(best)! ? color : best,
  );
}

type MigratedItem = AvatarItem & Pick<AgentProject, "icon">;

/** Colors to persist for items still showing a computed one, groups then projects, each taking the least used. */
export function missingAvatarColors({
  projects,
  groups = [],
}: {
  projects: readonly MigratedItem[];
  groups?: readonly MigratedItem[];
}) {
  // Overviews show their group's color; Rust rewrites the Design project without one.
  const owned = projects.filter(
    ({ id }) => overviewGroupId(id) === null && id !== designProjectId,
  );
  const assigned: AvatarItem[] = [...owned, ...groups].filter(
    (item) => item.color,
  );
  const colors: { target: "groups" | "projects"; id: string; color: string }[] =
    [];
  for (const [target, items] of [
    ["groups", groups],
    ["projects", owned],
  ] as const)
    for (const item of items) {
      if (item.color || item.icon || item.iconDataUrl) continue;
      const color = nextProjectColor({ projects: assigned });
      assigned.push({ id: item.id, color });
      colors.push({ target, id: item.id, color });
    }
  return colors;
}

export function projectInitial(name: string): string {
  let first = "";
  for (const segment of graphemes(name.trim())) {
    if (/[\p{L}\p{N}]/u.test(segment)) return segment.toLocaleUpperCase();
    first ||= segment;
  }
  return first;
}
