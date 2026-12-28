import {
  getCurrentInstance,
  getCurrentScope,
  onBeforeMount,
  onScopeDispose,
  readonly,
  shallowRef,
  type ShallowRef,
} from "vue";
import type { CommandQueueSnapshot, PriorityCommandQueue } from "../command-queue.js";
import type { HistoryManager, HistorySnapshot } from "../history-manager.js";
import type { ExternalStore, Unsubscribe } from "../store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset-manager.js";

/**
 * Subscribes until `stop()` is called. Use this outside a component or `effectScope`;
 * the caller owns the subscription.
 */
export function useExternalStoreWithStop<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): { snapshot: Readonly<ShallowRef<TSnapshot>>; stop: Unsubscribe } {
  const snapshot = shallowRef(store.getSnapshot()) as ShallowRef<TSnapshot>;
  const stop = store.subscribe(() => {
    snapshot.value = store.getSnapshot();
  });
  return { snapshot: readonly(snapshot) as Readonly<ShallowRef<TSnapshot>>, stop };
}

/**
 * Must be called inside a component `setup` or an `effectScope`. Outside one, nothing
 * could ever unsubscribe, so the returned ref holds the current snapshot and never updates.
 */
export function useExternalStore<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): Readonly<ShallowRef<TSnapshot>> {
  // SSR never disposes component scopes and never runs onBeforeMount, whereas
  // non-DOM custom renderers in Node do mount components and need updates.
  const instance = getCurrentInstance();
  if (instance && !instance.isMounted && typeof window === "undefined") {
    const snapshot = shallowRef(store.getSnapshot()) as ShallowRef<TSnapshot>;
    let stop: Unsubscribe | undefined;
    let disposed = false;
    onBeforeMount(() => {
      if (disposed) return;
      stop = store.subscribe(() => {
        snapshot.value = store.getSnapshot();
      });
      snapshot.value = store.getSnapshot();
    });
    onScopeDispose(() => {
      disposed = true;
      stop?.();
    });
    return readonly(snapshot) as Readonly<ShallowRef<TSnapshot>>;
  }
  if (!getCurrentScope()) {
    console.warn(
      "[editor-command-core] Vue composable called outside an effect scope; the ref will not update.",
    );
    return readonly(shallowRef(store.getSnapshot())) as Readonly<ShallowRef<TSnapshot>>;
  }
  const { snapshot, stop } = useExternalStoreWithStop(store);
  onScopeDispose(stop);
  return snapshot;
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
