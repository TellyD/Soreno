export function pointer(handle: HTMLElement, type: string, x: number) {
  const event = new MouseEvent(type, {
    clientX: x,
    button: 0,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  // jsdom does not implement PointerEvent handler properties; exercise the same callbacks directly.
  const handler = handle[`on${type}` as "onpointerdown"];
  handler?.call(handle, event as PointerEvent);
}
