export interface HistoryCommand {
  id?: string;
  label: string;
  mergeKey?: string;
  timestamp?: number;
  execute(signal?: AbortSignal): void | Promise<void>;
  undo(signal?: AbortSignal): void | Promise<void>;
  redo?(signal?: AbortSignal): void | Promise<void>;
  mergeWith?(next: HistoryCommand): HistoryCommand;
  /** Optional cleanup hook called when this command is evicted from history. */
  dispose?(): void;
}

export interface TransactionContext {
  readonly signal?: AbortSignal;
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

export interface HistoryExecutionOptions {
  signal?: AbortSignal;
}

export interface HistoryManagerOptions {
  onError?: (error: unknown) => void;
  maxDepth?: number;
  mergeWindowMs?: number;
  /** Called whenever a command is evicted due to depth limit, redo branching, `clear()`, or `dispose()`. */
  onEvict?: (command: HistoryCommand, reason: HistoryEvictReason) => void;
}

export interface HistoryEntry {
  command: HistoryCommand;
  meta: HistoryEntryMeta;
  before: number;
  after: number;
}

/** A recovery step threw, so the document may no longer match the history cursor. */
export class RollbackFailureError extends AggregateError {
  readonly code = "ROLLBACK_FAILURE";

  constructor(errors: unknown[], message = "History recovery failed.") {
    super(errors, message);
    this.name = "RollbackFailureError";
  }
}
