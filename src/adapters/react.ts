import { useCallback, useRef, useSyncExternalStore } from "react";
import type { CommandQueueSnapshot, PriorityCommandQueue } from "../command-queue.js";
import type { HistoryManager, HistorySnapshot } from "../history-manager.js";
import type { ExternalStore, StoreListener } from "../store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset-manager.js";

export type SnapshotSelector<TSnapshot, TSelected> = (snapshot: TSnapshot) => TSelected;
export type EqualityFn<T> = (a: T, b: T) => boolean;

const identity = <T>(value: T): T => value;

/**
 * Selector stability: a new selector reference invalidates the cache and is re-run on the
 * next read. Memoize selectors (e.g. `useCallback`) to avoid recomputing on every render.
 */
export function useExternalStore<TSnapshot>(store: ExternalStore<TSnapshot>): TSnapshot;
export function useExternalStore<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;
export function useExternalStore<TSnapshot, TSelected = TSnapshot>(
  store: ExternalStore<TSnapshot>,
  selector?: SnapshotSelector<TSnapshot, TSelected>,
  isEqual: EqualityFn<TSelected> = Object.is,
): TSelected {
  const selectorRef = useRef(selector ?? (identity as SnapshotSelector<TSnapshot, TSelected>));
  const isEqualRef = useRef(isEqual);
  selectorRef.current = selector ?? (identity as SnapshotSelector<TSnapshot, TSelected>);
  isEqualRef.current = isEqual;

  const cacheRef = useRef<{
    hasValue: boolean;
    store: ExternalStore<TSnapshot> | undefined;
    snapshot: TSnapshot | undefined;
    selector: SnapshotSelector<TSnapshot, TSelected> | undefined;
    selected: TSelected | undefined;
  }>({ hasValue: false, store: undefined, snapshot: undefined, selector: undefined, selected: undefined });

  const subscribe = useCallback((listener: StoreListener) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback((): TSelected => {
    const snapshot = store.getSnapshot();
    const cache = cacheRef.current;
    const currentSelector = selectorRef.current;
    if (cache.hasValue && cache.store === store && Object.is(cache.snapshot, snapshot) && cache.selector === currentSelector) {
      return cache.selected as TSelected;
    }
    const next = currentSelector(snapshot);
    if (cache.hasValue && cache.store === store &&
        isEqualRef.current(cache.selected as TSelected, next)) {
      cache.snapshot = snapshot;
      cache.selector = currentSelector;
      return cache.selected as TSelected;
    }
    cache.hasValue = true;
    cache.store = store;
    cache.snapshot = snapshot;
    cache.selector = currentSelector;
    cache.selected = next;
    return next;
  }, [store]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useCommandQueue(queue: PriorityCommandQueue): CommandQueueSnapshot;
export function useCommandQueue<TSelected>(
  queue: PriorityCommandQueue,
  selector: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;
export function useCommandQueue<TSelected = CommandQueueSnapshot>(
  queue: PriorityCommandQueue,
  selector?: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected {
  return selector
    ? useExternalStore(queue, selector, isEqual)
    : (useExternalStore(queue) as unknown as TSelected);
}

export function useHistory(history: HistoryManager): HistorySnapshot;
export function useHistory<TSelected>(
  history: HistoryManager,
  selector: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;
export function useHistory<TSelected = HistorySnapshot>(
  history: HistoryManager,
  selector?: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected {
  return selector
    ? useExternalStore(history, selector, isEqual)
    : (useExternalStore(history) as unknown as TSelected);
}

export function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): ToolsetSnapshot<TToolId>;
export function useToolset<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;
export function useToolset<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector?: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected {
  return selector
    ? useExternalStore(toolset, selector, isEqual)
    : (useExternalStore(toolset) as unknown as TSelected);
}
