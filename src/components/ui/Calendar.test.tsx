// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Calendar } from "./Calendar";

let container: HTMLDivElement;
let root: Root;

function Harness() {
  const [value, setValue] = useState(new Date(2026, 11, 30));
  return (
    <Calendar
      value={value}
      min={new Date(2026, 11, 29)}
      locale="fr-FR"
      previousLabel="Mois précédent"
      nextLabel="Mois suivant"
      onChange={setValue}
    />
  );
}

beforeEach(async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const title = () => container.querySelector(".app-calendar-title")?.textContent;
const selected = () =>
  container.querySelector('[aria-pressed="true"]')?.textContent ?? null;
const day = (date: number) =>
  [...container.querySelectorAll<HTMLButtonElement>(".app-calendar-day")].find(
    (button) => button.textContent === String(date),
  )!;
const press = (key: string) =>
  act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true }),
    ),
  );

it("keeps days before the minimum out of reach, by click, key or month", async () => {
  expect(day(28).disabled).toBe(true);
  expect(
    container.querySelector<HTMLButtonElement>('[aria-label="Mois précédent"]')!
      .disabled,
  ).toBe(true);
  day(30).focus();
  await press("ArrowUp");
  expect(selected()).toBe("30");
  await press("ArrowLeft");
  expect(selected()).toBe("29");
  await press("ArrowLeft");
  expect(selected()).toBe("29");
});

it("follows the arrow keys into the next month with a single tab stop", async () => {
  day(30).focus();
  await press("ArrowDown");
  expect(title()).toBe("janvier 2027");
  expect(selected()).toBe("6");
  expect(document.activeElement?.textContent).toBe("6");
  expect(
    container.querySelectorAll('.app-calendar-day[tabindex="0"]'),
  ).toHaveLength(1);
});

it("keeps focus in the calendar when going back disables Previous month", async () => {
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  button("Mois suivant").focus();
  await act(async () => button("Mois suivant").click());
  button("Mois précédent").focus();
  await act(async () => button("Mois précédent").click());
  expect(title()).toBe("décembre 2026");
  const focused = document.activeElement as HTMLButtonElement;
  expect(container.contains(focused)).toBe(true);
  expect(focused.disabled).toBe(false);
});

it("starts a French week on Monday", () => {
  // December 1, 2026 is a Tuesday: one blank cell after the weekday headers.
  const cells = [...container.querySelector(".app-calendar-grid")!.children];
  expect(cells.slice(7, 9).map((cell) => cell.textContent)).toEqual(["", "1"]);
});
