import { describe, expect, it } from "vitest";
import { HistoryManager } from "../src/history/history-manager";
import type { HistoryCommand } from "../src/history/types";
import { DISPOSE_SYMBOL } from "../src/core/store";

function add(log: string[], name: string, extra: Partial<HistoryCommand> = {}): HistoryCommand {
  return {
    label: name,
    execute: () => { log.push(name); },
    undo: () => { log.splice(log.lastIndexOf(name), 1); },
    ...extra,
  };
}

describe("HistoryManager", () => {
  it("executes, undoes and redoes sync and async commands", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await history.execute(add(log, "a"));
    await history.execute(add(log, "b", { execute: async () => { log.push("b"); } }));
    await history.undo();
    expect(log).toEqual(["a"]);
    await history.redo();
    expect(log).toEqual(["a", "b"]);
    expect(history.getSnapshot()).toMatchObject({ undoCount: 2, redoCount: 0 });
  });

  it("groups a transaction into one entry, including nested ones", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await history.transaction("outer", async (tx) => {
      await tx.execute(add(log, "a"));
      await tx.transaction("inner", async (nested) => {
        await nested.execute(add(log, "b"));
        await nested.execute(add(log, "c"));
      });
    });
    expect(history.getSnapshot().undoCount).toBe(1);
    await history.undo();
    expect(log).toEqual([]);
    await history.redo();
    expect(log).toEqual(["a", "b", "c"]);
  });

  it("rolls back a failed transaction", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await expect(history.transaction("t", async (tx) => {
      await tx.execute(add(log, "a"));
      await tx.execute(add(log, "x", { execute: () => { throw new Error("boom"); } }));
    })).rejects.toThrow("boom");
    expect(log).toEqual([]);
    expect(history.getSnapshot()).toMatchObject({ undoCount: 0, isInTransaction: false });
  });

  it("keeps the outer transaction when a nested failure is caught", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await history.transaction("outer", async (tx) => {
      await tx.execute(add(log, "a"));
      await tx.transaction("inner", async (nested) => {
        await nested.execute(add(log, "b"));
        throw new Error("inner");
      }).catch(() => {});
    });
    expect(log).toEqual(["a"]);
    expect(history.getSnapshot().undoCount).toBe(1);
  });

  it("merges by mergeKey within mergeWindowMs", async () => {
    const history = new HistoryManager({ mergeWindowMs: 100 });
    const log: string[] = [];
    await history.execute(add(log, "a", { mergeKey: "k", timestamp: 0 }));
    await history.execute(add(log, "b", { mergeKey: "k", timestamp: 50 }));
    expect(history.getSnapshot().undoCount).toBe(1);
    await history.execute(add(log, "c", { mergeKey: "k", timestamp: 500 }));
    expect(history.getSnapshot().undoCount).toBe(2);
  });

  it("uses a custom mergeWith", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await history.execute(add(log, "a", {
      mergeKey: "k",
      timestamp: 0,
      mergeWith: (next) => add(log, `a+${next.label}`),
    }));
    await history.execute(add(log, "b", { mergeKey: "k", timestamp: 1 }));
    expect(history.getSnapshot().undoStack.map((e) => e.label)).toEqual(["a+b"]);
  });

  it("evicts beyond maxDepth", async () => {
    const history = new HistoryManager({ maxDepth: 2 });
    for (const name of ["a", "b", "c"]) await history.execute(add([], name));
    expect(history.getSnapshot().undoStack.map((e) => e.label)).toEqual(["b", "c"]);
  });

  it("tracks the savepoint across undo and branching", async () => {
    const history = new HistoryManager();
    await history.execute(add([], "a"));
    await history.execute(add([], "b"));
    history.markSaved();
    expect(history.getSnapshot().isDirty).toBe(false);
    await history.undo();
    expect(history.getSnapshot().isDirty).toBe(true);
    await history.redo();
    expect(history.getSnapshot().isDirty).toBe(false);
    await history.undo();
    await history.execute(add([], "c"));
    expect(history.getSnapshot()).toMatchObject({ isDirty: true, savedCursor: null });
  });

  it("rejects work after Symbol.dispose", async () => {
    const history = new HistoryManager();
    history[DISPOSE_SYMBOL]();
    await expect(history.execute(add([], "a"))).rejects.toThrow("disposed");
  });
});
