import { EventEmitter } from "../core/event-emitter.js";
import { resolveErrorHandler } from "../core/report-error.js";
import { DISPOSE_SYMBOL, StoreEmitter, type DisposableStore, type StoreListener, type Unsubscribe } from "../core/store.js";
import { HistoryEvictions } from "./eviction.js";
import { CommandMerger, redoCommand } from "./merge.js";
import { DISPOSED, DisposedExit, TransactionRunner } from "./transaction.js";
import {
  RollbackFailureError,
  type HistoryCommand,
  type HistoryEntry,
  type HistoryEntryMeta,
  type HistoryEvent,
  type HistoryEventListener,
  type HistoryExecutionOptions,
  type HistoryManagerOptions,
  type HistorySnapshot,
  type TransactionContext,
} from "./types.js";

type CommitResult =
  | { disposed: true }
  | { disposed?: false; meta: HistoryEntryMeta; merged: boolean; deferredEvict?: () => void };

interface StackSnapshot {
  version: number;
  entries: readonly HistoryEntryMeta[];
}

function snapshotStack(
  stack: readonly HistoryEntry[],
  version: number,
  cache: StackSnapshot,
): readonly HistoryEntryMeta[] {
  if (cache.version !== version) {
    cache.entries = Object.freeze(stack.map((entry) => entry.meta));
    cache.version = version;
  }
  return cache.entries;
}

export class HistoryManager implements DisposableStore<HistorySnapshot> {
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private undoVersion = 0;
  private redoVersion = 0;
  private readonly undoSnapshot: StackSnapshot = { version: -1, entries: Object.freeze([]) };
  private readonly redoSnapshot: StackSnapshot = { version: -1, entries: Object.freeze([]) };
  private readonly eventEmitter: EventEmitter<HistoryEvent>;
  private readonly evictions: HistoryEvictions;
  private readonly merger: CommandMerger;
  private readonly transactions: TransactionRunner;
  private readonly store: StoreEmitter<HistorySnapshot>;
  private readonly maxDepth: number;
  private readonly mergeWindowMs: number;
  private tail: Promise<void> = Promise.resolve();
  private pendingOperations = 0;
  private isInTransaction = false;
  private disposed = false;
  private cursor = 0;
  private savedCursor: number | null = 0;
  private nextCursor = 0;
  private nextEntryId = 0;

  constructor(options: HistoryManagerOptions = {}) {
    const handleError = options.onError;
    const onError = resolveErrorHandler(handleError);
    this.maxDepth = options.maxDepth ?? Infinity;
    this.mergeWindowMs = options.mergeWindowMs ?? 500;
    this.eventEmitter = new EventEmitter(handleError);
    const onEvict = options.onEvict;
    this.evictions = new HistoryEvictions(onEvict?.bind(this), onError, this.eventEmitter);
    this.merger = new CommandMerger(onError);
    this.transactions = new TransactionRunner(
      () => this.disposed,
      (command) => this.evictions.discardInFlight(command),
      () => { this.savedCursor = null; },
      onError,
    );
    if (this.maxDepth !== Infinity &&
        (!Number.isSafeInteger(this.maxDepth) || this.maxDepth < 0)) {
      throw new RangeError("maxDepth must be a nonnegative integer or Infinity.");
    }
    if (!Number.isFinite(this.mergeWindowMs) || this.mergeWindowMs < 0) {
      throw new RangeError("mergeWindowMs must be finite and nonnegative.");
    }
    this.store = new StoreEmitter(() => ({
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      isBusy: this.pendingOperations > 0,
      isInTransaction: this.isInTransaction,
      isDirty: this.cursor !== this.savedCursor,
      savedCursor: this.savedCursor,
      cursor: this.cursor,
      undoStack: snapshotStack(this.undoStack, this.undoVersion, this.undoSnapshot),
      redoStack: snapshotStack(this.redoStack, this.redoVersion, this.redoSnapshot),
    }), { lazy: true, onError: options.onError });
  }

  getSnapshot = (): HistorySnapshot => this.store.getSnapshot();

  subscribe = (listener: StoreListener): Unsubscribe => this.store.subscribe(listener);

  onEvent(listener: HistoryEventListener): Unsubscribe {
    if (this.disposed) return () => {};
    return this.eventEmitter.on(listener);
  }

  execute(command: HistoryCommand, { signal }: HistoryExecutionOptions = {}): Promise<void> {
    if (command.timestamp !== undefined && !Number.isFinite(command.timestamp)) {
      throw new RangeError("command.timestamp must be finite.");
    }
    const timestamp = command.timestamp ?? Date.now();
    return this.serialize(async () => {
      signal?.throwIfAborted();
      await (signal ? command.execute(signal) : command.execute());
      if (this.disposed) {
        this.evictions.discardInFlight(command);
        return;
      }
      let committed: CommitResult;
      try {
        committed = this.commit(command, timestamp, undefined, signal);
      } catch (error) {
        if (this.disposed) {
          this.evictions.discardInFlight(command);
          this.savedCursor = null;
          throw error;
        }
        try {
          await command.undo();
        } catch (rollbackError) {
          this.savedCursor = null;
          if (this.disposed) this.evictions.discardInFlight(command);
          throw new RollbackFailureError([error, rollbackError], "History rollback failed.");
        }
        if (this.disposed) this.evictions.discardInFlight(command);
        throw error;
      }
      // Disposed during mergeWith(): commit already cleaned up; do not emit.
      if (committed.disposed) return;
      // The commit already placed the entry on the stack, so `dispose()` (if it ran
      // re-entrantly) evicted it; nothing further to clean up here.
      if (!this.disposed) {
        this.store.invalidate();
        this.eventEmitter.emit({
          type: "execute",
          meta: committed.meta,
          merged: committed.merged,
          timestamp: Date.now(),
        });
      }
      committed.deferredEvict?.();
    });
  }

  undo(): Promise<void> {
    return this.serialize(async () => {
      const entry = this.undoStack.at(-1);
      if (!entry) return;
      try {
        await entry.command.undo();
      } catch (error) {
        // `dispose()` already evicted the still-stacked entry; keep state untouched.
        if (!this.disposed) this.savedCursor = null;
        throw error;
      }
      // The entry stayed on the stack during the await, so `dispose()` evicted it exactly once.
      if (this.disposed) return;
      this.undoStack.pop();
      this.redoStack.push(entry);
      this.undoVersion++;
      this.redoVersion++;
      this.cursor = entry.before;
      this.store.invalidate();
      this.eventEmitter.emit({ type: "undo", meta: entry.meta, timestamp: Date.now() });
    });
  }

  redo(): Promise<void> {
    return this.serialize(async () => {
      const entry = this.redoStack.at(-1);
      if (!entry) return;
      try {
        await redoCommand(entry.command);
      } catch (error) {
        if (!this.disposed) this.savedCursor = null;
        throw error;
      }
      if (this.disposed) return;
      this.redoStack.pop();
      this.undoStack.push(entry);
      this.undoVersion++;
      this.redoVersion++;
      this.cursor = entry.after;
      this.store.invalidate();
      this.eventEmitter.emit({ type: "redo", meta: entry.meta, timestamp: Date.now() });
    });
  }

  /**
   * Inside `fn`, use `tx`. Calling this manager's own methods synchronously from `fn` rejects;
   * after an `await` they cannot be told apart from outside callers and are queued, so
   * awaiting one there never settles.
   */
  transaction<T>(
    label: string,
    fn: (tx: TransactionContext) => T | Promise<T>,
    { signal }: HistoryExecutionOptions = {},
  ): Promise<T> {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      this.isInTransaction = true;
      this.store.invalidate();
      this.eventEmitter.emit({ type: "transaction:start", label, timestamp: Date.now() });
      try {
        const { value, commands } = await this.transactions.run(fn, signal);
        if (this.disposed) {
          // Clean up in-flight commands without emitting post-dispose events;
          // DisposedExit is caught below and skips :rollback.
          for (const cmd of commands) this.evictions.discardInFlight(cmd);
          this.isInTransaction = false;
          throw new DisposedExit();
        }
        let meta: HistoryEntryMeta | undefined;
        let deferredEvict: (() => void) | undefined;
        try {
          signal?.throwIfAborted();
          if (commands.length > 0) {
            const composite = this.transactions.composite(label, commands);
            const committed = this.commit(composite, Date.now(), commands.length, signal);
            if (committed.disposed) throw new DisposedExit();
            meta = committed.meta;
            deferredEvict = committed.deferredEvict;
          }
        } catch (error) {
          if (error instanceof DisposedExit) throw error;
          await this.transactions.rollback(commands, error);
        }
        if (this.disposed) {
          // Disposed re-entrantly during commit: the composite was already evicted
          // (disposing its commands), so only bail out.
          this.isInTransaction = false;
          throw new DisposedExit();
        }
        this.isInTransaction = false;
        this.store.invalidate();
        this.eventEmitter.emit({
          type: "transaction:commit",
          label,
          ...(meta === undefined ? {} : { meta }),
          size: commands.length,
          timestamp: Date.now(),
        });
        deferredEvict?.();
        return value;
      } catch (error) {
        if (error instanceof DisposedExit) {
          // Do not double-emit :rollback when disposal caused the exit
          this.isInTransaction = false;
          throw error;
        }
        this.eventEmitter.emit({ type: "transaction:rollback", label, error, timestamp: Date.now() });
        throw error;
      } finally {
        this.isInTransaction = false;
      }
    });
  }

  markSaved(): void {
    if (this.disposed || this.savedCursor === this.cursor) return;
    this.savedCursor = this.cursor;
    this.store.invalidate();
    this.eventEmitter.emit({ type: "save", cursor: this.cursor, timestamp: Date.now() });
  }

  /** Rejects once disposed, like the other mutators. */
  clear(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error(DISPOSED));
    const clearStacks = () => {
      const evicted = this.removeStacks();
      if (this.savedCursor !== this.cursor) this.savedCursor = null;
      this.evictions.enqueue(evicted, "clear");
      this.store.invalidate();
      this.evictions.flush();
      if (!this.disposed) {
        this.eventEmitter.emit({ type: "clear", timestamp: Date.now() });
      }
    };
    if (this.pendingOperations > 0) return this.serialize(clearStacks);
    clearStacks();
    this.store.invalidate();
    return Promise.resolve();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const evicted = this.removeStacks();
    this.store.invalidate();
    this.evictions.dispose(evicted);
    this.eventEmitter.emit({ type: "dispose", timestamp: Date.now() });
    this.eventEmitter.clear();
    // Subscribers observe the final empty snapshot before teardown.
    this.store.invalidate();
    this.store.flush();
    this.store.dispose();
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }

  private serialize<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error(DISPOSED));
    if (this.transactions.inCallback) {
      // Queuing would wait for the running transaction, which may be waiting for this call.
      return Promise.reject(new Error(
        "History methods cannot be called from a transaction callback; use the transaction context.",
      ));
    }
    this.pendingOperations++;
    const result = this.tail.then(() => {
      if (this.disposed) throw new Error(DISPOSED);
      return operation();
    }).finally(() => {
      this.pendingOperations--;
      this.store.invalidate();
    });
    this.tail = result.then(() => {}, () => {});
    this.store.invalidate();
    return result;
  }

  private removeStacks(): HistoryEntry[] {
    const entries = [...this.undoStack, ...this.redoStack];
    if (this.undoStack.length > 0) this.undoVersion++;
    if (this.redoStack.length > 0) this.redoVersion++;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    return entries;
  }

  private commit(
    command: HistoryCommand,
    timestamp: number,
    transactionSize?: number,
    signal?: AbortSignal,
  ): CommitResult {
    signal?.throwIfAborted();
    const previous = this.undoStack.at(-1);
    const elapsed = previous ? timestamp - previous.meta.timestamp : Infinity;
    const canMerge = Boolean(
      previous && this.redoStack.length === 0 &&
      command.mergeKey !== undefined && previous.meta.mergeKey === command.mergeKey &&
      elapsed >= 0 && elapsed <= this.mergeWindowMs,
    );
    const merge = canMerge && previous ? this.merger.prepare(previous.command, command) : undefined;
    const merged = merge ? merge.command : command;
    if (this.disposed) {
      // dispose() already evicted the previous entry.
      if (!previous || merge?.commit) this.evictions.discardInFlight(command);
      else if (merged !== previous.command) this.evictions.discardInFlight(merged);
      return { disposed: true };
    }
    const meta = Object.freeze({
      id: canMerge && previous ? previous.meta.id : command.id ?? `history-${++this.nextEntryId}`,
      label: merged.label,
      timestamp,
      ...(command.mergeKey === undefined ? {} : { mergeKey: command.mergeKey }),
      ...(transactionSize === undefined ? {} : { transactionSize }),
    });
    signal?.throwIfAborted();
    merge?.commit?.();
    if (canMerge) this.undoStack.pop();
    const discardedRedo = this.redoStack.splice(0);
    const after = ++this.nextCursor;
    this.undoStack.push({
      command: merged,
      meta,
      before: canMerge && previous ? previous.before : this.cursor,
      after,
    });
    this.cursor = after;
    const evicted = this.undoStack.length > this.maxDepth ? this.undoStack.shift() : undefined;
    if (this.maxDepth > 0) this.undoVersion++;
    if (discardedRedo.length > 0) this.redoVersion++;
    const earliest = this.undoStack[0]?.before;
    if (this.savedCursor !== this.cursor && this.savedCursor !== earliest &&
        !this.undoStack.some((entry) => entry.after === this.savedCursor)) {
      this.savedCursor = null;
    }
    this.evictions.enqueue(discardedRedo, "branch");
    let deferredEvict: (() => void) | undefined;
    if (evicted) {
      // At depth zero, emit execute/commit before evicting the entry. Register
      // it now so a re-entrant dispose can still flush it exactly once.
      if (this.maxDepth === 0) deferredEvict = this.evictions.deferDepth(evicted);
      else this.evictions.enqueue([evicted], "depth");
    }
    this.store.invalidate();
    this.evictions.flush();
    if (this.disposed) return { disposed: true };
    return { meta, merged: canMerge, deferredEvict };
  }
}
