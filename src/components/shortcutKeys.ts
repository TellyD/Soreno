import type { TranslationKey } from "../i18n";

export const isMacOS = import.meta.env.TAURI_ENV_PLATFORM === "darwin";

const macSymbols: Record<string, string> = {
  mod: "⌘",
  ctrl: "⌃",
  alt: "⌥",
  shift: "⇧",
  Enter: "↩",
  Backspace: "⌫",
};

const keyNames: Record<string, string> = {
  mod: isMacOS ? "Cmd" : "Ctrl",
  ctrl: "Ctrl",
  alt: isMacOS ? "Option" : "Alt",
};

const translatedKeys: Record<string, TranslationKey> = {
  shift: "settings.shortcuts.key.shift",
  Enter: "settings.shortcuts.key.enter",
  PageUp: "settings.shortcuts.key.pageUp",
  PageDown: "settings.shortcuts.key.pageDown",
  Delete: "settings.shortcuts.key.delete",
};

/** Keycaps and spoken name of a chord such as "mod+shift+P" ("mod" is Cmd on macOS, Ctrl elsewhere). */
export function chordKeys(chord: string, t: (key: TranslationKey) => string) {
  const keys = chord.split("+");
  const name = (key: string) =>
    keyNames[key] ?? (translatedKeys[key] ? t(translatedKeys[key]) : key);
  return {
    caps: keys.map((key) => (isMacOS && macSymbols[key]) || name(key)),
    label: keys.map(name).join("+"),
  };
}
