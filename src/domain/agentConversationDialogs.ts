import type {
  AgentConversationAskQuestion,
  AgentConversationDialog,
  AgentConversationRecord,
  AgentConversationState,
  AgentConversationTool,
} from "./agentConversation";
import { parseAgentConversationForm } from "./agentConversationForm";
import { count, isObject, text } from "./agentConversationRecords";

/** The latest running call of `tool` no dialog waits on yet. */
function waitingToolCall(state: AgentConversationState, tool: string) {
  const claimed = new Set(
    state.dialogs.flatMap((dialog) =>
      dialog.kind === "approval" && dialog.toolCallId
        ? [dialog.toolCallId]
        : [],
    ),
  );
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const entry = state.entries[index];
    if (entry.role !== "assistant") continue;
    const block = [...entry.blocks]
      .reverse()
      .find(
        (candidate): candidate is AgentConversationTool =>
          candidate.type === "tool" &&
          candidate.name === tool &&
          candidate.status === "running" &&
          !claimed.has(candidate.id),
      );
    if (block) return block.id;
  }
  return null;
}

const APPROVAL = /^Allow tool: (\S+)\n?([\s\S]*)$/;

/** OMP 18.20.0 puts an `ask` field's form context on the lines above its question. */
function prompt(title: string) {
  const trimmed = title.trimEnd();
  const end = trimmed.lastIndexOf("\n");
  return {
    title: trimmed.slice(end + 1),
    context: trimmed.slice(0, end + 1).trim(),
  };
}

/** The questions of an `ask` request or tool call. */
function agentConversationAskQuestions(
  value: unknown,
): AgentConversationAskQuestion[] {
  return (Array.isArray(value) ? value : [])
    .filter(isObject)
    .map((question) => ({
      id: text(question.id),
      question: text(question.question),
      header: text(question.header) || null,
      options: (Array.isArray(question.options) ? question.options : [])
        .filter(isObject)
        .map((option) => ({
          label: text(option.label),
          description: text(option.description) || null,
        })),
      multi: question.multi === true,
      recommended: count(question.recommended),
    }));
}

/** The dialog an `extension_ui_request` opens, or null for other methods. */
export function agentConversationDialog(
  record: AgentConversationRecord,
  state: AgentConversationState,
): AgentConversationDialog | null {
  if (record.type !== "extension_ui_request" || typeof record.id !== "string")
    return null;
  const id = record.id;
  const title = text(record.title);
  switch (record.method) {
    case "select": {
      const labels = Array.isArray(record.options)
        ? record.options.filter(
            (option): option is string => typeof option === "string",
          )
        : [];
      // OMP 19.8.3 puts a plan preview after the question, unlike an ask field.
      const path = text(record.planFilePath);
      if (record.approval === true && path) {
        const [question, ...preview] = title.split("\n");
        return {
          kind: "plan",
          id,
          title: question,
          detail: `${path}\n\n${preview.join("\n").trim()}`,
          options: labels,
        };
      }
      const approval = APPROVAL.exec(title);
      if (approval)
        return {
          kind: "approval",
          id,
          tool: approval[1],
          detail: approval[2].trim(),
          options: labels,
          // OMP 19.7.1 names the gated call; a nested call has no block of its own.
          toolCallId:
            text(record.parentToolCallId) ||
            text(record.toolCallId) ||
            waitingToolCall(state, approval[1]),
          nested: Boolean(text(record.parentToolCallId)),
        };
      const details = Array.isArray(record.optionDetails)
        ? record.optionDetails
        : [];
      const marker =
        record.selectionMarker === "radio" ||
        record.selectionMarker === "checkbox"
          ? record.selectionMarker
          : null;
      const markable = count(record.markableCount) ?? labels.length;
      const checked = Array.isArray(record.checkedIndices)
        ? record.checkedIndices
        : [];
      return {
        kind: "select",
        id,
        // OMP 19.5.1 lets extensions request permission without an "Allow tool:" title.
        approval: record.approval === true,
        ...prompt(title),
        marker,
        options: labels.map((label, index) => {
          const detail = details[index];
          return {
            label,
            description: isObject(detail)
              ? text(detail.description) || null
              : null,
            marked: marker !== null && index < markable,
            checked: checked.includes(index),
          };
        }),
        initial: count(record.initialIndex) ?? 0,
      };
    }
    case "confirm":
      return { kind: "confirm", id, title, message: text(record.message) };
    case "input":
      return {
        kind: "input",
        id,
        ...prompt(title),
        placeholder: text(record.placeholder),
        secret: record.secret === true,
      };
    case "editor":
      return {
        kind: "editor",
        id,
        ...prompt(title),
        prefill: text(record.prefill),
      };
    case "ask":
      return {
        kind: "ask",
        id,
        questions: agentConversationAskQuestions(record.questions),
      };
    // OMP 19.1.0: the `ask` tool and extension `ui.formDialog` send one whole HTML form.
    case "form":
      return {
        kind: "form",
        id,
        form: parseAgentConversationForm(text(record.html)),
      };
    default:
      return null;
  }
}
