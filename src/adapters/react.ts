import { useCallback, useSyncExternalStore } from "react";
import type { CommandQueueSnapshot, PriorityCommandQueue } from "../command-queue.js";
import type { HistoryManager, HistorySnapshot } from "../history-manager.js";
import type { ExternalStore, StoreListener } from "../store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset-manager.js";

export function useExternalStore<TSnapshot>(store: ExternalStore<TSnapshot>): TSnapshot {
  const subscribe = useCallback((listener: StoreListener) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useCommandQueue(queue: PriorityCommandQueue): CommandQueueSnapshot {
  return useExternalStore(queue);
}

export function useHistory(history: HistoryManager): HistorySnapshot {
  return useExternalStore(history);
}

export function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): ToolsetSnapshot<TToolId> {
  return useExternalStore(toolset);
}
