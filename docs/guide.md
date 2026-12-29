**English** | [한국어](./guide.ko.md)

# Guide

`editor-command-core` provides three independent managers. Use any one of them on its own.

| Manager | Responsibility |
| --- | --- |
| `PriorityCommandQueue` | Run async work in priority order. |
| `HistoryManager` | Record undoable changes. |
| `ToolsetManager` | Track which editor tool is active. |

The queue and the history are not wired together: queued commands are not recorded in history automatically.

## Installation

```sh
pnpm add editor-command-core
```

React, Vue and Svelte are optional peer dependencies. See [Frameworks](./frameworks.md).

## Quick start

```ts
import { HistoryManager, PriorityCommandQueue, ToolsetManager } from "editor-command-core";

const queue = new PriorityCommandQueue();
const history = new HistoryManager();
const toolset = new ToolsetManager({
  initialTool: "select",
  context: {},
  tools: [
    { id: "select", shortcut: "v" },
    { id: "pan", shortcut: "h", holdShortcut: "Space" },
  ],
});

let title = "Untitled";
const previous = title;
await history.execute({
  label: "Rename document",
  execute: () => { title = "Draft"; },
  undo: () => { title = previous; },
});

await queue.enqueue({ label: "Export", execute: () => title }).promise; // "Draft"
toolset.activate("pan"); // true
```

## PriorityCommandQueue

```ts
import { CommandPriority, PriorityCommandQueue } from "editor-command-core";

const queue = new PriorityCommandQueue({ concurrency: 2 });

const handle = queue.enqueue({
  label: "Render preview",
  priority: CommandPriority.LOW,
  execute: async (signal) => {
    signal.throwIfAborted();
    return "done";
  },
});

await handle.promise; // "done"
```

### Priorities

Lower numbers run first. Commands with equal priority run in the order they were enqueued. Any finite number is accepted.

| Constant | Value |
| --- | --- |
| `CommandPriority.CRITICAL` | 0 |
| `CommandPriority.HIGH` | 10 |
| `CommandPriority.NORMAL` (default) | 20 |
| `CommandPriority.LOW` | 30 |
| `CommandPriority.IDLE` | 40 |

Priority only orders pending commands. A running command is never preempted.

### Concurrency

`concurrency` (default 1) is the maximum number of commands running at once. Commands start in a microtask, so several commands enqueued in the same tick are ordered by priority before any of them starts.

### Cancellation and AbortSignal

Cancel with the handle, or pass your own `signal`.

```ts
import { CommandCancelledError } from "editor-command-core";

const controller = new AbortController();
const upload = queue.enqueue({
  signal: controller.signal,
  execute: (signal) => fetch("/api/shapes", { signal }),
});

controller.abort("user left"); // or: upload.cancel("user left")

try {
  await upload.promise;
} catch (error) {
  if (!(error instanceof CommandCancelledError)) throw error;
}
```

The promise rejects immediately, and the reason is available as `error.cause`. Cancellation is cooperative: a running command keeps its concurrency slot until `execute` settles, so pass the signal on or check it yourself.

### Coalescing

A new command replaces a **pending** command that has the same `coalesceKey`. It takes over the old queue position and the more urgent of the two priorities. A command that is already running is not affected.

```ts
import { CommandCoalescedError } from "editor-command-core";

queue.pause();
const first = queue.enqueue({ coalesceKey: "preview", execute: () => "old" });
first.promise.catch((error) => error instanceof CommandCoalescedError); // handle it
const second = queue.enqueue({ coalesceKey: "preview", execute: () => "new" });
queue.resume();
await second.promise; // "new"
```

::: warning Always handle rejections
`handle.promise` rejects when a command fails, is cancelled or is superseded. If you ignore the promise of such a command, the runtime reports an unhandled rejection. Attach a `catch` whenever cancellation or coalescing is possible.
:::

### Pause, resume, clear and drain

```ts
queue.pause();            // running commands finish; pending ones wait
queue.resume();
queue.clear("reset");     // cancels pending commands only
await queue.drain({ includeCancelled: true }); // also wait for cancelled tasks to settle
```

By default, `drain()` waits for pending commands and uncancelled running commands. Pass `includeCancelled` as above to wait for cleanup or rollback of cancelled tasks. If a paused queue still has pending commands, either form waits until you resume or clear the queue. Set `autoStart: false` to start paused.

## HistoryManager

```ts
import { HistoryManager, type HistoryCommand } from "editor-command-core";

const history = new HistoryManager({ maxDepth: 100, mergeWindowMs: 500 });
let x = 0;

const moveTo = (next: number): HistoryCommand => {
  const previous = x;
  return {
    label: "Move",
    mergeKey: "move-shape-1",
    execute: () => { x = next; },
    undo: () => { x = previous; },
  };
};
```

A command needs `label`, `execute` and `undo`. `redo` is optional; without it, redo calls `execute` again.

### Execute, undo, redo

```ts
await history.execute(moveTo(10));
await history.undo(); // x === 0
await history.redo(); // x === 10
```

All operations are serialized, so async commands never overlap. A new `execute` clears the redo stack. `undo()` and `redo()` do nothing when their stack is empty. If a command throws, the promise rejects and the stacks stay as they were.

### Transactions and rollback

```ts
await history.transaction("Align shapes", async (tx) => {
  await tx.execute(moveTo(20));
  await tx.transaction("Snap", async (nested) => {
    await nested.execute(moveTo(24));
  });
});
```

The transaction becomes one undo entry. If the callback throws, or any command inside it fails (even if you catch that error), applied commands are undone in reverse order and the transaction rejects. Catching a nested transaction's failure rolls back only that nested scope, unless the nested rollback itself fails (in which case the enclosing transaction also aborts and rolls back).

::: danger Use `tx`, not `history`
A `history` call made inside the callback is queued behind the running transaction. Awaiting it there deadlocks.
:::

::: danger Do not call `history` from a command hook
Calling `history.execute()`, `undo()`, `redo()` or `transaction()` from inside a command's `execute`, `undo` or `redo` and awaiting or returning that promise deadlocks the serialized queue.
:::

### Merging

A command is merged into the previous entry when all of these hold:

- both have the same `mergeKey`,
- it arrives within `mergeWindowMs` (default 500) of the previous one,
- the redo stack is empty.

By default the merged entry undoes with the **first** command's `undo` and redoes with the **latest** command's `redo`/`execute`. This suits commands that set an absolute value. For relative changes (such as `x += 5`), provide `mergeWith(next)` that returns a combined command.

### Savepoint: `markSaved` and `isDirty`

```ts
await saveDocument();
history.markSaved();
history.getSnapshot().isDirty; // false
```

`isDirty` compares the current position with the saved one, so undoing back to the saved state makes it `false` again. If the saved state can no longer be reached (a new branch after undo, a merge over it, or `maxDepth` trimming), `savedCursor` becomes `null` and the document stays dirty until the next `markSaved()`.

## ToolsetManager

```ts
import { ToolsetManager } from "editor-command-core";

type Tool = "select" | "rect" | "pan";

const toolset = new ToolsetManager<Tool, { readOnly: boolean }>({
  initialTool: "select",
  context: { readOnly: false },
  transitions: { rect: ["select"] },
  tools: [
    { id: "select", shortcut: "v" },
    { id: "rect", shortcut: "r", canActivate: (ctx) => !ctx.readOnly },
    { id: "pan", holdShortcut: "Space" },
  ],
});
```

### Transitions and guards

`activate(id)` switches the base tool and returns whether it did. `transitions[baseTool]` lists the allowed targets; a base tool without an entry can switch anywhere. `canActivate(ctx, from)` is a per-tool guard.

```ts
toolset.activate("rect"); // true
toolset.activate("pan");  // false: rect only allows "select"
```

Lifecycle hooks are `onEnter`, `onExit`, `onSuspend` and `onResume`. Calls that change tools from inside a hook are rejected.

### Temporary tools (PDA stack)

```ts
toolset.pushTemporary("pan"); // suspends the active tool
toolset.getSnapshot();        // { activeTool: "pan", baseTool: "rect", isTemporary: true, ... }
toolset.popTemporary();       // "pan"; "rect" resumes
```

Temporary pushes are checked by `canActivate` but not by the `transitions` table.

### Keyboard shortcuts

```ts
const unbind = toolset.bindShortcuts(window);
// later
unbind();
```

`shortcut` activates on keydown; `holdShortcut` pushes while the key is held and pops on release or window blur. Supported modifiers are `Ctrl`, `Meta`/`Cmd`, `Alt`/`Option` and `Shift`, for example `"Ctrl+K"`. Typing in `input`, `textarea`, `select` or `contenteditable` elements is ignored, as are IME composition and key repeat.

## Subscribing to state

```ts
const unsubscribe = history.subscribe(() => {
  console.log(history.getSnapshot().canUndo);
});
```

Notifications are batched in a microtask. Among the managers, only the queue exposes `batchNotifications: false` (custom `StoreEmitter` instances also accept it).

## Composition and lifecycle {#what-is-new-in-v0-2-0}

### One facade: `createEditorCore`

`EditorCore` composes queue, history, and an optional toolset. Each part accepts an existing instance or configuration for a new one. Call `createEditorCore()` for a default queue and history in headless mode. This example also configures a toolset.

```ts
import { CommandPriority, createEditorCore, type HistoryCommand } from "editor-command-core";

const editor = createEditorCore({
  queue: { concurrency: 1 },
  history: { maxDepth: 100 },
  toolset: {
    initialTool: "select",
    context: {},
    tools: [
      { id: "select", shortcut: "v" },
      { id: "pan", holdShortcut: "Space" },
    ],
  },
});

const moveNode: HistoryCommand = {
  label: "Move node",
  execute: () => { /* apply */ },
  undo: () => { /* revert */ },
};

// Runs through the queue (priority, cancellation, coalescing), then records in history.
await editor.executeQueued(moveNode, { priority: CommandPriority.HIGH }).promise;

await editor.transactionQueued("Align nodes", async (tx) => {
  await tx.execute(moveNode);
}).promise;

editor.dispose(); // toolset, queue, then history
```

### Cancelling queued history work

`executeQueued(command, options)` and `transactionQueued(label, fn, options)` pass the queue task signal to history. Pass an external signal in `options.signal` or call the handle's `cancel()` to abort the task. When using history directly, call `history.execute(command, { signal })` or `history.transaction(label, fn, { signal })`. Transaction callbacks and nested callbacks can read the signal through `tx.signal`.

This example triggers cancellation after a command has been applied, before it can commit. The queue handle rejects immediately and history rolls back the completed command. The rollback `undo` hook runs without the aborted signal.

```ts
import { CommandCancelledError, createEditorCore } from "editor-command-core";

const editor = createEditorCore();
const controller = new AbortController();
let x = 0;

const handle = editor.transactionQueued("Move shape", async (tx) => {
  await tx.execute({
    label: "Move right",
    execute(signal) {
      signal?.throwIfAborted();
      x += 10;
    },
    undo() {
      x -= 10;
    },
  });
  controller.abort();
}, { signal: controller.signal });

try {
  await handle.promise;
} catch (error) {
  if (!(error instanceof CommandCancelledError)) throw error;
}

await editor.queue.drain({ includeCancelled: true });
// x === 0, editor.history.getSnapshot().canUndo === false
editor.dispose();
```

### Telemetry and logging with `onEvent`

`onEvent` delivers frozen, typed events from the queue, history, and toolset. If a listener throws, the error goes to `onError` and delivery continues. `EditorCore` supplies a default `onError` to each new manager, and manager-specific options can override it. With no handler, the internal `reportAsyncError` uses global `reportError` or throws in a microtask. Import `EventEmitter<TEvent>` from the package root to emit your own events.

```ts
const stopQueue = editor.queue.onEvent((event) => {
  if (event.status === "failed") console.error("command failed", event.id, event.error);
  if (event.status === "completed") metrics.timing(event.label ?? event.id, event.durationMs ?? 0);
});

const stopHistory = editor.history.onEvent((event) => {
  if (event.type === "transaction:rollback") console.warn("rolled back", event.label, event.error);
  if (event.type === "execute") analytics.track("edit", { label: event.meta.label, merged: event.merged });
});

const stopToolset = editor.toolset.onEvent((event) => {
  if (event.type !== "dispose") console.debug(`${event.type}: ${event.from} -> ${event.to}`);
});

// Each onEvent returns an Unsubscribe. All listeners are removed by dispose().
```

### Resource cleanup: `command.dispose` and `onEvict`

When a command leaves history (`"depth"`, `"branch"`, `"clear"` or `"dispose"`), its optional `dispose()` runs, then `onEvict`. Use them to release object URLs, GPU buffers or other resources a command owns.

```ts
import { HistoryManager } from "editor-command-core";

const history = new HistoryManager({
  maxDepth: 50,
  onEvict: (command, reason) => console.debug("evicted", command.label, reason),
});

const url = URL.createObjectURL(blob);
await history.execute({
  label: "Import image",
  execute: () => { layer.src = url; },
  undo: () => { layer.src = ""; },
  dispose: () => URL.revokeObjectURL(url), // runs when the entry is evicted
});
```

Eviction hook errors go to the configured error handler and history continues. If a rollback or recovery step fails, the rejection is a `RollbackFailureError` (`code === "ROLLBACK_FAILURE"`), meaning the document may no longer match the history cursor.

### Standalone shortcuts

`bindShortcuts` is the engine behind `ToolsetManager.bindShortcuts`, usable without a toolset. Typing in editable fields, IME composition, key repeat and Space on buttons or links are ignored.

```ts
import { bindShortcuts } from "editor-command-core";

const unbind = bindShortcuts(window, [
  { shortcut: "Ctrl+Z", onPress: () => void history.undo() },
  {
    shortcut: "Space",
    hold: true,
    onHoldStart: () => { canvas.style.cursor = "grab"; },
    onHoldEnd: () => { canvas.style.cursor = ""; },
  },
]);

unbind(); // removes listeners and ends any active hold
```

## Cleanup and `Symbol.dispose`

Every manager has `dispose()` and implements `Symbol.dispose`.

```ts
{
  using queue = new PriorityCommandQueue();
  queue.enqueue({ execute: () => 1 });
  await queue.drain();
} // queue.dispose() runs here
```

`using` requires TypeScript 5.2+ and a runtime or build step that supports it; otherwise call `dispose()`.

| Manager | Effect of `dispose()` |
| --- | --- |
| `PriorityCommandQueue` | Cancels pending and running commands; later `enqueue` throws. |
| `HistoryManager` | Later and not-yet-started operations reject. |
| `ToolsetManager` | Unbinds shortcuts and drops listeners. |
| `EditorCore` | Disposes the toolset if present, then the queue and history. Collected errors are rethrown (`AggregateError` if several). |

## Troubleshooting & Recipes

### Shortcut conflicts (`Ctrl+Z` vs `Ctrl+Shift+Z`)

`matchesShortcut` rejects unexpected `Shift` for alphanumeric and named keys (e.g. `Ctrl+Shift+Z` will not match `Ctrl+Z`, and `Shift+V` will not match `v`). Shifted punctuation such as `"?"` or `"+"` still matches normally, and IME composition (`isComposing`, `key === "Process"`, or `keyCode === 229`) is ignored automatically.

```ts
bindShortcuts(window, [
  { shortcut: "Ctrl+Z", onPress: () => void history.undo() },
  { shortcut: "Ctrl+Shift+Z", onPress: () => void history.redo() },
]);
```

### Handling `RollbackFailureError`

When an undo/redo recovery step throws inside `HistoryManager`, the promise rejects with `RollbackFailureError` (`code === "ROLLBACK_FAILURE"`) and sets `savedCursor` to `null`. Reload or resync document state from your source of truth before calling `markSaved()` again.

```ts
import { RollbackFailureError } from "editor-command-core";

try {
  await history.transaction("Batch edit", async (tx) => {
    await tx.execute(cmd);
  });
} catch (error) {
  if (error instanceof RollbackFailureError) {
    console.error("Recovery failed; document may be out of sync:", error.errors);
  }
}
```

### Queue event telemetry with `maxEventLog: 0`

Set `maxEventLog: 0` when you stream events externally via `queue.onEvent(...)` and do not need snapshots to retain `recentEvents` in memory.

### Dynamic `ToolsetManager` guards

The constructor calls the initial tool’s `onEnter`. The `canActivate` checks for `availableTools` run when the snapshot is computed, so shared context can be initialized in `onEnter`. After changing external `context`, call `toolset.refresh()` to refresh the snapshot.

## Next

- [Frameworks](./frameworks.md)
- [Architecture](./architecture.md)
- [Comparison](./comparison.md)
- [API Reference](./api.md)
