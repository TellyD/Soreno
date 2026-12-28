import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listenAgentSessionCreateRequests } from "../../data/agentSessionsApi";
import {
  agentEnvironmentLabel,
  agentProviderLabel,
  type AgentProject,
  type AgentSession,
  type AgentSessionCreateRequest,
} from "../../domain/agentSessions";
import { errorMessage } from "../../domain/errors";
import { effectSubscription } from "../../hooks/effectSubscription";
import { notifyError, notifyInfo } from "../../notifications";
import { Checkbox } from "../ui/Checkbox";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { useAgentStrings } from "./agentStrings";

/** Requests a session may make unasked once the user stops the questions, so a looping agent is caught. */
const unaskedRequestLimit = 5;
const pendingRequestLimit = 20;
/** A dialog can appear under a pointer already clicking: Allow waits this long. */
const allowDelayMs = 500;

/** Shows the characters that could hide or reorder text; line breaks, tabs and the joiners scripts and emoji need stay. */
const revealHiddenCharacters = (text: string) =>
  text.replace(
    /(?![\n\r\t\u200c\u200d])[\p{Cc}\p{Cf}]/gu,
    (character) =>
      `\\u{${character.codePointAt(0)!.toString(16).toUpperCase()}}`,
  );

type PendingRequest = AgentSessionCreateRequest & { key: string };

/** Asks the user about each session an agent requests, one at a time, unless they allowed that agent's next ones. */
export function SessionCreateRequestDialog({
  projects,
  sessions,
  sessionName,
  disabled,
  onApprove,
}: {
  projects: readonly AgentProject[];
  sessions: readonly AgentSession[];
  sessionName: (session: AgentSession) => string;
  disabled: boolean;
  onApprove: (request: AgentSessionCreateRequest) => Promise<void>;
}) {
  const s = useAgentStrings();
  // `unasked`: the requests left to approve without asking, by asking session; forgotten when the app closes.
  const [{ requests, unasked }, setQueue] = useState<{
    requests: readonly PendingRequest[];
    unasked: Readonly<Record<string, number>>;
  }>({ requests: [], unasked: {} });
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [stopAskingKey, setStopAskingKey] = useState<string | null>(null);
  const [allowReadyKey, setAllowReadyKey] = useState<string | null>(null);
  useEffect(() => {
    const subscription = effectSubscription(
      listenAgentSessionCreateRequests((request) => {
        if (!subscription.disposed)
          setQueue((current) =>
            // shortcut: a session's requests past 20 pending are dropped silently, revisit if agents legitimately ask for more.
            current.requests.filter(
              (item) => item.sessionId === request.sessionId,
            ).length >= pendingRequestLimit
              ? current
              : {
                  ...current,
                  requests: [
                    ...current.requests,
                    { ...request, key: crypto.randomUUID() },
                  ],
                },
          );
      }),
    );
    return subscription.dispose;
  }, []);

  const allowed = requests.find((item) => unasked[item.sessionId] > 0);
  const request = requests.find((item) => !(unasked[item.sessionId] > 0));
  const shownKey = request?.key;
  // Kept for a whole series of requests: the next dialog would return focus to a button of the previous one.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  if (request)
    returnFocusRef.current ??= document.activeElement as HTMLElement | null;
  useEffect(() => {
    if (!shownKey) {
      // Not during render: the closing dialog's effect cleanup still reads it.
      returnFocusRef.current = null;
      return;
    }
    const timer = setTimeout(() => setAllowReadyKey(shownKey), allowDelayMs);
    return () => clearTimeout(timer);
  }, [shownKey]);

  /** The name on the asking session's tab, which its agent may have chosen. */
  const askingName = (asking: AgentSessionCreateRequest) => {
    const session = sessions.find((item) => item.id === asking.sessionId);
    return revealHiddenCharacters(
      session ? sessionName(session) : asking.sessionName,
    );
  };

  async function approve(
    { key, ...approved }: PendingRequest,
    unaskedLeft: number,
    asked: boolean,
  ) {
    // Read before the launch: the asking session may close meanwhile.
    const name = askingName(approved);
    setPendingKey(key);
    try {
      await onApprove(approved);
      if (!asked)
        notifyInfo(
          s.sessionRequestOpened(
            name,
            agentProviderLabel(approved.executable),
            approved.projectName,
          ),
          { key },
        );
    } catch (reason) {
      notifyError(errorMessage(reason));
    } finally {
      setPendingKey(null);
      setQueue((current) => {
        const left = current.requests.filter((item) => item.key !== key);
        return {
          unasked: { ...current.unasked, [approved.sessionId]: unaskedLeft },
          // Requests to ask about again go last: they must not replace the one the user is reading.
          requests:
            asked || unaskedLeft > 0
              ? left
              : [
                  ...left.filter(
                    (item) => item.sessionId !== approved.sessionId,
                  ),
                  ...left.filter(
                    (item) => item.sessionId === approved.sessionId,
                  ),
                ],
        };
      });
    }
  }

  useEffect(() => {
    if (allowed && !disabled && pendingKey === null)
      void approve(allowed, unasked[allowed.sessionId] - 1, false);
  });

  if (!request) return null;
  const others = requests.filter(
    (item) => item.sessionId === request.sessionId,
  ).length;
  const pending = pendingKey === request.key;
  const stopAsking = stopAskingKey === request.key;
  const destination = projects.find((item) => item.id === request.projectId);
  const askingProjectId = sessions.find(
    (item) => item.id === request.sessionId,
  )?.projectId;
  const askingProject = projects.find((item) => item.id === askingProjectId);

  return createPortal(
    <ConfirmationDialog
      // Remounted per request: focus returns to Refuse, so no key press approves the next one unread.
      key={request.key}
      title={s.sessionRequestTitle}
      description={
        <>
          {s.sessionRequestDescription(
            askingName(request),
            askingProject?.name,
            agentProviderLabel(request.executable),
            request.projectName,
          )}
          {destination ? (
            <span className="session-request-destination">
              {destination.environment.kind === "wsl" &&
              destination.environment.distribution
                ? `WSL · ${destination.environment.distribution}`
                : agentEnvironmentLabel(destination.environment, s.local)}
              {" · "}
              {destination.path}
            </span>
          ) : null}
        </>
      }
      cancelLabel={s.sessionRequestRefuse}
      closeLabel={s.sessionRequestRefuse}
      confirmLabel={s.sessionRequestAllow}
      confirmPending={pending}
      confirmVariant="primary"
      returnFocusRef={returnFocusRef}
      cancelDisabled={pending}
      confirmDisabled={
        disabled || pendingKey !== null || allowReadyKey !== request.key
      }
      // An agent looping on the command must not cost one refusal per request.
      onCancel={() =>
        setQueue((current) => ({
          ...current,
          requests: current.requests.filter(
            (item) => item.sessionId !== request.sessionId,
          ),
        }))
      }
      onConfirm={() =>
        void approve(request, stopAsking ? unaskedRequestLimit : 0, true)
      }
    >
      {request.prompt !== null ? (
        <pre
          aria-label={s.sessionRequestPrompt}
          className="session-request-prompt"
          role="region"
          tabIndex={0}
        >
          {revealHiddenCharacters(request.prompt)}
        </pre>
      ) : null}
      {others > 1 ? (
        <p className="session-request-others">
          {s.sessionRequestOthers(others - 1)}
        </p>
      ) : null}
      <label className="confirmation-dialog-option session-request-stop-asking">
        <Checkbox
          checked={stopAsking}
          disabled={pending}
          onCheckedChange={(checked) =>
            setStopAskingKey(checked ? request.key : null)
          }
        />
        {s.sessionRequestStopAsking(unaskedRequestLimit)}
      </label>
    </ConfirmationDialog>,
    document.body,
  );
}
