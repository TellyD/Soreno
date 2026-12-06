import { expect, test, vi } from "vitest";
import { paletteColorOptions } from "./palette";
import {
  avatarColorFixes,
  nextProjectColor,
  projectAvatarColor,
  projectInitial,
  resetProjectColor,
} from "./projectAvatar";

const gray = paletteColorOptions.find(({ id }) => id === "gray")!.color;
const { blue, purple, green, amber, pink, teal, terracotta } =
  Object.fromEntries(paletteColorOptions.map(({ id, color }) => [id, color]));

test("rail neighbors stop sharing a color, the first row keeping its own", () => {
  const rail = {
    groups: [{ id: "g", color: blue, projectIds: ["a", "b", "c", "icon"] }],
    projects: [
      { id: "top", color: blue },
      { id: "a", color: amber },
      { id: "b", color: amber },
      { id: "c" },
      { id: "icon", icon: "rocket", color: amber },
      { id: "image", iconDataUrl: "data:image/png;base64," },
    ],
  };
  expect(avatarColorFixes(rail)).toEqual([
    { target: "projects", id: "top", color: purple },
    { target: "projects", id: "b", color: green },
    { target: "projects", id: "c", color: pink },
  ]);
  // Repeated picks stay when only missing colors are filled.
  expect(avatarColorFixes(rail, true)).toEqual([
    { target: "projects", id: "c", color: purple },
  ]);
  // A filled row avoids neighbors listed after it too.
  expect(
    avatarColorFixes(
      {
        groups: [{ id: "g", color: blue, projectIds: ["a", "b"] }],
        projects: [
          { id: "a" },
          { id: "b", color: amber },
          ...[
            purple,
            green,
            pink,
            teal,
            "#d64545",
            "#7a9a2e",
            "#b45cc8",
            terracotta,
          ].map((color, index) => ({ id: `top-${index}`, color })),
        ],
      },
      true,
    ),
  ).toEqual([{ target: "projects", id: "a", color: purple }]);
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
  // A reset row ignores its own color.
  expect(resetProjectColor(rail, "top")).toBe(purple);
});

test("a reset group avoids its members' colors too", () => {
  // The other group's members use every other color, so only the member rules out blue.
  const rest = [
    amber,
    purple,
    green,
    pink,
    teal,
    terracotta,
    "#d64545",
    "#7a9a2e",
    "#b45cc8",
  ];
  const rail = {
    groups: [
      { id: "g", color: purple, projectIds: ["a"] },
      { id: "h", color: amber, projectIds: rest.map((_, i) => `h${i}`) },
    ],
    projects: [
      { id: "a", color: blue },
      ...rest.map((color, i) => ({ id: `h${i}`, color })),
    ],
  };
  expect(resetProjectColor(rail, "g")).toBe(purple);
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
