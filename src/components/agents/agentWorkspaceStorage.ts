import { writeStoredJson } from "../../data/localStoragePreference";
import type { AgentInbox } from "../../domain/agentInbox";
import type { AgentProjectGroup } from "./AgentForms";

export type ServiceView = {
  open: boolean;
  projectId?: string;
  serviceId?: string;
};
type ServiceViews = Record<string, ServiceView>;
type Selection = { projectId: string | null; sessionId: string | null };

export const selectionKey = "soreno.agents.selection.v1";
export const terminalTitlesKey = "soreno.agents.terminal-titles.v1";
export const tabOrderKey = "soreno.agents.tab-order.v1";
export const pinnedTabsKey = "soreno.agents.pinned-tabs.v1";
export const projectOrderKey = "soreno.agents.project-order.v1";
export const projectSectionOrderKey = "soreno.agents.project-section-order.v1";
export const projectGroupsKey = "soreno.agents.project-groups.v1";
export const collapsedProjectsKey = "soreno.agents.collapsed-projects.v1";
export const hideProjectsWithoutAgentsKey =
  "soreno.agents.hide-projects-without-agents.v1";
// v2: the pass that also splits colors repeated between rail neighbors.
const avatarColorsMigratedKey = "soreno.agents.avatar-colors-migrated.v2";
const hiddenRailDetailsKey = "soreno.agents.hidden-rail-details.v1";
const expandedPriorityShelvesKey = "soreno.agents.priority-shelves.v1";
const inboxScopeKey = "soreno.agents.inbox-scope.v1";
export const agentInboxKey = "soreno.agents.inbox.v1";
export const serviceViewsKey = "soreno.agents.service-views.v1";
export const servicesPanelHeightKey = "soreno.agents.services-panel-height.v1";
const kanbanSelectedKey = "soreno.agents.kanban.v1";
export const serviceTrustKey = "soreno.services.trust.v1";

const validStoredId = (id: unknown): id is string =>
  typeof id === "string" &&
  id.length > 0 &&
  id.length <= 256 &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(id);

const uniqueStoredIds = (ids: unknown[]) => [
  ...new Set(ids.slice(0, 1024).filter(validStoredId)),
];

export function readTabOrder(): Record<string, string[]> {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(tabOrderKey) ?? "null",
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 1024)
        .filter(([id, ids]) => validStoredId(id) && Array.isArray(ids))
        .map(([id, ids]) => [id, uniqueStoredIds(ids as unknown[])]),
    );
  } catch {
    return {};
  }
}

function readStoredIds(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return Array.isArray(value) ? uniqueStoredIds(value) : [];
  } catch {
    return [];
  }
}

export const readProjectOrder = () => readStoredIds(projectOrderKey);
export const readProjectSectionOrder = () =>
  readStoredIds(projectSectionOrderKey);

export function readLegacyProjectGroups(): AgentProjectGroup[] | null {
  try {
    const stored = localStorage.getItem(projectGroupsKey);
    if (stored === null) return null;
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value)) return [];
    const ids = new Set<string>();
    const assigned = new Set<string>();
    return value.slice(0, 256).flatMap((entry) => {
      if (
        !entry ||
        typeof entry !== "object" ||
        !("id" in entry) ||
        !("name" in entry) ||
        !("projectIds" in entry) ||
        !validStoredId(entry.id) ||
        ids.has(entry.id) ||
        typeof entry.name !== "string" ||
        !entry.name.trim() ||
        entry.name.length > 100 ||
        !Array.isArray(entry.projectIds)
      )
        return [];
      ids.add(entry.id);
      const projectIds = uniqueStoredIds(entry.projectIds).filter((id) => {
        if (assigned.has(id)) return false;
        assigned.add(id);
        return true;
      });
      return [
        {
          id: entry.id,
          name: entry.name.trim(),
          projectIds,
          groupProjectId: null,
          collapsed: "collapsed" in entry && entry.collapsed === true,
        },
      ];
    });
  } catch {
    return [];
  }
}

export const readCollapsedProjects = () =>
  new Set(readStoredIds(collapsedProjectsKey));

export const readPinnedTabs = () => new Set(readStoredIds(pinnedTabsKey));

function readStoredFlag(key: string): boolean {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "false") === true;
  } catch {
    return false;
  }
}

export const readHideProjectsWithoutAgents = () =>
  readStoredFlag(hideProjectsWithoutAgentsKey);

export const writeHideProjectsWithoutAgents = (value: boolean) =>
  writeStoredJson(hideProjectsWithoutAgentsKey, value);

export const readAvatarColorsMigrated = () =>
  readStoredFlag(avatarColorsMigratedKey);

export const writeAvatarColorsMigrated = () =>
  writeStoredJson(avatarColorsMigratedKey, true);

const inboxDateKeys = [
  "settledAt",
  "unsettledAt",
  "snoozedAt",
  "snoozedUntil",
  "turnStartedAt",
  "turnEndedAt",
  "wokeAt",
] as const;
const validStoredDate = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 64 &&
  Number.isFinite(Date.parse(value));

export function readAgentInbox(now = new Date()): AgentInbox {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(agentInboxKey) ?? "null",
    );
    const { since, records } = (value ?? {}) as Partial<
      Record<keyof AgentInbox, unknown>
    >;
    if (
      validStoredDate(since) &&
      records &&
      typeof records === "object" &&
      !Array.isArray(records)
    )
      return {
        since,
        records: Object.fromEntries(
          Object.entries(records)
            .slice(0, 1024)
            .filter(
              ([id, record]) =>
                validStoredId(id) && !!record && typeof record === "object",
            )
            .map(([id, record]) => {
              const stored = record as Record<string, unknown>;
              return [
                id,
                {
                  ...Object.fromEntries(
                    inboxDateKeys.flatMap((key) =>
                      validStoredDate(stored[key]) ? [[key, stored[key]]] : [],
                    ),
                  ),
                  ...(stored.autoSettle === "never" ||
                  stored.autoSettle === "on"
                    ? { autoSettle: stored.autoSettle }
                    : {}),
                },
              ];
            }),
        ),
      };
  } catch {
    /* A damaged value starts tracking anew. */
  }
  return { since: now.toISOString(), records: {} };
}

export const readHiddenRailDetails = () =>
  new Set(readStoredIds(hiddenRailDetailsKey));

export const writeHiddenRailDetails = (value: ReadonlySet<string>) =>
  writeStoredJson(hiddenRailDetailsKey, [...value]);

// Projects start open: the shelf replaced the Projects view.
export function readExpandedPriorityShelves() {
  try {
    if (localStorage.getItem(expandedPriorityShelvesKey) === null)
      return new Set(["projects"]);
  } catch {
    return new Set(["projects"]);
  }
  return new Set(readStoredIds(expandedPriorityShelvesKey));
}

export const writeExpandedPriorityShelves = (value: ReadonlySet<string>) =>
  writeStoredJson(expandedPriorityShelvesKey, [...value]);

export function readInboxScope(): string | null {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(inboxScopeKey) ?? "null",
    );
    return validStoredId(value) ? value : null;
  } catch {
    return null;
  }
}

export const writeInboxScope = (value: string | null) =>
  writeStoredJson(inboxScopeKey, value);

export const readKanbanSelected = () => readStoredFlag(kanbanSelectedKey);

export const writeKanbanSelected = (value: boolean) =>
  writeStoredJson(kanbanSelectedKey, value);

export function readServiceViews(): ServiceViews {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(serviceViewsKey) ?? "null",
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 1024)
        .filter(
          ([scope, view]) =>
            validStoredId(scope) &&
            !!view &&
            typeof view === "object" &&
            !Array.isArray(view),
        )
        .map(([scope, view]) => {
          const stored = view as Partial<ServiceView>;
          return [
            scope,
            {
              open: stored.open === true,
              ...(validStoredId(stored.projectId)
                ? { projectId: stored.projectId }
                : {}),
              ...(validStoredId(stored.serviceId)
                ? { serviceId: stored.serviceId }
                : {}),
            },
          ];
        }),
    );
  } catch {
    return {};
  }
}

export function readServicesPanelHeight(): number | null {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(servicesPanelHeightKey) ?? "null",
    );
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function readServiceTrust(): Set<string> {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(serviceTrustKey) ?? "null",
    );
    return new Set(
      Array.isArray(value)
        ? value.slice(0, 1024).filter((entry) => typeof entry === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

export function readSelection(): Selection {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(selectionKey) ?? "null",
    );
    if (
      value &&
      typeof value === "object" &&
      "projectId" in value &&
      "sessionId" in value
    ) {
      return {
        projectId: typeof value.projectId === "string" ? value.projectId : null,
        sessionId: typeof value.sessionId === "string" ? value.sessionId : null,
      };
    }
  } catch {
    /* Selection persistence is optional. */
  }
  return { projectId: null, sessionId: null };
}

export function readTerminalTitles(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(terminalTitlesKey) ?? "null",
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const titles: Record<string, string> = {};
    let count = 0;
    for (const [id, title] of Object.entries(value)) {
      if (count >= 1024) break;
      if (
        validStoredId(id) &&
        typeof title === "string" &&
        title.length <= 512
      ) {
        titles[id] = title;
        count++;
      }
    }
    return titles;
  } catch {
    return {};
  }
}
