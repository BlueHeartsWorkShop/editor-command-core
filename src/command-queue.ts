import { BinaryHeap } from "./binary-heap";
import { reportAsyncError } from "./report-error";
import { DISPOSE_SYMBOL, StoreEmitter, type DisposableStore, type StoreListener } from "./store";

export const CommandPriority = Object.freeze({
  CRITICAL: 0,
  HIGH: 10,
  NORMAL: 20,
  LOW: 30,
  IDLE: 40,
} as const);

export type CommandPriority = number;

export class CommandCoalescedError extends Error {
  readonly code = "COMMAND_COALESCED";

  constructor(readonly id: string) {
    super(`Command "${id}" was superseded by another command.`);
    this.name = "CommandCoalescedError";
  }
}

export class CommandCancelledError extends Error {
  readonly code = "COMMAND_CANCELLED";

  constructor(readonly id: string, reason?: unknown) {
    super(`Command "${id}" was cancelled.`, { cause: reason });
    this.name = "CommandCancelledError";
  }
}

export interface QueuedCommand<TResult = unknown> {
  id?: string;
  label?: string;
  priority?: CommandPriority;
  coalesceKey?: string;
  signal?: AbortSignal;
  execute(signal: AbortSignal): TResult | Promise<TResult>;
}

export interface CommandHandle<TResult> {
  id: string;
  promise: Promise<TResult>;
  cancel(reason?: unknown): void;
}

export interface CommandExecutionEvent {
  id: string;
  label?: string;
  priority: CommandPriority;
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "coalesced";
  timestamp: number;
  durationMs?: number;
  error?: unknown;
}

export interface CommandQueueSnapshot {
  pendingCount: number;
  runningCount: number;
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  isPaused: boolean;
  isIdle: boolean;
  recentEvents: readonly CommandExecutionEvent[];
}

export interface PriorityCommandQueueOptions {
  concurrency?: number;
  maxEventLog?: number;
  autoStart?: boolean;
  batchNotifications?: boolean;
}

interface QueueEntry {
  id: string;
  label?: string;
  priority: number;
  sequence: number;
  coalesceKey?: string;
  controller: AbortController;
  execute(signal: AbortSignal): Promise<() => void>;
  reject(reason: unknown): void;
  detachSignal?: () => void;
  status: CommandExecutionEvent["status"];
  startedAt?: number;
}

export class PriorityCommandQueue implements DisposableStore<CommandQueueSnapshot> {
  private readonly pending = new BinaryHeap<QueueEntry>((a, b) =>
    a.priority - b.priority || a.sequence - b.sequence,
  );
  private readonly running = new Set<QueueEntry>();
  private readonly events: CommandExecutionEvent[] = [];
  private readonly drainWaiters = new Set<() => void>();
  private readonly concurrency: number;
  private readonly maxEventLog: number;
  private readonly store: StoreEmitter<CommandQueueSnapshot>;
  private sequence = 0;
  private completedCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;
  private isPaused: boolean;
  private disposed = false;
  private pumpScheduled = false;

  constructor(options: PriorityCommandQueueOptions = {}) {
    this.concurrency = options.concurrency ?? 1;
    this.maxEventLog = options.maxEventLog ?? 50;
    if (!Number.isSafeInteger(this.concurrency) || this.concurrency < 1) {
      throw new RangeError("concurrency must be a positive integer.");
    }
    if (!Number.isSafeInteger(this.maxEventLog) || this.maxEventLog < 0) {
      throw new RangeError("maxEventLog must be a nonnegative integer.");
    }
    this.isPaused = options.autoStart === false;
    this.store = new StoreEmitter(() => ({
      pendingCount: this.pending.size,
      runningCount: this.running.size,
      completedCount: this.completedCount,
      failedCount: this.failedCount,
      cancelledCount: this.cancelledCount,
      isPaused: this.isPaused,
      isIdle: this.isIdle,
      recentEvents: Object.freeze(this.events.slice()),
    }), options.batchNotifications);
  }

  getSnapshot = (): CommandQueueSnapshot => this.store.getSnapshot();

  subscribe = (listener: StoreListener) => this.store.subscribe(listener);

  enqueue<TResult>(command: QueuedCommand<TResult>): CommandHandle<TResult> {
    if (this.disposed) throw new Error("The command queue is disposed.");
    const priority = command.priority ?? CommandPriority.NORMAL;
    if (!Number.isFinite(priority)) throw new RangeError("priority must be finite.");

    const sequence = this.sequence++;
    const id = command.id ?? `command-${sequence + 1}`;
    let resolve!: (value: TResult) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<TResult>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    const entry: QueueEntry = {
      id,
      label: command.label,
      priority,
      sequence,
      coalesceKey: command.coalesceKey,
      controller: new AbortController(),
      status: "queued",
      reject,
      async execute(signal) {
        const result = await command.execute(signal);
        return () => resolve(result);
      },
    };
    const cancel = (reason?: unknown) => this.cancelEntry(entry, reason);
    const signal = command.signal;
    if (signal?.aborted) {
      try {
        cancel(signal.reason);
      } catch (error) {
        reportAsyncError(error);
      }
      return { id, promise, cancel };
    }
    if (signal) {
      const abort = () => cancel(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      entry.detachSignal = () => signal.removeEventListener("abort", abort);
    }

    const superseded = entry.coalesceKey === undefined ? undefined :
      this.pending.find((candidate) => candidate.coalesceKey === entry.coalesceKey);
    if (superseded) {
      entry.priority = Math.min(entry.priority, superseded.priority);
      entry.sequence = superseded.sequence;
      this.pending.replaceWhere((candidate) => candidate === superseded, () => entry);
      const error = new CommandCoalescedError(superseded.id);
      this.record(superseded, "coalesced", error);
      superseded.detachSignal?.();
      superseded.reject(error);
    } else {
      this.pending.push(entry);
    }
    this.record(entry, "queued");
    this.store.invalidate();
    this.schedulePump();
    return { id, promise, cancel };
  }

  pause(): void {
    if (this.disposed || this.isPaused) return;
    this.isPaused = true;
    this.store.invalidate();
  }

  resume(): void {
    if (this.disposed || !this.isPaused) return;
    this.isPaused = false;
    this.store.invalidate();
    this.schedulePump();
  }

  clear(reason?: unknown): void {
    const errors: unknown[] = [];
    this.clearPending(errors, reason);
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Multiple abort errors occurred.");
  }

  drain(): Promise<void> {
    if (this.isDrained) return Promise.resolve();
    return new Promise((resolve) => this.drainWaiters.add(resolve));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];
    this.clearPending(errors);
    for (const entry of this.running) {
      try {
        this.abortEntry(entry);
      } catch (error) {
        errors.push(error);
      }
    }
    // Aborted commands may never settle, so stop tracking them.
    this.running.clear();
    this.store.invalidate();
    this.store.flush();
    this.store.dispose();
    this.releaseDrains();
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Multiple abort errors occurred.");
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }

  private clearPending(errors: unknown[], reason?: unknown): void {
    const entries = this.pending.toArray();
    this.pending.clear();
    for (const entry of entries) {
      try {
        this.abortEntry(entry, reason);
      } catch (error) {
        errors.push(error);
      }
    }
    if (entries.length > 0) this.store.invalidate();
    this.resolveDrains();
  }

  private get isIdle(): boolean {
    return this.pending.isEmpty && this.running.size === 0;
  }

  /** Like `isIdle`, but ignores cancelled commands that are still winding down. */
  private get isDrained(): boolean {
    if (!this.pending.isEmpty) return false;
    for (const entry of this.running) {
      if (entry.status === "running") return false;
    }
    return true;
  }

  private schedulePump(): void {
    if (this.pumpScheduled || this.isPaused || this.disposed ||
        this.pending.isEmpty || this.running.size >= this.concurrency) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      while (!this.isPaused && !this.disposed && this.running.size < this.concurrency) {
        const entry = this.pending.pop();
        if (!entry) break;
        this.running.add(entry);
        entry.startedAt = Date.now();
        this.record(entry, "running");
        this.store.invalidate();
        void this.run(entry);
      }
    });
  }

  private async run(entry: QueueEntry): Promise<void> {
    try {
      if (entry.status === "cancelled") return;
      const resolve = await entry.execute(entry.controller.signal);
      if (entry.status === "running") {
        this.completedCount++;
        this.record(entry, "completed");
        resolve();
      }
    } catch (error) {
      if (entry.status === "running") {
        this.failedCount++;
        this.record(entry, "failed", error);
        entry.reject(error);
      }
    } finally {
      entry.detachSignal?.();
      this.running.delete(entry);
      this.store.invalidate();
      this.resolveDrains();
      this.schedulePump();
    }
  }

  private cancelEntry(entry: QueueEntry, reason?: unknown): void {
    if (entry.status !== "queued" && entry.status !== "running") return;
    if (entry.status === "queued") this.pending.removeWhere((candidate) => candidate === entry);
    try {
      this.abortEntry(entry, reason);
    } finally {
      this.store.invalidate();
      this.resolveDrains();
    }
  }

  private abortEntry(entry: QueueEntry, reason?: unknown): void {
    if (entry.status !== "queued" && entry.status !== "running") return;
    const error = new CommandCancelledError(entry.id, reason);
    this.cancelledCount++;
    this.record(entry, "cancelled", error);
    entry.detachSignal?.();
    // Reject first: a non-standard abort() that throws must not leave the handle pending.
    entry.reject(error);
    entry.controller.abort(reason);
  }

  private record(entry: QueueEntry, status: CommandExecutionEvent["status"], error?: unknown): void {
    entry.status = status;
    if (this.maxEventLog === 0) return;
    const timestamp = Date.now();
    this.events.push(Object.freeze({
      id: entry.id,
      ...(entry.label === undefined ? {} : { label: entry.label }),
      priority: entry.priority,
      status,
      timestamp,
      ...(entry.startedAt === undefined || status === "running"
        ? {} : { durationMs: timestamp - entry.startedAt }),
      ...(error === undefined ? {} : { error }),
    }));
    if (this.events.length > this.maxEventLog) this.events.shift();
  }

  private resolveDrains(): void {
    if (this.isDrained) this.releaseDrains();
  }

  private releaseDrains(): void {
    for (const resolve of this.drainWaiters) resolve();
    this.drainWaiters.clear();
  }
}
