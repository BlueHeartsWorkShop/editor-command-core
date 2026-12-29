import { EventEmitter } from "../core/event-emitter.js";
import { IndexedBinaryHeap } from "./binary-heap.js";
import { RingBuffer } from "./ring-buffer.js";
import { resolveErrorHandler } from "../core/report-error.js";
import { DISPOSE_SYMBOL, StoreEmitter, type DisposableStore, type StoreListener, type Unsubscribe } from "../core/store.js";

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
  onError?: (error: unknown) => void;
}

interface QueueEntry {
  heapKey: number;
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

export type CommandEventListener = (event: CommandExecutionEvent) => void;

export class PriorityCommandQueue implements DisposableStore<CommandQueueSnapshot> {
  private readonly pending = new IndexedBinaryHeap<number, QueueEntry>((a, b) =>
    a.priority - b.priority || a.sequence - b.sequence,
  );
  private readonly pendingByCoalesceKey = new Map<string, QueueEntry>();
  private readonly running = new Set<QueueEntry>();
  // Disposal clears the visible running set; active runs may still be settling.
  private activeRuns = 0;
  private readonly events: RingBuffer<CommandExecutionEvent>;
  private recentEventsVersion = 0;
  private recentEvents: readonly CommandExecutionEvent[] = Object.freeze([]);
  private readonly eventEmitter: EventEmitter<CommandExecutionEvent>;
  private readonly drainWaiters = new Set<() => void>();
  private readonly settledWaiters = new Set<() => void>();
  private readonly concurrency: number;
  private readonly onError: (error: unknown) => void;
  private readonly store: StoreEmitter<CommandQueueSnapshot>;
  private nextHeapKey = 0;
  private sequence = 0;
  private completedCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;
  private isPaused: boolean;
  private disposed = false;
  private pumpScheduled = false;

  constructor(options: PriorityCommandQueueOptions = {}) {
    const onError = options.onError;
    this.onError = resolveErrorHandler(onError);
    this.concurrency = options.concurrency ?? 1;
    this.eventEmitter = new EventEmitter(onError);
    const maxEventLog = options.maxEventLog ?? 50;
    if (!Number.isSafeInteger(this.concurrency) || this.concurrency < 1) {
      throw new RangeError("concurrency must be a positive integer.");
    }
    if (!Number.isSafeInteger(maxEventLog) || maxEventLog < 0) {
      throw new RangeError("maxEventLog must be a nonnegative integer.");
    }
    this.events = new RingBuffer(maxEventLog);
    this.isPaused = options.autoStart === false;
    this.store = new StoreEmitter(() => ({
      pendingCount: this.pending.size,
      runningCount: this.running.size,
      completedCount: this.completedCount,
      failedCount: this.failedCount,
      cancelledCount: this.cancelledCount,
      isPaused: this.isPaused,
      isIdle: this.isIdle,
      recentEvents: this.snapshotEvents(),
    }), { batchNotifications: options.batchNotifications ?? true, lazy: true, onError: options.onError });
  }

  getSnapshot = (): CommandQueueSnapshot => this.store.getSnapshot();

  subscribe = (listener: StoreListener): Unsubscribe => this.store.subscribe(listener);

  onEvent(listener: CommandEventListener): Unsubscribe {
    if (this.disposed) return () => {};
    return this.eventEmitter.on(listener);
  }

  enqueue<TResult>(command: QueuedCommand<TResult>): CommandHandle<TResult> {
    if (this.disposed) throw new Error("The command queue is disposed.");
    const priority = command.priority ?? CommandPriority.NORMAL;
    if (!Number.isFinite(priority)) throw new RangeError("priority must be finite.");

    const heapKey = this.nextHeapKey++;
    const sequence = this.sequence++;
    const id = command.id ?? `command-${sequence + 1}`;
    let resolve!: (value: TResult) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<TResult>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    const entry: QueueEntry = {
      heapKey,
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
        this.onError(error);
      }
      return { id, promise, cancel };
    }
    if (signal) {
      const abort = () => cancel(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      entry.detachSignal = () => signal.removeEventListener("abort", abort);
    }

    const superseded = entry.coalesceKey === undefined ? undefined :
      this.pendingByCoalesceKey.get(entry.coalesceKey);
    if (superseded) {
      entry.priority = Math.min(entry.priority, superseded.priority);
      entry.sequence = superseded.sequence;
      this.pending.delete(superseded.heapKey);
      this.pending.set(entry.heapKey, entry);
      this.pendingByCoalesceKey.set(entry.coalesceKey!, entry);
      const error = new CommandCoalescedError(superseded.id);
      const coalescedEvent = this.appendEvent(superseded, "coalesced", error);
      this.store.invalidate();
      this.emitEvent(coalescedEvent);
      superseded.detachSignal?.();
      superseded.reject(error);
    } else {
      this.pending.set(entry.heapKey, entry);
      if (entry.coalesceKey !== undefined) {
        this.pendingByCoalesceKey.set(entry.coalesceKey, entry);
      }
    }
    if (entry.status === "queued") {
      const queuedEvent = this.appendEvent(entry, "queued");
      this.store.invalidate();
      this.emitEvent(queuedEvent);
    }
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

  /** Waits for queued and running work, optionally including cancelled work that is still settling. */
  drain({ includeCancelled = false }: { includeCancelled?: boolean } = {}): Promise<void> {
    if (includeCancelled) {
      if (this.isSettled) return Promise.resolve();
      return new Promise((resolve) => this.settledWaiters.add(resolve));
    }
    if (this.isDrained) return Promise.resolve();
    return new Promise((resolve) => this.drainWaiters.add(resolve));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];
    const running = [...this.running];
    this.clearPending(errors);
    for (const entry of running) {
      try {
        this.abortEntry(entry);
      } catch (error) {
        errors.push(error);
      }
    }
    this.running.clear();
    this.eventEmitter.clear();
    this.store.invalidate();
    this.store.flush();
    this.store.dispose();
    this.resolveDrains();
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Multiple abort errors occurred.");
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }

  private clearPending(errors: unknown[], reason?: unknown): void {
    const entries = this.pending.toArray();
    this.pending.clear();
    this.pendingByCoalesceKey.clear();
    for (const entry of entries) {
      try {
        this.abortEntry(entry, reason, false);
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

  private get isSettled(): boolean {
    return this.pending.isEmpty && this.activeRuns === 0;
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
        if (entry.coalesceKey !== undefined &&
            this.pendingByCoalesceKey.get(entry.coalesceKey) === entry) {
          this.pendingByCoalesceKey.delete(entry.coalesceKey);
        }
        this.running.add(entry);
        this.activeRuns++;
        entry.startedAt = Date.now();
        const runningEvent = this.appendEvent(entry, "running");
        this.store.invalidate();
        this.emitEvent(runningEvent);
        void this.run(entry);
      }
    });
  }

  private async run(entry: QueueEntry): Promise<void> {
    let invalidated = false;
    try {
      if (entry.status === "cancelled") return;
      const resolve = await entry.execute(entry.controller.signal);
      if (entry.status === "running") {
        entry.detachSignal?.();
        this.running.delete(entry);
        this.completedCount++;
        const event = this.appendEvent(entry, "completed");
        this.store.invalidate();
        invalidated = true;
        this.emitEvent(event);
        resolve();
      }
    } catch (error) {
      if (entry.status === "running") {
        entry.detachSignal?.();
        this.running.delete(entry);
        this.failedCount++;
        const event = this.appendEvent(entry, "failed", error);
        this.store.invalidate();
        invalidated = true;
        this.emitEvent(event);
        entry.reject(error);
      }
    } finally {
      entry.detachSignal?.();
      this.running.delete(entry);
      this.activeRuns--;
      if (!invalidated) this.store.invalidate();
      this.resolveDrains();
      this.schedulePump();
    }
  }

  private cancelEntry(entry: QueueEntry, reason?: unknown): void {
    if (entry.status !== "queued" && entry.status !== "running") return;
    if (entry.status === "queued") {
      this.pending.delete(entry.heapKey);
      if (entry.coalesceKey !== undefined &&
          this.pendingByCoalesceKey.get(entry.coalesceKey) === entry) {
        this.pendingByCoalesceKey.delete(entry.coalesceKey);
      }
    }
    try {
      this.abortEntry(entry, reason, true);
    } finally {
      this.resolveDrains();
    }
  }

  private abortEntry(entry: QueueEntry, reason?: unknown, notify = true): void {
    if (entry.status !== "queued" && entry.status !== "running") return;
    const error = new CommandCancelledError(entry.id, reason);
    this.cancelledCount++;
    const event = this.appendEvent(entry, "cancelled", error);
    if (notify) this.store.invalidate();
    this.emitEvent(event);
    entry.detachSignal?.();
    // Reject first: a non-standard abort() that throws must not leave the handle pending.
    entry.reject(error);
    entry.controller.abort(reason);
  }

  private appendEvent(
    entry: QueueEntry,
    status: CommandExecutionEvent["status"],
    error?: unknown,
  ): CommandExecutionEvent | undefined {
    entry.status = status;
    if (this.events.capacity === 0 && !this.eventEmitter.hasListeners) return undefined;
    const timestamp = Date.now();
    const event: CommandExecutionEvent = Object.freeze({
      id: entry.id,
      ...(entry.label === undefined ? {} : { label: entry.label }),
      priority: entry.priority,
      status,
      timestamp,
      ...(entry.startedAt === undefined || status === "running"
        ? {} : { durationMs: timestamp - entry.startedAt }),
      ...(error === undefined ? {} : { error }),
    });
    this.events.push(event);
    return event;
  }

  private emitEvent(event: CommandExecutionEvent | undefined): void {
    if (event) this.eventEmitter.emit(event);
  }

  private snapshotEvents(): readonly CommandExecutionEvent[] {
    if (this.recentEventsVersion !== this.events.version) {
      this.recentEvents = Object.freeze(this.events.toArray());
      this.recentEventsVersion = this.events.version;
    }
    return this.recentEvents;
  }

  private resolveDrains(): void {
    if (this.drainWaiters.size > 0 && this.isDrained) {
      for (const resolve of this.drainWaiters) resolve();
      this.drainWaiters.clear();
    }
    if (this.settledWaiters.size > 0 && this.isSettled) {
      for (const resolve of this.settledWaiters) resolve();
      this.settledWaiters.clear();
    }
  }
}
