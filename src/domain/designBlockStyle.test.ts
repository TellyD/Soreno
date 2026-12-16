import { expect, it } from "vitest";
import type { DesignStyleProperty } from "./designBlockMessages";
import {
  alignmentCell,
  alignmentChanges,
  colorHex,
  fieldText,
  firstFontFamily,
  fieldValue,
  justifyOption,
  stepText,
} from "./designBlockStyle";

it.each([
  ["width", "16px", "16"],
  ["width", "312.456px", "312.46"],
  ["width", "50%", "50%"],
  ["width", "auto", "auto"],
  ["font-size", "1.33333em", "1.33em"],
  ["line-height", "24px", "24px"],
  ["line-height", "1.5", "1.5"],
  ["opacity", "0.5", "50"],
  ["grid-template-columns", "repeat(3, minmax(0, 1fr))", "3"],
  ["grid-template-columns", "120px 80.5px", "2"],
  ["grid-template-columns", "1fr 2fr", "1fr 2fr"],
] as [DesignStyleProperty, string, string][])(
  "shows %s %s as %s",
  (property, value, text) => {
    expect(fieldText(property, value)).toBe(text);
  },
);

it.each([
  ["padding-top", "24", "24px"],
  ["width", "50%", "50%"],
  ["width", " ", ""],
  ["line-height", "1.5", "1.5"],
  ["z-index", "-2", "-2"],
  ["font-weight", "600", "600"],
  ["opacity", "40", "0.4"],
  ["opacity", "140%", "1"],
  ["opacity", "12.5", "0.125"],
  ["opacity", "0.4", "0.004"],
  ["grid-template-rows", "3", "repeat(3, minmax(0, 1fr))"],
  ["grid-column", "span 2", "span 2"],
] as [DesignStyleProperty, string, string][])(
  "writes %s typed as %j as %j",
  (property, text, value) => {
    expect(fieldValue(property, text)).toBe(value);
  },
);

it.each([
  ["width", "16", 1, "17"],
  ["width", "50%", -10, "40%"],
  ["width", "auto", 1, "1"],
  ["line-height", "1.5", 0.1, "1.6"],
  ["opacity", "95", 10, "100"],
  ["grid-column", "span 2", 1, "span 3"],
] as [DesignStyleProperty, string, number, string][])(
  "steps %s %j by %d to %j",
  (property, text, delta, next) => {
    expect(stepText(property, text, delta)).toBe(next);
  },
);

it.each([
  ["rgb(255, 0, 16)", "#ff0010"],
  ["rgba(0, 0, 0, 0)", "#00000000"],
  ["rgb(0 128 255 / 50%)", "#0080ff80"],
  ["#AABBCC", "#aabbcc"],
  ["oklch(0.7 0.1 200)", null],
])("reads %s as %s", (value, hex) => {
  expect(colorHex(value)).toBe(hex);
});

it.each([
  ['"ACME, Inc.", sans-serif', "ACME, Inc."],
  [`"Rock'n'Roll", serif`, "Rock'n'Roll"],
  ["'Inter Tight', sans-serif", "Inter Tight"],
  ["Inter, system-ui", "Inter"],
  ["system-ui", "system-ui"],
])("reads the first family of %s as %s", (value, family) => {
  expect(firstFontFamily(value)).toBe(family);
});

const container = (overrides: Record<string, string>) =>
  ({
    display: "flex",
    "flex-direction": "row",
    "justify-content": "normal",
    "justify-items": "normal",
    "align-items": "normal",
    ...overrides,
  }) as unknown as Parameters<typeof alignmentCell>[0];

it.each([
  ["row", "normal", "start"],
  ["row", "flex-end", "end"],
  ["row", "left", "start"],
  ["row-reverse", "normal", "end"],
  ["row-reverse", "flex-start", "end"],
  ["row-reverse", "flex-end", "start"],
  ["column-reverse", "flex-start", "end"],
  ["row-reverse", "end", "end"],
  ["row-reverse", "center", "center"],
  ["row-reverse", "space-between", "space-between"],
])("shows %s justify-content %s as %s", (direction, justify, option) => {
  expect(
    justifyOption(
      container({ "flex-direction": direction, "justify-content": justify }),
    ),
  ).toBe(option);
});

it("maps the alignment matrix to the axes of the layout", () => {
  // Stretched across by default: nothing to highlight.
  expect(alignmentCell(container({}))).toBeNull();
  expect(
    alignmentCell(
      container({ "justify-content": "flex-end", "align-items": "center" }),
    ),
  ).toEqual({ x: 2, y: 1 });
  // flex-start, like the default `normal`, is on the right of a reversed row.
  for (const justify of ["flex-start", "normal"])
    expect(
      alignmentCell(
        container({
          "flex-direction": "row-reverse",
          "justify-content": justify,
          "align-items": "start",
        }),
      ),
    ).toEqual({ x: 2, y: 0 });
  // In a column, the main axis is vertical.
  const column = container({
    "flex-direction": "column",
    "justify-content": "end",
    "align-items": "center",
  });
  expect(alignmentCell(column)).toEqual({ x: 1, y: 2 });
  expect(alignmentChanges(column, { x: 0, y: 1 })).toEqual({
    "justify-content": "center",
    "align-items": "start",
  });
  // A distribution keeps its spacing.
  expect(
    alignmentChanges(container({ "justify-content": "space-between" }), {
      x: 2,
      y: 2,
    }),
  ).toEqual({ "align-items": "end" });
  const grid = container({ display: "grid" });
  expect(alignmentCell({ ...grid, "align-items": "start" })).toBeNull();
  expect(alignmentChanges(grid, { x: 1, y: 2 })).toEqual({
    "justify-items": "center",
    "align-items": "end",
  });
});
