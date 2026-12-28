import { reportAsyncError } from "./report-error.js";

declare global {
  // Lets the published types resolve without the "ESNext.Disposable" lib.
  interface SymbolConstructor {
    readonly dispose: unique symbol;
  }
}

export type StoreListener = () => void;
export type Unsubscribe = () => void;

export interface ExternalStore<TSnapshot> {
  subscribe(listener: StoreListener): Unsubscribe;
  getSnapshot(): TSnapshot;
}

/** Structurally identical to the standard `Disposable`, without requiring its lib. */
export interface DisposableResource {
  [Symbol.dispose](): void;
}

export interface DisposableStore<TSnapshot> extends ExternalStore<TSnapshot>, DisposableResource {
  dispose(): void;
}

export const DISPOSE_SYMBOL: typeof Symbol.dispose =
  Symbol.dispose ?? (Symbol.for("Symbol.dispose") as typeof Symbol.dispose);

/** Array buffer views with elements cannot be frozen. */
function freeze<T>(value: T): T {
  return ArrayBuffer.isView(value) ? value : Object.freeze(value);
}

export interface StoreEmitterOptions {
  batchNotifications?: boolean;
  /**
   * When `true`, `invalidate()` defers recomputing the snapshot until `getSnapshot()`
   * or a notification flush with active listeners.
   */
  lazy?: boolean;
}

export class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  private readonly listeners = new Set<StoreListener>();
  private readonly batchNotifications: boolean;
  private readonly lazy: boolean;
  private snapshot!: TSnapshot;
  private hasSnapshot = false;
  private dirty = false;
  private lastNotified: TSnapshot | undefined;
  private hasNotified = false;
  private pending = false;
  private scheduled = false;
  private flushing = false;
  private disposed = false;

  constructor(
    private readonly readSnapshot: () => TSnapshot,
    options: boolean | StoreEmitterOptions = true,
  ) {
    this.batchNotifications = typeof options === "boolean"
      ? options
      : (options.batchNotifications ?? true);
    this.lazy = typeof options === "boolean" ? false : (options.lazy ?? false);
    if (this.lazy) {
      this.dirty = true;
    } else {
      this.materialize();
      this.lastNotified = this.snapshot;
      this.hasNotified = true;
    }
  }

  getSnapshot = (): TSnapshot => {
    if (this.dirty) this.materialize();
    return this.snapshot;
  };

  subscribe = (listener: StoreListener): Unsubscribe => {
    if (this.disposed) return () => {};
    if (this.hasSnapshot && !this.dirty && (this.listeners.size === 0 || (!this.pending && !this.hasNotified))) {
      this.lastNotified = this.snapshot;
      this.hasNotified = true;
    }
    const subscription = () => listener();
    this.listeners.add(subscription);
    return () => this.listeners.delete(subscription);
  };

  invalidate(): void {
    if (this.lazy) {
      this.dirty = true;
      if (this.disposed) return;
      this.scheduleFlush();
      return;
    }
    const snapshot = this.readSnapshot();
    if (this.hasSnapshot && Object.is(snapshot, this.snapshot)) return;
    this.snapshot = freeze(snapshot);
    this.hasSnapshot = true;
    if (this.disposed) return;
    this.scheduleFlush();
  }

  flush(): void {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.pending && !this.disposed) {
        this.pending = false;
        if (this.listeners.size === 0) return;
        if (this.lazy) {
          const current = this.getSnapshot();
          if (this.hasNotified && Object.is(current, this.lastNotified)) continue;
          this.lastNotified = current;
          this.hasNotified = true;
        }
        for (const listener of [...this.listeners]) {
          if (!this.listeners.has(listener)) continue;
          try {
            listener();
          } catch (error) {
            reportAsyncError(error);
          }
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.pending = false;
    this.listeners.clear();
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }

  private materialize(): void {
    this.dirty = false;
    try {
      const next = this.readSnapshot();
      if (this.hasSnapshot && Object.is(next, this.snapshot)) return;
      this.snapshot = freeze(next);
      this.hasSnapshot = true;
    } catch (error) {
      this.dirty = true;
      throw error;
    }
  }

  private scheduleFlush(): void {
    this.pending = true;
    if (!this.batchNotifications) {
      this.flush();
    } else if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        this.flush();
      });
    }
  }
}
