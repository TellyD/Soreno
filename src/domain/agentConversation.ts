/** Transcript of an OMP conversation session, rebuilt from `omp --mode rpc-ui` records. */

import {
  agentConversationBtwRunning,
  btwTopic,
  withBtwTopic,
  withLatestBtwTurn,
  type AgentConversationBtwTopic,
} from "./agentConversationBtw";
import {
  agentConversationCommands,
  type AgentConversationCommand,
} from "./agentConversationCommands";
import { agentConversationDialog } from "./agentConversationDialogs";
import type {
  AgentConversationForm,
  AgentConversationFormValue,
} from "./agentConversationForm";
import { contentImages } from "./agentConversationAttachments";
import {
  backgroundTasks,
  type AgentConversationBackgroundTask,
} from "./agentConversationBackground";
import { count, isObject, text, type Json } from "./agentConversationRecords";
import { withSubagent } from "./agentConversationSubagents";
import { todoPhases } from "./agentConversationTodos";
import { resultChanges } from "./agentConversationToolResults";

type AgentConversationToolStatus = "pending" | "running" | "done" | "error";

/** OMP's `ImageContent`, without its `type`. */
export type AgentConversationImage = { data: string; mimeType: string };

export type AgentConversationDiffLine = {
  kind: "context" | "added" | "removed" | "gap";
  /** Line number in the file; null for a gap marker. */
  line: number | null;
  text: string;
};

export type AgentConversationFileChange = {
  path: string | null;
  lines: AgentConversationDiffLine[];
};

export type AgentConversationTool = {
  type: "tool";
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** What the model said the call is for. */
  intent: string | null;
  status: AgentConversationToolStatus;
  output: string;
  /** What the call returned besides text, such as a screenshot. */
  images: AgentConversationImage[];
  /** Files an edit or a write changed, as OMP reports them. */
  changes: AgentConversationFileChange[] | null;
  /** Soreno's clock when the run started it; unknown for history. */
  startedAt: number | null;
  durationMs: number | null;
};

export type AgentConversationBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | AgentConversationTool;

type AgentConversationNotice =
  | { kind: "retry"; attempt: number; maxAttempts: number; message: string }
  | {
      kind: "compacted";
      /** OMP's compaction method, such as `handoff`; null when it does not say. */
      method: string | null;
      tokensBefore: number | null;
      tokensAfter: number | null;
      /** What the agent continues from, in Markdown; empty when it is not meant to be read. */
      summary: string;
    }
  | { kind: "error"; message: string }
  /** OMP gives a history too large for one response only while idle. */
  | { kind: "history-deferred" }
  | { kind: "info"; message: string }
  | { kind: "goal"; goal: AgentConversationGoal | null }
  | { kind: "output"; message: string }
  | { kind: "changelog"; markdown: string };

export type AgentConversationEntry =
  | { id: number; role: "user"; text: string; images: AgentConversationImage[] }
  /** A steer drafted by a side question (`/btw`) for the main conversation, not typed by the user. */
  | { id: number; role: "btw"; text: string; images: AgentConversationImage[] }
  /** A message from another agent (a subagent, another OMP session, an advisor) or an extension. */
  | {
      id: number;
      role: "peer";
      /** OMP's id, for the messages it sends twice; empty for the others. */
      messageId: string;
      from: string;
      /** OMP's title of the sending session; empty for other senders. */
      title: string;
      text: string;
      images: AgentConversationImage[];
    }
  /** Background work that reached the agent, often waking it. */
  | {
      id: number;
      role: "background";
      tasks: AgentConversationBackgroundTask[];
      images: AgentConversationImage[];
    }
  | {
      id: number;
      role: "assistant";
      blocks: AgentConversationBlock[];
      streaming: boolean;
      error: string | null;
      aborted: boolean;
    }
  | { id: number; role: "notice"; notice: AgentConversationNotice };

export type AgentConversationAskQuestion = {
  id: string;
  question: string;
  header: string | null;
  options: { label: string; description: string | null }[];
  multi: boolean;
  recommended: number | null;
};

export type AgentConversationDialog =
  | {
      kind: "plan";
      id: string;
      title: string;
      detail: string;
      options: string[];
    }
  | {
      kind: "approval";
      id: string;
      tool: string;
      detail: string;
      options: string[];
      /** The running tool call waiting for this answer. */
      toolCallId: string | null;
      /** True when `toolCallId` encloses the gated call, so it already ran before the wait. */
      nested: boolean;
    }
  | {
      kind: "select";
      id: string;
      approval: boolean;
      title: string;
      /** Text above the question, such as an `ask` form's context for this field. */
      context: string;
      /** OMP 18.20.0: marked options show `marker`; unmarked trailing ones are actions. */
      marker: "radio" | "checkbox" | null;
      options: {
        label: string;
        description: string | null;
        marked: boolean;
        checked: boolean;
      }[];
      /** The option to focus first. */
      initial: number;
    }
  | { kind: "confirm"; id: string; title: string; message: string }
  | {
      kind: "input";
      id: string;
      title: string;
      context: string;
      placeholder: string;
      secret: boolean;
    }
  | {
      kind: "editor";
      id: string;
      title: string;
      context: string;
      prefill: string;
    }
  | { kind: "ask"; id: string; questions: AgentConversationAskQuestion[] }
  | { kind: "form"; id: string; form: AgentConversationForm };

/** The `extension_ui_response` fields answering a dialog, besides its type and id. */
export type AgentConversationDialogAnswer =
  | { value: string }
  | { confirmed: boolean }
  | { cancelled: true }
  | {
      answers: {
        id: string;
        selectedOptions: string[];
        customInput?: string;
      }[];
    }
  | { data: Record<string, AgentConversationFormValue> };

export type AgentConversationModel = {
  provider: string;
  id: string;
  name: string;
  /** The model accepts images in a prompt. */
  images: boolean;
};

type AgentConversationStats = {
  contextTokens: number | null;
  contextWindow: number | null;
  contextPercent: number | null;
  totalTokens: number;
  cost: number | null;
};

export type AgentConversationSubagent = {
  id: string;
  /** OMP's agent definition it runs, such as `task` or `reviewer`. */
  agent: string | null;
  /** The model it runs on, often not the conversation's, without its provider. */
  model: string | null;
  thinkingLevel: string | null;
  index: number;
  description: string | null;
  status: "running" | "completed" | "failed" | "aborted";
  /** What it says it is doing now. */
  activity: string | null;
  toolCount: number;
  tokens: number;
  durationMs: number | null;
  /** The `task` call that started it. */
  parentToolCallId: string | null;
};

export type AgentConversationTodoStatus =
  "pending" | "in_progress" | "completed" | "abandoned" | "blocked";

export type AgentConversationTodoPhase = {
  name: string;
  tasks: { content: string; status: AgentConversationTodoStatus }[];
};

export type AgentConversationQueuedMessage = {
  /** As OMP shows it; `remove_queued_message` takes it verbatim. */
  text: string;
  queue: "steering" | "followUp";
  /** Already steered into the running reply: OMP can no longer take it back. */
  live: boolean;
};

export type AgentConversationState = {
  entries: AgentConversationEntry[];
  nextId: number;
  /** Between `agent_start` and `session_settled`: OMP may still continue on its own. */
  busy: boolean;
  /** No turn runs: only background jobs (a backgrounded `bash`, an async `task`) keep it busy. */
  background: boolean;
  dialogs: AgentConversationDialog[];
  /** Messages typed during a run, waiting for OMP to take them. */
  queued: AgentConversationQueuedMessage[];
  model: AgentConversationModel | null;
  models: AgentConversationModel[];
  /** OMP's slash commands in its order, builtins limited to those that fit the chat. */
  commands: AgentConversationCommand[];
  /** The level chosen, `auto` included, rather than the effort it resolved to. */
  thinkingLevel: string | null;
  thinkingLevels: string[];
  /** OMP 19.1.0 offers per-turn `auto` effort on top of the model's levels. */
  thinkingAuto: boolean;
  /** The preset in use, null for none. Before OMP 19.9.0 only `/modelpreset` reports it: undefined until a switch. */
  modelPreset: string | null | undefined;
  /** OMP 19.9.0 lists the saved presets; null before. */
  modelPresets: string[] | null;
  planMode: boolean;
  extendedContext: boolean;
  computerActive: boolean;
  /** OMP 19.8.7: `waiting` or `paused`, `/loop` takes the next message as the one to repeat. */
  loop: string | null;
  fastMode: "active" | "always" | null;
  advisors:
    | {
        name: string;
        status: string;
        model: AgentConversationModel | null;
      }[]
    | null;
  exit: {
    exitCode: number | null;
    stderr: string;
    /** OMP 19.3.0 refused to resume with a model it can no longer use. */
    modelRestore: string | null;
  } | null;
  /** The user stopped the run: OMP reports the interrupted request as an error. */
  aborting: boolean;
  /** OMP answered `get_messages`: an empty transcript is then a new conversation. */
  historyLoaded: boolean;
  /** OMP reports a compaction, automatic or not. */
  compacting: boolean;
  /** Summary of a manual compaction that ended, until its text brings the method and the token counts. */
  compactedSummary: unknown;
  /** OMP 19.9.0: context usage, in percent, at which it compacts on its own; null when it will not or does not say. */
  compactionPercent: number | null;
  stats: AgentConversationStats | null;
  /** Agents OMP's `task` tool started, by index. */
  subagents: AgentConversationSubagent[];
  /** OMP's todo list, as its `todo` tool last left it. */
  todos: AgentConversationTodoPhase[];
  /** OMP's goal while it is pursued, paused or out of budget. */
  goal: AgentConversationGoal | null;
  /** OMP's side questions (`/btw`), kept outside the transcript, newest first. */
  btw: AgentConversationBtwTopic[];
  /** What the side-question panel shows: one topic, every topic, or nothing. */
  btwView: { topic: string } | "history" | null;
};

type AgentConversationGoal = { objective: string; status: string };

export type AgentConversationRecord = Record<string, unknown> & {
  type?: unknown;
};

/** A past OMP conversation of the project; mirrors `ConversationHistoryEntry` in Rust. */
export type AgentConversationHistoryEntry = {
  path: string;
  /** Its title, else its first message; null when neither is known. */
  title: string | null;
  /** Milliseconds since the Unix epoch. */
  modified: number;
  /** The conversation OMP holds. */
  current: boolean;
  /** The other Soreno session that holds or links it, by name: it cannot be deleted. */
  usedBy?: string;
};

/** One page of the resume picker; mirrors `ConversationHistoryPage` in Rust. */
export type AgentConversationHistoryPage = {
  entries: AgentConversationHistoryEntry[];
  /** Older conversations remain past this page. */
  more: boolean;
};

export const initialAgentConversationState: AgentConversationState = {
  entries: [],
  nextId: 1,
  busy: false,
  background: false,
  dialogs: [],
  queued: [],
  model: null,
  models: [],
  commands: [],
  thinkingLevel: null,
  thinkingLevels: [],
  thinkingAuto: false,
  modelPreset: undefined,
  modelPresets: null,
  planMode: false,
  extendedContext: false,
  computerActive: false,
  loop: null,
  fastMode: null,
  advisors: null,
  exit: null,
  aborting: false,
  historyLoaded: false,
  compacting: false,
  compactedSummary: null,
  compactionPercent: null,
  stats: null,
  subagents: [],
  todos: [],
  goal: null,
  btw: [],
  btwView: null,
};

function goalOf(value: unknown): AgentConversationGoal | null {
  return isObject(value)
    ? { objective: text(value.objective), status: text(value.status) }
    : null;
}

const loopOf = (value: unknown) =>
  isObject(value) ? text(value.state) || null : null;

// A completed or dropped goal no longer runs: OMP clears it without a later update.
const pursued = (goal: AgentConversationGoal | null) =>
  goal && goal.status !== "complete" && goal.status !== "dropped" ? goal : null;

// Local command output keeps the terminal's colors; the view shows plain text.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(isObject)
    .map((part) => (part.type === "text" ? text(part.text) : ""))
    .join("");
}

function model(value: unknown): AgentConversationModel | null {
  if (!isObject(value) || typeof value.id !== "string") return null;
  return {
    provider: text(value.provider),
    id: value.id,
    name: text(value.name) || value.id,
    images: Array.isArray(value.input) && value.input.includes("image"),
  };
}

/** Models as `get_available_models` and `omp models --json` list them. */
export function agentConversationModels(
  value: unknown,
): AgentConversationModel[] {
  return (Array.isArray(value) ? value : [])
    .map(model)
    .filter((entry): entry is AgentConversationModel => entry !== null);
}

function resultOutput(result: unknown, fallback: string) {
  if (!isObject(result)) return fallback;
  // A read reports the lines it numbered for the model; its details keep them plain.
  const details = isObject(result.details) ? result.details : {};
  const display = isObject(details.displayContent)
    ? details.displayContent.text
    : undefined;
  return typeof display === "string" ? display : contentText(result.content);
}

/** An advisor's notes, each after its severity; null for another message. */
function advisorNotes(details: Json) {
  if (!Array.isArray(details.notes)) return null;
  return details.notes
    .filter(isObject)
    .map((note) => {
      const origin = [text(note.advisor), text(note.severity)]
        .filter(Boolean)
        .join(" · ");
      return origin ? `**${origin}** — ${text(note.note)}` : text(note.note);
    })
    .join("\n\n");
}

function newTool(
  id: unknown,
  name: unknown,
  args: unknown,
  intent: unknown = undefined,
): AgentConversationTool {
  const values = isObject(args) ? args : {};
  return {
    type: "tool",
    id: text(id),
    name: text(name),
    args: values,
    intent: text(intent) || text(values.i) || null,
    status: "pending",
    output: "",
    images: [],
    changes: null,
    startedAt: null,
    durationMs: null,
  };
}

function assistantBlocks(content: unknown): AgentConversationBlock[] {
  if (!Array.isArray(content)) return [];
  return content.filter(isObject).flatMap((part): AgentConversationBlock[] => {
    if (part.type === "text") return [{ type: "text", text: text(part.text) }];
    if (part.type === "thinking")
      return [{ type: "thinking", text: text(part.thinking) }];
    if (part.type === "toolCall")
      return [newTool(part.id, part.name, part.arguments, part.intent)];
    return [];
  });
}

type NewEntry = AgentConversationEntry extends infer Entry
  ? Entry extends AgentConversationEntry
    ? Omit<Entry, "id">
    : never
  : never;

function withEntry(
  state: AgentConversationState,
  entry: NewEntry,
): AgentConversationState {
  return {
    ...state,
    entries: [...state.entries, { ...entry, id: state.nextId }],
    nextId: state.nextId + 1,
  };
}

/** Applies `update` to the tool block `toolCallId` of the latest assistant entry holding it. */
function updateTool(
  state: AgentConversationState,
  toolCallId: string,
  update: (tool: AgentConversationTool) => AgentConversationTool,
): AgentConversationState {
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const entry = state.entries[index];
    if (entry.role !== "assistant") continue;
    const blockIndex = entry.blocks.findIndex(
      (block) => block.type === "tool" && block.id === toolCallId,
    );
    if (blockIndex < 0) continue;
    const blocks = [...entry.blocks];
    blocks[blockIndex] = update(blocks[blockIndex] as AgentConversationTool);
    const entries = [...state.entries];
    entries[index] = { ...entry, blocks };
    return { ...state, entries };
  }
  return state;
}

function toolResult(
  state: AgentConversationState,
  message: Json,
): AgentConversationState {
  return updateTool(state, text(message.toolCallId), (tool) => ({
    ...tool,
    status: message.isError === true ? "error" : "done",
    output: resultOutput(message, tool.output),
    images: contentImages(message.content),
    changes: resultChanges(message.details) ?? tool.changes,
  }));
}

function finishedAssistant(message: Json, aborting = false) {
  const aborted =
    message.stopReason === "aborted" ||
    (aborting && message.stopReason === "error");
  return {
    role: "assistant" as const,
    blocks: assistantBlocks(message.content),
    streaming: false,
    error:
      message.stopReason === "error" && !aborted
        ? text(message.errorMessage) || "Unknown error"
        : null,
    aborted,
  };
}

/** How OMP 19.9.1 announces the end of `/compact` and `/handoff`, by method; "Compaction complete" came before. */
const COMPACTION_LABELS: Record<string, string | null> = {
  "Compaction complete": null,
  Compacted: null,
  "Server compacted": "remote",
  Snapcompacted: "snapcompact",
  "Handed off": "handoff",
  "Soft compacted": "soft",
  Spotlit: "spotlight",
  Shaken: "shake",
  Smolscanned: "smolscan",
};

function compactedNotice(
  method: unknown,
  tokensBefore: unknown,
  tokensAfter: unknown,
  summary: unknown,
): AgentConversationNotice {
  // The list of files OMP appends is for the model; the summary itself may mention the tag.
  const full = text(summary).trim();
  const filesStart = full.endsWith("</files>")
    ? full.lastIndexOf("<files>")
    : -1;
  const readable =
    filesStart === -1 ? full : full.slice(0, filesStart).trimEnd();
  return {
    kind: "compacted",
    // Automatic compactions name the local summary after its engine.
    method: method === "context-full" ? "soft" : text(method) || null,
    tokensBefore: count(tokensBefore),
    tokensAfter: count(tokensAfter),
    // Snapcompact explains its images to the model; a server keeps its summary and leaves a placeholder;
    // a context window rollover only holds instructions for the model.
    summary:
      method === "snapcompact" ||
      readable.startsWith("Remote compaction preserved") ||
      readable.startsWith("<context-window-rollover>")
        ? ""
        : readable,
  };
}

/** Adds a finished message: from history, or as the authoritative end of a stream. */
function appendMessage(
  state: AgentConversationState,
  message: unknown,
): AgentConversationState {
  if (!isObject(message)) return state;
  switch (message.role) {
    case "user":
      // Hidden companions and agent handoffs are not what the user typed.
      if (message.attribution !== undefined && message.attribution !== "user")
        return state;
      return withEntry(state, {
        role: "user",
        text: contentText(message.content),
        images: contentImages(message.content),
      });
    case "custom": {
      const details = isObject(message.details) ? message.details : {};
      const images = contentImages(message.content);
      // A `/skill:` command is stored expanded; its details keep what the user typed.
      if (message.customType === "skill-prompt") {
        if (message.attribution !== "user") return state;
        const name = text(details.name);
        const args = text(details.args).trim();
        return withEntry(state, {
          role: "user",
          text:
            text(details.__queueChipText).trim() ||
            text(details.prompt).trim() ||
            (name ? `/skill:${name}${args ? ` ${args}` : ""}` : args),
          images,
        });
      }
      // The others are instructions for the model.
      if (message.display !== true) return state;
      // The end event of the compaction already adds its line.
      if (message.customType === "idle-compaction-marker") return state;
      // OMP 19.8.2 sends a steer drafted by `/btw` as this custom message, no longer as a user one.
      if (message.customType === "btw-inject")
        return withEntry(state, {
          role: "btw",
          text: contentText(message.content),
          images,
        });
      if (message.customType === "irc:incoming") {
        const messageId = text(details.id);
        // Sent as `irc_message` on arrival, then as `message_start` once the agent reads it.
        if (
          state.entries.some(
            (entry) => entry.role === "peer" && entry.messageId === messageId,
          )
        )
          return state;
        return entryBeforeStream(state, {
          role: "peer",
          messageId,
          // Another session is identified by its pid; its label is its title.
          from: text(details.fromLabel) || text(details.from),
          title: text(details.fromLabel),
          text: text(details.message),
          images,
        });
      }
      const content = contentText(message.content);
      const tasks = backgroundTasks(message.customType, details, content);
      if (tasks)
        return entryBeforeStream(state, { role: "background", tasks, images });
      return entryBeforeStream(state, {
        role: "peer",
        messageId: "",
        from: text(message.customType),
        title: "",
        text:
          (message.customType === "advisor" ? advisorNotes(details) : null) ??
          content,
        images,
      });
    }
    case "assistant":
      return withEntry(state, finishedAssistant(message));
    case "toolResult":
      return toolResult(state, message);
    case "compactionSummary":
      return withEntry(state, {
        role: "notice",
        notice: compactedNotice(
          message.method,
          message.tokensBefore,
          message.tokensAfter,
          message.summary,
        ),
      });
    default:
      return state;
  }
}

function streamingIndex(state: AgentConversationState) {
  const index = state.entries.length - 1;
  const entry = state.entries[index];
  return entry?.role === "assistant" && entry.streaming ? index : -1;
}

type AssistantEntry = Extract<AgentConversationEntry, { role: "assistant" }>;

function updateStreaming(
  state: AgentConversationState,
  update: (entry: AssistantEntry) => AssistantEntry,
): AgentConversationState {
  const index = streamingIndex(state);
  if (index < 0) return state;
  const entry = state.entries[index] as AssistantEntry;
  const updated = update(entry);
  if (updated === entry) return state;
  const entries = [...state.entries];
  entries[index] = updated;
  return { ...state, entries };
}

/** Adds an entry that leaves a streaming reply last, so its next updates still reach it. */
function entryBeforeStream(
  state: AgentConversationState,
  entry: NewEntry,
): AgentConversationState {
  const index = streamingIndex(state);
  if (index < 0) return withEntry(state, entry);
  const entries = [...state.entries];
  entries.splice(index, 0, { ...entry, id: state.nextId });
  return { ...state, entries, nextId: state.nextId + 1 };
}

function noticeBeforeStream(
  state: AgentConversationState,
  notice: AgentConversationNotice,
) {
  return entryBeforeStream(state, { role: "notice", notice });
}

function streamUpdate(
  state: AgentConversationState,
  event: unknown,
): AgentConversationState {
  if (!isObject(event) || typeof event.contentIndex !== "number") return state;
  const index = event.contentIndex;
  return updateStreaming(state, (entry) => {
    // OMP opens content blocks in order; an index past the end would leave a hole.
    if (index > entry.blocks.length) return entry;
    const blocks = [...entry.blocks];
    const current: AgentConversationBlock | undefined = blocks[index];
    switch (event.type) {
      case "text_start":
        blocks[index] = { type: "text", text: "" };
        break;
      case "thinking_start":
        blocks[index] = { type: "thinking", text: "" };
        break;
      case "text_delta":
      case "thinking_delta":
        if (current?.type === "text" || current?.type === "thinking")
          blocks[index] = {
            ...current,
            text: current.text + text(event.delta),
          };
        break;
      case "text_end":
        blocks[index] = { type: "text", text: text(event.content) };
        break;
      case "thinking_end":
        blocks[index] = { type: "thinking", text: text(event.content) };
        break;
      case "toolcall_start": {
        // OMP 18.13.2 names the call in `block`; before, it stays anonymous until its end.
        const call = isObject(event.block) ? event.block : {};
        blocks[index] = newTool(call.id, call.name, {}, call.intent);
        break;
      }
      case "toolcall_end": {
        const call = isObject(event.toolCall) ? event.toolCall : {};
        // Live diffs may already have reached the block being closed.
        const changes = current?.type === "tool" ? current.changes : null;
        blocks[index] = {
          ...newTool(call.id, call.name, call.arguments, call.intent),
          changes,
        };
        break;
      }
      default:
        return entry;
    }
    return { ...entry, blocks };
  });
}

/** Keeps live tool progress when the final message replaces the streamed one. */
function endStream(
  state: AgentConversationState,
  message: Json,
): AgentConversationState {
  const index = streamingIndex(state);
  if (index < 0)
    return withEntry(state, finishedAssistant(message, state.aborting));
  const streamed = state.entries[index] as AssistantEntry;
  const progress = new Map(
    streamed.blocks.flatMap((block) =>
      block.type === "tool" ? [[block.id, block] as const] : [],
    ),
  );
  const finished = finishedAssistant(message, state.aborting);
  const entries = [...state.entries];
  entries[index] = {
    ...finished,
    id: streamed.id,
    blocks: finished.blocks.map((block) => {
      const live = block.type === "tool" ? progress.get(block.id) : undefined;
      return block.type === "tool" && live
        ? {
            ...block,
            intent: block.intent ?? live.intent,
            status: live.status,
            output: live.output,
            images: live.images,
            changes: live.changes,
            startedAt: live.startedAt,
            durationMs: live.durationMs,
          }
        : block;
    }),
  };
  return { ...state, entries };
}

function settle(state: AgentConversationState): AgentConversationState {
  return {
    ...state,
    busy: false,
    background: false,
    aborting: false,
    dialogs: [],
    entries: state.entries.map((entry) =>
      entry.role === "assistant" && entry.streaming
        ? { ...entry, streaming: false }
        : entry,
    ),
  };
}

function stats(data: Json): AgentConversationStats {
  const usage = isObject(data.contextUsage) ? data.contextUsage : {};
  const tokens = isObject(data.tokens) ? data.tokens : {};
  return {
    contextTokens: count(usage.tokens),
    contextWindow: count(usage.contextWindow),
    contextPercent: count(usage.percent),
    totalTokens: count(tokens.total) ?? 0,
    cost: count(data.cost),
  };
}

function response(
  state: AgentConversationState,
  record: AgentConversationRecord,
): AgentConversationState {
  // An older OMP without subagent snapshots, a command list or side questions simply has none to show.
  if (
    record.success !== true &&
    (record.command === "get_subagents" ||
      record.command === "get_available_commands" ||
      record.command === "get_btw_history")
  )
    return state;
  // The view pages a history OMP refuses whole, and reports what fails in the end.
  if (
    record.success !== true &&
    (record.command === "get_messages" ||
      record.command === "get_messages_page")
  )
    return state;
  // An older OMP without it gets a plain `abort` instead.
  if (record.success !== true && record.command === "abort_and_restore_queue")
    return state;
  if (record.success !== true)
    return noticeBeforeStream(state, {
      kind: "error",
      message: text(record.error) || text(record.command),
    });
  const data = isObject(record.data) ? record.data : {};
  switch (record.command) {
    case "get_state": {
      const context = stats(data);
      const presets = isObject(data.modelPresets) ? data.modelPresets : null;
      return {
        ...state,
        model: model(data.model),
        // OMP 19.8.3 reports session modes separately from model capabilities.
        planMode: data.planModeEnabled === true,
        extendedContext: data.extendedContextEnabled === true,
        computerActive: data.computerActive === true,
        loop: loopOf(data.loop),
        fastMode:
          data.fastModeActive !== true
            ? null
            : data.fastModeSupported === false
              ? "always"
              : "active",
        advisors:
          data.advisorEnabled === true && Array.isArray(data.advisors)
            ? data.advisors.filter(isObject).map((advisor) => ({
                name: text(advisor.name),
                status: text(advisor.status),
                model: model(advisor.model),
              }))
            : null,
        thinkingLevel:
          text(data.configuredThinkingLevel) ||
          text(data.thinkingLevel) ||
          null,
        thinkingAuto:
          Array.isArray(data.thinkingLevels) &&
          data.thinkingLevels.includes("auto"),
        modelPreset: presets ? text(presets.active) || null : state.modelPreset,
        modelPresets: Array.isArray(presets?.names)
          ? presets.names.filter((name) => typeof name === "string")
          : null,
        busy: data.isSettled === false || data.isStreaming === true,
        background:
          data.isSettled === false &&
          data.isStreaming !== true &&
          data.isCompacting !== true &&
          data.hasPendingAsyncWork === true,
        compacting: data.isCompacting === true,
        compactionPercent: isObject(data.compactionBoundaries)
          ? count(data.compactionBoundaries.thresholdPercent)
          : null,
        stats: isObject(data.contextUsage)
          ? {
              ...(state.stats ?? context),
              contextTokens: context.contextTokens,
              contextWindow: context.contextWindow,
              contextPercent: context.contextPercent,
            }
          : state.stats,
        todos: todoPhases(data.todoPhases) ?? state.todos,
        // `get_state` returns OMP's goal mode state, which wraps the goal.
        goal: pursued(goalOf(isObject(data.goal) ? data.goal.goal : null)),
      };
    }
    case "get_messages": {
      const messages = Array.isArray(data.messages) ? data.messages : [];
      const index = streamingIndex(state);
      // shortcut: notices shown while the history was deferred go with its replacement; keep them if users miss them.
      const loaded = messages.reduce<AgentConversationState>(appendMessage, {
        ...state,
        entries: [],
        historyLoaded: true,
      });
      // OMP lists a reply only at its `message_end`: the one streaming stays last.
      return index < 0
        ? loaded
        : { ...loaded, entries: [...loaded.entries, state.entries[index]] };
    }
    case "get_available_models":
      return {
        ...state,
        models: agentConversationModels(data.models),
      };
    case "get_available_commands":
      return { ...state, commands: agentConversationCommands(data.commands) };
    case "goal": {
      const goal = goalOf(data.goal);
      return {
        ...noticeBeforeStream(state, { kind: "goal", goal }),
        goal: pursued(goal),
      };
    }
    // The `btw_record` that started it came first, and its deltas may have followed.
    case "btw": {
      const topic = btwTopic(data.record);
      return topic && !state.btw.some(({ id }) => id === topic.id)
        ? withBtwTopic(state, topic)
        : state;
    }
    case "get_btw_history": {
      const known = new Map(state.btw.map((topic) => [topic.id, topic]));
      const btw = (Array.isArray(data.records) ? data.records : [])
        .map((record) => btwTopic(record, (id) => known.get(id)))
        .filter((topic) => topic !== null);
      // A reattached view finds the question still running.
      const running = btw.find(agentConversationBtwRunning);
      return {
        ...state,
        btw,
        btwView: state.btwView ?? (running ? { topic: running.id } : null),
      };
    }
    case "set_model":
      return { ...state, model: model(data) ?? state.model };
    case "get_available_thinking_levels":
      return {
        ...state,
        thinkingLevels: (Array.isArray(data.levels) ? data.levels : []).filter(
          (level): level is string => typeof level === "string",
        ),
      };
    case "get_session_stats": {
      const current = stats(data);
      const last = state.entries[state.entries.length - 1];
      // An automatic compaction ends without its resulting count: until something follows it, the context is that result.
      const entries =
        last?.role === "notice" &&
        last.notice.kind === "compacted" &&
        last.notice.tokensAfter === null
          ? [
              ...state.entries.slice(0, -1),
              {
                ...last,
                notice: { ...last.notice, tokensAfter: current.contextTokens },
              },
            ]
          : state.entries;
      return { ...state, stats: current, entries };
    }
    case "get_subagents":
      return (Array.isArray(data.subagents) ? data.subagents : []).reduce(
        withSubagent,
        state,
      );
    case "new_session":
    case "switch_session":
      return data.cancelled === true
        ? state
        : {
            ...state,
            subagents: [],
            planMode: false,
            btw: [],
            btwView: null,
            // A new session starts on the preset last switched to, a resumed one on its own.
            modelPreset:
              record.command === "new_session" ? state.modelPreset : undefined,
          };
    default:
      return state;
  }
}

export function applyAgentConversationRecord(
  state: AgentConversationState,
  record: AgentConversationRecord,
): AgentConversationState {
  switch (record.type) {
    case "response":
      return response(state, record);
    case "agent_start":
      return { ...state, busy: true, background: false };
    // The turn yielded to its background jobs, whose results may wake it again.
    case "agent_end":
      return record.awaitingAsyncWork === true
        ? { ...state, background: true }
        : state;
    case "session_settled":
      return settle(state);
    case "message_start":
      if (!isObject(record.message)) return state;
      if (record.message.role === "user" || record.message.role === "custom")
        return appendMessage(state, record.message);
      if (record.message.role === "assistant")
        return withEntry(state, {
          role: "assistant",
          blocks: assistantBlocks(record.message.content),
          streaming: true,
          error: null,
          aborted: false,
        });
      return state;
    // It also relays what subagents tell each other, which OMP does not keep.
    case "irc_message":
      return isObject(record.message) &&
        record.message.customType === "irc:incoming"
        ? appendMessage(state, record.message)
        : state;
    case "message_update":
      return streamUpdate(state, record.assistantMessageEvent);
    case "message_end":
      if (!isObject(record.message)) return state;
      if (record.message.role === "assistant")
        return endStream(state, record.message);
      if (record.message.role === "toolResult")
        return toolResult(state, record.message);
      return state;
    case "tool_execution_start":
      return updateTool(state, text(record.toolCallId), (tool) => ({
        ...tool,
        args: isObject(record.args) ? record.args : tool.args,
        intent: text(record.intent) || tool.intent,
        status: "running",
        startedAt:
          typeof record.receivedAt === "number" ? record.receivedAt : null,
      }));
    case "tool_execution_update":
      return updateTool(state, text(record.toolCallId), (tool) => ({
        ...tool,
        output: resultOutput(record.partialResult, tool.output),
      }));
    case "tool_stream_update": {
      const update = isObject(record.update) ? record.update : {};
      const id = text(record.toolCallId);
      const stream = (tool: AgentConversationTool) => ({
        ...tool,
        changes: resultChanges(update) ?? tool.changes,
      });
      const updated = updateTool(state, id, stream);
      if (updated !== state || !id) return updated;
      // OMP before 18.13.2 names a streamed call only at its end.
      return updateStreaming(state, (entry) => {
        for (let index = entry.blocks.length - 1; index >= 0; index -= 1) {
          const block = entry.blocks[index];
          if (block.type !== "tool" || block.id) continue;
          const blocks = [...entry.blocks];
          blocks[index] = stream({
            ...block,
            id,
            name: text(record.toolName) || block.name,
          });
          return { ...entry, blocks };
        }
        return entry;
      });
    }
    case "tool_execution_end": {
      const result = isObject(record.result) ? record.result : {};
      const { details } = result;
      const ended = updateTool(state, text(record.toolCallId), (tool) => ({
        ...tool,
        status: record.isError === true ? "error" : "done",
        output: resultOutput(record.result, tool.output),
        images: contentImages(result.content),
        changes: resultChanges(details) ?? tool.changes,
        durationMs:
          typeof record.receivedAt === "number" && tool.startedAt !== null
            ? Math.max(0, record.receivedAt - tool.startedAt)
            : null,
      }));
      const todos =
        record.toolName === "todo" && isObject(details)
          ? todoPhases(details.phases)
          : null;
      return todos ? { ...ended, todos } : ended;
    }
    case "todo_auto_clear":
      return { ...state, todos: [] };
    // OMP 19.8.7 reports the changes made outside the `todo` tool, by a subagent or an eval cell.
    case "todo_updated":
      return { ...state, todos: todoPhases(record.phases) ?? state.todos };
    case "loop_updated":
      return { ...state, loop: loopOf(record.loop) };
    case "goal_updated":
      return { ...state, goal: pursued(goalOf(record.goal)) };
    case "btw_record": {
      // OMP 19.8.3 follows btw.inject by default. A suggestion is not permission to send it.
      const topic = btwTopic(
        record.record,
        (id) => state.btw.find((known) => known.id === id),
        text(record.inject).trim(),
      );
      // A topic is known from its start: a late end belongs to a conversation left since.
      return topic &&
        (agentConversationBtwRunning(topic) ||
          state.btw.some(({ id }) => id === topic.id))
        ? withBtwTopic(state, topic)
        : state;
    }
    case "btw_delta":
      return {
        ...state,
        btw: state.btw.map((topic) =>
          topic.id === record.recordId && agentConversationBtwRunning(topic)
            ? withLatestBtwTurn(topic, (turn) => ({
                ...turn,
                answer: turn.answer + text(record.delta),
              }))
            : topic,
        ),
      };
    case "soreno_history_deferred":
      // A retry can be deferred again.
      return state.entries.some(
        (entry) =>
          entry.role === "notice" && entry.notice.kind === "history-deferred",
      )
        ? state
        : noticeBeforeStream(state, { kind: "history-deferred" });
    case "soreno_btw_view":
      return {
        ...state,
        btwView: record.view as AgentConversationState["btwView"],
      };
    case "queue_update": {
      const live = Number(record.liveSteered) || 0;
      return {
        ...state,
        queued: (["steering", "followUp"] as const).flatMap((queue) => {
          const items = record[queue];
          return Array.isArray(items)
            ? items
                .filter((item): item is string => typeof item === "string")
                .map((text, index) => ({
                  text,
                  queue,
                  live: queue === "steering" && index < live,
                }))
            : [];
        }),
      };
    }
    case "thinking_level_changed":
      return {
        ...state,
        thinkingLevel:
          text(record.configured) || text(record.thinkingLevel) || null,
      };
    case "config_update":
      return { ...state, model: model(record.model) ?? state.model };
    case "auto_retry_start":
      return noticeBeforeStream(state, {
        kind: "retry",
        attempt: Number(record.attempt) || 1,
        maxAttempts: Number(record.maxAttempts) || 1,
        message: text(record.errorMessage),
      });
    case "compaction_start":
    case "auto_compaction_start":
    case "manual_compaction_start":
      return { ...state, compacting: true, background: false };
    // `/compact` reports its method and token counts through `command_output`, right after.
    case "manual_compaction_end":
      return {
        ...state,
        compacting: false,
        compactedSummary: isObject(record.result)
          ? record.result.summary
          : null,
      };
    case "compaction_end":
    case "auto_compaction_end": {
      const ended = { ...state, compacting: false };
      if (record.aborted === true) return ended;
      // OMP explains some skips, such as an automatic smolscan leaving it to the next method: no failure.
      if (record.errorMessage)
        return noticeBeforeStream(ended, {
          kind: record.skipped === true ? "info" : "error",
          message: text(record.errorMessage),
        });
      // Nothing was compacted: OMP 19.8.13 also skips when the session changes meanwhile.
      if (record.skipped === true) return ended;
      const result = isObject(record.result) ? record.result : {};
      const details = isObject(result.details) ? result.details : {};
      return noticeBeforeStream(
        ended,
        compactedNotice(
          details.method ?? record.action,
          result.tokensBefore,
          result.tokensAfter,
          result.summary,
        ),
      );
    }
    case "command_output": {
      const output = text(record.text).replace(ANSI, "").trim();
      // `/compact` reports its end only as text: shown like any other compaction.
      const compacted = /^([^.\n]+)\.(?: Tokens: (\d+) -> (\d+)|$)/.exec(
        output,
      );
      if (
        compacted &&
        Object.prototype.hasOwnProperty.call(COMPACTION_LABELS, compacted[1])
      )
        return noticeBeforeStream(
          { ...state, compactedSummary: null },
          compactedNotice(
            COMPACTION_LABELS[compacted[1]],
            compacted[2] ? Number(compacted[2]) : null,
            compacted[3] ? Number(compacted[3]) : null,
            state.compactedSummary,
          ),
        );
      if (!output) return state;
      const preset =
        /^(?:Switched to|Session is on) preset "([^"]+)"/.exec(output)?.[1] ??
        (/^(?:Left|Session left its) model preset/.test(output)
          ? null
          : state.modelPreset);
      // `/changelog` prints OMP's CHANGELOG.md sections, each opening on its version heading.
      return noticeBeforeStream(
        { ...state, modelPreset: preset },
        /^## \[?\d+\.\d+\.\d+/.test(output)
          ? { kind: "changelog", markdown: output }
          : { kind: "output", message: output },
      );
    }
    case "notice":
      return text(record.message)
        ? noticeBeforeStream(state, {
            kind: record.level === "error" ? "error" : "info",
            message: text(record.message),
          })
        : state;
    case "extension_ui_request": {
      const dialog = agentConversationDialog(record, state);
      if (dialog) return { ...state, dialogs: [...state.dialogs, dialog] };
      if (record.method === "cancel")
        return {
          ...state,
          dialogs: state.dialogs.filter(({ id }) => id !== record.targetId),
        };
      if (record.method === "notify" && text(record.message))
        return noticeBeforeStream(
          state,
          record.notifyType === "error"
            ? { kind: "error", message: text(record.message) }
            : { kind: "info", message: text(record.message) },
        );
      return state;
    }
    case "soreno_abort_requested":
      return state.busy ? { ...state, aborting: true } : state;
    case "soreno_dialog_answered": {
      const answered = state.dialogs.find(({ id }) => id === record.id);
      const next = {
        ...state,
        dialogs: state.dialogs.filter(({ id }) => id !== record.id),
      };
      // An approved call runs from the answer: the wait is not its duration.
      return answered?.kind === "approval" &&
        answered.toolCallId &&
        !answered.nested &&
        typeof record.receivedAt === "number"
        ? updateTool(next, answered.toolCallId, (tool) => ({
            ...tool,
            startedAt: record.receivedAt as number,
          }))
        : next;
    }
    case "soreno_exited": {
      const settled = settle(state);
      return {
        ...settled,
        compacting: false,
        // The process held its modes, tools and subagents: none of them runs anymore.
        planMode: false,
        extendedContext: false,
        computerActive: false,
        loop: null,
        fastMode: null,
        advisors: null,
        entries: settled.entries.map((entry) =>
          entry.role === "assistant"
            ? {
                ...entry,
                blocks: entry.blocks.map((block) =>
                  block.type === "tool" &&
                  (block.status === "running" || block.status === "pending")
                    ? { ...block, status: "error" }
                    : block,
                ),
              }
            : entry,
        ),
        subagents: state.subagents.map((agent) =>
          agent.status === "running" ? { ...agent, status: "aborted" } : agent,
        ),
        btw: state.btw.map((topic) =>
          agentConversationBtwRunning(topic)
            ? withLatestBtwTurn(topic, (turn) => ({
                ...turn,
                status: "interrupted",
              }))
            : topic,
        ),
        exit: {
          exitCode:
            typeof record.exitCode === "number" ? record.exitCode : null,
          stderr: text(record.stderr),
          modelRestore: text(record.modelRestore) || null,
        },
      };
    }
    case "subagent_lifecycle":
      return withSubagent(state, record.payload);
    case "subagent_progress": {
      const payload = isObject(record.payload) ? record.payload : {};
      return withSubagent(state, {
        parentToolCallId: payload.parentToolCallId,
        ...(isObject(payload.progress) ? payload.progress : {}),
      });
    }
    case "available_commands_update":
      return { ...state, commands: agentConversationCommands(record.commands) };
    default:
      return state;
  }
}
