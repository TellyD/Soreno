// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  runtime,
  container,
  root,
  sidebarContainer,
  gitPanelContainer,
  data,
  session,
  setStatus,
  render,
  requestSession,
  button,
  click,
  dialog,
  action,
  newAgent,
  projectNames,
  linkedWorktreeGroups,
  setSidebarContainer,
  addGitPanelContainer,
  rememberSelection,
  type WorkspaceData,
  notificationMessages,
  retryFromNotification,
  tabNames,
} from "./AgentWorkspaceTestHarness";
import { localTestProject as project } from "./testProject";
import * as api from "../../data/agentSessionsApi";
import * as attentionApi from "../../data/agentAttentionApi";
import { mediumDateTimeFormat } from "../../domain/dateTime";
import { getNotifications } from "../../notifications";
import { deferred } from "../../testing/deferred";
import { agentInboxKey, pinnedTabsKey } from "./agentWorkspaceStorage";

/** Renders the workspace and returns the listener receiving the sessions agents request. */
async function renderForSessionRequests() {
  let emit!: Parameters<typeof api.listenAgentSessionCreateRequests>[0];
  vi.mocked(api.listenAgentSessionCreateRequests).mockImplementation(
    async (listener) => {
      emit = listener;
      return () => {};
    },
  );
  await render();
  return emit;
}
/** Allows the shown request once its button accepts clicks. */
async function allowSessionRequest() {
  await vi.waitFor(
    () => expect(button("Autoriser", dialog()).disabled).toBe(false),
    { timeout: 2000 },
  );
  await click("Autoriser", dialog());
}

it("creates a session an agent requests only once the user allows it", async () => {
  const emit = await renderForSessionRequests();
  const tab = () =>
    container.querySelector('[aria-current="page"]')?.textContent;
  const selected = tab();
  const request = {
    sessionId: "s1",
    sessionName: "Pi notes",
    projectId: "p1",
    projectName: "Soreno",
    executable: "omp" as const,
    prompt: "Fix the \u202elogin",
  };
  const focused = button("Pi notes", container);
  focused.focus();
  expect(document.activeElement).toBe(focused);
  await act(async () => {
    emit(request);
    emit({ ...request, executable: "claude", prompt: null });
    emit({ ...request, prompt: "Third" });
    emit({ ...request, sessionId: "s2", prompt: "From another agent" });
  });
  expect(dialog().textContent).toContain("Fix the \\u{202E}login");
  expect(dialog().textContent).toContain("« Pi notes » du projet Soreno");
  expect(dialog().textContent).toContain("Local · /projects/soreno");
  expect(document.activeElement).toBe(
    [...dialog().querySelectorAll("button")].find(
      (item) => item.textContent === "Refuser",
    ),
  );
  expect(api.saveAgentSession).not.toHaveBeenCalled();

  await allowSessionRequest();
  await vi.waitFor(() => expect(dialog().textContent).not.toContain("Fix the"));
  // A click meant for the previous request does not allow the next one.
  expect(button("Autoriser", dialog()).disabled).toBe(true);
  const saved = vi.mocked(api.saveAgentSession).mock.calls[0][0];
  expect(saved).toMatchObject({
    projectId: "p1",
    executable: "omp",
    name: "OMP",
  });
  expect(vi.mocked(api.startAgentSession).mock.calls).toContainEqual([
    saved.id,
    undefined,
    undefined,
    request.prompt,
    undefined,
  ]);
  expect(tab()).toBe(selected);

  // A failed launch is reported and leaves no session, then the next request shows.
  vi.mocked(api.startAgentSession).mockRejectedValueOnce(new Error("full"));
  await allowSessionRequest();
  await vi.waitFor(() => expect(dialog().textContent).toContain("Third"));
  expect(api.deleteAgentSession).toHaveBeenCalledExactlyOnceWith(
    vi.mocked(api.saveAgentSession).mock.calls[1][0].id,
  );
  expect(notificationMessages()).toHaveLength(1);

  await act(async () => emit({ ...request, prompt: "Fourth" }));
  await click("Refuser", dialog().querySelector("footer")!);
  // Refusing discards that session's other requests, not another session's.
  expect(dialog().textContent).toContain("From another agent");
  await click("Refuser", dialog().querySelector("footer")!);
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(focused);
  expect(api.saveAgentSession).toHaveBeenCalledTimes(2);
});

it("opens an allowed agent's next five sessions unasked, then asks again", async () => {
  const emit = await renderForSessionRequests();
  const request = {
    sessionId: "s1",
    sessionName: "Pi notes",
    projectId: "p1",
    projectName: "Soreno",
    executable: "omp" as const,
    prompt: "First",
  };
  const saves = () => vi.mocked(api.saveAgentSession).mock.calls.length;
  await act(async () =>
    runtime.titles.get("s1")!("π - Tri des \u202etâches - soreno"),
  );
  await act(async () => emit(request));
  expect(dialog().textContent).toContain(
    "« Tri des \\u{202E}tâches » du projet Soreno",
  );
  await act(async () =>
    dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await allowSessionRequest();
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(saves()).toBe(1);
  expect(notificationMessages()).toEqual([]);

  // The second unasked launch fails: the first one's notification is the one evicted past four.
  vi.mocked(api.startAgentSession)
    .mockImplementationOnce(async (id) => setStatus(id, "running"))
    .mockRejectedValueOnce(new Error("full"));
  // Another agent is still asked about, and its dialog stays put meanwhile.
  await act(async () => {
    for (let index = 0; index < 7; index++)
      emit({ ...request, prompt: `Unasked ${index}` });
    emit({ ...request, sessionId: "s2", prompt: "From another agent" });
  });
  expect(dialog().textContent).toContain("From another agent");
  await vi.waitFor(() => expect(saves()).toBe(6));
  await act(async () => {});
  expect(dialog().textContent).toContain("From another agent");
  expect(notificationMessages()).toContain(
    "« Tri des \\u{202E}tâches » a ouvert une session OMP dans Soreno.",
  );
  expect(
    getNotifications().filter((item) => item.tone === "error"),
  ).toHaveLength(1);

  // The limit is reached, the failure included: the two left are asked about, with the box unticked.
  await click("Refuser", dialog().querySelector("footer")!);
  expect(dialog().textContent).toContain("Unasked 5");
  expect(
    dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
  ).toBe(false);
  await click("Refuser", dialog().querySelector("footer")!);
  expect(dialog()).toBeNull();
  expect(saves()).toBe(6);
});

/** Each session section's name, with its count for a shelf, and its listed sessions. */
function prioritySections() {
  return [
    ...container.querySelectorAll(
      ".agent-rail section:not(.agent-priority-projects)",
    ),
  ].map((section) => {
    const count = section.querySelector(
      ".agent-priority-shelf-count",
    )?.textContent;
    return [
      [section.getAttribute("aria-label"), count].filter(Boolean).join(" · "),
      [...section.querySelectorAll(".agent-priority-name")].map(
        (item) => item.textContent,
      ),
    ];
  });
}
async function toggleShelf(label: string) {
  const toggle = container.querySelector<HTMLButtonElement>(
    `.agent-rail section[aria-label="${label}"] [aria-expanded]`,
  );
  if (!toggle) throw new Error(`Missing shelf: ${label}`);
  await act(async () => toggle.click());
}

async function chooseViewOption(label: string) {
  if (!document.querySelector('[role="menu"]'))
    await click("Options d’affichage");
  await click(label, document.querySelector<HTMLElement>('[role="menu"]')!);
}
/** A session's inbox card button, or null once it is gone. */
function prioritySession(id: string) {
  return container.querySelector<HTMLButtonElement>(
    `[data-session-id="${id}"] .agent-priority-session`,
  );
}
/** A session tab's accessible label, which names its activity state, then its visible status dot's classes. */
function tabState(name: string) {
  const tab = button(name);
  return `${tab.getAttribute("aria-label")} ${tab.querySelector(".agent-status-dot")?.className}`;
}
/** The first inbox card's context line, and the Git branch it shows. */
function cardContext() {
  return container.querySelector(".agent-priority-context")?.textContent;
}
function cardBranch() {
  return container.querySelector(".agent-priority-branch")?.textContent;
}

it("filters projects without agents and keeps the filter visible across reloads", async () => {
  data.projects.push({
    ...project,
    id: "p2",
    name: "Sans agent",
    path: "/projects/empty",
  });
  await render();
  const onlyWithAgents = "Uniquement les projets avec agents";

  expect(projectNames()).toEqual(["Soreno", "Sans agent"]);
  expect(button(onlyWithAgents).getAttribute("aria-pressed")).toBe("false");
  await click(onlyWithAgents);
  expect(projectNames()).toEqual(["Soreno"]);
  await toggleShelf("Projets");
  expect(
    container.querySelector(`button[aria-label="${onlyWithAgents}"]`),
  ).toBeNull();
  expect(container.querySelector(".agent-rail-filter-notice")).toBeNull();
  await toggleShelf("Projets");
  expect(button(onlyWithAgents).getAttribute("aria-pressed")).toBe("true");
  expect(
    container.querySelector(".agent-rail-filter-notice span")?.textContent,
  ).toBe("1 projet masqué");
  expect(cardContext()).toContain("Local");
  await chooseViewOption("Hôte");
  expect(cardContext() ?? "").not.toContain("Local");

  await act(async () => root.render(null));
  await render();
  expect(projectNames()).toEqual(["Soreno"]);
  expect(cardContext() ?? "").not.toContain("Local");
  expect(button(onlyWithAgents).getAttribute("aria-pressed")).toBe("true");
  await click(onlyWithAgents);
  expect(projectNames()).toEqual(["Soreno", "Sans agent"]);
  expect(container.querySelector(".agent-rail-filter-notice")).toBeNull();

  await click(onlyWithAgents);
  await click("Tout afficher");
  expect(button(onlyWithAgents).getAttribute("aria-pressed")).toBe("false");
  expect(projectNames()).toEqual(["Soreno", "Sans agent"]);
  expect(container.querySelector(".agent-rail-filter-notice")).toBeNull();
});

it("groups sessions by status, brings a session on top of Active when its turn starts and remembers both", async () => {
  vi.useFakeTimers();
  data.sessions.push({ ...session, id: "s3", name: "Stopped" });
  data.statuses.push({ sessionId: "s3", state: "exited", exitCode: 0 });
  await render();
  const poll = () => act(async () => vi.advanceTimersByTimeAsync(1000));

  expect(prioritySections()).toEqual([
    ["Actives", ["Pi notes", "Codex tests", "Stopped"]],
    ["Terminées · 0", []],
  ]);

  data.statuses[1] = { ...data.statuses[1], state: "running", working: true };
  await poll();
  await poll();
  expect(prioritySections()).toEqual([
    ["Actives", ["Codex tests", "Pi notes", "Stopped"]],
    ["Terminées · 0", []],
  ]);
  // With its duration, the spinner stands for the word.
  expect(container.querySelector('[data-pill="working"]')?.textContent).toMatch(
    /^\d+ s$/,
  );
  // An unknown activity for a poll keeps the working row in place.
  data.statuses[1] = { ...data.statuses[1], working: null };
  await poll();
  expect(prioritySections()[0]).toEqual([
    "Actives",
    ["Codex tests", "Pi notes", "Stopped"],
  ]);
  data.statuses[1] = { ...data.statuses[1], working: false };
  await poll();
  expect(container.querySelector("[data-pill]")?.textContent).toBe("Terminé");
  expect(prioritySections()).toEqual([
    ["Actives", ["Codex tests", "Pi notes", "Stopped"]],
    ["Terminées · 0", []],
  ]);

  await act(async () => root.render(null));
  await render();
  expect(prioritySections()[0]).toEqual([
    "Actives",
    ["Codex tests", "Pi notes", "Stopped"],
  ]);
});

it("opens a project from the Projects shelf and limits the inbox to another one until shown all", async () => {
  data.projects.push({
    ...project,
    id: "p2",
    name: "Sans agent",
    path: "/projects/empty",
  });
  data.sessions.push({
    ...session,
    id: "s3",
    projectId: "p2",
    name: "Ailleurs",
  });
  data.statuses.push({ sessionId: "s3", state: "idle", exitCode: null });
  await render();
  const active = () =>
    prioritySections().find(([name]) => name === "Actives")?.[1] ?? [];
  const shelfRow = (name: string) =>
    button(
      name,
      container.querySelector<HTMLElement>(".agent-priority-projects")!,
    );

  await act(async () => shelfRow("Sans agent").click());
  expect(shelfRow("Sans agent").getAttribute("aria-current")).toBe("page");

  await click("Plus d’actions · Soreno");
  await click("Limiter la boîte à Soreno");
  expect(active()).not.toContain("Ailleurs");
  expect(active()).toEqual(expect.arrayContaining(["Pi notes", "Codex tests"]));

  await act(async () => root.render(null));
  await render();
  expect(active()).not.toContain("Ailleurs");
  await click("Tout afficher");
  expect(active()).toContain("Ailleurs");
});

it("settles a dragged range, undoes it with mod+z and keeps a settled session after a restart", async () => {
  vi.useFakeTimers();
  data.sessions.push({ ...session, id: "s3", name: "Stopped" });
  data.statuses.push({ sessionId: "s3", state: "exited", exitCode: 0 });
  await render();
  const poll = () => act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => prioritySession("s1")!.click());
  // jsdom has no layout: the pointer lands on whichever row the test names.
  let pointed = "";
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => button(`Terminer · ${pointed}`).closest("[data-session-id]"),
  });
  onTestFinished(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
  });
  const pressAndDrag = (from: string, to: string) =>
    act(async () => {
      const settle = button(`Terminer · ${from}`);
      pointed = to;
      settle.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      settle.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
    });
  const release = (from: string) =>
    act(async () => {
      button(`Terminer · ${from}`).dispatchEvent(
        new MouseEvent("pointerup", { bubbles: true }),
      );
    });
  const undoLast = () =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });

  // A keyboard click acts on its row alone.
  await act(async () => {
    const settleStopped = button("Terminer · Stopped");
    settleStopped.focus();
    settleStopped.click();
  });
  expect(prioritySections()).toEqual([
    ["Actives", ["Pi notes", "Codex tests"]],
    ["Terminées · 1", []],
  ]);
  await undoLast();

  await pressAndDrag("Pi notes", "Codex tests");
  await release("Pi notes");
  // Settling the open session hands the selection to the next shown tab.
  expect(prioritySections()).toEqual([
    ["Actives", ["Stopped"]],
    ["Terminées · 2", []],
  ]);
  expect(tabNames()).toEqual(["Stopped"]);
  expect(notificationMessages()).toContain("2 sessions terminées");

  // A collapsed shelf still lists the open session.
  await toggleShelf("Terminées");
  await act(async () => prioritySession("s1")!.click());
  await toggleShelf("Terminées");
  expect(prioritySections()[1]).toEqual(["Terminées · 2", ["Pi notes"]]);

  // A text field in the rail keeps its own undo.
  const field = document.createElement("input");
  container.querySelector(".agent-rail")!.append(field);
  field.focus();
  const textUndo = new KeyboardEvent("keydown", {
    key: "z",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => field.dispatchEvent(textUndo));
  expect(textUndo.defaultPrevented).toBe(false);
  expect(prioritySections()[1]).toEqual(["Terminées · 2", ["Pi notes"]]);
  field.remove();

  // A turn ending before the undo still brings its session back on top.
  data.statuses[1] = { ...data.statuses[1], state: "running", working: true };
  await poll();
  await poll();
  data.statuses[1] = { ...data.statuses[1], working: false };
  await poll();
  await undoLast();
  await poll();
  await poll();
  await poll();
  expect(prioritySections()).toEqual([
    ["Actives", ["Codex tests", "Pi notes", "Stopped"]],
    ["Terminées · 0", []],
  ]);
  expect(notificationMessages()).not.toContain("2 sessions terminées");

  await click("Terminer · Codex tests");
  await toggleShelf("Terminées");
  await act(async () => root.render(null));
  await render();
  expect(prioritySections()).toEqual([
    ["Actives", ["Pi notes", "Stopped"]],
    ["Terminées · 1", ["Codex tests"]],
  ]);
  await click("Rouvrir · Codex tests");
  expect(prioritySections()).toEqual([
    ["Actives", ["Codex tests", "Pi notes", "Stopped"]],
    ["Terminées · 0", []],
  ]);
});

it("marks a session woken from its snooze until it is opened or dismissed", async () => {
  const expired = {
    snoozedAt: "2026-01-01T00:00:00.000Z",
    snoozedUntil: "2026-01-01T01:00:00.000Z",
  };
  localStorage.setItem(
    agentInboxKey,
    JSON.stringify({
      since: new Date().toISOString(),
      records: { s1: expired, s2: expired },
    }),
  );
  await render();
  const woken = () =>
    [...container.querySelectorAll('[data-pill="woke"]')].map((pill) =>
      pill.closest("[data-session-id]")?.getAttribute("data-session-id"),
    );
  expect(woken()).toEqual(["s1", "s2"]);

  await act(async () => prioritySession("s1")!.click());
  expect(woken()).toEqual(["s2"]);
  await click("Effacer « Réveillée »");
  expect(woken()).toEqual([]);
});

it("counts down from settlement, not activity, and reflects changes in retention and protection", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-10T12:00:00Z"));
  runtime.settings.settledSessionRetentionDays = 3;
  data.sessions.push({ ...session, id: "s3", name: "Stopped" });
  data.statuses.push({ sessionId: "s3", state: "idle", exitCode: null });
  localStorage.setItem(
    agentInboxKey,
    JSON.stringify({
      // Under a week ago, so the inactivity rule settles nothing on load.
      since: "2026-03-06T00:00:00Z",
      records: { s2: { settledAt: "2026-03-07T19:30:00Z" } },
    }),
  );
  await render();
  await toggleShelf("Terminées");
  const row = () => prioritySession("s2")!.closest("li")!.textContent;
  expect(row()).toContain("8 h");
  const description = () =>
    prioritySession("s2")!.getAttribute("aria-description");
  const dates = mediumDateTimeFormat("fr-FR");
  const deadline = dates.format(Date.parse("2026-03-10T19:30:00Z"));
  expect(description()).toContain(
    dates.format(Date.parse("2026-03-07T19:30:00Z")),
  );
  expect(description()).toContain(deadline);
  // The focused button shows the same dates and reason in its tooltip.
  const tooltip = async () => {
    await act(async () => {
      prioritySession("s2")!.blur();
      prioritySession("s2")!.focus();
    });
    return document.body.querySelector('[role="tooltip"]')?.textContent ?? "";
  };
  const shown = await tooltip();
  expect(shown).toContain(dates.format(Date.parse("2026-03-07T19:30:00Z")));
  expect(shown).toContain(deadline);
  expect(shown).toContain(description()!);

  // Settled between two clock ticks, a session counts down from that very instant.
  vi.setSystemTime(new Date("2026-03-10T12:00:20Z"));
  await click("Terminer · Stopped");
  expect(prioritySession("s3")!.closest("li")!.textContent).toContain("3 j");
  expect(prioritySession("s3")!.getAttribute("aria-description")).toContain(
    dates.format(Date.parse("2026-03-13T12:00:20Z")),
  );

  runtime.settings.settledSessionRetentionDays = 0;
  await render();
  expect(row()).toContain("∞");
  const disabled = description();
  expect(disabled).not.toContain(deadline);
  const disabledShown = await tooltip();
  expect(disabledShown).not.toContain(deadline);
  expect(disabledShown).toContain(disabled!);
  runtime.settings.settledSessionRetentionDays = 3;
  await act(async () => prioritySession("s2")!.click());
  expect(row()).toContain("∞");
  expect(description()).not.toContain(deadline);
  expect(description()).not.toBe(disabled);
});

it("deletes sessions settled past the retention, sparing favorites and busy ones, past a failure", async () => {
  runtime.settings.settledSessionRetentionDays = 14;
  runtime.settingsLoaded = false;
  data.sessions[1] = { ...data.sessions[1], favorite: true };
  data.sessions.push(
    { ...session, id: "s4", name: "Busy" },
    { ...session, id: "s5", name: "Unreachable" },
    { ...session, id: "s3", name: "Stopped" },
  );
  data.statuses.push(
    { sessionId: "s4", state: "exited", exitCode: 0 },
    { sessionId: "s5", state: "exited", exitCode: 0 },
    { sessionId: "s3", state: "exited", exitCode: 0 },
  );
  const settledAt = new Date(Date.now() - 15 * 86_400_000).toISOString();
  localStorage.setItem(
    agentInboxKey,
    JSON.stringify({
      since: new Date().toISOString(),
      records: Object.fromEntries(
        ["s2", "s3", "s4", "s5"].map((id) => [id, { settledAt }]),
      ),
    }),
  );
  // Unloaded settings hold the defaults, not the user's retention.
  await render();
  await act(async () => {});
  expect(api.listAgentStatuses).not.toHaveBeenCalled();
  await act(async () => root.render(null));

  runtime.settingsLoaded = true;
  // s4 started a turn since the last poll; deleting s5 fails.
  vi.mocked(api.listAgentStatuses).mockImplementation(async () =>
    data.statuses.map((status) =>
      status.sessionId === "s4"
        ? { ...status, state: "running", exitCode: null, working: true }
        : status,
    ),
  );
  const deleteSession = vi.mocked(api.deleteAgentSession);
  const deleteAvailable = deleteSession.getMockImplementation()!;
  deleteSession.mockImplementation(async (id) => {
    if (id === "s5") throw new Error("unreachable");
    await deleteAvailable(id);
  });
  await render();
  await act(async () =>
    vi.waitFor(() => expect(deleteSession).toHaveBeenCalledWith("s3")),
  );
  expect(deleteSession.mock.calls).toEqual([["s5"], ["s3"]]);
  expect(api.stopAgentSession).not.toHaveBeenCalled();
  expect(getNotifications()).toMatchObject([{ tone: "error" }]);
});

it("snoozes a pinned session from its row button, hiding its tab until it wakes", async () => {
  localStorage.setItem(pinnedTabsKey, JSON.stringify(["s2"]));
  await render();
  // A pinned tab shows no name: read the one its label starts with.
  const tabLabel = (tab: Element | null) =>
    tab?.getAttribute("aria-label")?.split(" · ")[0];
  const tabs = () =>
    [...container.querySelectorAll(".agent-session-tab")].map(tabLabel);
  const selectedTab = () =>
    tabLabel(
      container.querySelector('.agent-session-tab[aria-current="page"]'),
    );
  expect(tabs()).toEqual(["Codex tests", "Pi notes"]);
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>(".agent-session-tab")]
      .find((tab) => tabLabel(tab) === "Codex tests")!
      .click(),
  );
  expect(selectedTab()).toBe("Codex tests");
  await click("Mettre en pause · Codex tests");
  await click("Dans 1 heure", document.querySelector('[role="menu"]')!);
  await toggleShelf("En pause");
  expect(prioritySections()[1]).toEqual(["En pause · 1", ["Codex tests"]]);
  // The selected tab hides too, pinned or not, handing the selection to its neighbor.
  expect(tabs()).toEqual(["Pi notes"]);
  expect(selectedTab()).toBe("Pi notes");

  // Settling the snoozed session once reopened hands off again, and mod+z from the rail undoes it.
  await act(async () => prioritySession("s2")!.click());
  expect(selectedTab()).toBe("Codex tests");
  // Opening it keeps it snoozed.
  expect(button("Réveiller · Codex tests")).not.toBeNull();
  await act(async () => {
    const row = prioritySession("s2")!;
    row.focus();
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });
  await click(
    "Terminer",
    document.querySelector<HTMLElement>('[role="menu"]')!,
  );
  expect(tabs()).toEqual(["Pi notes"]);
  expect(selectedTab()).toBe("Pi notes");
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
  });
  expect(prioritySections()[1]).toEqual(["En pause · 1", ["Codex tests"]]);

  await click("Réveiller · Codex tests");
  expect(prioritySections().flatMap(([, names]) => names)).toContain(
    "Codex tests",
  );
  expect(tabs()).toEqual(["Codex tests", "Pi notes"]);

  // Cancelling a custom snooze returns focus to the row, not a stale target.
  await click("Mettre en pause · Codex tests");
  await click("Personnalisé…", document.querySelector('[role="menu"]')!);
  await click("Annuler", dialog());
  expect(document.activeElement).toBe(prioritySession("s2"));
});

it("shows priority cards newest first with their project on top and the group overview context", async () => {
  data.projects.push(
    { ...project, id: "p2", name: "Member", path: "/projects/member" },
    {
      ...project,
      id: "group-g1",
      name: "Suite",
      path: "/home/dev/.soreno/groups/g1",
    },
  );
  data.groups = [
    {
      id: "g1",
      name: "Suite",
      projectIds: ["p2", "gone"],
      groupProjectId: "group-g1",
    },
  ];
  data.sessions.push({
    ...session,
    id: "s3",
    projectId: "group-g1",
    name: "Group agent",
    createdAt: "2026-01-02T00:00:00Z",
  });
  data.statuses.push({ sessionId: "s3", state: "running", exitCode: null });
  await render();

  expect(prioritySections()[0]).toEqual([
    "Actives",
    ["Group agent", "Pi notes", "Codex tests"],
  ]);
  const projectName = () =>
    container.querySelector(".agent-priority-project")?.textContent;
  expect(projectName()).toBe("Suite");
  expect(cardContext()).toBe("Local · Vue d’ensemble");

  // A drag whose source unmounts gets no dragend: the next mouse move ends it.
  const dragStart = new Event("dragstart", { bubbles: true });
  Object.defineProperty(dragStart, "dataTransfer", {
    value: { setData() {}, setDragImage() {}, types: [] },
  });
  await act(async () => {
    prioritySession("s3")!.dispatchEvent(dragStart);
    await new Promise((resolve) => setTimeout(resolve));
  });
  expect(container.querySelector("[data-dragging]")).not.toBeNull();
  await act(async () => {
    window.dispatchEvent(new MouseEvent("mousemove"));
  });
  expect(container.querySelector("[data-dragging]")).toBeNull();

  await chooseViewOption("Projet");
  expect(prioritySession("s3")?.textContent).not.toContain("Suite");
  await chooseViewOption("Résumé des groupes");
  expect(cardContext()).toBe("Local");
  await chooseViewOption("Hôte");
  expect(
    container.querySelector('[data-session-id="s3"] .agent-priority-context'),
  ).toBeNull();
});

it("names a worktree session's card after its repository", async () => {
  const worktree = {
    ...project,
    id: "p2",
    name: "feat/topic",
    path: "/worktrees/topic",
  };
  data.projects.push(worktree);
  data.sessions.push({ ...session, id: "s3", projectId: "p2", name: "Wt" });
  data.statuses.push({ sessionId: "s3", state: "running", exitCode: null });
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups(worktree.path, "feat/topic"),
    complete: true,
    missingProjectIds: [],
  });
  await render();

  const card = () => container.querySelector('[data-session-id="s3"]')!;
  await vi.waitFor(() =>
    expect(card().querySelector(".agent-priority-project")?.textContent).toBe(
      project.name,
    ),
  );
});

it("shows live work in tabs and the sidebar, including hidden sessions, without confusing it with process lifetime", async () => {
  vi.useFakeTimers();
  await render();
  const row = button("Pi notes");
  const tab = () => row.getAttribute("aria-label");
  // Its inbox card may re-render between polls.
  const card = () => prioritySession("s1")!.textContent;
  expect(tab()).toContain("Active");
  expect(card()).toContain("Active");

  await render(true);
  data.statuses[0].working = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tab()).toContain("Agent en cours…");
  expect(card()).toContain("En cours");
  expect(row.getAttribute("aria-busy")).toBe("true");
  expect(button("Codex tests").hasAttribute("aria-busy")).toBe(false);

  data.statuses[0].working = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tab()).toContain("non lu");
  expect(card()).toContain("Terminé");
  expect(row.querySelector(".agent-status-dot.is-unread")).not.toBeNull();
  expect(
    container.querySelector(
      `[data-session-id="s1"] .agent-status-dot.is-unread`,
    ),
  ).not.toBeNull();
  expect(row.hasAttribute("aria-busy")).toBe(false);
  await render(false);
  await click("Pi notes");
  expect(tab()).toContain("Active");

  // A final busy snapshot must not keep spinning after a process exit.
  data.statuses[0].working = true;
  setStatus("s1", "exited");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tab()).toContain("Arrêtée");
  expect(row.hasAttribute("aria-busy")).toBe(false);
  await render(false);
  vi.mocked(api.startAgentSession).mockImplementationOnce(async (id) => {
    setStatus(id, "running");
    data.statuses[0].working = null;
  });
  await click("Pi notes");
  expect(tab()).toContain("Active");
  expect(row.hasAttribute("aria-busy")).toBe(false);
});

it("keeps an agent that finished out of view unread until its terminal is shown", async () => {
  vi.useFakeTimers();
  await render();
  await click("Pi notes");
  setStatus("s2", "running");
  data.statuses[0].working = true;
  data.statuses[1].working = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  data.statuses[0].working = false;
  data.statuses[1].working = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));

  expect(tabState("Pi notes")).toContain("Active");
  expect(tabState("Codex tests")).toMatch(/non lu.* is-unread$/);
  expect(prioritySession("s2")!.textContent).toContain("Terminé");
  expect(
    container.querySelector(
      `[data-session-id="s2"] .agent-status-dot.is-unread`,
    ),
  ).not.toBeNull();

  // A new run supersedes the unread mark until it finishes again.
  data.statuses[1].working = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tabState("Codex tests")).toContain("Agent en cours…");
  data.statuses[1].working = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tabState("Codex tests")).toMatch(/non lu.* is-unread$/);

  await click("Codex tests");
  expect(tabState("Codex tests")).toContain("Active");
  await click("Pi notes");
  expect(tabState("Codex tests")).toContain("Active");
});

it("does not mark an out-of-view agent unread while its activity is unknown", async () => {
  vi.useFakeTimers();
  await render();
  await click("Pi notes");
  setStatus("s2", "running");
  data.statuses[1].working = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  data.statuses[1].working = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tabState("Codex tests")).toMatch(/non lu.* is-unread$/);
  data.statuses[1].working = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  data.statuses[1].working = null;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tabState("Codex tests")).not.toMatch(/non lu|is-unread/);

  data.statuses[1].working = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tabState("Codex tests")).toMatch(/non lu.* is-unread$/);
});

it("notifies a session out of view or under the Git panel once, tells a wait apart, opens it on click or shortcut and forgets it once closed", async () => {
  vi.useFakeTimers();
  runtime.settings.agentNotificationsEnabled = true;
  await render();
  await click("Pi notes");
  setStatus("s2", "running");
  data.statuses[1].working = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  data.statuses[1].working = false;
  data.statuses[1].lastMessage = "Tous les tests passent.";
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(attentionApi.showAgentNotification).toHaveBeenCalledTimes(1);
  expect(attentionApi.showAgentNotification).toHaveBeenCalledWith({
    title: "Codex tests",
    body: "Soreno · Tous les tests passent.",
    sessionId: "s2",
  });
  expect(attentionApi.setAgentAttentionBadge).toHaveBeenLastCalledWith(1);

  data.statuses[1].working = true;
  data.statuses[1].awaiting = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tabState("Codex tests")).toMatch(/réponse requise.* is-awaiting$/);
  expect(attentionApi.showAgentNotification).toHaveBeenCalledTimes(2);

  await requestSession("s2");
  expect(runtime.showWorkspace).toHaveBeenCalledTimes(1);
  expect(button("Codex tests").getAttribute("aria-current")).toBe("page");
  expect(attentionApi.showAgentNotification).toHaveBeenCalledTimes(2);

  await click("Pi notes");
  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "U", ctrlKey: true, shiftKey: true }),
    ),
  );
  expect(runtime.showWorkspace).toHaveBeenCalledTimes(2);
  expect(button("Codex tests").getAttribute("aria-current")).toBe("page");

  // The expanded Git panel covers the selected terminal.
  const setGitExpanded = vi.fn();
  await render(false, null, null, true, undefined, true, setGitExpanded);
  data.statuses[1].awaiting = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  data.statuses[1].working = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(tabState("Codex tests")).toMatch(/non lu.* is-unread$/);
  await requestSession("s2");
  expect(setGitExpanded).toHaveBeenLastCalledWith(false);

  // Closing a favorite's tab keeps the session but drops its mark.
  await render();
  await action("Pi notes", "Ajouter aux favoris");
  data.statuses[0].working = true;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  data.statuses[0].working = false;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(attentionApi.setAgentAttentionBadge).toHaveBeenLastCalledWith(1);
  await click("Fermer l’onglet · Pi notes");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(api.setAgentSessionClosed).toHaveBeenCalledWith("s1", true);
  expect(attentionApi.setAgentAttentionBadge).toHaveBeenLastCalledWith(0);
});

it("cycles the project's session tabs with Ctrl+Tab and Ctrl+Shift+Tab without launching them", async () => {
  await render();
  await click("Pi notes");
  const current = () =>
    ["Pi notes", "Codex tests"].find(
      (name) => button(name).getAttribute("aria-current") === "page",
    );
  const press = async (shiftKey = false) => {
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      ctrlKey: true,
      shiftKey,
      cancelable: true,
    });
    await act(async () => document.dispatchEvent(event));
    return event.defaultPrevented;
  };

  expect(await press()).toBe(true);
  expect(current()).toBe("Codex tests");
  expect(await press()).toBe(true);
  expect(current()).toBe("Pi notes");
  await press(true);
  expect(current()).toBe("Codex tests");
  expect(api.startAgentSession).not.toHaveBeenCalledWith("s2");
});

it("opens a notification clicked before the workspace has loaded", async () => {
  rememberSelection("s1");
  const load = deferred<WorkspaceData>();
  vi.mocked(api.loadAgentWorkspace).mockReturnValueOnce(load.promise);
  await render();
  expect(api.loadAgentWorkspace).toHaveBeenCalledOnce();
  await requestSession("s2");
  await act(async () => load.resolve(structuredClone(data)));
  await vi.waitFor(() =>
    expect(button("Codex tests").getAttribute("aria-current")).toBe("page"),
  );
});

it("scrolls the selected session into the horizontal navigation", async () => {
  const original = Element.prototype.scrollIntoView;
  const scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  try {
    await render();
    await click("Codex tests");
    expect(
      scrollIntoView.mock.instances[scrollIntoView.mock.instances.length - 1],
    ).toBe(button("Codex tests"));
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      block: "nearest",
      inline: "nearest",
    });
  } finally {
    if (original)
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        value: original,
      });
    else delete (Element.prototype as Partial<Element>).scrollIntoView;
  }
});

it("keeps session updates active while hidden and resumes Git polling when shown", async () => {
  vi.useFakeTimers();
  await render();
  await click("Pi notes");
  const row = button("Pi notes");
  await act(async () =>
    runtime.titles.get("s1")!("π - Première tâche - soreno"),
  );
  expect(button("Première tâche")).toBe(row);
  expect(row.getAttribute("aria-current")).toBe("page");
  const branchReads = vi.mocked(api.listAgentBranches).mock.calls.length;
  await render(true);
  vi.mocked(api.listAgentBranches).mockResolvedValue([
    { projectId: "p1", branch: "feature/agents" },
  ]);
  await act(async () => {
    runtime.titles.get("s1")!("π - Nom actualisé - soreno");
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(button("Nom actualisé")).toBe(row);
  expect(api.listAgentBranches).toHaveBeenCalledTimes(branchReads);
  expect(cardBranch()).toBe("main");
  expect(api.startAgentSession).not.toHaveBeenCalled();
  expect(runtime.unmounts).not.toHaveBeenCalled();
  await render(false);
  expect(api.listAgentBranches).toHaveBeenCalledTimes(branchReads + 1);
  expect(cardBranch()).toBe("feature/agents");
  await action("Nom actualisé", "Redémarrer");
  await click("Redémarrer", dialog());
  expect(button("Nom actualisé")).toBe(row);
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("s1");
});

it("keeps the selected terminal mounted during a delayed post-mutation workspace refresh", async () => {
  rememberSelection("s1");
  await render();
  const terminal = container.querySelector('[data-terminal="s1"]');
  await action("Soreno", "Modifier le projet");
  const reload = deferred<WorkspaceData>();
  vi.mocked(api.loadAgentWorkspace).mockReturnValueOnce(reload.promise);
  await click("Enregistrer", dialog());
  expect(api.loadAgentWorkspace).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(container.textContent).not.toContain("Chargement des projets…");
  expect(runtime.unmounts).not.toHaveBeenCalled();
  await act(async () => reload.resolve(structuredClone(data)));
  expect(dialog()).toBeNull();
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(button("Pi notes").getAttribute("aria-current")).toBe("page");
});

it("keeps a delayed retry transparent without hiding projects or the selected terminal", async () => {
  vi.useFakeTimers();
  rememberSelection("s1");
  await render();
  const terminal = container.querySelector('[data-terminal="s1"]');
  vi.mocked(api.listAgentStatuses).mockRejectedValueOnce(
    new Error("Status refresh failed"),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  const reload = deferred<WorkspaceData>();
  vi.mocked(api.loadAgentWorkspace).mockReturnValueOnce(reload.promise);
  expect(notificationMessages()).toEqual([
    "Lecture de l’état des sessions impossible.",
  ]);
  await retryFromNotification();
  expect(api.loadAgentWorkspace).toHaveBeenCalledTimes(2);
  expect(
    container.querySelector(".agent-rail-header .app-loading-spinner"),
  ).toBeNull();
  expect(container.textContent).not.toContain("Chargement des projets…");
  expect(projectNames()).toEqual(["Soreno"]);
  expect(
    container.querySelector(".agent-project-list")?.getAttribute("aria-busy"),
  ).toBe("true");
  expect(button("Créer").disabled).toBe(true);
  expect(button("Nouvelle session · Soreno").disabled).toBe(true);
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(terminal?.hasAttribute("hidden")).toBe(false);
  expect(button("Pi notes").getAttribute("aria-current")).toBe("page");
  await act(async () => reload.resolve(structuredClone(data)));
  expect(button("Créer").disabled).toBe(false);
  expect(
    container.querySelector(".agent-rail-header .app-loading-spinner"),
  ).toBeNull();
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(runtime.unmounts).not.toHaveBeenCalled();
});

it("notifies a failed post-save workspace reload and keeps retry available after cancel", async () => {
  await render();
  await action("Soreno", "Modifier le projet");
  vi.mocked(api.loadAgentWorkspace).mockRejectedValueOnce(
    new Error("Workspace refresh failed"),
  );
  await click("Enregistrer", dialog());
  const failure = expect.objectContaining({
    message: "L’opération a échoué. Réessayez.",
    tone: "error",
    action: expect.objectContaining({ label: "Réessayer" }),
  });
  expect(getNotifications()).toEqual([failure]);
  expect(dialog().textContent).not.toContain("Workspace refresh failed");
  await click("Annuler", dialog());
  expect(getNotifications()).toEqual([failure]);
  expect(container.textContent).not.toContain("Workspace refresh failed");

  await act(async () => getNotifications()[0].action!.onAction());
  await vi.waitFor(() => expect(getNotifications()).toEqual([]));
});

it("uses persisted conversation identity for sidecar renames and internal switches without resetting the terminal", async () => {
  vi.useFakeTimers();
  rememberSelection("s1");
  data.statuses[0] = {
    ...data.statuses[0],
    state: "idle",
    resume: "linked",
    conversation: {
      provider: "pi",
      sessionId: "pi-1",
      sessionFile: "/sessions/pi-1.jsonl",
      name: "Première conversation",
    },
  };
  await render();
  const row = button("Première conversation");
  const terminal = container.querySelector('[data-terminal="s1"]');
  expect(container.textContent).toContain("conversation liée");
  await act(async () => runtime.titles.get("s1")!("π - Ancien titre - soreno"));
  expect(button("Première conversation")).toBe(row);
  data.statuses[0] = {
    ...data.statuses[0],
    conversation: {
      provider: "pi",
      sessionId: "pi-2",
      sessionFile: "/sessions/pi-2.jsonl",
      name: "Conversation interne",
    },
  };
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(button("Conversation interne")).toBe(row);
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(terminal?.getAttribute("data-revision")).toBe("0");
  expect(runtime.unmounts).not.toHaveBeenCalled();
  expect(api.startAgentSession).not.toHaveBeenCalled();
});

it("keeps the terminal title for unnamed linked conversations and prioritizes a conversation name", async () => {
  vi.useFakeTimers();
  rememberSelection("s1");
  localStorage.setItem(
    "soreno.agents.terminal-titles.v1",
    JSON.stringify({ s1: "Titre du terminal" }),
  );
  data.sessions[0] = { ...data.sessions[0], executable: "claude" };
  data.statuses[0] = {
    ...data.statuses[0],
    state: "idle",
    resume: "linked",
    conversation: {
      provider: "claude",
      sessionId: "claude-1",
      sessionFile: null,
      name: null,
    },
  };
  await render();
  const row = button("Titre du terminal");
  const terminal = container.querySelector('[data-terminal="s1"]');
  data.statuses[0] = {
    ...data.statuses[0],
    conversation: {
      provider: "claude",
      sessionId: "claude-2",
      sessionFile: null,
      name: "Conversation nommée",
    },
  };
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(button("Conversation nommée")).toBe(row);
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(terminal?.getAttribute("data-revision")).toBe("0");
  expect(runtime.unmounts).not.toHaveBeenCalled();
  expect(api.startAgentSession).not.toHaveBeenCalled();
});

it("explains the one-time CLI selector for an old integrated session without launching it", async () => {
  rememberSelection("s1");
  data.statuses[0] = {
    ...data.statuses[0],
    state: "idle",
    resume: "select",
    conversation: null,
  };
  await render();
  expect(container.textContent).toContain("sélecteur CLI");
  expect(api.startAgentSession).not.toHaveBeenCalled();
});

it("explains the one-time Codex hook approval without launching it", async () => {
  rememberSelection("s2");
  data.statuses[1] = {
    ...data.statuses[1],
    resume: "approval",
    conversationError: "Le lancement précédent n’a publié aucune liaison.",
  };
  await render();
  expect(container.textContent).toMatch(/Approuvez les hooks Soreno.*\/hooks/);
  expect(api.startAgentSession).not.toHaveBeenCalled();
});

it("marks unsupported CLIs, shows their conversation error, and launches them normally only on click", async () => {
  rememberSelection("s2");
  data.sessions[1] = {
    ...data.sessions[1],
    executable: "custom-agent",
  };
  data.statuses[1] = {
    ...data.statuses[1],
    resume: "unsupported",
    conversationError: "Métadonnées illisibles",
  };
  await render();
  expect(container.textContent).toContain("lancé normalement");
  expect(getNotifications()).toContainEqual(
    expect.objectContaining({
      message: "Impossible de relier cette session à sa conversation.",
      tone: "error",
    }),
  );
  expect(container.textContent).not.toContain("Métadonnées illisibles");
  expect(api.startAgentSession).not.toHaveBeenCalled();
  await click("Codex tests");
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("s2");
});

it("ignores WSL startup titles and preserves the last real OMP session name", async () => {
  data.sessions[0] = { ...session, name: "OMP", executable: "omp" };
  await render();
  const row = button("OMP", container);
  await act(async () =>
    runtime.titles.get("s1")!("C:\\Windows\\system32\\wsl.exe"),
  );
  expect(button("OMP", container)).toBe(row);
  expect(container.textContent).not.toContain("system32");
  await act(async () =>
    runtime.titles.get("s1")!("π > Corriger le chargement"),
  );
  expect(button("Corriger le chargement", container)).toBe(row);
  await act(async () => runtime.titles.get("s1")!("user@host: ~/project"));
  expect(button("Corriger le chargement", container)).toBe(row);
  await act(async () => runtime.titles.get("s1")!("π ⠋ Nom mis à jour"));
  expect(button("Nom mis à jour", container)).toBe(row);
  expect(api.startAgentSession).not.toHaveBeenCalled();
});

it("keeps status polling independent and preserves the last branch after an IPC failure", async () => {
  vi.useFakeTimers();
  const finish = deferred<Awaited<ReturnType<typeof api.listAgentBranches>>>();
  vi.mocked(api.listAgentBranches).mockImplementationOnce(() => finish.promise);
  await render();
  expect(cardBranch()).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(api.listAgentBranches).toHaveBeenCalledTimes(1);
  expect(api.listAgentStatuses).toHaveBeenCalledTimes(5);
  await act(async () => finish.resolve([{ projectId: "p1", branch: "main" }]));
  expect(cardBranch()).toBe("main");
  vi.mocked(api.listAgentBranches).mockRejectedValueOnce(
    new Error("Git unavailable"),
  );
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(cardBranch()).toBe("main");
  expect(getNotifications()).toContainEqual(
    expect.objectContaining({
      message: "Lecture des branches Git impossible.",
      tone: "error",
    }),
  );
  expect(container.textContent).not.toContain("Git unavailable");
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(getNotifications()).toEqual([]);
});

it("keeps a known Git branch visible during background refresh", async () => {
  vi.useFakeTimers();
  await render();
  const refresh = deferred<Awaited<ReturnType<typeof api.listAgentBranches>>>();
  vi.mocked(api.listAgentBranches).mockReturnValueOnce(refresh.promise);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(api.listAgentBranches).toHaveBeenCalledTimes(2);
  expect(cardBranch()).toBe("main");
  await act(async () =>
    refresh.resolve([{ projectId: "p1", branch: "feature/loading" }]),
  );
  expect(cardBranch()).toBe("feature/loading");
});

it("reports a missing backend command instead of silently hiding the Git failure", async () => {
  vi.useFakeTimers();
  vi.mocked(api.listAgentBranches).mockRejectedValueOnce(
    "Command agent_branches not found",
  );
  await render();
  expect(notificationMessages()).toEqual([
    "Lecture des branches Git impossible.",
  ]);
  expect(container.textContent).not.toContain("agent_branches");
  expect(cardContext()).toBe("Local");
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(getNotifications()).toEqual([]);
  expect(cardContext()).toContain("main");
  expect(api.startAgentSession).not.toHaveBeenCalled();
});

it("portals the rail and Git panel independently while keeping terminals mounted", async () => {
  setSidebarContainer(document.createElement("div"));
  document.body.append(sidebarContainer);
  addGitPanelContainer();
  const setGitVisible = vi.fn();
  await render(
    false,
    sidebarContainer,
    gitPanelContainer,
    true,
    setGitVisible,
    true,
  );
  await click("Pi notes", container);
  const terminal = container.querySelector('[data-terminal="s1"]');
  const gitPanel =
    gitPanelContainer.querySelector<HTMLElement>(".agent-git-panel")!;
  expect(container.querySelector(".agent-rail, .agent-git-panel")).toBeNull();
  expect(sidebarContainer.querySelector(".agent-rail-embedded")).not.toBeNull();
  expect(gitPanel.textContent).toContain("Soreno");
  expect(gitPanel.hidden).toBe(false);
  expect(terminal).not.toBeNull();
  expect(gitPanel.dataset.expanded).toBe("true");
  await click("Fermer le panneau Git", gitPanel);
  expect(setGitVisible).toHaveBeenLastCalledWith(false);

  await render(true, sidebarContainer, gitPanelContainer, false, setGitVisible);
  expect(
    sidebarContainer.querySelector(".agent-rail")?.hasAttribute("hidden"),
  ).toBe(true);
  expect(gitPanelContainer.querySelector(".agent-git-panel")).toBe(gitPanel);
  expect(gitPanel.hidden).toBe(true);
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(runtime.unmounts).not.toHaveBeenCalled();

  await render(
    false,
    sidebarContainer,
    gitPanelContainer,
    false,
    setGitVisible,
  );
  await click("Outils du projet");
  expect(setGitVisible).toHaveBeenLastCalledWith(true);
  await click("Codex tests", container);
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("s2");
  await act(async () =>
    vi.waitFor(
      () =>
        expect(document.activeElement?.getAttribute("data-terminal")).toBe(
          "s2",
        ),
      { timeout: 500 },
    ),
  );
});

it("wires Git panel expansion and keeps focus on its control when reduced", async () => {
  addGitPanelContainer();
  const setExpanded = vi.fn();
  await render(
    false,
    null,
    gitPanelContainer,
    true,
    undefined,
    true,
    setExpanded,
  );
  const reduce = button("Réduire le panneau Git", gitPanelContainer);
  reduce.focus();
  await click("Réduire le panneau Git", gitPanelContainer);
  expect(setExpanded).toHaveBeenLastCalledWith(false);

  await render(
    false,
    null,
    gitPanelContainer,
    true,
    undefined,
    false,
    setExpanded,
  );
  expect(button("Agrandir le panneau Git", gitPanelContainer)).toBe(reduce);
  expect(document.activeElement).toBe(reduce);
});

it("restores selection and cached CLI name passively, then starts that exact inactive session once on click", async () => {
  rememberSelection("s2");
  localStorage.setItem(
    "soreno.agents.terminal-titles.v1",
    JSON.stringify({ s2: "Cached conversation" }),
  );
  setStatus("s2", "exited");
  await render(true);
  await render(false);
  expect(button("Cached conversation").getAttribute("aria-current")).toBe(
    "page",
  );
  expect(document.activeElement?.getAttribute("data-terminal")).toBe("s2");
  expect(api.startAgentSession).not.toHaveBeenCalled();
  await click("Cached conversation");
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("s2");
  await click("Cached conversation");
  expect(api.startAgentSession).toHaveBeenCalledTimes(1);
});

it("offers to start a restored idle terminal session without launching it on its own", async () => {
  rememberSelection("s2");
  setStatus("s2", "idle");
  await render();
  expect(api.startAgentSession).not.toHaveBeenCalled();
  await click("Démarrer");
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("s2");
});

it("reports a run that ended on the server while away and relaunches it only on request", async () => {
  data.statuses = data.statuses.map((item) =>
    item.sessionId === "s2"
      ? { ...item, state: "exited", exitCode: 137, detached: true }
      : item,
  );
  await render();
  expect(document.body.textContent).not.toContain("(code 137)");
  await click("Codex tests");
  expect(document.body.textContent).toContain("(code 137)");
  expect(api.startAgentSession).not.toHaveBeenCalled();
  await click("Relancer");
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("s2");
});

it("does not mount unvisited idle terminals; clicking one starts only that agent", async () => {
  data.sessions = Array.from({ length: 8 }, (_, index) => ({
    ...session,
    id: `idle-${index}`,
    name: `Idle ${index}`,
  }));
  data.statuses = data.sessions.map((item) => ({
    sessionId: item.id,
    state: "idle",
    exitCode: null,
  }));
  await render();
  expect(runtime.mounts).not.toHaveBeenCalled();
  await click("Idle 7");
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("idle-7");
  expect(runtime.mounts).toHaveBeenCalledExactlyOnceWith("idle-7");
  await click("Idle 7");
  expect(api.startAgentSession).toHaveBeenCalledTimes(1);
});

it("blocks selection launches while busy and never defers them to visibility changes", async () => {
  setStatus("s1", "idle");
  const launch = deferred<void>();
  vi.mocked(api.startAgentSession).mockImplementationOnce(async (id) => {
    await launch.promise;
    setStatus(id, "running");
  });
  await render();
  await click("Pi notes");
  await click("Codex tests");
  expect(api.startAgentSession).toHaveBeenCalledExactlyOnceWith("s1");
  expect(button("Pi notes").getAttribute("aria-current")).toBe("page");
  await render(true);
  await render(false);
  expect(api.startAgentSession).toHaveBeenCalledTimes(1);
  await act(async () => launch.resolve());
  await click("Codex tests");
  expect(api.startAgentSession).toHaveBeenNthCalledWith(2, "s2");
  expect(document.activeElement?.getAttribute("data-terminal")).toBe("s2");
  expect(api.stopAgentSession).not.toHaveBeenCalled();
});

it("reports one failed launch without a retry loop and retries the same session on request", async () => {
  vi.useFakeTimers();
  vi.mocked(api.startAgentSession).mockRejectedValueOnce(
    new Error("executable not found"),
  );
  await render();
  await click("Codex tests");
  expect(notificationMessages()).toEqual(["L’opération a échoué. Réessayez."]);
  expect(container.textContent).not.toContain("executable not found");
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(api.startAgentSession).toHaveBeenCalledTimes(1);
  await retryFromNotification();
  expect(api.startAgentSession).toHaveBeenNthCalledWith(2, "s2");
  expect(getNotifications()).toEqual([]);
  expect(api.saveAgentSession).not.toHaveBeenCalled();
});

it.each([
  ["Codex", "codex", ["--search"]],
  ["Terminal", "", []],
])(
  "creates %s directly, names duplicates distinctly, and retains all running terminals",
  async (name, executable, args) => {
    runtime.settings.agentPresetArgs = { codex: ["--search"] };
    await render();
    await newAgent(name);
    expect(dialog()).toBeNull();
    const saved = vi.mocked(api.saveAgentSession).mock.calls[0][0];
    expect(saved).toMatchObject({
      name,
      executable,
      args,
      projectId: "p1",
    });
    expect(api.startAgentSession).toHaveBeenCalledWith(saved.id);
    expect(
      vi.mocked(api.saveAgentSession).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(api.startAgentSession).mock.invocationCallOrder[0],
    );
    expect(document.activeElement?.getAttribute("data-terminal")).toBe(
      saved.id,
    );
    await newAgent(name);
    expect(vi.mocked(api.saveAgentSession).mock.calls[1][0].name).toBe(
      `${name} 2`,
    );
    await render(true);
    await render(false);
    expect(api.stopAgentSession).not.toHaveBeenCalled();
    expect(runtime.unmounts).not.toHaveBeenCalled();
  },
);
