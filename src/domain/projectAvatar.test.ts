import { expect, test, vi } from "vitest";
import { paletteColorOptions } from "./palette";
import {
  avatarColorFixes,
  nextProjectColor,
  projectAvatarColor,
  projectInitial,
} from "./projectAvatar";

const gray = paletteColorOptions.find(({ id }) => id === "gray")!.color;
const { blue, purple, green, amber, pink } = Object.fromEntries(
  paletteColorOptions.map(({ id, color }) => [id, color]),
);

test("rail neighbors stop sharing a color, the first row keeping its own", () => {
  expect(
    avatarColorFixes({
      groups: [{ id: "g", color: blue, projectIds: ["a", "b", "c", "icon"] }],
      projects: [
        { id: "top", color: blue },
        { id: "a", color: amber },
        { id: "b", color: amber },
        { id: "c" },
        { id: "icon", icon: "rocket", color: amber },
        { id: "image", iconDataUrl: "data:image/png;base64," },
      ],
    }),
  ).toEqual([
    { target: "projects", id: "top", color: purple },
    { target: "projects", id: "b", color: green },
    { target: "projects", id: "c", color: pink },
  ]);
});

test("rows are checked in rail order, and an uncolored icon shows no color", () => {
  expect(
    avatarColorFixes({
      groups: [
        { id: "g", icon: "rocket", color: blue, projectIds: ["a", "b"] },
        { id: "d", icon: "rocket", projectIds: ["c"] },
      ],
      projects: [
        { id: "b", color: amber },
        { id: "a", color: amber },
        { id: "c", color: projectAvatarColor({ id: "d" }) },
      ],
    }),
  ).toEqual([{ target: "projects", id: "a", color: purple }]);
});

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

test("a new project takes the color least used by its rail neighbors", () => {
  expect(nextProjectColor({ groups: [], projects: [] }, null)).toBe(blue);
  const rail = {
    groups: [{ id: "g", color: blue, projectIds: ["a", "b"] }],
    projects: [
      { id: "a", color: amber },
      // An image hides its color.
      { id: "b", color: green, iconDataUrl: "data:image/png;base64," },
      { id: "top", color: purple },
    ],
  };
  expect(nextProjectColor(rail, "g")).toBe(green);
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
  expect(new Set(colors).size).toBeGreaterThan(7);
});
