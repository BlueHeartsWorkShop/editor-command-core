/** Surfaces an error as uncaught without interrupting the current operation. */
export function reportAsyncError(error: unknown): void {
  if (typeof reportError === "function") reportError(error);
  else queueMicrotask(() => { throw error; });
}
