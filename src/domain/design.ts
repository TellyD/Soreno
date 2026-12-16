import { agentProviderOf } from "./agentSessions";
import { compareDate } from "./dateTime";

export type DesignBoard = {
  id: string;
  name: string;
  projectId: string | null;
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  /** The hidden agent's reasoning level; null keeps the CLI's own. */
  effort: string | null;
  /** The hidden agent's model; null keeps the CLI's own. */
  model: string | null;
  /** Only OMP designers use this allowlist; an empty selection disables skills. */
  skills: string[];
  /** Named by Soreno: the first prompt renames the board. */
  autoNamed: boolean;
};

/** What a board's hidden agent launches with; null keeps the CLI's own. */
export type DesignLaunch = Pick<DesignBoard, "effort" | "model" | "skills">;

// Reasoning levels every design CLI accepts; the backend maps each to its CLI's option.
export const designEfforts = ["low", "medium", "high", "xhigh", "max"];

// Claude Code aliases, each following its family's newest version.
const CLAUDE_MODELS = [
  { value: "fable", label: "Fable" },
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" },
];

export type DesignModelOption = {
  value: string;
  label: string;
  description?: string;
};

/** Models a design agent launches with, the current one kept when the CLI no longer lists it; null for other agents. */
export function designModelOptions(
  executable: string,
  /** The models Codex or OMP lists. */
  listed: readonly DesignModelOption[],
  current: string | null,
) {
  const provider = agentProviderOf(executable);
  const models =
    provider === "claude"
      ? CLAUDE_MODELS
      : provider === "codex" || provider === "omp"
        ? listed
        : null;
  if (!models) return null;
  return current && !models.some(({ value }) => value === current)
    ? [...models, { value: current, label: current }]
    : models;
}

export const designBoardSortFields = ["updated", "created", "name"] as const;
export type DesignBoardSortField = (typeof designBoardSortFields)[number];
/** Not reversed: newest first, or A to Z. */
export type DesignBoardSort = {
  field: DesignBoardSortField;
  reversed: boolean;
};

export function sortDesignBoards(
  boards: readonly DesignBoard[],
  { field, reversed }: DesignBoardSort,
  locale: string,
): DesignBoard[] {
  const compare = (left: DesignBoard, right: DesignBoard) =>
    field === "name"
      ? left.name.localeCompare(right.name, locale, {
          numeric: true,
          sensitivity: "base",
        })
      : field === "created"
        ? compareDate(right.createdAt, left.createdAt)
        : compareDate(right.updatedAt, left.updatedAt);
  return [...boards].sort((left, right) =>
    reversed ? compare(right, left) : compare(left, right),
  );
}

export type DesignFrame = {
  boardId: string;
  id: string;
  title: string;
  html: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  updatedAt: string;
};

/** A prompt the user sent, or a reply of the board's agent with the frames it wrote that turn. */
export type DesignConversationEntry = {
  id: string;
  role: "user" | "agent";
  text: string;
  frameIds: string[];
};

/** Geometry gestures are independent of HTML edits and agent-written titles. */
export type DesignFrameGeometry = Pick<
  DesignFrame,
  "boardId" | "id" | "x" | "y" | "width" | "height" | "z"
>;

export type DesignTarget =
  | { kind: "board" }
  | { kind: "frame"; frameIds: readonly string[] }
  | { kind: "element"; frameId: string; selector: string; outerHTML: string };

/** The frames a target covers, in board order; deleted ones drop out. */
export function designTargetFrames(
  frames: readonly DesignFrame[],
  target: DesignTarget,
): DesignFrame[] {
  if (target.kind === "board") return [];
  const ids = target.kind === "frame" ? target.frameIds : [target.frameId];
  return frames.filter((frame) => ids.includes(frame.id));
}

/** Images a board's agent reads, as `soreno design frame asset` imports them, with the extension naming a pasted one. */
export const DESIGN_IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

/** A pasted clipboard image as a draft file, named after its type; an unsupported type keeps a bare name for the refusal. */
export function designClipboardFile(blob: Blob) {
  const extension = DESIGN_IMAGE_TYPES[blob.type];
  return new File([blob], extension ? `image.${extension}` : "image", {
    type: blob.type,
  });
}

// Pi and OMP reject curly quotes in paths; the asset importer also checks the extension.
export function designTransferFile(file: File) {
  const dot = file.name.lastIndexOf(".");
  const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
  const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  const imageExtension = DESIGN_IMAGE_TYPES[file.type];
  const kept =
    !imageExtension ||
    extension === imageExtension ||
    (imageExtension === "jpg" && extension === "jpeg");
  const ascii = (value: string) =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 100);
  const suffix = kept ? ascii(extension) : imageExtension;
  const name = (ascii(stem) || "file") + (suffix ? `.${suffix}` : "");
  return name === file.name
    ? file
    : new File([file], name, {
        type: file.type,
        lastModified: file.lastModified,
      });
}

/** The agent message channel's limit, checked in bytes before sending. */
const DESIGN_PROMPT_MAX_BYTES = 64 * 1024;
export class DesignPromptTooLargeError extends Error {}

/** The draft with each `[Image #n]` replaced by the nth image's path; images without a marker follow the text. */
export function designDraftText(text: string, paths: readonly string[]) {
  const placed = new Set<string>();
  const inline = text.replace(/\[Image #(\d+)\]/g, (marker, n: string) => {
    const path = paths[Number(n) - 1];
    if (path === undefined) return marker;
    placed.add(n);
    return path;
  });
  const rest = paths.filter((_, index) => !placed.has(String(index + 1)));
  return [inline.trim(), ...rest].filter(Boolean).join(" ");
}

/** The designer reads the board with the CLI; a one-line request is typed into its prompt as is. */
export function designPrompt(
  text: string,
  frames: readonly DesignFrame[],
  target: DesignTarget,
): string {
  const request = text.trim();
  const targeted = designTargetFrames(frames, target);
  const parts = [`Soreno design request: ${request}`];
  if (!targeted.length) parts.push("Target: the whole board.");
  else if (target.kind === "element")
    parts.push(
      `Target: the element \`${target.selector}\` in frame ${target.frameId} (current HTML: \`soreno design frame show -- ${target.frameId}\`). Its outerHTML:\n\`\`\`html\n${target.outerHTML}\n\`\`\``,
    );
  else
    parts.push(
      `Target: ${targeted.length > 1 ? "frames" : "frame"} ${targeted
        .map(
          ({ id }) =>
            `${id} (current HTML: \`soreno design frame show -- ${id}\`)`,
        )
        .join(", ")}.`,
    );
  const body = parts.join(
    request.includes("\n") || target.kind === "element" ? "\n\n" : " ",
  );
  if (new TextEncoder().encode(body).length > DESIGN_PROMPT_MAX_BYTES)
    throw new DesignPromptTooLargeError();
  return body;
}

/** Turned by the backend into an `instructions.md` attachment: the frames to implement and the user's instructions. */
export type DesignLaunchFrames = {
  boardId: string;
  frameIds: string[];
  instructions: string | null;
};

export type DesignAgentRequest = {
  board: Pick<DesignBoard, "id" | "name">;
  /** The frames to implement, in reading order. */
  frames: readonly DesignFrame[];
  /** What the user wants done with the design; may be empty. */
  instructions: string;
  projectId: string;
  executable: string;
  presetName: string;
  worktree: boolean;
  /** False keeps the Design board on screen while the session starts in the rail. */
  open: boolean;
};

const BRANCH_SLUG_LIMIT = 40;

/** Like the backend's issue branches: folded ASCII bounded at a word boundary, then the board's id,
 *  so two boards whose names fold alike never share a worktree. */
export function designBranchName(
  board: Pick<DesignBoard, "id" | "name">,
): string {
  const slug = board.name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cut = slug.lastIndexOf("-", BRANCH_SLUG_LIMIT);
  const bounded =
    slug.length > BRANCH_SLUG_LIMIT
      ? slug.slice(0, cut > 0 ? cut : BRANCH_SLUG_LIMIT)
      : slug;
  // Board ids are lowercase hex (`random_id`), already valid in a branch name.
  return ["design", bounded, board.id].filter(Boolean).join("-");
}

// Mirrors `validate_session`, in UTF-8 bytes.
const SESSION_NAME_MAX_BYTES = 256;
const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/** `<board> · <preset>`, the board name cut on a character so the whole fits the backend's limit. */
export function designAgentSessionName(
  boardName: string,
  presetName: string,
): string {
  const suffix = ` · ${presetName}`;
  let room = SESSION_NAME_MAX_BYTES - utf8Length(suffix);
  let name = "";
  for (const char of boardName.trim()) {
    room -= utf8Length(char);
    if (room < 0) break;
    name += char;
  }
  return `${name.trimEnd()}${suffix}`;
}

const BOARD_TITLE_MAX = 60;

/** A board name from its first prompt: one line without image markers, cut on a word. */
export function designBoardTitle(prompt: string): string {
  const chars = Array.from(
    prompt
      .replace(/\[Image #\d+\]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (chars.length <= BOARD_TITLE_MAX) return chars.join("");
  const cut = chars.slice(0, BOARD_TITLE_MAX - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space >= cut.length / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// Mirrors the backend's cap on instructions.md, in UTF-8 bytes.
const INSTRUCTIONS_MAX_BYTES = 16 * 1024;

/** Whether the backend will accept these launch instructions; checked before anything is created. */
export function designInstructionsAccepted(instructions: string): boolean {
  const text = instructions.trim();
  return !text.includes("\0") && utf8Length(text) <= INSTRUCTIONS_MAX_BYTES;
}

/** The screens and the user's instructions travel in the attached `instructions.md`. */
export function designLaunchPrompt(boardName: string): string {
  // Windows PowerShell launchers reject arguments holding `"` (legacy_powershell_args_safe).
  const name = boardName.trim().replace(/"/g, "'");
  return `Design board “${name}” from Soreno: implement its screens in this project. Start from the attached instructions.md: it lists the screens to implement; read each with \`soreno design frame show -- <id>\`.`;
}
