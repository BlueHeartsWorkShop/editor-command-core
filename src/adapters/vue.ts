import { getCurrentScope, onScopeDispose, readonly, shallowRef, type ShallowRef } from "vue";
import type { CommandQueueSnapshot, PriorityCommandQueue } from "../command-queue.js";
import type { HistoryManager, HistorySnapshot } from "../history-manager.js";
import type { ExternalStore } from "../store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset-manager.js";

export function useExternalStore<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): Readonly<ShallowRef<TSnapshot>> {
  const snapshot = shallowRef(store.getSnapshot()) as ShallowRef<TSnapshot>;
  const unsubscribe = store.subscribe(() => {
    snapshot.value = store.getSnapshot();
  });
  if (getCurrentScope()) onScopeDispose(unsubscribe);
  return readonly(snapshot) as Readonly<ShallowRef<TSnapshot>>;
}

export function useCommandQueue(
  queue: PriorityCommandQueue,
): Readonly<ShallowRef<CommandQueueSnapshot>> {
  return useExternalStore(queue);
}

export function useHistory(history: HistoryManager): Readonly<ShallowRef<HistorySnapshot>> {
  return useExternalStore(history);
}

export function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): Readonly<ShallowRef<ToolsetSnapshot<TToolId>>> {
  return useExternalStore(toolset);
}
