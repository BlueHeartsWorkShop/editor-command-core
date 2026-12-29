import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, createRenderer, createSSRApp, effectScope, h, onMounted } from "vue";
import { renderToString } from "vue/server-renderer";
import { toSvelteStore } from "../src/adapters/svelte";
import { useExternalStore, useExternalStoreWithStop } from "../src/adapters/vue";
import { CommandCancelledError, PriorityCommandQueue } from "../src/queue/command-queue";
import { HistoryManager } from "../src/history/history-manager";
import type { HistoryCommand } from "../src/history/types";
import { StoreEmitter, type ExternalStore } from "../src/core/store";
import { ToolsetManager, type ToolDefinition } from "../src/toolset/toolset-manager";

const reported = vi.fn();
const managers: { dispose(): void }[] = [];

beforeEach(() => {
  vi.stubGlobal("reportError", reported);
});

afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose();
  reported.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function add(log: string[], name: string, extra: Partial<HistoryCommand> = {}): HistoryCommand {
  return {
    label: name,
    execute: () => { log.push(name); },
    undo: () => { log.splice(log.lastIndexOf(name), 1); },
    ...extra,
  };
}

type Id = "select" | "brush" | "pan" | "zoom";
interface Context { log: string[]; locked: boolean; }
type Overrides = Partial<Record<Id, Partial<ToolDefinition<Id, Context>>>>;

function setup(overrides: Overrides = {}) {
  const context: Context = { log: [], locked: false };
  const tool = (id: Id, extra: Partial<ToolDefinition<Id, Context>> = {}) => ({
    id,
    onEnter: (c: Context) => { c.log.push(`enter:${id}`); },
    onExit: (c: Context) => { c.log.push(`exit:${id}`); },
    onSuspend: (c: Context) => { c.log.push(`suspend:${id}`); },
    onResume: (c: Context) => { c.log.push(`resume:${id}`); },
    ...extra,
    ...overrides[id],
  });
  const manager = new ToolsetManager<Id, Context>({
    initialTool: "select",
    context,
    tools: [
      tool("select", { shortcut: "v" }),
      tool("brush", { shortcut: "b", canActivate: (c) => !c.locked }),
      tool("pan", { holdShortcut: "Space" }),
      tool("zoom", { holdShortcut: "z", shortcut: "Ctrl+K" }),
    ],
  });
  managers.push(manager);
  return { manager, context };
}

function key(target: EventTarget, type: "keydown" | "keyup", init: KeyboardEventInit) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const space = { key: " ", code: "Space" };
const z = { key: "z", code: "KeyZ" };
const fail = (message: string) => () => { throw new Error(message); };

describe("H1: merge chains stay flat", () => {
  it("undoes and redoes 20,000 merged commands", async () => {
    const history = new HistoryManager();
    let value = 0;
    for (let i = 1; i <= 20_000; i++) {
      await history.execute({
        label: "set",
        mergeKey: "k",
        timestamp: 0,
        execute: () => { value = i; },
        undo: () => { value = i - 1; },
      });
    }
    expect(history.getSnapshot().undoCount).toBe(1);
    await history.undo();
    expect(value).toBe(0);
    await history.redo();
    expect(value).toBe(20_000);
  }, 30_000);

  it("rejects clear() after dispose, queued or not", async () => {
    const queued = new HistoryManager();
    const running = queued.execute(add([], "a"));
    const cleared = queued.clear();
    queued.dispose();
    await expect(running).rejects.toThrow("disposed");
    await expect(cleared).rejects.toThrow("disposed");
    await expect(queued.clear()).rejects.toThrow("disposed");
  });
});

describe("M1: re-entrant history calls", () => {
  const calls: [string, (h: HistoryManager) => Promise<unknown>][] = [
    ["execute", (h) => h.execute(add([], "x"))],
    ["undo", (h) => h.undo()],
    ["redo", (h) => h.redo()],
    ["transaction", (h) => h.transaction("t", () => {})],
  ];

  it.each(calls)("rejects %s() from a transaction callback and rolls back", async (_, call) => {
    const history = new HistoryManager();
    const log: string[] = [];
    await expect(history.transaction("t", (tx) => {
      void tx.execute(add(log, "a"));
      return call(history);
    })).rejects.toThrow("transaction context");
    expect(log).toEqual([]);
    await history.execute(add(log, "after"));
    expect(log).toEqual(["after"]);
  });

  it("rejects a command inside the transaction that calls the manager", async () => {
    const history = new HistoryManager();
    await expect(history.transaction("t", async (tx) => {
      await tx.execute(add([], "a", { execute: () => history.execute(add([], "b")) }));
    })).rejects.toThrow("transaction context");
  });
});

describe("M2: nested transactions", () => {
  it.each(["execute", "transaction"] as const)(
    "rejects outer tx.%s() from a nested callback",
    async (method) => {
      const history = new HistoryManager();
      const log: string[] = [];
      await expect(history.transaction("outer", async (tx) => {
        await tx.execute(add(log, "a"));
        await tx.transaction("inner", async (nested) => {
          await nested.execute(add(log, "b"));
          if (method === "execute") await tx.execute(add(log, "c"));
          else await tx.transaction("sibling", () => {});
        });
      })).rejects.toThrow("nested transaction");
      expect(log).toEqual([]);
      expect(history.getSnapshot().undoCount).toBe(0);
    },
  );

  it("never commits when an unawaited nested transaction fails", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await expect(history.transaction("outer", async (tx) => {
      await tx.execute(add(log, "a"));
      void tx.transaction("inner", async (nested) => {
        await nested.execute(add(log, "b"));
        throw new Error("inner");
      });
    })).rejects.toThrow("inner");
    expect(log).toEqual([]);
    expect(history.getSnapshot().undoCount).toBe(0);
  });

  it("commits when the failure is handled by await or a late catch", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await history.transaction("outer", async (tx) => {
      try {
        await tx.transaction("awaited", fail("one"));
      } catch {
        // handled
      }
      const late = tx.transaction("late", fail("two"));
      await tx.execute(add(log, "a"));
      await late.catch(() => {});
    });
    expect(log).toEqual(["a"]);
    expect(history.getSnapshot().undoCount).toBe(1);
  });

  it("still queues siblings scheduled together", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await history.transaction("outer", async (tx) => {
      await Promise.all([
        tx.transaction("inner", async (nested) => { await nested.execute(add(log, "a")); }),
        tx.execute(add(log, "b")),
      ]);
    });
    expect(log).toEqual(["a", "b"]);
  });
});

describe("H2/H3/M3/M10: toolset lifecycle", () => {
  it("rolls back a temporary tool whose onEnter throws", () => {
    const { manager, context } = setup({ pan: { onEnter: fail("enter") } });
    expect(() => manager.pushTemporary("pan")).toThrow("enter");
    expect(manager.getSnapshot()).toMatchObject({ activeTool: "select", temporaryStack: [] });
    expect(context.log.slice(1)).toEqual(["suspend:select", "resume:select"]);
    expect(manager.pushTemporary("zoom")).toBe(true);
  });

  it("isolates a throwing guard on an unrelated tool", () => {
    const { manager, context } = setup({ zoom: { canActivate: fail("guard") } });
    expect(manager.pushTemporary("pan")).toBe(true);
    expect(manager.popTemporary()).toBe("pan");
    expect(manager.activate("brush")).toBe(true);
    expect(context.log.slice(1)).toEqual([
      "suspend:select", "enter:pan", "exit:pan", "resume:select", "exit:select", "enter:brush",
    ]);
    expect(manager.getSnapshot().availableTools).toEqual(["select", "brush", "pan"]);
    expect(reported).toHaveBeenCalled();
  });

  it("resumes the previous tool when onExit throws during popTemporary", () => {
    const { manager, context } = setup({ pan: { onExit: fail("exit") } });
    manager.pushTemporary("pan");
    expect(() => manager.popTemporary()).toThrow("exit");
    expect(context.log.at(-1)).toBe("resume:select");
    expect(manager.getSnapshot()).toMatchObject({ activeTool: "select", isTemporary: false });
  });

  it("completes activate and aggregates several hook errors", () => {
    const { manager } = setup({
      pan: { onExit: fail("pan") },
      select: { onExit: fail("select") },
    });
    manager.pushTemporary("pan");
    expect(() => manager.activate("brush")).toThrow(AggregateError);
    expect(manager.getSnapshot()).toMatchObject({ activeTool: "brush", temporaryStack: [] });
  });

  it("recomputes availableTools on refresh()", async () => {
    const { manager, context } = setup();
    const listener = vi.fn();
    manager.subscribe(listener);
    context.locked = true;
    expect(manager.getSnapshot().availableTools).toContain("brush");
    manager.refresh();
    await Promise.resolve();
    expect(manager.getSnapshot().availableTools).not.toContain("brush");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("H5/M4-M7: shortcuts", () => {
  it("releases a stale hold and lets Space type in an input", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    const input = document.body.appendChild(document.createElement("input"));
    key(window, "keydown", space);
    // Still physically held after focus moved: auto-repeat must type.
    expect(key(input, "keydown", { ...space, repeat: true }).defaultPrevented).toBe(false);
    expect(manager.getSnapshot().activeTool).toBe("pan");
    // The keyup was lost.
    expect(key(input, "keydown", space).defaultPrevented).toBe(false);
    expect(manager.getSnapshot().activeTool).toBe("select");
    key(window, "keydown", space);
    expect(manager.getSnapshot().activeTool).toBe("pan");
  });

  it("keeps a hold while focus stays inside an element target", () => {
    const { manager } = setup();
    document.body.innerHTML =
      '<div id="root"><span id="a" tabindex="0"></span><span id="b" tabindex="0"></span></div>' +
      '<span id="out"></span>';
    const byId = (id: string) => document.getElementById(id) as HTMLElement;
    manager.bindShortcuts(byId("root"));
    const leave = (relatedTarget: EventTarget) => byId("a").dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget }),
    );
    key(byId("a"), "keydown", z);
    leave(byId("b"));
    expect(manager.getSnapshot().activeTool).toBe("zoom");
    leave(byId("out"));
    expect(manager.getSnapshot().activeTool).toBe("select");
    key(byId("a"), "keydown", z);
    key(window, "keyup", z);
    expect(manager.getSnapshot().activeTool).toBe("select");
  });

  it.each([
    ["Alt", { key: "Alt", code: "AltLeft", altKey: true }],
    ["Control", { key: "Control", code: "ControlLeft", ctrlKey: true }],
    ["Shift", { key: "Shift", code: "ShiftLeft", shiftKey: true }],
    ["Meta", { key: "Meta", code: "MetaLeft", metaKey: true }],
  ])("holds a tool with standalone %s", (shortcut, init) => {
    const { manager } = setup({ pan: { holdShortcut: shortcut } });
    manager.bindShortcuts(window);
    key(window, "keydown", init);
    expect(manager.getSnapshot().activeTool).toBe("pan");
    key(window, "keyup", { key: init.key, code: init.code });
    expect(manager.getSnapshot().activeTool).toBe("select");
  });

  it("matches shifted digits and spaced shortcut strings", () => {
    const { manager } = setup({
      brush: { shortcut: "Shift+1" },
      zoom: { shortcut: "Ctrl + K" },
    });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: "!", code: "Digit1", shiftKey: true });
    expect(manager.getSnapshot().activeTool).toBe("brush");
    key(window, "keydown", { key: "k", code: "KeyK", ctrlKey: true });
    expect(manager.getSnapshot().activeTool).toBe("zoom");
  });

  it("prevents the default even when already active", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    const ctrlK = { key: "k", code: "KeyK", ctrlKey: true };
    expect(key(window, "keydown", ctrlK).defaultPrevented).toBe(true);
    expect(key(window, "keydown", ctrlK).defaultPrevented).toBe(true);
  });

  it.each([
    "<button><span></span></button>",
    '<a href="#"><span></span></a>',
    "<details><summary><span></span></summary></details>",
    ...["button", "link", "checkbox", "switch", "radio"].map(
      (role) => `<div role="${role}"><span></span></div>`,
    ),
  ])("leaves Space alone on %s", (html) => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    document.body.innerHTML = html;
    const target = document.querySelector("span") as Element;
    expect(key(target, "keydown", space).defaultPrevented).toBe(false);
    expect(manager.getSnapshot().activeTool).toBe("select");
  });

  it("skips events that were already handled", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    const event = new KeyboardEvent("keydown", { key: "b", cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
    expect(manager.getSnapshot().activeTool).toBe("select");
  });
});

describe("H4/M8: command queue shutdown", () => {
  const hang = () => new Promise<void>(() => {});

  it("drains after cancelling a command that ignores its signal", async () => {
    const queue = new PriorityCommandQueue();
    const handle = queue.enqueue({ execute: hang });
    await Promise.resolve();
    const drained = queue.drain();
    handle.cancel();
    await expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await drained;
    await queue.drain();
  });

  it("releases drain() waiters on dispose", async () => {
    const queue = new PriorityCommandQueue();
    const handle = queue.enqueue({ execute: hang });
    const rejected = expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await Promise.resolve();
    const drained = queue.drain();
    queue.dispose();
    await rejected;
    await drained;
  });

  it("delivers the final snapshot to subscribers on dispose", async () => {
    const queue = new PriorityCommandQueue();
    for (let i = 0; i < 2; i++) queue.enqueue({ execute: hang }).promise.catch(() => {});
    await Promise.resolve();
    const listener = vi.fn(() => queue.getSnapshot());
    queue.subscribe(listener);
    queue.dispose();
    expect(listener).toHaveLastReturnedWith(expect.objectContaining({
      pendingCount: 0, runningCount: 0, cancelledCount: 2, isIdle: true,
    }));
  });
});

function counting() {
  let active = 0;
  const store: ExternalStore<number> = {
    getSnapshot: () => 0,
    subscribe: () => {
      active++;
      return () => { active--; };
    },
  };
  return { store, active: () => active };
}

describe("store and adapters", () => {
  it("reports listener errors through reportError", () => {
    let value = { n: 0 };
    const emitter = new StoreEmitter(() => value, false);
    emitter.subscribe(fail("listener"));
    value = { n: 1 };
    emitter.invalidate();
    expect(reported).toHaveBeenCalledWith(expect.objectContaining({ message: "listener" }));
  });

  it("does not subscribe from Vue outside an effect scope", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { store, active } = counting();
    expect(useExternalStore(store).value).toBe(0);
    expect(active()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);

    const scope = effectScope();
    scope.run(() => useExternalStore(store));
    expect(active()).toBe(1);
    scope.stop();
    expect(active()).toBe(0);

    const { stop } = useExternalStoreWithStop(store);
    expect(active()).toBe(1);
    stop();
    expect(active()).toBe(0);
  });

  it("unsubscribes when a Svelte subscriber throws initially", () => {
    const { store, active } = counting();
    expect(() => toSvelteStore(store).subscribe(fail("run"))).toThrow("run");
    expect(active()).toBe(0);
  });
});

describe("R2 H1/M1: failed recovery", () => {
  it("aborts the outer transaction even if it catches a nested rollback failure", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await expect(history.transaction("outer", async (tx) => {
      await tx.execute(add(log, "a"));
      await tx.transaction("inner", async (nested) => {
        await nested.execute(add(log, "b", { undo: fail("undo") }));
        throw new Error("inner");
      }).catch(() => {});
    })).rejects.toThrow("Transaction rollback failed");
    expect(log).toEqual(["b"]);
    expect(history.getSnapshot()).toMatchObject({ undoCount: 0, isDirty: true });
  });

  it("keeps the taint when a middle transaction throws its own error", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    await expect(history.transaction("outer", async (tx) => {
      await tx.execute(add(log, "a"));
      await tx.transaction("middle", async (middle) => {
        await middle.transaction("inner", async (inner) => {
          await inner.execute(add(log, "b", { undo: fail("undo") }));
          throw new Error("inner");
        }).catch(() => {});
        throw new Error("middle");
      }).catch(() => {});
    })).rejects.toThrow("Transaction rollback failed");
    expect(log).toEqual(["b"]);
    expect(history.getSnapshot().undoCount).toBe(0);
  });

  it("is dirty when execute() cannot roll back", async () => {
    const history = new HistoryManager();
    const shared = { mergeKey: "k", timestamp: 0 };
    await history.execute(add([], "a", { ...shared, mergeWith: fail("merge") }));
    history.markSaved();
    await expect(history.execute(add([], "b", { ...shared, undo: fail("undo") })))
      .rejects.toThrow("History rollback failed");
    expect(history.getSnapshot().isDirty).toBe(true);
  });

  it("is dirty when undo() cannot recover", async () => {
    const history = new HistoryManager();
    await history.transaction("t", async (tx) => {
      await tx.execute(add([], "a", { undo: fail("undo") }));
      await tx.execute(add([], "b", { redo: fail("recover") }));
    });
    history.markSaved();
    await expect(history.undo()).rejects.toThrow("History recovery failed");
    expect(history.getSnapshot().isDirty).toBe(true);
  });

  it("is dirty when redo() cannot recover", async () => {
    const history = new HistoryManager();
    let broken = false;
    await history.transaction("t", async (tx) => {
      await tx.execute(add([], "a", { undo: () => { if (broken) throw new Error("recover"); } }));
      await tx.execute(add([], "b", { redo: fail("redo") }));
    });
    await history.undo();
    history.markSaved();
    broken = true;
    await expect(history.redo()).rejects.toThrow("History recovery failed");
    expect(history.getSnapshot().isDirty).toBe(true);
  });
});

describe("R2 H2: Vue component subscriptions", () => {
  const component = (store: ExternalStore<number>) => ({
    setup() {
      const snapshot = useExternalStore(store);
      return () => h("p", String(snapshot.value));
    },
  });

  it("does not subscribe during SSR", async () => {
    const { store, active } = counting();
    vi.stubGlobal("window", undefined);
    await expect(renderToString(createSSRApp(component(store)))).resolves.toBe("<p>0</p>");
    expect(active()).toBe(0);
  });

  it("subscribes on the client until unmounted", () => {
    const { store, active } = counting();
    const app = createApp(component(store));
    app.mount(document.createElement("div"));
    expect(active()).toBe(1);
    app.unmount();
    expect(active()).toBe(0);
  });
});

describe("R2 M2/M3/L1-L3: toolset", () => {
  it("ignores Object.prototype members in transitions", () => {
    const manager = new ToolsetManager<string>({
      initialTool: "toString",
      context: undefined,
      transitions: {},
      tools: [{ id: "toString" }, { id: "constructor" }, { id: "__proto__" }],
    });
    managers.push(manager);
    expect(manager.activate("constructor")).toBe(true);
    expect(manager.activate("__proto__")).toBe(true);
    expect(manager.activate("toString")).toBe(true);
    expect(reported).not.toHaveBeenCalled();
  });

  it("matches a macOS Option dead key by physical code", () => {
    const { manager } = setup({ brush: { shortcut: "Alt+E" } });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: "Dead", code: "KeyE", altKey: true });
    expect(manager.getSnapshot().activeTool).toBe("brush");
  });

  it.each(["activate", "pushTemporary"] as const)(
    "rejects a re-entrant activate() from canActivate during %s()",
    (method) => {
      let target: ToolsetManager<Id, Context> | undefined;
      const nested: boolean[] = [];
      const { manager, context } = setup({
        brush: {
          canActivate: () => {
            if (target) nested.push(target.activate("zoom"));
            return true;
          },
        },
      });
      target = manager;
      expect(manager[method]("brush")).toBe(true);
      expect(nested.length).toBeGreaterThan(0);
      expect(nested).not.toContain(true);
      expect(context.log).not.toContain("enter:zoom");
    },
  );

  it("does not push a temporary tool once onSuspend disposes", () => {
    let target: ToolsetManager<Id, Context> | undefined;
    const { manager, context } = setup({ select: { onSuspend: () => target?.dispose() } });
    target = manager;
    expect(manager.pushTemporary("pan")).toBe(false);
    expect(context.log).not.toContain("enter:pan");
  });

  it("tolerates keyboard events without a key", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    // jsdom reports listener errors on the window instead of throwing from dispatchEvent.
    const errors = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener("error", errors);
    for (const type of ["keydown", "keyup"]) {
      window.dispatchEvent(new Event(type));
      const event = new KeyboardEvent(type);
      Object.defineProperty(event, "key", { value: undefined });
      window.dispatchEvent(event);
    }
    window.removeEventListener("error", errors);
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("R2 L4 and ECC-R2-03", () => {
  it("accepts typed array snapshots", () => {
    let value = new Uint8Array([1]);
    const emitter = new StoreEmitter(() => value, false);
    value = new Uint8Array([2]);
    emitter.invalidate();
    expect(emitter.getSnapshot()).toBe(value);
  });

  it("rejects the handle even if abort() throws", async () => {
    vi.stubGlobal("AbortController", class {
      signal = { aborted: false };
      abort() { throw new Error("abort"); }
    });
    const queue = new PriorityCommandQueue({ autoStart: false });
    const handle = queue.enqueue({ execute: () => 1 });
    expect(() => handle.cancel()).toThrow("abort");
    await expect(handle.promise).rejects.toBeInstanceOf(CommandCancelledError);
  });
});

describe("R3 M1, L1, and L2", () => {
  it("subscribes via onBeforeMount in a non-DOM custom Vue renderer without window", () => {
    vi.stubGlobal("window", undefined);
    let value = 1;
    let listeners = 0;
    const emitter = new StoreEmitter(() => value, false);
    const store: ExternalStore<number> = {
      getSnapshot: () => emitter.getSnapshot(),
      subscribe: (listener) => {
        listeners += 1;
        const unsub = emitter.subscribe(listener);
        return () => {
          listeners -= 1;
          unsub();
        };
      },
    };
    const noop = () => {};
    const { createApp: createCustomApp } = createRenderer<object, object>({
      patchProp: noop,
      insert: noop,
      remove: noop,
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText: noop,
      setElementText: noop,
      parentNode: () => null,
      nextSibling: () => null,
    });
    let refSnapshot: { readonly value: number } | undefined;
    const app = createCustomApp({
      setup() {
        refSnapshot = useExternalStore(store);
        return () => h("div");
      },
    });
    app.mount({});
    expect(listeners).toBe(1);
    expect(refSnapshot?.value).toBe(1);
    value = 2;
    emitter.invalidate();
    expect(refSnapshot?.value).toBe(2);
    app.unmount();
    expect(listeners).toBe(0);
  });

  it("stops remaining popReleased and base onResume hooks once onExit disposes", () => {
    let target: ToolsetManager<Id, Context> | undefined;
    const { manager, context } = setup({
      select: { onResume: () => context.log.push("resume:select") },
      pan: {
        holdShortcut: "space",
        onExit: () => context.log.push("exit:pan"),
      },
      zoom: {
        onExit: () => {
          context.log.push("exit:zoom");
          target?.dispose();
        },
      },
    });
    target = manager;
    manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.pushTemporary("zoom")).toBe(true);
    // Release pan while zoom is on top so pan is marked released.
    key(window, "keyup", { key: " ", code: "Space" });
    context.log.length = 0;
    expect(manager.popTemporary()).toBe("zoom");
    expect(context.log).toEqual(["exit:zoom"]);
  });

  it("pops a held tool released during pushTemporary rollback onResume", () => {
    const { manager } = setup({
      pan: {
        holdShortcut: "space",
        onResume: () => {
          window.dispatchEvent(new Event("blur"));
        },
      },
      zoom: {
        onEnter: () => {
          throw new Error("enter failed");
        },
      },
    });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.getSnapshot().activeTool).toBe("pan");
    expect(() => manager.pushTemporary("zoom")).toThrow("enter failed");
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });
});

describe("R4 ECC-R4-01 through ECC-R4-05", () => {
  it("does not leak when a child effectScope stops before component mount without window", () => {
    vi.stubGlobal("window", undefined);
    let value = 1;
    let listeners = 0;
    const emitter = new StoreEmitter(() => value, false);
    const store: ExternalStore<number> = {
      getSnapshot: () => emitter.getSnapshot(),
      subscribe: (listener) => {
        listeners += 1;
        const unsub = emitter.subscribe(listener);
        return () => {
          listeners -= 1;
          unsub();
        };
      },
    };
    const noop = () => {};
    const { createApp: createCustomApp } = createRenderer<object, object>({
      patchProp: noop,
      insert: noop,
      remove: noop,
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText: noop,
      setElementText: noop,
      parentNode: () => null,
      nextSibling: () => null,
    });
    const app = createCustomApp({
      setup() {
        const child = effectScope();
        child.run(() => useExternalStore(store));
        child.stop();
        return () => h("div");
      },
    });
    app.mount({});
    expect(listeners).toBe(0);
    app.unmount();
    expect(listeners).toBe(0);
  });

  it("subscribes immediately when called inside onMounted in a non-DOM custom renderer", () => {
    vi.stubGlobal("window", undefined);
    let value = 1;
    let listeners = 0;
    const emitter = new StoreEmitter(() => value, false);
    const store: ExternalStore<number> = {
      getSnapshot: () => emitter.getSnapshot(),
      subscribe: (listener) => {
        listeners += 1;
        const unsub = emitter.subscribe(listener);
        return () => {
          listeners -= 1;
          unsub();
        };
      },
    };
    const noop = () => {};
    const { createApp: createCustomApp } = createRenderer<object, object>({
      patchProp: noop,
      insert: noop,
      remove: noop,
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText: noop,
      setElementText: noop,
      parentNode: () => null,
      nextSibling: () => null,
    });
    let mountedRef: { readonly value: number } | undefined;
    const app = createCustomApp({
      setup() {
        onMounted(() => {
          mountedRef = useExternalStore(store);
        });
        return () => h("div");
      },
    });
    app.mount({});
    expect(listeners).toBe(1);
    expect(mountedRef?.value).toBe(1);
    value = 2;
    emitter.invalidate();
    expect(mountedRef?.value).toBe(2);
    app.unmount();
    expect(listeners).toBe(0);
  });

  it("does not call onResume during pushTemporary rollback if onEnter disposed first", () => {
    let target: ToolsetManager<Id, Context> | undefined;
    const { manager, context } = setup({
      select: { onResume: () => context.log.push("resume:select") },
      zoom: {
        onEnter: () => {
          target?.dispose();
          throw new Error("enter failed after dispose");
        },
      },
    });
    target = manager;
    expect(() => manager.pushTemporary("zoom")).toThrow("enter failed after dispose");
    expect(context.log).not.toContain("resume:select");
  });

  it("stops remaining activate() hooks and baseTool change when an onExit disposes", () => {
    let target: ToolsetManager<Id, Context> | undefined;
    const { manager, context } = setup({
      select: { onExit: () => context.log.push("exit:select") },
      pan: {
        onExit: () => {
          context.log.push("exit:pan");
          target?.dispose();
        },
      },
      brush: { onEnter: () => context.log.push("enter:brush") },
    });
    target = manager;
    expect(manager.pushTemporary("pan")).toBe(true);
    context.log.length = 0;
    expect(manager.activate("brush")).toBe(false);
    expect(context.log).toEqual(["exit:pan"]);
    expect(manager.getSnapshot().baseTool).toBe("select");
  });

  it("pops a held tool released while onSuspend throws", () => {
    const { manager } = setup({
      pan: {
        holdShortcut: "space",
        onSuspend: () => {
          window.dispatchEvent(new Event("blur"));
          throw new Error("suspend failed");
        },
      },
    });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.getSnapshot().activeTool).toBe("pan");
    expect(() => manager.pushTemporary("zoom")).toThrow("suspend failed");
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });
});

describe("R5 ECC-R5-01 through ECC-R5-03", () => {
  it("flushes a held tool released inside canActivate when guard returns false or throws", () => {
    const { manager } = setup({
      pan: { holdShortcut: "space" },
      zoom: {
        canActivate: () => {
          window.dispatchEvent(new Event("blur"));
          return false;
        },
      },
      brush: {
        canActivate: () => {
          window.dispatchEvent(new Event("blur"));
          throw new Error("guard failed");
        },
      },
    });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.pushTemporary("zoom")).toBe(false);
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);

    key(window, "keydown", { key: " ", code: "Space" });
    expect(() => manager.pushTemporary("brush")).toThrow("guard failed");
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);

    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.activate("zoom")).toBe(false);
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });

  it("does not run onSuspend or onExit if canActivate disposes the manager", () => {
    let target: ToolsetManager<Id, Context> | undefined;
    const { manager, context } = setup({
      select: {
        onSuspend: () => context.log.push("suspend:select"),
        onExit: () => context.log.push("exit:select"),
      },
      zoom: {
        canActivate: () => {
          target?.dispose();
          return true;
        },
      },
      brush: {
        canActivate: () => {
          target?.dispose();
          return true;
        },
      },
    });
    target = manager;
    context.log.length = 0;
    expect(manager.pushTemporary("zoom")).toBe(false);
    expect(context.log).toEqual([]);

    const second = setup({
      select: { onExit: () => second.context.log.push("exit:select") },
      brush: {
        canActivate: () => {
          second.manager.dispose();
          return true;
        },
      },
    });
    second.context.log.length = 0;
    expect(second.manager.activate("brush")).toBe(false);
    expect(second.context.log).toEqual([]);
  });

  it("finishes clear() and dispose() cleanup even if AbortController.abort() throws", async () => {
    vi.stubGlobal("AbortController", class {
      signal = { aborted: false };
      abort() { throw new Error("abort boom"); }
    });
    const queue = new PriorityCommandQueue({ autoStart: false });
    const h1 = queue.enqueue({ execute: () => 1 });
    const h2 = queue.enqueue({ execute: () => 2 });
    const drained = queue.drain();
    expect(() => queue.dispose()).toThrow();
    await expect(h1.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await expect(h2.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await expect(drained).resolves.toBeUndefined();
    expect(queue.getSnapshot().pendingCount).toBe(0);
    expect(queue.getSnapshot().runningCount).toBe(0);
  });
});

describe("R6 ECC-R6-01 through ECC-R6-05", () => {
  it("invalidates snapshot, resolves drain, and returns handle for pre-aborted signal even if abort() throws", async () => {
    vi.stubGlobal("AbortController", class {
      signal = { aborted: false };
      abort() { throw new Error("abort boom"); }
    });
    const queue = new PriorityCommandQueue({ autoStart: false });
    const h = queue.enqueue({ execute: () => 1 });
    const drained = queue.drain();
    expect(() => h.cancel()).toThrow("abort boom");
    await expect(h.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await expect(drained).resolves.toBeUndefined();
    expect(queue.getSnapshot().pendingCount).toBe(0);
    expect(queue.getSnapshot().cancelledCount).toBe(1);

    const preAborted = { aborted: true, reason: "already" } as unknown as AbortSignal;
    const h2 = queue.enqueue({ execute: () => 2, signal: preAborted });
    await expect(h2.promise).rejects.toBeInstanceOf(CommandCancelledError);
    expect(queue.getSnapshot().cancelledCount).toBe(2);
    expect(reported).toHaveBeenCalled();
  });

  it("preserves single final status and drains running command even if abort() throws before setting signal.aborted", async () => {
    vi.stubGlobal("AbortController", class {
      signal = { aborted: false };
      abort() { throw new Error("abort before flag"); }
    });
    const queue = new PriorityCommandQueue();
    let finish!: () => void;
    const h = queue.enqueue({
      id: "cmd-run",
      execute: () => new Promise<void>((resolve) => { finish = resolve; }),
    });
    await Promise.resolve();
    const drained = queue.drain();
    expect(() => h.cancel()).toThrow("abort before flag");
    await expect(h.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await expect(drained).resolves.toBeUndefined();
    finish();
    await Promise.resolve();
    await Promise.resolve();
    const snap = queue.getSnapshot();
    expect(snap.cancelledCount).toBe(1);
    expect(snap.completedCount).toBe(0);
    expect(snap.recentEvents.map((e) => e.status)).toEqual(["queued", "running", "cancelled"]);
  });

  it("flushes held tools released during direct canTransitionTo() and refresh()", async () => {
    let fireBlur = false;
    const { manager } = setup({
      pan: { holdShortcut: "space" },
      brush: {
        canActivate: () => {
          if (fireBlur) {
            fireBlur = false;
            window.dispatchEvent(new Event("blur"));
          }
          return true;
        },
      },
    });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    fireBlur = true;
    manager.canTransitionTo("brush");
    expect(manager.getSnapshot().activeTool).toBe("select");

    key(window, "keydown", { key: " ", code: "Space" });
    manager.subscribe(() => {});
    fireBlur = true;
    manager.refresh();
    expect(manager.getSnapshot().activeTool).toBe("select");
  });

  it("releases a held tool if blur fires synchronously during its onEnter", () => {
    const { manager } = setup({
      pan: {
        holdShortcut: "space",
        onEnter: () => {
          window.dispatchEvent(new Event("blur"));
        },
      },
    });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });

  it("does not nest AggregateError when dispose() encounters abort errors in both pending and running entries", async () => {
    vi.stubGlobal("AbortController", class {
      signal = { aborted: false };
      abort() { throw new Error("abort boom"); }
    });
    const queue = new PriorityCommandQueue({ concurrency: 1 });
    const h1 = queue.enqueue({ execute: () => new Promise<void>(() => {}) });
    const h2 = queue.enqueue({ execute: () => 2 });
    const h3 = queue.enqueue({ execute: () => 3 });
    await Promise.resolve();
    let caught: unknown;
    try {
      queue.dispose();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    const agg = caught as AggregateError;
    expect(agg.errors).toHaveLength(3);
    expect(agg.errors.every((e) => !(e instanceof AggregateError))).toBe(true);
    await expect(h1.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await expect(h2.promise).rejects.toBeInstanceOf(CommandCancelledError);
    await expect(h3.promise).rejects.toBeInstanceOf(CommandCancelledError);
  });
});

describe("R7 ECC-R7-01", () => {
  it("tracks concurrent pending holds in a Set so re-entrant hold keydown cannot hide release", () => {
    const { manager } = setup({
      pan: {
        holdShortcut: "space",
        onEnter: () => {
          key(window, "keydown", { key: "z", code: "KeyZ" });
          key(window, "keyup", { key: " ", code: "Space" });
        },
      },
      zoom: { holdShortcut: "z" },
    });
    manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });
});

describe("R8 ECC-R8-01", () => {
  it("stops processing keydown when stale release unbinds the shortcut listener", () => {
    let unbind: (() => void) | undefined;
    const { manager } = setup({
      pan: {
        holdShortcut: "space",
        onExit: () => {
          unbind?.();
        },
      },
    });
    unbind = manager.bindShortcuts(window);
    key(window, "keydown", { key: " ", code: "Space" });
    expect(manager.getSnapshot().activeTool).toBe("pan");

    // Simulate lost keyup followed by fresh keydown; onExit calls unbind().
    // The unbound listener must not re-enter pan or leave a stuck frame.
    const secondEvent = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(secondEvent);
    expect(secondEvent.defaultPrevented).toBe(false);
    expect(manager.getSnapshot().activeTool).toBe("select");
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });
});

describe("R9 ECC-R9-01 & ECC-R9-02", () => {
  it("aborts remaining hooks and clears availableTools if canActivate disposes during pushTemporary invalidate", () => {
    const log: string[] = [];
    let arm = false;
    let manager!: ToolsetManager<"select" | "zoom" | "brush", undefined>;
    manager = new ToolsetManager({
      context: undefined,
      initialTool: "select",
      tools: [
        {
          id: "select",
          onSuspend: () => {
            log.push("suspend:select");
            arm = true;
          },
        },
        {
          id: "zoom",
          onEnter: () => {
            log.push("enter:zoom");
          },
        },
        {
          id: "brush",
          canActivate: () => {
            if (arm) {
              arm = false;
              log.push("dispose-in-guard");
              manager.dispose();
            }
            return true;
          },
        },
      ],
    });
    manager.subscribe(() => {});
    expect(manager.pushTemporary("zoom")).toBe(false);
    expect(log).toEqual(["suspend:select", "dispose-in-guard"]);
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
    expect(manager.getSnapshot().availableTools).toEqual([]);
  });

  it("aborts remaining hooks if canActivate disposes during activate or popTemporary invalidate", () => {
    const log: string[] = [];
    let arm = false;
    let manager!: ToolsetManager<"select" | "target" | "brush", undefined>;
    manager = new ToolsetManager({
      context: undefined,
      initialTool: "select",
      tools: [
        {
          id: "select",
          onExit: () => {
            log.push("exit:select");
            arm = true;
          },
        },
        {
          id: "target",
          onEnter: () => {
            log.push("enter:target");
          },
        },
        {
          id: "brush",
          canActivate: () => {
            if (arm) {
              arm = false;
              log.push("dispose-in-guard");
              manager.dispose();
            }
            return true;
          },
        },
      ],
    });
    manager.subscribe(() => {});
    expect(manager.activate("target")).toBe(false);
    expect(log).toEqual(["exit:select", "dispose-in-guard"]);
    expect(manager.getSnapshot().availableTools).toEqual([]);

    const popLog: string[] = [];
    let armPop = false;
    let popManager!: ToolsetManager<"select" | "pan" | "brush", undefined>;
    popManager = new ToolsetManager({
      context: undefined,
      initialTool: "select",
      tools: [
        { id: "select", onResume: () => { popLog.push("resume:select"); } },
        { id: "pan", onExit: () => { popLog.push("exit:pan"); } },
        {
          id: "brush",
          canActivate: () => {
            if (armPop) {
              armPop = false;
              popLog.push("dispose-in-guard");
              popManager.dispose();
            }
            return true;
          },
        },
      ],
    });
    popManager.subscribe(() => {});
    popManager.pushTemporary("pan");
    armPop = true;
    expect(popManager.popTemporary()).toBe("pan");
    expect(popLog).toEqual(["dispose-in-guard"]);
    expect(popManager.getSnapshot().availableTools).toEqual([]);
  });

  it("skips queued-but-unstarted tx operations when the transaction callback throws", async () => {
    const history = new HistoryManager();
    const log: string[] = [];
    let queuedPromise: Promise<void> | undefined;
    await expect(
      history.transaction("outer", (tx) => {
        queuedPromise = tx.execute({
          label: "a",
          execute: () => { log.push("exec:a"); },
          undo: () => { log.push("undo:a"); },
        });
        queuedPromise.catch(() => {});
        throw new Error("outer-sync-fail");
      }),
    ).rejects.toThrow("outer-sync-fail");
    await expect(queuedPromise).rejects.toThrow("outer-sync-fail");
    expect(log).toEqual([]);
    expect(history.getSnapshot().undoCount).toBe(0);
    expect(history.getSnapshot().isDirty).toBe(false);
  });
});
