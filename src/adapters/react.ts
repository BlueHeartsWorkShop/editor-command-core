import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { CommandQueueSnapshot, PriorityCommandQueue } from "../queue/command-queue.js";
import type { HistoryManager } from "../history/history-manager.js";
import type { HistorySnapshot } from "../history/types.js";
import type { ExternalStore, StoreListener } from "../core/store.js";
import type { ToolsetManager, ToolsetSnapshot } from "../toolset/toolset-manager.js";
import { identity, type EqualityFn, type SnapshotSelector } from "./shared.js";

export type { SnapshotSelector, EqualityFn } from "./shared.js";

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
  const committed = useRef<{
    store: ExternalStore<TSnapshot>;
    selector: SnapshotSelector<TSnapshot, TSelected>;
    isEqual: EqualityFn<TSelected>;
    selected: TSelected;
  } | undefined>(undefined);
  const subscribe = useCallback((listener: StoreListener) => store.subscribe(listener), [store]);

  const getSnapshot = useMemo(() => {
    const select = selector ?? (identity as SnapshotSelector<TSnapshot, TSelected>);
    // Keep speculative reads local to this getter and seed it from the last commit.
    let cached: { snapshot: TSnapshot; selected: TSelected } | undefined;

    return (): TSelected => {
      const snapshot = store.getSnapshot();
      if (cached && Object.is(cached.snapshot, snapshot)) return cached.selected;

      const next = select(snapshot);
      const committedSelection = committed.current;
      const previous = cached ?? (
        committedSelection?.store === store
          && committedSelection.selector === select
          && committedSelection.isEqual === isEqual
          ? committedSelection
          : undefined
      );
      const selected = previous && isEqual(previous.selected, next)
        ? previous.selected
        : next;
      cached = { snapshot, selected };
      return selected;
    };
  }, [store, selector, isEqual]);

  const selected = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    committed.current = { store, selector: selector ?? (identity as SnapshotSelector<TSnapshot, TSelected>), isEqual, selected };
  }, [store, selector, isEqual, selected]);
  return selected;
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
