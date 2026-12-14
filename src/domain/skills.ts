export type SkillScope = "global" | "project";

type SkillSource = {
  lockName: string;
  source: string;
  sourceType: string;
  sourceUrl: string | null;
};

export type SkillSummary = {
  name: string;
  description: string | null;
};

export type InstalledSkill = SkillSummary & {
  title: string;
  source: SkillSource | null;
};

export type SkillInventory = {
  skills: InstalledSkill[];
};

export function filterSkills<T extends SkillSummary & Partial<InstalledSkill>>(
  skills: T[],
  query: string,
): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return skills;
  return skills.filter((skill) =>
    [skill.title, skill.name, skill.description, skill.source?.source].some(
      (value) => value?.toLocaleLowerCase().includes(needle),
    ),
  );
}
