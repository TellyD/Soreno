import {
  ChevronRight,
  CircleCheck,
  CircleSlash,
  CircleX,
  LoaderCircle,
  Square,
  type LucideIcon,
} from "lucide-react";
import type { AgentConversationSubagent } from "../../domain/agentConversation";
import { IconButton } from "../ui/IconButton";
import { label } from "./agentConversationStrings";
import type { AgentStrings } from "./agentStrings";
import { useConversationPanel } from "./useConversationPanel";
import "./AgentConversationSubagents.css";

type Strings = AgentStrings["conversation"];

const SUBAGENT_ICONS: Record<AgentConversationSubagent["status"], LucideIcon> =
  {
    running: LoaderCircle,
    completed: CircleCheck,
    failed: CircleX,
    aborted: CircleSlash,
  };

/** Like the composer's: the model, then its reasoning level. */
const modelLabel = (
  { model, thinkingLevel }: AgentConversationSubagent,
  s: Strings,
) =>
  [model, thinkingLevel && label(s.thinkingLevels, thinkingLevel)]
    .filter(Boolean)
    .join(" · ");

/** One quiet line per agent; stoppable only where `onCancel` is given. */
export function SubagentList({
  agents,
  onCancel,
  s,
}: {
  agents: readonly AgentConversationSubagent[];
  onCancel?: (id: string) => void;
  s: Strings;
}) {
  if (agents.length === 0) return null;
  return (
    <ul className="agent-conversation-subagents" aria-label={s.subagents}>
      {agents.map((agent) => {
        const Icon = SUBAGENT_ICONS[agent.status];
        const running = agent.status === "running";
        const model = modelLabel(agent, s);
        return (
          <li key={agent.id} className={`is-${agent.status}`}>
            <Icon
              className={running ? "app-loading-spinner" : undefined}
              size={14}
              aria-hidden="true"
            />
            <span className="agent-conversation-subagent-name" title={agent.id}>
              {agent.id}
            </span>
            {agent.agent ? (
              <span className="agent-conversation-subagent-type">
                {agent.agent}
              </span>
            ) : null}
            {model ? (
              <span className="agent-conversation-subagent-model" title={model}>
                {model}
              </span>
            ) : null}
            <span className="agent-conversation-subagent-detail">
              {(running && agent.activity) || agent.description}
            </span>
            <span className="agent-conversation-subagent-meta">
              {s.subagentMeta(
                agent.status,
                agent.toolCount,
                agent.tokens,
                agent.durationMs,
              )}
            </span>
            {running && onCancel ? (
              <IconButton
                size="small"
                aria-label={s.stopSubagent(agent.id)}
                title={s.stopSubagent(agent.id)}
                onClick={() => onCancel(agent.id)}
              >
                <Square />
              </IconButton>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The agents still running, above the composer while the transcript scrolls. */
export function AgentConversationSubagents({
  agents,
  onCancel,
  s,
}: {
  agents: readonly AgentConversationSubagent[];
  onCancel: (id: string) => void;
  s: Strings;
}) {
  const { open, id, toggleRef, toggle } = useConversationPanel();
  const running = agents.filter(({ status }) => status === "running");
  if (running.length === 0) return null;
  return (
    <div className={`agent-conversation-panel${open ? " is-open" : ""}`}>
      <button
        className="agent-conversation-panel-toggle"
        type="button"
        ref={toggleRef}
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
      >
        <ChevronRight size={14} aria-hidden="true" />
        <span className="agent-conversation-panel-title">{s.subagents}</span>
        <span className="agent-conversation-panel-progress">
          {running.length}
        </span>
        {!open ? (
          <span className="agent-conversation-panel-current">
            {running
              .map((agent) => {
                const kind = [agent.agent, modelLabel(agent, s)]
                  .filter(Boolean)
                  .join(" · ");
                return kind ? `${agent.id} (${kind})` : agent.id;
              })
              .join(", ")}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          id={id}
          className="agent-conversation-panel-list"
          role="region"
          tabIndex={0}
          aria-label={s.subagents}
        >
          <SubagentList agents={running} onCancel={onCancel} s={s} />
        </div>
      ) : null}
    </div>
  );
}
