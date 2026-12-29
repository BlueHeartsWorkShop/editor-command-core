import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { effectScope } from "vue";
import * as react from "../src/adapters/react";
import * as svelte from "../src/adapters/svelte";
import * as vue from "../src/adapters/vue";
import { PriorityCommandQueue } from "../src/queue/command-queue";
import { HistoryManager } from "../src/history/history-manager";
import { ToolsetManager } from "../src/toolset/toolset-manager";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(cleanup);

const command = { label: "x", execute: () => {}, undo: () => {} };

function stores() {
  return {
    queue: new PriorityCommandQueue({ autoStart: false }),
    history: new HistoryManager(),
    toolset: new ToolsetManager<"a" | "b">({
      initialTool: "a",
      tools: [{ id: "a" }, { id: "b" }],
      context: undefined,
    }),
  };
}

async function change({ queue, history, toolset }: ReturnType<typeof stores>) {
  queue.enqueue({ execute: () => {} });
  toolset.activate("b");
  await history.execute(command);
  // Let batched store notifications flush.
  await Promise.resolve();
}

describe("React adapter", () => {
  it("re-renders on store updates", async () => {
    const all = stores();
    function View() {
      const queue = react.useCommandQueue(all.queue);
      const history = react.useHistory(all.history);
      const toolset = react.useToolset(all.toolset);
      return <p>{`${queue.pendingCount},${history.undoCount},${toolset.activeTool}`}</p>;
    }
    render(<View />);
    expect(screen.getByText("0,0,a")).toBeTruthy();
    await act(() => change(all));
    expect(screen.getByText("1,1,b")).toBeTruthy();
  });
});

describe("Vue adapter", () => {
  it("updates refs and unsubscribes on scope stop", async () => {
    const all = stores();
    const scope = effectScope();
    const refs = scope.run(() => ({
      queue: vue.useCommandQueue(all.queue),
      history: vue.useHistory(all.history),
      toolset: vue.useToolset(all.toolset),
    }))!;
    await change(all);
    expect(refs.queue.value.pendingCount).toBe(1);
    expect(refs.history.value.undoCount).toBe(1);
    expect(refs.toolset.value.activeTool).toBe("b");
    scope.stop();
    all.toolset.activate("a");
    await all.history.undo();
    all.queue.enqueue({ execute: () => {} });
    await Promise.resolve();
    expect(refs.queue.value.pendingCount).toBe(1);
    expect(refs.history.value.undoCount).toBe(1);
    expect(refs.toolset.value.activeTool).toBe("b");
  });
});

describe("Svelte adapter", () => {
  it("emits immediately, on change, and stops after unsubscribe", async () => {
    const all = stores();
    const queue: number[] = [];
    const history: number[] = [];
    const toolset: string[] = [];
    const unsubscribes = [
      svelte.createCommandQueueStore(all.queue).subscribe((s) => queue.push(s.pendingCount)),
      svelte.createHistoryStore(all.history).subscribe((s) => history.push(s.undoCount)),
      svelte.createToolsetStore(all.toolset).subscribe((s) => toolset.push(s.activeTool)),
    ];
    expect([queue, history, toolset]).toEqual([[0], [0], ["a"]]);
    await change(all);
    await Promise.resolve();
    expect(queue.at(-1)).toBe(1);
    expect(history.at(-1)).toBe(1);
    expect(toolset.at(-1)).toBe("b");
    const lengths = [queue.length, history.length, toolset.length];
    for (const unsubscribe of unsubscribes) unsubscribe();
    all.toolset.activate("a");
    await all.history.undo();
    all.queue.enqueue({ execute: () => {} });
    await Promise.resolve();
    expect([queue.length, history.length, toolset.length]).toEqual(lengths);
  });
});
