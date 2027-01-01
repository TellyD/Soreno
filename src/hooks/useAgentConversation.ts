import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import * as api from "../data/agentConversationApi";
import {
  applyAgentConversationRecord,
  initialAgentConversationState,
  type AgentConversationDialog,
  type AgentConversationDialogAnswer,
  type AgentConversationImage,
  type AgentConversationModel,
  type AgentConversationQueuedMessage,
  type AgentConversationRecord,
  type AgentConversationState,
} from "../domain/agentConversation";
import { agentConversationRestoredQueue } from "../domain/agentConversationAttachments";
import {
  agentConversationBtwRequest,
  agentConversationGoalRequest,
} from "../domain/agentConversationCommands";
import { useBackendErrorFormatter } from "./useBackendErrorFormatter";

type Action = AgentConversationRecord | { type: "soreno_reset" };
type Request = (
  record: AgentConversationRecord,
) => Promise<AgentConversationRecord | null>;

/** Tool durations are measured on Soreno's clock: OMP's records carry no time. */
const TIMED: Record<string, true> = {
  tool_execution_start: true,
  tool_execution_end: true,
};

function reducer(
  state: AgentConversationState,
  action: Action,
): AgentConversationState {
  return action.type === "soreno_reset"
    ? initialAgentConversationState
    : applyAgentConversationRecord(state, action);
}

/** Asks OMP for the conversation it holds; false when a request went unanswered. */
async function loadConversation(
  request: Request,
  loadMessages: () => Promise<boolean>,
) {
  const answers = Promise.all([request({ type: "get_state" }), loadMessages()]);
  // Not awaited: an OMP older than 18.5 refuses a command it does not know without its id.
  void request({ type: "get_btw_history" });
  return (await answers).every((answer) => answer);
}

/** Pending requests get `null` once no response can come anymore. */
function settle(
  waiting: Map<string, (record: AgentConversationRecord | null) => void>,
) {
  const resolvers = [...waiting.values()];
  waiting.clear();
  for (const resolve of resolvers) resolve(null);
}

/**
 * Follows one OMP run. `hasRun` is true while Soreno holds its process (running or exited);
 * a new `runRevision` is a new process, so the transcript is rebuilt from OMP's history.
 */
export function useAgentConversation(
  sessionId: string,
  hasRun: boolean,
  runRevision: number,
) {
  // Latest formatter: `fail` stays stable so the subscription effect never restarts for it.
  const latestFormatError = useBackendErrorFormatter();
  const formatError = useRef(latestFormatError);
  formatError.current = latestFormatError;
  const [state, dispatch] = useReducer(reducer, initialAgentConversationState);
  // OMP answers once its plugins are loaded: until then the view is still starting.
  const [loaded, setLoaded] = useState(false);
  const pending = useRef(
    new Map<string, (record: AgentConversationRecord | null) => void>(),
  );
  const nextRequest = useRef(1);
  // A command sent before the subscription would lose its response: requests await it.
  const subscribed = useRef(Promise.resolve(false));
  // The run's model list, fetched once per run; cleared on failure so a reopening retries.
  const models = useRef<Promise<unknown> | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  // A count: Send stays open meanwhile, so these prompts can overlap.
  const [startingTurns, setStartingTurns] = useState(0);

  const fail = useCallback((reason: unknown) => {
    dispatch({
      type: "response",
      success: false,
      error: formatError.current(reason),
    });
  }, []);

  /** Resolves to whether the command reached OMP; a failure is shown as an error notice. */
  const send = useCallback(
    (record: AgentConversationRecord) =>
      api.sendAgentConversationCommand(sessionId, record).then(
        () => true,
        (reason: unknown) => {
          fail(reason);
          return false;
        },
      ),
    [fail, sessionId],
  );

  /**
   * Calls `onAnswer` with OMP's response before the next record is handled, or with `null` if
   * the command could not be sent or answered.
   */
  const ask = useCallback(
    (
      record: AgentConversationRecord,
      onAnswer: (answer: AgentConversationRecord | null) => void,
    ) => {
      const subscription = subscribed.current;
      void subscription.then((ready) => {
        // The run may have been replaced or closed while the subscription settled.
        if (!ready || subscription !== subscribed.current)
          return onAnswer(null);
        const id = `view-${nextRequest.current++}`;
        pending.current.set(id, onAnswer);
        api
          .sendAgentConversationCommand(sessionId, { ...record, id })
          .catch((reason) => {
            fail(reason);
            if (pending.current.delete(id)) onAnswer(null);
          });
      });
    },
    [fail, sessionId],
  );

  /** `ask` as a promise. */
  const request = useCallback<Request>(
    (record) => new Promise((resolve) => ask(record, resolve)),
    [ask],
  );

  // OMP refused the whole history and pages it only while idle: loaded once its state says so.
  const historyDeferred = useRef(false);
  const latestLoad = useRef(0);
  /**
   * Loads the transcript; false when a request went unanswered. Each answer takes effect at once:
   * a live record handled first would be erased by the older history.
   */
  const loadMessages = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        const load = ++latestLoad.current;
        historyDeferred.current = false;
        let refusal: unknown;
        let messages: unknown[] = [];
        let restarts = 0;
        const askPage = (cursor?: string): void =>
          ask(
            {
              type: "get_messages_page",
              limit: 256,
              ...(cursor ? { cursor } : {}),
            },
            (page) => {
              if (!page) return resolve(false);
              if (load !== latestLoad.current) return resolve(true);
              if (page.success === true) {
                const data = page.data as {
                  messages: unknown[];
                  nextCursor?: string;
                };
                messages.push(...data.messages);
                if (data.nextCursor) return askPage(data.nextCursor);
                dispatch({
                  type: "response",
                  command: "get_messages",
                  success: true,
                  data: { messages },
                });
              } else if (page.code === "stale_cursor" && restarts < 3) {
                // A message arrived between two pages: start over.
                restarts += 1;
                messages = [];
                return askPage();
              } else if (page.code === "session_busy") {
                historyDeferred.current = true;
                dispatch({ type: "soreno_history_deferred" });
              } else fail(refusal);
              resolve(true);
            },
          );
        ask({ type: "get_messages" }, (whole) => {
          if (!whole) return resolve(false);
          if (whole.success === true || load !== latestLoad.current)
            return resolve(true);
          // OMP refuses a response over 64 MiB, which the audio and images of a conversation can exceed.
          refusal = whole.error;
          askPage();
        });
      }),
    [ask, fail],
  );

  // Thinking levels and the context window depend on the model.
  const loadModelDetails = useCallback(
    () =>
      Promise.all([
        request({ type: "get_available_thinking_levels" }),
        request({ type: "get_session_stats" }),
      ]),
    [request],
  );

  useEffect(() => {
    dispatch({ type: "soreno_reset" });
    setLoaded(false);
    models.current = null;
    historyDeferred.current = false;
    setModelsLoading(false);
    let ready = (_subscribed: boolean) => {};
    subscribed.current = new Promise((resolve) => (ready = resolve));
    if (!hasRun) {
      ready(false);
      return;
    }
    let closed = false;
    // An exited run replays its exit while subscribing; every request would fail.
    let exited = false;
    let close = () => {};
    const waiting = pending.current;
    // OMP before 18.13.3 reports a manual compaction only through its state.
    let compacting = false;
    let reviewingPlan = false;
    // OMP 18.10 may still report a compaction just after it ends, then stays silent.
    let poll: number | undefined;
    const stopPolling = () => {
      window.clearTimeout(poll);
      poll = undefined;
    };
    void api
      .subscribeAgentConversation(sessionId, (record) => {
        // Replayed records can arrive after the run or session changed.
        if (closed) return;
        const resolve =
          record.type === "response" && typeof record.id === "string"
            ? waiting.get(record.id)
            : undefined;
        if (resolve) waiting.delete(record.id as string);
        dispatch(
          typeof record.type === "string" && TIMED[record.type]
            ? { ...record, receivedAt: Date.now() }
            : record,
        );
        resolve?.(record);
        switch (record.type) {
          case "soreno_exited":
            exited = true;
            stopPolling();
            settle(waiting);
            break;
          case "response": {
            // OMP before 18.6.3 does not know it, and before 18.5 answers without an id.
            if (
              record.command === "abort_and_restore_queue" &&
              record.success !== true
            )
              void send({ type: "abort" });
            // An abort can end a compaction, which then reports nothing.
            if (
              record.command === "abort_and_restore_queue" ||
              record.command === "abort"
            )
              void send({ type: "get_state" });
            if (record.command !== "get_state" || record.success !== true)
              break;
            const data = record.data as
              { isCompacting?: unknown; isStreaming?: unknown } | undefined;
            const ended = compacting && data?.isCompacting !== true;
            compacting = data?.isCompacting === true;
            if (!compacting) stopPolling();
            else if (!poll)
              poll = window.setTimeout(() => {
                poll = undefined;
                void send({ type: "get_state" });
              }, 1000);
            // Like OMP's own view, the transcript stays: only the context usage changed.
            if (ended) void send({ type: "get_session_stats" });
            // Every end of a turn or compaction, even a silent one, leads to this state.
            if (
              historyDeferred.current &&
              !compacting &&
              data?.isStreaming !== true
            )
              void loadMessages();
            break;
          }
          // `/compact` runs in the background and ends with its output only.
          case "command_output":
            void send({ type: "get_state" });
            break;
          case "auto_compaction_start":
          case "manual_compaction_start":
          case "compaction_start":
            compacting = true;
            break;
          case "auto_compaction_end":
          case "manual_compaction_end":
          case "compaction_end":
            // A manual compaction outlives the automatic one it aborted.
            void send({ type: "get_state" });
            void send({ type: "get_session_stats" });
            break;
          case "extension_ui_request":
            if (record.planFilePath) reviewingPlan = true;
            break;
          case "turn_end":
            // OMP reads the approved file and exits plan mode before the tool turn ends.
            if (reviewingPlan) {
              reviewingPlan = false;
              void send({ type: "get_state" });
            }
            break;
          case "session_settled":
            // The provider can drop or restore Fast, and the plan may end, with no event.
            reviewingPlan = false;
            void send({ type: "get_state" });
            void send({ type: "get_session_stats" });
            break;
          case "model_changed":
            void send({ type: "get_state" });
            void send({ type: "get_available_thinking_levels" });
            // The context window, and since OMP 19.8.5 the token count, follow the model.
            void send({ type: "get_session_stats" });
            break;
          default:
            // An advisor can run out of quota or fail after the session settled.
            if (String(record.type).startsWith("advisor_"))
              void send({ type: "get_state" });
        }
      })
      .then(
        (unsubscribe) => {
          if (closed) return unsubscribe();
          close = unsubscribe;
          ready(!exited);
          if (exited) return setLoaded(true);
          void loadConversation(request, loadMessages).then(() => {
            if (closed) return;
            setLoaded(true);
            if (exited) return;
            void loadModelDetails();
            // No `get_available_models`: OMP queues prompts behind its model refresh.
            void send({ type: "get_available_commands" });
            void send({ type: "get_subagents" });
          });
        },
        (reason: unknown) => {
          ready(false);
          if (closed) return;
          fail(reason);
          setLoaded(true);
        },
      );
    return () => {
      closed = true;
      stopPolling();
      ready(false);
      subscribed.current = Promise.resolve(false);
      close();
      settle(waiting);
    };
  }, [
    fail,
    hasRun,
    loadMessages,
    loadModelDetails,
    request,
    runRevision,
    send,
    sessionId,
  ]);

  const busy = state.busy;
  /** OMP accepts a prompt before its turn shows: `turnStarting` holds until its state tells. */
  const startTurn = useCallback(
    async (record: AgentConversationRecord) => {
      setStartingTurns((count) => count + 1);
      try {
        const accepted = (await request(record))?.success === true;
        if (accepted) await request({ type: "get_state" });
        return accepted;
      } finally {
        setStartingTurns((count) => count - 1);
      }
    },
    [request],
  );

  /** Resolves to whether OMP accepted the message; a refusal is shown as an error notice. */
  const prompt = useCallback(
    async (message: string, images: AgentConversationImage[] = []) => {
      const goal = agentConversationGoalRequest(message);
      if (goal)
        return busy ? (await request(goal))?.success === true : startTurn(goal);
      // A side question runs beside the turn: neither steered nor queued.
      const btw = agentConversationBtwRequest(message);
      if (btw) {
        const answer = await request(btw);
        if (btw.type === "get_btw_history" && answer) {
          // The reducer ignores the refusal an OMP without `/btw` gives the view's own request.
          if (answer.success !== true) fail(answer.error ?? btw.type);
          else dispatch({ type: "soreno_btw_view", view: "history" });
        }
        return answer?.success === true;
      }
      const content = images.length
        ? {
            message,
            images: images.map((image) => ({ type: "image", ...image })),
          }
        : { message };
      if (!busy) return startTurn({ type: "prompt", ...content });
      // A message typed during a run steers it, as Enter does in OMP's terminal view.
      const answer = await request({
        type: "prompt",
        ...content,
        streamingBehavior: "steer",
      });
      const accepted = answer?.success === true;
      // Before OMP 19.8.7, commands such as `/todo done` change the todos without any event.
      if (accepted && message.startsWith("/")) void send({ type: "get_state" });
      return accepted;
    },
    [busy, fail, request, send, startTurn],
  );

  /** Resolves to whether OMP took the follow-up in topic `recordId`. */
  const askBtw = useCallback(
    async (question: string, recordId: string) =>
      (await request({ type: "btw", question, recordId }))?.success === true,
    [request],
  );

  const cancelBtw = useCallback(
    (recordId: string) => send({ type: "btw_cancel", recordId }),
    [send],
  );

  const showBtw = useCallback(
    (view: AgentConversationState["btwView"]) =>
      dispatch({ type: "soreno_btw_view", view }),
    [],
  );

  const background = state.background;
  /** Stops the run like Esc in OMP's terminal view: the queued messages come back, oldest first. */
  const abort = useCallback(async () => {
    // An abort leaves background jobs running; once only they remain, Stop is meant for them.
    if (background) {
      await request({ type: "prompt", message: "/jobs kill all" });
      return { messages: [], incomplete: false };
    }
    dispatch({ type: "soreno_abort_requested" });
    const answer = await request({ type: "abort_and_restore_queue" });
    // A refusal falls back to a plain abort in the listener.
    // shortcut: before OMP 18.5 the id-less refusal leaves this request pending until the process exits; drop once older OMP is unsupported.
    return answer?.success === true
      ? agentConversationRestoredQueue(answer.data)
      : { messages: [], incomplete: false };
  }, [background, request]);

  const removeQueued = useCallback(
    ({ text, queue }: AgentConversationQueuedMessage) =>
      send({ type: "remove_queued_message", message: text, queue }),
    [send],
  );

  const answer = useCallback(
    (dialog: AgentConversationDialog, reply: AgentConversationDialogAnswer) => {
      dispatch({
        type: "soreno_dialog_answered",
        id: dialog.id,
        receivedAt: Date.now(),
      });
      return send({ type: "extension_ui_response", id: dialog.id, ...reply });
    },
    [send],
  );

  const setModel = useCallback(
    async ({ provider, id }: AgentConversationModel) => {
      const response = await request({
        type: "set_model",
        provider,
        modelId: id,
      });
      if (response?.success === true) await loadModelDetails();
    },
    [loadModelDetails, request],
  );

  const loadModels = useCallback(() => {
    if (models.current) return;
    setModelsLoading(true);
    const loading = request({ type: "get_available_models" }).then((answer) => {
      // A run replaced meanwhile has reset both.
      if (models.current !== loading) return;
      setModelsLoading(false);
      if (answer?.success !== true) models.current = null;
    });
    models.current = loading;
  }, [request]);

  /** `null` leaves the preset for the configured role models. OMP has no RPC command for presets. */
  const setModelPreset = useCallback(
    async (name: string | null) => {
      const response = await request({
        type: "prompt",
        message: name ? `/modelpreset switch ${name}` : "/modelpreset clear",
      });
      if (response?.success === true) await loadModelDetails();
    },
    [loadModelDetails, request],
  );

  const setThinkingLevel = useCallback(
    (level: string) => send({ type: "set_thinking_level", level }),
    [send],
  );

  /** Resolves to whether the new conversation loaded; "cancelled" when OMP declined it. */
  const replaceConversation = useCallback(
    async (record: AgentConversationRecord) => {
      const response = await request(record);
      const data =
        response?.data && typeof response.data === "object"
          ? (response.data as Record<string, unknown>)
          : {};
      if (response?.success !== true) return false;
      if (data.cancelled === true) return "cancelled";
      const [loaded, details] = await Promise.all([
        loadConversation(request, loadMessages),
        loadModelDetails(),
      ]);
      return loaded && details.every((answer) => answer);
    },
    [loadMessages, loadModelDetails, request],
  );

  const newConversation = useCallback(
    () => replaceConversation({ type: "new_session" }),
    [replaceConversation],
  );

  const switchConversation = useCallback(
    (sessionPath: string) =>
      replaceConversation({ type: "switch_session", sessionPath }),
    [replaceConversation],
  );

  const cancelSubagent = useCallback(
    (subagentId: string) => send({ type: "cancel_subagent", subagentId }),
    [send],
  );

  return {
    state,
    loaded,
    turnStarting: startingTurns > 0,
    prompt,
    abort,
    removeQueued,
    answer,
    setModel,
    loadModels,
    modelsLoading,
    setModelPreset,
    setThinkingLevel,
    newConversation,
    switchConversation,
    cancelSubagent,
    askBtw,
    cancelBtw,
    showBtw,
    reportError: fail,
  };
}
