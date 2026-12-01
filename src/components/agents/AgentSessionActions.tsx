import { ContextMenu } from "@base-ui/react/context-menu";
import {
  ArrowLeft,
  ArrowRight,
  MonitorSmartphone,
  Pencil,
  Pin,
  PinOff,
  RotateCw,
  Square,
  Star,
  StarOff,
  Trash2,
} from "lucide-react";
import { agentAttachCommand } from "../../data/agentSessionsApi";
import { writeClipboardText } from "../../data/clipboard";
import type { AgentSession } from "../../domain/agentSessions";
import { errorMessage } from "../../domain/errors";
import { notifyError, notifyInfo } from "../../notifications";
import { MenuItem } from "../ui/Menu";
import type { Confirmation } from "./agentConfirmation";
import { useAgentStrings } from "./agentStrings";
import { formatOperationError } from "./operationError";

export function AgentSessionActions({
  session,
  tabs,
  pinnedSessionIds,
  running,
  ssh,
  onRename,
  onReorder,
  onTogglePin,
  onToggleFavorite,
  onAsk: ask,
}: {
  session: AgentSession;
  /** Tabs of the session's project, pinned first. */
  tabs: readonly AgentSession[];
  pinnedSessionIds: ReadonlySet<string>;
  running: boolean;
  ssh: boolean;
  onRename: (session: AgentSession) => void;
  onReorder: (id: string, index: number) => void;
  onTogglePin: (session: AgentSession) => void;
  onToggleFavorite: (session: AgentSession) => void;
  onAsk: (confirmation: Confirmation) => void;
}) {
  const s = useAgentStrings();
  const index = tabs.findIndex((tab) => tab.id === session.id);
  const pinned = pinnedSessionIds.has(session.id);
  const pinnedTabCount = tabs.filter((tab) =>
    pinnedSessionIds.has(tab.id),
  ).length;
  const copyAttachCommand = async () => {
    const key = "agent-session:attach-command";
    try {
      await writeClipboardText(await agentAttachCommand(session.id));
      notifyInfo(s.attachCommandCopied, { key });
    } catch (reason) {
      notifyError(formatOperationError(s, { message: errorMessage(reason) }), {
        key,
      });
    }
  };
  return (
    <>
      <ContextMenu.Item
        nativeButton
        render={<MenuItem leading={<Pencil />} />}
        onClick={() => onRename(session)}
      >
        {s.rename}
      </ContextMenu.Item>
      <ContextMenu.Item
        nativeButton
        disabled={index === 0 || (!pinned && index === pinnedTabCount)}
        render={<MenuItem leading={<ArrowLeft />} />}
        onClick={() => onReorder(session.id, index - 1)}
      >
        {s.moveTabLeft}
      </ContextMenu.Item>
      <ContextMenu.Item
        nativeButton
        disabled={
          index === tabs.length - 1 || (pinned && index === pinnedTabCount - 1)
        }
        render={<MenuItem leading={<ArrowRight />} />}
        onClick={() => onReorder(session.id, index + 1)}
      >
        {s.moveTabRight}
      </ContextMenu.Item>
      <ContextMenu.Item
        nativeButton
        render={<MenuItem leading={pinned ? <PinOff /> : <Pin />} />}
        onClick={() => onTogglePin(session)}
      >
        {pinned ? s.unpinTab : s.pinTab}
      </ContextMenu.Item>
      <ContextMenu.Item
        nativeButton
        render={
          <MenuItem leading={session.favorite ? <StarOff /> : <Star />} />
        }
        onClick={() => onToggleFavorite(session)}
      >
        {session.favorite ? s.removeSessionFavorite : s.addSessionFavorite}
      </ContextMenu.Item>
      {running ? (
        <>
          <ContextMenu.Item
            nativeButton
            render={<MenuItem leading={<Square />} />}
            onClick={() => ask({ kind: "stop", session, fromMenu: true })}
          >
            {s.stop}
          </ContextMenu.Item>
          <ContextMenu.Item
            nativeButton
            render={<MenuItem leading={<RotateCw />} />}
            onClick={() => ask({ kind: "restart", session, fromMenu: true })}
          >
            {s.restart}
          </ContextMenu.Item>
          {ssh && session.kind !== "conversation" ? (
            <ContextMenu.Item
              nativeButton
              render={<MenuItem leading={<MonitorSmartphone />} />}
              onClick={() => void copyAttachCommand()}
            >
              {s.copyAttachCommand}
            </ContextMenu.Item>
          ) : null}
        </>
      ) : null}
      <ContextMenu.Item
        nativeButton
        disabled={running || pinned}
        render={
          <MenuItem
            danger
            leading={<Trash2 />}
            title={pinned ? s.unpinFirst : running ? s.stopFirst : undefined}
          />
        }
        onClick={() => ask({ kind: "session", session, fromMenu: true })}
      >
        {s.removeSession}
      </ContextMenu.Item>
    </>
  );
}
