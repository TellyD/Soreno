import {
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Columns3,
  Monitor,
  RotateCw,
  Rows3,
  Smartphone,
  Tablet,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { DesignFrame } from "../../domain/design";
import { designArrange, designFrameSize } from "../../domain/designCanvas";
import { isImeComposing } from "../../domain/keyboard";
import { useI18n } from "../../i18n";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";

const presets = [
  ["phone", Smartphone, 390, 844],
  ["tablet", Tablet, 768, 1024],
  ["desktop", Monitor, 1440, 900],
] as const;

const arrangements = [
  ["left", AlignHorizontalJustifyStart],
  ["centerX", AlignHorizontalJustifyCenter],
  ["right", AlignHorizontalJustifyEnd],
  ["top", AlignVerticalJustifyStart],
  ["centerY", AlignVerticalJustifyCenter],
  ["bottom", AlignVerticalJustifyEnd],
  ["row", Columns3],
  ["column", Rows3],
] as const;

function Dimension({
  frame,
  field,
  onChange,
  focusCanvas,
}: {
  frame: DesignFrame;
  field: "width" | "height";
  onChange: (frames: DesignFrame[]) => void;
  focusCanvas: () => void;
}) {
  const { t } = useI18n();
  // Typed text, kept while the frame changes elsewhere; null shows the frame's current value.
  const [draft, setDraft] = useState<string | null>(null);
  const value = String(frame[field]);
  const label = t(`design.canvas.${field}`);
  const ref = useRef<HTMLInputElement>(null);
  // React rewrites the focused, untouched field and drops its focus selection; reselect so typing replaces it.
  useLayoutEffect(() => {
    const input = ref.current;
    if (draft === null && input === document.activeElement) input?.select();
  }, [value, draft]);
  return (
    <Input
      ref={ref}
      size="small"
      inputMode="numeric"
      aria-label={label}
      title={label}
      value={draft ?? value}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (isImeComposing(event.nativeEvent)) return;
        // The blur below runs in this same handler, before the cleared draft renders.
        if (event.key === "Escape") event.currentTarget.value = value;
        else if (event.key !== "Enter") return;
        event.preventDefault();
        focusCanvas();
      }}
      onBlur={(event) => {
        const text = event.currentTarget.value.trim();
        setDraft(null);
        if (text === value || !/^\d+$/.test(text)) return;
        const size = designFrameSize(Number(text));
        if (size !== frame[field]) onChange([{ ...frame, [field]: size }]);
      }}
    />
  );
}

export function DesignSelectionTools({
  selection,
  onChange,
  focusCanvas,
}: {
  selection: readonly DesignFrame[];
  onChange: (frames: DesignFrame[]) => void;
  focusCanvas: () => void;
}) {
  const { t } = useI18n();
  // shortcut: a tool used before arrow keyup can save a pending nudge twice; commit it first if users combine these gestures.
  const [frame] = selection;
  const single = selection.length === 1;

  function dimension(field: "width" | "height") {
    return (
      <Dimension
        key={`${frame.id}:${field}`}
        frame={frame}
        field={field}
        onChange={onChange}
        focusCanvas={focusCanvas}
      />
    );
  }

  return (
    <div
      className="design-canvas-toolbar design-canvas-selection"
      role="toolbar"
      aria-label={t(
        single ? "design.canvas.dimensions" : "design.canvas.arrange",
      )}
    >
      {single ? (
        <>
          {dimension("width")}
          <span aria-hidden="true">×</span>
          {dimension("height")}
          <IconButton
            size="small"
            title={t("design.canvas.swap")}
            aria-label={t("design.canvas.swap")}
            disabled={frame.width === frame.height}
            onClick={() =>
              onChange([{ ...frame, width: frame.height, height: frame.width }])
            }
          >
            <RotateCw />
          </IconButton>
          <span
            className="design-canvas-toolbar-separator"
            aria-hidden="true"
          />
          {/* shortcut: two presets queued behind undo can mix dimensions; diff at dequeue if local saves stall. */}
          {presets.map(([device, Icon, width, height]) => {
            const label = `${t(`design.canvas.${device}`)} (${width} × ${height})`;
            const active = frame.width === width && frame.height === height;
            return (
              <IconButton
                key={device}
                size="small"
                title={label}
                aria-label={label}
                selected={active}
                aria-pressed={active}
                onClick={() => {
                  if (!active) onChange([{ ...frame, width, height }]);
                }}
              >
                <Icon />
              </IconButton>
            );
          })}
        </>
      ) : (
        arrangements.map(([action, Icon]) => {
          const label = t(`design.canvas.${action}`);
          return (
            <IconButton
              key={action}
              size="small"
              title={label}
              aria-label={label}
              onClick={() => {
                const moved = designArrange(selection, action);
                if (moved.length) onChange(moved);
              }}
            >
              <Icon />
            </IconButton>
          );
        })
      )}
    </div>
  );
}
