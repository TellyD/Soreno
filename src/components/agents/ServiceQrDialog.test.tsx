// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ServiceQrDialog } from "./ServiceQrDialog";

vi.mock("../../i18n", () => ({ useI18n: () => ({ locale: "en-US" }) }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("shows the scannable URL and closes on Escape or the close button", async () => {
  const onClose = vi.fn();
  const url = "http://192.168.1.20:8081/app";
  await act(async () =>
    root.render(
      <ServiceQrDialog
        label="Mobile"
        context="feat/x"
        url={url}
        onClose={onClose}
      />,
    ),
  );
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(url);
  expect(
    dialog.querySelector('svg[role="img"] path')?.getAttribute("d"),
  ).toBeTruthy();

  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
      .click(),
  );
  expect(onClose).toHaveBeenCalledTimes(2);
});

it("explains when the URL is too long for a QR code but keeps it copyable", async () => {
  const url = `http://localhost:3000/${"a".repeat(8000)}`;
  await act(async () =>
    root.render(<ServiceQrDialog label="Web" url={url} onClose={vi.fn()} />),
  );
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('svg[role="img"]')).toBeNull();
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
    "This address is too long for a QR code.",
  );
  expect(dialog.textContent).toContain(url);
  expect(
    dialog.querySelector('button[aria-label="Copy the address"]'),
  ).not.toBeNull();
});
