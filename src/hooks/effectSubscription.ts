/**
 * Ties an async event subscription to an effect: `dispose` before it resolves still stops it,
 * and `ready` settles once it is registered or has failed.
 */
export function effectSubscription(listening: Promise<() => void>) {
  let unlisten: (() => void) | undefined;
  const subscription = {
    disposed: false,
    ready: listening.then(
      (stop) => {
        if (subscription.disposed) stop();
        else unlisten = stop;
      },
      () => undefined,
    ),
    dispose() {
      subscription.disposed = true;
      unlisten?.();
    },
  };
  return subscription;
}
