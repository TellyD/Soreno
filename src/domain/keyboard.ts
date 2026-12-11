export const isMacOS = import.meta.env.TAURI_ENV_PLATFORM === "darwin";

export const isModalOpen = () =>
  document.querySelector('[aria-modal="true"]') !== null;

// keyCode 229 marks IME keydowns in engines that do not set isComposing.
export function isImeComposing(
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function isSubmitChord(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey"> & {
    nativeEvent: KeyboardEvent;
  },
): boolean {
  return (
    event.key === "Enter" &&
    (event.ctrlKey || event.metaKey) &&
    !isImeComposing(event.nativeEvent)
  );
}

/** Typing targets keep their native shortcuts, such as the text undo. */
export const isTextFieldTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || !!target.closest("input, textarea, select"));

export function hasPlatformModifier(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">,
  isMacOS: boolean,
): boolean {
  return isMacOS
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

// macOS Option composes event.key; elsewhere event.key keeps AltGr characters out.
export function isPanelToggleChord(
  event: Pick<
    KeyboardEvent,
    | "isComposing"
    | "shiftKey"
    | "altKey"
    | "ctrlKey"
    | "metaKey"
    | "code"
    | "key"
  >,
  letter: string,
  isMacOS: boolean,
): boolean {
  return (
    !event.isComposing &&
    !event.shiftKey &&
    event.altKey &&
    (isMacOS
      ? event.code === `Key${letter.toUpperCase()}`
      : event.key.toLowerCase() === letter) &&
    hasPlatformModifier(event, isMacOS)
  );
}

export function listNavigation(
  key: string,
  length: number,
): ((index: number) => number) | null {
  if (!length) return null;
  switch (key) {
    case "ArrowDown":
      return (index) => (index + 1) % length;
    case "ArrowUp":
      return (index) => (index - 1 + length) % length;
    case "Home":
      return () => 0;
    case "End":
      return () => length - 1;
    default:
      return null;
  }
}
