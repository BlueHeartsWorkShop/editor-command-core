import {
  CommandPriority,
  HistoryManager,
  PriorityCommandQueue,
  StoreEmitter,
  ToolsetManager,
  type HistoryCommand,
  type ToolDefinition,
} from "editor-command-core";

export type ToolId = "select" | "rect" | "circle" | "pan";
export type ShapeKind = "rect" | "circle";

export interface Point {
  x: number;
  y: number;
}

/** A shape described by its top-left corner and bounding box. */
export interface ShapeNode extends Point {
  id: string;
  label: string;
  kind: ShapeKind;
  width: number;
  height: number;
}

export const TOOLS: readonly (ToolDefinition<ToolId, EditorContext> & {
  label: string;
  hint: string;
})[] = [
  { id: "select", label: "Select", hint: "V", shortcut: "v" },
  { id: "rect", label: "Rectangle", hint: "R", shortcut: "r" },
  { id: "circle", label: "Circle", hint: "C", shortcut: "c" },
  { id: "pan", label: "Pan", hint: "H / hold Space", shortcut: "h", holdShortcut: "Space" },
];

export const PRIORITY_NAMES = Object.keys(CommandPriority) as (keyof typeof CommandPriority)[];

export function priorityName(value: number): string {
  return PRIORITY_NAMES.find((name) => CommandPriority[name] === value) ?? String(value);
}

interface MoveCommand extends HistoryCommand {
  to: Point;
}

interface EditorContext {
  notify(message: string): void;
}

/** A minimal synchronous external store, so React can read values that commands mutate. */
function createValue<T extends object>(initial: T) {
  let value = initial;
  const emitter = new StoreEmitter<T>(() => value, false);
  return {
    subscribe: emitter.subscribe,
    getSnapshot: emitter.getSnapshot,
    get: () => value,
    set(next: T) {
      value = next;
      emitter.invalidate();
    },
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

const SEED: ShapeNode[] = [
  { id: "n1", label: "Rectangle 1", kind: "rect", x: 60, y: 70, width: 130, height: 90 },
  { id: "n2", label: "Circle 2", kind: "circle", x: 290, y: 190, width: 100, height: 100 },
  { id: "n3", label: "Rectangle 3", kind: "rect", x: 440, y: 90, width: 100, height: 130 },
];

export function createEditor() {
  const nodes = createValue<readonly ShapeNode[]>(SEED);
  const status = createValue({ message: "Ready. Hold Space to pan temporarily." });
  const notify = (message: string) => status.set({ message });

  const history = new HistoryManager({ mergeWindowMs: 500, maxDepth: 100 });
  const queue = new PriorityCommandQueue({ concurrency: 1, maxEventLog: 60 });
  const toolset = new ToolsetManager<ToolId, EditorContext>({
    initialTool: "select",
    context: { notify },
    tools: TOOLS.map((tool) => ({
      ...tool,
      onSuspend: (context, { suspendedBy }) =>
        context.notify(`${tool.id} suspended by temporary ${suspendedBy}.`),
      onResume: (context, { resumedFrom }) =>
        context.notify(`${tool.id} resumed after ${resumedFrom}.`),
    })),
  });

  let nodeSequence = SEED.length;

  const find = (id: string) => nodes.get().find((node) => node.id === id);
  const insert = (node: ShapeNode, index = nodes.get().length) => {
    const next = nodes.get().slice();
    next.splice(index, 0, node);
    nodes.set(next);
  };
  const remove = (id: string) => nodes.set(nodes.get().filter((node) => node.id !== id));
  const place = (id: string, { x, y }: Point) =>
    nodes.set(nodes.get().map((node) => (node.id === id ? { ...node, x, y } : node)));

  const report = (error: unknown) =>
    notify(error instanceof Error ? error.message : String(error));

  /** Told just before undo/redo, so an active gesture can drop its stale baseline. */
  const rewindListeners = new Set<() => void>();
  const rewind = (step: () => Promise<void>) => {
    for (const listener of rewindListeners) listener();
    step().catch(report);
  };

  function moveCommand(
    id: string,
    from: Point,
    to: Point,
    options: { merge?: boolean; timestamp?: number } = {},
  ): MoveCommand {
    return {
      label: `Move ${find(id)?.label ?? id}`,
      mergeKey: options.merge ? `move-${id}` : undefined,
      timestamp: options.timestamp,
      to,
      execute: () => place(id, to),
      undo: () => place(id, from),
      // Keeps one flat command however many pointer moves are merged into it.
      // Only commands with the same `move-<id>` key reach this, so `next` is a MoveCommand.
      mergeWith: options.merge
        ? (next) => moveCommand(id, from, (next as MoveCommand).to, { merge: true })
        : undefined,
    };
  }

  /** Enqueues a real, abortable analysis job over the current document. */
  function enqueueJob(
    label: string,
    priority: number,
    options: { coalesceKey?: string; delayMs?: number; work?: () => string } = {},
  ) {
    const handle = queue.enqueue({
      label,
      priority,
      coalesceKey: options.coalesceKey,
      async execute(signal) {
        await sleep(options.delayMs ?? 350, signal);
        const result = options.work?.();
        if (result) notify(`${label}: ${result}`);
      },
    });
    // Coalesced and cancelled jobs reject; the event log already shows why.
    handle.promise.catch(() => {});
  }

  const jobs: Record<keyof typeof CommandPriority, { label: string; work: () => string }> = {
    CRITICAL: {
      label: "Snapshot document",
      work: () => `${JSON.stringify(nodes.get()).length} characters serialized`,
    },
    HIGH: {
      label: "Validate bounds",
      work: () =>
        `${nodes.get().filter((node) => node.x < 0 || node.y < 0).length} node(s) off-origin`,
    },
    NORMAL: {
      label: "Compute bounding box",
      work: () => {
        const list = nodes.get();
        if (list.length === 0) return "empty document";
        const width =
          Math.max(...list.map((n) => n.x + n.width)) - Math.min(...list.map((n) => n.x));
        const height =
          Math.max(...list.map((n) => n.y + n.height)) - Math.min(...list.map((n) => n.y));
        return `${Math.round(width)} × ${Math.round(height)}`;
      },
    },
    LOW: {
      label: "Measure total area",
      work: () => {
        const area = nodes.get().reduce(
          (sum, n) =>
            sum + (n.kind === "circle" ? (Math.PI * n.width * n.height) / 4 : n.width * n.height),
          0,
        );
        return `${Math.round(area)} px²`;
      },
    },
    IDLE: {
      label: "Index node labels",
      work: () => `${new Set(nodes.get().map((n) => n.label)).size} label(s) indexed`,
    },
  };

  return {
    nodes,
    status,
    history,
    queue,
    toolset,

    createNode(kind: ShapeKind, box: Point & { width: number; height: number }) {
      const number = ++nodeSequence;
      const label = `${kind === "rect" ? "Rectangle" : "Circle"} ${number}`;
      const node: ShapeNode = { id: `n${number}`, label, kind, ...box };
      history
        .execute({ label: `Create ${label}`, execute: () => insert(node), undo: () => remove(node.id) })
        .catch(report);
      return node.id;
    },

    deleteNode(id: string) {
      const index = nodes.get().findIndex((node) => node.id === id);
      const node = nodes.get()[index];
      if (!node) return;
      history
        .execute({ label: `Delete ${node.label}`, execute: () => remove(id), undo: () => insert(node, index) })
        .catch(report);
    },

    /** Consecutive moves of one node within the merge window become a single undo step. */
    moveNode(id: string, from: Point, to: Point, timestamp?: number) {
      history.execute(moveCommand(id, from, to, { merge: true, timestamp })).catch(report);
    },

    alignAndDistribute() {
      if (nodes.get().length < 2) {
        notify("Add at least two nodes to align.");
        return;
      }
      history
        .transaction("Align & Distribute Nodes", async (tx) => {
          const sorted = nodes.get().slice().sort((a, b) => a.x - b.x);
          const centers = sorted.map((n) => n.x + n.width / 2);
          const first = Math.min(...centers);
          const gap = Math.max(160, (Math.max(...centers) - first) / (sorted.length - 1));
          const middle =
            sorted.reduce((sum, n) => sum + n.y + n.height / 2, 0) / sorted.length;
          let moved = 0;
          for (const [index, node] of sorted.entries()) {
            const to = {
              x: Math.round(first + gap * index - node.width / 2),
              y: Math.round(middle - node.height / 2),
            };
            if (to.x === node.x && to.y === node.y) continue;
            await tx.execute(moveCommand(node.id, { x: node.x, y: node.y }, to));
            moved++;
          }
          return moved;
        })
        .then((moved) => notify(moved ? "Aligned as one undoable transaction." : "Already aligned."))
        .catch(report);
    },

    simulateFailingTransaction() {
      if (nodes.get().length === 0) {
        notify("Add a node first.");
        return;
      }
      history
        .transaction("Failing batch move", async (tx) => {
          for (const node of nodes.get()) {
            await tx.execute(
              moveCommand(node.id, { x: node.x, y: node.y }, { x: node.x + 40, y: node.y + 40 }),
            );
          }
          notify("Moved every node… failing in a moment.");
          await new Promise((resolve) => setTimeout(resolve, 900));
          throw new Error("Simulated failure");
        })
        .catch((error: unknown) =>
          notify(
            `${error instanceof Error ? error.message : String(error)} — transaction rolled back; nothing was recorded.`,
          ),
        );
    },

    undo: () => rewind(() => history.undo()),
    redo: () => rewind(() => history.redo()),

    onRewind(listener: () => void): () => void {
      rewindListeners.add(listener);
      return () => void rewindListeners.delete(listener);
    },

    enqueue(name: keyof typeof CommandPriority) {
      const job = jobs[name];
      enqueueJob(job.label, CommandPriority[name], { work: job.work });
    },

    burst() {
      enqueueJob("Index search terms", CommandPriority.IDLE);
      enqueueJob("Build export preview", CommandPriority.LOW);
      enqueueJob("Render thumbnail v1", CommandPriority.NORMAL, { coalesceKey: "thumbnail" });
      enqueueJob("Persist urgent snapshot", CommandPriority.CRITICAL);
      enqueueJob("Render thumbnail v2", CommandPriority.NORMAL, { coalesceKey: "thumbnail" });
      enqueueJob("Update selection outline", CommandPriority.HIGH);
    },
  };
}

export type Editor = ReturnType<typeof createEditor>;
