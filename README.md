**English** | [한국어](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/README.ko.md)

# editor-command-core

[![npm](https://img.shields.io/npm/v/editor-command-core.svg)](https://www.npmjs.com/package/editor-command-core)
[![CI](https://github.com/BlueHeartsWorkShop/editor-command-core/actions/workflows/ci.yml/badge.svg)](https://github.com/BlueHeartsWorkShop/editor-command-core/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/LICENSE)
![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen.svg)
![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)

A zero-dependency TypeScript core for building editors: a priority async command queue, transactional undo/redo, and a small tool state machine. It is rendering-agnostic and ships optional adapters for React, Vue 3 and Svelte.

**[Documentation Site](https://blueheartsworkshop.github.io/editor-command-core/)** · **[Live Demo](https://blueheartsworkshop.github.io/editor-command-core/demo/)**

## The three pillars

| Module | What it does |
| --- | --- |
| `PriorityCommandQueue` (on `IndexedBinaryHeap`) | Runs async commands by priority with a concurrency limit, key-based coalescing, `AbortSignal` cancellation, pause/resume and an event log. |
| `HistoryManager` | Serialized undo/redo with atomic transactions (automatic rollback), time-windowed merging and a saved-state marker. |
| `ToolsetManager` | A lightweight PDA/FSM: one base tool plus a stack of temporary tools, with press and hold keyboard shortcuts. |

All three expose `subscribe()` and `getSnapshot()`, so they work as external stores in any UI layer. Store notifications are batched in a microtask by default.

## What's new in v0.3.0

- **Headless `EditorCore`** composes queue and history without requiring tool definitions.
- **Cancellation propagation** passes the queue's `AbortSignal` into history through `executeQueued` and `transactionQueued`. Cancellation before commit rolls back successfully executed commands. Use `drain({ includeCancelled: true })` to wait for cancelled work to settle.
- **Events and error handling** include the root export `EventEmitter<TEvent>` and an optional `onError` on `StoreEmitter`, each manager, and `EditorCore`.
- **Snapshots** are lazy across all three managers. Each history stack and the queue's recent-events array are rebuilt only when their contents change. Toolset snapshot reads defer pending releases to a microtask, and the React adapter tracks `selector` and `isEqual` without mutating shared refs during render.
- **Internal modules** are grouped by responsibility under `src/`. The package exposes `.`, `./react`, `./vue`, and `./svelte` and declares `sideEffects: false`.

```ts
import { createEditorCore } from "editor-command-core";

const editor = createEditorCore({
  history: { maxDepth: 100, onEvict: (command, reason) => console.debug(command.label, reason) },
  onError: (error) => console.error(error),
});

editor.queue.onEvent((event) => console.debug(event.status, event.id));
await editor.executeQueued({ label: "Edit", execute() {}, undo() {} }).promise;
editor.dispose();
```

See the [Guide](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/guide.md), [API Reference](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/api.md) and [Changelog](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CHANGELOG.md).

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

Options: `concurrency` (1), `maxEventLog` (50), `autoStart` (true), `batchNotifications` (true), `onError`.

| Member | Description |
| --- | --- |
| `enqueue(command)` | Returns `{ id, promise, cancel }`. A command has `execute(signal)` and optional `id`, `label`, `priority`, `coalesceKey`, `signal`. |
| `pause()` / `resume()` | Stop or restart picking up pending commands. |
| `clear(reason?)` | Cancels pending commands. |
| `drain(options?)` | Waits for pending commands and uncancelled running commands. Set `includeCancelled: true` to wait for cancelled tasks to settle as well. |
| `getSnapshot()` | Counts, `isPaused`, `isIdle`, `recentEvents`. |
| `dispose()` | Cancels everything and releases listeners. |

Priorities (lower runs first): `CRITICAL` 0, `HIGH` 10, `NORMAL` 20, `LOW` 30, `IDLE` 40.

### `HistoryManager`

Options: `maxDepth` (Infinity), `mergeWindowMs` (500), `onEvict`, `onError`.

| Member | Description |
| --- | --- |
| `execute(command, options?)` | Runs and records `{ label, execute, undo, redo?, mergeKey?, mergeWith?, dispose? }`. Pass `options.signal` to enable cancellation. |
| `undo()` / `redo()` | Returns a promise; operations are serialized. |
| `transaction(label, fn, options?)` | Records `tx.execute` calls as one entry; supports nested `tx.transaction` and `options.signal`. |
| `markSaved()` | Marks the current state as saved (`isDirty` becomes false). |
| `clear()` | Empties both stacks. |
| `getSnapshot()` | `canUndo`, `canRedo`, `isDirty`, `isInTransaction`, `undoStack`, `redoStack`, and more. |
| `dispose()` | Rejects later and not-yet-started operations and releases listeners. |

Inside a transaction callback use `tx`, not `history`: a `history` call is queued behind the running transaction, so awaiting it there deadlocks.

### `ToolsetManager`

Config: `initialTool`, `tools`, `context`, optional `transitions` and `onError`.

| Member | Description |
| --- | --- |
| `activate(id)` | Switches the base tool and clears the temporary stack. |
| `pushTemporary(id)` / `popTemporary()` | Suspends the active tool, then resumes it. |
| `canTransitionTo(id)` / `getTool(id)` | Queries. |
| `refresh()` | Recomputes `availableTools` and notifies subscribers after `context` changes. |
| `bindShortcuts(target)` | Binds `shortcut` and `holdShortcut`; returns an unbind function. Ignores editable fields. |
| `getSnapshot()` | `activeTool`, `baseTool`, `temporaryStack`, `isTemporary`, `availableTools`. |
| `dispose()` | Unbinds shortcuts and releases listeners. |

Tool hooks: `canActivate`, `onEnter`, `onExit`, `onSuspend`, `onResume`.

### `EditorCore`

`createEditorCore({ queue?, history?, toolset?, onError? })` returns an `EditorCore` with `queue`, `history`, optional `toolset`, `executeQueued(command, options?)`, `transactionQueued(label, fn, options?)` and `dispose()`. `onEvent(listener)` exists on all three managers. Standalone shortcut helpers: `bindShortcuts`, `parseShortcut`, `matchesShortcut`, `isEditableTarget`, `isSpaceControlTarget`, `getOwnerWindow`.

### Adapters

| Import | Exports |
| --- | --- |
| `editor-command-core/react` | `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStore` |
| `editor-command-core/vue` | `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStore`, `useExternalStoreWithStop` |
| `editor-command-core/svelte` | `createCommandQueueStore`, `createHistoryStore`, `createToolsetStore`, `toSvelteStore` |

Every adapter function accepts an optional `selector` and `isEqual`, and exports the `SnapshotSelector` and `EqualityFn` types.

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
| Arrow keys (`Shift+Arrow` 20px) / `Delete`, `Backspace` | Move or remove the focused node |

## How it compares

| Need | `editor-command-core` | Common alternatives |
| --- | --- | --- |
| Priority async queue + key coalescing | Built-in (`PriorityCommandQueue`) | [`p-queue`](https://github.com/sindresorhus/p-queue) (great for rate-limited queues; no built-in key coalescing or external store) |
| Undo/redo with async commands & nested rollback | Built-in (`HistoryManager`) | [`zundo`](https://github.com/charkour/zundo) / [`redux-undo`](https://github.com/omnidan/redux-undo) (sync state snapshots), [`immer`](https://immerjs.github.io/immer/patches/) (sync patches), [`yjs`](https://docs.yjs.dev/api/undo-manager) (CRDT multiplayer) |
| Base tool + temporary hold stack (`Space` pan) | Built-in (`ToolsetManager`) | [`xstate`](https://github.com/statelyai/xstate) (full statechart/actor engine; no built-in tool stack or shortcut bindings) |
| Complete canvas or rich-text editor | Not included (rendering-agnostic core) | [`tldraw`](https://github.com/tldraw/tldraw), [`ProseMirror`](https://prosemirror.net/), [`Lexical`](https://lexical.dev/) |

See the full [Comparison](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/comparison.md) for detailed trade-offs.

## Documentation

- [Guide](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/guide.md)
- [Frameworks](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/frameworks.md)
- [Architecture](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/architecture.md)
- [Comparison](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/comparison.md)
- [API Reference](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/api.md)
- [Releasing](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/releasing.md)
- [Changelog](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CHANGELOG.md)
- [Contributing](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CONTRIBUTING.md)
- [Security](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/SECURITY.md)

## Engineering Note

Read the full architecture deep dive and design trade-offs on the engineering blog:

- [Command Pipeline, Nested Transaction Rollback, and PDA Tool Stack](https://blueheartsworkshop.github.io/notes/editor-command-core-architecture.html)

## License

[MIT](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/LICENSE) — BlueHeartsWorkShop
