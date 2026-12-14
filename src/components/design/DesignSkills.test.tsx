// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listDesignOmpSkills } from "../../data/designApi";
import { deferred } from "../../testing/deferred";
import { DesignSkills } from "./DesignSkills";

vi.mock("../../data/designApi", () => ({ listDesignOmpSkills: vi.fn() }));
vi.mock("../../hooks/useBackendErrorFormatter", () => ({
  useBackendErrorFormatter: () => String,
}));
vi.mock("../../i18n", () => ({
  useI18n: () => ({
    locale: "fr",
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key} ${Object.values(values).join(" ")}` : key,
  }),
}));

type Skills = { name: string; description: string | null }[];
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("PointerEvent", MouseEvent);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (element) => element.textContent === text,
  )!;

it("loads on open and ignores results from a previous project", async () => {
  const first = deferred<Skills>();
  const second = deferred<Skills>();
  vi.mocked(listDesignOmpSkills)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const render = (projectId: string) =>
    act(async () =>
      root.render(
        <DesignSkills projectId={projectId} value={[]} onChange={() => {}} />,
      ),
    );

  await render("a");
  expect(listDesignOmpSkills).not.toHaveBeenCalled();
  await act(async () => button("design.skills.choose").click());
  await render("b");
  await act(async () => first.resolve([{ name: "alpha", description: null }]));
  expect(document.body.textContent).not.toContain("alpha");
  expect(document.body.textContent).toContain("design.skills.loading");

  await act(async () =>
    second.resolve([{ name: "beta", description: "Draws" }]),
  );
  expect(listDesignOmpSkills).toHaveBeenLastCalledWith("b");
  expect(document.body.textContent).toContain("beta");
});

it.each([false, true])(
  "refocuses the compact trigger once re-enabled after applying (moved: %s)",
  async (moved) => {
    vi.mocked(listDesignOmpSkills).mockResolvedValue([
      { name: "beta", description: null },
    ]);
    const relaunch = deferred<void>();
    function Host() {
      const [skills, setSkills] = useState<string[]>([]);
      const [busy, setBusy] = useState(false);
      return (
        <>
          <DesignSkills
            compact
            projectId={null}
            value={skills}
            disabled={busy}
            onChange={(next) => {
              setSkills(next);
              setBusy(true);
              void relaunch.promise.then(() => setBusy(false));
            }}
          />
          <button type="button">other</button>
        </>
      );
    }
    await act(async () => root.render(<Host />));
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-haspopup="dialog"]',
    )!;
    await act(async () => trigger.click());
    await act(async () =>
      document.querySelector<HTMLElement>('[role="checkbox"]')!.click(),
    );
    await act(async () => button("design.skills.apply").click());
    expect(trigger.disabled).toBe(true);
    expect(document.activeElement).toBe(document.body);
    if (moved) button("other").focus();

    await act(async () => relaunch.resolve());
    expect(trigger.disabled).toBe(false);
    expect(document.activeElement).toBe(moved ? button("other") : trigger);
  },
);

it("lets a saved skill OMP no longer has be removed", async () => {
  vi.mocked(listDesignOmpSkills).mockResolvedValue([
    { name: "beta", description: null },
  ]);
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <DesignSkills
        projectId={null}
        value={["gone", "beta"]}
        onChange={onChange}
      />,
    ),
  );
  await act(async () => button("design.edit").click());
  const missing = [...document.querySelectorAll("label")].find((label) =>
    label.textContent?.includes("gone"),
  )!;
  await act(async () =>
    missing.querySelector<HTMLElement>('[role="checkbox"]')!.click(),
  );
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => button("design.skills.apply").click());
  expect(onChange).toHaveBeenCalledWith(["beta"]);
});
