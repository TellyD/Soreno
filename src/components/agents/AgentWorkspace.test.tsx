// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  runtime,
  container,
  gitPanelContainer,
  root,
  data,
  linkedWorktreeGroups,
  rememberSelection,
  nextAnimationFrame,
  worktreeCacheKey,
  cacheWorktrees,
  session,
  render,
  requestKanban,
  button,
  click,
  dialog,
  field,
  input,
  action,
  addProject,
  projectNames,
  requestDesign,
  setStatus,
  tabNames,
  setGitPanelContainer,
  enableProjectServices,
  servicesToggle,
  sshStatusHost,
  toggleServices,
  enableTaskGroup,
  addTask,
  selectTaskAgent,
  chooseOption,
  guard,
  notificationMessages,
  type AgentProjectWorktreeGroup,
  type WorkspaceData,
} from "./AgentWorkspaceTestHarness";
import { localTestProject as project } from "./testProject";
import * as api from "../../data/agentSessionsApi";
import * as designApi from "../../data/designApi";
import * as clipboard from "../../data/clipboard";
import type * as canvas from "../design/DesignCanvas";
import {
  designProjectId,
  type AgentProjectWorktreeSnapshot,
} from "../../domain/agentSessions";
import { setInputValue } from "../ui/testInput";
import * as gitApi from "../../data/projectGitApi";
import * as forgeApi from "../../data/forgeApi";
import { dismissNotification, getNotifications } from "../../notifications";
import { deferred } from "../../testing/deferred";
import { agentStringsForLocale } from "./agentStrings";

vi.mock("../kanban/KanbanBoard", () => ({
  KanbanBoard: () => <div data-testid="kanban-board" />,
}));
// The real canvas for the tests that set `real`, until they finish.
const designCanvas = vi.hoisted(() => ({ real: false }));
vi.mock("../design/DesignCanvas", async (importOriginal) => {
  const { DesignCanvas: Real } = await importOriginal<typeof canvas>();
  return {
    DesignCanvas: (props: ComponentProps<typeof Real>) => {
      if (designCanvas.real) return <Real {...props} />;
      const { frames } = props;
      const editor = props.readOnly ? null : props;
      return (
        <div
          data-testid="design-canvas"
          data-busy={[...(editor?.busyFrameIds ?? [])].join(",")}
        >
          {frames.map((frame) => frame.title).join(", ")}
          <button
            type="button"
            aria-label="select all"
            onClick={() =>
              editor?.onTargetChange({
                kind: "frame",
                frameIds: frames.map(({ id }) => id),
              })
            }
          />
          {frames.map((frame) => (
            <button
              key={frame.id}
              type="button"
              aria-label={`select ${frame.id}`}
              onClick={() =>
                editor?.onTargetChange({ kind: "frame", frameIds: [frame.id] })
              }
            />
          ))}
          {frames.map((frame) => (
            <button
              key={frame.id}
              type="button"
              aria-label={`restore ${frame.id}`}
              onClick={() =>
                editor?.onTargetChange(
                  { kind: "frame", frameIds: [frame.id] },
                  true,
                )
              }
            />
          ))}
        </div>
      );
    },
  };
});
vi.mock("../../data/clipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof clipboard>()),
  readClipboardImage: vi.fn(),
}));
vi.mock("./AgentConversation", () => ({
  AgentConversation: (props: {
    sessionId: string;
    mentionRoots?: unknown;
    peerName: (title: string) => string;
  }) => (
    <div
      data-conversation={props.sessionId}
      data-peer-name={props.peerName("Titre OMP")}
      data-mention-roots={JSON.stringify(props.mentionRoots ?? null)}
    />
  ),
}));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: "dark" }),
}));
vi.mock("../../hooks/useKanbanController", () => ({
  KanbanControllerProvider: ({ children }: { children: ReactNode }) => children,
  useKanbanControllerContext: () => null,
  useLastAgentPreset: () => [null, () => {}],
}));

/** Adds a fresh linked « Test workspace » (`p2`) and returns its topology. */
function addTestWorktree() {
  const linked = {
    ...project,
    id: "p2",
    name: "Test workspace",
    path: "/worktrees/test",
  };
  data.projects.push(linked);
  return { linked, groups: linkedWorktreeGroups(linked.path, "Test") };
}

it("shows projects while initial worktree grouping finishes", async () => {
  const { groups } = addTestWorktree();
  const finish = deferred<AgentProjectWorktreeSnapshot>();
  vi.mocked(api.listAgentWorktrees).mockReturnValueOnce(finish.promise);

  await render();
  expect(projectNames()).toEqual(["Soreno", "Test workspace"]);
  expect(container.querySelector(".agent-project-list.is-loading")).toBeNull();
  expect(
    container.querySelector(".agent-project-list")?.getAttribute("aria-busy"),
  ).toBe("true");

  await act(async () =>
    finish.resolve({ groups, complete: true, missingProjectIds: [] }),
  );
  await vi.waitFor(() => expect(projectNames()).toEqual(["Soreno"]));
  expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1);
  expect(
    container.querySelector(".agent-project-list")?.hasAttribute("aria-busy"),
  ).toBe(false);
});

it("selects an existing remote project instead of saving a duplicate", async () => {
  data.projects[0] = {
    ...project,
    environment: { kind: "wsl", distribution: "Ubuntu" },
  };
  vi.mocked(api.pickAgentProjectDirectory).mockResolvedValue({
    path: `${project.path}/`,
    suggestedName: project.name,
    environment: { kind: "wsl", distribution: "ubuntu" },
  });

  await render();
  await addProject("Ajouter un projet");
  await click("Choisir un dossier…", dialog());
  await click("Enregistrer", dialog());

  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(api.saveAgentProject).not.toHaveBeenCalled();
  expect(projectNames()).toEqual(["Soreno"]);
});

it("saves a distinct WSL project whose path ends with a backslash", async () => {
  data.projects[0] = {
    ...project,
    environment: { kind: "wsl", distribution: "Ubuntu" },
  };
  vi.mocked(api.pickAgentProjectDirectory).mockResolvedValue({
    path: `${project.path}\\`,
    suggestedName: project.name,
    environment: { kind: "wsl", distribution: "ubuntu" },
  });

  await render();
  await addProject("Ajouter un projet");
  await click("Choisir un dossier…", dialog());
  await click("Enregistrer", dialog());

  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(api.saveAgentProject).toHaveBeenCalledWith(
    expect.objectContaining({ path: `${project.path}\\` }),
  );
});

it("adds a new project to an existing group on its machine", async () => {
  data.projects.push({
    ...project,
    id: "remote",
    name: "Remote",
    path: "/srv/remote",
    environment: {
      kind: "ssh",
      distribution: null,
      ssh: {
        host: "dev.example",
        user: null,
        port: null,
        identityFile: null,
        hostKey: null,
      },
    },
  });
  data.groups = [
    { id: "local", name: "Local", projectIds: ["p1"], groupProjectId: null },
    {
      id: "ssh",
      name: "Servers",
      projectIds: ["remote"],
      groupProjectId: null,
    },
  ];
  vi.mocked(api.pickAgentProjectDirectory).mockResolvedValue({
    path: "/projects/new",
    suggestedName: "new",
    environment: project.environment,
  });

  await render();
  await addProject("Ajouter un projet");
  await click("Choisir un dossier…", dialog());
  await click("Groupe", dialog());
  // The other machine's group stays visible but cannot be chosen.
  expect(
    [...document.querySelectorAll('[role="option"]')]
      .filter((option) => option.getAttribute("aria-disabled") !== "true")
      .map((option) => option.textContent),
  ).toEqual(["Aucun", "Local"]);
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(3);
  await chooseOption("Local");
  await click("Enregistrer", dialog());

  await vi.waitFor(() => expect(dialog()).toBeNull());
  const saved = vi.mocked(api.saveAgentProject).mock.calls[0][0];
  expect(api.saveAgentProjectGroup).toHaveBeenCalledExactlyOnceWith({
    id: "local",
    name: "Local",
    projectIds: ["p1", saved.id],
  });
});

it("adds an existing project picked again to the chosen group", async () => {
  data.projects.push({
    ...project,
    id: "p2",
    name: "Other",
    path: "/projects/other",
  });
  data.groups = [
    { id: "local", name: "Local", projectIds: ["p1"], groupProjectId: null },
  ];
  vi.mocked(api.pickAgentProjectDirectory).mockResolvedValue({
    path: "/projects/other",
    suggestedName: "other",
    environment: project.environment,
  });

  await render();
  await addProject("Ajouter un projet");
  await click("Choisir un dossier…", dialog());
  await click("Groupe", dialog());
  await chooseOption("Local");
  await click("Enregistrer", dialog());

  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(api.saveAgentProjectGroup).toHaveBeenCalledExactlyOnceWith({
    id: "local",
    name: "Local",
    projectIds: ["p1", "p2"],
  });
  expect(api.saveAgentProject).not.toHaveBeenCalled();
});

it("shows the main checkout's live branch on its session cards", async () => {
  const detached = {
    ...project,
    id: "p2",
    name: "Detached",
    path: "/worktrees/detached",
  };
  data.projects.push(detached);
  vi.mocked(api.listAgentBranches).mockResolvedValue([
    { projectId: "p1", branch: "feature" },
    { projectId: "p2", branch: "HEAD @ ccccccc" },
  ]);
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: [
      {
        repositoryProjectId: "p1",
        projectIds: ["p1", "p2"],
        worktrees: [
          {
            path: project.path,
            head: "a".repeat(40),
            branch: "main",
            projectIds: ["p1"],
          },
          {
            path: detached.path,
            head: "d".repeat(40),
            branch: null,
            projectIds: ["p2"],
          },
          {
            path: "/worktrees/fix",
            head: "b".repeat(40),
            branch: null,
            projectIds: [],
          },
        ],
      },
    ],
    complete: true,
    missingProjectIds: [],
  });

  await render();

  await vi.waitFor(() =>
    expect(
      [...container.querySelectorAll(".agent-priority-branch")].map(
        (branch) => branch.textContent,
      ),
    ).toContain("feature"),
  );
  expect(button("Soreno").getAttribute("aria-current")).toBe("page");
  // Only linked checkouts are tree nodes; a detached one names its HEAD and folder.
  expect(
    [...container.querySelectorAll(".agent-worktree-select")].map(
      (row) => row.textContent,
    ),
  ).toEqual([
    "HEAD détachéeccccccc · detached",
    "HEAD détachéebbbbbbb · fix · pas encore ouvert",
  ]);
  await click("Replier le projet · Soreno");
  expect(container.querySelector(".agent-worktree-select")).toBeNull();
});

it("keeps existing worktrees visible while refreshing after adding a project", async () => {
  const groups: AgentProjectWorktreeGroup[] = [
    {
      repositoryProjectId: "p1",
      projectIds: ["p1"],
      worktrees: [
        {
          path: project.path,
          head: "a".repeat(40),
          branch: "main",
          projectIds: ["p1"],
        },
        {
          path: "/worktrees/feature",
          head: "b".repeat(40),
          branch: "feature",
          projectIds: [],
        },
      ],
    },
  ];
  const finish = deferred<Awaited<ReturnType<typeof api.listAgentWorktrees>>>();
  vi.mocked(api.listAgentWorktrees)
    .mockResolvedValueOnce({ groups, complete: true, missingProjectIds: [] })
    .mockImplementationOnce(() => finish.promise);
  vi.mocked(api.pickAgentProjectDirectory).mockResolvedValue({
    path: "/projects/second",
    suggestedName: "second",
    environment: project.environment,
  });

  await render();
  await vi.waitFor(() => expect(button("feature")).not.toBeNull());
  await addProject("Ajouter un projet");
  await input("Nom affiché", "Second project");
  await click("Choisir un dossier…", dialog());
  await click("Enregistrer", dialog());
  await vi.waitFor(() => expect(dialog()).toBeNull());

  expect(button("feature")).not.toBeNull();
  expect(projectNames()).toEqual(["Soreno", "Second project"]);
  expect(api.listAgentWorktrees).toHaveBeenCalledTimes(2);

  await act(async () =>
    finish.resolve({ groups, complete: true, missingProjectIds: [] }),
  );
});

it("creates a worktree directly from the project row", async () => {
  await render();

  await click("Créer un worktree · Soreno");
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  expect(gitApi.readGitRepository).toHaveBeenCalledWith("p1");
  expect(field("Dossier parent").value).toBe("/projects");
  expect(field("Dossier du worktree").value).toBe("soreno-worktree");

  await input("Branche", "feature/sidebar");
  expect(field("Dossier du worktree").value).toBe("soreno-feature-sidebar");
  await click("Créer un worktree", dialog());

  expect(gitApi.createGitWorktree).toHaveBeenCalledWith(
    "p1",
    expect.objectContaining({
      name: "Soreno · feature/sidebar",
      parentPath: "/projects",
      folderName: "soreno-feature-sidebar",
      branch: "feature/sidebar",
      remote: false,
      createBranch: true,
      version: "v1",
    }),
  );
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(projectNames()).toContain("Soreno · feature/sidebar");
});

it("notifies structured Git errors in the quick worktree flow without raw details", async () => {
  vi.mocked(gitApi.readGitRepository).mockRejectedValueOnce({
    code: "readFailed",
    message: "Lecture Git impossible.",
  });

  await render();
  await click("Créer un worktree · Soreno");
  await vi.waitFor(() =>
    expect(getNotifications()).toContainEqual(
      expect.objectContaining({
        message: "L’opération a échoué. Réessayez.",
        tone: "error",
      }),
    ),
  );
  expect(container.textContent).not.toContain("Lecture Git impossible.");
  expect(container.textContent).not.toContain("[Git/readFailed]");

  await click("Créer un worktree · Soreno");
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  expect(getNotifications()).toEqual([]);
  await input("Branche", "feature/error");
  vi.mocked(gitApi.createGitWorktree).mockRejectedValueOnce({
    code: "createFailed",
    message: "Création Git impossible.",
  });
  await click("Créer un worktree", dialog());

  await vi.waitFor(() =>
    expect(getNotifications()).toContainEqual(
      expect.objectContaining({
        message: "L’opération a échoué. Réessayez.",
        tone: "error",
      }),
    ),
  );
  expect(dialog()).not.toBeNull();
  expect(dialog().textContent).not.toContain("Création Git impossible.");
  expect(getNotifications().some((item) => item.message.includes("Git/"))).toBe(
    false,
  );
});

it("does not open a delayed quick-worktree dialog after being hidden", async () => {
  const repository = await gitApi.readGitRepository("p1");
  const finish = deferred<typeof repository>();
  vi.mocked(gitApi.readGitRepository).mockReturnValueOnce(finish.promise);

  await render();
  await click("Créer un worktree · Soreno");
  expect(button("Créer un worktree · Soreno").getAttribute("aria-busy")).toBe(
    "true",
  );
  await render(true);
  await act(async () => finish.resolve(repository));

  expect(dialog()).toBeNull();
  await render(false);
  expect(dialog()).toBeNull();
});

it("closes a created quick worktree after its mutation reload fails", async () => {
  await render();
  await click("Créer un worktree · Soreno");
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  await input("Branche", "feature/reload-failure");
  vi.mocked(api.loadAgentWorkspace).mockRejectedValueOnce(
    new Error("Reload failed"),
  );

  await click("Créer un worktree", dialog());

  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(gitApi.createGitWorktree).toHaveBeenCalledTimes(1);
  expect(projectNames()).toContain("Soreno · feature/reload-failure");
});

it("keeps a newly created worktree out of the project root while regrouping", async () => {
  const created = {
    ...project,
    id: "created-worktree",
    name: "Created worktree",
    path: "/worktrees/created",
  };
  const groups: AgentProjectWorktreeGroup[] = [
    {
      repositoryProjectId: "p1",
      projectIds: ["p1"],
      worktrees: [
        {
          path: project.path,
          head: "a".repeat(40),
          branch: "main",
          projectIds: ["p1"],
        },
      ],
    },
  ];
  const finish = deferred<Awaited<ReturnType<typeof api.listAgentWorktrees>>>();
  vi.mocked(api.listAgentWorktrees)
    .mockResolvedValueOnce({ groups, complete: true, missingProjectIds: [] })
    .mockImplementationOnce(() => finish.promise);
  setGitPanelContainer(document.createElement("div"));
  document.body.append(gitPanelContainer);

  await render(false, null, gitPanelContainer);
  await vi.waitFor(() =>
    expect(api.listAgentWorktrees).toHaveBeenCalledTimes(1),
  );
  data.projects.push(created);
  await click("Signaler le worktree créé", gitPanelContainer);
  await vi.waitFor(() =>
    expect(api.listAgentWorktrees).toHaveBeenCalledTimes(2),
  );

  expect(projectNames()).toEqual(["Soreno"]);
  expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1);
  expect(container.textContent).toContain("created");

  await act(async () =>
    finish.resolve({
      groups: [
        {
          ...groups[0],
          projectIds: ["p1", created.id],
          worktrees: [
            ...groups[0].worktrees,
            {
              path: created.path,
              head: "b".repeat(40),
              branch: "created",
              projectIds: [created.id],
            },
          ],
        },
      ],
      complete: true,
      missingProjectIds: [],
    }),
  );
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1),
  );
});

it("does not erase a worktree cache before the initial workspace load completes", async () => {
  const cached = JSON.stringify({ scope: "cached", groups: [] });
  localStorage.setItem(worktreeCacheKey, cached);
  vi.mocked(api.loadAgentWorkspace).mockImplementationOnce(
    () => new Promise(() => {}),
  );

  await render();

  expect(localStorage.getItem(worktreeCacheKey)).toBe(cached);
});

it("shows a matching cached grouping while refreshing topology", async () => {
  const { linked, groups } = addTestWorktree();
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups,
    complete: true,
    missingProjectIds: [],
  });
  await render();
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1),
  );
  await act(async () => root.render(null));

  const refresh = deferred<AgentProjectWorktreeSnapshot>();
  vi.mocked(api.listAgentWorktrees).mockReturnValueOnce(refresh.promise);
  await render();
  expect(projectNames()).toEqual(["Soreno"]);
  expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1);
  expect(container.querySelector(".agent-project-list.is-loading")).toBeNull();
  expect(
    container.querySelector(".agent-project-list")?.getAttribute("aria-busy"),
  ).toBe("true");

  await click("Test");
  await act(async () =>
    refresh.resolve({
      groups: [{ ...groups[0], repositoryProjectId: linked.id }],
      complete: false,
      missingProjectIds: [],
    }),
  );
  expect(projectNames()).toEqual(["Soreno"]);
  expect(button("Test").getAttribute("aria-current")).toBe("page");
});

it("keeps cached groups when only the SSH connection state changed", async () => {
  const { groups } = addTestWorktree();
  cacheWorktrees({ ...data, disconnectedProjectIds: [] }, groups);
  data.disconnectedProjectIds = ["p2"];
  const refresh = deferred<AgentProjectWorktreeSnapshot>();
  vi.mocked(api.listAgentWorktrees).mockReturnValueOnce(refresh.promise);

  await render();
  expect(projectNames()).toEqual(["Soreno"]);
  expect(container.querySelector(".agent-project-list.is-loading")).toBeNull();
  expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1);
  expect(
    container.querySelector(".agent-project-list")?.getAttribute("aria-busy"),
  ).toBe("true");

  await act(async () => refresh.reject(new Error("offline")));
  await vi.waitFor(() => expect(projectNames()).toEqual(["Soreno"]));
  expect(
    container.querySelector(".agent-project-list")?.hasAttribute("aria-busy"),
  ).toBe(false);
});

it("reveals a cold incomplete grouping instead of spinning forever", async () => {
  const { groups } = addTestWorktree();
  vi.mocked(api.listAgentWorktrees).mockResolvedValueOnce({
    groups,
    complete: false,
    missingProjectIds: [],
  });

  await render();
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1),
  );
  expect(projectNames()).toEqual(["Soreno"]);
  expect(
    container.querySelector('.agent-project-list > [role="status"]'),
  ).toBeNull();
  expect(localStorage.getItem(worktreeCacheKey)).toBeNull();
});

it.each([
  { label: "retains", complete: false, names: ["Soreno"], worktrees: 1 },
  {
    label: "replaces",
    complete: true,
    names: ["Soreno", "Test workspace"],
    worktrees: 0,
  },
])(
  "$label matching cached groups after an empty refresh (complete: $complete)",
  async ({ complete, names, worktrees }) => {
    const { groups } = addTestWorktree();
    cacheWorktrees(data, groups);
    vi.mocked(api.listAgentWorktrees).mockResolvedValueOnce({
      groups: [],
      complete,
      missingProjectIds: [],
    });

    await render();
    await vi.waitFor(() => {
      expect(projectNames()).toEqual(names);
      expect(container.querySelectorAll(".agent-worktree")).toHaveLength(
        worktrees,
      );
    });
    if (!complete)
      expect(
        container.querySelector('.agent-project-list > [role="status"]'),
      ).toBeNull();
    expect(JSON.parse(localStorage.getItem(worktreeCacheKey)!).groups).toEqual(
      complete ? [] : groups,
    );
  },
);

it("keeps a repository collapsed when a former child project was collapsed", async () => {
  const wslProject = {
    ...project,
    environment: { kind: "wsl" as const, distribution: "Ubuntu" },
  };
  const linked = {
    ...wslProject,
    id: "p2",
    name: "Test workspace",
    path: "/worktrees/test",
  };
  data.projects = [wslProject, linked];
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups(linked.path, "Test"),
    complete: true,
    missingProjectIds: [],
  });
  localStorage.setItem(
    "soreno.agents.collapsed-projects.v1",
    JSON.stringify(["p2"]),
  );

  await render();
  await vi.waitFor(() =>
    expect(
      button("Déplier le projet · Soreno").getAttribute("aria-expanded"),
    ).toBe("false"),
  );
  expect(() => button("Test")).toThrow("Missing button: Test");
  await vi.waitFor(() =>
    expect(
      new Set(
        JSON.parse(
          localStorage.getItem("soreno.agents.collapsed-projects.v1")!,
        ),
      ),
    ).toEqual(new Set(["p1", "p2"])),
  );

  await click("Déplier le projet · Soreno");
  expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1);
  expect(button("Test").title).toBe(linked.path);
  expect(
    JSON.parse(localStorage.getItem("soreno.agents.collapsed-projects.v1")!),
  ).toEqual([]);
});

it("opens an external worktree once while backend group data stays stale", async () => {
  const { groups } = addTestWorktree();
  groups[0].worktrees.push({
    path: "/worktrees/review",
    head: "c".repeat(40),
    branch: "Review",
    projectIds: [],
  });
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups,
    complete: true,
    missingProjectIds: [],
  });

  await render();
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".agent-worktree")).toHaveLength(2),
  );
  expect(projectNames()).toEqual(["Soreno"]);

  await click("Review");
  await vi.waitFor(() => expect(api.saveAgentProject).toHaveBeenCalledTimes(1));
  expect(api.saveAgentProject).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "Review",
      path: "/worktrees/review",
      environment: project.environment,
    }),
  );
  await vi.waitFor(() =>
    expect(
      container.querySelector(
        '.agent-project-select[aria-current="page"] .agent-project-name',
      )?.textContent,
    ).toBe("Review"),
  );

  await click("Review");
  expect(api.saveAgentProject).toHaveBeenCalledTimes(1);
});

async function renderExternalWorktree(gitPanel?: HTMLElement) {
  vi.mocked(api.listAgentWorktrees)
    .mockResolvedValueOnce({
      groups: [
        {
          repositoryProjectId: "p1",
          projectIds: ["p1"],
          worktrees: [
            {
              path: project.path,
              head: "a".repeat(40),
              branch: "main",
              projectIds: ["p1"],
            },
            {
              path: "/worktrees/nightly",
              head: "b".repeat(40),
              branch: "nuit/2026-09-28",
              projectIds: [],
            },
          ],
        },
      ],
      complete: true,
      missingProjectIds: [],
    })
    .mockImplementation(() => new Promise(() => {}));
  await render(false, null, gitPanel);
  await vi.waitFor(() =>
    expect(container.textContent).toContain("pas encore ouvert"),
  );
}

it("reuses the saved external worktree when retrying after a failed workspace reload", async () => {
  await renderExternalWorktree();
  vi.mocked(api.loadAgentWorkspace).mockRejectedValueOnce(
    new Error("Reload failed"),
  );

  await click("nuit/2026-09-28");
  expect(data.projects).toHaveLength(2);
  expect(container.textContent).toContain("pas encore ouvert");

  await click("nuit/2026-09-28");
  expect(api.saveAgentProject).toHaveBeenCalledTimes(1);
  expect(data.projects).toHaveLength(2);
  expect(button("nuit/2026-09-28").getAttribute("aria-current")).toBe("page");
  expect(projectNames()).toEqual(["Soreno"]);
});

it("allows retrying an external worktree when saving the project failed", async () => {
  await renderExternalWorktree();
  vi.mocked(api.saveAgentProject).mockRejectedValueOnce(
    new Error("Save failed"),
  );

  await click("nuit/2026-09-28");
  expect(data.projects).toHaveLength(1);
  await click("nuit/2026-09-28");
  expect(data.projects).toHaveLength(2);
  expect(button("nuit/2026-09-28").getAttribute("aria-current")).toBe("page");
});

it("passively resumes a project known only to the topology without overwriting its settings", async () => {
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups("/actual/feature", "feature"),
    complete: true,
    missingProjectIds: [],
  });
  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("pas encore ouvert"),
  );
  data.projects.push({
    ...project,
    id: "p2",
    name: "Custom name",
    path: "/symlink/feature",
  });
  data.sessions.push({
    ...session,
    id: "s3",
    projectId: "p2",
    name: "Feature agent",
  });

  await click("feature");
  expect(api.saveAgentProject).not.toHaveBeenCalled();
  expect(button("feature").getAttribute("aria-current")).toBe("page");
  expect(button("Feature agent").getAttribute("aria-current")).toBe("page");
  expect(api.startAgentSession).not.toHaveBeenCalled();
});

async function renderManualWorktreeGroup() {
  const feature = {
    ...project,
    id: "p2",
    name: "Feature",
    path: "/worktrees/feature",
  };
  data.projects = [feature];
  data.sessions = [];
  data.statuses = [];
  data.groups = [
    { id: "local", name: "Local", projectIds: ["p2"], groupProjectId: null },
  ];
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups(feature.path, "feature"),
    complete: true,
    missingProjectIds: [],
  });
  setGitPanelContainer(document.createElement("div"));
  document.body.append(gitPanelContainer);
  const onPanelChange = vi.fn();
  await render(false, null, gitPanelContainer, true, onPanelChange);
  await vi.waitFor(() =>
    expect(container.textContent).toContain("pas encore ouvert"),
  );
  data.projects.push(project);
  data.sessions.push(session);
  return onPanelChange;
}

it("passively resumes the main checkout after migrating its manual group", async () => {
  await renderManualWorktreeGroup();
  vi.mocked(api.listAgentBranches).mockResolvedValue([
    { projectId: "p1", branch: "fresh-main" },
  ]);

  await click("main");

  expect(api.saveAgentProjectGroup).toHaveBeenCalledExactlyOnceWith({
    id: "local",
    name: "Local",
    projectIds: ["p1"],
  });
  expect(button("Pi notes").getAttribute("aria-current")).toBe("page");
  expect(api.startAgentSession).not.toHaveBeenCalled();
  expect(api.saveAgentProject).not.toHaveBeenCalled();
  await vi.waitFor(() => {
    expect(container.querySelector(".agent-priority-branch")?.textContent).toBe(
      "fresh-main",
    );
    expect(
      container.querySelector(".agent-project-list")?.hasAttribute("aria-busy"),
    ).toBe(false);
  });
});

it("keeps the default project's editor and welcome when navigation is refused after migration", async () => {
  const onPanelChange = await renderManualWorktreeGroup();
  const panel = gitPanelContainer.querySelector(".agent-git-panel");
  expect(panel?.textContent).toContain("Feature");
  runtime.projectNavigationPrepare.mockResolvedValueOnce(false);

  await click("main");

  expect(runtime.projectNavigationPrepare).toHaveBeenCalledOnce();
  expect(gitPanelContainer.querySelector(".agent-git-panel")).toBe(panel);
  expect(panel?.textContent).toContain("Feature");
  expect(
    gitPanelContainer.querySelector('[data-active-agent=""]'),
  ).not.toBeNull();
  expect(onPanelChange).not.toHaveBeenCalled();
});

it("keeps Kanban open when an external worktree finishes reloading", async () => {
  await renderExternalWorktree();
  const reload = deferred<WorkspaceData>();
  vi.mocked(api.loadAgentWorkspace).mockReturnValueOnce(reload.promise);
  await click("nuit/2026-09-28");
  await requestKanban(true);
  await act(async () => reload.resolve(structuredClone(data)));

  expect(container.querySelector<HTMLElement>(".agent-kanban")?.hidden).toBe(
    false,
  );
  await requestKanban(false);
  expect(button("Soreno").getAttribute("aria-current")).toBe("page");
});

it("keeps Kanban open when a worktree reload finishes during its discard prompt", async () => {
  setGitPanelContainer(document.createElement("div"));
  document.body.append(gitPanelContainer);
  await renderExternalWorktree(gitPanelContainer);
  const reload = deferred<WorkspaceData>();
  const discard = deferred<boolean>();
  vi.mocked(api.loadAgentWorkspace).mockReturnValueOnce(reload.promise);
  runtime.projectNavigationPrepare.mockReturnValue(discard.promise);

  await click("nuit/2026-09-28");
  await requestKanban(true);
  expect(runtime.projectNavigationPrepare).toHaveBeenCalledOnce();
  await act(async () => reload.resolve(structuredClone(data)));
  await act(async () => discard.resolve(true));

  expect(container.querySelector<HTMLElement>(".agent-kanban")?.hidden).toBe(
    false,
  );
  await requestKanban(false);
  expect(button("Soreno").getAttribute("aria-current")).toBe("page");
});

it("cancels the pending main checkout when hidden during group migration", async () => {
  const onPanelChange = await renderManualWorktreeGroup();
  const migration = deferred<void>();
  const save = vi.mocked(api.saveAgentProjectGroup).getMockImplementation()!;
  vi.mocked(api.saveAgentProjectGroup).mockImplementationOnce(async (input) => {
    await migration.promise;
    return save(input);
  });
  await click("main");
  await render(true, null, gitPanelContainer, true, onPanelChange);
  await act(async () => migration.resolve());
  await render(false, null, gitPanelContainer, true, onPanelChange);

  expect(gitPanelContainer.textContent).toContain("Feature");
  expect(
    gitPanelContainer.querySelector('[data-active-agent=""]'),
  ).not.toBeNull();
  expect(onPanelChange).not.toHaveBeenCalled();
});

it("keeps an opened external worktree under its repository before the next topology read", async () => {
  await renderExternalWorktree();
  const reload = deferred<WorkspaceData>();
  vi.mocked(api.loadAgentWorkspace).mockReturnValueOnce(reload.promise);
  const target = button("nuit/2026-09-28");
  target.focus();
  expect(document.activeElement).toBe(target);
  await click("nuit/2026-09-28");
  expect(document.activeElement).toBe(target);
  expect(container.textContent).toContain("nuit/2026-09-28");
  expect(projectNames()).toEqual(["Soreno"]);

  await act(async () => reload.resolve(structuredClone(data)));
  await vi.waitFor(() =>
    expect(
      container.querySelector('.agent-worktree-select[aria-current="page"]')
        ?.textContent,
    ).toBe("nuit/2026-09-28"),
  );

  expect(document.activeElement).toBe(target);
  expect(projectNames()).toEqual(["Soreno"]);
  expect(container.textContent).not.toContain("pas encore ouvert");
});

it("removes a worktree immediately without reloading the rail during navigation", async () => {
  const { groups: oldGroups } = addTestWorktree();
  cacheWorktrees(data, oldGroups);
  type WorktreeSnapshot = Awaited<ReturnType<typeof api.listAgentWorktrees>>;
  const finishNew = deferred<WorktreeSnapshot>();
  const finishReload = deferred<WorkspaceData>();
  vi.mocked(api.listAgentWorktrees)
    .mockResolvedValueOnce({
      groups: oldGroups,
      complete: true,
      missingProjectIds: [],
    })
    .mockImplementationOnce(() => finishNew.promise);
  vi.mocked(api.loadAgentWorkspace)
    .mockResolvedValueOnce(structuredClone(data))
    .mockImplementationOnce(() => finishReload.promise);

  await render();
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1),
  );
  let showedLoading = false;
  const observer = new MutationObserver(() => {
    if (container.textContent?.includes("Chargement des projets…"))
      showedLoading = true;
  });
  observer.observe(container, { childList: true, subtree: true });

  await action("Test", "Supprimer le worktree");
  expect(dialog().textContent).toContain(
    "les commits non fusionnés seront supprimés",
  );
  await click("Supprimer le worktree", dialog());
  await vi.waitFor(() =>
    expect(api.loadAgentWorkspace).toHaveBeenCalledTimes(2),
  );
  await act(async () => finishReload.resolve(structuredClone(data)));
  await vi.waitFor(() =>
    expect(api.listAgentWorktrees).toHaveBeenCalledTimes(3),
  );
  await act(async () =>
    finishNew.resolve({ groups: [], complete: false, missingProjectIds: [] }),
  );
  observer.disconnect();

  expect(showedLoading).toBe(false);
  expect(projectNames()).toEqual(["Soreno"]);
  expect(container.textContent).not.toContain("Test workspace");
  expect(gitApi.removeGitWorktree).toHaveBeenCalledWith(
    "p1",
    oldGroups[0].worktrees[1],
  );
  const reads = vi.mocked(api.listAgentWorktrees).mock.calls.length;
  await click("Soreno");
  expect(api.listAgentWorktrees).toHaveBeenCalledTimes(reads);
});

it("deletes an external worktree without registering it first", async () => {
  let groups: AgentProjectWorktreeGroup[] = [
    {
      repositoryProjectId: "p1",
      projectIds: ["p1"],
      worktrees: [
        {
          path: project.path,
          head: "a".repeat(40),
          branch: "main",
          projectIds: ["p1"],
        },
        {
          path: "/worktrees/review",
          head: "b".repeat(40),
          branch: "review",
          projectIds: [],
        },
      ],
    },
  ];
  vi.mocked(api.listAgentWorktrees).mockImplementation(async () => ({
    groups: structuredClone(groups),
    complete: true,
    missingProjectIds: [],
  }));
  vi.mocked(gitApi.removeGitWorktree).mockImplementationOnce(async () => {
    groups = [{ ...groups[0], worktrees: groups[0].worktrees.slice(0, 1) }];
    return { oid: null, message: "Worktree supprimé.", warning: null };
  });

  await render();
  await vi.waitFor(() => expect(container.textContent).toContain("review"));
  await action("review", "Supprimer le worktree");
  await click("Supprimer le worktree", dialog());

  await vi.waitFor(() =>
    expect(container.textContent).not.toContain("pas encore ouvert"),
  );
  expect(gitApi.removeGitWorktree).toHaveBeenCalledWith(
    "p1",
    expect.objectContaining({
      path: "/worktrees/review",
      head: "b".repeat(40),
      branch: "review",
    }),
  );
  expect(api.saveAgentProject).not.toHaveBeenCalled();
});

it("notifies a dirty-worktree GitError in the active locale and keeps the confirmation open", async () => {
  const groups: AgentProjectWorktreeGroup[] = [
    {
      repositoryProjectId: "p1",
      projectIds: ["p1"],
      worktrees: [
        {
          path: project.path,
          head: "a".repeat(40),
          branch: "main",
          projectIds: ["p1"],
        },
        {
          path: "/worktrees/dirty",
          head: "b".repeat(40),
          branch: "dirty",
          projectIds: [],
        },
      ],
    },
  ];
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups,
    complete: true,
    missingProjectIds: [],
  });
  vi.mocked(gitApi.removeGitWorktree).mockRejectedValueOnce({
    code: "dirty",
    message:
      "Git refuse de supprimer ce worktree car il contient des changements locaux.",
  });

  await render();
  await vi.waitFor(() => expect(container.textContent).toContain("dirty"));
  await action("dirty", "Supprimer le worktree");
  await click("Supprimer le worktree", dialog());

  await vi.waitFor(() =>
    expect(getNotifications()).toContainEqual(
      expect.objectContaining({
        message: agentStringsForLocale("fr-FR").operationDirtyRepository,
        tone: "error",
      }),
    ),
  );
  expect(dialog()).not.toBeNull();
  expect(dialog().textContent).not.toContain("changements locaux");
  expect(container.textContent).toContain("dirty");
});

it("closes and forgets a removed worktree while surfacing a branch warning", async () => {
  const linked = {
    ...project,
    id: "p2",
    name: "Warning",
    path: "/worktrees/warning",
  };
  data.projects.push(linked);
  let groups = linkedWorktreeGroups(linked.path, "warning");
  vi.mocked(api.listAgentWorktrees).mockImplementation(async () => ({
    groups: structuredClone(groups),
    complete: true,
    missingProjectIds: [],
  }));
  vi.mocked(gitApi.removeGitWorktree).mockImplementationOnce(async () => {
    data.projects = data.projects.filter((item) => item.id !== "p2");
    groups = [
      {
        ...groups[0],
        projectIds: ["p1"],
        worktrees: groups[0].worktrees.slice(0, 1),
      },
    ];
    return {
      oid: null,
      message: "Worktree supprimé.",
      warning: "La branche warning subsiste.",
    };
  });

  await render();
  await vi.waitFor(() => expect(container.textContent).toContain("warning"));
  await action("warning", "Supprimer le worktree");
  await click("Supprimer le worktree", dialog());

  await vi.waitFor(() =>
    expect(
      document.querySelector('[role="dialog"], [role="alertdialog"]'),
    ).toBeNull(),
  );
  expect(projectNames()).toEqual(["Soreno"]);
  expect(container.querySelectorAll(".agent-worktree")).toHaveLength(0);
  expect(getNotifications()).toEqual([
    expect.objectContaining({
      message: "La branche warning subsiste.",
      tone: "warning",
    }),
  ]);
});

it("stops the worktree sessions, then merges its current commit from the project menu", async () => {
  const linked = {
    ...project,
    id: "p2",
    name: "Feature",
    path: "/worktrees/feature",
  };
  data.projects.push(linked);
  data.sessions.push({ ...session, id: "s3", projectId: "p2", name: "Agent" });
  data.statuses.push({ sessionId: "s3", state: "running", exitCode: null });
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups(linked.path, "feature"),
    complete: true,
    missingProjectIds: [],
  });
  // A commit made after the rail's last topology poll, e.g. a resolved conflict.
  const committed = {
    path: linked.path,
    head: "c".repeat(40),
    branch: "feature",
  };
  vi.mocked(gitApi.readGitWorktrees).mockResolvedValue([
    { path: project.path, head: "a".repeat(40), branch: "main" },
    committed,
  ]);
  vi.mocked(gitApi.mergeGitWorktree).mockResolvedValueOnce({
    oid: null,
    message: "Worktree fusionné et supprimé.",
    warning: null,
  });

  await render();
  await vi.waitFor(() => expect(container.textContent).toContain("feature"));
  await action("feature", "Fusionner dans main et supprimer");
  expect(dialog().textContent).toContain(
    "La session active de ce worktree sera d’abord arrêtée.",
  );
  await click("Arrêter les sessions et fusionner", dialog());

  await vi.waitFor(() => expect(gitApi.mergeGitWorktree).toHaveBeenCalled());
  expect(api.stopAgentSession).toHaveBeenCalledExactlyOnceWith("s3");
  expect(
    vi.mocked(api.stopAgentSession).mock.invocationCallOrder[0],
  ).toBeLessThan(
    vi.mocked(gitApi.readGitWorktrees).mock.invocationCallOrder[0],
  );
  expect(gitApi.mergeGitWorktree).toHaveBeenCalledWith("p1", committed, "main");
});

it("confirms the chosen conflict agent before launch and lets the user retry with another agent", async () => {
  rememberSelection("s2");
  const linked = {
    ...project,
    id: "p2",
    name: "Feature",
    path: "/worktrees/feature",
  };
  data.projects.push(linked);
  data.sessions.push({
    ...session,
    id: "s3",
    projectId: "p2",
    name: "Agent",
    executable: "claude",
    createdAt: "2026-02-01T00:00:00Z",
  });
  data.statuses.push({ sessionId: "s3", state: "exited", exitCode: 0 });
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups(linked.path, "feature"),
    complete: true,
    missingProjectIds: [],
  });
  const mergeConflict = { code: "mergeConflict", message: "conflits" };
  vi.mocked(gitApi.mergeGitWorktree)
    .mockRejectedValueOnce(mergeConflict)
    .mockRejectedValueOnce(mergeConflict);
  vi.mocked(api.startAgentSession).mockRejectedValueOnce(
    new Error("préparation SSH impossible"),
  );
  // As NotificationCenter does: the clicked notification goes away before its action runs.
  const resolveWithAgent = async () => {
    const notification = await vi.waitFor(() => {
      const found = getNotifications().find(
        ({ action }) => action?.label === "Résoudre avec un agent",
      );
      expect(found).toBeDefined();
      return found!;
    });
    // The agent must not open behind a modal confirmation.
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => {
      dismissNotification(notification.key);
      notification.action!.onAction();
    });
  };
  const merge = async () => {
    await action("feature", "Fusionner dans main et supprimer");
    await click("Fusionner dans main et supprimer", dialog());
  };

  await render();
  await vi.waitFor(() => expect(container.textContent).toContain("feature"));
  await merge();
  await resolveWithAgent();
  expect(container.textContent).toContain("feature");
  expect(button("Agent", dialog()).textContent).toBe("Codex");
  await click("Annuler", dialog());
  expect(dialog()).toBeNull();
  await nextAnimationFrame();
  await nextAnimationFrame();
  const repository = container.querySelector(
    '.agent-project[data-project-id="p1"] .agent-project-select',
  );
  expect(repository).not.toBeNull();
  expect(document.activeElement).toBe(repository);
  expect(api.saveAgentSession).not.toHaveBeenCalled();
  expect(api.startAgentSession).not.toHaveBeenCalled();

  await merge();
  await resolveWithAgent();
  await click("Démarrer l’agent", dialog());
  await vi.waitFor(() => expect(api.deleteAgentSession).toHaveBeenCalledOnce());
  const [failedId] = vi.mocked(api.startAgentSession).mock.calls[0];
  expect(api.deleteAgentSession).toHaveBeenCalledWith(failedId);
  expect(data.sessions.some(({ id }) => id === failedId)).toBe(false);

  await resolveWithAgent();
  await click("Agent", dialog());
  await chooseOption("Chat (OMP)");
  expect(api.startAgentSession).toHaveBeenCalledTimes(1);
  await click("Démarrer l’agent", dialog());

  await vi.waitFor(() =>
    expect(api.startAgentSession).toHaveBeenCalledWith(
      expect.any(String),
      undefined,
      undefined,
      expect.stringMatching(/feature[\s\S]*main/),
      undefined,
    ),
  );
  const [sessionId] = vi.mocked(api.startAgentSession).mock.calls[1];
  expect(sessionId).not.toBe(failedId);
  expect(api.saveAgentSession).toHaveBeenCalledWith(
    expect.objectContaining({
      id: sessionId,
      projectId: "p2",
      executable: "omp-conversation",
      kind: "conversation",
      name: "Conflits · Chat (OMP)",
    }),
  );
  expect(
    getNotifications().some(
      ({ action }) => action?.label === "Résoudre avec un agent",
    ),
  ).toBe(false);
});

it("names a peer after its renamed session unless its OMP title is ambiguous", async () => {
  const titled = (
    id: string,
    customName: string | null,
    provider: "omp" | "claude" = "omp",
  ) => {
    data.sessions.push({
      ...session,
      id,
      kind: provider === "omp" ? "conversation" : "terminal",
      executable: provider === "omp" ? "omp-conversation" : provider,
      customName,
    });
    data.statuses.push({
      ...data.statuses[0],
      sessionId: id,
      conversation: {
        provider,
        sessionId: `${provider}-${id}`,
        sessionFile: null,
        name: "Titre OMP",
      },
    });
  };
  const shownPeer = () =>
    container
      .querySelector('[data-conversation="chat-1"]')!
      .getAttribute("data-peer-name");
  titled("chat-1", null);
  titled("chat-2", "Avant");
  titled("claude-1", null, "claude");
  rememberSelection("chat-1");
  await render();
  expect(shownPeer()).toBe("Avant");

  await action("Avant", "Renommer la session");
  await input("Nom", "Après");
  await click("Enregistrer", dialog());
  expect(shownPeer()).toBe("Après");

  titled("chat-3", "Autre");
  await act(async () => root.render(null));
  await render();
  expect(shownPeer()).toBe("Titre OMP");
});

it("forgets a worktree only in its repository group", async () => {
  const first = {
    ...project,
    id: "p2",
    name: "First target",
    path: "/shared/path",
  };
  const secondRepository = {
    ...project,
    id: "p3",
    name: "Other repository",
    path: "/projects/other",
  };
  const second = {
    ...project,
    id: "p4",
    name: "Second target",
    path: "/shared/path",
  };
  data.projects.push(first, secondRepository, second);
  let groups: AgentProjectWorktreeGroup[] = [
    {
      repositoryProjectId: "p1",
      projectIds: ["p1", "p2"],
      worktrees: [
        {
          path: project.path,
          head: "a".repeat(40),
          branch: "main",
          projectIds: ["p1"],
        },
        {
          path: "/shared/path",
          head: "b".repeat(40),
          branch: "first-target",
          projectIds: ["p2"],
        },
      ],
    },
    {
      repositoryProjectId: "p3",
      projectIds: ["p3", "p4"],
      worktrees: [
        {
          path: secondRepository.path,
          head: "c".repeat(40),
          branch: "main",
          projectIds: ["p3"],
        },
        {
          path: "/shared/path",
          head: "d".repeat(40),
          branch: "second-target",
          projectIds: ["p4"],
        },
      ],
    },
  ];
  vi.mocked(api.listAgentWorktrees).mockImplementation(async () => ({
    groups: structuredClone(groups),
    complete: true,
    missingProjectIds: [],
  }));
  vi.mocked(gitApi.removeGitWorktree).mockImplementationOnce(async () => {
    data.projects = data.projects.filter((item) => item.id !== "p2");
    groups = [
      {
        ...groups[0],
        projectIds: ["p1"],
        worktrees: groups[0].worktrees.slice(0, 1),
      },
      groups[1],
    ];
    return { oid: null, message: "Worktree supprimé.", warning: null };
  });

  await render();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("second-target"),
  );
  await action("first-target", "Supprimer le worktree");
  await click("Supprimer le worktree", dialog());

  await vi.waitFor(() =>
    expect(container.textContent).not.toContain("first-target"),
  );
  expect(container.textContent).toContain("second-target");
});

it("uses the backend worktree association across WSL distribution casing for a Git-panel external callback", async () => {
  const repository = {
    ...project,
    environment: { kind: "wsl" as const, distribution: "Ubuntu-24.04" },
  };
  const linked = {
    ...repository,
    id: "p2",
    name: "Feature",
    path: "/symlink/feature",
    environment: { kind: "wsl" as const, distribution: "ubuntu-24.04" },
  };
  data.projects = [repository, linked];
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups("/actual/feature", "feature"),
    complete: true,
    missingProjectIds: [],
  });
  setGitPanelContainer(document.createElement("div"));
  document.body.append(gitPanelContainer);

  await render(false, null, gitPanelContainer);
  await vi.waitFor(() =>
    expect(container.querySelectorAll(".agent-worktree")).toHaveLength(1),
  );
  await click("Ouvrir le worktree Git", gitPanelContainer);

  expect(api.saveAgentProject).not.toHaveBeenCalled();
  expect(gitPanelContainer.textContent).toContain("Feature");
  expect(button("feature").getAttribute("aria-current")).toBe("page");
});

it("reloads the exact SSH owner for the active Git checkout rather than the repository key", async () => {
  const environment = {
    kind: "ssh" as const,
    distribution: null,
    ssh: {
      host: "server",
      user: "dev",
      port: 22,
      identityFile: "/repo-key",
      hostKey: null,
    },
  };
  const repository = { ...project, environment };
  const linked = {
    ...repository,
    id: "p2",
    name: "Repository key",
    path: "/actual/feature",
  };
  const active = {
    ...repository,
    id: "p4",
    name: "Active checkout",
    path: "/actual/active",
    environment: {
      ...environment,
      ssh: { ...environment.ssh, identityFile: "/other-key" },
    },
  };
  data.projects = [repository, linked, active];
  localStorage.setItem(
    "soreno.agents.selection.v1",
    JSON.stringify({ projectId: active.id, sessionId: null }),
  );
  const groups = linkedWorktreeGroups(linked.path, "feature");
  groups[0].projectIds.push("p3", active.id);
  groups[0].worktrees[1].projectIds.push("p3");
  groups[0].worktrees.push({
    path: active.path,
    head: "c".repeat(40),
    branch: "active",
    projectIds: [active.id],
  });
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups,
    complete: true,
    missingProjectIds: [],
  });
  setGitPanelContainer(document.createElement("div"));
  document.body.append(gitPanelContainer);
  await render(false, null, gitPanelContainer);
  await vi.waitFor(() =>
    expect(container.querySelector(".agent-worktree")).not.toBeNull(),
  );
  expect(gitPanelContainer.textContent).toContain(active.name);
  data.projects.push({
    ...linked,
    id: "p3",
    name: "Exact key",
    environment: active.environment,
  });
  data.sessions.push({
    ...session,
    id: "s3",
    projectId: "p3",
    name: "Feature agent",
  });

  await click("Ouvrir le worktree Git", gitPanelContainer);

  expect(gitPanelContainer.textContent).toContain("Exact key");
  expect(button("Feature agent").getAttribute("aria-current")).toBe("page");
  expect(api.startAgentSession).not.toHaveBeenCalled();
  expect(api.saveAgentProject).not.toHaveBeenCalled();
});

it("expands the repository parent when selecting a child worktree session", async () => {
  const linked = {
    ...project,
    id: "p2",
    name: "Feature",
    path: "/worktrees/feature",
  };
  data.projects.push(linked);
  data.sessions.push({
    ...session,
    id: "s3",
    projectId: "p2",
    name: "Feature agent",
  });
  data.statuses.push({ sessionId: "s3", state: "running", exitCode: null });
  vi.mocked(api.listAgentWorktrees).mockResolvedValue({
    groups: linkedWorktreeGroups(linked.path, "feature"),
    complete: true,
    missingProjectIds: [],
  });
  localStorage.setItem(
    "soreno.agents.selection.v1",
    JSON.stringify({ projectId: "p2", sessionId: "s3" }),
  );
  localStorage.setItem(
    "soreno.agents.collapsed-projects.v1",
    JSON.stringify(["p1"]),
  );

  await render();
  await vi.waitFor(() =>
    expect(
      button("Déplier le projet · Soreno").getAttribute("aria-expanded"),
    ).toBe("false"),
  );
  await click("Feature agent");

  expect(
    button("Replier le projet · Soreno").getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    JSON.parse(localStorage.getItem("soreno.agents.collapsed-projects.v1")!),
  ).toEqual([]);
});

it("shows the Kanban board on request while keeping terminals mounted", async () => {
  setGitPanelContainer(document.createElement("div"));
  document.body.append(gitPanelContainer);
  await render(false, null, gitPanelContainer);
  const terminal = container.querySelector<HTMLElement>(
    '[data-terminal="s1"]',
  )!;
  const gitPanel =
    gitPanelContainer.querySelector<HTMLElement>(".agent-git-panel")!;
  expect(gitPanel.hidden).toBe(false);
  const board = () =>
    container.querySelector<HTMLElement>('[data-testid="kanban-board"]');
  const boardPane = () => board()!.closest<HTMLElement>(".agent-kanban")!;
  runtime.projectNavigationPrepare.mockResolvedValueOnce(false);

  await requestKanban(true);
  expect(board()).toBeNull();
  expect(button("Soreno").getAttribute("aria-current")).toBe("page");

  await requestKanban(true);
  const openedBoard = board();
  expect(openedBoard).not.toBeNull();
  expect(boardPane().hidden).toBe(false);
  expect(
    container.querySelector('.agent-rail [aria-current="page"]'),
  ).toBeNull();
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(terminal.closest<HTMLElement>(".agent-terminal-stack")!.hidden).toBe(
    true,
  );
  expect(gitPanelContainer.querySelector(".agent-git-panel")).toBe(gitPanel);
  expect(gitPanel.hidden).toBe(true);
  expect(localStorage.getItem("soreno.agents.kanban.v1")).toBe("true");

  await click("Soreno");
  expect(board()).toBe(openedBoard);
  expect(boardPane().hidden).toBe(true);
  expect(button("Soreno").getAttribute("aria-current")).toBe("page");
  expect(container.querySelector('[data-terminal="s1"]')).toBe(terminal);
  expect(terminal.hidden).toBe(false);
  expect(gitPanelContainer.querySelector(".agent-git-panel")).toBe(gitPanel);
  expect(gitPanel.hidden).toBe(false);
  expect(localStorage.getItem("soreno.agents.kanban.v1")).toBe("false");
  expect(runtime.unmounts).not.toHaveBeenCalled();

  await requestKanban(true);
  expect(board()).toBe(openedBoard);
  expect(boardPane().hidden).toBe(false);

  await requestKanban(false);
  expect(boardPane().hidden).toBe(true);
  expect(button("Soreno").getAttribute("aria-current")).toBe("page");
  expect(terminal.hidden).toBe(false);
  expect(localStorage.getItem("soreno.agents.kanban.v1")).toBe("false");
});

it("mounts the Kanban board at startup only when Kanban was left open", async () => {
  localStorage.setItem("soreno.agents.kanban.v1", "true");
  await render();
  const board = container.querySelector<HTMLElement>(
    '[data-testid="kanban-board"]',
  );
  expect(board).not.toBeNull();
  expect(board!.closest<HTMLElement>(".agent-kanban")!.hidden).toBe(false);
});

it("keeps the service terminal mounted while the Kanban board is open", async () => {
  enableProjectServices();
  await render();
  await toggleServices();
  const serviceTerminal = container.querySelector<HTMLElement>(
    '[data-terminal="service-api"]',
  )!;
  const surface = serviceTerminal.closest<HTMLElement>(".agent-services-dock")!;
  expect(serviceTerminal.hidden).toBe(false);

  await requestKanban(true);
  expect(
    container.querySelector('[data-testid="kanban-board"]'),
  ).not.toBeNull();
  expect(container.querySelector('[data-terminal="service-api"]')).toBe(
    serviceTerminal,
  );
  expect(serviceTerminal.hidden).toBe(true);
  expect(surface.hidden).toBe(true);
  expect(servicesToggle).toThrow();

  await click("Soreno");
  const board = container.querySelector<HTMLElement>(
    '[data-testid="kanban-board"]',
  )!;
  expect(board.closest<HTMLElement>(".agent-kanban")!.hidden).toBe(true);
  expect(servicesToggle().getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-terminal="service-api"]')).toBe(
    serviceTerminal,
  );
  expect(serviceTerminal.hidden).toBe(false);
  expect(surface.hidden).toBe(false);
  expect(runtime.unmounts).not.toHaveBeenCalledWith("service-api");
});

it("opens a Design board whose hidden session stays out of the agents space and receives the prompt", async () => {
  data.projects.push({
    id: designProjectId,
    name: "Design",
    path: "/home/me/.soreno/design",
    environment: { kind: "local", distribution: null },
  });
  designBoardSetup(true);
  vi.mocked(designApi.loadDesignFrames).mockResolvedValue([]);
  vi.mocked(api.sendAgentSessionMessage).mockResolvedValue(queuedMessage("m1"));
  vi.mocked(designApi.renameDesignBoard).mockImplementation(
    async (id, name) => ({
      ...(await designApi.loadDesignBoards())[0],
      id,
      name,
      autoNamed: false,
    }),
  );
  await render();

  expect(projectNames()).not.toContain("Design");
  expect(tabNames()).not.toContain("Accueil");

  await requestDesign();
  await click("Accueil");
  const prompt = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="design.placeholder"]',
  )!;
  await act(async () => setInputValue(prompt, "Un écran de connexion"));
  await act(async () => {
    prompt.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });

  expect(api.sendAgentSessionMessage).toHaveBeenCalledExactlyOnceWith(
    "design-1",
    expect.any(String),
    expect.stringContaining("Un écran de connexion"),
    "Un écran de connexion",
  );
  expect(designApi.renameDesignBoard).toHaveBeenCalledExactlyOnceWith(
    "board-1",
    "Un écran de connexion",
  );
  expect(api.startAgentSession).not.toHaveBeenCalled();
  expect(tabNames()).not.toContain("Accueil");
});

/** Opens the « Accueil » Design board. */
async function renderDesignBoard() {
  await render();
  await requestDesign();
  await click("Accueil");
}
function designBoardSetup(autoNamed = false) {
  data.sessions.push({
    ...session,
    id: "design-1",
    name: "Accueil",
    executable: "claude",
    design: true,
  });
  data.statuses.push({
    sessionId: "design-1",
    state: "running",
    exitCode: null,
  });
  vi.mocked(designApi.loadDesignBoards).mockResolvedValue([
    {
      id: "board-1",
      name: "Accueil",
      projectId: project.id,
      sessionId: "design-1",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      effort: null,
      model: null,
      skills: [],
      autoNamed,
    },
  ]);
  vi.mocked(designApi.loadDesignFrames).mockResolvedValue([
    {
      boardId: "board-1",
      id: "home",
      title: "Home",
      html: "<html></html>",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      z: 1,
      updatedAt: "",
    },
  ]);
}

it("marks a frame busy after a prompt targets it, with the agent's work in the prompt bar, until the frame is rewritten or the agent stops", async () => {
  vi.useFakeTimers();
  designBoardSetup();
  data.statuses = data.statuses.map((item) =>
    item.sessionId === "design-1" ? { ...item, working: true } : item,
  );
  let framesChanged: (boardId: string) => void = () => {};
  vi.mocked(designApi.listenDesignFramesChanged).mockImplementation(
    async (onChange) => {
      framesChanged = onChange;
      return () => {};
    },
  );
  await renderDesignBoard();
  await click("select home");
  const rewrite = async (updatedAt: string) => {
    const [home] = await vi.mocked(designApi.loadDesignFrames)("board-1");
    vi.mocked(designApi.loadDesignFrames).mockResolvedValue([
      { ...home, updatedAt },
    ]);
    await act(async () => framesChanged("board-1"));
  };
  // Delivery can precede the subscription; its first read must catch it.
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    deliveredMessage("m1"),
  ]);
  await sendDesign("m1", "Plus sombre");
  const canvas = () =>
    container.querySelector<HTMLElement>('[data-testid="design-canvas"]')!;

  expect(canvas().dataset.busy).toBe("home");
  expect(container.querySelector(".design-prompt-status")?.textContent).toBe(
    "design.drawing",
  );

  await rewrite("2026-01-02T00:00:00Z");

  expect(canvas().dataset.busy).toBe("");

  // A prompt still queued keeps its mark through a rewrite by the earlier turn.
  await sendDesign("m2", "Plus clair");
  expect(canvas().dataset.busy).toBe("home");
  await rewrite("2026-01-03T00:00:00Z");
  expect(canvas().dataset.busy).toBe("home");

  // A read prompt clears when the agent stops, even if no poll saw it work.
  data.statuses = data.statuses.map((item) =>
    item.sessionId === "design-1" ? { ...item, working: false } : item,
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    deliveredMessage("m2"),
    deliveredMessage("m3"),
  ]);
  await sendDesign("m3", "Bordure");
  expect(canvas().dataset.busy).toBe("home");
  setStatus("design-1", "exited");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(canvas().dataset.busy).toBe("");
});

it("keeps a frame marked through the earlier turn's end, until the agent works on the prompt and stops", async () => {
  vi.useFakeTimers();
  designBoardSetup();
  const working = async (value: boolean, awaiting = false) => {
    data.statuses = data.statuses.map((item) =>
      item.sessionId === "design-1"
        ? { ...item, working: value, awaiting }
        : item,
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
  };
  data.statuses = data.statuses.map((item) =>
    item.sessionId === "design-1" ? { ...item, working: true } : item,
  );
  let messagesChanged: (sessionId: string) => void = () => {};
  vi.mocked(api.listenAgentSessionMessages).mockImplementation(
    async (onChange) => {
      messagesChanged = onChange;
      return () => {};
    },
  );
  await renderDesignBoard();
  await click("select home");
  await sendDesign("m1", "Plus sombre");
  const busy = () =>
    container.querySelector<HTMLElement>('[data-testid="design-canvas"]')!
      .dataset.busy;

  // Read while the status still shows the earlier turn at work.
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    deliveredMessage("m1"),
  ]);
  await act(async () => messagesChanged("design-1"));
  await working(false);
  expect(busy()).toBe("home");

  await working(true);
  expect(busy()).toBe("home");
  await working(false);
  expect(busy()).toBe("");

  // A turn blocked on a question, then interrupted without a rewrite, clears it too.
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    deliveredMessage("m-await"),
  ]);
  await sendDesign("m-await", "Bordure");
  await working(true, true);
  expect(busy()).toBe("home");
  await working(false);
  expect(busy()).toBe("");

  // An exit polled while the prompt was queued clears it once read.
  await sendDesign("m2", "Plus clair");
  expect(busy()).toBe("home");
  // Still queued, the same prompt shows each new hold reason, then none.
  const status = () =>
    container.querySelector<HTMLElement>(".design-prompt-status")!;
  const hold = async (error: string | null) => {
    vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
      { ...queuedMessage("m2"), error },
    ]);
    await act(async () => messagesChanged("design-1"));
  };
  await hold("session busy");
  expect(status().title).toBe("session busy");
  await hold("startup screen");
  expect(status().title).toBe("startup screen");
  await hold(null);
  expect(status().title).toBe("");
  expect(busy()).toBe("home");
  setStatus("design-1", "exited");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(busy()).toBe("home");
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    deliveredMessage("m2"),
  ]);
  await act(async () => messagesChanged("design-1"));
  expect(busy()).toBe("");
});

it("keeps a frame marked when its prompt is read while away and the board reopens on frames older than its refresh", async () => {
  vi.useFakeTimers();
  designBoardSetup();
  data.statuses = data.statuses.map((item) =>
    item.sessionId === "design-1" ? { ...item, working: true } : item,
  );
  let messagesChanged: (sessionId: string) => void = () => {};
  vi.mocked(api.listenAgentSessionMessages).mockImplementation(
    async (onChange) => {
      messagesChanged = onChange;
      return () => {};
    },
  );
  await renderDesignBoard();
  await click("select home");
  await sendDesign("m1", "Plus sombre");
  const busy = () =>
    container.querySelector<HTMLElement>('[data-testid="design-canvas"]')!
      .dataset.busy;
  expect(busy()).toBe("home");

  // Away, the earlier turn rewrites the frame, then the prompt is read.
  await click("design.close");
  const [home] = await vi.mocked(designApi.loadDesignFrames)("board-1");
  const rewritten = { ...home, updatedAt: "2026-01-02T00:00:00Z" };
  vi.mocked(designApi.loadDesignFrames).mockResolvedValue([rewritten]);
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    deliveredMessage("m1"),
  ]);
  await act(async () => messagesChanged("design-1"));

  const refresh = deferred<(typeof rewritten)[]>();
  vi.mocked(designApi.loadDesignFrames).mockReturnValue(refresh.promise);
  await click("Accueil");
  expect(busy()).toBe("home");
  await act(async () => refresh.resolve([rewritten]));

  expect(busy()).toBe("home");
});

it("offers the terminal for a queued Design prompt only once a stateless agent holds it, or at once when blocked", async () => {
  vi.useFakeTimers();
  designBoardSetup();
  const poll = async (patch: { working?: boolean; awaiting?: boolean }) => {
    data.statuses = data.statuses.map((item) =>
      item.sessionId === "design-1"
        ? { ...item, working: undefined, awaiting: undefined, ...patch }
        : item,
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
  };
  const terminalOffered = () =>
    [...container.querySelectorAll("button")].some(
      (button) => button.textContent === "design.openTerminal",
    );
  await renderDesignBoard();
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    queuedMessage("m1"),
  ]);
  await sendDesign("m1", "Plus sombre");

  // A normal delivery: the agent turns ready before the stall delay and is never offered the terminal.
  await poll({});
  await poll({ working: false });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(terminalOffered()).toBe(false);

  // A question blocks it: the terminal is offered with no delay.
  await poll({ awaiting: true });
  expect(terminalOffered()).toBe(true);

  // An agent left without a state may hide a startup screen: the terminal comes after a while.
  await poll({});
  expect(terminalOffered()).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(terminalOffered()).toBe(true);
});

const designPrompt = () =>
  container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="design.placeholder"]',
  )!;
async function pressEnter() {
  await act(async () => {
    designPrompt().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
}
async function pasteDesignFile(file: File) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: [file], types: ["Files"] },
  });
  await act(async () => {
    designPrompt().dispatchEvent(event);
  });
}
const queuedMessage = (id: string) => ({
  id,
  sessionId: "design-1",
  body: "",
  status: "queued" as const,
  error: null,
  createdAt: "",
  deliveredAt: null,
});
const deliveredMessage = (id: string) => ({
  ...queuedMessage(id),
  status: "delivered" as const,
  deliveredAt: "",
});
/** Follows the Design session's prompts: the returned function reports one refused. */
function designDeliveries() {
  let messagesChanged: (sessionId: string) => void = () => {};
  vi.mocked(api.listenAgentSessionMessages).mockImplementation(
    async (onChange) => {
      messagesChanged = onChange;
      return () => {};
    },
  );
  return async (id: string) => {
    vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
      { ...queuedMessage(id), status: "failed" },
    ]);
    await act(async () => messagesChanged("design-1"));
  };
}
async function sendDesign(id: string, text?: string) {
  vi.mocked(api.sendAgentSessionMessage).mockResolvedValue(queuedMessage(id));
  if (text) await act(async () => setInputValue(designPrompt(), text));
  await pressEnter();
}
/** Each sent prompt's target: an element's selector, its frames joined by `+`, or `board`. */
const designTargets = () =>
  vi
    .mocked(api.sendAgentSessionMessage)
    .mock.calls.map(
      (call) =>
        call[2].match(/the element `([^`]+)`/)?.[1] ??
        ([...call[2].matchAll(/frame show -- (\w+)/g)]
          .map((match) => match[1])
          .join("+") ||
          "board"),
    );

it("keeps a Design prompt locked while its attachments upload, even after reopening its board, and sends it once", async () => {
  designBoardSetup();
  const upload = deferred<string>();
  vi.mocked(api.attachAgentFile).mockReturnValue(upload.promise);
  vi.mocked(api.sendAgentSessionMessage).mockResolvedValue(queuedMessage("m1"));
  await renderDesignBoard();
  await act(async () => setInputValue(designPrompt(), "Voir le brief"));
  await pasteDesignFile(new File(["a"], "brief.txt", { type: "text/plain" }));
  await pressEnter();
  expect(api.attachAgentFile).toHaveBeenCalledOnce();

  await click("design.close");
  await click("Accueil");
  expect(designPrompt().readOnly).toBe(true);
  expect(button("design.send").disabled).toBe(true);
  await pressEnter();
  expect(api.attachAgentFile).toHaveBeenCalledOnce();

  await act(async () => upload.resolve("/tmp/brief.txt"));
  expect(api.sendAgentSessionMessage).toHaveBeenCalledOnce();
  expect(designPrompt().value).toBe("");
  expect(designPrompt().readOnly).toBe(false);
});

it("holds a Design prompt refused while another draft is typed, then brings it back with its image after the next send", async ({
  onTestFinished,
}) => {
  designBoardSetup();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:shot");
      static revokeObjectURL = vi.fn();
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const listeners = new Set<(sessionId: string) => void>();
  vi.mocked(api.listenAgentSessionMessages).mockImplementation(
    async (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
  );
  vi.mocked(api.attachAgentFile).mockResolvedValue("/tmp/shot.png");
  await renderDesignBoard();

  vi.mocked(api.sendAgentSessionMessage).mockResolvedValue(queuedMessage("m1"));
  await act(async () => setInputValue(designPrompt(), "Plus sombre"));
  await pasteDesignFile(new File(["png"], "shot.png", { type: "image/png" }));
  await pressEnter();
  await sendDesign("m2", "Plus clair");
  await sendDesign("m3", "Ombre");
  await act(async () => setInputValue(designPrompt(), "Bordure"));

  // The latest prompt stays queued; the two refusals must return in send order, not read order.
  const reads = vi.mocked(api.listAgentSessionMessages).mock.calls.length;
  vi.mocked(api.listAgentSessionMessages).mockResolvedValue([
    queuedMessage("m3"),
    { ...queuedMessage("m2"), status: "failed" },
    { ...queuedMessage("m1"), status: "failed" },
  ]);
  await act(async () => listeners.forEach((notify) => notify("design-1")));
  expect(vi.mocked(api.listAgentSessionMessages).mock.calls.length).toBe(
    reads + 1,
  );
  expect(
    getNotifications().find(
      (item) => item.message === "design.deliveryFailedHeld",
    )?.occurrences,
  ).toBe(2);
  expect(designPrompt().value).toBe("Bordure");

  await sendDesign("m4");
  expect(designPrompt().value).toContain("Plus sombre");
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  await sendDesign("m5");
  expect(designPrompt().value).toBe("Plus clair");
  await sendDesign("m6");
  expect(designPrompt().value).toBe("");
  expect(
    vi
      .mocked(api.sendAgentSessionMessage)
      .mock.calls.map((call) => call[2].includes("/tmp/shot.png")),
  ).toEqual([true, false, false, false, true, false]);

  // Refused by the send itself: the draft stays in the bar, never followed.
  vi.mocked(api.sendAgentSessionMessage).mockRejectedValueOnce(
    new Error("session exited"),
  );
  await act(async () => setInputValue(designPrompt(), "Coins"));
  await pressEnter();
  expect(designPrompt().value).toBe("Coins");
  expect(getNotifications().map((item) => item.message)).toContain(
    "session exited",
  );
});

it("brings a refused Design prompt back on the frames it was sent to, even after reopening its board, without retargeting the typed draft nor widening a deleted frame", async () => {
  designBoardSetup();
  const [home] = await vi.mocked(designApi.loadDesignFrames)("board-1");
  const notes = { ...home, id: "notes", title: "Notes" };
  let framesChanged: (boardId: string) => void = () => {};
  const setFrames = async (frames: (typeof home)[]) => {
    vi.mocked(designApi.loadDesignFrames).mockResolvedValue(frames);
    await act(async () => framesChanged("board-1"));
  };
  vi.mocked(designApi.loadDesignFrames).mockResolvedValue([home, notes]);
  vi.mocked(designApi.listenDesignFramesChanged).mockImplementation(
    async (onChange) => {
      framesChanged = onChange;
      return () => {};
    },
  );
  const fail = designDeliveries();
  await renderDesignBoard();

  // Refused into a free bar while the board is closed: back on Home once reopened.
  await click("select home");
  await sendDesign("m1", "Plus sombre");
  await click("design.close");
  await fail("m1");
  await click("Accueil");
  expect(designPrompt().value).toBe("Plus sombre");
  await sendDesign("m2");

  // Refused while a draft for Notes is typed: that draft keeps Notes, the held prompt returns on Home.
  await click("select notes");
  await act(async () => setInputValue(designPrompt(), "Bordure"));
  await fail("m2");
  await sendDesign("m3");
  expect(designPrompt().value).toBe("Plus sombre");
  await sendDesign("m4");

  // Applied once: a selection changed afterwards stays with the draft across a reopened board, never widened.
  await click("select home");
  await sendDesign("m5", "Ombre");
  await fail("m5");
  await click("select notes");
  await click("design.close");
  await click("Accueil");
  await sendDesign("m6");
  // A selection on an empty bar is not kept once the board closes.
  await click("select home");
  await click("design.close");
  await click("Accueil");
  await sendDesign("m7", "Fond");
  expect(designTargets()).toEqual([
    "home",
    "home",
    "notes",
    "home",
    "home",
    "notes",
    "board",
  ]);

  // Its frame deleted meanwhile: the restored prompt waits for a new target, saying so.
  await click("select home");
  await sendDesign("m8", "Halo");
  await fail("m8");
  await setFrames([notes]);
  expect(button("design.send").disabled).toBe(true);
  await pressEnter();
  expect(api.sendAgentSessionMessage).toHaveBeenCalledTimes(8);
  await click("design.target.remove");
  await sendDesign("m9");

  // Sent while an undo had removed one of its frames: refused, it returns on the frame sent, even once a redo brings the other back.
  await setFrames([home, notes]);
  await click("select all");
  await setFrames([notes]);
  await sendDesign("m10", "Marges");
  await fail("m10");
  await setFrames([home, notes]);
  await sendDesign("m11");
  expect(designTargets().slice(7)).toEqual(["home", "board", "notes", "notes"]);
});

it.each(["before", "after"])(
  "implements the canvas selection when a prompt is refused %s the dialog opens",
  async (when) => {
    await designTwoFrames();
    const fail = designDeliveries();
    vi.mocked(api.saveAgentSession).mockImplementation(async (saved) => {
      data.sessions.push(saved);
    });
    vi.mocked(designApi.linkDesignSession).mockResolvedValue();
    await renderDesignBoard();
    await click("select home");
    await sendDesign("m1", "Plus sombre");
    await click("select notes");
    if (when === "before") await fail("m1");
    await click("design.implement.button");
    const worktree = dialog().querySelector<HTMLElement>('[role="checkbox"]')!;
    await act(async () => worktree.click());
    if (when === "after") await fail("m1");
    expect(designPrompt().value).toBe("Plus sombre");
    await click("design.implement.start");

    const saved = vi.mocked(api.saveAgentSession).mock.calls[0][0];
    const start = vi
      .mocked(api.startAgentSession)
      .mock.calls.find(([id]) => id === saved.id)!;
    expect(start[4]).toMatchObject({ frameIds: ["notes"] });
  },
);

/** Design frames Home then Notes, side by side, Home on top: a press on it raises nothing. */
async function designTwoFrames() {
  designBoardSetup();
  const [home] = await vi.mocked(designApi.loadDesignFrames)("board-1");
  const notes = { ...home, id: "notes", title: "Notes", x: 1600, z: 0 };
  vi.mocked(designApi.loadDesignFrames).mockResolvedValue([home, notes]);
  return notes;
}
const designFrame = (title: string) =>
  container.querySelector<HTMLElement>(
    `[role="group"][aria-label="${title}"]`,
  )!;
async function designKey(key: string, target: Element = document.body) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

it("keeps the canvas selection when a refused prompt returns on other frames: Delete removes the frames picked, a press retargets the bar to them, a picked element's outline clears", async ({
  onTestFinished,
}) => {
  const notes = await designTwoFrames();
  designCanvas.real = true;
  onTestFinished(() => {
    designCanvas.real = false;
  });
  vi.mocked(designApi.deleteDesignFrame).mockResolvedValue(notes);
  const fail = designDeliveries();
  await renderDesignBoard();
  const iframe = designFrame("Home").querySelector("iframe")!;
  const pick = (path: string) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: { type: "soreno-frame-pick", path, html: "<b></b>" },
        }),
      );
    });

  // Another element of the same frame picked meanwhile: its outline no longer stands for the target, so it goes.
  await designKey("t");
  await pick("a.cta");
  await sendDesign("m1", "Plus sombre");
  await pick("h1");
  const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage");
  await fail("m1");
  expect(designPrompt().value).toBe("Plus sombre");
  expect(postMessage).toHaveBeenCalledWith("soreno-frame-clear", "*");
  await designKey("t");

  // A press on the frame already selected takes the target back to it.
  const home = designFrame("Home");
  home.setPointerCapture = vi.fn();
  for (const type of ["pointerdown", "pointerup"])
    await act(async () => {
      home.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    });
  await sendDesign("m2");

  // Delete acts on the frame focused, not on the one the returned prompt targets.
  await act(async () => designFrame("Notes").focus());
  await fail("m2");
  expect(designPrompt().value).toBe("Plus sombre");
  await designKey("Delete", designFrame("Notes"));
  expect(designApi.deleteDesignFrame).toHaveBeenCalledExactlyOnceWith(
    "board-1",
    "notes",
  );
  await sendDesign("m3");
  expect(designTargets()).toEqual(["a.cta", "home", "home"]);
});

it("never lets a block restore in the canvas selection retarget a refused prompt returned on another frame", async () => {
  await designTwoFrames();
  const fail = designDeliveries();
  await renderDesignBoard();
  await click("select notes");
  await sendDesign("m1", "Ombre");
  await click("select home");
  await fail("m1");
  await click("restore home");
  await sendDesign("m2");
  await click("restore home");
  await sendDesign("m3", "Fond");
  expect(designTargets()).toEqual(["notes", "notes", "notes"]);
});

it("presents a Design board's frames without retargeting its prompt, from the selected frame or the first one", async ({
  onTestFinished,
}) => {
  await designTwoFrames();
  designCanvas.real = true;
  onTestFinished(() => {
    designCanvas.real = false;
  });
  await renderDesignBoard();
  await click("design.canvas.present");
  await designKey("ArrowRight");
  await click("design.canvas.stopPresenting");
  await sendDesign("m1", "Plus sombre");

  await act(async () => designFrame("Notes").focus());
  await click("design.canvas.present");
  await designKey("ArrowLeft");
  await designKey("Escape");
  await sendDesign("m2", "Bordure");
  expect(designTargets()).toEqual(["board", "notes"]);
});

it("forgets a closed board's target once its uploading prompt leaves the bar empty, unless a prompt refused meanwhile returns on its own", async () => {
  await designTwoFrames();
  const fail = designDeliveries();
  const uploads = [deferred<string>(), deferred<string>()];
  vi.mocked(api.attachAgentFile)
    .mockReturnValueOnce(uploads[0].promise)
    .mockReturnValueOnce(uploads[1].promise);
  const sendWithFile = async (id: string, text: string) => {
    await act(async () => setInputValue(designPrompt(), text));
    await pasteDesignFile(new File(["a"], "brief.txt", { type: "text/plain" }));
    await sendDesign(id);
  };
  await renderDesignBoard();

  await click("select notes");
  await sendDesign("m1", "Ombre");
  await click("select home");
  await sendWithFile("m2", "Voir le brief");
  await fail("m1");
  await click("design.close");
  await act(async () => uploads[0].resolve("/tmp/brief.txt"));
  await click("Accueil");
  expect(designPrompt().value).toBe("Ombre");
  await sendDesign("m3");

  await sendWithFile("m4", "Voir la maquette");
  await click("design.close");
  await act(async () => uploads[1].resolve("/tmp/brief.txt"));
  await click("Accueil");
  await sendDesign("m5", "Fond");
  expect(designTargets()).toEqual(["notes", "home", "notes", "notes", "board"]);
});

it("holds a prompt refused while a native paste reads the clipboard, then returns it after the next send, or at once if the read fails", async ({
  onTestFinished,
}) => {
  designBoardSetup();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:shot");
      static revokeObjectURL = vi.fn();
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const fail = designDeliveries();
  vi.mocked(api.attachAgentFile).mockResolvedValue("/tmp/image.png");
  const reads = [deferred<Blob>(), deferred<Blob>()];
  vi.mocked(clipboard.readClipboardImage)
    .mockReturnValueOnce(reads[0].promise)
    .mockReturnValueOnce(reads[1].promise);
  const pasteNative = () =>
    act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { files: [], types: [] },
      });
      designPrompt().dispatchEvent(event);
    });
  await renderDesignBoard();

  await sendDesign("m1", "Plus sombre");
  await pasteNative();
  await fail("m1");
  expect(getNotifications().map((item) => item.message)).toContain(
    "design.deliveryFailedHeld",
  );
  expect(designPrompt().value).toBe("");
  await act(async () =>
    reads[0].resolve(new Blob(["png"], { type: "image/png" })),
  );
  expect(designPrompt().value).not.toContain("Plus sombre");
  await sendDesign("m2");
  expect(designPrompt().value).toBe("Plus sombre");

  await sendDesign("m3");
  await pasteNative();
  await fail("m3");
  expect(designPrompt().value).toBe("");
  await act(async () => reads[1].reject(new Error("no image")));
  expect(designPrompt().value).toBe("Plus sombre");
  const bodies = vi
    .mocked(api.sendAgentSessionMessage)
    .mock.calls.map((call) => call[2]);
  expect(bodies[1]).toContain("/tmp/image.png");
  expect(bodies[1]).not.toContain("Plus sombre");
});

it("shows the model a Design board's agent runs, and restarts it on the chosen one", async () => {
  designBoardSetup();
  data.statuses = data.statuses.map((item) =>
    item.sessionId === "design-1"
      ? { ...item, model: "claude-fable-5-2" }
      : item,
  );
  vi.mocked(designApi.setDesignBoardLaunch).mockImplementation(
    async (id, launch) => ({
      ...(await designApi.loadDesignBoards())[0],
      id,
      ...launch,
    }),
  );
  await renderDesignBoard();

  const model = container.querySelector<HTMLButtonElement>(
    '[aria-label="Modèle"]',
  )!;
  expect(model.textContent).toContain("claude-fable-5-2");
  await act(async () => model.click());
  await chooseOption("Opus");

  await vi.waitFor(() => expect(api.startAgentSession).toHaveBeenCalled());
  const stop = vi.mocked(api.stopAgentSession).mock;
  const launch = vi.mocked(designApi.setDesignBoardLaunch).mock;
  const start = vi.mocked(api.startAgentSession).mock;
  expect(stop.calls).toEqual([["design-1"]]);
  expect(launch.calls).toEqual([
    ["board-1", { effort: null, model: "opus", skills: [] }],
  ]);
  expect(start.calls.map(([id]) => id)).toEqual(["design-1"]);
  expect(stop.invocationCallOrder[0]).toBeLessThan(
    launch.invocationCallOrder[0],
  );
  expect(launch.invocationCallOrder[0]).toBeLessThan(
    start.invocationCallOrder[0],
  );
  // The restarted run has not reported yet: the label keeps what the CLI said, not the choice.
  expect(
    container.querySelector('[aria-label="Modèle"]')!.textContent,
  ).toContain("claude-fable-5-2");
});

it("keeps a Design board's model and reasoning locked while its SSH project is disconnected", async () => {
  designBoardSetup();
  data.disconnectedProjectIds = [project.id];
  await renderDesignBoard();

  for (const label of ["Modèle", "Raisonnement"])
    expect(
      container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
        .disabled,
    ).toBe(true);
});

it("lists an OMP Design board's models once its disconnected SSH project reconnects", async () => {
  const host = sshStatusHost();
  designBoardSetup();
  data.sessions = data.sessions.map((item) =>
    item.id === "design-1" ? { ...item, executable: "omp" } : item,
  );
  data.disconnectedProjectIds = [project.id];
  await renderDesignBoard();

  // The project serves models only once reached: a list read before would be kept.
  runtime.ompModels = [
    { provider: "anthropic", id: "claude-fable-5", name: "Claude Fable 5" },
  ];
  await click(`Connecter · ${project.name}`, host);
  const model = () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Modèle"]')!;
  await vi.waitFor(() => expect(model().disabled).toBe(false));
  await act(async () => model().click());
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll('[role="option"]')].some((option) =>
        option.textContent?.includes("Claude Fable 5"),
      ),
    ).toBe(true),
  );
});

it("hands a Design board to a coding agent: saved, linked, started with the frames attached", async () => {
  designBoardSetup();
  vi.mocked(api.saveAgentSession).mockImplementation(async (saved) => {
    data.sessions.push(saved);
  });
  vi.mocked(designApi.linkDesignSession).mockResolvedValue();
  await renderDesignBoard();

  await click("design.implement.button");
  const [worktree] =
    dialog().querySelectorAll<HTMLElement>('[role="checkbox"]');
  await act(async () => worktree.click());
  await act(async () =>
    setInputValue(
      dialog().querySelector("textarea")!,
      "  Seulement l'écran Notes, garder le thème.  ",
    ),
  );
  await click("design.implement.start");

  const saved = vi.mocked(api.saveAgentSession).mock.calls[0][0];
  expect(saved.projectId).toBe(project.id);
  expect(saved.design).toBeFalsy();
  expect(designApi.linkDesignSession).toHaveBeenCalledExactlyOnceWith(
    saved.id,
    "board-1",
  );
  const start = vi
    .mocked(api.startAgentSession)
    .mock.calls.find(([id]) => id === saved.id)!;
  expect(start[3]).toContain("Design board “Accueil”");
  expect(start[3]).toContain("instructions.md");
  expect(start[4]).toEqual({
    boardId: "board-1",
    frameIds: ["home"],
    instructions: "Seulement l'écran Notes, garder le thème.",
  });
});

it("starts no agent on a targeted frame deleted while the implement dialog is open", async () => {
  designBoardSetup();
  let framesChanged: (boardId: string) => void = () => {};
  vi.mocked(designApi.listenDesignFramesChanged).mockImplementation(
    async (onChange) => {
      framesChanged = onChange;
      return () => {};
    },
  );
  await renderDesignBoard();
  await click("select home");
  await click("design.implement.button");

  const [home] = await vi.mocked(designApi.loadDesignFrames)("board-1");
  vi.mocked(designApi.loadDesignFrames).mockResolvedValue([
    { ...home, id: "notes", title: "Notes" },
  ]);
  await act(async () => framesChanged("board-1"));
  await click("design.implement.start");

  expect(button("design.implement.start").disabled).toBe(true);
  expect(api.saveAgentSession).not.toHaveBeenCalled();
});

async function renderTaskDesignPanel(overview: boolean) {
  selectTaskAgent();
  if (overview) {
    data.groups = data.groups!.map((group) => ({
      ...group,
      groupProjectId: "group-g1",
    }));
    data.projects.push({
      ...data.projects[0],
      id: "group-g1",
      name: "Suite",
      path: "/home/dev/.soreno/groups/g1",
    });
  }
  const gitPanel = document.createElement("div");
  setGitPanelContainer(gitPanel);
  document.body.append(gitPanel);
  await render(false, null, gitPanel);
  await click("Lier un design");
}

it("offers no Design board creation to a task session while its group has no saved overview", async () => {
  await renderTaskDesignPanel(false);

  // The task folder goes with the task, its boards included.
  expect(button("design.panel.create").disabled).toBe(true);
});

it("hosts a task session's new Design board in its group's saved overview", async () => {
  vi.mocked(designApi.createDesignBoard).mockResolvedValue({
    id: "board-2",
    name: "Tableau",
    projectId: "group-g1",
    sessionId: "design-2",
    createdAt: "",
    updatedAt: "",
    effort: null,
    model: null,
    skills: [],
    autoNamed: false,
  });
  vi.mocked(designApi.linkDesignSession).mockResolvedValue();
  await renderTaskDesignPanel(true);

  await click("design.panel.create");
  await act(async () =>
    setInputValue(
      dialog().querySelector<HTMLInputElement>("input")!,
      "Tableau",
    ),
  );
  await click("design.create");

  expect(designApi.createDesignBoard).toHaveBeenCalledExactlyOnceWith(
    "Tableau",
    false,
    "group-g1",
    expect.any(String),
    expect.anything(),
  );
});

it("creates a Design board in the session's project from its side panel and links the session", async () => {
  designBoardSetup();
  vi.mocked(designApi.listDesignOmpSkills).mockResolvedValue([
    { name: "frontend-design", description: null },
  ]);
  vi.mocked(designApi.createDesignBoard).mockResolvedValue({
    id: "board-2",
    name: "Tableau de bord",
    projectId: project.id,
    sessionId: "design-2",
    createdAt: "",
    updatedAt: "",
    effort: null,
    model: null,
    skills: ["frontend-design"],
    autoNamed: false,
  });
  vi.mocked(designApi.linkDesignSession).mockResolvedValue();
  const gitPanel = document.createElement("div");
  setGitPanelContainer(gitPanel);
  document.body.append(gitPanel);
  await render(false, null, gitPanel);
  await click("Pi notes");
  await click("Lier un design");

  await click("design.panel.create");
  const name = dialog().querySelector<HTMLInputElement>("input")!;
  await act(async () => setInputValue(name, "Tableau de bord"));
  await click("design.skills.choose");
  await act(async () =>
    document
      .querySelector<HTMLElement>('[role="dialog"] [role="checkbox"]')!
      .click(),
  );
  await click("design.skills.apply");
  expect(designApi.createDesignBoard).not.toHaveBeenCalled();
  await click("design.create");

  expect(designApi.createDesignBoard).toHaveBeenCalledExactlyOnceWith(
    "Tableau de bord",
    false,
    project.id,
    "omp",
    { effort: null, model: null, skills: ["frontend-design"] },
  );
  expect(designApi.linkDesignSession).toHaveBeenCalledExactlyOnceWith(
    "s1",
    "board-2",
  );
});

it("keeps a linked session's Design preview mounted while another session shows", async () => {
  designBoardSetup();
  data.designBoardSessions = [
    { boardId: "board-1", sessionId: "s1", linkedAt: "" },
  ];
  const gitPanel = document.createElement("div");
  setGitPanelContainer(gitPanel);
  document.body.append(gitPanel);
  await render(false, null, gitPanel);
  await click("Pi notes");
  await click("Tableau Design");
  const canvas = await vi.waitFor(() => {
    const found = gitPanel.querySelector<HTMLElement>(
      '[data-testid="design-canvas"]',
    );
    expect(found).not.toBeNull();
    return found!;
  });

  await click("Codex tests");
  expect(canvas.closest("[hidden]")).not.toBeNull();

  await click("Pi notes");
  expect(gitPanel.querySelector('[data-testid="design-canvas"]')).toBe(canvas);
  expect(canvas.closest("[hidden]")).toBeNull();
});

describe("tasks", () => {
  const titlesKey = "soreno.agents.terminal-titles.v1";
  async function deleteTask() {
    await action("feat/x", "Supprimer le worktree…");
    await click("Supprimer le worktree", dialog());
  }

  it("closes the deletion and shows its warnings when only the reload fails", async () => {
    selectTaskAgent();
    const remove = vi.mocked(api.deleteAgentTask).getMockImplementation()!;
    vi.mocked(api.deleteAgentTask).mockImplementation(async (...args) => {
      await remove(...args);
      return { warnings: ["Branche feat/x conservée"] };
    });
    await render();
    vi.mocked(api.loadAgentWorkspace).mockRejectedValueOnce(
      new Error("Workspace refresh failed"),
    );

    await deleteTask();

    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(api.deleteAgentTask).toHaveBeenCalledOnce();
    expect(notificationMessages()).toContain("Branche feat/x conservée");
    expect(notificationMessages()).toContain(
      "L’opération a échoué. Réessayez.",
    );
  });

  it("forgets the titles of a deleted task's sessions", async () => {
    selectTaskAgent();
    localStorage.setItem(
      titlesKey,
      JSON.stringify({ "task-agent": "Fix login", s1: "Tests" }),
    );
    await render();

    await deleteTask();

    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(JSON.parse(localStorage.getItem(titlesKey)!)).toEqual({
      s1: "Tests",
    });
  });

  it("searches a task conversation's @ mentions in its member worktrees", async () => {
    selectTaskAgent("conversation");
    await render();

    expect(
      JSON.parse(
        container
          .querySelector('[data-conversation="task-agent"]')!
          .getAttribute("data-mention-roots")!,
      ),
    ).toEqual([{ projectId: "w2", folder: "docs" }]);
  });

  it("holds the app open while a finish step runs", async () => {
    enableTaskGroup();
    addTask();
    vi.mocked(forgeApi.readForgeRemote).mockRejectedValue(
      new Error("no forge remote"),
    );
    const status = await api.readAgentTaskFinishStatus("t1");
    vi.mocked(api.readAgentTaskFinishStatus).mockResolvedValue(
      status.map((item) => ({ ...item, ahead: 2 })),
    );
    const merge = deferred<string | null>();
    vi.mocked(api.mergeAgentTaskMember).mockReturnValue(merge.promise);
    await render();

    await action("feat/x", "Terminer…");
    await vi.waitFor(() =>
      expect(button("Terminer", dialog()).disabled).toBe(false),
    );
    await click("Terminer", dialog());
    await vi.waitFor(() =>
      expect(api.mergeAgentTaskMember).toHaveBeenCalledOnce(),
    );

    expect(guard.hasPendingWork()).toBe(true);
    expect(await guard.prepare()).toBe(false);
    await act(async () => merge.resolve(null));
    await vi.waitFor(() =>
      expect(dialog().textContent).toContain("feat/x est terminé"),
    );
    expect(guard.hasPendingWork()).toBe(false);
  });
});
