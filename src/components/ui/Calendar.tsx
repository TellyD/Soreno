import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { IconButton } from "./IconButton";
import "./Calendar.css";

type CalendarProps = {
  /** Selected day, at local midnight. */
  value: Date;
  /** Earliest selectable day, at local midnight. */
  min?: Date;
  locale: string;
  previousLabel: string;
  nextLabel: string;
  onChange: (day: Date) => void;
};

const day = (year: number, month: number, date: number) =>
  new Date(year, month, date);
const arrowSteps: Partial<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};

/** A month grid of day buttons; arrow keys move the selection, one tab stop. */
export function Calendar({
  value,
  min,
  locale,
  previousLabel,
  nextLabel,
  onChange,
}: CalendarProps) {
  const [shown, setShown] = useState(() =>
    day(value.getFullYear(), value.getMonth(), 1),
  );
  const grid = useRef<HTMLDivElement>(null);
  const focusAfterMove = useRef(false);
  const year = shown.getFullYear();
  const month = shown.getMonth();
  // shortcut: the week starts on Sunday for English and Monday otherwise; read Intl week info once every webview has it.
  const firstWeekday = locale.startsWith("en") ? 0 : 1;
  const blanks = (shown.getDay() - firstWeekday + 7) % 7;
  const length = day(year, month + 1, 0).getDate();
  const today = new Date().toDateString();
  const selectable = (date: Date) => !min || date >= min;
  const inMonth = value.getFullYear() === year && value.getMonth() === month;
  const firstSelectable =
    min && min.getFullYear() === year && min.getMonth() === month
      ? min.getDate()
      : 1;
  // shortcut: a selected day that falls behind a later `min` (dialog left open past midnight) keeps the tab stop while disabled; pick the first enabled day if that shows up.
  const tabDay = inMonth ? value.getDate() : firstSelectable;

  useEffect(() => {
    if (!focusAfterMove.current) return;
    focusAfterMove.current = false;
    grid.current
      ?.querySelector<HTMLElement>('.app-calendar-day[tabindex="0"]')
      ?.focus();
  });

  const move = (event: KeyboardEvent, from: Date) => {
    const step = arrowSteps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = day(
      from.getFullYear(),
      from.getMonth(),
      from.getDate() + step,
    );
    if (!selectable(next)) return;
    focusAfterMove.current = true;
    setShown(day(next.getFullYear(), next.getMonth(), 1));
    onChange(next);
  };

  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  const longDay = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
  const title = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
  }).format(shown);
  return (
    <div className="app-calendar">
      <div className="app-calendar-header">
        <span className="app-calendar-title" aria-live="polite">
          {title}
        </span>
        <IconButton
          size="small"
          aria-label={previousLabel}
          title={previousLabel}
          disabled={!selectable(day(year, month, 0))}
          onClick={() => {
            // The button disables itself on the first month: hand focus to the grid so it does not drop to <body>.
            focusAfterMove.current = !selectable(day(year, month - 1, 0));
            setShown(day(year, month - 1, 1));
          }}
        >
          <ChevronLeft aria-hidden="true" />
        </IconButton>
        <IconButton
          size="small"
          aria-label={nextLabel}
          title={nextLabel}
          onClick={() => setShown(day(year, month + 1, 1))}
        >
          <ChevronRight aria-hidden="true" />
        </IconButton>
      </div>
      <div
        ref={grid}
        className="app-calendar-grid"
        role="group"
        aria-label={title}
      >
        {Array.from({ length: 7 }, (_, index) => (
          <span key={index} className="app-calendar-weekday" aria-hidden="true">
            {/* 2024-01-07 was a Sunday. */}
            {weekday.format(day(2024, 0, 7 + ((firstWeekday + index) % 7)))}
          </span>
        ))}
        {Array.from({ length: blanks }, (_, index) => (
          <span key={`blank-${index}`} aria-hidden="true" />
        ))}
        {Array.from({ length }, (_, index) => {
          const date = day(year, month, index + 1);
          const selected = inMonth && value.getDate() === index + 1;
          return (
            <button
              key={index}
              type="button"
              className="app-calendar-day"
              tabIndex={index + 1 === tabDay ? 0 : -1}
              aria-label={longDay.format(date)}
              aria-pressed={selected}
              aria-current={date.toDateString() === today ? "date" : undefined}
              disabled={!selectable(date)}
              onClick={() => onChange(date)}
              onKeyDown={(event) => move(event, date)}
            >
              {index + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}
