import { ContextMenu } from "@base-ui/react/context-menu";
import {
  AlarmClock,
  AlarmClockOff,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  CircleCheck,
  MonitorSmartphone,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  RotateCw,
  Square,
  Star,
  StarOff,
  Timer,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { agentAttachCommand } from "../../data/agentSessionsApi";
import { writeClipboardText } from "../../data/clipboard";
import { agentSnoozePresets } from "../../domain/agentInbox";
import type { AgentSession } from "../../domain/agentSessions";
import { errorMessage } from "../../domain/errors";
import { notifyError, notifyInfo } from "../../notifications";
import { MenuItem, MenuSurface } from "../ui/Menu";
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
        disabled={index <= 0 || (!pinned && index === pinnedTabCount)}
        render={<MenuItem leading={<ArrowLeft />} />}
        onClick={() => onReorder(session.id, index - 1)}
      >
        {s.moveTabLeft}
      </ContextMenu.Item>
      <ContextMenu.Item
        nativeButton
        disabled={
          index < 0 ||
          index === tabs.length - 1 ||
          (pinned && index === pinnedTabCount - 1)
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

function InboxSubmenu({
  label,
  icon,
  children,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <ContextMenu.SubmenuRoot>
      <ContextMenu.SubmenuTrigger
        nativeButton
        render={<MenuItem leading={icon} trailing={<ChevronRight />} />}
      >
        {label}
      </ContextMenu.SubmenuTrigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner
          className="agent-menu-positioner"
          alignOffset={-4}
          collisionPadding={8}
        >
          <ContextMenu.Popup
            render={<MenuSurface className="agent-launcher-menu" />}
          >
            {children}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.SubmenuRoot>
  );
}

/** Priority view row actions: settle, snooze and auto-settle. */
export function AgentInboxActions({
  settled,
  snoozed,
  autoSettleNever,
  onSettle,
  onUnsettle,
  onSnooze,
  onCustomSnooze,
  onWake,
  onAutoSettleChange,
}: {
  settled: boolean;
  snoozed: boolean;
  autoSettleNever: boolean;
  onSettle: () => void;
  onUnsettle: () => void;
  onSnooze: (until: string) => void;
  onCustomSnooze: () => void;
  onWake: () => void;
  onAutoSettleChange: (never: boolean) => void;
}) {
  const s = useAgentStrings();
  return (
    <>
      <ContextMenu.Item
        nativeButton
        render={
          <MenuItem leading={settled ? <RotateCcw /> : <CircleCheck />} />
        }
        onClick={settled ? onUnsettle : onSettle}
      >
        {settled ? s.unsettle : s.settle}
      </ContextMenu.Item>
      {snoozed ? (
        <ContextMenu.Item
          nativeButton
          render={<MenuItem leading={<AlarmClockOff />} />}
          onClick={onWake}
        >
          {s.wake}
        </ContextMenu.Item>
      ) : (
        <InboxSubmenu label={s.snooze} icon={<AlarmClock />}>
          <AgentSnoozeItems
            onSnooze={onSnooze}
            onCustomSnooze={onCustomSnooze}
          />
        </InboxSubmenu>
      )}
      <InboxSubmenu label={s.autoSettle} icon={<Timer />}>
        <ContextMenu.RadioGroup
          aria-label={s.autoSettle}
          value={autoSettleNever ? "never" : "default"}
          onValueChange={(value) => onAutoSettleChange(value === "never")}
        >
          {(["default", "never"] as const).map((value) => (
            <ContextMenu.RadioItem
              key={value}
              nativeButton
              value={value}
              render={<MenuItem trailing={<Check aria-hidden="true" />} />}
            >
              {value === "never" ? s.autoSettleNever : s.autoSettleDefault}
            </ContextMenu.RadioItem>
          ))}
        </ContextMenu.RadioGroup>
      </InboxSubmenu>
      <ContextMenu.Separator className="agent-menu-separator" />
    </>
  );
}

/** Snooze choices, shared by the session menu and the row's snooze button. */
export function AgentSnoozeItems({
  onSnooze,
  onCustomSnooze,
}: {
  onSnooze: (until: string) => void;
  onCustomSnooze: () => void;
}) {
  const s = useAgentStrings();
  return (
    <>
      {agentSnoozePresets(new Date()).map(({ id, until }) => (
        <ContextMenu.Item
          key={id}
          nativeButton
          render={
            <MenuItem
              title={
                id === "indefinitely"
                  ? undefined
                  : new Date(until).toLocaleString()
              }
            />
          }
          onClick={() => onSnooze(until)}
        >
          {s.snoozePresets[id]}
        </ContextMenu.Item>
      ))}
      <ContextMenu.Separator className="agent-menu-separator" />
      <ContextMenu.Item
        nativeButton
        render={<MenuItem />}
        onClick={onCustomSnooze}
      >
        {s.snoozeCustom}
      </ContextMenu.Item>
    </>
  );
}
