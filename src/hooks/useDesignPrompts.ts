import { useEffect, useRef, useState } from "react";
import {
  agentSessionActivity,
  type AgentSessionMessage,
  type AgentSessionStatus,
} from "../domain/agentSessions";
import {
  designBoardTitle,
  designTargetFrames,
  type DesignBoard,
  type DesignFrame,
  type DesignTarget,
} from "../domain/design";
import { useI18n } from "../i18n";
import { notifyError } from "../notifications";
import { useBackendErrorFormatter } from "./useBackendErrorFormatter";

/** A pasted image: its marker `[Image #n]` in the draft stands for the nth one. */
type DesignDraftImage = { name: string; file: File; src: string };
// Attachments are uploaded at send: an agent relaunch empties its folder, and a draft outlives runs.
export type DesignDraft = {
  text: string;
  images: readonly DesignDraftImage[];
  /** Other files, whose paths follow the text. */
  files: readonly File[];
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

/** Prompt delivery across boards: drafts, targets, sent prompts followed until read, and the frames they rework. */
export function useDesignPrompts({
  boards,
  loaded,
  board,
  frames,
  framesFresh,
  statusOf,
  renameBoard,
}: {
  boards: readonly DesignBoard[];
  loaded: boolean;
  board: DesignBoard | null;
  /** The open board's frames. */
  frames: readonly DesignFrame[];
  /** The frames were read since the board was opened: only they may set an unknown baseline. */
  framesFresh: boolean;
  statusOf: (sessionId: string) => AgentSessionStatus | undefined;
  renameBoard: (boardId: string, name: string) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const formatError = useBackendErrorFormatter();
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
    if (loaded) forgetBoards((id) => liveBoardIds.current.has(id));
  }, [boards, loaded]);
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
      ? frames.find(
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
            baselineKnown:
              item.baselineKnown && item.boardId === board?.id && framesFresh,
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
      if (!item.baselineKnown && frame && framesFresh)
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

  function onSent(
    sentBoard: DesignBoard,
    sent: AgentSessionMessage,
    draft: DesignDraft,
    target: DesignTarget,
  ) {
    const boardId = sentBoard.id;
    // A late answer: the board may be gone.
    if (!liveBoardIds.current.has(boardId)) return;
    // shortcut: a manual rename made while this prompt's attachments upload is overwritten by the prompt title; read the latest board's flag if users hit it.
    const title = sentBoard.autoNamed ? designBoardTitle(draft.text) : "";
    if (title)
      renameBoard(boardId, title).catch((reason) =>
        notifyError(formatError(reason)),
      );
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
      frames.filter((item) => item.boardId === boardId),
      target,
    );
    const frameIds = targeted.map(({ id }) => id);
    if (targeted.length)
      setBusyFrames((list) => [
        ...list.filter(
          (item) =>
            item.boardId !== boardId || !frameIds.includes(item.frameId),
        ),
        ...targeted.map((frame) => ({
          boardId,
          frameId: frame.id,
          updatedAt: frame.updatedAt,
          // shortcut: a prompt sent on cached frames before their refresh keeps them as baseline; if its delivery and the refresh land in one render, the mark clears early. Use the send-time `framesFresh` if marks vanish too soon.
          baselineKnown: true,
          sentId: sent.id,
          sawWorking: false,
        })),
      ]);
  }

  const open = board
    ? {
        draft: drafts[board.id] ?? emptyDraft,
        onDraftChange: (draft: DesignDraft) =>
          commitDrafts({ ...draftsNow.current, [board.id]: draft }),
        sending: sendingBoards.has(board.id),
        onSendingChange: (sending: boolean) => markSending(board.id, sending),
        onReadingChange: (reading: boolean) => markReading(board.id, reading),
        queued: queuedPrompt,
        busyFrameIds,
        target: targets[board.id],
        onTargetChange: (target: DesignTarget) =>
          setTargets((current) => ({ ...current, [board.id]: target })),
        onSent: (
          sent: AgentSessionMessage,
          draft: DesignDraft,
          target: DesignTarget,
        ) => onSent(board, sent, draft, target),
      }
    : null;

  return { latestBySession, followDeliveries, forgetBoards, open };
}
