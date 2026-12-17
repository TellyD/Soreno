import {
  ALargeSmall,
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Baseline,
  BetweenHorizontalStart,
  Blend,
  CaseLower,
  CaseSensitive,
  CaseUpper,
  Columns2,
  EyeOff,
  Italic,
  Layers,
  LayoutGrid,
  Minus,
  MoveHorizontal,
  MoveVertical,
  Plus,
  RectangleHorizontal,
  RotateCcw,
  Scan,
  SeparatorHorizontal,
  SeparatorVertical,
  SlidersHorizontal,
  Square,
  SquareRoundCorner,
  Strikethrough,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignJustify,
  TextAlignStart,
  TextWrap,
  Underline,
  UnfoldHorizontal,
  UnfoldVertical,
  Pipette,
  Check,
  type LucideIcon,
} from "lucide-react";
import { Popover } from "@base-ui/react/popover";
import { HexAlphaColorPicker } from "react-colorful";
import {
  createContext,
  useContext,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import type {
  DesignBlockStyle,
  DesignStyleChanges,
  DesignStyleProperty,
} from "../../domain/designBlockMessages";
import {
  alignmentCell,
  alignmentChanges,
  colorHex,
  fieldText,
  fieldValue,
  firstFontFamily,
  justifyOption,
  stepText,
} from "../../domain/designBlockStyle";
import { isImeComposing } from "../../domain/keyboard";
import { useI18n, type TranslationKey } from "../../i18n";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { MenuSurface } from "../ui/Menu";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";
import "./DesignBlockInspector.css";

type Edit = {
  style: DesignBlockStyle;
  preview: (changes: DesignStyleChanges) => void;
  commit: (changes: DesignStyleChanges) => void;
  revert: () => void;
};

type InspectorKey = TranslationKey extends infer Key
  ? Key extends `design.inspector.${infer Name}`
    ? Name
    : never
  : never;

const EditContext = createContext<Edit | null>(null);
const useEdit = () => useContext(EditContext)!;

type Side = "top" | "right" | "bottom" | "left";
const SIDES: Side[] = ["top", "right", "bottom", "left"];
const CORNERS = [
  "top-left",
  "top-right",
  "bottom-right",
  "bottom-left",
] as const;
const GENERIC_FONTS = ["system-ui", "sans-serif", "serif", "monospace"];
// CSS generic families: quoted, they'd name a nonexistent font.
const GENERIC_KEYWORDS = [
  ...GENERIC_FONTS,
  "cursive",
  "fantasy",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
];
const WEIGHTS = [
  ["100", "thin"],
  ["200", "extraLight"],
  ["300", "light"],
  ["400", "regular"],
  ["500", "medium"],
  ["600", "semibold"],
  ["700", "bold"],
  ["800", "extraBold"],
  ["900", "black"],
] as const;
const MATRIX = [
  ["topLeft", "top", "topRight"],
  ["left", "center", "right"],
  ["bottomLeft", "bottom", "bottomRight"],
] as const;

// Every property reads empty: the panel stays in place, disabled, until a block is picked.
const NO_STYLE: DesignBlockStyle = {
  label: "",
  computed: new Proxy({} as DesignBlockStyle["computed"], { get: () => "" }),
  inline: {},
  parent: { display: "", flexDirection: "" },
  fonts: [],
  colors: [],
};

// Chromium only (WebView2): WebKit on macOS and Linux has no EyeDropper.
const EyeDropper = (
  globalThis as {
    EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> };
  }
).EyeDropper;

const valueOf = (style: DesignBlockStyle, property: DesignStyleProperty) =>
  style.inline[property] ?? style.computed[property] ?? "";

const every = (properties: readonly DesignStyleProperty[], value: string) =>
  Object.fromEntries(
    properties.map((property) => [property, value]),
  ) as DesignStyleChanges;

/** Flex and grid spellings of one alignment, as the inspector's options name it. */
const alignment = (value: string) =>
  value
    .replace(/^(flex-|self-)/, "")
    .replace(/^left$/, "start")
    .replace(/^right$/, "end");

type Draft = {
  text: string;
  style: DesignBlockStyle;
  previewed: boolean;
  committed: boolean;
};

/**
 * A text field on `property` that writes every `targets` declaration.
 * Its draft stays shown after a commit until the frame reports the saved style.
 */
function useField(
  property: DesignStyleProperty,
  targets: readonly DesignStyleProperty[] = [property],
  numeric = true,
) {
  const edit = useEdit();
  const { style } = edit;
  const [draft, setDraft] = useState<Draft | null>(null);
  // Typing survives a style report (a reload, a later layout); a committed draft yields to the next one.
  const current =
    draft && (!draft.committed || draft.style === style) ? draft : null;
  const text = current?.text ?? fieldText(property, valueOf(style, property));
  // A border width shows only on a side with a style: an unstyled edited side becomes solid.
  const changes = (value: string) => {
    const next = every(targets, value);
    if (value && /^border-.*-width$/.test(property))
      for (const target of targets) {
        const side = target.replace(/-width$/, "-style") as DesignStyleProperty;
        if (style.computed[side] === "none") next[side] = "solid";
      }
    return next;
  };

  function show(next: string) {
    setDraft({ text: next, style, previewed: true, committed: false });
    edit.preview(changes(fieldValue(property, next)));
  }

  /** Ends a draft: saves it, or drops its preview. */
  function end(keep: boolean) {
    if (!current || current.committed) return;
    if (keep) save(current.text);
    else {
      if (current.previewed) edit.revert();
      setDraft(null);
    }
  }

  function save(next: string) {
    const value = fieldValue(property, next);
    // An invalid value would save nothing and stay shown.
    if (value && globalThis.CSS?.supports(property, value) === false) {
      edit.revert();
      setDraft(null);
      return;
    }
    edit.commit(changes(value));
    setDraft({ text: next, style, previewed: false, committed: true });
  }

  /** Steps from the rendered value unless the declared one is a plain number (not `auto`, `var(--x-4)`). */
  const base = () =>
    /^-?\d*\.?\d/.test(text.trim())
      ? text
      : fieldText(property, style.computed[property] ?? "");

  function scrub(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    // Ends a frame text edit or commits a typed field; canvas and button focus stay for their shortcuts.
    // shortcut: the blurred frame or field leaves focus on the body, so block keys need a click on the canvas first; hand focus to the canvas if keyboard users hit it.
    const focused = document.activeElement;
    if (
      focused instanceof HTMLIFrameElement ||
      focused instanceof HTMLInputElement ||
      focused instanceof HTMLTextAreaElement
    )
      focused.blur();
    // Also keeps the field from taking focus: a drag on the label isn't a click into it.
    event.preventDefault();
    const handle = event.currentTarget;
    const start = event.clientX;
    const from = base();
    let last: string | null = null;
    handle.setPointerCapture(event.pointerId);
    const move = (moved: globalThis.PointerEvent) => {
      const delta =
        Math.round(moved.clientX - start) * (moved.shiftKey ? 10 : 1);
      const next = stepText(property, from, delta);
      if (next === (last ?? from)) return;
      last = next;
      show(next);
    };
    // Only a release saves: Escape or a lost pointer drops the preview.
    const finish = (save?: (text: string) => void) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", release);
      handle.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("keydown", escape, true);
      if (last === null) return;
      if (save) save(last);
      else {
        edit.revert();
        setDraft(null);
      }
    };
    const release = () => finish(save);
    const cancel = () => finish();
    const escape = (key: globalThis.KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", release);
    handle.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", escape, true);
  }

  return {
    text,
    drafting: !!current,
    end,
    scrub,
    input: {
      value: text,
      onChange: (event: { currentTarget: HTMLInputElement }) =>
        setDraft({
          text: event.currentTarget.value,
          style,
          previewed: current?.previewed ?? false,
          committed: false,
        }),
      onFocus: (event: { currentTarget: HTMLInputElement }) =>
        event.currentTarget.select(),
      onBlur: () => end(true),
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (isImeComposing(event.nativeEvent)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          end(true);
        } else if (event.key === "Escape" && current) {
          event.preventDefault();
          if (current.previewed) edit.revert();
          setDraft(null);
        } else if (
          numeric &&
          (event.key === "ArrowUp" || event.key === "ArrowDown")
        ) {
          event.preventDefault();
          const delta =
            (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1);
          show(stepText(property, base(), delta));
        }
      },
    },
    show,
    save,
  };
}

function Field({
  property,
  targets,
  label,
  prefix,
  suffix,
  numeric = true,
}: {
  property: DesignStyleProperty;
  targets?: readonly DesignStyleProperty[];
  label: string;
  prefix: ReactNode;
  suffix?: string;
  numeric?: boolean;
}) {
  const field = useField(property, targets, numeric);
  return (
    <Input
      size="small"
      className="design-inspector-field"
      aria-label={label}
      title={label}
      spellCheck={false}
      startIcon={
        <span
          className={numeric ? "design-inspector-scrub" : undefined}
          aria-hidden="true"
          onPointerDown={numeric ? field.scrub : undefined}
        >
          {prefix}
        </span>
      }
      endIcon={suffix}
      {...field.input}
    />
  );
}

function ColorField({
  property,
  targets,
  label,
}: {
  property: DesignStyleProperty;
  targets?: readonly DesignStyleProperty[];
  label: string;
}) {
  const { t } = useI18n();
  const field = useField(property, targets, false);
  const { style } = useEdit();
  const declared = colorHex(field.text);
  // A frame-local expression (`var(--brand)`) resolves only in the frame: use its rendered rgb().
  const hex = declared ?? colorHex(style.computed[property] ?? "");
  // Rendered colors read as rgb(): shown as hex, but never rewritten mid-typing.
  const text = field.drafting
    ? field.text
    : declared?.endsWith("00") && declared.length === 9
      ? "transparent"
      : (declared ?? field.text);
  return (
    <Input
      size="small"
      className="design-inspector-field"
      aria-label={label}
      title={label}
      spellCheck={false}
      startIcon={
        <Popover.Root
          // Modal: its backdrop catches clicks that would reach a frame and skip the close/save.
          modal
          // A drag previews; closing saves it, Escape drops it.
          onOpenChange={(open, { reason }) => {
            if (!open) field.end(reason !== "escape-key");
          }}
        >
          <Popover.Trigger
            className="design-inspector-swatch"
            style={{ "--swatch-color": hex ?? field.text } as CSSProperties}
            aria-label={label}
            title={label}
          />
          <Popover.Portal>
            <Popover.Positioner
              className="design-color-positioner"
              align="start"
              collisionPadding={8}
              sideOffset={6}
            >
              <Popover.Popup
                // The portal still bubbles through the field, which would take focus.
                onMouseDown={(event) => event.stopPropagation()}
                render={
                  <MenuSurface
                    className="design-color-popup"
                    role="dialog"
                    aria-modal="true"
                    aria-label={label}
                  />
                }
              >
                <HexAlphaColorPicker
                  color={hex ?? "#000000"}
                  onChange={field.show}
                />
                <div className="design-color-swatches">
                  {EyeDropper && (
                    <IconButton
                      size="small"
                      aria-label={t("design.inspector.eyedropper")}
                      title={t("design.inspector.eyedropper")}
                      onClick={() =>
                        new EyeDropper().open().then(
                          ({ sRGBHex }) => field.save(sRGBHex),
                          () => {}, // Escape cancels the pick.
                        )
                      }
                    >
                      <Pipette size={14} />
                    </IconButton>
                  )}
                  {style.colors.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className="design-inspector-swatch"
                      style={{ "--swatch-color": color } as CSSProperties}
                      aria-label={color}
                      title={color}
                      onClick={() => field.save(color)}
                    />
                  ))}
                  {/* Base UI traps focus in a modal popover only when it holds a Close part. */}
                  <Popover.Close
                    className="design-color-done"
                    aria-label={t("design.inspector.colorDone")}
                    title={t("design.inspector.colorDone")}
                    render={
                      <IconButton size="small">
                        <Check size={14} />
                      </IconButton>
                    }
                  />
                </div>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      }
      {...field.input}
      value={text}
    />
  );
}

function Choice({
  properties,
  label,
  options,
  value,
  search,
  write = (next) => next,
}: {
  properties: readonly DesignStyleProperty[];
  label: string;
  options: readonly { value: string; label: string; separated?: boolean }[];
  value?: string;
  search?: { placeholder: string; empty: string };
  write?: (value: string) => string;
}) {
  const { style, commit } = useEdit();
  const current = value ?? style.computed[properties[0]];
  return (
    <Select
      size="small"
      aria-label={label}
      title={label}
      value={current}
      valueLabel={
        options.find((option) => option.value === current)?.label ?? current
      }
      options={options}
      search={search}
      onValueChange={(next) => {
        if (next !== current) commit(every(properties, write(next)));
      }}
    />
  );
}

function Segments({
  property,
  label,
  value,
  items,
}: {
  property: DesignStyleProperty;
  label: string;
  value: string;
  items: readonly (readonly [string, LucideIcon, string])[];
}) {
  const { commit } = useEdit();
  return (
    <SegmentedControl className="design-inspector-segments" aria-label={label}>
      {items.map(([item, Icon, title]) => (
        <SegmentedControlItem
          key={item}
          selected={item === value}
          aria-label={title}
          title={title}
          onClick={() => {
            if (item !== value) commit({ [property]: item });
          }}
        >
          <Icon size={14} />
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

function Toggle({
  label,
  selected,
  onClick,
  children,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconButton
      size="small"
      aria-label={label}
      aria-pressed={selected}
      title={label}
      selected={selected}
      onClick={onClick}
    >
      {children}
    </IconButton>
  );
}

/** Without children, only the title row shows, dimmed, as an unset Fill or Border. */
function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section
      className={`design-inspector-section${children ? "" : " is-empty"}`}
    >
      <div className="design-inspector-section-header">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A small caption over a control group; the controls carry their own accessible names. */
function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="design-inspector-group">
      <span className="design-inspector-caption" aria-hidden="true">
        {label}
      </span>
      {children}
    </div>
  );
}

function SectionAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconButton
      size="small"
      className="design-inspector-action"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </IconButton>
  );
}

function Matrix() {
  const { t } = useI18n();
  const { style, commit } = useEdit();
  const cell = alignmentCell(style.computed);
  return (
    <div
      className="design-inspector-matrix"
      role="group"
      aria-label={t("design.inspector.alignment")}
    >
      {MATRIX.map((row, y) =>
        row.map((name, x) => {
          const label = t(`design.inspector.align.${name}`);
          return (
            <button
              key={name}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={cell?.x === x && cell.y === y}
              onClick={() =>
                commit(
                  alignmentChanges(style.computed, {
                    x: x as 0 | 1 | 2,
                    y: y as 0 | 1 | 2,
                  }),
                )
              }
            />
          );
        }),
      )}
    </div>
  );
}

const SPACING_ICONS = {
  padding: [UnfoldHorizontal, UnfoldVertical],
  margin: [MoveHorizontal, MoveVertical],
} as const;

/** Horizontal and vertical values, or each side once an axis holds two values. */
function Spacing({ kind }: { kind: "margin" | "padding" }) {
  const { t } = useI18n();
  const { computed } = useEdit().style;
  const [each, setEach] = useState<boolean | null>(null);
  const side = (name: Side) => `${kind}-${name}` as const;
  const split =
    each ??
    (computed[side("left")] !== computed[side("right")] ||
      computed[side("top")] !== computed[side("bottom")]);
  const [Horizontal, Vertical] = SPACING_ICONS[kind];
  const toggle = t(`design.inspector.${kind}Sides`);
  return (
    <Group label={t(`design.inspector.${kind}`)}>
      <div className="design-inspector-line">
        {split ? (
          <div className="design-inspector-row">
            {SIDES.map((name) => (
              <Field
                key={name}
                property={side(name)}
                label={t(`design.inspector.${kind}.${name}`)}
                prefix={t(`design.inspector.short.${name}`)}
              />
            ))}
          </div>
        ) : (
          <>
            <Field
              property={side("left")}
              targets={[side("left"), side("right")]}
              label={t(`design.inspector.${kind}.horizontal`)}
              prefix={<Horizontal />}
            />
            <Field
              property={side("top")}
              targets={[side("top"), side("bottom")]}
              label={t(`design.inspector.${kind}.vertical`)}
              prefix={<Vertical />}
            />
          </>
        )}
        <Toggle label={toggle} selected={split} onClick={() => setEach(!split)}>
          <Scan />
        </Toggle>
      </div>
    </Group>
  );
}

const LIMITS = [
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "overflow",
] as const;

export function DesignBlockInspector({
  style: picked,
  onPreview,
  onCommit,
  onRevert,
  ref,
}: {
  style: DesignBlockStyle | null;
  onPreview: (changes: DesignStyleChanges) => void;
  onCommit: (changes: DesignStyleChanges) => void;
  onRevert: () => void;
  ref?: Ref<HTMLElement>;
}) {
  const { t } = useI18n();
  const style = picked ?? NO_STYLE;
  // Unset, each side shows separately when they differ.
  const [eachSide, setEachSide] = useState<boolean | null>(null);
  const [eachCorner, setEachCorner] = useState<boolean | null>(null);
  const differ = (properties: readonly DesignStyleProperty[]) =>
    new Set(properties.map((property) => style.computed[property])).size > 1;
  const splitBorder =
    eachSide ?? differ(SIDES.map((side) => `border-${side}-width` as const));
  const splitRadius =
    eachCorner ??
    differ(CORNERS.map((corner) => `border-${corner}-radius` as const));
  // Min, max and overflow stay folded unless the block sets one.
  const [limits, setLimits] = useState(() =>
    LIMITS.some((property) => style.inline[property]),
  );
  const { computed, parent } = style;
  const background = colorHex(computed["background-color"]);
  // colorHex doesn't parse oklch()/lab()/color(), e.g. Tailwind v4's palette.
  const filled = background
    ? !(background.length === 9 && background.endsWith("00"))
    : !["", "transparent"].includes(computed["background-color"] ?? "");
  const borderSide = SIDES.find(
    (side) => parseFloat(computed[`border-${side}-width`]) > 0,
  );
  const bordered = borderSide !== undefined;
  const display = computed.display;
  const flex = /flex/.test(display);
  const grid = /grid/.test(display);
  const parentFlex = /flex/.test(parent.display);
  const parentGrid = /grid/.test(parent.display);
  const label = (key: InspectorKey) => t(`design.inspector.${key}`);
  const options = (values: readonly string[], prefix: string) =>
    values.map((value) => ({
      value,
      label: t(`design.inspector.${prefix}.${value}` as TranslationKey),
    }));
  const family = firstFontFamily(computed["font-family"]);
  const families = [
    ...new Set([family, ...style.fonts].filter(Boolean)),
  ].filter((name) => !GENERIC_FONTS.includes(name));
  const decorations = computed["text-decoration-line"].split(" ");
  const decorate = (line: string) => {
    const next = decorations.includes(line)
      ? decorations.filter((item) => item !== line && item !== "none")
      : [...decorations.filter((item) => item !== "none"), line];
    onCommit({ "text-decoration-line": next.join(" ") || "none" });
  };
  const sides = (format: (side: Side) => DesignStyleProperty) =>
    SIDES.map(format);
  const alignAndGap = (
    <div className="design-inspector-row">
      <Group label={label("alignment")}>
        <Matrix />
      </Group>
      <Group label={label("gap")}>
        <div className="design-inspector-stack">
          <Field
            property="column-gap"
            label={label("columnGap")}
            prefix={<SeparatorVertical />}
          />
          <Field
            property="row-gap"
            label={label("rowGap")}
            prefix={<SeparatorHorizontal />}
          />
        </div>
      </Group>
    </div>
  );

  return (
    <EditContext.Provider
      value={{ style, preview: onPreview, commit: onCommit, revert: onRevert }}
    >
      <aside
        ref={ref}
        className="design-block-inspector"
        aria-label={label("label")}
      >
        <h2 className="design-inspector-title" title={style.label}>
          {style.label || label("none")}
        </h2>

        <fieldset className="design-inspector-body" disabled={!picked}>
          <Section title={label("layout")}>
            <Group label={label("display")}>
              <Segments
                property="display"
                label={label("display")}
                value={display.replace(/^inline-(flex|grid)$/, "$1")}
                items={[
                  ["block", Square, label("display.block")],
                  [
                    "inline-block",
                    RectangleHorizontal,
                    label("display.inline-block"),
                  ],
                  ["flex", Columns2, label("display.flex")],
                  ["grid", LayoutGrid, label("display.grid")],
                  ["none", EyeOff, label("display.none")],
                ]}
              />
            </Group>
            {flex ? (
              <>
                <Group label={label("direction")}>
                  <div className="design-inspector-line">
                    <Segments
                      property="flex-direction"
                      label={label("direction")}
                      value={computed["flex-direction"]}
                      items={[
                        ["row", ArrowRight, label("direction.row")],
                        ["column", ArrowDown, label("direction.column")],
                        [
                          "row-reverse",
                          ArrowLeft,
                          label("direction.row-reverse"),
                        ],
                        [
                          "column-reverse",
                          ArrowUp,
                          label("direction.column-reverse"),
                        ],
                      ]}
                    />
                    <Toggle
                      label={label("wrap")}
                      selected={computed["flex-wrap"] !== "nowrap"}
                      onClick={() =>
                        onCommit({
                          "flex-wrap":
                            computed["flex-wrap"] === "nowrap"
                              ? "wrap"
                              : "nowrap",
                        })
                      }
                    >
                      <TextWrap />
                    </Toggle>
                  </div>
                </Group>
                {alignAndGap}
                <div className="design-inspector-row">
                  <Group label={label("justify")}>
                    <Choice
                      properties={["justify-content"]}
                      label={label("justify")}
                      value={justifyOption(computed)}
                      options={options(
                        [
                          "start",
                          "center",
                          "end",
                          "space-between",
                          "space-around",
                          "space-evenly",
                        ],
                        "justify",
                      )}
                    />
                  </Group>
                  <Group label={label("alignItems")}>
                    <Choice
                      properties={["align-items"]}
                      label={label("alignItems")}
                      value={alignment(computed["align-items"]).replace(
                        /^normal$/,
                        "stretch",
                      )}
                      options={options(
                        ["start", "center", "end", "stretch", "baseline"],
                        "align",
                      )}
                    />
                  </Group>
                </div>
              </>
            ) : null}
            {grid ? (
              <>
                <div className="design-inspector-row">
                  <Field
                    property="grid-template-columns"
                    label={label("columns")}
                    prefix={<Columns2 />}
                  />
                  <Field
                    property="grid-template-rows"
                    label={label("rows")}
                    prefix={<BetweenHorizontalStart />}
                  />
                </div>
                {alignAndGap}
                <Group label={label("flow")}>
                  <Choice
                    properties={["grid-auto-flow"]}
                    label={label("flow")}
                    options={options(
                      ["row", "column", "row dense", "column dense"],
                      "flow",
                    )}
                  />
                </Group>
              </>
            ) : null}
          </Section>

          {parentFlex || parentGrid ? (
            <Section title={label("parent")}>
              {/* shortcut: an explicit `align-self: normal` reads as Auto, so Auto can't be written over it; keep `normal` apart if frames set it. */}
              <Group label={label("alignSelf")}>
                <Choice
                  properties={["align-self"]}
                  label={label("alignSelf")}
                  value={alignment(computed["align-self"]).replace(
                    /^normal$/,
                    "auto",
                  )}
                  options={options(
                    ["auto", "start", "center", "end", "stretch", "baseline"],
                    "align",
                  )}
                />
              </Group>
              {parentFlex ? (
                <>
                  <div className="design-inspector-row">
                    <Field
                      property="flex-grow"
                      label={label("grow")}
                      prefix={label("short.grow")}
                    />
                    <Field
                      property="flex-shrink"
                      label={label("shrink")}
                      prefix={label("short.shrink")}
                    />
                  </div>
                  <div className="design-inspector-row">
                    <Field
                      property="flex-basis"
                      label={label("basis")}
                      prefix={label("short.basis")}
                    />
                    <Field
                      property="order"
                      label={label("order")}
                      prefix={label("short.order")}
                    />
                  </div>
                </>
              ) : (
                <div className="design-inspector-row">
                  <Field
                    property="grid-column"
                    label={label("gridColumn")}
                    prefix={<Columns2 />}
                  />
                  <Field
                    property="grid-row"
                    label={label("gridRow")}
                    prefix={<BetweenHorizontalStart />}
                  />
                </div>
              )}
            </Section>
          ) : null}

          <Section title={label("size")}>
            <div className="design-inspector-line">
              <Field
                property="width"
                label={label("width")}
                prefix={label("short.width")}
              />
              <Field
                property="height"
                label={label("height")}
                prefix={label("short.height")}
              />
              <Toggle
                label={label("sizeLimits")}
                selected={limits}
                onClick={() => setLimits(!limits)}
              >
                <SlidersHorizontal />
              </Toggle>
            </div>
            {limits ? (
              <>
                <div className="design-inspector-row">
                  <Field
                    property="min-width"
                    label={label("minWidth")}
                    prefix={label("short.minWidth")}
                  />
                  <Field
                    property="max-width"
                    label={label("maxWidth")}
                    prefix={label("short.maxWidth")}
                  />
                  <Field
                    property="min-height"
                    label={label("minHeight")}
                    prefix={label("short.minHeight")}
                  />
                  <Field
                    property="max-height"
                    label={label("maxHeight")}
                    prefix={label("short.maxHeight")}
                  />
                </div>
                <Choice
                  properties={["overflow"]}
                  label={label("overflow")}
                  options={options(
                    ["visible", "hidden", "clip", "auto", "scroll"],
                    "overflow",
                  )}
                />
              </>
            ) : null}
          </Section>

          <Section title={label("spacing")}>
            <Spacing kind="padding" />
            <Spacing kind="margin" />
          </Section>

          <Section title={label("position")}>
            <Choice
              properties={["position"]}
              label={label("position")}
              options={options(
                ["static", "relative", "absolute", "fixed", "sticky"],
                "position",
              )}
            />
            {/^(relative|absolute|fixed|sticky)$/.test(computed.position) ? (
              <div className="design-inspector-row">
                {SIDES.map((side) => (
                  <Field
                    key={side}
                    property={side}
                    label={label(`offset.${side}`)}
                    prefix={label(`short.${side}`)}
                  />
                ))}
                <Field
                  property="z-index"
                  label={label("zIndex")}
                  prefix={<Layers />}
                />
              </div>
            ) : null}
            {style.inline.transform ? (
              <Button
                size="small"
                startIcon={<RotateCcw />}
                onClick={() => onCommit({ transform: "" })}
              >
                {label("resetTransform")}
              </Button>
            ) : null}
          </Section>

          <Section title={label("typography")}>
            <Choice
              properties={["font-family"]}
              label={label("font")}
              value={family}
              options={[
                ...families.map((name) => ({ value: name, label: name })),
                ...GENERIC_FONTS.map((name, index) => ({
                  value: name,
                  label: name,
                  separated: index === 0 && families.length > 0,
                })),
              ]}
              // Quoted, a family name is never read as a keyword.
              write={(name) =>
                GENERIC_KEYWORDS.includes(name) ? name : JSON.stringify(name)
              }
              search={{
                placeholder: label("fontSearch"),
                empty: label("fontEmpty"),
              }}
            />
            <div className="design-inspector-row">
              <Field
                property="font-size"
                label={label("fontSize")}
                prefix={<ALargeSmall />}
              />
              <Choice
                properties={["font-weight"]}
                label={label("fontWeight")}
                options={WEIGHTS.map(([value, name]) => ({
                  value,
                  label: label(`weight.${name}`),
                }))}
              />
              <Field
                property="line-height"
                label={label("lineHeight")}
                prefix={<Baseline />}
              />
              <Field
                property="letter-spacing"
                label={label("letterSpacing")}
                prefix={<ArrowLeftRight />}
              />
            </div>
            <ColorField property="color" label={label("color")} />
            <div className="design-inspector-line">
              {/* shortcut: `start`/`end` read as left/right, so right-to-left text shows the opposite side; resolve them with the block's direction if RTL frames appear. */}
              <Segments
                property="text-align"
                label={label("textAlign")}
                value={computed["text-align"]
                  .replace(/^start$/, "left")
                  .replace(/^end$/, "right")}
                items={[
                  ["left", TextAlignStart, label("textAlign.left")],
                  ["center", TextAlignCenter, label("textAlign.center")],
                  ["right", TextAlignEnd, label("textAlign.right")],
                  ["justify", TextAlignJustify, label("textAlign.justify")],
                ]}
              />
              <Toggle
                label={label("italic")}
                selected={/^(italic|oblique)/.test(computed["font-style"])}
                onClick={() =>
                  onCommit({
                    "font-style":
                      computed["font-style"] === "normal" ? "italic" : "normal",
                  })
                }
              >
                <Italic />
              </Toggle>
              <Toggle
                label={label("underline")}
                selected={decorations.includes("underline")}
                onClick={() => decorate("underline")}
              >
                <Underline />
              </Toggle>
              <Toggle
                label={label("lineThrough")}
                selected={decorations.includes("line-through")}
                onClick={() => decorate("line-through")}
              >
                <Strikethrough />
              </Toggle>
            </div>
            <Segments
              property="text-transform"
              label={label("textTransform")}
              value={computed["text-transform"]}
              items={[
                ["none", Minus, label("textTransform.none")],
                ["uppercase", CaseUpper, label("textTransform.uppercase")],
                ["lowercase", CaseLower, label("textTransform.lowercase")],
                [
                  "capitalize",
                  CaseSensitive,
                  label("textTransform.capitalize"),
                ],
              ]}
            />
          </Section>

          <Section title={label("appearance")}>
            <div className="design-inspector-row">
              <Group label={label("opacity")}>
                <Field
                  property="opacity"
                  label={label("opacity")}
                  prefix={<Blend />}
                  suffix="%"
                />
              </Group>
              <Group label={label("radius")}>
                <div className="design-inspector-line">
                  {splitRadius ? null : (
                    <Field
                      property="border-top-left-radius"
                      targets={CORNERS.map(
                        (corner) => `border-${corner}-radius` as const,
                      )}
                      label={label("radius")}
                      prefix={<SquareRoundCorner />}
                    />
                  )}
                  <Toggle
                    label={label("radiusCorners")}
                    selected={splitRadius}
                    onClick={() => setEachCorner(!splitRadius)}
                  >
                    <Scan />
                  </Toggle>
                </div>
              </Group>
            </div>
            {splitRadius ? (
              <div className="design-inspector-row">
                {CORNERS.map((corner, index) => (
                  <Field
                    key={corner}
                    property={`border-${corner}-radius`}
                    label={label(`radius.${corner}`)}
                    // The icon's rounded corner is its top right one.
                    prefix={
                      <SquareRoundCorner
                        style={{ rotate: `${index * 90 - 90}deg` }}
                      />
                    }
                  />
                ))}
              </div>
            ) : null}
          </Section>

          <Section
            title={label("fill")}
            action={
              filled ? (
                <SectionAction
                  label={label("removeFill")}
                  onClick={() =>
                    onCommit({ "background-color": "transparent" })
                  }
                >
                  <Minus />
                </SectionAction>
              ) : (
                <SectionAction
                  label={label("addFill")}
                  onClick={() => onCommit({ "background-color": "#ffffff" })}
                >
                  <Plus />
                </SectionAction>
              )
            }
          >
            {filled ? (
              <ColorField
                property="background-color"
                label={label("background")}
              />
            ) : null}
          </Section>

          <Section
            title={label("border")}
            action={
              bordered ? (
                <SectionAction
                  label={label("removeBorder")}
                  onClick={() =>
                    onCommit({
                      ...every(
                        sides((side) => `border-${side}-width`),
                        "",
                      ),
                      ...every(
                        sides((side) => `border-${side}-style`),
                        "none",
                      ),
                    })
                  }
                >
                  <Minus />
                </SectionAction>
              ) : (
                <SectionAction
                  label={label("addBorder")}
                  onClick={() =>
                    onCommit({
                      ...every(
                        sides((side) => `border-${side}-width`),
                        "1px",
                      ),
                      ...every(
                        sides((side) => `border-${side}-style`),
                        "solid",
                      ),
                    })
                  }
                >
                  <Plus />
                </SectionAction>
              )
            }
          >
            {bordered ? (
              <>
                <div className="design-inspector-line">
                  {splitBorder ? null : (
                    <Field
                      property="border-top-width"
                      targets={sides((side) => `border-${side}-width`)}
                      label={label("borderWidth")}
                      prefix={<Square />}
                    />
                  )}
                  <Choice
                    properties={sides((side) => `border-${side}-style`)}
                    label={label("borderStyle")}
                    // Mixed sides select nothing, so any choice writes all four.
                    value={
                      differ(sides((side) => `border-${side}-style`))
                        ? ""
                        : computed["border-top-style"]
                    }
                    options={options(
                      ["none", "solid", "dashed", "dotted", "double"],
                      "borderStyle",
                    )}
                  />
                  <Toggle
                    label={label("borderSides")}
                    selected={splitBorder}
                    onClick={() => setEachSide(!splitBorder)}
                  >
                    <Scan />
                  </Toggle>
                </div>
                {splitBorder ? (
                  <div className="design-inspector-row">
                    {SIDES.map((side) => (
                      <Field
                        key={side}
                        property={`border-${side}-width`}
                        label={label(`borderWidth.${side}`)}
                        prefix={label(`short.${side}`)}
                      />
                    ))}
                  </div>
                ) : null}
                <ColorField
                  property={`border-${borderSide ?? "top"}-color`}
                  targets={sides((side) => `border-${side}-color`)}
                  label={label("borderColor")}
                />
              </>
            ) : null}
          </Section>
        </fieldset>
      </aside>
    </EditContext.Provider>
  );
}
