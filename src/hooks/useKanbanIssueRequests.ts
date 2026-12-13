import { useEffect, useRef } from "react";
import { listenKanbanIssueRequests } from "../data/kanbanApi";
import type {
  KanbanIssueRequestEvent,
  KanbanIssueSelection,
} from "../domain/kanban";
import { useI18n } from "../i18n";
import { notifyInfo } from "../notifications";
import { effectSubscription } from "./effectSubscription";

/** Subscribes for the owner's lifetime; the latest `onRequest` is always called. */
export function useKanbanIssueRequests(
  onRequest: (event: KanbanIssueRequestEvent) => void,
) {
  const onRequestRef = useRef(onRequest);
  onRequestRef.current = onRequest;

  useEffect(() => {
    // Tauri registers the handler before the promise settles, so a disposed subscription can still fire.
    const subscription = effectSubscription(
      listenKanbanIssueRequests((event) => {
        if (!subscription.disposed) onRequestRef.current(event);
      }),
    );
    return subscription.dispose;
  }, []);
}

/** Announces every Kanban issue an agent created or edited, whichever view is open; "Open" calls the latest `onOpenIssue`. */
export function useKanbanIssueRequestNotifications(
  onOpenIssue: (issue: KanbanIssueSelection) => void,
) {
  const { t } = useI18n();
  const onOpenIssueRef = useRef(onOpenIssue);
  onOpenIssueRef.current = onOpenIssue;

  useKanbanIssueRequests(({ issue, sessionName, title, updated }) => {
    notifyInfo(
      t(
        updated ? "kanban.issueRequest.updated" : "kanban.issueRequest.created",
        { identifier: issue.identifier, session: sessionName, title },
      ),
      {
        action: {
          label: t("kanban.issueRequest.open"),
          onAction: () => onOpenIssueRef.current(issue),
        },
      },
    );
  });
}
