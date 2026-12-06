import { Folder, Folders } from "lucide-react";
import { overviewGroupId, type AgentProject } from "../../domain/agentSessions";
import { projectAvatarColor, projectInitial } from "../../domain/projectAvatar";
import { useAppSettings } from "../../settings";
import { findAppearanceIcon } from "../appearanceIcons";

export function AgentProjectIcon({
  project,
  size,
  group = !!project && overviewGroupId(project.id) !== null,
}: {
  project:
    | Pick<AgentProject, "id" | "name" | "color" | "icon" | "iconDataUrl">
    | undefined;
  size: number;
  // Picks the group folder icon when initials are off; defaults to true for an overview.
  group?: boolean;
}) {
  const { projectInitialIconsEnabled } = useAppSettings().settings;
  if (project?.iconDataUrl) {
    return (
      <img
        className="agent-project-icon"
        src={project.iconDataUrl}
        alt=""
        width={size}
        height={size}
      />
    );
  }
  const initial =
    projectInitialIconsEnabled && project && !project.icon
      ? projectInitial(project.name)
      : "";
  if (project && initial) {
    // CSS draws the letter so it stays out of the row's text content.
    return (
      <span
        className="agent-project-initial"
        aria-hidden="true"
        data-initial={initial}
        style={{
          width: size,
          height: size,
          fontSize: Math.round(size * 0.62),
          background: projectAvatarColor(project),
        }}
      />
    );
  }
  const Icon =
    findAppearanceIcon(project?.icon)?.icon ?? (group ? Folders : Folder);
  return <Icon size={size} color={project?.color ?? undefined} />;
}
