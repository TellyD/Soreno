import type { AppLanguage } from "./language";
import { translations, type TranslationKey } from "./translations";

const codedError = /^\[([A-Za-z]+)\/([A-Za-z][A-Za-z0-9]*)\](?:\s+([\s\S]*))?$/;

/** Translates a `[Domain/code] detail` backend error, or null when its code has no `backendError.*` key. */
export function localizeBackendError(
  message: string,
  language: AppLanguage,
): string | null {
  const match = codedError.exec(message);
  const key = match && `backendError.${match[1]}.${match[2]}`;
  const dictionary = translations[language];
  if (!key || !Object.prototype.hasOwnProperty.call(dictionary, key))
    return null;
  return dictionary[key as TranslationKey]
    .split("{detail}")
    .join(match[3] ?? "");
}
