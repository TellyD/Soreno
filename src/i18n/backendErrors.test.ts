import { expect, it } from "vitest";
import { localizeBackendError } from "./backendErrors";

it.each([
  [
    "[Session/notStarted] Start the session first.",
    "fr",
    "Démarrez d’abord la session.",
  ],
  ["[SSH/forwardPortLimit] 128", "en", "At most 128 ports can be forwarded."],
  [
    "[Session/unsupportedArg] --x",
    "fr",
    "L’option --x n’est pas prise en charge pour cette session. Retirez-la des arguments de la session.",
  ],
  ["[Session/unknownCode] Fallback.", "en", null],
  ["[Kanban/issueNotFound] Issue not found.", "en", null],
  ["Session stopped. [Session/notStarted]", "en", null],
  ["[Session/notStarted]", "en", "Start the session first."],
  [
    "[SSH/forwardPortLimit]\n128",
    "fr",
    "Au plus 128 ports peuvent être transférés.",
  ],
] as const)("localizes %s in %s", (message, language, expected) => {
  expect(localizeBackendError(message, language)).toBe(expected);
});
