// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as api from "../../data/automationsApi";
import { listSkills } from "../../data/skillsApi";
import type { AgentProject, AgentSession } from "../../domain/agentSessions";
import { useAgentAutomations } from "../../hooks/useAgentAutomations";
import { I18nProvider } from "../../i18n";
import { notifyError } from "../../notifications";
import { setInputValue } from "../ui/testInput";
import { AutomationsBoard } from "./AutomationsBoard";

vi.mock("../../settings", () => ({
  useAppSettings: () => ({
    settings: { languagePreference: "fr" },
    updateSettings: vi.fn(),
  }),
}));
vi.mock("../../data/automationsApi", () => ({
  loadAgentAutomations: vi.fn(),
  saveAgentAutomation: vi.fn(),
  deleteAgentAutomation: vi.fn(),
  runAgentAutomation: vi.fn(),
  refreshAgentAutomations: vi.fn(),
  markAgentAutomationSeen: vi.fn(),
}));
vi.mock("../../notifications", async (original) => ({
  ...(await original<object>()),
  notifyError: vi.fn(),
}));
vi.mock("../../data/skillsApi", () => ({ listSkills: vi.fn() }));

const project: AgentProject = {
  id: "p1",
  name: "soreno",
  path: "/srv/soreno",
  environment: {
    kind: "ssh",
    distribution: null,
    ssh: {
      host: "devbox",
      user: null,
      port: null,
      identityFile: null,
      hostKey: null,
    },
  },
};
const session: AgentSession = {
  id: "new-session",
  projectId: "p1",
  name: "Revue du matin",
  customName: "Revue du matin",
  executable: "claude",
  args: [],
  createdAt: "2026-10-23T08:00:00Z",
  favorite: true,
};

let root: Root;
let host: HTMLDivElement;
const onCreateSession = vi.fn();
const onDeleteSession = vi.fn();
const onRenameSession = vi.fn();
const onServerReached = vi.fn();
const onOpenSession = vi.fn();
const onConnectProject = vi.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // jsdom lacks PointerEvent, which the Base UI switch dispatches on click.
  vi.stubGlobal("PointerEvent", MouseEvent);
  // jsdom's window never holds the focus; the board reads reports only in a focused window.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([]);
  vi.mocked(listSkills).mockResolvedValue({ skills: [] });
  onCreateSession.mockResolvedValue(session.id);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The workspace owns the automations; here the board shows them for its only, connected project.
function Board(
  props: Omit<ComponentProps<typeof AutomationsBoard>, "automationState">,
) {
  const automationState = useAgentAutomations(true, props.visible, [
    project.id,
  ]);
  return <AutomationsBoard automationState={automationState} {...props} />;
}

async function render(
  sessions = [session],
  disconnectedProjectIds: string[] = [],
  blockedProjectIds: string[] = [],
  connectingProjectId?: string,
  visible = true,
) {
  await act(async () =>
    root.render(
      <I18nProvider>
        <Board
          visible={visible}
          projects={[project]}
          sessions={sessions}
          disconnectedProjectIds={disconnectedProjectIds}
          blockedProjectIds={blockedProjectIds}
          connectingProjectId={connectingProjectId}
          onCreateSession={onCreateSession}
          onDeleteSession={onDeleteSession}
          onRenameSession={onRenameSession}
          onOpenSession={onOpenSession}
          onConnectProject={onConnectProject}
          onAddSshProject={vi.fn()}
          onServerReached={onServerReached}
          onAutomationDeleted={vi.fn()}
        />
      </I18nProvider>,
    ),
  );
}

const button = (label: string, scope: Element = host) =>
  [...scope.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  )!;

async function createAutomation(toggledDays: string[] = []) {
  await act(async () => button("Nouvelle automatisation").click());
  await act(async () => {
    setInputValue(
      host.querySelector("label.automations-section input")!,
      "Revue du matin",
    );
    setInputValue(host.querySelector("textarea")!, "/revue-du-matin");
  });
  for (const day of toggledDays)
    await act(async () =>
      host.querySelector<HTMLButtonElement>(`[aria-label="${day}"]`)!.click(),
    );
  await act(async () => button("Créer").click());
}

it("removes the new session when the server refuses its automation", async () => {
  vi.mocked(api.saveAgentAutomation).mockRejectedValue(
    "systemd utilisateur est indisponible pour ce compte",
  );
  await render();
  await createAutomation();

  expect(onCreateSession).toHaveBeenCalledWith(
    "p1",
    "claude",
    "Revue du matin",
  );
  expect(onDeleteSession).toHaveBeenCalledWith(session.id);
  expect(notifyError).toHaveBeenCalledWith(
    "systemd utilisateur est indisponible pour ce compte",
  );
  expect(onServerReached).not.toHaveBeenCalled();
  expect(host.querySelector(".automations-list li")).toBeNull();
});

it("lists a created automation with its days in this computer's zone", async () => {
  vi.mocked(api.saveAgentAutomation).mockImplementation(async (input) => ({
    ...input,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  }));
  await render();
  await createAutomation(["mardi", "jeudi"]);

  expect(api.saveAgentAutomation).toHaveBeenCalledWith({
    sessionId: session.id,
    prompt: "/revue-du-matin",
    weekdays: [1, 3, 5],
    time: "08:00",
    enabled: true,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  expect(onDeleteSession).not.toHaveBeenCalled();
  const row = host.querySelector(".automations-list li")!;
  expect(row.textContent).toContain("Revue du matin");
  expect(row.textContent).toContain("lun., mer., ven. · 08:00");
});

it("keeps another automation open when a creation finishes behind it", async () => {
  const other: AgentSession = {
    ...session,
    id: "other-session",
    name: "Rapport",
    customName: "Rapport",
  };
  const automation = {
    sessionId: other.id,
    prompt: "/rapport",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    time: "08:00",
    timeZone: "Europe/Paris",
    enabled: true,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  };
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([automation]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([automation]);
  let finish!: () => void;
  vi.mocked(api.saveAgentAutomation).mockImplementation(
    (input) =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ ...input, runs: [], lastRun: null, seenRunAt: null });
      }),
  );
  await render([session, other]);
  await createAutomation();
  expect(api.saveAgentAutomation).toHaveBeenCalledTimes(1);

  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(".automations-list li button")!
      .click(),
  );
  await act(async () =>
    setInputValue(host.querySelector("textarea")!, "/autre"),
  );
  await act(async () => finish());

  expect(onServerReached).toHaveBeenCalled();
  expect(host.querySelector("textarea")!.value).toBe("/autre");
});

it.each([
  [true, 1],
  [false, 0],
])(
  "marks an unread run seen only once its session opened (%s)",
  async (opened, calls) => {
    const automations = [
      {
        sessionId: session.id,
        prompt: "/revue-du-matin",
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        time: "08:00",
        timeZone: "Europe/Paris",
        enabled: true,
        runs: [],
        lastRun: {
          at: 200,
          outcome: "started" as const,
          exitCode: null,
          running: true,
          reason: null,
          trigger: "timer" as const,
        },
        seenRunAt: 100,
      },
    ];
    vi.mocked(api.loadAgentAutomations).mockResolvedValue(automations);
    vi.mocked(api.refreshAgentAutomations).mockResolvedValue(automations);
    vi.mocked(api.markAgentAutomationSeen).mockReturnValue(
      new Promise(() => undefined),
    );
    onOpenSession.mockResolvedValue(opened);
    await render();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(".automations-list li button")!
        .click(),
    );
    await act(async () => button("Ouvrir la session").click());

    expect(onOpenSession).toHaveBeenCalledWith(session.id);
    expect(api.markAgentAutomationSeen).toHaveBeenCalledTimes(calls);
  },
);

it("leaves a report that arrives out of sight unread until it is shown", async () => {
  const run = {
    at: 100,
    outcome: "started" as const,
    exitCode: null,
    running: false,
    reason: null,
    trigger: "timer" as const,
    summary: "Premier bilan",
  };
  const read = {
    sessionId: session.id,
    prompt: "/revue-du-matin",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    time: "08:00",
    timeZone: "Europe/Paris",
    enabled: true,
    runs: [run],
    lastRun: run,
    seenRunAt: 100,
  };
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([read]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([read]);
  vi.mocked(api.markAgentAutomationSeen).mockReturnValue(
    new Promise(() => undefined),
  );
  await render();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(".automations-list li button")!
      .click(),
  );
  expect(host.textContent).toContain("Premier bilan");

  const answered = { ...run, at: 200, summary: "Second bilan" };
  const arrived = { ...read, runs: [answered, run], lastRun: answered };
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([arrived]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([arrived]);
  // Another view: the board stays mounted, its history open.
  await render([session], [], [], undefined, false);
  expect(host.textContent).toContain("Second bilan");
  // Back on the board, in a window hidden while it still holds the focus.
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  await render();
  expect(api.markAgentAutomationSeen).not.toHaveBeenCalled();

  // The hidden window then loses the focus.
  focused.mockReturnValue(false);
  await act(async () => {
    window.dispatchEvent(new Event("blur"));
  });
  expect(api.markAgentAutomationSeen).not.toHaveBeenCalled();

  // Shown again, while the user still works in another window.
  hidden.mockReturnValue(false);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(api.markAgentAutomationSeen).not.toHaveBeenCalled();

  focused.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(api.markAgentAutomationSeen).toHaveBeenCalledTimes(1);
  expect(api.markAgentAutomationSeen).toHaveBeenCalledWith(session.id);
});

it("says a disconnected project's history may lack runs, until it connects", async () => {
  const run = {
    at: 100,
    outcome: "started" as const,
    exitCode: null,
    running: true,
    reason: null,
    trigger: "timer" as const,
  };
  const automation = {
    sessionId: session.id,
    prompt: "/revue-du-matin",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    time: "08:00",
    timeZone: "Europe/Paris",
    enabled: true,
    runs: [run],
    lastRun: run,
    seenRunAt: 100,
  };
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([automation]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([automation]);
  await render([session], [project.id]);
  const row = host.querySelector<HTMLButtonElement>(
    ".automations-list li button",
  )!;
  expect(row.textContent).toContain("Non actualisée");
  expect(row.textContent).not.toContain("Session ouverte");
  const last = row.querySelector<HTMLElement>(".automations-last")!;
  expect(last.title).toBe(last.textContent);
  await act(async () => row.click());
  expect(host.textContent).toContain("Des exécutions récentes peuvent manquer");

  await render();
  expect(row.textContent).toContain("Session ouverte");
  expect(host.textContent).not.toContain(
    "Des exécutions récentes peuvent manquer",
  );
});

it("pauses at once from the saved schedule, leaving a pending edit unsaved", async () => {
  const automation = {
    sessionId: session.id,
    prompt: "/revue-du-matin",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    time: "08:00",
    // Not this computer's: pausing must not move the schedule to its zone.
    timeZone: "Pacific/Chatham",
    enabled: true,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  };
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([automation]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([automation]);
  vi.mocked(api.saveAgentAutomation).mockImplementation(async (input) => ({
    ...input,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  }));
  await render();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(".automations-list li button")!
      .click(),
  );
  await act(async () =>
    setInputValue(host.querySelector("textarea")!, "/autre"),
  );
  const active = host.querySelector<HTMLElement>(
    '.automations-active [role="switch"]',
  )!;
  await act(async () => active.click());

  expect(api.saveAgentAutomation).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      prompt: "/revue-du-matin",
      enabled: false,
      timeZone: "Pacific/Chatham",
    }),
  );
  expect(active.getAttribute("aria-checked")).toBe("false");
  expect(host.querySelector("textarea")!.value).toBe("/autre");
  expect(button("Enregistrer").disabled).toBe(false);
});

it("requires a fresh confirmation to forget an automation after disconnecting", async () => {
  vi.mocked(api.saveAgentAutomation).mockImplementation(async (input) => ({
    ...input,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  }));
  await render();
  await createAutomation();
  const dialog = () => host.querySelector('[role="alertdialog"]');
  // A dormant project can still remove the remote timer.
  await render([session], [project.id]);
  await act(async () => button("Supprimer l’automatisation").click());
  expect(dialog()).not.toBeNull();

  await render([session], [project.id], [project.id]);
  expect(dialog()).toBeNull();
  expect(button("Supprimer l’automatisation")).toBeUndefined();
  await act(async () => button("Oublier localement").click());
  expect(dialog()?.textContent).toMatch(/minuteur restera sur le serveur/i);
  await act(async () => button("Annuler", dialog()!).click());
  expect(api.deleteAgentAutomation).not.toHaveBeenCalled();

  await act(async () => button("Oublier localement").click());
  await render();
  expect(dialog()).toBeNull();
  expect(button("Oublier localement")).toBeUndefined();

  vi.mocked(api.deleteAgentAutomation).mockImplementation(
    async (_, forgetLocally) => {
      if (!forgetLocally) throw new Error("SSH timeout");
    },
  );
  await act(async () => button("Supprimer l’automatisation").click());
  await act(async () =>
    button("Supprimer l’automatisation", dialog()!).click(),
  );
  expect(notifyError).toHaveBeenCalledWith("SSH timeout");
  expect(host.querySelector("textarea")!.value).toBe("/revue-du-matin");

  await render([session], [project.id], [project.id]);
  await act(async () => button("Oublier localement").click());
  await act(async () => button("Oublier localement", dialog()!).click());
  expect(dialog()).toBeNull();
  expect(host.textContent).not.toContain(session.name);
});

it("renames an automation without reaching its server", async () => {
  const automation = {
    sessionId: session.id,
    prompt: "/revue-du-matin",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    time: "08:00",
    timeZone: "Europe/Paris",
    enabled: true,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  };
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([automation]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([automation]);
  onRenameSession.mockResolvedValue(true);
  await render();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(".automations-list li button")!
      .click(),
  );
  await act(async () =>
    setInputValue(
      host.querySelector("label.automations-section input")!,
      "  Revue du soir ",
    ),
  );
  await act(async () => button("Enregistrer").click());

  expect(onRenameSession).toHaveBeenCalledExactlyOnceWith(
    session.id,
    "Revue du soir",
  );
  expect(api.saveAgentAutomation).not.toHaveBeenCalled();
});

it("keeps a rename made elsewhere when saving another change", async () => {
  const automation = {
    sessionId: session.id,
    prompt: "/revue-du-matin",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    time: "08:00",
    timeZone: "Europe/Paris",
    enabled: true,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  };
  vi.mocked(api.loadAgentAutomations).mockResolvedValue([automation]);
  vi.mocked(api.refreshAgentAutomations).mockResolvedValue([automation]);
  vi.mocked(api.saveAgentAutomation).mockImplementation(async (input) => ({
    ...input,
    runs: [],
    lastRun: null,
    seenRunAt: null,
  }));
  await render();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(".automations-list li button")!
      .click(),
  );
  await render([
    { ...session, name: "Revue du soir", customName: "Revue du soir" },
  ]);
  await act(async () =>
    setInputValue(host.querySelector("textarea")!, "/autre"),
  );
  await act(async () => button("Enregistrer").click());

  expect(onRenameSession).not.toHaveBeenCalled();
  expect(api.saveAgentAutomation).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ prompt: "/autre" }),
  );
});

it("completes `/` with the project's and server's skills in the agent's syntax, once connected", async () => {
  const skill = (name: string, description: string) => ({
    name,
    title: name,
    description,
    source: null,
  });
  vi.mocked(listSkills).mockImplementation(async ({ scope }) => ({
    skills:
      scope === "project"
        ? [skill("revue-du-matin", "Projet")]
        : [skill("revue-du-matin", "Serveur"), skill("rapport", "Hebdo")],
  }));
  // Not reached since launch: `/` waits for the user to connect it.
  await render([session], [project.id]);
  await act(async () => button("Nouvelle automatisation").click());
  const prompt = host.querySelector("textarea")!;
  await act(async () => setInputValue(prompt, "/rev"));
  expect(listSkills).not.toHaveBeenCalled();
  const connect = button("Connecter");
  await act(async () => connect.click());
  expect(onConnectProject).toHaveBeenCalledWith(project.id);
  await render([session], [project.id], [], project.id);
  expect(connect.getAttribute("aria-busy")).toBe("true");
  expect(button("Connecter")).toBe(connect);
  expect(connect.disabled).toBe(true);
  await act(async () => connect.click());
  expect(onConnectProject).toHaveBeenCalledTimes(1);

  await render([session], [project.id]);
  expect(connect.disabled).toBe(false);
  expect(connect.hasAttribute("aria-busy")).toBe(false);
  await render();
  await act(async () => setInputValue(prompt, ""));
  await act(async () => setInputValue(prompt, "/rev"));

  expect(listSkills).toHaveBeenCalledWith({
    scope: "project",
    projectId: "p1",
  });
  expect(listSkills).toHaveBeenCalledWith({ scope: "global", projectId: "p1" });
  // The project's copy wins over the server's, and only matching skills are offered.
  const options = [...host.querySelectorAll('[role="option"]')];
  expect(options).toHaveLength(1);
  expect(options[0].textContent).toContain("Projet");

  await act(async () =>
    prompt.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ),
  );
  expect(prompt.value).toBe("/revue-du-matin ");
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});

it("says why `/` offers no skill, and reads again on the next `/`", async () => {
  vi.mocked(listSkills).mockRejectedValue({
    code: "ssh",
    message: "Permission denied (publickey).",
  });
  await render();
  await act(async () => button("Nouvelle automatisation").click());
  const prompt = host.querySelector("textarea")!;
  const status = () => host.querySelector('[role="status"]')?.textContent;
  await act(async () => setInputValue(prompt, "/"));
  expect(status()).toBe(
    "Impossible de lister les skills : Permission denied (publickey).",
  );

  vi.mocked(listSkills).mockResolvedValue({ skills: [] });
  await act(async () => setInputValue(prompt, ""));
  await act(async () => setInputValue(prompt, "/"));
  expect(status()).toBe("Aucun skill dans ce projet ni sur ce serveur.");
});

it("leaves an IME composition's Enter to the input method", async () => {
  vi.mocked(listSkills).mockResolvedValue({
    skills: [
      {
        name: "revue-du-matin",
        title: "revue-du-matin",
        description: "Projet",
        source: null,
      },
    ],
  });
  await render();
  await act(async () => button("Nouvelle automatisation").click());
  const prompt = host.querySelector("textarea")!;
  await act(async () => setInputValue(prompt, "/rev"));
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(1);

  // WebKit commits a composition with keyCode 229 and isComposing false.
  await act(async () =>
    prompt.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        keyCode: 229,
        bubbles: true,
      }),
    ),
  );
  expect(prompt.value).toBe("/rev");
});

it("scrolls the option ↑ wraps to into view", async () => {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollIntoView",
  );
  const scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  try {
    vi.mocked(listSkills).mockResolvedValue({
      skills: ["a", "b", "c"].map((name) => ({
        name,
        title: name,
        description: null,
        source: null,
      })),
    });
    await render();
    await act(async () => button("Nouvelle automatisation").click());
    const prompt = host.querySelector("textarea")!;
    await act(async () => setInputValue(prompt, "/"));
    scrollIntoView.mockClear();
    await act(async () =>
      prompt.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      ),
    );

    const options = host.querySelectorAll('[role="option"]');
    expect(
      scrollIntoView.mock.instances[scrollIntoView.mock.instances.length - 1],
    ).toBe(options[2]);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
  } finally {
    if (original)
      Object.defineProperty(Element.prototype, "scrollIntoView", original);
    else delete (Element.prototype as Partial<Element>).scrollIntoView;
  }
});

it("shows a run the server starts while the view stays open, with its history", async () => {
  vi.useFakeTimers();
  try {
    const automation = {
      sessionId: session.id,
      prompt: "/revue-du-matin",
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      time: "08:00",
      timeZone: "Europe/Paris",
      enabled: true,
      runs: [],
      lastRun: null,
      seenRunAt: null,
    };
    vi.mocked(api.loadAgentAutomations).mockResolvedValue([automation]);
    vi.mocked(api.refreshAgentAutomations).mockResolvedValue([automation]);
    await render();
    const unread = () => host.querySelector('.automations-list [role="img"]');
    expect(unread()).toBeNull();

    const started = {
      at: 200,
      outcome: "started" as const,
      exitCode: null,
      running: true,
      reason: null,
      trigger: "timer" as const,
    };
    vi.mocked(api.refreshAgentAutomations).mockResolvedValue([
      {
        ...automation,
        runs: [
          started,
          {
            ...started,
            at: 150,
            outcome: "skipped",
            running: false,
            reason: "working",
            trigger: "manual",
          },
        ],
        lastRun: started,
      },
    ]);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));

    expect(api.refreshAgentAutomations).toHaveBeenCalledTimes(2);
    expect(unread()).not.toBeNull();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(".automations-list li button")!
        .click(),
    );
    const list = host.querySelector(".automations-list")!;
    const runs = [...list.querySelectorAll('[aria-label="Historique"] li')].map(
      (item) => item.textContent!,
    );
    const runWith = (state: string) => runs.find((run) => run.includes(state));
    expect(runWith("Session ouverte")).toContain("Planifiée");
    expect(runWith("Session ouverte")).not.toContain("Manuelle");
    expect(runWith("agent encore au travail")).toContain("Manuelle");
    expect(runWith("agent encore au travail")).not.toContain("Planifiée");
    expect(list.querySelector("ol button")).toBeNull();
    expect(api.markAgentAutomationSeen).not.toHaveBeenCalled();

    const answered = {
      ...started,
      summary: "**OMP compatible.**\n\nAucune modification.",
    };
    const reported = {
      ...automation,
      lastRun: answered,
      runs: [
        answered,
        {
          ...started,
          at: 100,
          running: false,
          summary: "**Adaptateur corrigé.**\n\nDeux fichiers modifiés.",
        },
        ...Array.from({ length: 6 }, (_, index) => ({
          ...started,
          at: 99 - index,
          running: false,
          summary: index === 5 ? "Premier bilan" : null,
        })),
      ],
    };
    vi.mocked(api.refreshAgentAutomations).mockResolvedValue([reported]);
    vi.mocked(api.markAgentAutomationSeen).mockResolvedValue({
      ...reported,
      seenRunAt: answered.at,
    });
    await act(async () => vi.advanceTimersByTimeAsync(30_000));

    expect(list.textContent).toContain("Aucune modification.");
    expect(host.querySelector("aside")!.textContent).not.toContain(
      "Aucune modification.",
    );
    const toggle = list.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    )!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).not.toContain("Aucune modification.");
    await act(async () => toggle.click());
    expect(list.textContent).toContain("Aucune modification.");
    const earlier = [...list.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Adaptateur corrigé."),
    )!;
    expect(earlier.getAttribute("aria-expanded")).toBe("false");
    expect(list.textContent).not.toContain("Deux fichiers modifiés.");
    await act(async () => earlier.click());
    expect(list.textContent).toContain("Deux fichiers modifiés.");
    expect(list.textContent).toContain("Aucune modification.");
    expect(host.querySelector("aside")!.textContent).not.toContain(
      "Deux fichiers modifiés.",
    );
    await act(async () => earlier.click());
    expect(list.textContent).not.toContain("Deux fichiers modifiés.");
    expect(list.textContent).not.toContain("Premier bilan");
    const more = button("Voir les 8 exécutions", list);
    await act(async () => more.click());
    expect(list.textContent).toContain("Premier bilan");
    await act(async () => more.click());
    expect(list.textContent).not.toContain("Premier bilan");
    expect(unread()).toBeNull();
    expect(onOpenSession).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
