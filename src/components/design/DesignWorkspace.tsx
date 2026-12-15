import { Menu } from "@base-ui/react/menu";
import {
  Check,
  ChevronDown,
  LayoutGrid,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  agentSessionActivity,
  type AgentProject,
  type AgentSession,
  type AgentSessionMessage,
  type AgentSessionDesignBoard,
  type AgentSessionStatus,
} from "../../domain/agentSessions";
import {
  designBoardTitle,
  designTargetFrames,
  type DesignAgentRequest,
  type DesignBoard,
  type DesignLaunch,
  type DesignTarget,
} from "../../domain/design";
import { useBackendErrorFormatter } from "../../hooks/useBackendErrorFormatter";
import { followAgentSessionMessages } from "../../hooks/useAgentSessionMessage";
import { useDesignBoard } from "../../hooks/useDesignBoard";
import { useI18n } from "../../i18n";
import { notifyError } from "../../notifications";
import type {
  AgentSessionRequest,
  AgentTransitionGuard,
} from "../agents/AgentWorkspace";
import { Button } from "../ui/Button";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { MenuItem, MenuSurface } from "../ui/Menu";
import { DesignBoardGallery } from "./DesignBoardGallery";
import { DesignBoardView, type DesignDraft } from "./DesignBoardView";
import {
  DesignBoardForm,
  rememberDesignSkills,
  type DesignBoardFormValues,
} from "./DesignBoardForm";
import { DesignLinkedAgents } from "./DesignAgents";
import "../agents/AgentConversation.css";
import "../agents/AgentConversationComposer.css";
import "./DesignWorkspace.css";

type BoardForm = { kind: "create" } | { kind: "edit"; board: DesignBoard };

type DesignWorkspaceProps = {
  visible: boolean;
  sessions: readonly AgentSession[];
  /** Projects of the agents space; the unavailable ones cannot host a new board. */
  projects: readonly AgentProject[];
  unavailableProjectIds: ReadonlySet<string>;
  statusOf: (sessionId: string) => AgentSessionStatus | undefined;
  startingSessionId: string | null;
  onStart: (session: AgentSession) => void;
  /** Stops a running session and waits for its exit. */
  onStop: (sessionId: string) => Promise<void>;
  /** The board sessions list changed: the agents workspace reloads its sessions. */
  onSessionsChange: () => Promise<unknown>;
  renderTerminal: (session: AgentSession, visible: boolean) => ReactNode;
  /** A clicked notification of a board's session opens that board. */
  sessionRequest?: AgentSessionRequest;
  /** Session of the board on screen, for the agents' attention tracking. */
  onDisplayedSessionChange: (sessionId: string | null) => void;
  /** Coding agents linked to boards, shown on their board. */
  boardSessions: readonly AgentSessionDesignBoard[];
  sessionName: (session: AgentSession) => string;
  onOpenSession: (sessionId: string) => void;
  launchProjects: readonly AgentProject[];
  overviewProjectIds: ReadonlySet<string>;
  boardProject: (projectId: string) => AgentProject | undefined;
  onStartAgent: (request: DesignAgentRequest) => Promise<void>;
  /** SSH projects not reached since launch. */
  dormantProjectIds: readonly string[];
  onConnectProject: (projectId: string) => Promise<void>;
  /** Closing Soreno waits for the board's pending frame writes. */
  registerTransitionGuard?: (guard: AgentTransitionGuard) => () => void;
};

const emptyDraft: DesignDraft = { text: "", images: [], files: [] };
const isEmptyDraft = (draft: DesignDraft | undefined) =>
  !draft?.text.trim() && !draft?.images.length && !draft?.files.length;
const revokeDraftImages = (draft: DesignDraft) =>
  draft.images.forEach((image) => URL.revokeObjectURL(image.src));

type SentPrompt = {
  boardId: string;
  draft: DesignDraft;
  target: DesignTarget;
  /** The queued prompt as last seen: what the send returned, then each session read while it stays queued. */
  message: AgentSessionMessage;
};

/** A frame a targeted prompt asked to rework, until its HTML changes or the agent's turn ends. */
type BusyFrame = {
  boardId: string;
  frameId: string;
  /** The frame's `updatedAt` when the prompt left: any later write ends the mark. */
  updatedAt: string;
  /** False when the prompt was read while another board was shown: the next `updatedAt` seen is adopted. */
  baselineKnown: boolean;
  sentId: string;
  /** The session status when the prompt was first seen read (undefined before): it belongs to the earlier turn. */
  readStatus?: AgentSessionStatus | null;
  /** The agent has worked since the prompt was read: going idle afterwards ends the mark. */
  sawWorking: boolean;
};

/** Follows a session's sent prompts until the agent reads them or they fail: one subscription and read per session. */
function SessionDeliveries({
  sessionId,
  latestId,
  onMessages,
}: {
  sessionId: string;
  /** The session's latest prompt: a new one re-reads once, its delivery may predate the subscription. */
  latestId: string;
  onMessages: (messages: AgentSessionMessage[]) => void;
}) {
  const onMessagesRef = useRef(onMessages);
  onMessagesRef.current = onMessages;
  useEffect(
    () =>
      followAgentSessionMessages(sessionId, (messages) =>
        onMessagesRef.current(messages),
      ),
    [sessionId, latestId],
  );
  return null;
}

export function DesignWorkspace({
  visible,
  sessions,
  projects,
  unavailableProjectIds,
  statusOf,
  startingSessionId,
  onStart,
  onStop,
  onSessionsChange,
  renderTerminal,
  sessionRequest,
  onDisplayedSessionChange,
  boardSessions,
  sessionName,
  onOpenSession,
  launchProjects,
  overviewProjectIds,
  boardProject,
  onStartAgent,
  dormantProjectIds,
  onConnectProject,
  registerTransitionGuard,
}: DesignWorkspaceProps) {
  const { t } = useI18n();
  const formatError = useBackendErrorFormatter();
  const design = useDesignBoard(visible, registerTransitionGuard);
  const { board, boards } = design;
  const [form, setForm] = useState<BoardForm | null>(null);
  const [deleting, setDeleting] = useState<DesignBoard[] | null>(null);
  const [pending, setPending] = useState(false);
  // Outside the remounted board view: a prompt queued, or still uploading, then switched away from is still followed.
  // Mirrored in refs: deliveries settled in one batch each see the previous one's draft and list.
  const [drafts, setDrafts] = useState<Record<string, DesignDraft>>({});
  const draftsNow = useRef(drafts);
  const [sentPrompts, setSentPrompts] = useState<SentPrompt[]>([]);
  const sentNow = useRef(sentPrompts);
  // Prompts refused while their board's bar held another draft: each returns once a send frees the bar.
  const refusedPrompts = useRef<
    { boardId: string; draft: DesignDraft; target: DesignTarget }[]
  >([]);
  // Each board's prompt target, beside its draft: a board left with an empty bar reopens on the whole board.
  const [targets, setTargets] = useState<Record<string, DesignTarget>>({});
  function dropTarget(boardId: string) {
    setTargets((current) => {
      if (!current[boardId]) return current;
      const { [boardId]: _, ...rest } = current;
      return rest;
    });
  }
  const openBoardId = board?.id;
  const openNow = useRef(openBoardId);
  openNow.current = openBoardId;
  useEffect(() => {
    if (!openBoardId) return;
    return () => {
      if (isEmptyDraft(draftsNow.current[openBoardId])) dropTarget(openBoardId);
    };
  }, [openBoardId]);
  // Native clipboard reads in flight per board: their image joins the draft as it stands, so the bar is not free.
  const readingBoards = useRef(new Map<string, number>());
  const [sendingBoards, setSendingBoards] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [busyFrames, setBusyFrames] = useState<BusyFrame[]>([]);
  const liveBoardIds = useRef(new Set<string>());
  liveBoardIds.current = new Set(boards.map(({ id }) => id));
  function commitDrafts(next: Record<string, DesignDraft>) {
    draftsNow.current = next;
    setDrafts(next);
  }
  /** Brings the board's oldest refused prompt back into its bar if free; false when none returns. */
  function releaseRefused(boardId: string) {
    if (
      readingBoards.current.has(boardId) ||
      !isEmptyDraft(draftsNow.current[boardId])
    )
      return false;
    const index = refusedPrompts.current.findIndex(
      (item) => item.boardId === boardId,
    );
    if (index < 0) return false;
    const { draft, target } = refusedPrompts.current.splice(index, 1)[0];
    setTargets((current) => ({ ...current, [boardId]: target }));
    commitDrafts({ ...draftsNow.current, [boardId]: draft });
    return true;
  }
  function markReading(boardId: string, reading: boolean) {
    const count =
      (readingBoards.current.get(boardId) ?? 0) + (reading ? 1 : -1);
    if (count) readingBoards.current.set(boardId, count);
    else {
      readingBoards.current.delete(boardId);
      // An unread or refused paste leaves the bar empty: a prompt held meanwhile comes back.
      releaseRefused(boardId);
    }
  }
  function commitSentPrompts(next: SentPrompt[]) {
    sentNow.current = next;
    setSentPrompts(next);
  }
  function markSending(boardId: string, sending: boolean) {
    setSendingBoards((current) => {
      if (current.has(boardId) === sending) return current;
      const next = new Set(current);
      if (sending) next.add(boardId);
      else next.delete(boardId);
      return next;
    });
  }
  function forgetBoards(keep: (boardId: string) => boolean) {
    const sent = sentNow.current.filter((item) => keep(item.boardId));
    if (sent.length !== sentNow.current.length) {
      sentNow.current.forEach(
        (item) => keep(item.boardId) || revokeDraftImages(item.draft),
      );
      commitSentPrompts(sent);
    }
    refusedPrompts.current.forEach(
      (item) => keep(item.boardId) || revokeDraftImages(item.draft),
    );
    refusedPrompts.current = refusedPrompts.current.filter((item) =>
      keep(item.boardId),
    );
    setBusyFrames((list) => {
      const next = list.filter((item) => keep(item.boardId));
      return next.length === list.length ? list : next;
    });
    const ids = Object.keys(draftsNow.current).filter((id) => !keep(id));
    if (ids.length) {
      const next = { ...draftsNow.current };
      for (const id of ids) {
        revokeDraftImages(next[id]);
        delete next[id];
      }
      commitDrafts(next);
      setTargets((current) => {
        const remaining = { ...current };
        for (const id of ids) delete remaining[id];
        return remaining;
      });
    }
    setSendingBoards((current) => {
      const next = new Set([...current].filter(keep));
      return next.size === current.size ? current : next;
    });
  }
  // A deleted board's messages never settle: its prompts and draft go with it.
  useEffect(() => {
    if (design.loaded) forgetBoards((id) => liveBoardIds.current.has(id));
  }, [boards, design.loaded]);
  function followDeliveries(messages: readonly AgentSessionMessage[]) {
    const byId = new Map(messages.map((message) => [message.id, message]));
    const next: SentPrompt[] = [];
    const settled: [SentPrompt, AgentSessionMessage][] = [];
    let changed = false;
    for (const prompt of sentNow.current) {
      const delivery = byId.get(prompt.message.id);
      // IPC returns fresh objects; only the hold reason can change while queued.
      if (
        !delivery ||
        (delivery.status === "queued" &&
          delivery.error === prompt.message.error)
      )
        next.push(prompt);
      else {
        changed = true;
        if (delivery.status === "queued")
          next.push({ ...prompt, message: delivery });
        else settled.push([prompt, delivery]);
      }
    }
    if (changed) commitSentPrompts(next);
    for (const [prompt, delivery] of settled) settlePrompt(prompt, delivery);
  }
  function settlePrompt(prompt: SentPrompt, delivery: AgentSessionMessage) {
    if (delivery.status !== "failed") return revokeDraftImages(prompt.draft);
    setBusyFrames((list) => list.filter((item) => item.sentId !== delivery.id));
    // A free bar takes the prompt back; otherwise it waits for the bar to free, never overwriting a draft nor a paste in flight.
    refusedPrompts.current.push(prompt);
    const restored = releaseRefused(prompt.boardId);
    const key = restored
      ? "design.deliveryFailed"
      : "design.deliveryFailedHeld";
    notifyError(
      delivery.error
        ? t(`${key}Reason`, { reason: formatError(delivery.error) })
        : t(key),
    );
  }
  const queuedIds = new Set<string>();
  const latestBySession = new Map<string, string>();
  let queuedPrompt: AgentSessionMessage | null = null;
  for (const { boardId, message } of sentPrompts) {
    queuedIds.add(message.id);
    latestBySession.set(message.sessionId, message.id);
    if (boardId === board?.id) queuedPrompt = message;
  }
  const shownFrame = (item: BusyFrame) =>
    item.boardId === board?.id
      ? design.frames.find(
          (frame) =>
            frame.boardId === item.boardId && frame.id === item.frameId,
        )
      : undefined;
  const busyFrameIds = new Set(
    busyFrames
      .filter((item) => {
        const frame = shownFrame(item);
        return (
          !!frame &&
          (queuedIds.has(item.sentId) ||
            !item.baselineKnown ||
            frame.updatedAt === item.updatedAt)
        );
      })
      .map((item) => item.frameId),
  );
  // Marks end once the agent has read the prompt and then rewrote the frame, ended its turn or stopped.
  useEffect(() => {
    if (!busyFrames.length) return;
    let changed = false;
    const next = busyFrames.flatMap((item) => {
      const sessionId = boards.find(({ id }) => id === item.boardId)?.sessionId;
      const status = sessionId ? statusOf(sessionId) : undefined;
      const activity = agentSessionActivity(status);
      const frame = shownFrame(item);
      const rewrite =
        frame && frame.updatedAt !== item.updatedAt ? frame : undefined;
      // Still queued: rewrites and work belong to an earlier turn.
      if (queuedIds.has(item.sentId)) {
        if (!rewrite) return [item];
        changed = true;
        return [{ ...item, updatedAt: rewrite.updatedAt }];
      }
      if (item.readStatus === undefined) {
        changed = true;
        return [
          {
            ...item,
            readStatus: status ?? null,
            // Rewrites made while the board was away may predate the read.
            baselineKnown: item.baselineKnown && item.boardId === board?.id,
          },
        ];
      }
      if (
        // An unknown status (not loaded yet) is not a stop.
        (status && activity === "stopped") ||
        (item.sawWorking &&
          activity !== "working" &&
          activity !== "awaiting") ||
        (item.baselineKnown && rewrite)
      ) {
        changed = true;
        return [];
      }
      let updated = item;
      if (!item.baselineKnown && frame)
        updated = {
          ...updated,
          updatedAt: frame.updatedAt,
          baselineKnown: true,
        };
      // Only a status polled after the read speaks for this prompt's turn.
      // shortcut: a new turn starting while the polled status object stays identical (still working) misses the end-of-turn clear; the rewrite or stop clears remain. Track a status revision if marks linger.
      const fresh = !!status && status !== item.readStatus;
      // Awaiting an answer also means the turn started: a blocked agent reports both.
      if (
        fresh &&
        (activity === "working" || activity === "awaiting") &&
        !item.sawWorking
      )
        updated = { ...updated, sawWorking: true };
      if (updated !== item) changed = true;
      return [updated];
    });
    if (changed) setBusyFrames(next);
  });
  // The switcher, or the gallery's New board button: dialogs return focus here.
  const returnFocusRef = useRef<HTMLButtonElement>(null);
  const cardTriggerRef = useRef<HTMLElement | null>(null);
  // Resolved on dialog close: the view may switch while it is open.
  const [dialogReturnRef] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      const card = cardTriggerRef.current;
      return card?.isConnected ? card : returnFocusRef.current;
    },
  }));
  const openForm = (next: BoardForm, trigger?: HTMLElement) => {
    cardTriggerRef.current = trigger ?? null;
    setForm(next);
  };
  const openDelete = (targets: DesignBoard[], trigger?: HTMLElement) => {
    cardTriggerRef.current = trigger ?? null;
    setDeleting(targets);
  };
  const projectName = (id: string | null) =>
    id === null
      ? t("design.noProject")
      : (projects.find((project) => project.id === id)?.name ?? id);
  const session = board
    ? sessions.find((item) => item.id === board.sessionId)
    : undefined;
  const displayedSessionId = visible ? (board?.sessionId ?? null) : null;

  useEffect(() => {
    onDisplayedSessionChange(displayedSessionId);
  }, [displayedSessionId, onDisplayedSessionChange]);

  const handledRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!sessionRequest || handledRequest.current === sessionRequest.id) return;
    const requested = boards.find(
      (item) => item.sessionId === sessionRequest.sessionId,
    );
    if (!requested) return;
    handledRequest.current = sessionRequest.id;
    design.selectBoard(requested.id);
  }, [sessionRequest, boards, design.selectBoard]);

  async function submitForm(values: DesignBoardFormValues) {
    if (!form || pending) return;
    setPending(true);
    try {
      if (form.kind === "create") {
        await design.createBoard(
          values.name,
          values.autoNamed,
          values.projectId,
          values.executable,
          values.launch,
        );
        void onSessionsChange();
      } else if (values.name !== form.board.name)
        await design.renameBoard(form.board.id, values.name);
      setForm(null);
    } catch (reason) {
      notifyError(formatError(reason));
    } finally {
      setPending(false);
    }
  }

  async function changeLaunch(edited: DesignBoard, launch: DesignLaunch) {
    if (pending) return;
    setPending(true);
    try {
      // Launch arguments: a running agent restarts and resumes its conversation.
      const running = statusOf(edited.sessionId)?.state === "running";
      if (running) await onStop(edited.sessionId);
      await design.setBoardLaunch(edited.id, launch);
      if (launch.skills !== edited.skills) rememberDesignSkills(launch.skills);
      // The reload holds the launch lock: restarting before it settles is dropped.
      // shortcut: a reload already in flight makes this one return at once, so the agent stays stopped until Start; wait on the queued reload if users hit it.
      await onSessionsChange();
      const restarted = sessions.find((item) => item.id === edited.sessionId);
      if (running && restarted) onStart(restarted);
    } catch (reason) {
      notifyError(formatError(reason));
    } finally {
      setPending(false);
    }
  }

  async function confirmDelete() {
    if (!deleting || pending) return;
    setPending(true);
    // Sequential: a failure keeps the dialog open on the boards still left.
    const remaining = [...deleting];
    try {
      while (remaining.length) {
        const target = remaining[0];
        if (statusOf(target.sessionId)?.state === "running")
          await onStop(target.sessionId);
        await design.deleteBoard(target.id);
        remaining.shift();
      }
      setDeleting(null);
    } catch (reason) {
      setDeleting(remaining);
      notifyError(formatError(reason));
    } finally {
      const left = new Set(remaining.map(({ id }) => id));
      forgetBoards(
        (id) => left.has(id) || !deleting.some((item) => item.id === id),
      );
      void onSessionsChange();
      setPending(false);
    }
  }

  const openCreate = () => openForm({ kind: "create" });

  return (
    <section className="design-workspace" aria-label={t("views.design")}>
      {[...latestBySession].map(([sessionId, latestId]) => (
        <SessionDeliveries
          key={sessionId}
          sessionId={sessionId}
          latestId={latestId}
          onMessages={followDeliveries}
        />
      ))}
      {board ? (
        <DesignBoardView
          key={board.id}
          board={board}
          frames={design.frames}
          session={session}
          status={session && statusOf(session.id)}
          starting={!!session && startingSessionId === session.id}
          deleting={pending && !!deleting?.some((item) => item.id === board.id)}
          unavailable={
            !!session && unavailableProjectIds.has(session.projectId)
          }
          dormant={!!session && dormantProjectIds.includes(session.projectId)}
          visible={visible}
          onClose={() => design.selectBoard(null)}
          onStart={onStart}
          onFrameChange={design.updateFrames}
          onTidy={() => void design.tidyFrames()}
          onDuplicate={(frameId) => void design.duplicateFrame(frameId)}
          onPasteFrames={(frames) => {
            for (const frame of frames)
              void design.duplicateFrame(frame.id, frame);
          }}
          onDelete={(frameIds) => void design.deleteFrames(frameIds)}
          history={{
            canUndo: design.canUndo,
            canRedo: design.canRedo,
            undo: () => void design.undo(),
            redo: () => void design.redo(),
          }}
          draft={drafts[board.id] ?? emptyDraft}
          onDraftChange={(draft) =>
            commitDrafts({ ...draftsNow.current, [board.id]: draft })
          }
          sending={sendingBoards.has(board.id)}
          onSendingChange={(sending) => markSending(board.id, sending)}
          onReadingChange={(reading) => markReading(board.id, reading)}
          queued={queuedPrompt}
          busyFrameIds={busyFrameIds}
          onLaunchChange={(launch) => changeLaunch(board, launch)}
          target={targets[board.id]}
          onTargetChange={(target) =>
            setTargets((current) => ({ ...current, [board.id]: target }))
          }
          onSent={(sent, draft, target) => {
            const boardId = board.id;
            // A late answer: the board may be gone.
            if (!liveBoardIds.current.has(boardId)) return;
            // shortcut: a manual rename made while this prompt's attachments upload is overwritten by the prompt title; read the latest board's flag if users hit it.
            const title = board.autoNamed ? designBoardTitle(draft.text) : "";
            if (title)
              design
                .renameBoard(boardId, title)
                .catch((reason) => notifyError(formatError(reason)));
            // The send only queues (or throws): reads settle it.
            commitSentPrompts([
              ...sentNow.current,
              { boardId, draft, target, message: sent },
            ]);
            if (draftsNow.current[boardId] === draft) {
              // The bar frees: the oldest prompt refused meanwhile comes back, else a closed board forgets its target.
              commitDrafts({ ...draftsNow.current, [boardId]: emptyDraft });
              if (!releaseRefused(boardId) && openNow.current !== boardId)
                dropTarget(boardId);
            }
            const targeted = designTargetFrames(
              design.frames.filter((item) => item.boardId === boardId),
              target,
            );
            const frameIds = targeted.map(({ id }) => id);
            if (targeted.length)
              setBusyFrames((list) => [
                ...list.filter(
                  (item) =>
                    item.boardId !== boardId ||
                    !frameIds.includes(item.frameId),
                ),
                ...targeted.map((frame) => ({
                  boardId,
                  frameId: frame.id,
                  updatedAt: frame.updatedAt,
                  baselineKnown: true,
                  sentId: sent.id,
                  sawWorking: false,
                })),
              ]);
          }}
          renderTerminal={renderTerminal}
          implement={{
            projects: launchProjects,
            overviewProjectIds,
            boardProject,
            onStart: onStartAgent,
          }}
          agents={
            <DesignLinkedAgents
              boardId={board.id}
              links={boardSessions}
              sessions={sessions}
              statusOf={statusOf}
              sessionName={sessionName}
              onOpenSession={onOpenSession}
            />
          }
          switcher={
            <Menu.Root modal={false}>
              <Menu.Trigger
                ref={returnFocusRef}
                render={
                  <Button
                    size="small"
                    className="design-switcher"
                    title={t("design.boards")}
                    endIcon={<ChevronDown />}
                  >
                    <span className="design-switcher-name">{board.name}</span>
                    <span className="design-switcher-project">
                      {projectName(board.projectId)}
                    </span>
                  </Button>
                }
              />
              <Menu.Portal>
                <Menu.Positioner
                  className="agent-menu-positioner"
                  sideOffset={6}
                  align="start"
                  collisionPadding={8}
                >
                  <Menu.Popup
                    render={<MenuSurface className="design-switcher-menu" />}
                  >
                    {boards.map((item) => (
                      <Menu.Item
                        key={item.id}
                        nativeButton
                        render={
                          <MenuItem
                            selected={item.id === board.id}
                            trailing={
                              item.id === board.id ? <Check /> : undefined
                            }
                          />
                        }
                        onClick={() => design.selectBoard(item.id)}
                      >
                        {item.name}
                        <span className="design-switcher-detail">
                          {projectName(item.projectId)}
                        </span>
                      </Menu.Item>
                    ))}
                    <Menu.Separator className="agent-menu-separator" />
                    <Menu.Item
                      nativeButton
                      render={<MenuItem leading={<LayoutGrid />} />}
                      onClick={() => design.selectBoard(null)}
                    >
                      {t("design.allBoards")}
                    </Menu.Item>
                    <Menu.Item
                      nativeButton
                      render={<MenuItem leading={<Plus />} />}
                      onClick={openCreate}
                    >
                      {t("design.newBoard")}
                    </Menu.Item>
                    <Menu.Item
                      nativeButton
                      render={<MenuItem leading={<Pencil />} />}
                      onClick={() => openForm({ kind: "edit", board })}
                    >
                      {t("design.rename")}
                    </Menu.Item>
                    <Menu.Item
                      nativeButton
                      render={<MenuItem danger leading={<Trash2 />} />}
                      onClick={() => openDelete([board])}
                    >
                      {t("design.delete")}
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          }
        />
      ) : design.loaded ? (
        <DesignBoardGallery
          boards={boards}
          projectName={projectName}
          onOpen={design.selectBoard}
          onCreate={openCreate}
          onEdit={(item, trigger) =>
            openForm({ kind: "edit", board: item }, trigger)
          }
          onDelete={(item, trigger) => openDelete([item], trigger)}
          onDeleteAll={(trigger) => openDelete(boards, trigger)}
          createRef={returnFocusRef}
        />
      ) : null}
      {/* Portalled: the drawer and prompt bar stack above anything left inside the board. */}
      {form ? (
        <DesignBoardForm
          board={form.kind === "edit" ? form.board : undefined}
          projects={launchProjects}
          overviewProjectIds={overviewProjectIds}
          pending={pending}
          returnFocusRef={dialogReturnRef}
          dormantProjectIds={dormantProjectIds}
          onConnectProject={onConnectProject}
          onCancel={() => setForm(null)}
          onSubmit={(values) => void submitForm(values)}
        />
      ) : null}
      {deleting
        ? createPortal(
            <ConfirmationDialog
              title={
                deleting.length === 1
                  ? t("design.deleteTitle", { name: deleting[0].name })
                  : t("design.deleteAllTitle", { count: deleting.length })
              }
              description={t(
                deleting.length === 1
                  ? "design.deleteDescription"
                  : "design.deleteAllDescription",
              )}
              cancelLabel={t("design.cancel")}
              closeLabel={t("design.close")}
              confirmLabel={t(
                deleting.length === 1 ? "design.delete" : "design.deleteAll",
              )}
              confirmPending={pending}
              cancelDisabled={pending}
              returnFocusRef={dialogReturnRef}
              onCancel={() => setDeleting(null)}
              onConfirm={() => void confirmDelete()}
            />,
            document.body,
          )
        : null}
    </section>
  );
}
