export type NavigationHistory<T> = {
  entries: T[];
  index: number;
  changedAt: number;
};

// One navigation can commit intermediate locations (the view, then the session it shows): changes this close replace the current entry.
const settleMs = 400;
const maxEntries = 100;

export const emptyNavigationHistory: NavigationHistory<never> = {
  entries: [],
  index: -1,
  changedAt: -Infinity,
};

export function recordLocation<T>(
  history: NavigationHistory<T>,
  location: T,
  now: number,
): NavigationHistory<T> {
  const { entries, index, changedAt } = history;
  if (JSON.stringify(entries[index]) === JSON.stringify(location))
    return history;
  // Replacing keeps the forward entries: a step back also lands through intermediate locations.
  if (index >= 0 && now - changedAt < settleMs)
    return {
      entries: entries.map((entry, i) => (i === index ? location : entry)),
      index,
      changedAt: now,
    };
  const kept = entries.slice(Math.max(0, index + 2 - maxEntries), index + 1);
  return { entries: [...kept, location], index: kept.length, changedAt: now };
}

export function stepHistory<T>(
  history: NavigationHistory<T>,
  step: -1 | 1,
  now: number,
): NavigationHistory<T> {
  const index = history.index + step;
  return index < 0 || index >= history.entries.length
    ? history
    : { ...history, index, changedAt: now };
}

/** How a step's navigation ended: on screen, refused by a guard, or gone. */
export type NavigationResult = "shown" | "refused" | "missing";

/** The history once a step of `step` from `from` ends; `shown` is the location now on screen. */
export function settleStep<T>(
  from: NavigationHistory<T>,
  step: -1 | 1,
  result: NavigationResult,
  shown: T | null,
  now: number,
): NavigationHistory<T> {
  const target = from.index + step;
  if (result === "refused") return from;
  if (result === "missing")
    return {
      ...from,
      entries: from.entries.filter((_, i) => i !== target),
      index: target < from.index ? from.index - 1 : from.index,
    };
  // Still the origin: the target is not rendered yet. Restarting the settle window folds it in when it is.
  const landed =
    shown !== null &&
    JSON.stringify(shown) !== JSON.stringify(from.entries[from.index]);
  return {
    entries: from.entries.map((entry, i) =>
      i === target && landed ? shown : entry,
    ),
    index: target,
    changedAt: now,
  };
}
