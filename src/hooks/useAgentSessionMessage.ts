import { useEffect, useState } from "react";
import {
  listAgentSessionMessages,
  listenAgentSessionMessages,
} from "../data/agentSessionsApi";
import type { AgentSessionMessage } from "../domain/agentSessions";
import { effectSubscription } from "./effectSubscription";

/**
 * Reads a session's messages once subscribed, then at each change of that session: one subscription
 * and one read per event, whatever the number of messages followed. Returns the effect cleanup.
 */
export function followAgentSessionMessages(
  sessionId: string,
  onMessages: (messages: AgentSessionMessage[]) => void,
) {
  let request = 0;
  const reload = async () => {
    const current = ++request;
    try {
      const messages = await listAgentSessionMessages(sessionId);
      if (!subscription.disposed && current === request) onMessages(messages);
    } catch {
      // The statuses stay at their last known value; the sends themselves succeeded.
    }
  };
  // Read only once subscribed: a delivery emitted before registration would be lost.
  const subscription = effectSubscription(
    listenAgentSessionMessages((changed) => {
      if (changed === sessionId) void reload();
    }),
  );
  void subscription.ready.then(() => {
    if (!subscription.disposed) void reload();
  });
  return subscription.dispose;
}

/** Follows the delivery status of one sent message, starting from the value returned by the send. */
export function useAgentSessionMessage(sent: AgentSessionMessage | null) {
  const [message, setMessage] = useState(sent);
  const [followed, setFollowed] = useState(sent);
  if (followed !== sent) {
    setFollowed(sent);
    setMessage(sent);
  }

  useEffect(() => {
    if (!sent) return;
    return followAgentSessionMessages(sent.sessionId, (messages) => {
      const found = messages.find((candidate) => candidate.id === sent.id);
      if (found) setMessage(found);
    });
  }, [sent]);

  return message;
}
