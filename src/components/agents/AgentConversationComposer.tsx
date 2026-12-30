import { Menu } from "@base-ui/react/menu";
import {
  ArrowUp,
  Ellipsis,
  EyeOff,
  FileText,
  History,
  LoaderCircle,
  Paperclip,
  Sparkle,
  Square,
  SquarePen,
  SquareSlash,
  X,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { searchProjectFiles } from "../../data/projectFilesApi";
import type {
  AgentConversationModel,
  AgentConversationState,
} from "../../domain/agentConversation";
import {
  agentConversationCommandAt,
  agentConversationCommandMatches,
  insertAgentConversationCommand,
  type AgentConversationCommandToken,
} from "../../domain/agentConversationCommands";
import {
  AGENT_CONVERSATION_IMAGE_MARKERS,
  agentConversationImageCount,
  type AgentConversationAttachment,
} from "../../domain/agentConversationAttachments";
import {
  agentConversationHistory,
  recallAgentConversationMessage,
  type AgentConversationRecall,
} from "../../domain/agentConversationHistory";
import {
  agentConversationMentionAt,
  agentConversationMentionToken,
  insertAgentConversationMention,
  interleaveMentionPaths,
  type AgentConversationMention,
  type AgentConversationMentionRoot,
} from "../../domain/agentConversationMentions";
import { isImeComposing, listNavigation } from "../../domain/keyboard";
import { projectFileName, projectFileParent } from "../../domain/projectFiles";
import { readRecentProjectFiles } from "../../domain/recentProjectFiles";
import { useContentStableValue } from "../../hooks/useContentStableValue";
import { useStoredPreference } from "../../hooks/useStoredPreference";
import { useAppSettings } from "../../settings";
import { FileIcon } from "../FileIcon";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuSurface } from "../ui/Menu";
import { Select } from "../ui/Select";
import { AgentImagePreview } from "./AgentImagePreview";
import { AgentConversationDraftBackdrop } from "./AgentConversationDraftBackdrop";
import { label } from "./agentConversationStrings";
import type { AgentStrings } from "./agentStrings";
import "./AgentConversationComposer.css";

type Strings = AgentStrings["conversation"];

const MENTION_RESULTS = 8;
const MENTION_SEARCH_DELAY = 60;

export type PendingAttachment = { id: number; name: string };

type AgentConversationComposerProps = {
  /** `@` completes the paths of these projects: the folder OMP runs in, or a group overview's members. */
  mentionRoots: readonly AgentConversationMentionRoot[];
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (draft: string) => void;
  attachments: readonly AgentConversationAttachment[];
  onAttach: (files: File[]) => void;
  /** A paste without text nor files: an image may only be on the native clipboard. */
  onPasteWithoutFiles: () => void;
  onRemoveAttachment: (index: number) => void;
  /** Files still being read or transferred, each cancellable: sending waits for them. */
  pending: readonly PendingAttachment[];
  onCancelPending: (id: number) => void;
  conversation: Pick<
    AgentConversationState,
    | "busy"
    | "background"
    | "compacting"
    | "entries"
    | "goal"
    | "queued"
    | "model"
    | "models"
    | "commands"
    | "thinkingLevel"
    | "thinkingLevels"
    | "thinkingAuto"
    | "modelPreset"
    | "compactionPercent"
    | "planMode"
    | "extendedContext"
    | "computerActive"
    | "loop"
    | "fastMode"
    | "advisors"
    | "stats"
  >;
  canDraft: boolean;
  ready: boolean;
  /** Running, with no step, compaction or conversation switch in progress. */
  idle: boolean;
  /** OMP has yet to tell whether a sent prompt runs: a skill sent now would steer that turn. */
  turnStarting: boolean;
  /** A conversation switch is pending: the draft can be neither edited nor sent. */
  locked: boolean;
  onSubmit: () => void;
  /** Sends a command beside the draft. */
  onRunCommand: (name: string) => void;
  onAbort: () => void;
  presets: readonly string[];
  onModelChange: (modelKey: string) => void;
  onModelsOpen: () => void;
  modelsLoading: boolean;
  onPresetChange: (name: string | null) => void;
  onThinkingLevelChange: (level: string) => void;
  onNewConversation: () => void;
  onResumeConversation: () => void;
  toolsHidden: boolean;
  onToolsHiddenChange: (hidden: boolean) => void;
  s: Strings;
};

const SKILL_PREFIX = "skill:";
const parsePinnedSkill = (stored: string | null) => stored ?? "";

// OMP preset names hold no parentheses.
const NO_PRESET = "(none)";

/** `provider/id`: two providers may serve the same model id. */
export const modelKey = (model: { provider: string; id: string }) =>
  `${model.provider}/${model.id}`;

export function modelSelectOptions(models: readonly AgentConversationModel[]) {
  const severalProviders = models.some(
    ({ provider }) => provider !== models[0].provider,
  );
  return models.map((model) => {
    const { provider, id, name } = model;
    const namesakes = models.filter(
      (other) => other !== model && other.name === name,
    );
    let hint = severalProviders ? provider : undefined;
    // Dated snapshots share their family's name: the id tells them apart, unless another provider serves it too.
    if (namesakes.some((other) => other.provider === provider))
      hint = namesakes.some(
        (other) => other.provider !== provider && other.id === id,
      )
        ? `${provider} · ${id}`
        : id;
    return { value: modelKey(model), label: name, hint };
  });
}

// Resizing a textarea doesn't scroll its selection back into view.
function revealSelection(textarea: HTMLTextAreaElement) {
  if (textarea.scrollHeight <= textarea.clientHeight) return;
  const caret =
    textarea.selectionDirection === "backward"
      ? textarea.selectionStart
      : textarea.selectionEnd;
  if (caret === textarea.value.length) {
    textarea.scrollTop = textarea.scrollHeight;
    return;
  }
  // Measure the wrapped line without changing the selection or the chip markup.
  const mirror = document.createElement("div");
  mirror.className = "agent-conversation-draft-backdrop";
  mirror.style.visibility = "hidden";
  mirror.style.scrollbarGutter = "auto";
  mirror.style.width = `${textarea.clientWidth}px`;
  const tail = document.createElement("span");
  tail.textContent = textarea.value.slice(caret);
  mirror.append(textarea.value.slice(0, caret), tail);
  textarea.before(mirror);
  const top = tail.offsetTop;
  const bottom = top + parseFloat(getComputedStyle(textarea).lineHeight);
  mirror.remove();
  if (top < textarea.scrollTop) textarea.scrollTop = top;
  else if (bottom > textarea.scrollTop + textarea.clientHeight)
    textarea.scrollTop = bottom - textarea.clientHeight;
}

export function AgentConversationComposer({
  mentionRoots,
  textareaRef,
  draft,
  onDraftChange,
  attachments,
  onAttach,
  onPasteWithoutFiles,
  onRemoveAttachment,
  pending,
  onCancelPending,
  conversation,
  canDraft,
  ready,
  idle,
  turnStarting,
  locked,
  onSubmit,
  onRunCommand,
  onAbort,
  presets,
  onModelChange,
  onModelsOpen,
  modelsLoading,
  onPresetChange,
  onThinkingLevelChange,
  onNewConversation,
  onResumeConversation,
  toolsHidden,
  onToolsHiddenChange,
  s,
}: AgentConversationComposerProps) {
  const previewId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<AgentConversationAttachment | null>(
    null,
  );
  const previewAttachment =
    preview?.kind === "file" && attachments.includes(preview) ? preview : null;
  const { stats } = conversation;
  const working = conversation.busy || conversation.compacting;
  const escapeStops =
    working && !draft && !attachments.length && !pending.length;
  const stopLabel = conversation.background ? s.stopBackground : s.stop;
  const stopHint = conversation.background ? s.stopBackground : s.stopHint;
  const mentionListId = useId();
  // Callers rebuild the list on each render: key the searches on its content.
  const [, roots] = useContentStableValue(mentionRoots);
  const [mention, setMention] = useState<AgentConversationMention | null>(null);
  const [mentionResults, setMentionResults] = useState<{
    query: string;
    paths: string[];
  } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionCaret = useRef<number | null>(null);
  const mentionRefresh = useRef<Promise<unknown>>(Promise.resolve());
  // A late selection event must not reopen a completed or dismissed token.
  const mentionDone = useRef<{ text: string; caret: number } | null>(null);
  // The draft may have changed without a caret event (sent, restored): drop a stale mention.
  const activeMention =
    mention && !locked && draft.startsWith(`@${mention.query}`, mention.start)
      ? mention
      : null;
  const mentionPaths =
    activeMention && mentionResults?.query === activeMention.query
      ? mentionResults.paths
      : [];
  const mentionStart = activeMention?.start;
  const mentionQuery = activeMention?.query;
  const [command, setCommand] = useState<AgentConversationCommandToken | null>(
    null,
  );
  const activeCommand =
    command && !locked && draft.startsWith(`/${command.query}`, command.start)
      ? command
      : null;
  const { hiddenChatCommands } = useAppSettings().settings;
  // The pinned skill's command name, shared by every conversation; empty without one.
  const [pinnedSkill, setPinnedSkill] = useStoredPreference(
    "soreno.agents.pinned-skill.v1",
    "soreno:agents-pinned-skill-change",
    parsePinnedSkill,
  );
  const pinnedSkillName = pinnedSkill.slice(SKILL_PREFIX.length);
  // OMP would send a skill it does not know to the model as plain text.
  const skillAvailable = conversation.commands.some(
    ({ name }) => name === pinnedSkill,
  );
  const skillOptions = useMemo(
    () =>
      conversation.commands
        .filter(
          ({ name }) =>
            name.startsWith(SKILL_PREFIX) && !hiddenChatCommands.includes(name),
        )
        .map(({ name, description }) => ({
          value: name,
          label: name.slice(SKILL_PREFIX.length),
          description,
        })),
    [conversation.commands, hiddenChatCommands],
  );
  const commandMatches = activeCommand
    ? agentConversationCommandMatches(
        conversation.commands.filter(
          ({ name }) => !hiddenChatCommands.includes(name),
        ),
        activeCommand,
      )
    : [];
  const suggestions = mentionPaths.length || commandMatches.length;
  const commandStart = activeCommand?.start;
  const commandQuery = activeCommand?.query;
  const [recall, setRecall] = useState<AgentConversationRecall>(null);
  const hasChips = AGENT_CONVERSATION_IMAGE_MARKERS.test(draft);
  const backdrop = useRef<HTMLDivElement>(null);

  function syncBackdrop() {
    if (backdrop.current && textareaRef.current)
      backdrop.current.scrollTop = textareaRef.current.scrollTop;
  }

  // Grows with its content up to the stylesheet's max height.
  // shortcut: an agent text size change keeps a pending draft's old height until the next edit; add the scale to the deps if users notice.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
    syncBackdrop();
  }, [draft, textareaRef]);

  // No dependencies: a completion may leave the draft unchanged and only move the caret.
  useLayoutEffect(() => {
    if (mentionCaret.current === null) return;
    textareaRef.current?.setSelectionRange(
      mentionCaret.current,
      mentionCaret.current,
    );
    mentionCaret.current = null;
  });

  // Refreshes the file index once per mention: its keystrokes then search the cached one.
  useEffect(() => {
    if (mentionStart === undefined) return;
    mentionRefresh.current = Promise.allSettled(
      roots.map((root) => searchProjectFiles(root.projectId, "", true)),
    );
  }, [roots, mentionStart]);

  // shortcut: a catalog update shrinking the open list keeps a stale index (Enter falls back to the first); reset on `conversation.commands` if it bites.
  useEffect(() => setMentionIndex(0), [commandStart, commandQuery]);

  useLayoutEffect(() => {
    if (!suggestions) return;
    document
      .getElementById(`${mentionListId}-${mentionIndex}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [mentionListId, mentionIndex, suggestions, mentionResults]);

  const suggestionsOpen = suggestions > 0;
  const hasGoal = !!conversation.goal;
  // shortcut: without a goal, closing completions in a chat squeezed below the composer (Services dock) leaves a tall draft's caret scrolled out of view; drop the hasGoal gate if users hit it.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!hasGoal || suggestionsOpen || !textarea) return;
    const revealFocusedDraft = (entries?: ResizeObserverEntry[]) => {
      if (textarea !== document.activeElement) return;
      if (!entries || entries.some(({ target }) => target === textarea)) {
        revealSelection(textarea);
        syncBackdrop();
      }
      textarea.scrollIntoView?.({ block: "nearest" });
    };
    const body = textarea.closest(".agent-conversation-body");
    if (!body || typeof ResizeObserver === "undefined") {
      revealFocusedDraft();
      return;
    }
    // The first observation also restores the caret whenever the menu closes.
    const observer = new ResizeObserver(revealFocusedDraft);
    observer.observe(body);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [hasGoal, suggestionsOpen, textareaRef]);

  useLayoutEffect(() => {
    if (!suggestionsOpen || typeof ResizeObserver === "undefined") return;
    const menu = document.getElementById(mentionListId);
    if (!menu) return;
    const observer = new ResizeObserver(() => {
      menu
        .querySelector('[aria-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest" });
    });
    observer.observe(menu);
    // At its minimum height the menu can still move outside the chat.
    if (menu.parentElement) observer.observe(menu.parentElement);
    const body = menu.closest(".agent-conversation-body");
    if (body) observer.observe(body);
    return () => observer.disconnect();
  }, [mentionListId, suggestionsOpen]);

  useEffect(() => {
    setMentionIndex(0);
    if (mentionQuery === undefined) return;
    const prefixed = (root: AgentConversationMentionRoot, paths: string[]) =>
      paths
        .map((path) => (root.folder ? `${root.folder}/${path}` : path))
        .filter((path) => agentConversationMentionToken(path) !== null);
    if (!mentionQuery) {
      setMentionResults({
        query: "",
        paths: interleaveMentionPaths(
          roots.map((root) =>
            prefixed(root, readRecentProjectFiles(root.projectId)),
          ),
          MENTION_RESULTS,
        ),
      });
      return;
    }
    // `@folder/…` searches only that member.
    const scoped = roots.find(
      (root) => root.folder && mentionQuery.startsWith(`${root.folder}/`),
    );
    const searches = scoped
      ? [{ root: scoped, query: mentionQuery.slice(scoped.folder.length + 1) }]
      : roots.map((root) => ({ root, query: mentionQuery }));
    let current = true;
    const timer = window.setTimeout(async () => {
      // Searching before the refresh ends would read a stale or cold inventory.
      await mentionRefresh.current;
      if (!current) return;
      Promise.all(
        searches.map(({ root, query }) =>
          query
            ? searchProjectFiles(
                root.projectId,
                query,
                false,
                readRecentProjectFiles(root.projectId),
              )
                .then((result) =>
                  prefixed(
                    root,
                    result.entries.map((entry) => entry.path),
                  ),
                )
                // A failed search leaves the mention as typed text, without hiding other members' results.
                .catch(() => [])
            : prefixed(root, readRecentProjectFiles(root.projectId)),
        ),
      ).then((lists) => {
        if (!current) return;
        setMentionResults({
          query: mentionQuery,
          paths: interleaveMentionPaths(lists, MENTION_RESULTS),
        });
      });
    }, MENTION_SEARCH_DELAY);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [roots, mentionQuery]);

  function updateMention(textarea: HTMLTextAreaElement) {
    const caret = textarea.selectionStart;
    const done = mentionDone.current;
    const collapsed = caret === textarea.selectionEnd;
    if (
      done &&
      (!collapsed || done.caret !== caret || done.text !== textarea.value)
    )
      mentionDone.current = null;
    const open = collapsed && !mentionDone.current;
    setMention(open ? agentConversationMentionAt(textarea.value, caret) : null);
    setCommand(open ? agentConversationCommandAt(textarea.value, caret) : null);
  }

  function chooseMention(path: string) {
    if (!activeMention) return;
    const next = insertAgentConversationMention(draft, activeMention, path);
    if (!next) return;
    mentionCaret.current = next.caret;
    mentionDone.current = next;
    setMention(null);
    onDraftChange(next.text);
  }

  function chooseCommand(name: string) {
    if (!activeCommand) return;
    const next = insertAgentConversationCommand(draft, activeCommand, name);
    mentionCaret.current = next.caret;
    mentionDone.current = next;
    setCommand(null);
    onDraftChange(next.text);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(event.nativeEvent) || locked) return;
    // An Enter held on a button that hands focus here must not choose or send.
    if (event.key === "Enter" && event.repeat && !event.shiftKey)
      return event.preventDefault();
    if ((activeMention || activeCommand) && event.key === "Escape") {
      event.preventDefault();
      mentionDone.current = {
        text: draft,
        caret: event.currentTarget.selectionStart,
      };
      setMention(null);
      setCommand(null);
      return;
    }
    if (suggestions > 0) {
      const move = listNavigation(event.key, suggestions);
      if (move && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        setMentionIndex(move);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        if (mentionPaths.length > 0)
          chooseMention(mentionPaths[mentionIndex] ?? mentionPaths[0]);
        else
          chooseCommand(
            (commandMatches[mentionIndex] ?? commandMatches[0]).name,
          );
        return;
      }
    }
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    ) {
      const textarea = event.currentTarget;
      const caret = textarea.selectionStart;
      // shortcut: logical lines, so ↑ on a soft-wrapped first line recalls instead of moving up a row; measure rows if users trip on it.
      const edge =
        caret === textarea.selectionEnd &&
        (event.key === "ArrowUp"
          ? !draft.slice(0, caret).includes("\n")
          : !draft.includes("\n", caret));
      const next =
        edge &&
        recallAgentConversationMessage(
          agentConversationHistory(conversation),
          recall,
          draft,
          event.key,
        );
      if (next) {
        event.preventDefault();
        // ↑ leaves the caret on the first line, ↓ on the last: the next press keeps browsing.
        const at = event.key === "ArrowUp" ? 0 : next.text.length;
        mentionCaret.current = at;
        mentionDone.current = { text: next.text, caret: at };
        setMention(null);
        setCommand(null);
        setRecall(next.recall);
        onDraftChange(next.text);
        return;
      }
    }
    if (event.key === "Escape" && escapeStops) {
      event.preventDefault();
      onAbort();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    onSubmit();
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (locked) return event.preventDefault();
    const files = Array.from(event.clipboardData.files);
    const text = event.clipboardData.types.includes("text/plain");
    // Files wait for OMP; until then a paste that carries text keeps it.
    if (files.length > 0 && (ready || !text)) {
      event.preventDefault();
      onAttach(files);
    } else if (!text) onPasteWithoutFiles();
  }

  const models = conversation.models;
  const currentModel = conversation.model;
  // OMP 19.8.8 leaves out `off` for a model that always thinks: `auto` then comes first.
  const thinkingLevels = conversation.thinkingAuto
    ? [
        ...conversation.thinkingLevels.filter((level) => level === "off"),
        "auto",
        ...conversation.thinkingLevels.filter((level) => level !== "off"),
      ]
    : conversation.thinkingLevels;
  const thinkingLevel =
    thinkingLevels.length > 1 ? conversation.thinkingLevel : null;
  const modelLabel = thinkingLevel ? s.modelAndThinking : s.model;
  const modelOptions = useMemo(() => {
    const options = modelSelectOptions(models);
    if (!currentModel) return options;
    const key = modelKey(currentModel);
    const index = options.findIndex((option) => option.value === key);
    // First so the keyboard highlight keeps it on arrival; kept even if dropped from the list (credentials removed).
    if (index < 0)
      options.unshift({
        value: key,
        label: currentModel.name,
        hint: currentModel.provider,
      });
    else if (index > 0) options.unshift(options.splice(index, 1)[0]);
    return options;
  }, [models, currentModel]);

  return (
    <div className="agent-conversation-composer">
      {mentionPaths.length > 0 ? (
        <MenuSurface
          id={mentionListId}
          role="listbox"
          aria-label={s.mentionFiles}
          className="agent-conversation-mentions"
        >
          {mentionPaths.map((path, index) => (
            <MenuItem
              key={path}
              id={`${mentionListId}-${index}`}
              role="option"
              aria-selected={index === mentionIndex}
              selected={index === mentionIndex}
              tabIndex={-1}
              leading={<FileIcon name={projectFileName(path)} size={14} />}
              title={path}
              // Keeps the focus, and so the caret, in the draft.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setMentionIndex(index)}
              onClick={() => chooseMention(path)}
            >
              {projectFileName(path)}
              {projectFileParent(path) ? (
                <span className="agent-conversation-mention-detail">
                  {projectFileParent(path)}
                </span>
              ) : null}
            </MenuItem>
          ))}
        </MenuSurface>
      ) : commandMatches.length > 0 ? (
        <MenuSurface
          id={mentionListId}
          role="listbox"
          aria-label={s.commands}
          className="agent-conversation-mentions"
        >
          {commandMatches.map(({ name, description }, index) => (
            <MenuItem
              key={name}
              id={`${mentionListId}-${index}`}
              role="option"
              aria-selected={index === mentionIndex}
              selected={index === mentionIndex}
              tabIndex={-1}
              leading={
                name.startsWith("skill:") ? <Sparkle /> : <SquareSlash />
              }
              title={description || name}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setMentionIndex(index)}
              onClick={() => chooseCommand(name)}
            >
              {name}
              {description ? (
                <span className="agent-conversation-mention-detail">
                  {description}
                </span>
              ) : null}
            </MenuItem>
          ))}
        </MenuSurface>
      ) : null}
      <div
        className="agent-conversation-input"
        // The whole frame reads as the field: a click on its padding writes.
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          textareaRef.current?.focus();
        }}
      >
        {attachments.length > 0 || pending.length > 0 ? (
          <ul
            className="agent-conversation-attachments"
            aria-label={s.attachments}
          >
            {attachments.map((attachment, index) => {
              // Images go by the number of their marker in the draft.
              const name =
                attachment.kind === "image"
                  ? s.image(
                      agentConversationImageCount(
                        attachments.slice(0, index + 1),
                      ),
                    )
                  : attachment.name;
              return (
                <li key={index}>
                  {attachment.kind === "image" ? (
                    <AgentImagePreview
                      src={`data:${attachment.image.mimeType};base64,${attachment.image.data}`}
                      name={attachment.name}
                      label={s.previewAttachment(name)}
                    />
                  ) : (
                    <FileText size={14} aria-hidden="true" />
                  )}
                  {attachment.kind === "file" ? (
                    <button
                      type="button"
                      className="agent-conversation-attachment-toggle"
                      aria-label={s.previewAttachment(name)}
                      aria-expanded={previewAttachment === attachment}
                      aria-controls={
                        previewAttachment === attachment ? previewId : undefined
                      }
                      title={name}
                      onClick={() =>
                        setPreview(preview === attachment ? null : attachment)
                      }
                    >
                      {name}
                    </button>
                  ) : (
                    <span title={attachment.name}>{name}</span>
                  )}
                  <IconButton
                    size="small"
                    aria-label={s.removeAttachment(name)}
                    title={s.removeAttachment(name)}
                    disabled={locked}
                    onClick={() => onRemoveAttachment(index)}
                  >
                    <X />
                  </IconButton>
                </li>
              );
            })}
            {pending.map((item) => (
              <li key={`pending-${item.id}`}>
                <LoaderCircle
                  className="app-loading-spinner"
                  size={14}
                  role="status"
                  aria-label={s.attachmentSending(item.name)}
                />
                <span title={item.name}>{item.name}</span>
                <IconButton
                  size="small"
                  aria-label={s.cancelAttachment(item.name)}
                  title={s.cancelAttachment(item.name)}
                  onClick={() => onCancelPending(item.id)}
                >
                  <X />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : null}
        {previewAttachment ? (
          <section
            id={previewId}
            className="agent-conversation-attachment-preview"
            aria-label={s.previewAttachment(previewAttachment.name)}
          >
            <pre tabIndex={0}>{previewAttachment.file.content}</pre>
          </section>
        ) : null}
        <div
          className={`agent-conversation-draft${hasChips ? " has-chips" : ""}`}
        >
          <AgentConversationDraftBackdrop draft={draft} ref={backdrop} />
          <textarea
            ref={textareaRef}
            aria-label={s.placeholder}
            aria-autocomplete="list"
            aria-controls={suggestions > 0 ? mentionListId : undefined}
            aria-activedescendant={
              suggestions > 0 ? `${mentionListId}-${mentionIndex}` : undefined
            }
            disabled={!canDraft}
            // Stays focusable during a switch, so the draft is kept in view.
            readOnly={locked}
            onChange={(event) => {
              mentionDone.current = null;
              onDraftChange(event.currentTarget.value);
              updateMention(event.currentTarget);
            }}
            onSelect={(event) => {
              // The completion keydown can still report the old selection.
              if (mentionCaret.current === null)
                updateMention(event.currentTarget);
            }}
            onScroll={syncBackdrop}
            onBlur={() => {
              setMention(null);
              setCommand(null);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={conversation.busy ? s.placeholderBusy : s.placeholder}
            rows={1}
            value={draft}
          />
        </div>
        <div className="agent-conversation-controls">
          <IconButton
            aria-label={s.attach}
            title={s.attach}
            disabled={!ready || locked}
            onClick={() => picker.current?.click()}
          >
            <Paperclip />
          </IconButton>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              onAttach(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          {presets.length > 0 ? (
            <Select
              size="small"
              popupClassName="agent-conversation-select-popup"
              aria-label={s.preset}
              disabled={!idle}
              value={
                conversation.modelPreset === null
                  ? NO_PRESET
                  : (conversation.modelPreset ?? "")
              }
              valueLabel={
                conversation.modelPreset === null
                  ? s.noPreset
                  : conversation.modelPreset
                    ? `${s.preset} : ${conversation.modelPreset}`
                    : s.preset
              }
              options={[
                ...presets.map((name) => ({ value: name, label: name })),
                { value: NO_PRESET, label: s.noPreset, separated: true },
              ]}
              onValueChange={(value) =>
                onPresetChange(value === NO_PRESET ? null : value)
              }
            />
          ) : null}
          {currentModel ? (
            <Select
              size="small"
              popupClassName="agent-conversation-select-popup agent-conversation-model-popup"
              aria-label={modelLabel}
              title={modelLabel}
              disabled={!idle}
              value={modelKey(currentModel)}
              valueLabel={
                <span className="agent-conversation-model-value">
                  <span>{currentModel.name}</span>
                  {thinkingLevel ? (
                    <span>· {label(s.thinkingLevels, thinkingLevel)}</span>
                  ) : null}
                </span>
              }
              options={modelOptions}
              onValueChange={onModelChange}
              onOpenChange={(open) => open && onModelsOpen()}
              search={{
                placeholder: s.modelSearch,
                empty: s.noModel,
                loading: modelsLoading ? s.modelsLoading : undefined,
                dynamic: true,
                footer: thinkingLevel ? (
                  <>
                    <div
                      className="agent-conversation-thinking-title"
                      aria-hidden="true"
                    >
                      {s.thinking}
                    </div>
                    <div
                      role="group"
                      aria-label={s.thinking}
                      className="agent-conversation-thinking-levels"
                    >
                      {thinkingLevels.map((level) => (
                        <button
                          key={level}
                          type="button"
                          aria-pressed={level === thinkingLevel}
                          disabled={!idle}
                          onClick={() => onThinkingLevelChange(level)}
                        >
                          {label(s.thinkingLevels, level)}
                        </button>
                      ))}
                    </div>
                  </>
                ) : null,
              }}
            />
          ) : null}
          {pinnedSkill || skillOptions.length > 0 ? (
            <div className="agent-conversation-skill-control">
              {pinnedSkill ? (
                <IconButton
                  aria-label={s.runSkill(pinnedSkillName)}
                  title={
                    idle && !skillAvailable
                      ? s.skillUnavailable(pinnedSkillName)
                      : s.runSkill(pinnedSkillName)
                  }
                  disabled={!idle || !skillAvailable || turnStarting}
                  onClick={() => onRunCommand(pinnedSkill)}
                >
                  <Sparkle />
                </IconButton>
              ) : null}
              <Select
                size="small"
                popupClassName="agent-conversation-select-popup agent-conversation-skill-popup"
                aria-label={s.pinSkill}
                title={s.pinSkill}
                startIcon={pinnedSkill ? undefined : <Sparkle />}
                value={pinnedSkill}
                valueLabel={pinnedSkill ? "" : s.skill}
                options={
                  pinnedSkill
                    ? [
                        ...skillOptions,
                        { value: "", label: s.unpinSkill, separated: true },
                      ]
                    : skillOptions
                }
                onValueChange={setPinnedSkill}
                search={{
                  placeholder: s.skillSearch,
                  empty: s.noSkillMatch,
                  dynamic: true,
                }}
              />
            </div>
          ) : null}
          {conversation.planMode ? (
            <span className="agent-conversation-context">{s.planMode}</span>
          ) : null}
          {conversation.extendedContext ? (
            <span className="agent-conversation-context">
              {s.extendedContext}
            </span>
          ) : null}
          {conversation.computerActive ? (
            <span className="agent-conversation-context">
              {s.computerActive}
            </span>
          ) : null}
          {conversation.loop ? (
            <span
              className="agent-conversation-context"
              title={conversation.loop === "running" ? undefined : s.loopNext}
            >
              {label(s.loopStates, conversation.loop)}
            </span>
          ) : null}
          {conversation.fastMode ? (
            <span className="agent-conversation-context">
              {conversation.fastMode === "always" ? s.alwaysFast : "Fast"}
            </span>
          ) : null}
          {conversation.advisors ? (
            <span
              className="agent-conversation-context"
              title={conversation.advisors
                .map(
                  ({ name, status, model }) =>
                    `${name} : ${label(s.advisorStatuses, status)}${model ? ` (${modelKey(model)})` : ""}`,
                )
                .join("\n")}
            >
              {s.advisors(
                conversation.advisors.filter(
                  (advisor) => advisor.status === "running" && advisor.model,
                ).length,
              )}
            </span>
          ) : null}
          <div className="agent-conversation-controls-end">
            {stats?.contextPercent != null ? (
              <span
                className="agent-conversation-context"
                title={
                  stats.contextTokens !== null && stats.contextWindow !== null
                    ? s.contextTitle(
                        stats.contextTokens,
                        stats.contextWindow,
                        stats.totalTokens,
                        stats.cost,
                        conversation.compactionPercent,
                      )
                    : undefined
                }
              >
                {s.context(stats.contextPercent)}
              </span>
            ) : null}
            <IconButton
              aria-label={s.hideTools}
              aria-pressed={toolsHidden}
              selected={toolsHidden}
              title={s.hideTools}
              onClick={() => onToolsHiddenChange(!toolsHidden)}
            >
              <EyeOff />
            </IconButton>
            <Menu.Root modal={false}>
              <Menu.Trigger
                render={
                  <IconButton aria-label={s.moreActions} title={s.moreActions}>
                    <Ellipsis />
                  </IconButton>
                }
              />
              <Menu.Portal>
                <Menu.Positioner
                  className="agent-menu-positioner"
                  sideOffset={4}
                  align="end"
                  side="top"
                  collisionPadding={8}
                >
                  <Menu.Popup
                    render={<MenuSurface className="agent-actions-menu" />}
                  >
                    <Menu.Item
                      nativeButton
                      disabled={!idle}
                      render={<MenuItem leading={<SquarePen />} />}
                      onClick={onNewConversation}
                    >
                      {s.newConversation}
                    </Menu.Item>
                    <Menu.Item
                      nativeButton
                      disabled={!idle}
                      render={<MenuItem leading={<History />} />}
                      onClick={onResumeConversation}
                    >
                      {s.resumeConversation}
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
            {/* While OMP works, an empty draft turns the send button into Stop. */}
            {working && !draft.trim() && attachments.length === 0 ? (
              <IconButton
                className="agent-conversation-send is-stop"
                aria-label={stopLabel}
                title={escapeStops ? `${stopHint} (${s.escapeKey})` : stopLabel}
                onClick={onAbort}
              >
                <Square />
              </IconButton>
            ) : (
              <IconButton
                className="agent-conversation-send"
                aria-label={s.send}
                title={s.send}
                disabled={
                  !ready ||
                  conversation.compacting ||
                  locked ||
                  pending.length > 0 ||
                  (!draft.trim() && attachments.length === 0)
                }
                onClick={onSubmit}
              >
                <ArrowUp />
              </IconButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
