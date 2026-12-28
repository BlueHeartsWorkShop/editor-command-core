import type { CommandQueueSnapshot, PriorityCommandQueue } from "../command-queue.js";
import type { HistoryManager, HistorySnapshot } from "../history-manager.js";
import type { ExternalStore, Unsubscribe } from "../store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset-manager.js";

export interface SvelteReadable<TSnapshot> {
  subscribe(run: (value: TSnapshot) => void): Unsubscribe;
}

export function toSvelteStore<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): SvelteReadable<TSnapshot> {
  return {
    subscribe(run) {
      let current = store.getSnapshot();
      // Skips a batched notification that was already pending at subscription time.
      const unsubscribe = store.subscribe(() => {
        const next = store.getSnapshot();
        if (Object.is(next, current)) return;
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
): SvelteReadable<CommandQueueSnapshot> {
  return toSvelteStore(queue);
}

export function createHistoryStore(history: HistoryManager): SvelteReadable<HistorySnapshot> {
  return toSvelteStore(history);
}

export function createToolsetStore<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): SvelteReadable<ToolsetSnapshot<TToolId>> {
  return toSvelteStore(toolset);
}
