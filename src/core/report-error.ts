/** Surfaces an error as uncaught without interrupting the current operation. */
export function reportAsyncError(error: unknown): void {
  if (typeof reportError === "function") reportError(error);
  else queueMicrotask(() => { throw error; });
}

/** Keeps a failing custom error handler from interrupting cleanup or notifications. */
export function resolveErrorHandler(onError?: (error: unknown) => void): (error: unknown) => void {
  if (!onError) return reportAsyncError;
  return (error) => {
    try {
      onError(error);
    } catch (handlerError) {
      reportAsyncError(handlerError);
    }
  };
}
