// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentProject } from "../../domain/agentSessions";
import { setInputValue } from "../ui/testInput";
import type { AgentProjectGroup } from "./AgentForms";
import { NewSessionDialog } from "./NewSessionDialog";
import { localTestProject } from "./testProject";

vi.mock("../../i18n", () => ({ useI18n: () => ({ locale: "en-US" }) }));
vi.mock("../../settings", () => ({
  useAppSettings: () => ({
    settings: { hiddenAgentPresets: ["pi"], projectInitialIconsEnabled: false },
  }),
}));

const presetKey = "soreno.agents.new-session-preset.v1";
const soreno = localTestProject as AgentProject;
const devbox = { ...soreno, id: "p2", name: "devbox" } as AgentProject;
const mobile = { ...soreno, id: "p3", name: "mobile" } as AgentProject;
const jinka = {
  id: "g1",
  name: "Jinka",
  projectIds: ["p2", "p3"],
  groupProjectId: null,
  collapsed: false,
} as unknown as AgentProjectGroup;

let container: HTMLDivElement;
let root: Root;
const onSession = vi.fn();
const onGroupSession = vi.fn();
const onGroupWorktree = vi.fn();
const onClose = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderDialog(overviewDisabled = false) {
  await act(async () =>
    root.render(
      <NewSessionDialog
        sections={[
          { id: "g1", group: jinka, projects: [devbox, mobile] },
          { id: "p1", group: null, projects: [soreno] },
        ]}
        sessionDisabled={(project) => project.id === "p3"}
        groupSessionDisabled={() => overviewDisabled}
        groupWorktreeDisabled={() => false}
        onSession={onSession}
        onGroupSession={onGroupSession}
        onGroupWorktree={onGroupWorktree}
        returnFocusRef={createRef()}
        onClose={onClose}
      />,
    ),
  );
  return document.querySelector<HTMLInputElement>('[role="combobox"]')!;
}

async function press(input: HTMLInputElement, key: string) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

it("launches the best filtered match with the remembered agent", async () => {
  localStorage.setItem(presetKey, "codex");
  const input = await renderDialog();

  await act(async () => setInputValue(input, "dev"));
  await press(input, "Enter");

  expect(onClose).toHaveBeenCalledOnce();
  expect(onSession).toHaveBeenCalledWith(
    devbox,
    expect.objectContaining({ executable: "codex" }),
  );
});

it("skips disabled projects and remembers the agent picked", async () => {
  // A hidden agent stored earlier falls back to the first visible one.
  localStorage.setItem(presetKey, "pi");
  const input = await renderDialog();
  const claude = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[aria-pressed]"),
  ).find((button) => button.textContent === "Claude Code")!;
  expect(document.querySelector('[aria-pressed="true"]')?.textContent).toBe(
    "OMP",
  );

  await act(async () => claude.click());
  expect(document.activeElement).toBe(input);
  await press(input, "ArrowDown");
  await press(input, "ArrowDown");
  await press(input, "ArrowDown");
  await press(input, "Enter");

  expect(onSession).toHaveBeenCalledWith(
    soreno,
    expect.objectContaining({ executable: "claude" }),
  );
  expect(localStorage.getItem(presetKey)).toBe("claude");
});

it("launches a group overview from its group name", async () => {
  const input = await renderDialog();

  await act(async () => setInputValue(input, "jinka"));
  await press(input, "Enter");

  expect(onGroupSession).toHaveBeenCalledWith(
    jinka,
    expect.objectContaining({ executable: "omp" }),
  );
});

it("opens a new group worktree with the picked agent", async () => {
  const input = await renderDialog();

  await act(async () => setInputValue(input, "worktree"));
  await press(input, "Enter");

  expect(onGroupWorktree).toHaveBeenCalledWith(
    jinka,
    expect.objectContaining({ executable: "omp" }),
  );
  expect(onGroupSession).not.toHaveBeenCalled();
});

it("keeps the worktree entry enabled when the group overview is blocked", async () => {
  const input = await renderDialog(true);

  await act(async () => setInputValue(input, "jinka"));
  await press(input, "Enter");

  expect(onGroupSession).not.toHaveBeenCalled();
  expect(onGroupWorktree).toHaveBeenCalledWith(
    jinka,
    expect.objectContaining({ executable: "omp" }),
  );
});
