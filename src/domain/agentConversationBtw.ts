import type { AgentConversationState } from "./agentConversation";
import { count, isObject, text } from "./agentConversationRecords";

/** One side question; OMP's statuses: running, complete, cancelled, error, interrupted. */
type AgentConversationBtwTurn = {
  question: string;
  answer: string;
  status: string;
  error: string | null;
  /** The steer OMP drafted in this turn's `<inject>` block, cut from its answer. */
  inject?: string;
  /** The answer as OMP sent it, block included, on a turn with `inject`. */
  raw?: string;
};

/** A side-question topic: its first question, then its follow-ups. */
export type AgentConversationBtwTopic = {
  id: string;
  createdAt: number;
  turns: AgentConversationBtwTurn[];
};

/**
 * Reads a side-question record, whose latest turn drafted `inject`. OMP
 * resends a topic whole and names a draft only once, so a turn `known` holds
 * with a draft is kept while OMP resends it unchanged.
 */
export function btwTopic(
  value: unknown,
  known?: (id: string) => AgentConversationBtwTopic | undefined,
  inject = "",
): AgentConversationBtwTopic | null {
  if (!isObject(value) || !text(value.id)) return null;
  const id = text(value.id);
  const previous = known?.(id)?.turns;
  const followUps = Array.isArray(value.followUps) ? value.followUps : [];
  const records = [value, ...followUps.filter(isObject)];
  return {
    id,
    createdAt: count(value.createdAt) ?? 0,
    turns: records.map((record, index) => {
      const turn = {
        question: text(record.question),
        answer: text(record.answer),
        status: text(record.status),
        error: text(record.error) || null,
      };
      if (index === records.length - 1 && inject)
        return withBtwInject(turn, inject);
      const before = previous?.[index];
      return before?.raw === turn.answer &&
        before.question === turn.question &&
        before.status === turn.status
        ? before
        : turn;
    }),
  };
}

function withBtwInject(
  turn: AgentConversationBtwTurn,
  inject: string,
): AgentConversationBtwTurn {
  // Only the last closed block is the draft; other tags may be quoted in the answer.
  const close = turn.answer.lastIndexOf("</inject>");
  let start = close < 0 ? -1 : turn.answer.lastIndexOf("<inject>", close);
  let end = turn.answer.indexOf("</inject>", start) + "</inject>".length;
  // Since OMP 19.8.15, `<inject/>` drafts the question as asked.
  for (const tag of turn.answer.matchAll(/<inject\s*\/>/g))
    if (tag.index > start) {
      start = tag.index;
      end = start + tag[0].length;
    }
  if (start < 0) return { ...turn, inject, raw: turn.answer };
  return {
    ...turn,
    inject,
    raw: turn.answer,
    answer: turn.answer.slice(0, start) + turn.answer.slice(end),
  };
}

export const agentConversationBtwRunning = (topic: AgentConversationBtwTopic) =>
  topic.turns[topic.turns.length - 1].status === "running";

/** Records `topic`; a running one is what the panel shows. */
export function withBtwTopic(
  state: AgentConversationState,
  topic: AgentConversationBtwTopic,
): AgentConversationState {
  return {
    ...state,
    btw: [topic, ...state.btw.filter(({ id }) => id !== topic.id)].sort(
      (left, right) => right.createdAt - left.createdAt,
    ),
    btwView: agentConversationBtwRunning(topic)
      ? { topic: topic.id }
      : state.btwView,
  };
}

export function withLatestBtwTurn(
  topic: AgentConversationBtwTopic,
  change: (turn: AgentConversationBtwTurn) => AgentConversationBtwTurn,
): AgentConversationBtwTopic {
  const turns = [...topic.turns];
  turns[turns.length - 1] = change(turns[turns.length - 1]);
  return { ...topic, turns };
}
