import { describe, expect, it, vi } from "vitest";
import {
  CommandCancelledError,
  CommandCoalescedError,
  CommandPriority,
  PriorityCommandQueue,
} from "../src/queue/command-queue";
import { DISPOSE_SYMBOL } from "../src/core/store";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("PriorityCommandQueue", () => {
  it("runs by priority with FIFO tie-breaking", async () => {
    const queue = new PriorityCommandQueue();
    const order: string[] = [];
    const add = (name: string, priority: number) =>
      queue.enqueue({ priority, execute: () => { order.push(name); } });
    add("low", CommandPriority.LOW);
    add("normal-1", CommandPriority.NORMAL);
    add("critical", CommandPriority.CRITICAL);
    add("normal-2", CommandPriority.NORMAL);
    await queue.drain();
    expect(order).toEqual(["critical", "normal-1", "normal-2", "low"]);
  });

  it("resolves sync and async results and rejects failures", async () => {
    const queue = new PriorityCommandQueue();
    const sync = queue.enqueue({ execute: () => 1 });
    const async = queue.enqueue({ execute: async () => 2 });
    const failing = queue.enqueue({ execute: () => { throw new Error("boom"); } });
    const rejected = expect(failing.promise).rejects.toThrow("boom");
    await expect(sync.promise).resolves.toBe(1);
    await expect(async.promise).resolves.toBe(2);
    await rejected;
    await queue.drain();
    expect(queue.getSnapshot()).toMatchObject({ completedCount: 2, failedCount: 1 });
  });

  it("respects the concurrency limit", async () => {
    const queue = new PriorityCommandQueue({ concurrency: 2 });
    let active = 0;
    let peak = 0;
    for (let i = 0; i < 5; i++) {
      queue.enqueue({
        execute: async () => {
          peak = Math.max(peak, ++active);
          await new Promise((done) => setTimeout(done, 1));
          active--;
        },
      });
    }
    await queue.drain();
    expect(peak).toBe(2);
  });

  it("cancels before start through AbortSignal", async () => {
    const queue = new PriorityCommandQueue();
    const execute = vi.fn();
    const aborted = new AbortController();
    aborted.abort();
    const later = new AbortController();
    const first = queue.enqueue({ signal: aborted.signal, execute });
    const second = queue.enqueue({ signal: later.signal, execute });
    const rejections = [first, second].map((handle) =>
      expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError));
    later.abort();
    await Promise.all(rejections);
    await queue.drain();
    expect(execute).not.toHaveBeenCalled();
    expect(queue.getSnapshot().cancelledCount).toBe(2);
  });

  it("cancels while running", async () => {
    const queue = new PriorityCommandQueue();
    const gate = deferred();
    const started = deferred();
    let signal!: AbortSignal;
    const handle = queue.enqueue({
      execute: async (s) => {
        signal = s;
        started.resolve();
        await gate.promise;
      },
    });
    await started.promise;
    const rejected = expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    handle.cancel("stop");
    await rejected;
    expect(signal.aborted).toBe(true);
    gate.resolve();
    await queue.drain();
    expect(queue.getSnapshot()).toMatchObject({ completedCount: 0, cancelledCount: 1 });
  });

  it("supersedes pending commands sharing a coalesceKey", async () => {
    const queue = new PriorityCommandQueue({ autoStart: false });
    const order: string[] = [];
    const old = queue.enqueue({ coalesceKey: "k", execute: () => { order.push("old"); } });
    const rejected = expect(old.promise).rejects.toBeInstanceOf(CommandCoalescedError);
    queue.enqueue({ execute: () => { order.push("other"); } });
    queue.enqueue({ coalesceKey: "k", execute: () => { order.push("new"); } });
    await rejected;
    queue.resume();
    await queue.drain();
    expect(order).toEqual(["new", "other"]);
  });

  it("pauses, resumes, clears and drains", async () => {
    const queue = new PriorityCommandQueue();
    const execute = vi.fn();
    queue.pause();
    const cleared = queue.enqueue({ execute });
    const rejected = expect(cleared.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
    queue.clear();
    await rejected;
    await queue.drain();
    queue.enqueue({ execute });
    queue.resume();
    await queue.drain();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("batches notifications per microtask", async () => {
    const queue = new PriorityCommandQueue({ autoStart: false });
    const listener = vi.fn();
    queue.subscribe(listener);
    for (let i = 0; i < 3; i++) queue.enqueue({ execute: () => {} });
    expect(listener).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().pendingCount).toBe(3);
  });

  it("disposes through Symbol.dispose", async () => {
    const queue = new PriorityCommandQueue({ autoStart: false });
    const handle = queue.enqueue({ execute: () => {} });
    const rejected = expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    queue[DISPOSE_SYMBOL]();
    await rejected;
    expect(() => queue.enqueue({ execute: () => {} })).toThrow("disposed");
  });

  it("keeps running entries visible while pending clear events are emitted during dispose", async () => {
    const runningGate = deferred();
    const started = deferred();
    const activeQueue = new PriorityCommandQueue();
    const active = activeQueue.enqueue({ execute: async (signal) => { started.resolve(); await runningGate.promise; expect(signal.aborted).toBe(true); } });
    await started.promise;
    const observed: number[] = [];
    const pending = activeQueue.enqueue({ execute: () => {} });
    activeQueue.onEvent((event) => {
      if (event.status === "cancelled" && event.id === pending.id) {
        observed.push(activeQueue.getSnapshot().runningCount);
      }
    });
    const pendingRejection = expect(pending.promise).rejects.toBeInstanceOf(CommandCancelledError);
    const activeRejection = expect(active.promise).rejects.toBeInstanceOf(CommandCancelledError);
    activeQueue.dispose();
    expect(observed).toEqual([1]);
    await pendingRejection;
    await activeRejection;
    runningGate.resolve();
    await Promise.resolve();
  });
});
