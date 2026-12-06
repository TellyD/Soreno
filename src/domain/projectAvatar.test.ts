import { expect, test, vi } from "vitest";
import { paletteColorOptions } from "./palette";
import {
  nextProjectColor,
  projectAvatarColor,
  projectInitial,
} from "./projectAvatar";

const [blue, purple, green] = paletteColorOptions.map(({ color }) => color);
const gray = paletteColorOptions.find(({ id }) => id === "gray")!.color;

test.each([
  ["soreno", "S"],
  ["  .dotfiles", "D"],
  ["école", "É"],
  ["🚀 rocket", "R"],
  ["2048", "2"],
  ["🚀", "🚀"],
  ["   ", ""],
])("initial of %j is %j", (name, initial) => {
  expect(projectInitial(name)).toBe(initial);
});

test("initials work without Intl.Segmenter", async () => {
  vi.resetModules();
  // Intl's members are non-enumerable, so inherit them rather than spreading.
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, { Segmenter: { value: undefined } }),
  );
  try {
    // Import after stubbing so a module-level Segmenter would crash here.
    const { projectInitial } = await import("./projectAvatar");
    expect(projectInitial("  .dotfiles")).toBe("D");
    expect(projectInitial("école")).toBe("É");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the next color is the least used one among projects and groups", () => {
  expect(nextProjectColor({ projects: [] })).toBe(blue);
  expect(
    nextProjectColor({
      projects: [{ id: "a", color: blue }],
      groups: [{ id: "g", color: purple }],
    }),
  ).toBe(green);
  // An image hides the color; an overview shows its group's.
  expect(
    nextProjectColor({
      projects: [
        { id: "a", color: blue },
        { id: "b", color: purple, iconDataUrl: "data:image/png;base64," },
        { id: "group-g", color: null },
      ],
    }),
  ).toBe(purple);
});

test("an overview without a color takes its group's", () => {
  expect(projectAvatarColor({ id: "group-g1" })).toBe(
    projectAvatarColor({ id: "g1" }),
  );
});

test("projects without a color get a stable color other than gray", () => {
  const colors = Array.from({ length: 50 }, (_, index) =>
    projectAvatarColor({ id: `project-${index}` }),
  );
  expect(colors).not.toContain(gray);
  expect(new Set(colors).size).toBeGreaterThan(1);
});
