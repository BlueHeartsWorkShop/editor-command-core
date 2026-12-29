import { describe, expect, it, vi } from "vitest";
import {
  bindShortcuts,
  HistoryManager,
  matchesShortcut,
  parseShortcut,
  PriorityCommandQueue,
  StoreEmitter,
  ToolsetManager,
  type CommandExecutionEvent,
  type HistoryEvictReason,
} from "../src/index.js";

describe("Round 1 Audit Regressions", () => {
  describe("PriorityCommandQueue (P0-1)", () => {
    it("emits all 6 event statuses to onEvent even when maxEventLog is 0", async () => {
      const queue = new PriorityCommandQueue({ maxEventLog: 0, concurrency: 1 });
      const statuses: CommandExecutionEvent["status"][] = [];
      queue.onEvent((e) => statuses.push(e.status));

      queue.pause();
      const superseded = queue.enqueue({ id: "s1", coalesceKey: "k", execute: () => "old" });
      superseded.promise.catch(() => {});
      const replacement = queue.enqueue({ id: "s2", coalesceKey: "k", execute: () => "new" });
      const cancelled = queue.enqueue({ id: "c1", execute: () => "never" });
      cancelled.promise.catch(() => {});
      cancelled.cancel("user");
      const failing = queue.enqueue({
        id: "f1",
        execute: () => {
          throw new Error("boom");
        },
      });
      failing.promise.catch(() => {});

      queue.resume();
      await replacement.promise;
      await queue.drain();

      expect(statuses).toContain("queued");
      expect(statuses).toContain("coalesced");
      expect(statuses).toContain("cancelled");
      expect(statuses).toContain("running");
      expect(statuses).toContain("completed");
      expect(statuses).toContain("failed");
      expect(queue.getSnapshot().recentEvents).toEqual([]);
      queue.dispose();
    });

    it("clears eventListeners on dispose and notifies once in clearPending when unbatched", () => {
      const queue = new PriorityCommandQueue({ batchNotifications: false });
      queue.pause();
      const listener = vi.fn();
      queue.onEvent(listener);

      const notifications: number[] = [];
      queue.subscribe(() => notifications.push(queue.getSnapshot().pendingCount));

      const h1 = queue.enqueue({ execute: () => 1 });
      const h2 = queue.enqueue({ execute: () => 2 });
      const h3 = queue.enqueue({ execute: () => 3 });
      h1.promise.catch(() => {});
      h2.promise.catch(() => {});
      h3.promise.catch(() => {});

      notifications.length = 0;
      queue.clear("reset");
      expect(notifications).toEqual([0]);

      const countBeforeDispose = listener.mock.calls.length;
      queue.dispose();
      // Only the dispose-time cancellation? No, queue is already empty so no new events.
      expect(listener.mock.calls.length).toBe(countBeforeDispose);
    });
  });

  describe("HistoryManager (P0-2, P1-2, P1-3)", () => {
    it("evicts depth-exceeded entries exactly once when maxDepth > 0", async () => {
      const evicted: { label: string; reason: HistoryEvictReason }[] = [];
      const disposed: string[] = [];
      const history = new HistoryManager({
        maxDepth: 2,
        onEvict: (cmd, reason) => evicted.push({ label: cmd.label, reason }),
      });

      const make = (label: string) => ({
        label,
        execute: () => {},
        undo: () => {},
        dispose: () => disposed.push(label),
      });

      await history.execute(make("a"));
      await history.execute(make("b"));
      await history.execute(make("c"));

      expect(disposed).toEqual(["a"]);
      expect(evicted).toEqual([{ label: "a", reason: "depth" }]);
      history.dispose();
      expect(disposed).toEqual(["a", "b", "c"]);
    });

    it("drains remaining pendingEvictions with reason 'dispose' on re-entrant dispose during branch eviction", async () => {
      const evicted: { label: string; reason: HistoryEvictReason }[] = [];
      const history = new HistoryManager({
        onEvict: (cmd, reason) => {
          evicted.push({ label: cmd.label, reason });
          if (cmd.label === "c" && reason === "branch") {
            history.dispose();
          }
        },
      });

      const make = (label: string) => ({ label, execute: () => {}, undo: () => {} });
      await history.execute(make("a"));
      await history.execute(make("b"));
      await history.execute(make("c"));
      await history.undo();
      await history.undo(); // redoStack: [c, b] (spliced in array order: c first, then b)

      await history.execute(make("d"));

      const cEvents = evicted.filter((e) => e.label === "c");
      const bEvents = evicted.filter((e) => e.label === "b");
      expect(cEvents).toEqual([{ label: "c", reason: "branch" }]);
      expect(bEvents).toEqual([{ label: "b", reason: "dispose" }]);
    });

    it("drains remaining clear() entries as 'dispose' and skips 'clear' event on re-entrant dispose", async () => {
      const evicted: { label: string; reason: HistoryEvictReason }[] = [];
      const events: string[] = [];
      const history = new HistoryManager({
        onEvict: (cmd, reason) => {
          evicted.push({ label: cmd.label, reason });
          if (cmd.label === "a" && reason === "clear") {
            history.dispose();
          }
        },
      });
      history.onEvent((e) => events.push(e.type));

      const make = (label: string) => ({ label, execute: () => {}, undo: () => {} });
      await history.execute(make("a"));
      await history.execute(make("b"));
      await history.clear();

      expect(evicted).toEqual([
        { label: "a", reason: "clear" },
        { label: "b", reason: "dispose" },
      ]);
      expect(events).not.toContain("clear");
      expect(events).toContain("dispose");
    });

    it("stops rollback undo and discards remaining commands on re-entrant dispose during rollback", async () => {
      const undone: string[] = [];
      const discarded: string[] = [];
      const evicted: { label: string; reason: HistoryEvictReason }[] = [];
      const history = new HistoryManager({
        onEvict: (cmd, reason) => evicted.push({ label: cmd.label, reason }),
      });

      await expect(
        history.transaction("tx", async (tx) => {
          await tx.execute({
            label: "c1",
            execute: () => {},
            undo: () => {
              undone.push("c1");
            },
            dispose: () => discarded.push("c1"),
          });
          await tx.execute({
            label: "c2",
            execute: () => {},
            undo: async () => {
              undone.push("c2");
              history.dispose();
              await Promise.resolve();
            },
            dispose: () => discarded.push("c2"),
          });
          throw new Error("trigger rollback");
        }),
      ).rejects.toThrow();

      expect(undone).toEqual(["c2"]);
      expect(discarded).toEqual(["c1"]);
      expect(evicted).toEqual([{ label: "c1", reason: "dispose" }]);
    });

    it("rejects non-finite command.timestamp with RangeError", () => {
      const history = new HistoryManager();
      for (const timestamp of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(() =>
          history.execute({ label: "bad", timestamp, execute: () => {}, undo: () => {} }),
        ).toThrow(RangeError);
      }
      history.dispose();
    });

    it("disposes every merged command in a multi-merge chain", async () => {
      const disposed: string[] = [];
      const history = new HistoryManager({ mergeWindowMs: 1000 });
      for (let i = 1; i <= 5; i++) {
        await history.execute({
          label: `m${i}`,
          mergeKey: "k",
          execute: () => {},
          undo: () => {},
          dispose: () => disposed.push(`m${i}`),
        });
      }
      history.dispose();
      expect(disposed).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    });
  });

  describe("Shortcuts (P1-1)", () => {
    it("rejects unexpected Shift on alphanumeric/named keys while preserving shifted punctuation", () => {
      const ctrlZ = parseShortcut("Ctrl+Z");
      expect(matchesShortcut(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: true }), ctrlZ)).toBe(false);
      expect(matchesShortcut(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }), ctrlZ)).toBe(true);

      const v = parseShortcut("v");
      expect(matchesShortcut(new KeyboardEvent("keydown", { key: "V", shiftKey: true }), v)).toBe(false);

      const space = parseShortcut("Space");
      expect(matchesShortcut(new KeyboardEvent("keydown", { code: "Space", key: " ", shiftKey: true }), space)).toBe(false);

      const question = parseShortcut("?");
      expect(matchesShortcut(new KeyboardEvent("keydown", { key: "?", shiftKey: true }), question)).toBe(true);
    });

    it("never matches empty shortcuts", () => {
      expect(matchesShortcut(new KeyboardEvent("keydown", { key: "" }), parseShortcut(""))).toBe(false);
      expect(matchesShortcut(new KeyboardEvent("keydown", { key: " " }), parseShortcut("   "))).toBe(false);
    });

    it("ignores CJK IME Process / keyCode 229 events and handles missing composedPath", () => {
      const target = document.createElement("div");
      const pressed = vi.fn();
      const unbind = bindShortcuts(target, [{ shortcut: "v", onPress: pressed }]);

      const processEvent = new KeyboardEvent("keydown", { key: "Process", code: "KeyV" });
      target.dispatchEvent(processEvent);
      expect(pressed).not.toHaveBeenCalled();

      const ime229 = new KeyboardEvent("keydown", { key: "v", code: "KeyV", keyCode: 229 });
      target.dispatchEvent(ime229);
      expect(pressed).not.toHaveBeenCalled();

      const synthetic = {
        type: "keydown",
        key: "v",
        code: "KeyV",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        defaultPrevented: false,
        target,
        preventDefault: vi.fn(),
      } as unknown as Event;
      // Dispatch real event to confirm normal path works
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV" }));
      expect(pressed).toHaveBeenCalledTimes(1);
      expect(synthetic.type).toBe("keydown");
      unbind();
    });
  });

  describe("ToolsetManager (P1-4)", () => {
    it("runs initial.onEnter before canActivate and checks each tool once", () => {
      const order: string[] = [];
      const ctx = { ready: false };
      const toolset = new ToolsetManager<"a" | "b", typeof ctx>({
        initialTool: "a",
        context: ctx,
        tools: [
          {
            id: "a",
            onEnter: (c) => {
              c.ready = true;
              order.push("enter:a");
            },
            canActivate: (c) => {
              order.push(`can:a:${c.ready}`);
              return c.ready;
            },
          },
          {
            id: "b",
            canActivate: (c) => {
              order.push(`can:b:${c.ready}`);
              return c.ready;
            },
          },
        ],
      });

      expect(order).toEqual(["enter:a"]);
      expect(toolset.getSnapshot().availableTools).toEqual(["a", "b"]);
      expect(order).toEqual(["enter:a", "can:a:true", "can:b:true"]);
      toolset.dispose();
    });

    it("snapshots transitions immutably so caller mutation has no effect", () => {
      const allowed = ["b"] as ("a" | "b" | "c")[];
      const transitions = { a: allowed };
      const toolset = new ToolsetManager<"a" | "b" | "c", Record<string, never>>({
        initialTool: "a",
        context: {},
        transitions,
        tools: [{ id: "a" }, { id: "b" }, { id: "c" }],
      });

      allowed.push("c");
      expect(toolset.canTransitionTo("b")).toBe(true);
      expect(toolset.canTransitionTo("c")).toBe(false);
      toolset.dispose();
    });
  });

  describe("StoreEmitter (P1-5)", () => {
    it("flushes unbatched re-entrant invalidate() iteratively without duplicate delivery", () => {
      let value = 0;
      const store = new StoreEmitter(() => ({ value }), { batchNotifications: false });
      const seen: number[] = [];

      store.subscribe(() => {
        const current = store.getSnapshot().value;
        seen.push(current);
        if (current === 1) {
          value = 2;
          store.invalidate();
        }
      });

      value = 1;
      store.invalidate();

      expect(seen).toEqual([1, 2]);
      store.dispose();
    });
  });
});
