import { agentProviderOf } from "./agentSessions";
import { compareDate } from "./dateTime";
import { designReadingOrder } from "./designCanvas";
import { fitTitle } from "./kanbanAgent";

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
  /** Named by Soreno: the first prompt renames the board. */
  autoNamed: boolean;
};

/** What a board's hidden agent launches with; null keeps the CLI's own. */
export type DesignLaunch = Pick<DesignBoard, "effort" | "model">;

// Reasoning levels both design CLIs accept; the backend maps each to its CLI's option.
export const designEfforts = ["low", "medium", "high", "xhigh", "max"];

// Claude Code aliases, each following its family's newest version.
const CLAUDE_MODELS = [
  { value: "fable", label: "Fable" },
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" },
];

/** Models a design agent launches with, the current one kept when the CLI no longer lists it; null for other agents. */
export function designModelOptions(
  executable: string,
  codexModels: readonly { id: string; displayName: string }[],
  current: string | null,
) {
  const provider = agentProviderOf(executable);
  const models =
    provider === "claude"
      ? CLAUDE_MODELS
      : provider === "codex"
        ? codexModels.map(({ id, displayName }) => ({
            value: id,
            label: displayName,
          }))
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

/** What a canvas gesture changes; html and title belong to the agent. */
export type DesignFrameGeometry = Pick<
  DesignFrame,
  "boardId" | "id" | "x" | "y" | "width" | "height" | "z"
>;

export type DesignTarget =
  | { kind: "board" }
  | { kind: "frame"; frameId: string }
  | { kind: "element"; frameId: string; selector: string; outerHTML: string };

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

export function designPrompt(
  text: string,
  frames: readonly DesignFrame[],
  target: DesignTarget,
): string {
  const frame =
    target.kind === "board"
      ? undefined
      : frames.find((item) => item.id === target.frameId);
  const lines = [
    "Soreno design request:",
    text.trim(),
    "",
    "Frames on the board:",
    ...(frames.length
      ? designReadingOrder(frames).map(
          (item) =>
            `- ${item.id} "${item.title}" ${Math.round(item.width)}x${Math.round(item.height)}`,
        )
      : ["(none yet)"]),
    "",
    "Change only what is asked and keep everything else identical; for an existing frame, start from its current HTML in <id>.html of the Soreno frames folder named in your instructions and edit a copy.",
  ];
  if (!frame) lines.push("Target: the whole board.");
  else if (target.kind === "element")
    lines.push(
      `Target: the element \`${target.selector}\` in frame ${frame.id} (current HTML in ${frame.id}.html of the Soreno frames folder). Its outerHTML:`,
      "```html",
      target.outerHTML,
      "```",
    );
  else
    lines.push(
      `Target: frame ${frame.id} (current HTML in ${frame.id}.html of the Soreno frames folder).`,
    );
  const body = lines.join("\n");
  if (new TextEncoder().encode(body).length > DESIGN_PROMPT_MAX_BYTES)
    throw new DesignPromptTooLargeError();
  return body;
}

/** Frames attached to an agent's launch as `design-<frameId>.html`, the user's instructions as `instructions.md`. */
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

const BRANCH_SLUG_LIMIT = 60;

/** Like the backend's issue branches: folded ASCII, bounded at a word boundary. */
export function designBranchName(boardName: string): string {
  const slug = boardName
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
  return bounded ? `design-${bounded}` : "design";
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

const BOARD_NAME_COST_LIMIT = 120;

const INSTRUCTIONS_LINE =
  "\nUser instructions: see the attached instructions.md and follow them.";

/**
 * Within the Kanban launch budget: the screens and their files are listed in the attached
 * `design-board.md`, the user's instructions travel as `instructions.md`.
 */
export function designLaunchPrompt(
  boardName: string,
  withInstructions = false,
): string {
  // Windows PowerShell launchers reject arguments holding `"` (legacy_powershell_args_safe).
  const name = fitTitle(
    boardName.trim().replace(/"/g, "'"),
    BOARD_NAME_COST_LIMIT,
  );
  return `Design board “${name}” from Soreno: implement its screens in this project.${withInstructions ? INSTRUCTIONS_LINE : ""}\nStart from the attached design-board.md: it lists the screens, links their HTML/CSS/JS mockups and says how to implement them.`;
}
