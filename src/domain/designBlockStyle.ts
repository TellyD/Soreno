/** Field text for the block inspector, and the CSS values it writes back. */
import type {
  DesignStyleChanges,
  DesignStyleProperty,
} from "./designBlockMessages";

type Computed = Record<DesignStyleProperty, string>;

// A bare number gets "px" on these properties; elsewhere it stays unitless.
const LENGTH =
  /^((min|max)-)?(width|height)$|-width$|margin|padding|gap|radius|^(top|right|bottom|left|font-size|letter-spacing|flex-basis)$/;
const GRID = /^grid-template-(columns|rows)$/;
const NUMBER = /-?\d*\.?\d+(?:e-?\d+)?/i;

const round = (value: number) => String(Math.round(value * 100) / 100);

/** "16px" → "16" on lengths, decimals rounded; other units and keywords are kept. */
export function fieldText(property: DesignStyleProperty, value: string) {
  if (property === "opacity") {
    const opacity = Number(value);
    return value && !Number.isNaN(opacity) ? round(opacity * 100) : value;
  }
  if (GRID.test(property)) {
    const count = /^repeat\((\d+), minmax\(0(?:px)?, 1fr\)\)$/.exec(value);
    if (count) return count[1];
    // Computed tracks are resolved to pixels: their count is what can be edited back.
    const tracks = value.split(" ");
    if (value && tracks.every((track) => /^[\d.]+px$/.test(track)))
      return String(tracks.length);
    return value;
  }
  const match = /^(-?[\d.]+(?:e-?\d+)?)([a-z%]*)$/i.exec(value);
  if (!match) return value;
  const unit = match[2] === "px" && LENGTH.test(property) ? "" : match[2];
  return round(Number(match[1])) + unit;
}

/** The CSS value typed in a field: "" removes the declaration. */
export function fieldValue(property: DesignStyleProperty, text: string) {
  const value = text.trim();
  if (!/^-?\d*\.?\d+$/.test(value)) {
    if (property === "opacity" && /^[\d.]+%$/.test(value))
      return fieldValue(property, value.slice(0, -1));
    return value;
  }
  const number = Number(value);
  if (property === "opacity")
    return String(Math.round(Math.min(100, Math.max(0, number)) * 100) / 1e4);
  if (GRID.test(property) && Number.isInteger(number) && number > 0)
    return `repeat(${number}, minmax(0, 1fr))`;
  return LENGTH.test(property) ? `${round(number)}px` : round(number);
}

/** Moves the first number of a field by `delta`, keeping its unit; none starts from 0. */
export function stepText(
  property: DesignStyleProperty,
  text: string,
  delta: number,
) {
  const match = NUMBER.exec(text);
  const next = Number(match?.[0] ?? 0) + delta;
  const bounded =
    property === "opacity" ? Math.min(100, Math.max(0, next)) : next;
  if (!match) return round(bounded);
  return (
    text.slice(0, match.index) +
    round(bounded) +
    text.slice(match.index + match[0].length)
  );
}

/** rgb()/rgba() as #rrggbb, or #rrggbbaa when translucent; null for other notations. */
export function colorHex(value: string) {
  if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) return value.toLowerCase();
  const match =
    /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(
      value,
    );
  if (!match) return null;
  const alpha =
    match[4] === undefined ? 1 : Number(match[4]) / (match[5] ? 100 : 1);
  const channels = [match[1], match[2], match[3]].map(Number);
  if (alpha < 1) channels.push(alpha * 255);
  return (
    "#" +
    channels
      .map((channel) =>
        Math.round(Math.min(255, Math.max(0, channel)))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

/** The first family of a font-family list, without its quotes: a quoted name may hold commas. */
export function firstFontFamily(value: string) {
  const match = /^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(value);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

/** A cell of the 3×3 alignment matrix: x left→right, y top→bottom. */
export type DesignAlignment = { x: 0 | 1 | 2; y: 0 | 1 | 2 };

const DISTRIBUTED = /^space-/;

function axisIndex(value: string, reversed = false): 0 | 1 | 2 | null {
  if (value === "center") return 1;
  if (/^(start|left|self-start)$/.test(value)) return 0;
  if (/^(end|right|self-end)$/.test(value)) return 2;
  // `normal` packs flex items like flex-start, on the right of a reversed row.
  if (value === "flex-start" || value === "normal") return reversed ? 2 : 0;
  if (value === "flex-end") return reversed ? 0 : 2;
  return null;
}

/** Which matrix axes `justify-*` and `align-items` control, for a flex or grid container. */
function axes(computed: Computed) {
  const grid = computed.display.includes("grid");
  const direction = computed["flex-direction"];
  const column = !grid && direction.startsWith("column");
  const main = grid ? "justify-items" : "justify-content";
  return {
    grid,
    main,
    column,
    reversed: !grid && direction.endsWith("reverse"),
  } as const;
}

/** The highlighted matrix cell, or null when an axis is stretched or distributed. */
// shortcut: `wrap-reverse` flips the cross axis but is ignored here; map it if frames use reversed wrapping.
export function alignmentCell(computed: Computed): DesignAlignment | null {
  const { grid, main, column, reversed } = axes(computed);
  // `normal` stretches grid items on both axes, and flex items across.
  const along =
    grid && /^(normal|legacy)$/.test(computed[main])
      ? null
      : axisIndex(computed[main], reversed);
  const cross =
    computed["align-items"] === "normal"
      ? null
      : axisIndex(computed["align-items"]);
  if (along === null || cross === null) return null;
  return column ? { x: cross, y: along } : { x: along, y: cross };
}

/** The flex `justify-content` as the inspector's option: `flex-start` is on the end side of a reversed row. */
// shortcut: `left`/`right` on a column's main axis mean `start` but map as physical sides; handle the column axis if frames use them there.
export function justifyOption(computed: Computed) {
  const value = computed["justify-content"];
  const index = axisIndex(value, axes(computed).reversed);
  return index === null ? value : (["start", "center", "end"] as const)[index];
}

/** Writes `start`/`end` rather than `flex-*`: they keep their side whatever the direction. */
// shortcut: the matrix assumes left-to-right writing, so in RTL content its left cells write `start` (right); map through the direction if RTL frames appear.
export function alignmentChanges(
  computed: Computed,
  { x, y }: DesignAlignment,
): DesignStyleChanges {
  const { main, column } = axes(computed);
  const values = ["start", "center", "end"] as const;
  const along = values[column ? y : x];
  const cross = values[column ? x : y];
  // A distribution keeps its spacing: only the cross axis moves.
  return DISTRIBUTED.test(computed[main])
    ? { "align-items": cross }
    : { [main]: along, "align-items": cross };
}
