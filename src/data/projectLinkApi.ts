import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { SshProjectLink } from "../domain/agentSessions";

/** Returns and clears the last opened `soreno://open` link. */
export const takeProjectLink = () =>
  invoke<SshProjectLink | null>("take_project_link");

/** A `soreno://open` link was opened, after the window came to the front. */
export const listenProjectLinkOpened = (onOpen: () => void) =>
  listen("project-link-opened", () => onOpen());
