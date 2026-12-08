import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback } from "react";
import * as api from "../../data/agentSessionsApi";
import type { SshPortForward } from "../../domain/agentSessions";
import { type AgentStrings, useAgentStrings } from "./agentStrings";

export function browserServiceUrl(url: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:"
    ? parsed
    : null;
}

export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127(\.\d{1,3}){3}$/.test(hostname)
  );
}

export function serviceUrlPort(url: URL): number {
  return Number(url.port || (url.protocol === "https:" ? 443 : 80));
}

// `start` replaces the whole forward set of the connection.
export function forwardPortsWith(
  forwards: SshPortForward[],
  port: number,
): string {
  return [...new Set([...forwards.map((f) => f.remotePort), port])].join(" ");
}

// shortcut: the tunnel binds 127.0.0.1 only, so a local server on [::1] with the same port can answer `localhost`; bind both loopbacks if users hit it (127.0.0.1 here would break apps expecting `localhost`).
export function forwardedServiceUrl(url: URL, localPort: number): string {
  const local = new URL(url);
  local.hostname = "localhost";
  local.port = String(localPort);
  return local.href;
}

// shortcut: two concurrent opens on one SSH project can each replace the other's new forward, serialize per project if that shows up.
// shortcut: adding a forward recreates the tunnel and can remap an existing local port, add incremental forwards in the backend if open tabs break
async function localPortFor(projectId: string, port: number) {
  const forwards = await api.listAgentSshPortForwards(projectId);
  const existing = forwards.find((f) => f.remotePort === port);
  if (existing) return existing.localPort;
  const started = await api.startAgentSshPortForward(
    projectId,
    forwardPortsWith(forwards, port),
  );
  const forward = started.forwards.find((f) => f.remotePort === port);
  if (!forward) throw new Error(`port ${port} not forwarded`);
  return forward.localPort;
}

export async function openServiceUrl(
  url: string,
  projectId: string,
  ssh: boolean,
  s: AgentStrings,
): Promise<string | null> {
  const parsed = browserServiceUrl(url);
  if (!parsed) return s.serviceUrlUnsupported(url);
  let target = parsed.href;
  if (ssh && isLoopbackHost(parsed.hostname)) {
    // The backend forwards to 127.0.0.1 only, so `[::1]` or `127.0.0.2` would reach the wrong listener.
    if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1")
      return s.serviceUrlLoopbackUnsupported(url);
    const port = serviceUrlPort(parsed);
    try {
      target = forwardedServiceUrl(parsed, await localPortFor(projectId, port));
    } catch {
      return s.serviceUrlForwardError(port);
    }
  }
  try {
    await openUrl(target);
    return null;
  } catch {
    return s.urlOpenError;
  }
}

/** Resolves to an error message to notify, or null once the URL is open. */
export function useServiceUrlOpener(projectId: string, ssh: boolean) {
  const s = useAgentStrings();
  return useCallback(
    (url: string) => openServiceUrl(url, projectId, ssh, s),
    [projectId, ssh, s],
  );
}
