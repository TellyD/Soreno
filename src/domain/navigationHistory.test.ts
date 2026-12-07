import { describe, expect, it } from "vitest";
import {
  emptyNavigationHistory,
  recordLocation,
  settleStep,
  stepHistory,
  type NavigationHistory,
} from "./navigationHistory";

const visit = (locations: string[]) =>
  locations.reduce<NavigationHistory<string>>(
    (history, location, i) => recordLocation(history, location, i * 1000),
    emptyNavigationHistory,
  );

describe("navigation history", () => {
  it("drops the forward entries when a new location follows a step back", () => {
    const back = stepHistory(visit(["a", "b", "c"]), -1, 5000);
    expect(back.entries[back.index]).toBe("b");
    const next = recordLocation(back, "d", 9000);
    expect(next.entries).toEqual(["a", "b", "d"]);
    expect(stepHistory(next, 1, 10000)).toBe(next);
  });

  it("folds the intermediate locations of one navigation into one entry", () => {
    const history = recordLocation(
      visit(["notes", "session-a"]),
      "session-b",
      1100,
    );
    expect(history.entries).toEqual(["notes", "session-b"]);
  });

  it("keeps the forward entries while a step back lands", () => {
    const back = stepHistory(visit(["a", "b", "c"]), -1, 5000);
    const landing = recordLocation(back, "b-view", 5010);
    const landed = recordLocation(landing, "b", 5020);
    expect(landed.entries).toEqual(["a", "b", "c"]);
    expect(landed.index).toBe(1);
  });

  it("ignores a location already current", () => {
    const history = visit(["a"]);
    expect(recordLocation(history, "a", 9000)).toBe(history);
  });

  it("stays put when the target refuses to show", () => {
    const history = visit(["a", "b", "c"]);
    expect(settleStep(history, -1, "refused", "c", 9000)).toBe(history);
  });

  it("drops a gone target so the next step reaches the one before", () => {
    const gone = settleStep(visit(["a", "b", "c"]), -1, "missing", "c", 9000);
    expect(gone.entries).toEqual(["a", "c"]);
    expect(stepHistory(gone, -1, 9000).entries[0]).toBe("a");
    const goneAhead = settleStep(
      stepHistory(visit(["a", "b", "c"]), -1, 5000),
      1,
      "missing",
      "b",
      9000,
    );
    expect(goneAhead).toMatchObject({ entries: ["a", "b"], index: 1 });
  });

  it("records where a step landed and keeps the forward entries", () => {
    const landed = settleStep(visit(["a", "b", "c"]), -1, "shown", "b2", 9000);
    expect(landed).toMatchObject({ entries: ["a", "b2", "c"], index: 1 });
    // Still on the origin: the target renders later, inside the settle window.
    const pending = settleStep(visit(["a", "b", "c"]), -1, "shown", "c", 9000);
    expect(pending).toMatchObject({ entries: ["a", "b", "c"], index: 1 });
    expect(recordLocation(pending, "b", 9300)).toBe(pending);
  });
});
