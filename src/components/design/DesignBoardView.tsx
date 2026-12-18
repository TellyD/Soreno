import {
  AlignHorizontalSpaceAround,
  LoaderCircle,
  Palette,
  Play,
  Redo2,
  SquareTerminal,
  X,
  Undo2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  agentSessionActivity,
  type AgentSession,
  type AgentSessionMessage,
  type AgentSessionStatus,
} from "../../domain/agentSessions";
import type {
  DesignBoard,
  DesignFrame,
  DesignLaunch,
  DesignTarget,
} from "../../domain/design";
import { designTidy } from "../../domain/designCanvas";
import type { DesignFrameMode } from "../../domain/designFrameDocument";
import type { DesignDraft } from "../../hooks/useDesignPrompts";
import {
  isImeComposing,
  isMacOS,
  isModalOpen,
  isTextFieldTarget,
} from "../../domain/keyboard";
import { useI18n } from "../../i18n";
import { useAgentStrings } from "../agents/agentStrings";
import { AgentProviderIcon } from "../agents/AgentProviderIcon";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { DesignCanvas, type CopiedFrame } from "./DesignCanvas";
import type { EditFrameHtml } from "./DesignBlockTools";
import { DesignImplement, type DesignImplementOptions } from "./DesignAgents";
import { DesignPrompt } from "./DesignPrompt";
import "../agents/AgentConversationTranscript.css";

const boardTarget: DesignTarget = { kind: "board" };

type DesignBoardViewProps = {
  board: DesignBoard;
  frames: readonly DesignFrame[];
  session: AgentSession | undefined;
  status: AgentSessionStatus | undefined;
  starting: boolean;
  unavailable: boolean;
  /** The board's SSH project is not reached yet: starting its agent connects it. */
  dormant: boolean;
  /** The board is being deleted: its agent, stopped for it, must not restart. */
  deleting: boolean;
  visible: boolean;
  onClose: () => void;
  onStart: (session: AgentSession) => void;
  onFrameChange: (
    frames: DesignFrame[],
    nudge?: { dx: number; dy: number },
  ) => void;
  /** Re-lays each row of frames in its order, one gap apart. */
  onTidy: () => void;
  onEditHtml: EditFrameHtml;
  onDuplicate: (frameId: string) => void;
  onPasteFrames: (frames: readonly CopiedFrame[]) => void;
  /** One gesture, one call: the frames leave the board as one undoable action. */
  onDelete: (frameIds: readonly string[]) => void;
  history: {
    canUndo: boolean;
    canRedo: boolean;
    undo: () => void;
    redo: () => void;
  };
  draft: DesignDraft;
  onDraftChange: (draft: DesignDraft) => void;
  /** The board's prompt is uploading or sending: held outside, so reopening the board keeps its draft locked. */
  sending: boolean;
  onSendingChange: (sending: boolean) => void;
  /** A native clipboard read starts or ends: its image is bound for the draft as it stands. */
  onReadingChange: (reading: boolean) => void;
  /** The board's latest prompt not yet read by the agent. */
  queued: AgentSessionMessage | null;
  /** Frames a targeted prompt is reworking. */
  busyFrameIds: ReadonlySet<string>;
  /** Saves the board's reasoning level and model, restarting a running agent. */
  onLaunchChange: (launch: DesignLaunch) => Promise<void>;
  /** Kept beside the draft, outside the view: a reopened board, or a restored prompt, keeps its target. */
  target: DesignTarget | undefined;
  onTargetChange: (target: DesignTarget) => void;
  onSent: (
    sent: AgentSessionMessage,
    draft: DesignDraft,
    target: DesignTarget,
  ) => void;
  renderTerminal: (session: AgentSession, visible: boolean) => ReactNode;
  switcher: ReactNode;
  implement: DesignImplementOptions;
  agents: ReactNode;
};

/** Keyed by board: the terminal resets on switch, drafts and their targets live outside. */
export function DesignBoardView({
  board,
  frames,
  session,
  status,
  starting: launching,
  unavailable,
  dormant,
  deleting,
  visible,
  onClose,
  onStart,
  onFrameChange,
  onEditHtml,
  onTidy,
  onDuplicate,
  onPasteFrames,
  onDelete,
  history,
  draft,
  onDraftChange,
  sending,
  onSendingChange,
  onReadingChange,
  queued,
  busyFrameIds,
  onLaunchChange,
  target = boardTarget,
  onTargetChange: setTarget,
  onSent,
  renderTerminal,
  switcher,
  implement,
  agents,
}: DesignBoardViewProps) {
  const { t } = useI18n();
  const s = useAgentStrings();
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [mode, setMode] = useState<DesignFrameMode>("canvas");
  const [presenting, setPresenting] = useState(false);
  const [changingLaunch, setChangingLaunch] = useState(false);
  // A launch change stops then relaunches a running agent: show the gap as starting, not stopped.
  const [restarting, setRestarting] = useState(false);
  const starting = launching || restarting;
  if (presenting && !visible) setPresenting(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // The frames edited on the canvas: a restored prompt's target leaves them, so a key never acts on frames the user did not pick.
  const [selection, setSelection] = useState(target);
  function retarget(next: DesignTarget, restored?: boolean) {
    setSelection(next);
    // A block restore in the canvas selection leaves a prompt restored onto another frame alone.
    // shortcut: reads this render's selection and target, so a pick and a restore handled before React re-renders keep them apart until the next pick; read current values from a ref if prompts keep stale targets.
    if (!restored || selection === target) setTarget(next);
  }
  // A picked element outlined in its frame stands for the target: once the target is another, only its frame stays selected.
  const canvasSelection: DesignTarget =
    selection.kind === "element" && selection !== target
      ? { kind: "frame", frameIds: [selection.frameId] }
      : selection;
  const running = status?.state === "running";
  const activity = agentSessionActivity(status);

  // Started once per opening: an agent already running, failed, stopped or ended while detached later waits for the Start button.
  const started = useRef(false);
  const endedDetached = status?.detached && status.state === "exited";
  useEffect(() => {
    if (!visible || !session || started.current || unavailable || deleting)
      return;
    // shortcut: the attempt is consumed even when `launch` returns early because another launch is busy; wait for the launcher if boards opened mid-launch stay stopped.
    started.current = true;
    if (!starting && !running && !endedDetached) onStart(session);
  }, [
    visible,
    session,
    unavailable,
    deleting,
    starting,
    running,
    endedDetached,
    onStart,
  ]);

  const historyRef = useRef(history);
  historyRef.current = history;
  useEffect(() => {
    if (!visible || presenting) return;
    function handleKey(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      const mod = isMacOS ? event.metaKey : event.ctrlKey;
      const redo =
        (key === "z" && event.shiftKey) ||
        (!isMacOS && key === "y" && !event.shiftKey);
      if (
        event.altKey ||
        isImeComposing(event) ||
        isTextFieldTarget(event.target) ||
        isModalOpen()
      )
        return;
      if (key === "/" && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        textareaRef.current?.focus();
        return;
      }
      if (!mod || !(key === "z" || redo)) return;
      event.preventDefault();
      if (redo) historyRef.current.redo();
      else historyRef.current.undo();
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [visible, presenting]);
  const undoLabel = `${t("design.undo")} (${isMacOS ? "⌘Z" : "Ctrl+Z"})`;
  const redoLabel = `${t("design.redo")} (${isMacOS ? "⇧⌘Z" : "Ctrl+Y"})`;

  const statusLabel = starting
    ? s.starting
    : activity === "working"
      ? s.working
      : activity === "awaiting"
        ? s.awaiting
        : running
          ? s.running
          : s.stopped;

  // A change restarts a running agent: never mid-turn (awaiting a permission or answer is mid-turn).
  // Nor while the project is unreachable: an SSH run left on the server would be reattached with its old options.
  const launchLocked =
    changingLaunch ||
    unavailable ||
    deleting ||
    starting ||
    sending ||
    !!queued ||
    activity === "working" ||
    activity === "awaiting";
  function changeLaunch(change: Partial<DesignLaunch>) {
    setChangingLaunch(true);
    setRestarting(running);
    const { model, effort, skills } = board;
    void onLaunchChange({ model, effort, skills, ...change }).finally(() => {
      setChangingLaunch(false);
      setRestarting(false);
    });
  }

  return (
    <>
      <DesignCanvas
        frames={frames}
        viewKey={`board:${board.id}`}
        target={canvasSelection}
        onTargetChange={retarget}
        mode={mode}
        onModeChange={setMode}
        shortcuts={visible}
        presenting={presenting}
        onPresentingChange={setPresenting}
        onFrameChange={onFrameChange}
        onEditHtml={onEditHtml}
        onDuplicate={onDuplicate}
        onPasteFrames={onPasteFrames}
        onDelete={onDelete}
        busyFrameIds={busyFrameIds}
        toolbarEnd={
          session ? (
            <IconButton
              size="small"
              aria-label={t("design.terminal")}
              title={t("design.terminal")}
              aria-pressed={terminalOpen}
              selected={terminalOpen}
              onClick={() => setTerminalOpen(!terminalOpen)}
            >
              <SquareTerminal />
            </IconButton>
          ) : null
        }
        empty={
          <EmptyState
            icon={<Palette />}
            title={t("design.framesEmptyTitle")}
            description={t("design.framesEmptyBody")}
          />
        }
      />
      <div className="design-toolbar" inert={presenting}>
        {switcher}
        <span className="design-agent" role="status">
          {starting || activity === "working" ? (
            <LoaderCircle
              size={12}
              className="app-loading-spinner"
              aria-hidden="true"
            />
          ) : (
            <span
              className={`agent-status-dot is-${activity === "awaiting" ? "awaiting" : (status?.state ?? "idle")}`}
              aria-hidden="true"
            />
          )}
          {session ? (
            <AgentProviderIcon executable={session.executable} size={13} />
          ) : null}
          {statusLabel}
        </span>
        {session && !running && !starting && !unavailable ? (
          <Button
            size="small"
            startIcon={<Play />}
            onClick={() => onStart(session)}
          >
            {t("design.start")}
          </Button>
        ) : null}
        <span className="design-canvas-toolbar-separator" aria-hidden="true" />
        <IconButton
          size="small"
          aria-label={undoLabel}
          title={undoLabel}
          disabled={!history.canUndo}
          onClick={history.undo}
        >
          <Undo2 />
        </IconButton>
        <IconButton
          size="small"
          aria-label={redoLabel}
          title={redoLabel}
          disabled={!history.canRedo}
          onClick={history.redo}
        >
          <Redo2 />
        </IconButton>
        <IconButton
          size="small"
          aria-label={t("design.tidy")}
          title={t("design.tidy")}
          disabled={!designTidy(frames).length}
          onClick={onTidy}
        >
          <AlignHorizontalSpaceAround />
        </IconButton>
        <span className="design-canvas-toolbar-separator" aria-hidden="true" />
        {agents}
        <DesignImplement
          board={board}
          frames={frames}
          target={canvasSelection}
          options={implement}
        />
        <span className="design-canvas-toolbar-separator" aria-hidden="true" />
        <IconButton
          size="small"
          aria-label={t("design.close")}
          title={t("design.close")}
          onClick={onClose}
        >
          <X />
        </IconButton>
      </div>
      <DesignPrompt
        board={board}
        frames={frames}
        session={session}
        status={status}
        starting={starting}
        unavailable={unavailable}
        dormant={dormant}
        visible={visible}
        presenting={presenting}
        draft={draft}
        onDraftChange={onDraftChange}
        sending={sending}
        onSendingChange={onSendingChange}
        onReadingChange={onReadingChange}
        queued={queued}
        target={target}
        onRetarget={retarget}
        onSent={onSent}
        launchLocked={launchLocked}
        onLaunchChange={changeLaunch}
        terminalOpen={terminalOpen}
        onOpenTerminal={() => setTerminalOpen(true)}
        textareaRef={textareaRef}
      />
      {terminalOpen && session ? (
        <aside
          id={`design-terminal-${board.id}`}
          className="design-terminal"
          aria-label={t("design.terminal")}
          inert={presenting}
        >
          <header className="design-terminal-header">
            <h2>{t("design.terminal")}</h2>
            <IconButton
              aria-label={t("design.closeTerminal")}
              title={t("design.closeTerminal")}
              onClick={() => {
                setTerminalOpen(false);
                textareaRef.current?.focus();
              }}
            >
              <X />
            </IconButton>
          </header>
          {renderTerminal(session, visible)}
        </aside>
      ) : null}
    </>
  );
}
