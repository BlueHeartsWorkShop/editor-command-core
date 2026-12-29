import {
  getCurrentInstance,
  getCurrentScope,
  onBeforeMount,
  onScopeDispose,
  readonly,
  shallowRef,
  type ShallowRef,
} from "vue";
import type { CommandQueueSnapshot, PriorityCommandQueue } from "../queue/command-queue.js";
import type { HistoryManager } from "../history/history-manager.js";
import type { HistorySnapshot } from "../history/types.js";
import type { ExternalStore, Unsubscribe } from "../core/store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset/toolset-manager.js";
import { identity, type EqualityFn, type SnapshotSelector } from "./shared.js";

export type { SnapshotSelector, EqualityFn } from "./shared.js";

/**
 * Subscribes until `stop()` is called. Use this outside a component or `effectScope`;
 * the caller owns the subscription.
 */
export function useExternalStoreWithStop<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): { snapshot: Readonly<ShallowRef<TSnapshot>>; stop: Unsubscribe };
export function useExternalStoreWithStop<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): { snapshot: Readonly<ShallowRef<TSelected>>; stop: Unsubscribe };
export function useExternalStoreWithStop<TSnapshot, TSelected = TSnapshot>(
  store: ExternalStore<TSnapshot>,
  selector?: SnapshotSelector<TSnapshot, TSelected>,
  isEqual: EqualityFn<TSelected> = Object.is,
): { snapshot: Readonly<ShallowRef<TSelected>>; stop: Unsubscribe } {
  const select = selector ?? (identity as SnapshotSelector<TSnapshot, TSelected>);
  const snapshot = shallowRef(select(store.getSnapshot())) as ShallowRef<TSelected>;
  const stop = store.subscribe(() => {
    const next = select(store.getSnapshot());
    if (!isEqual(snapshot.value, next)) snapshot.value = next;
  });
  return { snapshot: readonly(snapshot) as Readonly<ShallowRef<TSelected>>, stop };
}

/**
 * Must be called inside a component `setup` or an `effectScope`. Outside one, nothing
 * could ever unsubscribe, so the returned ref holds the current snapshot and never updates.
 */
export function useExternalStore<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): Readonly<ShallowRef<TSnapshot>>;
export function useExternalStore<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;
export function useExternalStore<TSnapshot, TSelected = TSnapshot>(
  store: ExternalStore<TSnapshot>,
  selector?: SnapshotSelector<TSnapshot, TSelected>,
  isEqual: EqualityFn<TSelected> = Object.is,
): Readonly<ShallowRef<TSelected>> {
  const select = selector ?? (identity as SnapshotSelector<TSnapshot, TSelected>);
  // SSR never disposes component scopes and never runs onBeforeMount, whereas
  // non-DOM custom renderers in Node do mount components and need updates.
  const instance = getCurrentInstance();
  if (instance && !instance.isMounted && typeof window === "undefined") {
    const snapshot = shallowRef(select(store.getSnapshot())) as ShallowRef<TSelected>;
    let stop: Unsubscribe | undefined;
    let disposed = false;
    const sync = () => {
      const next = select(store.getSnapshot());
      if (!isEqual(snapshot.value, next)) snapshot.value = next;
    };
    onBeforeMount(() => {
      if (disposed) return;
      stop = store.subscribe(sync);
      sync();
    });
    onScopeDispose(() => {
      disposed = true;
      stop?.();
    });
    return readonly(snapshot) as Readonly<ShallowRef<TSelected>>;
  }
  if (!getCurrentScope()) {
    console.warn(
      "[editor-command-core] Vue composable called outside an effect scope; the ref will not update.",
    );
    return readonly(shallowRef(select(store.getSnapshot()))) as Readonly<ShallowRef<TSelected>>;
  }
  const { snapshot, stop } = useExternalStoreWithStop(store, select, isEqual);
  onScopeDispose(stop);
  return snapshot;
}

export function useCommandQueue(
  queue: PriorityCommandQueue,
): Readonly<ShallowRef<CommandQueueSnapshot>>;
export function useCommandQueue<TSelected>(
  queue: PriorityCommandQueue,
  selector: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;
export function useCommandQueue<TSelected = CommandQueueSnapshot>(
  queue: PriorityCommandQueue,
  selector?: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>> {
  return selector
    ? useExternalStore(queue, selector, isEqual)
    : (useExternalStore(queue) as unknown as Readonly<ShallowRef<TSelected>>);
}

export function useHistory(history: HistoryManager): Readonly<ShallowRef<HistorySnapshot>>;
export function useHistory<TSelected>(
  history: HistoryManager,
  selector: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;
export function useHistory<TSelected = HistorySnapshot>(
  history: HistoryManager,
  selector?: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>> {
  return selector
    ? useExternalStore(history, selector, isEqual)
    : (useExternalStore(history) as unknown as Readonly<ShallowRef<TSelected>>);
}

export function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): Readonly<ShallowRef<ToolsetSnapshot<TToolId>>>;
export function useToolset<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;
export function useToolset<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector?: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>> {
  return selector
    ? useExternalStore(toolset, selector, isEqual)
    : (useExternalStore(toolset) as unknown as Readonly<ShallowRef<TSelected>>);
}
