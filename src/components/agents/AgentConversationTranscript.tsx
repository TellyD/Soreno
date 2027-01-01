import {
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  FilePen,
  FileSearch,
  FileText,
  Globe,
  ListTodo,
  LoaderCircle,
  MessageCircleQuestion,
  SquareTerminal,
  Target,
  Timer,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Fragment, memo, useEffect, useState, type ReactNode } from "react";
import type {
  AgentConversationBlock,
  AgentConversationDiffLine,
  AgentConversationEntry,
  AgentConversationImage,
  AgentConversationModel,
  AgentConversationSubagent,
  AgentConversationTool,
  AgentConversationState,
} from "../../domain/agentConversation";
import { splitAgentConversationPrompt } from "../../domain/agentConversationAttachments";
import { sorenoNotices } from "../../domain/agentSessions";
import { MarkdownContent, type MarkdownLocalLinks } from "../MarkdownContent";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { IconButton } from "../ui/IconButton";
import { AgentImagePreview, AgentLinkedImage } from "./AgentImagePreview";
import { AgentLinkedMedia, linkedMediaType } from "./AgentLinkedMedia";
import { modelSelectOptions } from "./AgentConversationComposer";
import { SubagentList } from "./AgentConversationSubagents";
import { label } from "./agentConversationStrings";
import type { AgentStrings } from "./agentStrings";
import "./AgentConversationTranscript.css";

/** Diff and output previews stop here: the full text stays in OMP's history. */
const PREVIEW_LINES = 400;
const COPIED_FEEDBACK_MS = 1500;

type Strings = AgentStrings["conversation"];

/** Agents link local files by absolute or project-relative path: images show, videos and sounds play on demand, others keep their label. */
export function linkedImageLinks(projectId: string): MarkdownLocalLinks {
  return {
    // A path has a separator or an extension, and no URL scheme (`C:` and `App.tsx:12` are not schemes).
    // An unclosed `(` means the parser cut the target at its first `)`.
    // The length bound is the backend's path limit and keeps nested openers linear.
    accepts: (href) =>
      href.length <= 4096 &&
      href.lastIndexOf("(") <= href.lastIndexOf(")") &&
      /^(?![a-z][a-z\d+.-]+:(?!\d+(?:[:-]\d+)*$)).*[\\/.]/i.test(href),
    render: (href, text) => {
      let path = href;
      try {
        path = decodeURIComponent(href);
      } catch {
        // Malformed escape such as `100%.png`: the raw href is the path.
      }
      const mediaType = linkedMediaType(path);
      if (mediaType)
        return (
          <AgentLinkedMedia
            key={path}
            projectId={projectId}
            path={path}
            type={mediaType}
            text={text}
          />
        );
      if (!/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(path))
        return <span title={path}>{text}</span>;
      return <AgentLinkedImage projectId={projectId} path={path} alt={text} />;
    },
  };
}

// Memoized: every delta re-renders the view, and old diffs are costly to rebuild.
export const ConversationEntry = memo(function ConversationEntry({
  entry,
  from,
  awaiting,
  subagents,
  onCopy,
  hideTools,
  linkedImages,
  s,
}: {
  entry: AgentConversationEntry;
  /** Name shown for a peer message's sender. */
  from?: string;
  /** Tool calls waiting for an approval. */
  awaiting: ReadonlySet<string>;
  subagents: readonly AgentConversationSubagent[];
  onCopy: (text: string) => Promise<boolean>;
  /** Leaves out tool calls and reasoning, but keeps the images tools return. */
  hideTools: boolean;
  /** From `linkedImageLinks`, kept across renders. */
  linkedImages: MarkdownLocalLinks;
  s: Strings;
}) {
  function copyActions(text: string) {
    return (
      <div
        className="agent-conversation-actions"
        role="group"
        aria-label={s.messageActions}
      >
        <CopyButton text={text} onCopy={onCopy} s={s} />
      </div>
    );
  }

  function userRow(text: string, content: ReactNode) {
    return (
      <div className="agent-conversation-user-row">
        {copyActions(text)}
        <div className="agent-conversation-user-text">{content}</div>
      </div>
    );
  }

  if (entry.role === "peer")
    return (
      <article className="agent-conversation-message">
        <details
          open
          className="agent-conversation-thinking agent-conversation-soreno"
        >
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span className="agent-conversation-notice-summary">
              {s.peerMessage(from ?? entry.from)}
            </span>
          </summary>
          <MarkdownContent
            className="agent-conversation-prose"
            content={entry.text}
          />
        </details>
        <Images images={entry.images} s={s} />
        {copyActions(entry.text)}
      </article>
    );
  // Like the tool calls it comes from.
  if (entry.role === "background")
    return hideTools && entry.images.length === 0 ? null : (
      <article className="agent-conversation-message is-agent">
        {(hideTools ? [] : entry.tasks).map((task, index) => (
          <details
            key={index}
            className={`agent-conversation-tool is-${task.outcome === "failed" ? "error" : "done"}`}
          >
            <summary>
              <span className="agent-conversation-tool-icon" aria-hidden="true">
                <Timer size={14} />
              </span>
              <span className="agent-conversation-tool-name">
                {s.backgroundTask}
              </span>
              <code className="agent-conversation-tool-subject">
                {task.name}
              </code>
              <span className="agent-conversation-tool-status">
                {s.backgroundStatus(task.outcome, task.exitCode)}
                {task.durationMs !== null
                  ? ` · ${s.duration(task.durationMs)}`
                  : null}
              </span>
            </summary>
            {task.output ? <Output text={task.output} s={s} /> : null}
          </details>
        ))}
        <Images images={entry.images} s={s} />
      </article>
    );
  if (entry.role === "user" || entry.role === "btw") {
    const notices =
      entry.role === "btw" || entry.images.length
        ? null
        : sorenoNotices(entry.text);
    if (notices)
      return (
        <article className="agent-conversation-message">
          {notices.map(({ summary, details }, index) =>
            details ? (
              <details
                key={index}
                className="agent-conversation-thinking agent-conversation-soreno"
              >
                <summary>
                  <ChevronRight size={14} aria-hidden="true" />
                  <span className="agent-conversation-notice-summary">
                    {summary}
                  </span>
                </summary>
                <MarkdownContent
                  className="agent-conversation-prose"
                  content={details}
                />
              </details>
            ) : (
              <p key={index} className="agent-conversation-notice">
                {summary}
              </p>
            ),
          )}
          {copyActions(entry.text.trim())}
        </article>
      );
    const { text, files } =
      entry.role === "btw"
        ? { text: entry.text, files: [] }
        : splitAgentConversationPrompt(entry.text);
    return (
      <article className="agent-conversation-message">
        {entry.role === "btw" ? (
          <p className="agent-conversation-notice agent-conversation-steer">
            {s.btwSteer}
          </p>
        ) : null}
        <Images images={entry.images} s={s} />
        {text
          ? userRow(
              text,
              entry.role === "btw"
                ? text
                : // Split keeps [text, blank, skill name] triples.
                  text.split(/(^|\s)\/skill:(\S+)/).map((part, index) =>
                    index % 3 === 2 ? (
                      <span key={index} className="agent-conversation-skill">
                        {part}
                      </span>
                    ) : (
                      part
                    ),
                  ),
            )
          : null}
        {files.length > 0 ? (
          <ul className="agent-conversation-files" aria-label={s.attachments}>
            {files.map((file, index) => (
              <li key={index}>
                <FileText size={13} aria-hidden="true" />
                <span>{file.name}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </article>
    );
  }
  if (entry.role === "notice") {
    const { notice } = entry;
    if (notice.kind === "output")
      return (
        <pre className="agent-conversation-command-output">
          {notice.message}
        </pre>
      );
    if (notice.kind === "changelog")
      return (
        <MarkdownContent
          className="agent-conversation-prose"
          content={notice.markdown}
        />
      );
    if (notice.kind === "goal") {
      const { goal } = notice;
      if (!goal) return <p className="agent-conversation-notice">{s.noGoal}</p>;
      return (
        <article className="agent-conversation-message">
          {userRow(
            goal.objective,
            <>
              <div className="agent-conversation-goal-heading">
                <Target size={14} aria-hidden="true" />
                {s.goal}
                {goal.status !== "active"
                  ? ` · ${label(s.goalStatuses, goal.status)}`
                  : null}
              </div>
              {goal.objective}
            </>,
          )}
        </article>
      );
    }
    if (notice.kind === "compacted") {
      const title = `${
        notice.method ? label(s.compactionMethods, notice.method) : s.compaction
      }${s.compacted(notice.tokensBefore, notice.tokensAfter)}`;
      if (!notice.summary)
        return <p className="agent-conversation-notice">{title}</p>;
      return (
        <details className="agent-conversation-thinking">
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span className="agent-conversation-notice-summary">{title}</span>
          </summary>
          <MarkdownContent
            className="agent-conversation-prose"
            content={notice.summary}
          />
        </details>
      );
    }
    // OMP info notices can list hundreds of names (e.g. mounted MCP tools).
    if (notice.kind === "info" && notice.message.length > 200)
      return (
        <details className="agent-conversation-thinking">
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span className="agent-conversation-notice-summary">
              {notice.message}
            </span>
          </summary>
          <p className="agent-conversation-notice">{notice.message}</p>
        </details>
      );
    return (
      <p
        className={`agent-conversation-notice${notice.kind === "error" ? " is-error" : ""}`}
        role={notice.kind === "error" ? "alert" : undefined}
      >
        {notice.kind === "retry"
          ? s.retry(notice.attempt, notice.maxAttempts, notice.message)
          : notice.kind === "history-deferred"
            ? s.historyDeferred
            : notice.message}
      </p>
    );
  }
  // Running agents live in the dock above the composer; the transcript keeps the finished ones.
  const finished = subagents.filter(({ status }) => status !== "running");
  const blocks = entry.blocks.filter((block) => {
    if (block.type === "text") return block.text.trim();
    if (hideTools)
      return (
        block.type === "tool" &&
        (isSkillRead(block) ||
          block.images.length > 0 ||
          (block.name === "task" &&
            finished.some((agent) => agent.parentToolCallId === block.id)))
      );
    return block.type === "tool" || block.text.trim();
  });
  if (blocks.length === 0 && !entry.error && !entry.aborted) return null;
  return (
    <article className="agent-conversation-message is-agent">
      {blocks.map((block) => (
        // A block can appear later among the shown ones; an open preview must keep its image.
        <Fragment key={entry.blocks.indexOf(block)}>
          {hideTools && block.type === "tool" && !isSkillRead(block) ? null : (
            <Block
              block={block}
              streaming={entry.streaming}
              awaiting={block.type === "tool" && awaiting.has(block.id)}
              linkedImages={linkedImages}
              s={s}
            />
          )}
          {block.type === "tool" ? (
            <Images images={block.images} s={s} />
          ) : null}
          {block.type === "tool" && block.name === "task" ? (
            <SubagentList
              agents={finished.filter(
                (agent) => agent.parentToolCallId === block.id,
              )}
              s={s}
            />
          ) : null}
          {/* Under the text it copies: tools may follow it in the same reply. */}
          {block.type === "text" && !entry.streaming ? (
            <div
              className="agent-conversation-actions"
              role="group"
              aria-label={s.messageActions}
            >
              <CopyButton text={block.text.trim()} onCopy={onCopy} s={s} />
            </div>
          ) : null}
        </Fragment>
      ))}
      {entry.error ? (
        <p className="agent-conversation-notice is-error" role="alert">
          {entry.error}
        </p>
      ) : entry.aborted ? (
        <p className="agent-conversation-notice">{s.aborted}</p>
      ) : null}
    </article>
  );
});

function Images({
  images,
  s,
}: {
  images: readonly AgentConversationImage[];
  s: Strings;
}) {
  if (images.length === 0) return null;
  return (
    <div className="agent-conversation-images">
      {images.map((image, index) => (
        <AgentImagePreview
          key={index}
          src={`data:${image.mimeType};base64,${image.data}`}
          name={s.image(index + 1)}
          label={s.previewAttachment(s.image(index + 1))}
        />
      ))}
    </div>
  );
}

// Loaded skills stay visible with tools hidden: they tell how the agent works.
function isSkillRead(block: AgentConversationBlock) {
  return (
    block.type === "tool" &&
    block.name === "read" &&
    typeof block.args.path === "string" &&
    block.args.path.startsWith("skill://")
  );
}

function CopyButton({
  text,
  onCopy,
  s,
}: {
  text: string;
  onCopy: (text: string) => Promise<boolean>;
  s: Strings;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const label = copied ? s.copied : s.copy;
  return (
    <IconButton
      size="small"
      aria-label={label}
      title={label}
      onClick={() => void onCopy(text).then(setCopied)}
    >
      {copied ? <Check className="app-icon-button-feedback" /> : <Copy />}
    </IconButton>
  );
}

const TOOL_ICONS: Record<string, LucideIcon> = {
  bash: SquareTerminal,
  eval: SquareTerminal,
  edit: FilePen,
  write: FilePen,
  read: FileText,
  grep: FileSearch,
  find: FileSearch,
  search: FileSearch,
  ls: FileSearch,
  task: Bot,
  wait: Timer,
  web_search: Globe,
  fetch: Globe,
  browser: Globe,
  todo: ListTodo,
  ask: MessageCircleQuestion,
};

/** The one argument that tells what a call works on. */
function toolSubject(tool: AgentConversationTool) {
  const { args } = tool;
  if (Array.isArray(args.tasks))
    return args.tasks
      .map((task) =>
        task && typeof task === "object" && typeof task.name === "string"
          ? task.name
          : "",
      )
      .filter(Boolean)
      .join(", ");
  for (const key of [
    "command",
    "path",
    "pattern",
    "query",
    "url",
    "description",
  ]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  // A hashline edit names its file as the model wrote it, in its first line: `[path#TAG]`.
  const input = typeof args.input === "string" ? args.input : "";
  return /^\[([^\]#\n]+)#/.exec(input)?.[1] ?? tool.changes?.[0]?.path ?? "";
}

/** What an edit or a write changed; null for the other tools. */
function toolChanges(tool: AgentConversationTool) {
  if (tool.status === "error") return null;
  if (tool.changes?.length) return tool.changes;
  if (tool.name === "write" && typeof tool.args.content === "string")
    return [
      {
        path: typeof tool.args.path === "string" ? tool.args.path : null,
        lines: tool.args.content
          .replace(/\n$/, "")
          .split("\n")
          .map((text, index): AgentConversationDiffLine => ({
            kind: "added",
            line: index + 1,
            text,
          })),
      },
    ];
  return null;
}

function Block({
  block,
  streaming,
  awaiting,
  linkedImages,
  s,
}: {
  block: AgentConversationBlock;
  streaming: boolean;
  awaiting: boolean;
  linkedImages: MarkdownLocalLinks;
  s: Strings;
}) {
  if (block.type === "text")
    return (
      <MarkdownContent
        className="agent-conversation-prose"
        content={block.text}
        localLinks={linkedImages}
      />
    );
  if (block.type === "thinking")
    return (
      <details className="agent-conversation-thinking">
        <summary>
          <ChevronRight size={14} aria-hidden="true" />
          {s.reasoning}
        </summary>
        <p>{block.text.trim()}</p>
      </details>
    );
  return (
    <ToolRow tool={block} streaming={streaming} awaiting={awaiting} s={s} />
  );
}

function ToolRow({
  tool,
  streaming,
  awaiting,
  s,
}: {
  tool: AgentConversationTool;
  streaming: boolean;
  awaiting: boolean;
  s: Strings;
}) {
  const Icon = Object.prototype.hasOwnProperty.call(TOOL_ICONS, tool.name)
    ? TOOL_ICONS[tool.name]
    : Wrench;
  const changes = toolChanges(tool);
  const added = changes?.reduce(
    (sum, file) =>
      sum + file.lines.filter(({ kind }) => kind === "added").length,
    0,
  );
  const removed = changes?.reduce(
    (sum, file) =>
      sum + file.lines.filter(({ kind }) => kind === "removed").length,
    0,
  );
  // A question lasts as long as the user takes to answer: no duration to show.
  const timed =
    (tool.status === "done" || tool.status === "error") && tool.name !== "ask";
  // A call the model is still writing has no name yet.
  const preparing = !tool.name;
  // A running question only waits on the user.
  const answering = tool.name === "ask" && tool.status === "running";
  const blocked = awaiting || answering;
  const running =
    !blocked &&
    (tool.status === "running" || (tool.status === "pending" && streaming));
  const status = awaiting
    ? s.toolAwaiting
    : answering
      ? s.toolAnswering
      : preparing
        ? s.toolPreparing
        : s.toolStatus[tool.status];
  const detail = changes?.length ? (
    changes.map((file, index) => (
      <Diff
        key={index}
        path={changes.length > 1 ? file.path : null}
        lines={file.lines}
        s={s}
      />
    ))
  ) : tool.output ? (
    <Output text={tool.output} s={s} />
  ) : null;
  return (
    <details
      className={`agent-conversation-tool is-${blocked ? "awaiting" : tool.status}`}
    >
      <summary title={tool.intent ?? undefined}>
        <span className="agent-conversation-tool-icon" aria-hidden="true">
          {running ? (
            <LoaderCircle className="app-loading-spinner" size={14} />
          ) : (
            <Icon size={14} />
          )}
        </span>
        <span className="agent-conversation-tool-name">
          {preparing ? s.toolPreparing : s.toolName(tool.name)}
        </span>
        <code className="agent-conversation-tool-subject">
          {toolSubject(tool)}
        </code>
        {added || removed ? (
          <span className="agent-conversation-tool-changes">
            {added ? <span className="git-lines-added">+{added}</span> : null}
            {removed ? (
              <span className="git-lines-deleted">−{removed}</span>
            ) : null}
          </span>
        ) : null}
        {preparing ? null : (
          <span className="agent-conversation-tool-status">
            {status}
            {timed && tool.durationMs !== null
              ? ` · ${s.duration(tool.durationMs)}`
              : null}
          </span>
        )}
      </summary>
      {tool.intent ? (
        <p className="agent-conversation-tool-intent">{tool.intent}</p>
      ) : null}
      {detail}
    </details>
  );
}

function Output({ text, s }: { text: string; s: Strings }) {
  const lines = text.replace(/\n$/, "").split("\n");
  const hidden = lines.length - PREVIEW_LINES;
  return (
    <pre className="agent-conversation-tool-output">
      {hidden > 0 ? lines.slice(0, PREVIEW_LINES).join("\n") : text}
      {hidden > 0 ? (
        <span className="agent-conversation-more">{`\n${s.moreLines(hidden)}`}</span>
      ) : null}
    </pre>
  );
}

function Diff({
  path,
  lines,
  s,
}: {
  path: string | null;
  lines: AgentConversationDiffLine[];
  s: Strings;
}) {
  const hidden = lines.length - PREVIEW_LINES;
  return (
    <div className="agent-conversation-diff">
      {path ? <div className="agent-conversation-diff-path">{path}</div> : null}
      <pre>
        {lines.slice(0, PREVIEW_LINES).map((line, index) => (
          <span key={index} className={`is-${line.kind}`}>
            <span className="agent-conversation-diff-gutter" aria-hidden="true">
              {line.line ?? ""}
            </span>
            <span className="agent-conversation-diff-sign" aria-hidden="true">
              {line.kind === "added"
                ? "+"
                : line.kind === "removed"
                  ? "−"
                  : " "}
            </span>
            {line.kind === "gap" ? line.text || "⋯" : line.text}
            {"\n"}
          </span>
        ))}
        {hidden > 0 ? (
          <span className="is-gap">{s.moreLines(hidden)}</span>
        ) : null}
      </pre>
    </div>
  );
}

export function Elapsed({
  since,
  s,
}: {
  since: number;
  s: AgentStrings["conversation"];
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - since) / 1000);
  // A second's work needs no counter.
  return seconds >= 2 ? (
    <span className="agent-conversation-elapsed">{s.elapsed(seconds)}</span>
  ) : null;
}

export function Stopped({
  exit,
  idle,
  resumable,
  remote,
  models,
  onStart,
  onModel,
  s,
}: {
  exit: AgentConversationState["exit"];
  idle: boolean;
  resumable: boolean;
  remote: boolean;
  /** Offered when OMP cannot resume with the conversation's model. */
  models: readonly AgentConversationModel[];
  onStart: () => void;
  onModel: (modelKey: string) => void;
  s: AgentStrings["conversation"];
}) {
  // OpenSSH exits 255 when the connection drops, e.g. after the computer slept.
  const connectionLost = remote && exit?.exitCode === 255;
  const crashed = !!exit && exit.exitCode !== 0 && !connectionLost;
  const modelRestore = exit?.modelRestore ?? null;
  // OMP's message names the model; its stack trace says nothing more.
  const details = modelRestore ?? (crashed ? exit.stderr.trim() : "");
  return (
    <div className={`agent-conversation-stopped${crashed ? " is-error" : ""}`}>
      {crashed ? <CircleAlert size={16} aria-hidden="true" /> : null}
      <p>
        {connectionLost
          ? s.connectionLost
          : modelRestore
            ? s.modelUnavailable
            : crashed
              ? s.crashed(exit.exitCode)
              : idle
                ? s.idle
                : s.stopped}
      </p>
      {details ? (
        <pre className="agent-conversation-tool-output">{details}</pre>
      ) : null}
      {modelRestore && models.length > 0 ? (
        <Select
          size="small"
          popupClassName="agent-conversation-select-popup agent-conversation-model-popup"
          aria-label={s.chooseModel}
          value=""
          valueLabel={s.chooseModel}
          options={modelSelectOptions(models)}
          onValueChange={onModel}
          search={{ placeholder: s.modelSearch, empty: s.noModel }}
        />
      ) : null}
      <Button
        size="small"
        variant={modelRestore ? "secondary" : "primary"}
        onClick={onStart}
      >
        {resumable ? s.resume : s.start}
      </Button>
    </div>
  );
}
