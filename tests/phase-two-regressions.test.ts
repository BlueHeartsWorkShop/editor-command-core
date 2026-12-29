import { describe, expect, it, vi } from "vitest";
import {
  CommandCancelledError,
  createEditorCore,
  HistoryManager,
  PriorityCommandQueue,
} from "../src/index.js";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("Phase 2 snapshot caching", () => {
  it("reuses both nonempty history arrays when only isBusy changes", async () => {
    const history = new HistoryManager();
    await history.execute({ label: "first", execute() {}, undo() {} });
    await history.execute({ label: "second", execute() {}, undo() {} });
    await history.undo();
    const before = history.getSnapshot();
    expect(before.undoStack.map(({ label }) => label)).toEqual(["first"]);
    expect(before.redoStack.map(({ label }) => label)).toEqual(["second"]);
    expect(Object.isFrozen(before.undoStack)).toBe(true);
    expect(Object.isFrozen(before.redoStack)).toBe(true);
    expect(before.isBusy).toBe(false);

    const editing = history.redo();
    const busy = history.getSnapshot();
    expect(busy.isBusy).toBe(true);
    expect(busy.undoStack).toBe(before.undoStack);
    expect(busy.redoStack).toBe(before.redoStack);

    await editing;
    const after = history.getSnapshot();
    expect(after.isBusy).toBe(false);
    expect(after.undoStack).not.toBe(before.undoStack);
    expect(after.undoStack.map(({ label }) => label)).toEqual(["first", "second"]);
    expect(after.redoStack).not.toBe(before.redoStack);
    expect(after.redoStack).toEqual([]);
  });

  it("reuses recentEvents across scalar changes and refreshes it when the ring wraps", async () => {
    const queue = new PriorityCommandQueue({ maxEventLog: 2, autoStart: false });
    const handle = queue.enqueue({ execute() {} });
    const paused = queue.getSnapshot();
    expect(Object.isFrozen(paused.recentEvents)).toBe(true);
    expect(paused.recentEvents.map(({ status }) => status)).toEqual(["queued"]);

    queue.resume();
    const resumed = queue.getSnapshot();
    expect(resumed.isPaused).toBe(false);
    expect(resumed.recentEvents).toBe(paused.recentEvents);

    await handle.promise;
    const finished = queue.getSnapshot();
    expect(finished.recentEvents).not.toBe(resumed.recentEvents);
    expect(finished.recentEvents.map(({ status }) => status)).toEqual(["running", "completed"]);
    expect(resumed.recentEvents.map(({ status }) => status)).toEqual(["queued"]);
  });
});

describe("Phase 2 queue drain", () => {
  it.each(["cancel", "dispose"] as const)("waits for cancelled work after %s when requested", async (action) => {
    const queue = new PriorityCommandQueue();
    const started = gate();
    const windingDown = gate();
    const finished = vi.fn();
    const handle = queue.enqueue({
      async execute() {
        started.release();
        await windingDown.promise;
        throw new Error("Cancelled work failed during cleanup.");
      },
    });
    await started.promise;

    const strictDrain = queue.drain({ includeCancelled: true }).then(finished);
    if (action === "dispose") queue.dispose();
    else handle.cancel();
    await expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await queue.drain();
    const lateFinished = vi.fn();
    const lateDrain = queue.drain({ includeCancelled: true }).then(lateFinished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    expect(lateFinished).not.toHaveBeenCalled();

    const cancelled = queue.getSnapshot();
    if (action === "cancel") expect(cancelled.runningCount).toBe(1);
    windingDown.release();
    await Promise.all([strictDrain, lateDrain]);
    expect(finished).toHaveBeenCalledOnce();
    expect(lateFinished).toHaveBeenCalledOnce();
    const settled = queue.getSnapshot();
    expect(settled).toMatchObject({ runningCount: 0, failedCount: 0, isIdle: true });
    expect(settled.recentEvents).toBe(cancelled.recentEvents);
  });
});

describe("Phase 2 error handlers", () => {
  it("reports queue listener errors and keeps notifying subsequent listeners", async () => {
    const failure = new Error("queue listener");
    const onError = vi.fn();
    const queue = new PriorityCommandQueue({ maxEventLog: 0, onError });
    queue.onEvent((event) => { if (event.status === "running") throw failure; });
    const listener = vi.fn();
    queue.onEvent(listener);

    const handle = queue.enqueue({ execute: () => 42 });
    await expect(handle.promise).resolves.toBe(42);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(listener.mock.calls.map(([event]) => event.status)).toEqual(["queued", "running", "completed"]);
    expect(queue.getSnapshot().recentEvents).toEqual([]);
  });

  it("reports history listener, disposal, and eviction callback errors", async () => {
    const listenerError = new Error("history listener");
    const disposeError = new Error("command disposal");
    const evictionError = new Error("history eviction");
    const onError = vi.fn();
    const history = new HistoryManager({
      maxDepth: 0,
      onError,
      onEvict() { throw evictionError; },
    });
    history.onEvent((event) => { if (event.type === "execute") throw listenerError; });
    const listener = vi.fn();
    history.onEvent(listener);

    await history.execute({
      label: "edit",
      execute() {},
      undo() {},
      dispose() { throw disposeError; },
    });
    expect(onError.mock.calls).toEqual([[listenerError], [disposeError], [evictionError]]);
    expect(listener.mock.calls.map(([event]) => event.type)).toEqual(["execute", "evict"]);
  });

  it.each(["queue", "history"] as const)("inherits the core handler and respects the %s override", async (override) => {
    const onError = vi.fn();
    const componentError = vi.fn();
    const core = createEditorCore({ onError, [override]: { onError: componentError } });
    const queueError = new Error("queue");
    const historyError = new Error("history");
    core.queue.onEvent((event) => { if (event.status === "completed") throw queueError; });
    core.history.onEvent((event) => { if (event.type === "execute") throw historyError; });

    await core.executeQueued({ label: "edit", execute() {}, undo() {} }).promise;
    expect(componentError).toHaveBeenCalledExactlyOnceWith(override === "queue" ? queueError : historyError);
    expect(onError).toHaveBeenCalledExactlyOnceWith(override === "queue" ? historyError : queueError);
    core.dispose();
  });
});
