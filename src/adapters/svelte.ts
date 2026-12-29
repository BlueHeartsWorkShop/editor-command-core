import type { CommandQueueSnapshot, PriorityCommandQueue } from "../queue/command-queue.js";
import type { HistoryManager } from "../history/history-manager.js";
import type { HistorySnapshot } from "../history/types.js";
import type { ExternalStore, Unsubscribe } from "../core/store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset/toolset-manager.js";
import { identity, type EqualityFn, type SnapshotSelector } from "./shared.js";

export type { SnapshotSelector, EqualityFn } from "./shared.js";

export interface SvelteReadable<TSnapshot> {
  subscribe(run: (value: TSnapshot) => void): Unsubscribe;
}

export function toSvelteStore<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): SvelteReadable<TSnapshot>;
export function toSvelteStore<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;
export function toSvelteStore<TSnapshot, TSelected = TSnapshot>(
  store: ExternalStore<TSnapshot>,
  selector?: SnapshotSelector<TSnapshot, TSelected>,
  isEqual: EqualityFn<TSelected> = Object.is,
): SvelteReadable<TSelected> {
  const select = selector ?? (identity as SnapshotSelector<TSnapshot, TSelected>);
  return {
    subscribe(run) {
      let current = select(store.getSnapshot());
      // Skips a batched notification that was already pending at subscription time.
      const unsubscribe = store.subscribe(() => {
        const next = select(store.getSnapshot());
        if (isEqual(current, next)) return;
        current = next;
        run(next);
      });
      try {
        run(current);
      } catch (error) {
        unsubscribe();
        throw error;
      }
      return unsubscribe;
    },
  };
}

export function createCommandQueueStore(
  queue: PriorityCommandQueue,
): SvelteReadable<CommandQueueSnapshot>;
export function createCommandQueueStore<TSelected>(
  queue: PriorityCommandQueue,
  selector: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;
export function createCommandQueueStore<TSelected = CommandQueueSnapshot>(
  queue: PriorityCommandQueue,
  selector?: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected> {
  return selector
    ? toSvelteStore(queue, selector, isEqual)
    : (toSvelteStore(queue) as unknown as SvelteReadable<TSelected>);
}

export function createHistoryStore(history: HistoryManager): SvelteReadable<HistorySnapshot>;
export function createHistoryStore<TSelected>(
  history: HistoryManager,
  selector: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;
export function createHistoryStore<TSelected = HistorySnapshot>(
  history: HistoryManager,
  selector?: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected> {
  return selector
    ? toSvelteStore(history, selector, isEqual)
    : (toSvelteStore(history) as unknown as SvelteReadable<TSelected>);
}

export function createToolsetStore<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): SvelteReadable<ToolsetSnapshot<TToolId>>;
export function createToolsetStore<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;
export function createToolsetStore<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector?: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected> {
  return selector
    ? toSvelteStore(toolset, selector, isEqual)
    : (toSvelteStore(toolset) as unknown as SvelteReadable<TSelected>);
}
