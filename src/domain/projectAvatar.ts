import { graphemes, overviewGroupId, type AgentProject } from "./agentSessions";
import { paletteColorOptions } from "./palette";

// Gray is too pale behind a white initial.
const avatarColors = paletteColorOptions
  .filter((option) => option.id !== "gray")
  .map((option) => option.color);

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

export function projectInitial(name: string): string {
  let first = "";
  for (const segment of graphemes(name.trim())) {
    if (/[\p{L}\p{N}]/u.test(segment)) return segment.toLocaleUpperCase();
    first ||= segment;
  }
  return first;
}
