import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import {
  bindShortcuts,
  CommandPriority,
  createEditorCore,
  HistoryManager,
  IndexedBinaryHeap,
  matchesShortcut,
  parseShortcut,
  PriorityCommandQueue,
  RollbackFailureError,
  StoreEmitter,
  ToolsetManager,
  type CommandExecutionEvent,
  type HistoryEvent,
  type ToolsetEvent,
} from "../src/index.js";
import { useHistory as useReactHistory } from "../src/adapters/react.js";
import { createHistoryStore } from "../src/adapters/svelte.js";
import {
  useExternalStoreWithStop,
  useHistory as useVueHistory,
} from "../src/adapters/vue.js";

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("IndexedBinaryHeap", () => {
  it("supports O(1) lookup and O(log n) keyed updates and deletes", () => {
    const heap = new IndexedBinaryHeap<string, { id: string; p: number }>((a, b) => a.p - b.p);
    heap.set("a", { id: "a", p: 30 });
    heap.set("b", { id: "b", p: 10 });
    heap.set("c", { id: "c", p: 20 });
    heap.set("d", { id: "d", p: 5 });

    expect(heap.size).toBe(4);
    expect(heap.has("c")).toBe(true);
    expect(heap.get("c")?.p).toBe(20);
    expect(heap.peek()?.id).toBe("d");

    // Promote "a" above "d" (siftUp)
    heap.set("a", { id: "a", p: 1 });
    expect(heap.peek()?.id).toBe("a");

    // Demote "a" below everyone (siftDown)
    heap.set("a", { id: "a", p: 50 });
    expect(heap.peek()?.id).toBe("d");

    // Delete middle node "c"
    expect(heap.delete("c")?.id).toBe("c");
    expect(heap.has("c")).toBe(false);
    expect(heap.delete("missing")).toBeUndefined();

    const order: string[] = [];
    while (!heap.isEmpty) order.push(heap.pop()!.id);
    expect(order).toEqual(["d", "b", "a"]);
  });

  it("maintains heap order across randomized sets, updates, and deletes", () => {
    const heap = new IndexedBinaryHeap<number, number>((a, b) => a - b);
    const ref = new Map<number, number>();
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % 1000;
    };

    for (let i = 0; i < 300; i++) {
      const k = i % 100;
      const v = rand();
      heap.set(k, v);
      ref.set(k, v);
      if (i % 5 === 0) {
        const delKey = rand() % 100;
        heap.delete(delKey);
        ref.delete(delKey);
      }
    }

    const actual: number[] = [];
    while (!heap.isEmpty) actual.push(heap.pop()!);
    const expected = [...ref.values()].sort((a, b) => a - b);
    expect(actual).toEqual(expected);
  });
});

describe("Lazy StoreEmitter", () => {
  it("defers readSnapshot until getSnapshot or flush with active listeners", async () => {
    let reads = 0;
    let count = 0;
    const store = new StoreEmitter(() => {
      reads++;
      return { count };
    }, { lazy: true });

    expect(reads).toBe(0);

    // Burst updates with zero listeners should never call readSnapshot
    count = 1;
    store.invalidate();
    count = 2;
    store.invalidate();
    count = 3;
    store.invalidate();
    await flushMicrotasks();
    expect(reads).toBe(0);

    // First getSnapshot materializes once
    expect(store.getSnapshot()).toEqual({ count: 3 });
    expect(reads).toBe(1);

    // With a listener, burst updates materialize once per flush
    const notified: number[] = [];
    const unsub = store.subscribe(() => notified.push(store.getSnapshot().count));
    count = 4;
    store.invalidate();
    count = 5;
    store.invalidate();
    expect(reads).toBe(1);
    await flushMicrotasks();
    expect(reads).toBe(2);
    expect(notified).toEqual([5]);

    // Calling getSnapshot synchronously before flush still notifies listener
    count = 6;
    store.invalidate();
    expect(store.getSnapshot().count).toBe(6);
    await flushMicrotasks();
    expect(notified).toEqual([5, 6]);

    unsub();
    store.dispose();
  });
});

describe("PriorityCommandQueue ring buffer & onEvent", () => {
  it("wraps recentEvents in FIFO order with O(1) ring buffer and streams via onEvent", async () => {
    const queue = new PriorityCommandQueue({ concurrency: 1, maxEventLog: 3 });
    const streamed: CommandExecutionEvent[] = [];
    const unsub = queue.onEvent((e) => streamed.push(e));

    const h1 = queue.enqueue({ id: "c1", execute: () => 1 });
    const h2 = queue.enqueue({ id: "c2", execute: () => 2 });
    const h3 = queue.enqueue({ id: "c3", execute: () => 3 });
    await Promise.all([h1.promise, h2.promise, h3.promise]);

    const snap = queue.getSnapshot();
    expect(snap.recentEvents).toHaveLength(3);
    expect(snap.recentEvents.map((e) => `${e.id}:${e.status}`)).toEqual([
      "c2:completed",
      "c3:running",
      "c3:completed",
    ]);
    expect(streamed.length).toBeGreaterThanOrEqual(9);
    unsub();
    queue.dispose();
  });

  it("streams onEvent even when maxEventLog is 0 and cleans coalesce map on cancel", async () => {
    const queue = new PriorityCommandQueue({ autoStart: false, maxEventLog: 0 });
    const events: string[] = [];
    queue.onEvent((e) => events.push(`${e.id}:${e.status}`));

    const h1 = queue.enqueue({ id: "same", coalesceKey: "k", execute: () => 1 });
    h1.cancel("bye");
    await expect(h1.promise).rejects.toThrow();

    // New command with same coalesceKey should NOT coalesce with already-cancelled h1
    const h2 = queue.enqueue({ id: "same", coalesceKey: "k", execute: () => 2 });
    queue.resume();
    await expect(h2.promise).resolves.toBe(2);
    expect(queue.getSnapshot().recentEvents).toEqual([]);
    expect(events).toEqual([
      "same:queued",
      "same:cancelled",
      "same:queued",
      "same:running",
      "same:completed",
    ]);
    queue.dispose();
  });
});

describe("Standalone shortcuts engine", () => {
  it("parses, matches, and binds press and hold shortcuts with blur recovery", () => {
    const parsed = parseShortcut("Ctrl + Shift + 1");
    expect(parsed).toEqual({ key: "1", ctrl: true, meta: false, alt: false, shift: true });
    expect(
      matchesShortcut(
        new KeyboardEvent("keydown", { key: "!", code: "Digit1", ctrlKey: true, shiftKey: true }),
        parsed,
      ),
    ).toBe(true);

    const log: string[] = [];
    const unbind = bindShortcuts(window, [
      { shortcut: "Ctrl+Z", onPress: () => log.push("undo") },
      {
        shortcut: "Space",
        hold: true,
        onHoldStart: () => { log.push("hold:start"); },
        onHoldEnd: () => { log.push("hold:end"); },
      },
    ]);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", cancelable: true }));
    window.dispatchEvent(new Event("blur"));
    expect(log).toEqual(["undo", "hold:start", "hold:end"]);

    unbind();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, cancelable: true }));
    expect(log).toEqual(["undo", "hold:start", "hold:end"]);
  });
});

describe("HistoryManager eviction, RollbackFailureError, and events", () => {
  it("invokes command.dispose and onEvict for depth, branch, clear, and dispose", async () => {
    const disposed: string[] = [];
    const evicted: string[] = [];
    const events: string[] = [];

    const history = new HistoryManager({
      maxDepth: 2,
      onEvict: (cmd, reason) => evicted.push(`${cmd.label}:${reason}`),
    });
    history.onEvent((e: HistoryEvent) => events.push(e.type));

    const cmd = (label: string) => ({
      label,
      execute: () => {},
      undo: () => {},
      dispose: () => { disposed.push(label); },
    });

    await history.execute(cmd("a"));
    await history.execute(cmd("b"));
    await history.execute(cmd("c")); // evicts "a" (depth)
    expect(disposed).toEqual(["a"]);
    expect(evicted).toEqual(["a:depth"]);

    await history.undo(); // "c" moves to redoStack
    await history.execute(cmd("d")); // evicts "c" (branch)
    expect(disposed).toEqual(["a", "c"]);
    expect(evicted).toEqual(["a:depth", "c:branch"]);

    await history.clear(); // evicts "b", "d" (clear)
    expect(disposed).toEqual(["a", "c", "b", "d"]);
    expect(evicted).toEqual(["a:depth", "c:branch", "b:clear", "d:clear"]);

    await history.execute(cmd("e"));
    history.dispose(); // evicts "e" (dispose)
    expect(disposed).toEqual(["a", "c", "b", "d", "e"]);
    expect(evicted).toEqual(["a:depth", "c:branch", "b:clear", "d:clear", "e:dispose"]);
    expect(events).toContain("evict");
    expect(events).toContain("clear");
    expect(events).toContain("dispose");
  });

  it("exports RollbackFailureError with code ROLLBACK_FAILURE", async () => {
    const history = new HistoryManager();
    let caught: unknown;
    try {
      await history.transaction("tx", async (tx) => {
        await tx.execute({
          label: "step1",
          execute: () => {},
          undo: () => { throw new Error("undo-fail"); },
        });
        throw new Error("tx-fail");
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RollbackFailureError);
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as RollbackFailureError).code).toBe("ROLLBACK_FAILURE");
  });
});

describe("ToolsetManager onEvent", () => {
  it("emits activate, push, pop, and dispose events", () => {
    const events: ToolsetEvent<"select" | "pan">[] = [];
    const manager = new ToolsetManager({
      initialTool: "select",
      context: undefined,
      tools: [{ id: "select" }, { id: "pan" }],
    });
    manager.onEvent((e) => events.push(e));
    manager.pushTemporary("pan");
    manager.popTemporary();
    manager.activate("pan");
    manager.dispose();

    expect(events.map((e) => e.type)).toEqual(["push", "pop", "activate", "dispose"]);
  });
});

describe("Selector-based framework adapters", () => {
  it("avoids unnecessary React re-renders when selected slice is unchanged", async () => {
    const history = new HistoryManager();
    let renders = 0;

    function UndoIndicator() {
      renders++;
      const canUndo = useReactHistory(history, (s) => s.canUndo);
      return <span data-testid="can-undo">{String(canUndo)}</span>;
    }

    render(<UndoIndicator />);
    expect(screen.getByTestId("can-undo").textContent).toBe("false");
    expect(renders).toBe(1);

    await act(async () => {
      await history.execute({ label: "step1", execute: () => {}, undo: () => {} });
      await flushMicrotasks();
    });
    expect(screen.getByTestId("can-undo").textContent).toBe("true");
    const rendersAfterFirst = renders;

    // Second execute changes undoCount (1 -> 2), NOT canUndo (still true)
    await act(async () => {
      await history.execute({ label: "step2", execute: () => {}, undo: () => {} });
      await flushMicrotasks();
    });
    expect(renders).toBe(rendersAfterFirst);
    history.dispose();
  });

  it("supports selectors in Vue and Svelte adapters", async () => {
    const history = new HistoryManager();

    // Vue with scope
    let vueCanUndo!: { readonly value: boolean };
    const scope = effectScope();
    scope.run(() => {
      vueCanUndo = useVueHistory(history, (s) => s.canUndo);
    });
    const { snapshot: vueCount, stop } = useExternalStoreWithStop(history, (s) => s.undoCount);

    // Svelte with selector
    const svelteValues: boolean[] = [];
    const svelteStore = createHistoryStore(history, (s) => s.canUndo);
    const unsubSvelte = svelteStore.subscribe((v) => svelteValues.push(v));

    expect(vueCanUndo.value).toBe(false);
    expect(vueCount.value).toBe(0);
    expect(svelteValues).toEqual([false]);

    await history.execute({ label: "1", execute: () => {}, undo: () => {} });
    await flushMicrotasks();
    expect(vueCanUndo.value).toBe(true);
    expect(vueCount.value).toBe(1);
    expect(svelteValues).toEqual([false, true]);

    // Second execute does not re-emit canUndo=true to Svelte
    await history.execute({ label: "2", execute: () => {}, undo: () => {} });
    await flushMicrotasks();
    expect(vueCount.value).toBe(2);
    expect(svelteValues).toEqual([false, true]);

    unsubSvelte();
    stop();
    scope.stop();
    history.dispose();
  });
});

describe("EditorCore facade", () => {
  it("executes queued commands and transactions and disposes all managers together", async () => {
    let value = 0;
    const core = createEditorCore({
      queue: { concurrency: 1 },
      history: { maxDepth: 10 },
      toolset: {
        initialTool: "select",
        context: undefined,
        tools: [{ id: "select" }, { id: "pen" }],
      },
    });

    await core.executeQueued(
      {
        label: "inc",
        execute: () => { value += 5; },
        undo: () => { value -= 5; },
      },
      { priority: CommandPriority.HIGH },
    ).promise;
    expect(value).toBe(5);
    expect(core.history.getSnapshot().undoCount).toBe(1);

    const txResult = await core.transactionQueued("batch", async (tx) => {
      await tx.execute({ label: "a", execute: () => { value += 1; }, undo: () => { value -= 1; } });
      await tx.execute({ label: "b", execute: () => { value += 2; }, undo: () => { value -= 2; } });
      return value;
    }).promise;
    expect(txResult).toBe(8);
    expect(core.history.getSnapshot().undoCount).toBe(2);

    core.dispose();
    expect(() => core.queue.enqueue({ execute: () => {} })).toThrow();
    await expect(core.history.undo()).rejects.toThrow();
    expect(core.toolset.activate("pen")).toBe(false);
  });
});

describe("v0.2.0 redteam regressions (V020-01 ~ V020-09)", () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
  };

  it("V020-01: dispose mid-await cleans in-flight commands without post-dispose events", async () => {
    // execute
    {
      const gate = deferred();
      const log: string[] = [];
      const history = new HistoryManager({ onEvict: (c, r) => log.push(`evict:${c.label}:${r}`) });
      history.onEvent((e) => log.push(`event:${e.type}`));
      const run = history.execute({
        label: "x",
        execute: () => gate.promise,
        undo: () => {},
        dispose: () => { log.push("dispose:x"); },
      });
      await flushMicrotasks();
      history.dispose();
      const afterDispose = log.length;
      gate.resolve();
      await run;
      expect(log.slice(afterDispose)).toEqual(["dispose:x", "evict:x:dispose"]);
      expect(log.filter((l) => l === "event:execute")).toEqual([]);
      expect(history.getSnapshot().undoCount).toBe(0);
    }
    // undo / redo
    for (const kind of ["undo", "redo"] as const) {
      const gate = deferred();
      const disposed: string[] = [];
      const evicted: string[] = [];
      const events: string[] = [];
      const history = new HistoryManager({ onEvict: (c, r) => evicted.push(`${c.label}:${r}`) });
      let block = false;
      const cmd = {
        label: "c",
        execute: () => {},
        undo: () => (block && kind === "undo" ? gate.promise : undefined),
        redo: () => (block && kind === "redo" ? gate.promise : undefined),
        dispose: () => { disposed.push("c"); },
      };
      await history.execute(cmd);
      if (kind === "redo") await history.undo();
      history.onEvent((e) => events.push(e.type));
      block = true;
      const run = history[kind]();
      await flushMicrotasks();
      history.dispose();
      gate.resolve();
      await run;
      expect(disposed).toEqual(["c"]);
      expect(evicted).toEqual(["c:dispose"]);
      expect(events).not.toContain(kind);
      expect(history.getSnapshot().undoCount).toBe(0);
      expect(history.getSnapshot().redoCount).toBe(0);
    }
    // transaction
    {
      const gate = deferred();
      const disposed: string[] = [];
      const evicted: string[] = [];
      const events: string[] = [];
      const history = new HistoryManager({ onEvict: (c, r) => evicted.push(`${c.label}:${r}`) });
      history.onEvent((e) => events.push(e.type));
      const run = history.transaction("tx", async (tx) => {
        await tx.execute({
          label: "t1",
          execute: () => {},
          undo: () => {},
          dispose: () => { disposed.push("t1"); },
        });
        await tx.execute({ label: "t2", execute: () => gate.promise, undo: () => {} });
      });
      const settled = run.then(() => "ok", () => "rejected");
      await flushMicrotasks();
      await flushMicrotasks();
      history.dispose();
      gate.resolve();
      expect(await settled).toBe("rejected");
      expect(events).not.toContain("transaction:commit");
      expect(history.getSnapshot().undoCount).toBe(0);
      expect(history.getSnapshot().redoCount).toBe(0);
    }
  });

  it("V020-02: re-entrant clear during coalesce does not double count or record queued", async () => {
    const queue = new PriorityCommandQueue({ autoStart: false });
    const events: string[] = [];
    let cleared = false;
    queue.onEvent((e) => {
      events.push(`${e.id}:${e.status}`);
      if (e.status === "coalesced" && !cleared) {
        cleared = true;
        queue.clear();
      }
    });
    const first = queue.enqueue({ id: "a", coalesceKey: "k", execute: () => 1 });
    const second = queue.enqueue({ id: "b", coalesceKey: "k", execute: () => 2 });
    await expect(first.promise).rejects.toThrow();
    await expect(second.promise).rejects.toThrow();
    expect(events).not.toContain("b:queued");
    expect(events.filter((e) => e === "b:cancelled")).toHaveLength(1);
    expect(queue.getSnapshot().cancelledCount).toBe(1);
    expect(queue.getSnapshot().pendingCount).toBe(0);
    queue.dispose();
  });

  it("V020-03: a new selector reference invalidates the React snapshot cache", () => {
    const history = new HistoryManager();
    function Probe({ offset }: { offset: number }) {
      const value = useReactHistory(history, (s) => s.undoCount + offset);
      return <span data-testid="sel">{value}</span>;
    }
    const { rerender } = render(<Probe offset={0} />);
    expect(screen.getByTestId("sel").textContent).toBe("0");
    rerender(<Probe offset={10} />);
    expect(screen.getByTestId("sel").textContent).toBe("10");
    history.dispose();
  });

  it("V020-04: materialize restores dirty when readSnapshot throws", () => {
    let fail = true;
    const store = new StoreEmitter(() => {
      if (fail) throw new Error("boom");
      return { value: 1 };
    }, { lazy: true });
    expect(() => store.getSnapshot()).toThrow("boom");
    fail = false;
    expect(store.getSnapshot()).toEqual({ value: 1 });
  });

  it("V020-05: subscribe syncs lastNotified so unchanged snapshots do not notify", async () => {
    const stable = { value: 1 };
    const store = new StoreEmitter(() => stable, { lazy: true });
    store.getSnapshot();
    const listener = vi.fn();
    store.subscribe(listener);
    store.invalidate();
    await flushMicrotasks();
    expect(listener).not.toHaveBeenCalled();
  });

  it("V020-06: dispose flushes the final empty snapshot to subscribers before teardown", async () => {
    const history = new HistoryManager();
    await history.execute({ label: "a", execute: () => {}, undo: () => {} });
    const seen: number[] = [];
    history.subscribe(() => seen.push(history.getSnapshot().undoCount));
    history.getSnapshot();
    history.dispose();
    expect(seen.at(-1)).toBe(0);
    expect(history.getSnapshot().undoCount).toBe(0);
  });

  it("V020-07: getSnapshot inside onEvent sees fresh state (queue and history)", async () => {
    const queue = new PriorityCommandQueue({ autoStart: false });
    const pending: number[] = [];
    const running: number[] = [];
    queue.onEvent((e) => {
      const snap = queue.getSnapshot();
      if (e.status === "queued") pending.push(snap.pendingCount);
      if (e.status === "running") running.push(snap.runningCount);
    });
    const handle = queue.enqueue({ id: "q1", execute: () => 1 });
    expect(pending).toEqual([1]);
    queue.resume();
    await handle.promise;
    expect(running).toEqual([1]);
    queue.dispose();

    const history = new HistoryManager();
    const counts: number[] = [];
    history.onEvent((e) => {
      if (e.type === "execute") counts.push(history.getSnapshot().undoCount);
      if (e.type === "undo") counts.push(history.getSnapshot().redoCount);
    });
    history.getSnapshot();
    await history.execute({ label: "a", execute: () => {}, undo: () => {} });
    await history.undo();
    expect(counts).toEqual([1, 1]);
    history.dispose();
  });

  it("V020-08: toolset events see fresh snapshots consistently", () => {
    const manager = new ToolsetManager({
      initialTool: "select",
      context: undefined,
      tools: [{ id: "select" }, { id: "pan" }],
    });
    const seen: string[] = [];
    manager.onEvent((e) => {
      if (e.type === "dispose") return;
      seen.push(`${e.type}:${manager.getSnapshot().activeTool}`);
    });
    manager.getSnapshot();
    manager.pushTemporary("pan");
    manager.popTemporary();
    manager.activate("pan");
    expect(seen).toEqual(["push:pan", "pop:select", "activate:pan"]);
    manager.dispose();
  });

  it("V020-09: maxDepth 0 emits execute / transaction:commit before the overflow eviction", async () => {
    const log: string[] = [];
    const history = new HistoryManager({
      maxDepth: 0,
      onEvict: (c, r) => log.push(`evict:${c.label}:${r}`),
    });
    history.onEvent((e) => {
      if (e.type === "execute" || e.type === "transaction:commit") log.push(`event:${e.type}`);
    });
    await history.execute({ label: "a", execute: () => {}, undo: () => {} });
    await history.transaction("tx", async (tx) => {
      await tx.execute({ label: "b", execute: () => {}, undo: () => {} });
    });
    expect(log).toEqual([
      "event:execute", "evict:a:depth",
      "event:transaction:commit", "evict:tx:depth",
    ]);
    history.dispose();
  });
});

describe("v0.2.0 redteam re-audit regressions (NEW-1..NEW-9)", () => {
  const noop = { execute: () => {}, undo: () => {} };

  it("NEW-1: dispose during mergeWith() leaves stacks untouched and emits nothing", async () => {
    const history = new HistoryManager();
    const evicted: string[] = [];
    const events: string[] = [];
    const h2 = new HistoryManager({ onEvict: (c, r) => evicted.push(`${c.label}:${r}`) });
    h2.onEvent((e) => events.push(e.type));
    const merged = { label: "merged", ...noop };
    await h2.execute({
      label: "a", mergeKey: "k", ...noop,
      mergeWith: () => { h2.dispose(); return merged; },
    });
    await h2.execute({ label: "b", mergeKey: "k", ...noop }).catch(() => {});
    expect(events).toEqual(["execute", "evict", "dispose"].filter((t) => events.includes(t)));
    expect(events.filter((t) => t === "execute")).toHaveLength(1);
    expect(evicted.filter((e) => e === "merged:dispose")).toHaveLength(1);
    expect(evicted.filter((e) => e === "a:dispose")).toHaveLength(1);
    expect(h2.getSnapshot().undoCount).toBe(0);
    history.dispose();
  });

  it("NEW-1: mergeWith returning previous is not double-disposed", async () => {
    const evicted: string[] = [];
    const h = new HistoryManager({ onEvict: (c, r) => evicted.push(`${c.label}:${r}`) });
    const a = { label: "a", mergeKey: "k", ...noop, mergeWith: () => { h.dispose(); return a; } };
    await h.execute(a);
    await h.execute({ label: "b", mergeKey: "k", ...noop });
    expect(evicted).toEqual(["a:dispose"]);
  });

  it("NEW-2: queue snapshot is never stale after completion, failure, cancel", async () => {
    for (const batchNotifications of [true, false]) {
      const q = new PriorityCommandQueue({ batchNotifications });
      const ok = q.enqueue({ label: "ok", execute: async () => 1 });
      await ok.promise;
      expect(q.getSnapshot().runningCount).toBe(0);
      expect(q.getSnapshot().isIdle).toBe(true);
      const bad = q.enqueue({ label: "bad", execute: async () => { throw new Error("x"); } });
      await bad.promise.catch(() => {});
      expect(q.getSnapshot().runningCount).toBe(0);
      expect(q.getSnapshot().isIdle).toBe(true);
      const c = q.enqueue({ label: "c", execute: (signal: AbortSignal) => new Promise<void>((_, rej) => signal.addEventListener("abort", () => rej(new Error("a")))) });
      await flushMicrotasks();
      c.cancel();
      await c.promise.catch(() => {});
      await flushMicrotasks();
      expect(q.getSnapshot().runningCount).toBe(0);
      expect(q.getSnapshot().isIdle).toBe(true);
      q.dispose();
    }
  });

  it("NEW-3: dispose() from a maxDepth 0 execute listener evicts pending command as dispose once", async () => {
    const evicted: string[] = [];
    const h = new HistoryManager({ maxDepth: 0, onEvict: (c, r) => evicted.push(`${c.label}:${r}`) });
    const order: string[] = [];
    h.onEvent((e) => {
      order.push(e.type);
      if (e.type === "execute") h.dispose();
    });
    await h.execute({ label: "a", ...noop });
    expect(evicted).toEqual(["a:dispose"]);
    expect(order.indexOf("evict")).toBeLessThan(order.indexOf("dispose"));
  });

  it("NEW-4: transaction handles non-Error and same-message throws", async () => {
    for (const thrown of [null, undefined, 42, new Error("The history manager is disposed.")]) {
      const h = new HistoryManager();
      const events: string[] = [];
      h.onEvent((e) => events.push(e.type));
      await expect(h.transaction("t", () => { throw thrown; })).rejects.toBe(thrown);
      expect(events).toContain("transaction:rollback");
      h.dispose();
    }
  });

  it("NEW-5: new subscriber does not swallow a pending notification", async () => {
    const store = new StoreEmitter(() => ({ n: counter }), { lazy: true });
    let counter = 0;
    const first = vi.fn();
    store.getSnapshot();
    store.subscribe(first);
    counter = 1;
    store.invalidate();
    store.subscribe(() => {});
    await flushMicrotasks();
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("NEW-6: toolset subscribers observe empty availableTools on dispose", async () => {
    const m = new ToolsetManager({ initialTool: "select", context: undefined, tools: [{ id: "select" }, { id: "pan" }] });
    expect(m.getSnapshot().availableTools.length).toBeGreaterThan(0);
    let seenInEvent: readonly string[] | undefined;
    m.onEvent((e) => { if (e.type === "dispose") seenInEvent = m.getSnapshot().availableTools; });
    const listener = vi.fn(() => { seenInEvent ??= undefined; });
    m.subscribe(listener);
    m.dispose();
    expect(seenInEvent).toEqual([]);
    expect(listener).toHaveBeenCalled();
    expect(m.getSnapshot().availableTools).toEqual([]);
  });

  it("NEW-7: useExternalStore selector JSDoc sits on the exported overload", async () => {
    const fsModule = "node:fs";
    const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync(u: string, e: string): string };
    const src = readFileSync("src/adapters/react.ts", "utf8");
    const doc = src.indexOf("Selector stability");
    expect(doc).toBeGreaterThan(-1);
    expect(doc).toBeLessThan(src.indexOf("export function useExternalStore"));
    expect(src).toContain("[store]);");
    expect(src).not.toContain("[store, selectorRef]");
  });

  it("NEW-8: unbatched queue notifies once on running, snapshot sees count and event", async () => {
    const q = new PriorityCommandQueue({ batchNotifications: false });
    let inEvent: { running: number; hasRunning: boolean } | undefined;
    q.onEvent((e) => {
      if (e.status === "running") {
        const s = q.getSnapshot();
        inEvent = { running: s.runningCount, hasRunning: s.recentEvents.some((x) => x.status === "running") };
      }
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    q.enqueue({ label: "t", execute: () => gate });
    await flushMicrotasks();
    const calls: number[] = [];
    // Notifications from this point (start already happened) must not include duplicates.
    q.subscribe(() => calls.push(q.getSnapshot().runningCount));
    expect(inEvent).toEqual({ running: 1, hasRunning: true });
    release();
    await flushMicrotasks();
    await q.drain?.();
    q.dispose();

    const q2 = new PriorityCommandQueue({ batchNotifications: false, autoStart: false });
    let release2!: () => void;
    q2.enqueue({ label: "x", execute: () => new Promise<void>((r) => { release2 = r; }) });
    const n = vi.fn();
    q2.subscribe(n);
    q2.resume();
    const afterResume = n.mock.calls.length;
    await flushMicrotasks();
    // Exactly one notification for the 'running' transition.
    expect(n.mock.calls.length - afterResume).toBe(1);
    release2();
    await flushMicrotasks();
    q2.dispose();
  });

  it("NEW-9: queued tx.execute does not run post-dispose and c1.undo is skipped", async () => {
    const h = new HistoryManager();
    const calls: string[] = [];
    const c1 = { label: "c1", execute: () => { calls.push("c1.exec"); }, undo: () => { calls.push("c1.undo"); } };
    const c2 = { label: "c2", execute: () => { calls.push("c2.exec"); }, undo: () => { calls.push("c2.undo"); } };
    const p = h.transaction("t", async (tx) => {
      const a = tx.execute(c1);
      a.then(() => h.dispose());
      const b = tx.execute(c2);
      await a;
      await b;
    });
    await expect(p).rejects.toBeDefined();
    expect(calls).toEqual(["c1.exec"]);
  });
});

describe("R1 red-team regressions (RT-01, RT-02, TST-01)", () => {
  const noop = { execute: () => {}, undo: () => {} };

  it("RT-01: batchNotifications: false emits single notification per transition with fresh recentEvents", async () => {
    const q = new PriorityCommandQueue({ batchNotifications: false, autoStart: false });
    const snapshots: { pending: number; running: number; completed: number; failed: number; cancelled: number; lastStatus?: string }[] = [];
    q.subscribe(() => {
      const s = q.getSnapshot();
      snapshots.push({
        pending: s.pendingCount,
        running: s.runningCount,
        completed: s.completedCount,
        failed: s.failedCount,
        cancelled: s.cancelledCount,
        lastStatus: s.recentEvents.at(-1)?.status,
      });
    });

    const h1 = q.enqueue({ id: "c1", coalesceKey: "k", execute: async () => 1 });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ pending: 1, lastStatus: "queued" });

    // Coalesce emits coalesced then queued, each with recentEvents populated
    const h2 = q.enqueue({ id: "c2", coalesceKey: "k", execute: async () => 2 });
    await expect(h1.promise).rejects.toThrow();
    expect(snapshots.slice(1).map((s) => s.lastStatus)).toEqual(["coalesced", "queued"]);

    const countBeforeResume = snapshots.length;
    q.resume();
    await h2.promise;
    // resume (queued) -> running -> completed (NO duplicate running=0 extra notification)
    const afterResume = snapshots.slice(countBeforeResume);
    expect(afterResume.map((s) => s.lastStatus)).toEqual(["queued", "running", "completed"]);
    expect(afterResume.at(-1)).toMatchObject({ running: 0, completed: 1, lastStatus: "completed" });

    // Failed command: single notification with failedCount=1, runningCount=0, lastStatus="failed"
    const countBeforeFail = snapshots.length;
    const hFail = q.enqueue({ id: "f1", execute: async () => { throw new Error("boom"); } });
    await expect(hFail.promise).rejects.toThrow("boom");
    const afterFail = snapshots.slice(countBeforeFail);
    expect(afterFail.at(-1)).toMatchObject({ running: 0, failed: 1, lastStatus: "failed" });
    expect(afterFail.filter((s) => s.lastStatus === "failed")).toHaveLength(1);

    // Cancelled pending command: single notification with cancelledCount=1, pendingCount=0, lastStatus="cancelled"
    q.pause();
    const hCancel = q.enqueue({ id: "x1", execute: async () => 3 });
    const countBeforeCancel = snapshots.length;
    hCancel.cancel("stop");
    await expect(hCancel.promise).rejects.toThrow();
    const afterCancel = snapshots.slice(countBeforeCancel);
    expect(afterCancel).toHaveLength(1);
    expect(afterCancel[0]).toMatchObject({ pending: 0, cancelled: 1, lastStatus: "cancelled" });

    q.dispose();
  });

  it("RT-02: branch eviction disposing manager cleans remaining redo entries as dispose once without post-dispose events", async () => {
    // Multiple redo entries: first branch eviction triggers dispose()
    {
      const evicted: string[] = [];
      const events: string[] = [];
      const h = new HistoryManager({
        maxDepth: 3,
        onEvict: (c, r) => {
          evicted.push(`${c.label}:${r}`);
          if (r === "branch") h.dispose();
        },
      });
      h.onEvent((e) => {
        events.push(e.type === "evict" ? `evict:${e.meta.label}:${e.reason}` : e.type);
      });
      await h.execute({ label: "a", ...noop });
      await h.execute({ label: "b", ...noop });
      await h.undo(); // undo: [a], redo: [b]
      await h.undo(); // undo: [], redo: [b, a]
      await h.execute({ label: "c", ...noop }); // discards redo [b, a]; "b:branch" triggers dispose()

      // "c" was on undoStack when dispose() ran -> c:dispose
      // "a" was still in discardedRedo after dispose() -> a:dispose (not a:branch, no post-dispose event)
      expect(evicted).toContain("b:branch");
      expect(evicted.filter((e) => e === "c:dispose")).toHaveLength(1);
      expect(evicted.filter((e) => e === "a:dispose")).toHaveLength(1);
      expect(evicted).not.toContain("a:branch");
      const disposeIdx = events.indexOf("dispose");
      expect(disposeIdx).toBeGreaterThan(-1);
      expect(events.slice(disposeIdx + 1)).toEqual([]);
      expect(h.getSnapshot().undoCount).toBe(0);
      expect(h.getSnapshot().redoCount).toBe(0);
    }

    // maxDepth 0 with normal execute emits execute then depth eviction
    {
      const evicted: string[] = [];
      const h = new HistoryManager({
        maxDepth: 0,
        onEvict: (c, r) => evicted.push(`${c.label}:${r}`),
      });
      await h.execute({ label: "a", ...noop });
      h.dispose();
      expect(evicted).toEqual(["a:depth"]);
    }
  });

  it("TST-01: IndexedBinaryHeap clear() and toArray()", () => {
    const heap = new IndexedBinaryHeap<string, number>((a, b) => a - b);
    heap.set("a", 3);
    heap.set("b", 1);
    heap.set("c", 2);
    expect(heap.toArray().sort((a, b) => a - b)).toEqual([1, 2, 3]);
    heap.clear();
    expect(heap.size).toBe(0);
    expect(heap.isEmpty).toBe(true);
    expect(heap.peek()).toBeUndefined();
    expect(heap.has("a")).toBe(false);
    expect(heap.toArray()).toEqual([]);
  });

  it("TST-01: EditorCore accepts existing instances and aggregates dispose errors", () => {
    const err1 = new Error("toolset-dispose-fail");
    const err2 = new Error("queue-dispose-fail");

    const customQueue = new PriorityCommandQueue();
    const customHistory = new HistoryManager();
    const customToolset = new ToolsetManager({
      initialTool: "select",
      context: undefined,
      tools: [{ id: "select" }],
    });

    const core = createEditorCore({
      queue: customQueue,
      history: customHistory,
      toolset: customToolset,
    });
    expect(core.queue).toBe(customQueue);
    expect(core.history).toBe(customHistory);
    expect(core.toolset).toBe(customToolset);

    // Single error is rethrown as-is
    const origToolsetDispose = customToolset.dispose.bind(customToolset);
    customToolset.dispose = () => {
      origToolsetDispose();
      throw err1;
    };
    expect(() => core.dispose()).toThrow(err1);

    // Multiple errors are aggregated into AggregateError
    const q2 = new PriorityCommandQueue();
    const h2 = new HistoryManager();
    const t2 = new ToolsetManager({
      initialTool: "select",
      context: undefined,
      tools: [{ id: "select" }],
    });
    const origQ2Dispose = q2.dispose.bind(q2);
    const origT2Dispose = t2.dispose.bind(t2);
    t2.dispose = () => { origT2Dispose(); throw err1; };
    q2.dispose = () => { origQ2Dispose(); throw err2; };
    const core2 = createEditorCore({ queue: q2, history: h2, toolset: t2 });

    let caught: unknown;
    try {
      core2.dispose();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toEqual([err1, err2]);
    // Idempotent after disposal
    expect(() => core2.dispose()).not.toThrow();
  });

  it("TST-01: React adapter honors custom isEqual and handles store swaps", async () => {
    const h1 = new HistoryManager();
    const h2 = new HistoryManager();
    let renders = 0;

    function Probe({ store }: { store: HistoryManager }) {
      renders++;
      const state = useReactHistory(
        store,
        (s) => ({ undoCount: s.undoCount, parity: s.undoCount % 2 }),
        (a, b) => a.parity === b.parity,
      );
      return <span data-testid="val">{state.undoCount}:{state.parity}</span>;
    }

    const { rerender } = render(<Probe store={h1} />);
    expect(screen.getByTestId("val").textContent).toBe("0:0");
    const r0 = renders;

    // 0 -> 1 changes parity (re-renders)
    await act(async () => {
      await h1.execute({ label: "1", ...noop });
      await flushMicrotasks();
    });
    expect(screen.getByTestId("val").textContent).toBe("1:1");
    expect(renders).toBeGreaterThan(r0);
    const r1 = renders;

    // 1 -> 2 changes parity (re-renders)
    await act(async () => {
      await h1.execute({ label: "2", ...noop });
      await flushMicrotasks();
    });
    expect(screen.getByTestId("val").textContent).toBe("2:0");
    expect(renders).toBeGreaterThan(r1);

    // Swap store to h2 (undoCount=0, parity=0 -> still renders because store prop changed)
    rerender(<Probe store={h2} />);
    await act(async () => {
      await h2.execute({ label: "h2-1", ...noop });
      await flushMicrotasks();
    });
    expect(screen.getByTestId("val").textContent).toBe("1:1");

    h1.dispose();
    h2.dispose();
  });

  it("TST-01: isolates errors thrown by onEvent, onEvict, and command.dispose", async () => {
    const reported: unknown[] = [];
    const origReportError = (globalThis as { reportError?: (e: unknown) => void }).reportError;
    (globalThis as { reportError?: (e: unknown) => void }).reportError = (e: unknown) => reported.push(e);

    try {
      const q = new PriorityCommandQueue();
      const qSeen: string[] = [];
      q.onEvent(() => { throw new Error("q-listener-boom"); });
      q.onEvent((e) => qSeen.push(e.status));
      await q.enqueue({ id: "q1", execute: () => 42 }).promise;
      expect(qSeen).toContain("completed");
      q.dispose();

      const h = new HistoryManager({
        maxDepth: 1,
        onEvict: () => { throw new Error("onEvict-boom"); },
      });
      const hSeen: string[] = [];
      h.onEvent(() => { throw new Error("h-listener-boom"); });
      h.onEvent((e) => hSeen.push(e.type));
      await h.execute({
        label: "a",
        execute: () => {},
        undo: () => {},
        dispose: () => { throw new Error("cmd-dispose-boom"); },
      });
      await h.execute({ label: "b", ...noop });
      expect(hSeen).toContain("evict");
      h.dispose();

      const t = new ToolsetManager({
        initialTool: "select",
        context: undefined,
        tools: [{ id: "select" }, { id: "pan" }],
      });
      const tSeen: string[] = [];
      t.onEvent(() => { throw new Error("t-listener-boom"); });
      t.onEvent((e) => tSeen.push(e.type));
      t.activate("pan");
      expect(tSeen).toEqual(["activate"]);
      t.dispose();

      expect(reported.length).toBeGreaterThanOrEqual(4);
    } finally {
      (globalThis as { reportError?: (e: unknown) => void }).reportError = origReportError;
    }
  });
});
