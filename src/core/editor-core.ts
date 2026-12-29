import {
  PriorityCommandQueue,
  type CommandHandle,
  type PriorityCommandQueueOptions,
  type QueuedCommand,
} from "../queue/command-queue.js";
import { HistoryManager } from "../history/history-manager.js";
import type { HistoryCommand, HistoryManagerOptions, TransactionContext } from "../history/types.js";
import { DISPOSE_SYMBOL, type DisposableResource } from "./store.js";
import { ToolsetManager, type ToolsetConfig } from "../toolset/toolset-manager.js";

export type QueuedHistoryOptions = Omit<QueuedCommand<unknown>, "execute">;

export interface EditorCoreConfig<TToolId extends string, TContext = unknown> {
  queue?: PriorityCommandQueue | PriorityCommandQueueOptions;
  history?: HistoryManager | HistoryManagerOptions;
  toolset?: ToolsetManager<TToolId, TContext> | ToolsetConfig<TToolId, TContext>;
  onError?: (error: unknown) => void;
}

type ConfigWithToolset<TToolId extends string, TContext> = EditorCoreConfig<TToolId, TContext> &
  Required<Pick<EditorCoreConfig<TToolId, TContext>, "toolset">>;

type HeadlessConfig = EditorCoreConfig<never> & { toolset?: undefined };

/** Composes queue and history with optional tool management and unified disposal. */
export class EditorCore<
  TToolId extends string = never,
  TContext = unknown,
  TConfig extends EditorCoreConfig<TToolId, TContext> =
    [TToolId] extends [never] ? HeadlessConfig : ConfigWithToolset<TToolId, TContext>,
> implements DisposableResource {
  readonly queue: PriorityCommandQueue;
  readonly history: HistoryManager;
  readonly toolset: TConfig extends { toolset: object }
    ? ToolsetManager<TToolId, TContext>
    : TConfig extends HeadlessConfig
      ? undefined
      : "toolset" extends keyof TConfig ? ToolsetManager<TToolId, TContext> | undefined : undefined;
  private disposed = false;

  constructor(...args: [config?: EditorCoreConfig<TToolId, TContext> & TConfig] &
    (TConfig extends { toolset: object } ? [config: TConfig] : unknown)
  ) {
    const { queue, history, toolset, onError } = args[0] ?? {};
    this.queue = queue instanceof PriorityCommandQueue
      ? queue
      : new PriorityCommandQueue({ ...queue, onError: queue?.onError ?? onError });
    this.history = history instanceof HistoryManager
      ? history
      : new HistoryManager({ ...history, onError: history?.onError ?? onError });
    const manager = toolset && (toolset instanceof ToolsetManager
      ? toolset
      : new ToolsetManager({ ...toolset, onError: toolset.onError ?? onError }));
    this.toolset = manager as typeof this.toolset;
  }

  /** Enqueues a `HistoryCommand` onto `queue` and records it in `history` when executed. */
  executeQueued(
    command: HistoryCommand,
    options?: QueuedHistoryOptions,
  ): CommandHandle<void> {
    return this.queue.enqueue({
      label: command.label,
      ...options,
      execute: (signal) => this.history.execute(command, { signal }),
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
      execute: (signal) => this.history.transaction(label, fn, { signal }),
    });
  }

  /** Disposes `toolset`, `queue`, and `history` in order, collecting any errors. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];
    for (const resource of [this.toolset, this.queue, this.history]) {
      try {
        resource?.dispose();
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
  config: ConfigWithToolset<TToolId, TContext>,
): EditorCore<TToolId, TContext, ConfigWithToolset<TToolId, TContext>>;
export function createEditorCore(config?: HeadlessConfig): EditorCore<never, unknown, HeadlessConfig>;
export function createEditorCore<TToolId extends string, TContext = unknown>(
  config: EditorCoreConfig<TToolId, TContext>,
): EditorCore<TToolId, TContext, EditorCoreConfig<TToolId, TContext>>;
export function createEditorCore<TToolId extends string, TContext = unknown>(
  config: EditorCoreConfig<TToolId, TContext> = {},
): EditorCore<TToolId, TContext, EditorCoreConfig<TToolId, TContext>> | EditorCore<never, unknown, HeadlessConfig> {
  return new EditorCore<TToolId, TContext, EditorCoreConfig<TToolId, TContext>>(config);
}
