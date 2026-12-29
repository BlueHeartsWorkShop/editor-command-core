import { disposeCommand } from "./eviction.js";
import { redoCommand } from "./merge.js";
import { RollbackFailureError, type HistoryCommand, type TransactionContext } from "./types.js";

export const DISPOSED = "The history manager is disposed.";

/** Private sentinel: the manager was disposed mid-operation (never thrown by user code). */
export class DisposedExit extends Error {
  constructor() {
    super(DISPOSED);
  }
}

/** Calls `onHandled` once a rejection handler (including `await`) is attached. */
function observe<T>(promise: Promise<T>, onHandled: () => void): Promise<T> {
  // Only this promise and chains without a rejection handler are decorated.
  // This keeps the original Promise object while letting await be observed.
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

export class TransactionRunner {
  /** True only while a callback or command runs synchronously. */
  inCallback = false;

  constructor(
    private readonly isDisposed: () => boolean,
    private readonly discardInFlight: (command: HistoryCommand) => void,
    private readonly invalidateSavedCursor: () => void,
    private readonly onError: (error: unknown) => void,
  ) {}

  private invoke<T>(fn: () => T): T {
    const previous = this.inCallback;
    this.inCallback = true;
    try {
      return fn();
    } finally {
      this.inCallback = previous;
    }
  }

  composite(label: string, commands: readonly HistoryCommand[]): HistoryCommand {
    const onError = this.onError;
    const hasDispose = commands.some((cmd) => cmd.dispose !== undefined);
    return {
      label,
      execute: () => applyCommands(commands, false),
      undo: () => applyCommands(commands, true),
      ...(hasDispose
        ? {
          dispose() {
            for (const cmd of commands) {
              disposeCommand(cmd, onError);
            }
          },
        }
        : {}),
    };
  }

  async run<T>(
    fn: (tx: TransactionContext) => T | Promise<T>,
    signal?: AbortSignal,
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
        if (this.isDisposed()) throw new DisposedExit();
        if (aborted) throw abortError;
        if (failures.length > 0) throw failures[0];
        signal?.throwIfAborted();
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
      ...(signal ? { signal } : {}),
      execute: (command) => nestedRunning ? rejectOuterUse<void>() : schedule(async () => {
        try {
          await this.invoke(() => signal ? command.execute(signal) : command.execute());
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
            const { value, commands: nestedCommands } = await this.run(nested, signal);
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
      signal?.throwIfAborted();
      const value = await this.invoke(() => fn(context));
      open = false;
      await tail;
      // A nested failure nobody handled must not end in a silent partial commit.
      for (const outcome of nestedOutcomes) {
        if (outcome.failed && !outcome.handled) failures.push(outcome.error);
      }
      if (failures.length > 0) throw failures[0];
      signal?.throwIfAborted();
      return { value, commands };
    } catch (error) {
      open = false;
      aborted = true;
      abortError = error;
      await tail;
      const nestedFailure = failures.find((failure) => failure instanceof RollbackFailureError);
      return this.rollback(commands, error, nestedFailure);
    }
  }

  async rollback(
    commands: HistoryCommand[],
    error: unknown,
    nestedFailure?: RollbackFailureError,
  ): Promise<never> {
    if (this.isDisposed()) {
      // Post-dispose: never call undo(); just release the executed commands.
      for (const command of commands) this.discardInFlight(command);
      throw new DisposedExit();
    }
    const rollbackErrors: unknown[] = [];
    const remaining = commands.reverse();
    for (let i = 0; i < remaining.length; i++) {
      if (this.isDisposed()) {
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
      if (this.isDisposed()) {
        for (let j = i + 1; j < remaining.length; j++) {
          this.discardInFlight(remaining[j]!);
        }
        throw new DisposedExit();
      }
    }
    // If any nested transaction had a rollback failure, taint the parent transaction
    // by invalidating the saved cursor, regardless of whether the error was caught.
    if (rollbackErrors.length > 0 || nestedFailure) this.invalidateSavedCursor();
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
