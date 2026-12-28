**English** | [한국어](./README.ko.md)

# editor-command-core

[![npm](https://img.shields.io/npm/v/editor-command-core.svg)](https://www.npmjs.com/package/editor-command-core)
[![CI](https://github.com/BlueHeartsWorkShop/editor-command-core/actions/workflows/ci.yml/badge.svg)](https://github.com/BlueHeartsWorkShop/editor-command-core/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen.svg)
![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)

A zero-dependency TypeScript core for building editors: a priority async command queue, transactional undo/redo, and a small tool state machine. It is rendering-agnostic and ships optional adapters for React, Vue 3 and Svelte.

**[Documentation Site](https://blueheartsworkshop.github.io/editor-command-core/)** · **[Live Demo](https://blueheartsworkshop.github.io/editor-command-core/demo/)**

## The three pillars

| Module | What it does |
| --- | --- |
| `PriorityCommandQueue` (on `BinaryHeap`) | Runs async commands by priority with a concurrency limit, key-based coalescing, `AbortSignal` cancellation, pause/resume and an event log. |
| `HistoryManager` | Serialized undo/redo with atomic transactions (automatic rollback), time-windowed merging and a saved-state marker. |
| `ToolsetManager` | A lightweight PDA/FSM: one base tool plus a stack of temporary tools, with press and hold keyboard shortcuts. |

All three expose `subscribe()` and `getSnapshot()`, so they work as external stores in any UI layer. Store notifications are batched in a microtask by default.

## Installation

```sh
pnpm add editor-command-core
```

React, Vue and Svelte are optional peer dependencies. Install only the one you use.

## Quick start

### Core

```ts
import {
  CommandPriority,
  HistoryManager,
  PriorityCommandQueue,
  ToolsetManager,
} from "editor-command-core";

// Priority queue
const queue = new PriorityCommandQueue({ concurrency: 1 });
const handle = queue.enqueue({
  label: "Render preview",
  priority: CommandPriority.LOW,
  coalesceKey: "preview", // replaces a pending command with the same key
  execute: async (signal) => {
    signal.throwIfAborted();
    return "done";
  },
});
await handle.promise; // rejects with CommandCoalescedError or CommandCancelledError
await queue.drain();

// History
const history = new HistoryManager({ mergeWindowMs: 500, maxDepth: 100 });
let x = 0;
const moveTo = (next: number) => {
  const previous = x;
  return {
    label: "Move",
    mergeKey: "move-node-1", // consecutive moves become one undo step
    execute: () => { x = next; },
    undo: () => { x = previous; },
  };
};
await history.execute(moveTo(10));
await history.undo();
await history.redo();

await history.transaction("Batch move", async (tx) => {
  await tx.execute(moveTo(20));
  await tx.execute(moveTo(30));
}); // one undo entry; if anything throws, applied commands are undone

history.markSaved();
history.getSnapshot().isDirty; // false

// Tools
const toolset = new ToolsetManager({
  initialTool: "select",
  context: {},
  tools: [
    { id: "select", shortcut: "v" },
    { id: "pan", shortcut: "h", holdShortcut: "Space" },
  ],
});
const unbind = toolset.bindShortcuts(window);
toolset.pushTemporary("pan"); // active: pan, base: select
toolset.popTemporary(); // active: select
unbind();
```

Create managers once, outside render functions.

### React

```tsx
import { HistoryManager, PriorityCommandQueue, ToolsetManager } from "editor-command-core";
import { useCommandQueue, useHistory, useToolset } from "editor-command-core/react";

const queue = new PriorityCommandQueue();
const history = new HistoryManager();
const toolset = new ToolsetManager({
  initialTool: "select",
  context: {},
  tools: [{ id: "select" }, { id: "pan" }],
});

export function Status() {
  const { pendingCount } = useCommandQueue(queue);
  const { canUndo, isDirty } = useHistory(history);
  const { activeTool } = useToolset(toolset);

  return (
    <button disabled={!canUndo} onClick={() => history.undo()}>
      Undo ({activeTool}, {pendingCount} pending{isDirty ? ", unsaved" : ""})
    </button>
  );
}
```

### Vue 3

The composables return readonly shallow refs and unsubscribe when the effect scope is disposed.

```vue
<script setup lang="ts">
import { HistoryManager } from "editor-command-core";
import { useHistory } from "editor-command-core/vue";

const history = new HistoryManager();
const snapshot = useHistory(history);
</script>

<template>
  <button :disabled="!snapshot.canUndo" @click="history.undo()">Undo</button>
</template>
```

### Svelte

The factories return readable stores.

```svelte
<script lang="ts">
  import { HistoryManager } from "editor-command-core";
  import { createHistoryStore } from "editor-command-core/svelte";

  const history = new HistoryManager();
  const snapshot = createHistoryStore(history);
</script>

<button disabled={!$snapshot.canUndo} on:click={() => history.undo()}>Undo</button>
```

## Explicit resource management (`using`)

All managers implement `Symbol.dispose`.

```ts
{
  using queue = new PriorityCommandQueue();
  queue.enqueue({ execute: () => 1 });
  await queue.drain();
} // queue.dispose() runs here
```

Disposing a queue cancels pending and running commands. `using` requires TypeScript 5.2+ and a runtime or build step that supports it; otherwise call `dispose()`.

## API summary

### `PriorityCommandQueue`

Options: `concurrency` (1), `maxEventLog` (50), `autoStart` (true), `batchNotifications` (true).

| Member | Description |
| --- | --- |
| `enqueue(command)` | Returns `{ id, promise, cancel }`. A command has `execute(signal)` and optional `id`, `label`, `priority`, `coalesceKey`, `signal`. |
| `pause()` / `resume()` | Stop or restart picking up pending commands. |
| `clear(reason?)` | Cancels pending commands. |
| `drain()` | Resolves when nothing is pending or running. |
| `getSnapshot()` | Counts, `isPaused`, `isIdle`, `recentEvents`. |
| `dispose()` | Cancels everything and releases listeners. |

Priorities (lower runs first): `CRITICAL` 0, `HIGH` 10, `NORMAL` 20, `LOW` 30, `IDLE` 40.

### `HistoryManager`

Options: `maxDepth` (Infinity), `mergeWindowMs` (500).

| Member | Description |
| --- | --- |
| `execute(command)` | Runs and records `{ label, execute, undo, redo?, mergeKey?, mergeWith? }`. |
| `undo()` / `redo()` | Returns a promise; operations are serialized. |
| `transaction(label, fn)` | Records `tx.execute` calls as one entry; supports nested `tx.transaction`. |
| `markSaved()` | Marks the current state as saved (`isDirty` becomes false). |
| `clear()` | Empties both stacks. |
| `getSnapshot()` | `canUndo`, `canRedo`, `isDirty`, `isInTransaction`, `undoStack`, `redoStack`, and more. |

Inside a transaction callback use `tx`, not `history`: a `history` call is queued behind the running transaction, so awaiting it there deadlocks.

### `ToolsetManager`

Config: `initialTool`, `tools`, `context`, optional `transitions`.

| Member | Description |
| --- | --- |
| `activate(id)` | Switches the base tool and clears the temporary stack. |
| `pushTemporary(id)` / `popTemporary()` | Suspends the active tool, then resumes it. |
| `canTransitionTo(id)` / `getTool(id)` | Queries. |
| `bindShortcuts(target)` | Binds `shortcut` and `holdShortcut`; returns an unbind function. Ignores editable fields. |
| `getSnapshot()` | `activeTool`, `baseTool`, `temporaryStack`, `isTemporary`, `availableTools`. |

Tool hooks: `canActivate`, `onEnter`, `onExit`, `onSuspend`, `onResume`.

### Adapters

| Import | Exports |
| --- | --- |
| `editor-command-core/react` | `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStore` |
| `editor-command-core/vue` | `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStore` |
| `editor-command-core/svelte` | `createCommandQueueStore`, `createHistoryStore`, `createToolsetStore`, `toSvelteStore` |

## Interactive demo

A small vector node editor built on the core and the React adapter.

```sh
pnpm install
pnpm demo:dev     # development server
pnpm demo:build   # static build in demo/dist
```

| Key | Action |
| --- | --- |
| `V` / `R` / `C` / `H` | Select, rectangle, circle, pan |
| Hold `Space` | Temporary pan |
| `Cmd/Ctrl+Z` | Undo |
| `Cmd/Ctrl+Shift+Z`, `Cmd/Ctrl+Y` | Redo |
| Arrow keys / `Delete` | Move or remove the focused node |

## Documentation

- [Guide](./docs/guide.md)
- [Frameworks](./docs/frameworks.md)
- [Architecture](./docs/architecture.md)
- [API Reference](./docs/api.md)
- [Releasing](./docs/releasing.md)
- [Changelog](./CHANGELOG.md)
- [Contributing](./CONTRIBUTING.md)
- [Security](./SECURITY.md)

## License

[MIT](./LICENSE) — BlueHeartsWorkShop
