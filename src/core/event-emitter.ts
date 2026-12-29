import { resolveErrorHandler } from "./report-error.js";

export class EventEmitter<TEvent> {
  private readonly listeners = new Set<(event: TEvent) => void>();
  private readonly onError: (error: unknown) => void;

  constructor(onError?: (error: unknown) => void) {
    this.onError = resolveErrorHandler(onError);
  }

  get hasListeners(): boolean {
    return this.listeners.size > 0;
  }

  on(listener: (event: TEvent) => void): () => void {
    const subscription = (event: TEvent) => listener(event);
    this.listeners.add(subscription);
    return () => this.listeners.delete(subscription);
  }

  emit(event: TEvent): void {
    Object.freeze(event);
    for (const listener of [...this.listeners]) {
      if (!this.listeners.has(listener)) continue;
      try {
        listener(event);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
