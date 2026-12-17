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
import type {
  AgentProject,
  AgentSession,
  AgentSessionMessage,
  AgentSessionDesignBoard,
  AgentSessionStatus,
} from "../../domain/agentSessions";
import type {
  DesignAgentRequest,
  DesignBoard,
  DesignLaunch,
} from "../../domain/design";
import { useBackendErrorFormatter } from "../../hooks/useBackendErrorFormatter";
import { followAgentSessionMessages } from "../../hooks/useAgentSessionMessage";
import { useDesignBoard } from "../../hooks/useDesignBoard";
import { useDesignPrompts } from "../../hooks/useDesignPrompts";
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
import { DesignBoardView } from "./DesignBoardView";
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
  const { latestBySession, followDeliveries, forgetBoards, open } =
    useDesignPrompts({
      boards,
      loaded: design.loaded,
      board,
      frames: design.frames,
      framesFresh: design.framesFresh,
      statusOf,
      renameBoard: design.renameBoard,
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
      {board && open ? (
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
          onEditHtml={design.editFrameHtml}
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
          {...open}
          onLaunchChange={(launch) => changeLaunch(board, launch)}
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
