import { isTauri } from "@tauri-apps/api/core";
import {
  ArrowUp,
  Blocks,
  Crosshair,
  FileText,
  FileUp,
  LoaderCircle,
  MousePointer2,
  MousePointerClick,
  Palette,
  Paperclip,
  X,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  attachAgentFile,
  sendAgentSessionMessage,
} from "../../data/agentSessionsApi";
import { readClipboardImage } from "../../data/clipboard";
import {
  AGENT_CONVERSATION_ATTACHMENT_LIMIT,
  AGENT_CONVERSATION_IMAGE_MARKERS,
  agentConversationImageMarker,
  insertAgentConversationToken,
  renumberAgentConversationImageMarkers,
} from "../../domain/agentConversationAttachments";
import {
  agentProviderOf,
  agentSessionActivity,
  AGENT_ATTACHMENT_MAX_BYTES,
  designProjectId,
  type AgentSession,
  type AgentSessionMessage,
  type AgentSessionStatus,
} from "../../domain/agentSessions";
import {
  designClipboardFile,
  designDraftText,
  DESIGN_IMAGE_TYPES,
  designTransferFile,
  designPrompt,
  DesignPromptTooLargeError,
  designTargetFrames,
  type DesignBoard,
  type DesignFrame,
  type DesignLaunch,
  type DesignTarget,
} from "../../domain/design";
import type { DesignFrameMode } from "../../domain/designFrameDocument";
import { isImeComposing } from "../../domain/keyboard";
import { useBackendErrorFormatter } from "../../hooks/useBackendErrorFormatter";
import { useDesignConversation } from "../../hooks/useDesignConversation";
import type { DesignDraft } from "../../hooks/useDesignPrompts";
import { useFileDropTarget } from "../../hooks/useFileDropTarget";
import { useI18n } from "../../i18n";
import { notifyError } from "../../notifications";
import { MarkdownContent } from "../MarkdownContent";
import { useAgentStrings } from "../agents/agentStrings";
import { AgentConversationDraftBackdrop } from "../agents/AgentConversationDraftBackdrop";
import { AgentImagePreview } from "../agents/AgentImagePreview";
import { IconButton } from "../ui/IconButton";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";
import { useDesignLaunchOptions } from "./DesignBoardForm";
import { DesignSkills } from "./DesignSkills";

const frameModes = [
  ["canvas", MousePointer2, "V"],
  ["target", Crosshair, "T"],
  ["blocks", Blocks, "B"],
  ["interact", MousePointerClick, "I"],
] as const;

// Within this distance of the end, the thread follows new replies.
const STICK_PX = 80;

type DesignPromptProps = {
  board: DesignBoard;
  frames: readonly DesignFrame[];
  session: AgentSession | undefined;
  status: AgentSessionStatus | undefined;
  starting: boolean;
  unavailable: boolean;
  dormant: boolean;
  visible: boolean;
  presenting: boolean;
  draft: DesignDraft;
  onDraftChange: (draft: DesignDraft) => void;
  sending: boolean;
  onSendingChange: (sending: boolean) => void;
  onReadingChange: (reading: boolean) => void;
  queued: AgentSessionMessage | null;
  target: DesignTarget;
  /** Moves both the prompt's target and the canvas selection. */
  onRetarget: (target: DesignTarget) => void;
  onSent: (
    sent: AgentSessionMessage,
    draft: DesignDraft,
    target: DesignTarget,
  ) => void;
  mode: DesignFrameMode;
  onModeChange: (mode: DesignFrameMode) => void;
  launchLocked: boolean;
  onLaunchChange: (change: Partial<DesignLaunch>) => void;
  terminalOpen: boolean;
  onOpenTerminal: () => void;
  /** Owned by the board view: `/` and closing the terminal focus it. */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
};

// A startup prompt (trust, hooks) can hold a message silently. Normal deliveries can settle for five seconds.
function QueuedTerminalHint({ children }: { children: ReactNode }) {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setStalled(true), 6000);
    return () => window.clearTimeout(timer);
  }, []);
  return stalled ? children : null;
}

/** The prompt column: the conversation thread, the agent's notices and the prompt bar. */
export function DesignPrompt({
  board,
  frames,
  session,
  status,
  starting,
  unavailable,
  dormant,
  visible,
  presenting,
  draft,
  onDraftChange,
  sending,
  onSendingChange,
  onReadingChange,
  queued,
  target,
  onRetarget: retarget,
  onSent,
  mode,
  onModeChange: setMode,
  launchLocked,
  onLaunchChange: changeLaunch,
  terminalOpen,
  onOpenTerminal,
  textareaRef,
}: DesignPromptProps) {
  const { t } = useI18n();
  const formatError = useBackendErrorFormatter();
  const s = useAgentStrings();
  // Native clipboard reads in flight, before their image reaches the draft.
  const [reading, setReading] = useState(0);
  const [threadOpen, setThreadOpen] = useState(false);
  const threadRef = useRef<HTMLOListElement>(null);
  const nearBottom = useRef(true);
  const lastScrollTop = useRef(0);
  const pickerRef = useRef<HTMLInputElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  // Where an inserted marker leaves the caret, until the textarea renders it.
  const caret = useRef<number | null>(null);
  // The latest draft between renders: attachments added together each build on the previous one.
  const draftNow = useRef(draft);
  const seenDraft = useRef(draft);
  if (seenDraft.current !== draft) {
    seenDraft.current = draft;
    draftNow.current = draft;
  }
  function setDraft(next: DesignDraft) {
    draftNow.current = next;
    onDraftChange(next);
  }
  const attachable = useRef(false);
  const mounted = useRef(false);
  const running = status?.state === "running";
  const activity = agentSessionActivity(status);
  const targetFrames = designTargetFrames(frames, target);
  // All its frames deleted: the send waits for the user to pick again rather than widening to the board.
  const targetGone = target.kind !== "board" && !targetFrames.length;

  const disabledReason = !session
    ? s.starting
    : unavailable
      ? t("design.unavailable")
      : starting
        ? s.starting
        : running
          ? null
          : t("design.stopped");
  attachable.current = isTauri() && !disabledReason && !sending;
  const drop = useFileDropTarget(
    () => mounted.current && attachable.current,
    attachFiles,
  );
  // Keyed per board: a late clipboard read must not land in a draft edited since.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (caret.current === null) return;
    textareaRef.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [draft.text]);

  /** Images join the draft as chips with a marker at the caret; other files as chips only. */
  function attachFiles(files: File[]) {
    if (!mounted.current || !attachable.current || !files.length) return;
    const current = draftNow.current;
    const unsupported = files.find(
      (file) =>
        file.type.startsWith("image/") && !DESIGN_IMAGE_TYPES[file.type],
    );
    if (unsupported)
      return notifyError(
        t("design.imageUnsupported", { name: unsupported.name }),
      );
    if (
      current.images.length + current.files.length + files.length >
      AGENT_CONVERSATION_ATTACHMENT_LIMIT
    )
      return notifyError(s.conversation.attachmentRefused({ reason: "count" }));
    if (files.some((file) => file.size > AGENT_ATTACHMENT_MAX_BYTES))
      return notifyError(s.terminalAttachmentTooLarge);
    const added = files.filter((file) => file.type.startsWith("image/"));
    const images = [
      ...current.images,
      ...added.map((file) => ({
        name: file.name,
        file,
        src: URL.createObjectURL(file),
      })),
    ];
    const others = [
      ...current.files,
      ...files.filter((file) => !file.type.startsWith("image/")),
    ];
    if (!added.length) setDraft({ ...current, files: others });
    else {
      const textarea = textareaRef.current;
      const next = insertAgentConversationToken(
        current.text,
        caret.current ??
          (textarea?.value === current.text
            ? textarea.selectionStart
            : current.text.length),
        added
          .map((_, index) =>
            agentConversationImageMarker(current.images.length + index + 1),
          )
          .join(" "),
      );
      caret.current = next.caret;
      setDraft({ text: next.text, images, files: others });
    }
    textareaRef.current?.focus();
  }

  function removeImage(index: number) {
    const current = draftNow.current;
    URL.revokeObjectURL(current.images[index].src);
    setDraft({
      text: renumberAgentConversationImageMarkers(current.text, (n) =>
        n === index + 1 ? null : n > index + 1 ? n - 1 : n,
      ),
      images: current.images.filter((_, position) => position !== index),
      files: current.files,
    });
  }

  function removeFile(index: number) {
    const current = draftNow.current;
    setDraft({
      ...current,
      files: current.files.filter((_, position) => position !== index),
    });
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (files.length > 0) {
      event.preventDefault();
      attachFiles(files);
      return;
    }
    if (event.clipboardData.types.includes("text/plain") || !attachable.current)
      return;
    // A screenshot some webviews paste without a file: the native clipboard has it.
    setReading((count) => count + 1);
    onReadingChange(true);
    void readClipboardImage()
      .then((image) => attachFiles([designClipboardFile(image)]))
      .catch(() => notifyError(s.terminalAttachmentError))
      .finally(() => {
        setReading((count) => count - 1);
        onReadingChange(false);
      });
  }
  // In the prompt bar, the latest step of what was sent: sending, queued, then the agent's turn.
  const working = !sending && !queued && activity === "working";
  const promptStatus = sending
    ? t("design.sending")
    : queued
      ? queued.error
        ? t("design.queuedReason", { reason: formatError(queued.error) })
        : t("design.queued")
      : working
        ? t("design.drawing")
        : null;
  // Only what the prompt bar cannot answer opens the agent's terminal: a block or a failed turn.
  const notice =
    !session || sending
      ? null
      : activity === "awaiting"
        ? (status?.awaitingMessage ?? t("design.awaitingAnswer"))
        : activity !== "working" && status?.turnEnd === "failed"
          ? status.failureMessage
            ? t("design.turnFailedReason", { reason: status.failureMessage })
            : t("design.turnFailed")
          : null;
  // shortcut: a whole turn finished between two status polls with the same 200-character preview leaves this key unchanged, so its reply shows at the next change; expose a turn id in the status if users notice.
  const conversation = useDesignConversation(
    board.id,
    [activity, status?.lastMessage, status?.turnEnd, queued?.id, sending].join(
      "|",
    ),
  );
  // shortcut: content that grows after render (a Mermaid diagram) is not followed; add a ResizeObserver like AgentConversation if replies start carrying such blocks.
  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (thread && nearBottom.current) thread.scrollTop = thread.scrollHeight;
  }, [conversation.length, threadOpen, visible]);
  const terminalButton = (
    <button
      type="button"
      className="design-prompt-terminal"
      aria-expanded={terminalOpen}
      aria-controls={terminalOpen ? `design-terminal-${board.id}` : undefined}
      onClick={onOpenTerminal}
    >
      {t("design.openTerminal")}
    </button>
  );
  let queuedTerminal = null;
  if (queued && running && !sending && !notice) {
    if (queued.error || status?.outdatedCli) queuedTerminal = terminalButton;
    // A ready agent (waiting) takes its prompt at the next poll: only an unknown state can hide a startup screen.
    else if (activity === "running")
      queuedTerminal = (
        <QueuedTerminalHint key={queued.id}>
          {terminalButton}
        </QueuedTerminalHint>
      );
  }

  const { modelSearch, effortOptions, modelOptions } = useDesignLaunchOptions(
    session?.executable ?? "",
    board.model,
    session?.projectId ?? designProjectId,
    dormant || unavailable,
  );

  async function send() {
    if (!session || disabledReason || sending || reading || targetGone) return;
    if (!draft.text.trim() && !draft.images.length && !draft.files.length)
      return;
    // Only the frames still there: a refused prompt returns on those, not on one an undo removed and a redo brings back.
    const sentTarget: DesignTarget =
      target.kind === "frame"
        ? { kind: "frame", frameIds: targetFrames.map(({ id }) => id) }
        : target;
    onSendingChange(true);
    nearBottom.current = true;
    setThreadOpen(true);
    try {
      const upload = async (files: readonly File[]) => {
        const paths: string[] = [];
        for (const file of files)
          paths.push(
            await attachAgentFile(session.id, designTransferFile(file)),
          );
        return paths;
      };
      // shortcut: a prompt over 64 KiB is refused only after its attachments are uploaded, leaving files until the next relaunch; preflight designPrompt with the markers if users hit it.
      const images = await upload(draft.images.map((image) => image.file));
      const files = await upload(draft.files);
      let body: string;
      try {
        body = designPrompt(
          [designDraftText(draft.text, images), ...files].join(" ").trim(),
          frames,
          sentTarget,
        );
      } catch (reason) {
        if (!(reason instanceof DesignPromptTooLargeError)) throw reason;
        notifyError(t("design.promptTooLarge"));
        return;
      }
      const message = await sendAgentSessionMessage(
        session.id,
        crypto.randomUUID(),
        body,
        draft.text.trim() ||
          [...draft.images, ...draft.files]
            .map((file) => file.name)
            .join(", ") ||
          undefined,
      );
      onSent(message, draft, sentTarget);
    } catch (reason) {
      notifyError(formatError(reason));
    } finally {
      onSendingChange(false);
    }
  }

  const targetLabel = targetGone
    ? t("design.target.gone")
    : target.kind === "element"
      ? t("design.target.element", { selector: target.selector })
      : target.kind === "board"
        ? t("design.target.board")
        : targetFrames.length === 1
          ? t("design.target.frame", { title: targetFrames[0].title })
          : t("design.target.frames", { count: targetFrames.length });

  return (
    <div
      className="design-prompt agent-conversation-composer"
      inert={presenting}
      {...drop.handlers}
    >
      {drop.active ? (
        <div className="agent-conversation-file-drop" aria-hidden="true">
          <FileUp size={34} strokeWidth={1.75} />
          <span>{s.conversation.dropFiles}</span>
        </div>
      ) : null}
      {conversation.length > 0 || notice ? (
        <section
          className="design-thread"
          aria-label={t("design.conversation")}
        >
          {conversation.length > 0 ? (
            <header className="design-thread-header">
              <h2>{t("design.conversation")}</h2>
              <button
                type="button"
                className="design-thread-toggle"
                aria-expanded={threadOpen}
                onClick={() => {
                  nearBottom.current = true;
                  setThreadOpen(!threadOpen);
                }}
              >
                {threadOpen
                  ? t("design.conversationHide")
                  : t("design.conversationShow")}
              </button>
            </header>
          ) : null}
          {threadOpen && conversation.length > 0 ? (
            <ol
              ref={threadRef}
              className="design-thread-entries"
              tabIndex={0}
              aria-label={t("design.conversation")}
              onScroll={(event) => {
                const { scrollHeight, scrollTop, clientHeight } =
                  event.currentTarget;
                // A scroll event lands a frame late: content grown meanwhile must not unstick.
                nearBottom.current =
                  scrollHeight - scrollTop - clientHeight < STICK_PX ||
                  (nearBottom.current && scrollTop >= lastScrollTop.current);
                lastScrollTop.current = scrollTop;
              }}
            >
              {conversation.map((entry) => {
                if (entry.role === "user")
                  return (
                    <li key={entry.id} className="agent-conversation-user-row">
                      <p className="agent-conversation-user-text">
                        {entry.text}
                      </p>
                    </li>
                  );
                const written = entry.frameIds.flatMap((id) =>
                  frames.filter((frame) => frame.id === id),
                );
                return (
                  <li key={entry.id} className="agent-conversation-message">
                    <MarkdownContent
                      className="agent-conversation-prose"
                      content={entry.text}
                    />
                    {written.length > 0 ? (
                      <ul
                        className="agent-conversation-attachments"
                        aria-label={t("design.conversationFrames")}
                      >
                        {written.map((frame) => (
                          <li key={frame.id}>
                            <button
                              type="button"
                              className="design-thread-frame"
                              title={t("design.target.frame", {
                                title: frame.title,
                              })}
                              onClick={() =>
                                retarget({
                                  kind: "frame",
                                  frameIds: [frame.id],
                                })
                              }
                            >
                              {frame.title}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : null}
          {notice ? (
            <p className="design-thread-notice" role="status">
              <span
                className={`agent-status-dot is-${activity === "awaiting" ? "awaiting" : "failed"}`}
                aria-hidden="true"
              />
              <span>{notice}</span>
              {terminalButton}
            </p>
          ) : null}
        </section>
      ) : null}
      <div
        className="agent-conversation-input"
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          textareaRef.current?.focus();
        }}
      >
        <SegmentedControl
          className="design-prompt-modes"
          aria-label={t("design.modes.label")}
        >
          {frameModes.map(([tool, Icon, shortcut]) => {
            const description = t(
              tool === "canvas"
                ? "design.canvas.select"
                : `design.canvas.${tool}`,
            );
            return (
              <SegmentedControlItem
                key={tool}
                aria-label={description}
                aria-keyshortcuts={shortcut}
                title={`${description} (${shortcut})`}
                selected={mode === tool}
                disabled={!frames.length}
                onClick={() => setMode(mode === tool ? "canvas" : tool)}
              >
                <Icon size={15} aria-hidden="true" />
                {t(`design.modes.${tool}`)}
              </SegmentedControlItem>
            );
          })}
        </SegmentedControl>
        <div className="design-prompt-header">
          <ul
            className="agent-conversation-attachments"
            aria-label={t("design.target.label")}
          >
            <li className="design-prompt-target">
              <Palette size={14} aria-hidden="true" />
              <span title={targetLabel}>{targetLabel}</span>
              {target.kind !== "board" ? (
                <IconButton
                  size="small"
                  aria-label={t("design.target.remove")}
                  title={t("design.target.remove")}
                  onClick={() => retarget({ kind: "board" })}
                >
                  <X />
                </IconButton>
              ) : null}
            </li>
          </ul>
          <div className="design-prompt-activity">
            {/* Always mounted: a live region announces changes only once it exists. */}
            <span
              className="agent-conversation-context design-prompt-status"
              role="status"
              title={(!sending && queued?.error) || undefined}
            >
              {working ? (
                <LoaderCircle
                  size={12}
                  className="app-loading-spinner"
                  aria-hidden="true"
                />
              ) : null}
              {promptStatus}
            </span>
            {queuedTerminal}
          </div>
        </div>
        {draft.images.length > 0 || draft.files.length > 0 ? (
          <ul
            className="agent-conversation-attachments"
            aria-label={s.conversation.attachments}
          >
            {draft.images.map((image, index) => {
              const name = s.conversation.image(index + 1);
              return (
                <li key={image.src}>
                  <AgentImagePreview
                    src={image.src}
                    name={image.name}
                    label={s.conversation.previewAttachment(name)}
                  />
                  <span title={image.name}>{name}</span>
                  <IconButton
                    size="small"
                    aria-label={s.conversation.removeAttachment(name)}
                    title={s.conversation.removeAttachment(name)}
                    disabled={sending}
                    onClick={() => removeImage(index)}
                  >
                    <X />
                  </IconButton>
                </li>
              );
            })}
            {draft.files.map((file, index) => (
              <li key={`file-${index}`}>
                <FileText size={14} aria-hidden="true" />
                <span title={file.name}>{file.name}</span>
                <IconButton
                  size="small"
                  aria-label={s.conversation.removeAttachment(file.name)}
                  title={s.conversation.removeAttachment(file.name)}
                  disabled={sending}
                  onClick={() => removeFile(index)}
                >
                  <X />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : null}
        <div
          className={`agent-conversation-draft${AGENT_CONVERSATION_IMAGE_MARKERS.test(draft.text) ? " has-chips" : ""}`}
        >
          <AgentConversationDraftBackdrop
            draft={draft.text}
            ref={backdropRef}
          />
          <textarea
            ref={textareaRef}
            aria-label={t("design.placeholder")}
            disabled={!!disabledReason}
            readOnly={sending}
            placeholder={disabledReason ?? t("design.placeholder")}
            rows={1}
            value={draft.text}
            onChange={(event) =>
              setDraft({
                ...draftNow.current,
                text: event.currentTarget.value,
              })
            }
            onScroll={(event) => {
              if (backdropRef.current)
                backdropRef.current.scrollTop = event.currentTarget.scrollTop;
            }}
            onPaste={onPaste}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                isImeComposing(event.nativeEvent)
              )
                return;
              event.preventDefault();
              void send();
            }}
          />
        </div>
        <div className="agent-conversation-controls">
          <IconButton
            aria-label={s.conversation.attach}
            title={s.conversation.attach}
            disabled={!attachable.current}
            onClick={() => pickerRef.current?.click()}
          >
            <Paperclip />
          </IconButton>
          <input
            ref={pickerRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              attachFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          {session && agentProviderOf(session.executable) === "omp" ? (
            <DesignSkills
              compact
              projectId={board.projectId}
              value={board.skills}
              onChange={(skills) => changeLaunch({ skills })}
              disabled={launchLocked}
            />
          ) : null}
          {modelOptions ? (
            <Select
              size="small"
              popupClassName="agent-conversation-select-popup"
              aria-label={s.conversation.model}
              title={t("design.launchRestart")}
              disabled={launchLocked}
              value={board.model ?? ""}
              // What the running CLI reported wins: a run reattached on SSH may still use an older choice.
              valueLabel={
                status?.model ??
                modelOptions.find(({ value }) => value === (board.model ?? ""))
                  ?.label
              }
              options={modelOptions.map((option) =>
                option.value === (board.model ?? "") && status?.model
                  ? { ...option, hint: status.model }
                  : option,
              )}
              onValueChange={(model) => changeLaunch({ model: model || null })}
              search={modelSearch}
            />
          ) : null}
          <Select
            size="small"
            popupClassName="agent-conversation-select-popup"
            aria-label={s.conversation.thinking}
            title={t("design.launchRestart")}
            disabled={launchLocked}
            value={board.effort ?? ""}
            valueLabel={
              effortOptions.find(({ value }) => value === (board.effort ?? ""))
                ?.label
            }
            options={effortOptions}
            onValueChange={(effort) => changeLaunch({ effort: effort || null })}
          />
          <div className="agent-conversation-controls-end">
            <IconButton
              className="agent-conversation-send"
              aria-label={t("design.send")}
              title={
                disabledReason ??
                t(targetGone ? "design.target.gone" : "design.send")
              }
              disabled={
                !!disabledReason ||
                sending ||
                reading > 0 ||
                targetGone ||
                (!draft.text.trim() &&
                  !draft.images.length &&
                  !draft.files.length)
              }
              onClick={() => void send()}
            >
              <ArrowUp />
            </IconButton>
          </div>
        </div>
      </div>
    </div>
  );
}
