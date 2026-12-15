// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ompModels } from "../../data/agentConversationApi";
import { listCodexModels } from "../../data/codexApi";
import { deferred } from "../../testing/deferred";
import { Select } from "../ui/Select";
import { DesignBoardForm, useDesignLaunchOptions } from "./DesignBoardForm";

vi.mock("../../data/agentConversationApi", () => ({ ompModels: vi.fn() }));
vi.mock("../../data/codexApi", () => ({ listCodexModels: vi.fn() }));
vi.mock("../../settings", () => ({
  useAppSettings: () => ({ settings: { hiddenAgentPresets: [] } }),
}));
vi.mock("../../i18n", () => ({
  useI18n: () => ({ locale: "en", t: (key: string) => key }),
}));

afterEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const model = "provider/model-id";
const entry = { provider: "provider", id: "model-id", name: "Friendly" };

function Picker({ project }: { project: string }) {
  const { modelOptions, modelSearch } = useDesignLaunchOptions(
    "omp",
    model,
    project,
    false,
  );
  return (
    <Select
      options={modelOptions!}
      value={model}
      search={modelSearch}
      onValueChange={vi.fn()}
    />
  );
}

it("keeps the selected model name while reopening a board, scoped to its project", async () => {
  const view = await mount();
  const { container } = view;
  const open = async (board: string, project: string) => {
    const request = nextOmpModels();
    await view.render(<Picker key={board} project={project} />);
    return request;
  };
  try {
    const first = await open("one", "local");
    expect(container.textContent).not.toContain(model);
    await act(async () => first.resolve([entry]));
    expect(container.textContent).toBe(entry.name);

    const next = await open("two", "local");
    expect(container.textContent).toBe(entry.name);
    await act(async () => next.resolve([{ ...entry, name: "Renamed" }]));
    expect(container.textContent).toBe("Renamed");

    const remote = await open("three", "remote");
    expect(container.textContent).not.toContain("Renamed");
    await act(async () => remote.resolve([]));
    expect(container.textContent).toBe(model);
  } finally {
    await view.unmount();
  }
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  return {
    container,
    render: (node: ReactNode) => act(async () => root.render(node)),
    unmount: () => act(async () => root.unmount()),
  };
}

function nextOmpModels() {
  const request = deferred<unknown>();
  vi.mocked(ompModels).mockReturnValueOnce(request.promise);
  return request;
}

it("does not create a board with a model the loading picker hides", async () => {
  const onSubmit = vi.fn();
  const view = await mount();
  const open = (key: string, defaultModel: string) => {
    localStorage.setItem(
      "soreno.design.boardDefaults.v1",
      JSON.stringify({ executable: "omp", model: defaultModel }),
    );
    return view.render(
      <DesignBoardForm
        key={key}
        projects={[]}
        pending={false}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
  };
  const button = () =>
    document.body.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const pressEnter = () =>
    act(async () => button().closest("form")!.requestSubmit());
  try {
    const cold = nextOmpModels();
    await open("cold", model);
    expect(button().disabled).toBe(true);
    await pressEnter();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => cold.resolve([entry]));
    expect(button().disabled).toBe(false);
    await pressEnter();
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        launch: expect.objectContaining({ model }),
      }),
    );

    // The name is known now: the picker shows it while loading.
    nextOmpModels();
    await open("cached", model);
    expect(button().disabled).toBe(false);

    localStorage.clear();
    const failing = nextOmpModels();
    await open("failing", model);
    expect(button().disabled).toBe(true);
    await act(async () => failing.reject(new Error("offline")));
    expect(button().disabled).toBe(false);

    nextOmpModels();
    await open("default", "");
    expect(button().disabled).toBe(false);
  } finally {
    await view.unmount();
  }
});

let launch: ReturnType<typeof useDesignLaunchOptions>;
function Probe({
  executable = "omp",
  selected = model,
  project = "local",
  dormant = false,
}: {
  executable?: string;
  selected?: string;
  project?: string;
  dormant?: boolean;
}) {
  launch = useDesignLaunchOptions(executable, selected, project, dormant);
  return null;
}
const labelOf = (value = model) =>
  launch.modelOptions?.find((option) => option.value === value)?.label;
const statusOf = () =>
  launch.modelOptions?.find((option) => option.value === "\0status")?.label;

it("keeps a known model name while its project is unreachable or failing", async () => {
  const view = await mount();
  try {
    const first = nextOmpModels();
    await view.render(<Probe key="one" />);
    await act(async () => first.resolve([entry]));
    expect(labelOf()).toBe("Friendly");

    // Another project never borrows this one's name or catalog.
    nextOmpModels();
    await view.render(<Probe key="one" project="remote" />);
    expect(launch.modelHidden).toBe(true);
    expect(labelOf()).toBe("design.modelsLoading");

    await view.render(<Probe key="one" dormant />);
    expect(labelOf()).toBe("Friendly");
    expect(statusOf()).toBe("design.modelsNotConnected");
    expect(launch.modelHidden).toBe(false);

    const failing = nextOmpModels();
    await view.render(<Probe key="two" />);
    expect(labelOf()).toBe("Friendly");
    await act(async () => failing.reject(new Error("offline")));
    expect(labelOf()).toBe("Friendly");
    expect(statusOf()).toBe("design.modelsUnavailable");

    // A catalog without the model: its id, as the name may be stale.
    const gone = nextOmpModels();
    await view.render(<Probe key="three" />);
    await act(async () => gone.resolve([{ ...entry, id: "other" }]));
    expect(labelOf()).toBe(model);

    // Neither a disconnection nor a reopening brings the stale name back.
    await view.render(<Probe key="three" dormant />);
    expect(labelOf()).toBe(model);
    const reopened = nextOmpModels();
    await view.render(<Probe key="four" />);
    expect(launch.modelHidden).toBe(true);
    await act(async () => reopened.resolve([]));
    expect(labelOf()).toBe(model);
  } finally {
    await view.unmount();
  }
});

it("never keeps the id Codex gives a model without a name", async () => {
  const id = "gpt-test";
  const view = await mount();
  const open = async (key: string, displayName?: string | Error) => {
    const request = deferred<{ id: string; displayName: string }[]>();
    vi.mocked(listCodexModels).mockReturnValueOnce(request.promise);
    await view.render(<Probe key={key} executable="codex" selected={id} />);
    await act(async () =>
      displayName instanceof Error
        ? request.reject(displayName)
        : request.resolve(
            displayName === undefined ? [] : [{ id, displayName }],
          ),
    );
    return labelOf(id);
  };
  try {
    expect(await open("unnamed", id)).toBe(id);
    expect(await open("named", "GPT Test")).toBe("GPT Test");
    expect(await open("fallback", id)).toBe("GPT Test");
    expect(await open("renamed", "GPT Renamed")).toBe("GPT Renamed");
    // A failing cache keeps the name; an empty catalog drops it.
    expect(await open("failing", new Error("unreadable"))).toBe("GPT Renamed");
    expect(await open("empty")).toBe(id);
    expect(await open("failing again", new Error("unreadable"))).toBe(id);
  } finally {
    await view.unmount();
  }
});
