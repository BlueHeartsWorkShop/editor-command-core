import { reportAsyncError } from "./report-error.js";
import { DISPOSE_SYMBOL, StoreEmitter, type DisposableStore, type StoreListener, type Unsubscribe } from "./store.js";

export interface HistoryCommand {
  id?: string;
  label: string;
  mergeKey?: string;
  timestamp?: number;
  execute(): void | Promise<void>;
  undo(): void | Promise<void>;
  redo?(): void | Promise<void>;
  mergeWith?(next: HistoryCommand): HistoryCommand;
  /** Optional cleanup hook called when this command is evicted from history. */
  dispose?(): void;
}

export interface TransactionContext {
  execute(command: HistoryCommand): Promise<void>;
  /** Opens a nested transaction within this transaction's operation order. */
  transaction<T>(label: string, fn: (tx: TransactionContext) => T | Promise<T>): Promise<T>;
}

export interface HistoryEntryMeta {
  id: string;
  label: string;
  timestamp: number;
  mergeKey?: string;
  transactionSize?: number;
}

export interface HistorySnapshot {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  isBusy: boolean;
  isInTransaction: boolean;
  isDirty: boolean;
  savedCursor: number | null;
  cursor: number;
  undoStack: readonly HistoryEntryMeta[];
  redoStack: readonly HistoryEntryMeta[];
}

export type HistoryEvictReason = "depth" | "branch" | "clear" | "dispose";

export type HistoryEvent =
  | { readonly type: "execute"; readonly meta: HistoryEntryMeta; readonly merged: boolean; readonly timestamp: number }
  | { readonly type: "undo"; readonly meta: HistoryEntryMeta; readonly timestamp: number }
  | { readonly type: "redo"; readonly meta: HistoryEntryMeta; readonly timestamp: number }
  | { readonly type: "transaction:start"; readonly label: string; readonly timestamp: number }
  | { readonly type: "transaction:commit"; readonly label: string; readonly meta?: HistoryEntryMeta; readonly size: number; readonly timestamp: number }
  | { readonly type: "transaction:rollback"; readonly label: string; readonly error: unknown; readonly timestamp: number }
  | { readonly type: "save"; readonly cursor: number; readonly timestamp: number }
  | { readonly type: "clear"; readonly timestamp: number }
  | { readonly type: "evict"; readonly meta: HistoryEntryMeta; readonly reason: HistoryEvictReason; readonly timestamp: number }
  | { readonly type: "dispose"; readonly timestamp: number };

export type HistoryEventListener = (event: HistoryEvent) => void;

export interface HistoryManagerOptions {
  maxDepth?: number;
  mergeWindowMs?: number;
  /** Called whenever a command is evicted due to depth limit, redo branching, `clear()`, or `dispose()`. */
  onEvict?: (command: HistoryCommand, reason: HistoryEvictReason) => void;
}

interface HistoryEntry {
  command: HistoryCommand;
  meta: HistoryEntryMeta;
  before: number;
  after: number;
}

const DISPOSED = "The history manager is disposed.";

/** Private sentinel: the manager was disposed mid-operation (never thrown by user code). */
class DisposedExit extends Error {
  constructor() {
    super(DISPOSED);
  }
}

type CommitResult =
  | { disposed: true }
  | { disposed?: false; meta: HistoryEntryMeta; merged: boolean; deferredEvict?: () => void };

/** A recovery step threw, so the document may no longer match the history cursor. */
export class RollbackFailureError extends AggregateError {
  readonly code = "ROLLBACK_FAILURE";

  constructor(errors: unknown[], message = "History recovery failed.") {
    super(errors, message);
    this.name = "RollbackFailureError";
  }
}

function redoCommand(command: HistoryCommand): void | Promise<void> {
  return command.redo ? command.redo() : command.execute();
}

// Both merge helpers are top-level so their closures cannot retain earlier merged commands.
function bindUndo(command: HistoryCommand): HistoryCommand["undo"] {
  return () => command.undo();
}

function bindDispose(command: HistoryCommand): () => void {
  return () => command.dispose!();
}

function flatMerge(
  next: HistoryCommand,
  undo: HistoryCommand["undo"],
  disposables?: readonly (() => void)[],
): HistoryCommand {
  return {
    label: next.label,
    mergeKey: next.mergeKey,
    execute: () => next.execute(),
    undo,
    redo: () => redoCommand(next),
    ...(disposables && disposables.length > 0
      ? {
        dispose() {
          for (const fn of disposables) {
            try {
              fn();
            } catch (error) {
              reportAsyncError(error);
            }
          }
        },
      }
      : {}),
  };
}

/** Calls `onHandled` once a rejection handler (including `await`) is attached. */
function observe<T>(promise: Promise<T>, onHandled: () => void): Promise<T> {
  const then = promise.then.bind(promise);
  return Object.defineProperties(promise, {
    // Makes `await` go through `then` instead of the native fast path.
    constructor: { configurable: true, value: undefined },
    then: {
      configurable: true,
      value(onFulfilled?: (value: T) => unknown, onRejected?: (reason: unknown) => unknown) {
        const next = then(onFulfilled, onRejected);
        if (typeof onRejected !== "function") return observe(next, onHandled);
        onHandled();
        return next;
      },
    },
    finally: {
      configurable: true,
      value(onFinally?: () => unknown) {
        return observe(then(
          (value) => Promise.resolve(onFinally?.()).then(() => value),
          (error: unknown) => Promise.resolve(onFinally?.()).then(() => { throw error; }),
        ), onHandled);
      },
    },
  });
}

async function applyCommands(commands: readonly HistoryCommand[], undo: boolean): Promise<void> {
  const applied: HistoryCommand[] = [];
  try {
    for (const command of undo ? commands.slice().reverse() : commands) {
      await (undo ? command.undo() : redoCommand(command));
      applied.push(command);
    }
  } catch (error) {
    const failures: unknown[] = [error];
    for (const command of applied.reverse()) {
      try {
        await (undo ? redoCommand(command) : command.undo());
      } catch (recoveryError) {
        failures.push(recoveryError);
      }
    }
    if (failures.length > 1) throw new RollbackFailureError(failures, "History recovery failed.");
    throw error;
  }
}

export class HistoryManager implements DisposableStore<HistorySnapshot> {
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private readonly eventListeners = new Set<HistoryEventListener>();
  private readonly store: StoreEmitter<HistorySnapshot>;
  private readonly maxDepth: number;
  private readonly mergeWindowMs: number;
  private readonly onEvict?: (command: HistoryCommand, reason: HistoryEvictReason) => void;
  /** The first command's undo for each default-merged command, so chains never nest. */
  private readonly mergedUndo = new WeakMap<HistoryCommand, HistoryCommand["undo"]>();
  private readonly mergedDisposables = new WeakMap<HistoryCommand, (() => void)[]>();
  private tail: Promise<void> = Promise.resolve();
  private pendingOperations = 0;
  private isInTransaction = false;
  /** True only while a transaction callback or one of its commands runs synchronously. */
  private inTransactionCallback = false;
  private disposed = false;
  private pendingEvictions: { entry: HistoryEntry; reason: HistoryEvictReason }[] = [];
  private pendingDeferredEvict: HistoryEntry | null = null;
  private cursor = 0;
  private savedCursor: number | null = 0;
  private nextCursor = 0;
  private nextEntryId = 0;

  constructor(options: HistoryManagerOptions = {}) {
    this.maxDepth = options.maxDepth ?? Infinity;
    this.mergeWindowMs = options.mergeWindowMs ?? 500;
    this.onEvict = options.onEvict;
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
      undoStack: Object.freeze(this.undoStack.map((entry) => entry.meta)),
      redoStack: Object.freeze(this.redoStack.map((entry) => entry.meta)),
    }), { lazy: true });
  }

  getSnapshot = (): HistorySnapshot => this.store.getSnapshot();

  subscribe = (listener: StoreListener): Unsubscribe => this.store.subscribe(listener);

  onEvent(listener: HistoryEventListener): Unsubscribe {
    if (this.disposed) return () => {};
    const subscription: HistoryEventListener = (event) => listener(event);
    this.eventListeners.add(subscription);
    return () => this.eventListeners.delete(subscription);
  }

  execute(command: HistoryCommand): Promise<void> {
    if (command.timestamp !== undefined && !Number.isFinite(command.timestamp)) {
      throw new RangeError("command.timestamp must be finite.");
    }
    const timestamp = command.timestamp ?? Date.now();
    return this.serialize(async () => {
      await command.execute();
      if (this.disposed) {
        this.discardInFlight(command);
        return;
      }
      let committed: CommitResult;
      try {
        committed = this.commit(command, timestamp);
      } catch (error) {
        if (this.disposed) {
          this.discardInFlight(command);
          this.savedCursor = null;
          throw error;
        }
        try {
          await command.undo();
        } catch (rollbackError) {
          this.savedCursor = null;
          if (this.disposed) this.discardInFlight(command);
          throw new RollbackFailureError([error, rollbackError], "History rollback failed.");
        }
        if (this.disposed) this.discardInFlight(command);
        throw error;
      }
      // Disposed during mergeWith(): commit already cleaned up; do not emit.
      if (committed.disposed) return;
      // The commit already placed the entry on the stack, so `dispose()` (if it ran
      // re-entrantly) evicted it; nothing further to clean up here.
      if (!this.disposed) {
        this.store.invalidate();
        this.emitEvent({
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
      this.cursor = entry.before;
      this.store.invalidate();
      this.emitEvent({ type: "undo", meta: entry.meta, timestamp: Date.now() });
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
      this.cursor = entry.after;
      this.store.invalidate();
      this.emitEvent({ type: "redo", meta: entry.meta, timestamp: Date.now() });
    });
  }

  /**
   * Inside `fn`, use `tx`. Calling this manager's own methods synchronously from `fn` rejects;
   * after an `await` they cannot be told apart from outside callers and are queued, so
   * awaiting one there never settles.
   */
  transaction<T>(label: string, fn: (tx: TransactionContext) => T | Promise<T>): Promise<T> {
    return this.serialize(async () => {
      this.isInTransaction = true;
      this.store.invalidate();
      this.emitEvent({ type: "transaction:start", label, timestamp: Date.now() });
      try {
        const { value, commands } = await this.runTransaction(fn);
        if (this.disposed) {
          // Clean up in-flight commands without emitting post-dispose events;
          // DisposedExit is caught below and skips :rollback.
          for (const cmd of commands) this.discardInFlight(cmd);
          this.isInTransaction = false;
          throw new DisposedExit();
        }
        let meta: HistoryEntryMeta | undefined;
        let deferredEvict: (() => void) | undefined;
        if (commands.length > 0) {
          const composite = this.composite(label, commands);
          const committed = this.commit(composite, Date.now(), commands.length);
          if (committed.disposed) {
            this.isInTransaction = false;
            throw new DisposedExit();
          }
          meta = committed.meta;
          deferredEvict = committed.deferredEvict;
        }
        if (this.disposed) {
          // Disposed re-entrantly during commit: the composite was already evicted
          // (disposing its commands), so only bail out.
          this.isInTransaction = false;
          throw new DisposedExit();
        }
        this.isInTransaction = false;
        this.store.invalidate();
        this.emitEvent({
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
        this.emitEvent({ type: "transaction:rollback", label, error, timestamp: Date.now() });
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
    this.emitEvent({ type: "save", cursor: this.cursor, timestamp: Date.now() });
  }

  /** Rejects once disposed, like the other mutators. */
  clear(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error(DISPOSED));
    const clearStacks = () => {
      const evicted = [...this.undoStack, ...this.redoStack];
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      if (this.savedCursor !== this.cursor) this.savedCursor = null;
      for (const entry of evicted) {
        this.pendingEvictions.push({ entry, reason: "clear" });
      }
      this.store.invalidate();
      while (!this.disposed && this.pendingEvictions.length > 0) {
        const next = this.pendingEvictions.shift()!;
        this.evict(next.entry, next.reason);
      }
      if (!this.disposed) {
        this.emitEvent({ type: "clear", timestamp: Date.now() });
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
    const evicted = [...this.undoStack, ...this.redoStack];
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.store.invalidate();
    for (const entry of evicted) this.evict(entry, "dispose");
    while (this.pendingEvictions.length > 0) {
      const next = this.pendingEvictions.shift()!;
      this.evict(next.entry, "dispose");
    }
    // Flush a maxDepth 0 eviction whose execute/commit listener disposed us.
    const pending = this.pendingDeferredEvict;
    this.pendingDeferredEvict = null;
    if (pending) this.evict(pending, "dispose");
    this.emitEvent({ type: "dispose", timestamp: Date.now() });
    this.eventListeners.clear();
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
    if (this.inTransactionCallback) {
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

  private invoke<T>(fn: () => T): T {
    const previous = this.inTransactionCallback;
    this.inTransactionCallback = true;
    try {
      return fn();
    } finally {
      this.inTransactionCallback = previous;
    }
  }

  private commit(
    command: HistoryCommand,
    timestamp: number,
    transactionSize?: number,
  ): CommitResult {
    const previous = this.undoStack.at(-1);
    const elapsed = previous ? timestamp - previous.meta.timestamp : Infinity;
    const canMerge = Boolean(
      previous && this.redoStack.length === 0 &&
      command.mergeKey !== undefined && previous.meta.mergeKey === command.mergeKey &&
      elapsed >= 0 && elapsed <= this.mergeWindowMs,
    );
    const merged = canMerge && previous ? this.merge(previous.command, command) : command;
    if (this.disposed) {
      // Disposed inside mergeWith(): dispose() already evicted `previous`.
      if (previous && merged !== previous.command) this.discardInFlight(merged);
      return { disposed: true };
    }
    const meta = Object.freeze({
      id: canMerge && previous ? previous.meta.id : command.id ?? `history-${++this.nextEntryId}`,
      label: merged.label,
      timestamp,
      ...(command.mergeKey === undefined ? {} : { mergeKey: command.mergeKey }),
      ...(transactionSize === undefined ? {} : { transactionSize }),
    });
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
    const earliest = this.undoStack[0]?.before;
    if (this.savedCursor !== this.cursor && this.savedCursor !== earliest &&
        !this.undoStack.some((entry) => entry.after === this.savedCursor)) {
      this.savedCursor = null;
    }
    // Push discarded redo entries into pendingEvictions with reason "branch"
    for (const entry of discardedRedo) {
      this.pendingEvictions.push({ entry, reason: "branch" });
    }
    if (evicted) {
      // Track before branch eviction runs so a re-entrant dispose() flushes it once with "dispose".
      if (this.maxDepth === 0) {
        this.pendingDeferredEvict = evicted;
      } else {
        this.pendingEvictions.push({ entry: evicted, reason: "depth" });
      }
    }
    this.store.invalidate();
    // Drain pendingEvictions
    while (!this.disposed && this.pendingEvictions.length > 0) {
      const next = this.pendingEvictions.shift()!;
      this.evict(next.entry, next.reason);
    }
    if (this.disposed) {
      return { disposed: true };
    }
    if (evicted && this.maxDepth === 0) {
      // With maxDepth 0 the entry is evicted at once, so let the caller emit its
      // execute/commit event first and run the eviction right after.
      return {
        meta,
        merged: canMerge,
        deferredEvict: () => {
          const pending = this.pendingDeferredEvict;
          this.pendingDeferredEvict = null;
          if (!pending) return;
          if (this.disposed) {
            this.discardInFlight(pending.command);
          } else {
            this.evict(pending, "depth");
          }
        },
      };
    }
    return { meta, merged: canMerge };
  }

  private merge(previous: HistoryCommand, next: HistoryCommand): HistoryCommand {
    if (previous.mergeWith) return previous.mergeWith(next);
    const undo = this.mergedUndo.get(previous) ?? bindUndo(previous);
    let disposables = this.mergedDisposables.get(previous);
    if (!disposables) {
      disposables = previous.dispose ? [bindDispose(previous)] : [];
    }
    if (next.dispose) {
      disposables.push(bindDispose(next));
    }
    const merged = flatMerge(next, undo, disposables);
    this.mergedUndo.set(merged, undo);
    if (disposables.length > 0) this.mergedDisposables.set(merged, disposables);
    return merged;
  }

  private composite(label: string, commands: readonly HistoryCommand[]): HistoryCommand {
    const hasDispose = commands.some((cmd) => cmd.dispose !== undefined);
    return {
      label,
      execute: () => applyCommands(commands, false),
      undo: () => applyCommands(commands, true),
      ...(hasDispose
        ? {
          dispose() {
            for (const cmd of commands) {
              try {
                cmd.dispose?.();
              } catch (error) {
                reportAsyncError(error);
              }
            }
          },
        }
        : {}),
    };
  }

  /** Disposes a command that never reached (or already left) the stacks. */
  private discardInFlight(command: HistoryCommand): void {
    try {
      command.dispose?.();
    } catch (error) {
      reportAsyncError(error);
    }
    try {
      this.onEvict?.(command, "dispose");
    } catch (error) {
      reportAsyncError(error);
    }
  }

  private evict(entry: HistoryEntry, reason: HistoryEvictReason): void {
    try {
      entry.command.dispose?.();
    } catch (error) {
      reportAsyncError(error);
    }
    try {
      this.onEvict?.(entry.command, reason);
    } catch (error) {
      reportAsyncError(error);
    }
    this.emitEvent({ type: "evict", meta: entry.meta, reason, timestamp: Date.now() });
  }

  private emitEvent(event: HistoryEvent): void {
    if (this.eventListeners.size === 0) return;
    const frozen = Object.freeze(event);
    for (const listener of [...this.eventListeners]) {
      if (!this.eventListeners.has(listener)) continue;
      try {
        listener(frozen);
      } catch (error) {
        reportAsyncError(error);
      }
    }
  }

  private async runTransaction<T>(
    fn: (tx: TransactionContext) => T | Promise<T>,
  ): Promise<{ value: T; commands: HistoryCommand[] }> {
    const commands: HistoryCommand[] = [];
    const failures: unknown[] = [];
    const nestedOutcomes: { handled: boolean; failed: boolean; error?: unknown }[] = [];
    let nestedRunning = false;
    let open = true;
    let aborted = false;
    let abortError: unknown;
    let tail = Promise.resolve();
    const schedule = <TResult>(operation: () => Promise<TResult>): Promise<TResult> => {
      if (!open) return Promise.reject(new Error("The transaction is closed."));
      const result = tail.then(async () => {
        if (this.disposed) throw new DisposedExit();
        if (aborted) throw abortError;
        if (failures.length > 0) throw failures[0];
        return operation();
      });
      tail = result.then(() => {}, () => {});
      return result;
    };
    // While a nested callback runs, queuing on this context would wait for that callback.
    const rejectOuterUse = <TResult>(): Promise<TResult> => Promise.reject(new Error(
      "The outer transaction context cannot be used while a nested transaction is running; " +
      "use the nested context.",
    ));
    const context: TransactionContext = {
      execute: (command) => nestedRunning ? rejectOuterUse<void>() : schedule(async () => {
        try {
          await this.invoke(() => command.execute());
          commands.push(command);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      }),
      transaction: <TResult>(
        label: string,
        nested: (tx: TransactionContext) => TResult | Promise<TResult>,
      ): Promise<TResult> => {
        if (nestedRunning) return rejectOuterUse<TResult>();
        const outcome: (typeof nestedOutcomes)[number] = { handled: false, failed: false };
        nestedOutcomes.push(outcome);
        const result = schedule(async () => {
          nestedRunning = true;
          try {
            const { value, commands: nestedCommands } = await this.runTransaction(nested);
            if (nestedCommands.length > 0) commands.push(this.composite(label, nestedCommands));
            return value;
          } catch (error) {
            // Catching this must not let the enclosing transaction commit.
            if (error instanceof RollbackFailureError) failures.push(error);
            throw error;
          } finally {
            nestedRunning = false;
          }
        });
        // Attached before `observe`, so that it does not count as the caller's handler.
        result.catch((error: unknown) => {
          outcome.failed = true;
          outcome.error = error;
        });
        return observe(result, () => { outcome.handled = true; });
      },
    };
    try {
      const value = await this.invoke(() => fn(context));
      open = false;
      await tail;
      // A nested failure nobody handled must not end in a silent partial commit.
      for (const outcome of nestedOutcomes) {
        if (outcome.failed && !outcome.handled) failures.push(outcome.error);
      }
      if (failures.length > 0) throw failures[0];
      return { value, commands };
    } catch (error) {
      open = false;
      aborted = true;
      abortError = error;
      await tail;
      if (this.disposed) {
        // Post-dispose: never call undo(); just release the executed commands.
        for (const command of commands) this.discardInFlight(command);
        throw new DisposedExit();
      }
      const rollbackErrors: unknown[] = [];
      const remaining = commands.reverse();
      for (let i = 0; i < remaining.length; i++) {
        if (this.disposed) {
          for (let j = i; j < remaining.length; j++) {
            this.discardInFlight(remaining[j]!);
          }
          throw new DisposedExit();
        }
        const command = remaining[i]!;
        try {
          await command.undo();
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
        if (this.disposed) {
          for (let j = i + 1; j < remaining.length; j++) {
            this.discardInFlight(remaining[j]!);
          }
          throw new DisposedExit();
        }
      }
      const nestedFailure = failures.find((failure) => failure instanceof RollbackFailureError);
      // If any nested transaction had a rollback failure, taint the parent transaction
      // by setting savedCursor = null, regardless of whether the error was caught.
      if (rollbackErrors.length > 0 || nestedFailure) this.savedCursor = null;
      if (rollbackErrors.length > 0) {
        throw new RollbackFailureError([error, ...rollbackErrors], "Transaction rollback failed.");
      }
      // The callback may have replaced a nested rollback failure with an error of its own.
      if (nestedFailure && !(error instanceof RollbackFailureError)) {
        throw new RollbackFailureError([error, nestedFailure], "Transaction rollback failed.");
      }
      throw error;
    }
  }
}
