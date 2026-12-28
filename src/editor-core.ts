import {
  PriorityCommandQueue,
  type CommandHandle,
  type PriorityCommandQueueOptions,
  type QueuedCommand,
} from "./command-queue.js";
import {
  HistoryManager,
  type HistoryCommand,
  type HistoryManagerOptions,
  type TransactionContext,
} from "./history-manager.js";
import { DISPOSE_SYMBOL, type DisposableResource } from "./store.js";
import { ToolsetManager, type ToolsetConfig } from "./toolset-manager.js";

export type QueuedHistoryOptions = Omit<QueuedCommand<unknown>, "execute">;

export interface EditorCoreConfig<TToolId extends string, TContext = unknown> {
  queue?: PriorityCommandQueue | PriorityCommandQueueOptions;
  history?: HistoryManager | HistoryManagerOptions;
  toolset: ToolsetManager<TToolId, TContext> | ToolsetConfig<TToolId, TContext>;
}

/**
 * Optional lightweight facade composing `PriorityCommandQueue`, `HistoryManager`,
 * and `ToolsetManager` with queued history execution and unified disposal.
 */
export class EditorCore<TToolId extends string, TContext = unknown> implements DisposableResource {
  readonly queue: PriorityCommandQueue;
  readonly history: HistoryManager;
  readonly toolset: ToolsetManager<TToolId, TContext>;
  private disposed = false;

  constructor(config: EditorCoreConfig<TToolId, TContext>) {
    this.queue = config.queue instanceof PriorityCommandQueue
      ? config.queue
      : new PriorityCommandQueue(config.queue);
    this.history = config.history instanceof HistoryManager
      ? config.history
      : new HistoryManager(config.history);
    this.toolset = config.toolset instanceof ToolsetManager
      ? config.toolset
      : new ToolsetManager(config.toolset);
  }

  /** Enqueues a `HistoryCommand` onto `queue` and records it in `history` when executed. */
  executeQueued(
    command: HistoryCommand,
    options?: QueuedHistoryOptions,
  ): CommandHandle<void> {
    return this.queue.enqueue({
      label: command.label,
      ...options,
      execute: (signal) => {
        signal.throwIfAborted();
        return this.history.execute(command);
      },
    });
  }

  /** Enqueues a `HistoryManager.transaction()` onto `queue`. */
  transactionQueued<T>(
    label: string,
    fn: (tx: TransactionContext) => T | Promise<T>,
    options?: QueuedHistoryOptions,
  ): CommandHandle<T> {
    return this.queue.enqueue({
      label,
      ...options,
      execute: (signal) => {
        signal.throwIfAborted();
        return this.history.transaction(label, fn);
      },
    });
  }

  /** Disposes `toolset`, `queue`, and `history` in order, collecting any errors. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];
    for (const resource of [this.toolset, this.queue, this.history]) {
      try {
        resource.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Failed to dispose editor core.");
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }
}

export function createEditorCore<TToolId extends string, TContext = unknown>(
  config: EditorCoreConfig<TToolId, TContext>,
): EditorCore<TToolId, TContext> {
  return new EditorCore(config);
}
