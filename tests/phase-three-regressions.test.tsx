import { act, cleanup, render, screen } from "@testing-library/react";
import { startTransition, StrictMode, Suspense, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import * as react from "../src/adapters/react";
import * as svelte from "../src/adapters/svelte";
import * as vue from "../src/adapters/vue";
import type { ExternalStore, StoreListener } from "../src/index";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(cleanup);

type Snapshot = { left: number; right: number; detail: string };
type Selection = { value: number; detail: string };

function createStore(initial: Snapshot) {
  let snapshot = initial;
  const listeners = new Set<StoreListener>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: StoreListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(patch: Partial<Snapshot>) {
      snapshot = { ...snapshot, ...patch };
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

const selectLeft = (snapshot: Snapshot): Selection => ({
  value: snapshot.left,
  detail: snapshot.detail,
});
const selectRight = (snapshot: Snapshot): Selection => ({
  value: snapshot.right,
  detail: snapshot.detail,
});
const equalValue = (previous: Selection, next: Selection) => previous.value === next.value;

describe("Phase 3 adapters", () => {
  it("uses the current selector during StrictMode renders and keeps equal selections stable", () => {
    const first = createStore({ left: 1, right: 2, detail: "first" });
    const second = createStore({ left: 8, right: 2, detail: "second" });
    const onRender = vi.fn<(selection: Selection) => void>();

    function View({ store, selector }: {
      store: ExternalStore<Snapshot>;
      selector: react.SnapshotSelector<Snapshot, Selection>;
    }) {
      const isEqual: react.EqualityFn<Selection> = equalValue;
      const selection = react.useExternalStore(store, selector, isEqual);
      onRender(selection);
      return <p>{`${selection.value}:${selection.detail}`}</p>;
    }

    const { rerender, unmount } = render(
      <StrictMode><View store={first} selector={selectLeft} /></StrictMode>,
    );
    expect(screen.getByText("1:first")).toBeTruthy();
    expect(first.listenerCount()).toBe(1);
    const initial = onRender.mock.lastCall?.[0];

    onRender.mockClear();
    act(() => first.update({ detail: "ignored" }));
    expect(onRender).not.toHaveBeenCalled();

    rerender(<StrictMode><View store={first} selector={(snapshot) => selectLeft(snapshot)} /></StrictMode>);
    expect(onRender).toHaveBeenCalled();
    expect(screen.getByText("1:ignored")).toBeTruthy();

    onRender.mockClear();
    rerender(<StrictMode><View store={first} selector={selectRight} /></StrictMode>);
    expect(onRender.mock.calls.map(([selection]) => selection.value)).not.toContain(1);
    expect(screen.getByText("2:ignored")).toBeTruthy();

    rerender(<StrictMode><View store={second} selector={selectRight} /></StrictMode>);
    expect(screen.getByText("2:second")).toBeTruthy();
    expect(first.listenerCount()).toBe(0);
    expect(second.listenerCount()).toBe(1);

    onRender.mockClear();
    act(() => first.update({ right: 3 }));
    expect(onRender).not.toHaveBeenCalled();
    act(() => second.update({ right: 4 }));
    expect(screen.getByText("4:second")).toBeTruthy();

    unmount();
    expect(second.listenerCount()).toBe(0);
  });

  it("keeps the committed selector active while a concurrent render suspends", async () => {
    const store = createStore({ left: 1, right: 2, detail: "" });
    const committedSelector = vi.fn(selectLeft);
    const pendingSelector = vi.fn(selectRight);
    const pending = new Promise<never>(() => {});

    function View({ showRight }: { showRight: boolean }) {
      const selection = react.useExternalStore(store, showRight ? pendingSelector : committedSelector, equalValue);
      if (showRight) throw pending;
      return <p>{selection.value}</p>;
    }

    function App() {
      const [showRight, setShowRight] = useState(false);
      return (
        <Suspense fallback="Loading">
          <button onClick={() => startTransition(() => setShowRight(true))}>Switch selector</button>
          <View showRight={showRight} />
        </Suspense>
      );
    }

    render(<StrictMode><App /></StrictMode>);
    await act(async () => screen.getByRole("button").click());
    expect(pendingSelector).toHaveBeenCalled();
    expect(screen.getByText("1")).toBeTruthy();

    committedSelector.mockClear();
    pendingSelector.mockClear();
    act(() => {
      store.update({ left: 3 });
      expect(committedSelector).toHaveBeenCalled();
      expect(pendingSelector).not.toHaveBeenCalled();
    });
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("uses the new selector output when switching projections with id equality", () => {
    type Item = { id: string; left: string; right: string };
    const store = createStore({ left: 1, right: 2, detail: "" });
    const selectLeftItem = (snapshot: Snapshot): Item => ({ id: "item", left: `left-${snapshot.left}`, right: "" });
    const selectRightItem = (snapshot: Snapshot): Item => ({ id: "item", left: "", right: `right-${snapshot.right}` });
    const equalId = (a: Item, b: Item) => a.id === b.id;

    function View({ selector }: { selector: (snapshot: Snapshot) => Item }) {
      const item = react.useExternalStore(store, selector, equalId);
      return <p>{item.left || item.right}</p>;
    }

    const { rerender } = render(<View selector={selectLeftItem} />);
    expect(screen.getByText("left-1")).toBeTruthy();
    rerender(<View selector={selectRightItem} />);
    expect(screen.getByText("right-2")).toBeTruthy();
  });

  it("retains equal Vue selections and unsubscribes when the scope stops", () => {
    const store = createStore({ left: 1, right: 2, detail: "initial" });
    const selector: vue.SnapshotSelector<Snapshot, Selection> = selectLeft;
    const isEqual: vue.EqualityFn<Selection> = equalValue;
    const scope = effectScope();
    const snapshot = scope.run(() => vue.useExternalStore(store, selector, isEqual))!;
    const initial = snapshot.value;
    expect(initial).toEqual({ value: 1, detail: "initial" });
    expect(store.listenerCount()).toBe(1);

    store.update({ detail: "ignored" });
    expect(snapshot.value).toBe(initial);
    store.update({ left: 3 });
    expect(snapshot.value).toEqual({ value: 3, detail: "ignored" });

    scope.stop();
    expect(store.listenerCount()).toBe(0);
    store.update({ left: 4 });
    expect(snapshot.value.value).toBe(3);
  });

  it("suppresses equal Svelte emissions and removes the underlying subscription", () => {
    const store = createStore({ left: 1, right: 2, detail: "initial" });
    const selector: svelte.SnapshotSelector<Snapshot, Selection> = selectLeft;
    const isEqual: svelte.EqualityFn<Selection> = equalValue;
    const run = vi.fn<(selection: Selection) => void>();
    const stop = svelte.toSvelteStore(store, selector, isEqual).subscribe(run);
    expect(run).toHaveBeenCalledExactlyOnceWith({ value: 1, detail: "initial" });
    expect(store.listenerCount()).toBe(1);

    store.update({ detail: "ignored" });
    expect(run).toHaveBeenCalledTimes(1);
    store.update({ left: 3 });
    expect(run).toHaveBeenLastCalledWith({ value: 3, detail: "ignored" });

    stop();
    expect(store.listenerCount()).toBe(0);
    store.update({ left: 4 });
    expect(run).toHaveBeenCalledTimes(2);
  });
});
