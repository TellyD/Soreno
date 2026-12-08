import { openUrl } from "@tauri-apps/plugin-opener";
import { afterEach, expect, it, vi } from "vitest";
import * as api from "../../data/agentSessionsApi";
import { agentStringsForLocale } from "./agentStrings";
import {
  browserServiceUrl,
  forwardPortsWith,
  forwardedServiceUrl,
  isLoopbackHost,
  openServiceUrl,
} from "./useServiceUrlOpener";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../data/agentSessionsApi", () => ({
  listAgentSshPortForwards: vi.fn(),
  startAgentSshPortForward: vi.fn(),
}));

const s = agentStringsForLocale("en-US");

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it("only lets http and https URLs reach the browser", () => {
  expect(browserServiceUrl("https://example.com/x")?.href).toBe(
    "https://example.com/x",
  );
  for (const url of [
    "exp://10.0.0.2:8081",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "localhost:3000",
  ])
    expect(browserServiceUrl(url)).toBeNull();
});

it("detects loopback hosts", () => {
  for (const url of [
    "http://localhost:1",
    "http://127.0.0.1:1",
    "http://[::1]:1",
    "http://127.1.2.3",
  ])
    expect(isLoopbackHost(new URL(url).hostname)).toBe(true);
  for (const url of [
    "http://192.168.1.2",
    "http://localhost.example.com",
    "http://127.0.0.1.nip.io",
  ])
    expect(isLoopbackHost(new URL(url).hostname)).toBe(false);
});

it("keeps already forwarded ports when adding one and maps the local port", () => {
  expect(
    forwardPortsWith(
      [
        { remotePort: 3000, localPort: 3000 },
        { remotePort: 5173, localPort: 5174 },
      ],
      8080,
    ),
  ).toBe("3000 5173 8080");
  expect(forwardPortsWith([{ remotePort: 3000, localPort: 3000 }], 3000)).toBe(
    "3000",
  );
  expect(
    forwardedServiceUrl(new URL("http://[::1]:5173/a/b?q=1#h"), 5174),
  ).toBe("http://localhost:5174/a/b?q=1#h");
});

it("forwards a loopback SSH service before opening its local address", async () => {
  vi.mocked(api.listAgentSshPortForwards).mockResolvedValue([
    { remotePort: 3000, localPort: 3000 },
  ]);
  vi.mocked(api.startAgentSshPortForward).mockResolvedValue({
    forwards: [
      { remotePort: 3000, localPort: 3000 },
      { remotePort: 5173, localPort: 5180 },
    ],
    ignoredPorts: [],
  });
  expect(
    await openServiceUrl("http://localhost:5173/app", "p", true, s),
  ).toBeNull();
  expect(api.startAgentSshPortForward).toHaveBeenCalledWith("p", "3000 5173");
  expect(openUrl).toHaveBeenCalledWith("http://localhost:5180/app");

  vi.mocked(api.startAgentSshPortForward).mockResolvedValue({
    forwards: [],
    ignoredPorts: ["9999"],
  });
  vi.mocked(api.listAgentSshPortForwards).mockResolvedValue([]);
  expect(await openServiceUrl("http://localhost:9999", "p", true, s)).toBe(
    s.serviceUrlForwardError(9999),
  );
});

it("refuses SSH loopback forms the backend cannot forward to", async () => {
  for (const url of ["http://[::1]:5173/", "http://127.0.0.2:5173/"])
    expect(await openServiceUrl(url, "p", true, s)).toBe(
      s.serviceUrlLoopbackUnsupported(url),
    );
  expect(api.listAgentSshPortForwards).not.toHaveBeenCalled();
  expect(openUrl).not.toHaveBeenCalled();
});
