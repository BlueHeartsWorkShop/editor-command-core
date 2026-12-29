import { afterEach, describe, expect, it } from "vitest";
import { DISPOSE_SYMBOL } from "../src/core/store";
import { ToolsetManager, type ToolDefinition } from "../src/toolset/toolset-manager";

type Id = "select" | "brush" | "pan" | "zoom";
interface Context { log: string[]; locked: boolean; }

const created: ToolsetManager<Id, Context>[] = [];
afterEach(() => {
  for (const manager of created.splice(0)) manager.dispose();
  document.body.innerHTML = "";
});

function setup() {
  const context: Context = { log: [], locked: false };
  const tool = (id: Id, extra: Partial<ToolDefinition<Id, Context>> = {}) => ({
    id,
    onEnter: (c: Context) => { c.log.push(`enter:${id}`); },
    onExit: (c: Context) => { c.log.push(`exit:${id}`); },
    onSuspend: (c: Context) => { c.log.push(`suspend:${id}`); },
    onResume: (c: Context) => { c.log.push(`resume:${id}`); },
    ...extra,
  });
  const manager = new ToolsetManager<Id, Context>({
    initialTool: "select",
    context,
    transitions: { brush: ["select"] },
    tools: [
      tool("select", { shortcut: "v" }),
      tool("brush", { shortcut: "b", canActivate: (c) => !c.locked }),
      tool("pan", { holdShortcut: "Space" }),
      tool("zoom", { holdShortcut: "z", shortcut: "Ctrl+K" }),
    ],
  });
  created.push(manager);
  return { manager, context };
}

function key(target: EventTarget, type: "keydown" | "keyup", init: KeyboardEventInit) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const space = { key: " ", code: "Space" };
const z = { key: "z", code: "KeyZ" };

describe("ToolsetManager", () => {
  it("enters the initial tool", () => {
    const { manager, context } = setup();
    expect(context.log).toEqual(["enter:select"]);
    expect(manager.getSnapshot()).toMatchObject({ activeTool: "select", isTemporary: false });
    expect(manager.getTool("pan")?.holdShortcut).toBe("Space");
  });

  it("rejects an unknown initial tool", () => {
    expect(() => new ToolsetManager<Id>({ initialTool: "pan", tools: [], context: null }))
      .toThrow("Unknown initial tool");
  });

  it("activates with exit/enter and ignores the current tool", () => {
    const { manager, context } = setup();
    expect(manager.activate("select")).toBe(false);
    expect(manager.activate("brush")).toBe(true);
    expect(context.log).toEqual(["enter:select", "exit:select", "enter:brush"]);
  });

  it("blocks transitions outside the table and failing guards", () => {
    const { manager, context } = setup();
    context.locked = true;
    expect(manager.activate("brush")).toBe(false);
    context.locked = false;
    manager.activate("brush");
    expect(manager.canTransitionTo("zoom")).toBe(false);
    expect(manager.activate("zoom")).toBe(false);
    expect(manager.getSnapshot().availableTools).toEqual(["select", "brush"]);
  });

  it("nests temporary tools", () => {
    const { manager, context } = setup();
    expect(manager.popTemporary()).toBeUndefined();
    expect(manager.pushTemporary("pan")).toBe(true);
    expect(manager.pushTemporary("pan")).toBe(false);
    expect(manager.pushTemporary("zoom")).toBe(true);
    expect(manager.getSnapshot().temporaryStack).toEqual(["pan", "zoom"]);
    expect(manager.popTemporary()).toBe("zoom");
    expect(manager.popTemporary()).toBe("pan");
    expect(context.log.slice(1)).toEqual([
      "suspend:select", "enter:pan", "suspend:pan", "enter:zoom",
      "exit:zoom", "resume:pan", "exit:pan", "resume:select",
    ]);
  });

  it("unwinds temporaries in LIFO order on activate", () => {
    const { manager, context } = setup();
    manager.pushTemporary("pan");
    manager.pushTemporary("zoom");
    context.log.length = 0;
    expect(manager.activate("brush")).toBe(true);
    expect(context.log).toEqual(["exit:zoom", "exit:pan", "exit:select", "enter:brush"]);
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });

  it("handles shortcuts, respecting modifiers and repeat", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    key(window, "keydown", { key: "b", repeat: true });
    key(window, "keydown", { key: "b", ctrlKey: true });
    expect(manager.getSnapshot().activeTool).toBe("select");
    key(window, "keydown", { key: "B", code: "KeyB" });
    expect(manager.getSnapshot().activeTool).toBe("brush");
    key(window, "keydown", { key: "v" });
    expect(key(window, "keydown", { key: "k", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(manager.getSnapshot().activeTool).toBe("zoom");
  });

  it("falls back to the physical key for non-Latin layouts", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    key(window, "keydown", { key: "ㅠ", code: "KeyB" });
    expect(manager.getSnapshot().activeTool).toBe("brush");
  });

  it("holds a tool while Space is pressed", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    expect(key(window, "keydown", space).defaultPrevented).toBe(true);
    expect(manager.getSnapshot().activeTool).toBe("pan");
    expect(key(window, "keydown", { ...space, repeat: true }).defaultPrevented).toBe(true);
    expect(manager.getSnapshot().temporaryStack).toEqual(["pan"]);
    key(window, "keyup", space);
    expect(manager.getSnapshot().activeTool).toBe("select");
  });

  it("copes with out-of-order hold releases", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    key(window, "keydown", space);
    key(window, "keydown", z);
    key(window, "keyup", space);
    expect(manager.getSnapshot().temporaryStack).toEqual(["pan", "zoom"]);
    key(window, "keyup", z);
    expect(manager.getSnapshot().temporaryStack).toEqual([]);
  });

  it("ignores editable elements", () => {
    const { manager } = setup();
    manager.bindShortcuts(document);
    document.body.innerHTML =
      '<input><textarea></textarea><select></select><div contenteditable="true"><b></b></div>';
    const elements = Array.from(document.body.querySelectorAll("input, textarea, select, b"));
    expect(elements).toHaveLength(4);
    for (const element of elements) {
      key(element, "keydown", { key: "b" });
      key(element, "keydown", space);
    }
    expect(manager.getSnapshot()).toMatchObject({ activeTool: "select", isTemporary: false });
  });

  it("unwinds held tools on blur and unbind", () => {
    const { manager } = setup();
    const unbind = manager.bindShortcuts(document);
    key(document, "keydown", space);
    window.dispatchEvent(new Event("blur"));
    expect(manager.getSnapshot().activeTool).toBe("select");
    key(document, "keydown", space);
    unbind();
    expect(manager.getSnapshot().activeTool).toBe("select");
    key(document, "keydown", { key: "b" });
    expect(manager.getSnapshot().activeTool).toBe("select");
  });

  it("stops after Symbol.dispose", () => {
    const { manager } = setup();
    manager.bindShortcuts(window);
    manager[DISPOSE_SYMBOL]();
    key(window, "keydown", { key: "b" });
    expect(manager.activate("brush")).toBe(false);
    expect(manager.pushTemporary("pan")).toBe(false);
    expect(manager.getSnapshot().activeTool).toBe("select");
  });
});
