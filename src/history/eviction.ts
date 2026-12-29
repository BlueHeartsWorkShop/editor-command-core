import type { EventEmitter } from "../core/event-emitter.js";
import type { HistoryCommand, HistoryEntry, HistoryEvent, HistoryEvictReason, HistoryManagerOptions } from "./types.js";

export function disposeCommand(command: HistoryCommand, onError: (error: unknown) => void): void {
  try {
    command.dispose?.();
  } catch (error) {
    onError(error);
  }
}

export class HistoryEvictions {
  private readonly pending: { entry: HistoryEntry; reason: HistoryEvictReason }[] = [];
  private deferredDepth?: HistoryEntry;

  constructor(
    private readonly onEvict: HistoryManagerOptions["onEvict"],
    private readonly onError: (error: unknown) => void,
    private readonly events: EventEmitter<HistoryEvent>,
  ) {}

  enqueue(entries: readonly HistoryEntry[], reason: HistoryEvictReason): void {
    for (const entry of entries) this.pending.push({ entry, reason });
  }

  deferDepth(entry: HistoryEntry): () => void {
    this.deferredDepth = entry;
    return () => {
      if (this.deferredDepth !== entry) return;
      this.deferredDepth = undefined;
      this.evict(entry, "depth");
    };
  }

  flush(): void {
    while (this.pending.length > 0) {
      const { entry, reason } = this.pending.shift()!;
      this.evict(entry, reason);
    }
  }

  dispose(entries: readonly HistoryEntry[]): void {
    for (const entry of entries) this.evict(entry, "dispose");
    while (this.pending.length > 0) {
      this.evict(this.pending.shift()!.entry, "dispose");
    }
    const deferred = this.deferredDepth;
    this.deferredDepth = undefined;
    if (deferred) this.evict(deferred, "dispose");
  }

  /** Disposes a command that never reached (or already left) the stacks. */
  discardInFlight(command: HistoryCommand): void {
    this.release(command, "dispose");
  }

  private evict(entry: HistoryEntry, reason: HistoryEvictReason): void {
    this.release(entry.command, reason);
    this.events.emit({ type: "evict", meta: entry.meta, reason, timestamp: Date.now() });
  }

  private release(command: HistoryCommand, reason: HistoryEvictReason): void {
    disposeCommand(command, this.onError);
    try {
      this.onEvict?.(command, reason);
    } catch (error) {
      this.onError(error);
    }
  }
}
