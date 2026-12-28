import { DISPOSE_SYMBOL, StoreEmitter, type DisposableStore, type StoreListener } from "./store";

export interface HistoryCommand {
  id?: string;
  label: string;
  mergeKey?: string;
  timestamp?: number;
  execute(): void | Promise<void>;
  undo(): void | Promise<void>;
  redo?(): void | Promise<void>;
  mergeWith?(next: HistoryCommand): HistoryCommand;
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

export interface HistoryManagerOptions {
  maxDepth?: number;
  mergeWindowMs?: number;
}

interface HistoryEntry {
  command: HistoryCommand;
  meta: HistoryEntryMeta;
  before: number;
  after: number;
}

const DISPOSED = "The history manager is disposed.";

/** A recovery step threw, so the document may no longer match the history cursor. */
class RollbackFailureError extends AggregateError {
  constructor(errors: unknown[], message = "History recovery failed.") {
    super(errors, message);
  }
}

function redoCommand(command: HistoryCommand): void | Promise<void> {
  return command.redo ? command.redo() : command.execute();
}

// Both merge helpers are top-level so their closures cannot retain earlier merged commands.
function bindUndo(command: HistoryCommand): HistoryCommand["undo"] {
  return () => command.undo();
}

function flatMerge(next: HistoryCommand, undo: HistoryCommand["undo"]): HistoryCommand {
  return {
    label: next.label,
    mergeKey: next.mergeKey,
    execute: () => next.execute(),
    undo,
    redo: () => redoCommand(next),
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
  private readonly store: StoreEmitter<HistorySnapshot>;
  private readonly maxDepth: number;
  private readonly mergeWindowMs: number;
  /** The first command's undo for each default-merged command, so chains never nest. */
  private readonly mergedUndo = new WeakMap<HistoryCommand, HistoryCommand["undo"]>();
  private tail: Promise<void> = Promise.resolve();
  private pendingOperations = 0;
  private isInTransaction = false;
  /** True only while a transaction callback or one of its commands runs synchronously. */
  private inTransactionCallback = false;
  private disposed = false;
  private cursor = 0;
  private savedCursor: number | null = 0;
  private nextCursor = 0;
  private nextEntryId = 0;

  constructor(options: HistoryManagerOptions = {}) {
    this.maxDepth = options.maxDepth ?? Infinity;
    this.mergeWindowMs = options.mergeWindowMs ?? 500;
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
    }));
  }

  getSnapshot = (): HistorySnapshot => this.store.getSnapshot();

  subscribe = (listener: StoreListener) => this.store.subscribe(listener);

  execute(command: HistoryCommand): Promise<void> {
    const timestamp = command.timestamp ?? Date.now();
    return this.serialize(async () => {
      await command.execute();
      try {
        this.commit(command, timestamp);
      } catch (error) {
        try {
          await command.undo();
        } catch (rollbackError) {
          this.savedCursor = null;
          throw new RollbackFailureError([error, rollbackError], "History rollback failed.");
        }
        throw error;
      }
    });
  }

  undo(): Promise<void> {
    return this.serialize(async () => {
      const entry = this.undoStack.at(-1);
      if (!entry) return;
      try {
        await entry.command.undo();
      } catch (error) {
        this.savedCursor = null;
        throw error;
      }
      this.undoStack.pop();
      this.redoStack.push(entry);
      this.cursor = entry.before;
    });
  }

  redo(): Promise<void> {
    return this.serialize(async () => {
      const entry = this.redoStack.at(-1);
      if (!entry) return;
      try {
        await redoCommand(entry.command);
      } catch (error) {
        this.savedCursor = null;
        throw error;
      }
      this.redoStack.pop();
      this.undoStack.push(entry);
      this.cursor = entry.after;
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
      try {
        const { value, commands } = await this.runTransaction(fn);
        if (commands.length > 0) {
          this.commit(this.composite(label, commands), Date.now(), commands.length);
        }
        return value;
      } finally {
        this.isInTransaction = false;
      }
    });
  }

  markSaved(): void {
    if (this.disposed || this.savedCursor === this.cursor) return;
    this.savedCursor = this.cursor;
    this.store.invalidate();
  }

  /** Rejects once disposed, like the other mutators. */
  clear(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error(DISPOSED));
    const clearStacks = () => {
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      if (this.savedCursor !== this.cursor) this.savedCursor = null;
    };
    if (this.pendingOperations > 0) return this.serialize(clearStacks);
    clearStacks();
    this.store.invalidate();
    return Promise.resolve();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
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

  private commit(command: HistoryCommand, timestamp: number, transactionSize?: number): void {
    const previous = this.undoStack.at(-1);
    const elapsed = previous ? timestamp - previous.meta.timestamp : Infinity;
    const canMerge = previous && this.redoStack.length === 0 &&
      command.mergeKey !== undefined && previous.meta.mergeKey === command.mergeKey &&
      elapsed >= 0 && elapsed <= this.mergeWindowMs;
    const merged = canMerge ? this.merge(previous.command, command) : command;
    const meta = Object.freeze({
      id: canMerge ? previous.meta.id : command.id ?? `history-${++this.nextEntryId}`,
      label: merged.label,
      timestamp,
      ...(command.mergeKey === undefined ? {} : { mergeKey: command.mergeKey }),
      ...(transactionSize === undefined ? {} : { transactionSize }),
    });
    if (canMerge) this.undoStack.pop();
    this.redoStack.length = 0;
    const after = ++this.nextCursor;
    this.undoStack.push({ command: merged, meta, before: canMerge ? previous.before : this.cursor, after });
    this.cursor = after;
    if (this.undoStack.length > this.maxDepth) this.undoStack.shift();
    const earliest = this.undoStack[0]?.before;
    if (this.savedCursor !== this.cursor && this.savedCursor !== earliest &&
        !this.undoStack.some((entry) => entry.after === this.savedCursor)) {
      this.savedCursor = null;
    }
  }

  private merge(previous: HistoryCommand, next: HistoryCommand): HistoryCommand {
    if (previous.mergeWith) return previous.mergeWith(next);
    const undo = this.mergedUndo.get(previous) ?? bindUndo(previous);
    const merged = flatMerge(next, undo);
    this.mergedUndo.set(merged, undo);
    return merged;
  }

  private composite(label: string, commands: readonly HistoryCommand[]): HistoryCommand {
    return {
      label,
      execute: () => applyCommands(commands, false),
      undo: () => applyCommands(commands, true),
    };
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
      const rollbackErrors: unknown[] = [];
      for (const command of commands.reverse()) {
        try {
          await command.undo();
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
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
