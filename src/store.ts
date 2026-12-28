export type StoreListener = () => void;
export type Unsubscribe = () => void;

export interface ExternalStore<TSnapshot> {
  subscribe(listener: StoreListener): Unsubscribe;
  getSnapshot(): TSnapshot;
}

export interface DisposableStore<TSnapshot> extends ExternalStore<TSnapshot>, Disposable {
  dispose(): void;
}

export const DISPOSE_SYMBOL: typeof Symbol.dispose =
  Symbol.dispose ?? (Symbol.for("Symbol.dispose") as typeof Symbol.dispose);

export class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  private readonly listeners = new Set<StoreListener>();
  private snapshot: TSnapshot;
  private pending = false;
  private scheduled = false;
  private disposed = false;

  constructor(
    private readonly readSnapshot: () => TSnapshot,
    private readonly batchNotifications = true,
  ) {
    this.snapshot = Object.freeze(readSnapshot());
  }

  getSnapshot = (): TSnapshot => this.snapshot;

  subscribe = (listener: StoreListener): Unsubscribe => {
    if (this.disposed) return () => {};
    const subscription = () => listener();
    this.listeners.add(subscription);
    return () => this.listeners.delete(subscription);
  };

  invalidate(): void {
    const snapshot = this.readSnapshot();
    if (Object.is(snapshot, this.snapshot)) return;
    this.snapshot = Object.freeze(snapshot);
    if (this.disposed) return;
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

  flush(): void {
    if (!this.pending) return;
    this.pending = false;
    for (const listener of [...this.listeners]) {
      if (!this.listeners.has(listener)) continue;
      try {
        listener();
      } catch (error) {
        queueMicrotask(() => { throw error; });
      }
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
}
