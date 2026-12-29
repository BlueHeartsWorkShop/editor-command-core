import { describe, expect, it, vi } from "vitest";
import {
  CommandCancelledError,
  EditorCore,
  HistoryManager,
  ToolsetManager,
  createEditorCore,
} from "../src/index.js";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("queued history cancellation", () => {
  it("skips a cancelled command waiting behind an active history operation", async () => {
    const core = new EditorCore();
    const pending = gate();
    const queued = gate();
    const active = core.history.execute({ label: "active", execute: () => pending.promise, undo() {} });
    const execute = vi.spyOn(core.history, "execute");
    const command = { label: "queued", execute: vi.fn(), undo: vi.fn() };
    core.queue.onEvent((event) => { if (event.status === "running") queued.release(); });
    const handle = core.executeQueued(command);

    await queued.promise;
    expect(execute).toHaveBeenCalledWith(command, { signal: expect.any(AbortSignal) });
    handle.cancel();
    await expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    pending.release();
    await active;
    await core.history.transaction("wait for history", () => {});
    expect(command.execute).not.toHaveBeenCalled();
    expect(command.undo).not.toHaveBeenCalled();
    expect(core.history.getSnapshot().undoCount).toBe(1);
    expect(core.toolset).toBeUndefined();
    core.dispose();
  });

  it("undoes an executed command when cancellation precedes the commit", async () => {
    const core = createEditorCore({});
    const pending = gate();
    const started = gate();
    const controller = new AbortController();
    let executionSignal: AbortSignal | undefined;
    let value = 0;
    const undo = vi.fn(() => { value--; });
    const handle = core.executeQueued({
      label: "edit",
      async execute(signal) {
        executionSignal = signal;
        value++;
        started.release();
        await pending.promise;
      },
      undo,
    }, { signal: controller.signal });

    await started.promise;
    controller.abort();
    await expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    pending.release();
    await core.history.transaction("wait for history", () => {});
    expect(executionSignal?.aborted).toBe(true);
    expect(undo).toHaveBeenCalledExactlyOnceWith();
    expect(value).toBe(0);
    expect(core.history.getSnapshot().undoCount).toBe(0);
    core.dispose();
  });

  it("passes the signal through a nested transaction and rolls back in reverse order", async () => {
    const core = createEditorCore();
    const pending = gate();
    const started = gate();
    const log: string[] = [];
    const handle = core.transactionQueued("outer", async (tx) => {
      await tx.execute({
        label: "first",
        execute: (signal) => { expect(signal).toBe(tx.signal); log.push("first"); },
        undo: () => { log.push("undo first"); },
      });
      await tx.transaction("inner", async (inner) => {
        expect(inner.signal).toBe(tx.signal);
        await inner.execute({
          label: "second",
          execute: (signal) => { expect(signal).toBe(inner.signal); log.push("second"); },
          undo: () => { log.push("undo second"); },
        });
      });
      started.release();
      await pending.promise;
      await tx.execute({ label: "skipped", execute: () => { log.push("skipped"); }, undo() {} });
    });

    await started.promise;
    handle.cancel();
    await expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    pending.release();
    await core.history.transaction("wait for history", () => {});
    expect(log).toEqual(["first", "second", "undo second", "undo first"]);
    expect(core.history.getSnapshot().undoCount).toBe(0);
    core.dispose();
  });

  it("keeps the previous undo entry when mergeWith aborts the new command", async () => {
    const history = new HistoryManager();
    const controller = new AbortController();
    const reason = new Error("cancel merge");
    const previousUndo = vi.fn();
    const currentUndo = vi.fn();
    await history.execute({
      label: "previous",
      timestamp: 0,
      mergeKey: "edit",
      execute() {},
      undo: previousUndo,
      mergeWith(next) {
        controller.abort(reason);
        return next;
      },
    });

    await expect(history.execute({
      label: "current", timestamp: 1, mergeKey: "edit", execute() {}, undo: currentUndo,
    }, { signal: controller.signal })).rejects.toBe(reason);
    expect(currentUndo).toHaveBeenCalledOnce();
    expect(history.getSnapshot().undoStack.map((entry) => entry.label)).toEqual(["previous"]);
    await history.undo();
    expect(previousUndo).toHaveBeenCalledOnce();
    history.dispose();
  });
});

it("reports an unbind failure and finishes disposing all toolset bindings and subscriptions", () => {
  const failure = new Error("remove failed");
  const onError = vi.fn();
  const core = createEditorCore({
    onError,
    toolset: {
      initialTool: "select",
      context: undefined,
      tools: [{ id: "select" }, { id: "pen", shortcut: "p" }],
    },
  });
  expect(core.toolset).toBeInstanceOf(ToolsetManager);
  const first = document.createElement("div");
  const second = document.createElement("div");
  vi.spyOn(first, "removeEventListener").mockImplementationOnce(() => { throw failure; });
  const removeSecond = vi.spyOn(second, "removeEventListener");
  core.toolset.bindShortcuts(first);
  core.toolset.bindShortcuts(second);
  const snapshots = vi.fn(() => core.toolset.getSnapshot().availableTools);
  core.toolset.subscribe(snapshots);
  core.dispose();

  expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(removeSecond).toHaveBeenCalledWith("keydown", expect.any(Function));
  expect(snapshots).toHaveBeenCalledOnce();
  expect(snapshots).toHaveLastReturnedWith([]);
  expect(core.toolset.getSnapshot().availableTools).toEqual([]);
});

it("defers released temporary tool cleanup until after getSnapshot returns", async () => {
  const calls: string[] = [];
  const manager = new ToolsetManager({
    initialTool: "select",
    context: undefined,
    tools: [
      { id: "select", onResume: () => calls.push("resume") },
      { id: "pan", holdShortcut: "Space", onExit: () => calls.push("exit") },
    ],
  });
  const events: string[] = [];
  manager.onEvent((event) => { if (event.type === "pop") events.push("pop"); });
  manager.pushTemporary("pan");
  (manager as unknown as { stack: { released: boolean }[] }).stack[0]!.released = true;

  const snapshot = manager.getSnapshot();
  expect(snapshot.temporaryStack).toEqual(["pan"]);
  expect(calls).toEqual([]);
  expect(events).toEqual([]);

  await Promise.resolve();
  expect(manager.getSnapshot().temporaryStack).toEqual([]);
  expect(calls).toEqual(["exit", "resume"]);
  expect(events).toEqual(["pop"]);
  manager.dispose();
});
