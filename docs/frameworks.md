**English** | [한국어](./frameworks.ko.md)

# Frameworks

Each adapter is a separate entry point. The core never imports a UI framework, and adapters do not re-export the core: import managers from `editor-command-core`.

The examples share this module. Create managers once, outside render functions.

```ts
// editor.ts
import { HistoryManager, PriorityCommandQueue, ToolsetManager } from "editor-command-core";

export const queue = new PriorityCommandQueue();
export const history = new HistoryManager();
export const toolset = new ToolsetManager({
  initialTool: "select",
  context: {},
  tools: [{ id: "select" }, { id: "pan" }],
});
```

## React

`editor-command-core/react` requires React 18 or later and is built on `useSyncExternalStore`.

```tsx
import { useCommandQueue, useHistory, useToolset } from "editor-command-core/react";
import { history, queue, toolset } from "./editor";

export function StatusBar() {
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

`useExternalStore(store)` works with any `ExternalStore`. During server rendering it reads the same snapshot.

## Vue 3

The composables return readonly shallow refs.

```vue
<script setup lang="ts">
import { useCommandQueue, useHistory, useToolset } from "editor-command-core/vue";
import { history, queue, toolset } from "./editor";

const queueState = useCommandQueue(queue);
const historyState = useHistory(history);
const toolsetState = useToolset(toolset);
</script>

<template>
  <button :disabled="!historyState.canUndo" @click="history.undo()">
    Undo ({{ toolsetState.activeTool }}, {{ queueState.pendingCount }} pending)
  </button>
</template>
```

Subscriptions end when the current effect scope is disposed. Call the composables inside a component `setup` or an `effectScope`. Outside a scope they do not subscribe: you get the current snapshot, which never updates, and a console warning. To manage the lifetime yourself, use `useExternalStoreWithStop(store)`, which returns `{ snapshot, stop }`.

## Svelte 4 and 5

The factories return objects that satisfy the Svelte store contract, so `$` auto-subscription works.

```svelte
<script lang="ts">
  import { createHistoryStore, createToolsetStore } from "editor-command-core/svelte";
  import { history, toolset } from "./editor";

  const historyState = createHistoryStore(history);
  const toolsetState = createToolsetStore(toolset);
</script>

<!-- Svelte 5. In Svelte 4, write on:click instead of onclick. -->
<button disabled={!$historyState.canUndo} onclick={() => history.undo()}>
  Undo ({$toolsetState.activeTool})
</button>
```

`createCommandQueueStore(queue)` is the queue equivalent, and `toSvelteStore(store)` adapts any `ExternalStore`.

## Selectors and custom `isEqual` (v0.2.0)

Every hook, composable and store factory takes an optional `selector` and `isEqual` (default `Object.is`): `useExternalStore`, `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStoreWithStop` (Vue), `toSvelteStore`, `createCommandQueueStore`, `createHistoryStore` and `createToolsetStore`. The result is only republished when `isEqual` reports a change, so components that read one field are not woken by unrelated updates. The types `SnapshotSelector<TSnapshot, TSelected>` and `EqualityFn<T>` are exported from each adapter entry point.

### React

```tsx
import { useCallback } from "react";
import type { CommandQueueSnapshot, HistorySnapshot } from "editor-command-core";
import { useCommandQueue, useHistory } from "editor-command-core/react";
import { history, queue } from "./editor";

// Module-level selector: a stable reference.
const selectCanUndo = (s: HistorySnapshot) => s.canUndo;

const shallowEqual = (a: { pending: number; running: number }, b: { pending: number; running: number }) =>
  a.pending === b.pending && a.running === b.running;

export function Toolbar() {
  const canUndo = useHistory(history, selectCanUndo); // re-renders only when canUndo changes

  // A stable selector reference avoids recomputing on every render.
  const select = useCallback(
    (s: CommandQueueSnapshot) => ({ pending: s.pendingCount, running: s.runningCount }),
    [],
  );
  const { pending, running } = useCommandQueue(queue, select, shallowEqual);

  return <button disabled={!canUndo}>Undo ({pending} pending, {running} running)</button>;
}
```

The React adapter caches snapshots and selections inside the getter passed to `useSyncExternalStore`. Changing the store, `selector`, or `isEqual` reference creates a new getter that recomputes the selection. The adapter writes the last committed selection to a shared ref only in an effect, so speculative reads during concurrent rendering stay local to the getter.

Use module-level functions or `useCallback` to keep references stable and reduce recomputation. If a selector creates a fresh object or array, pass an `isEqual` as in the example to reuse the previous selection when its contents are equal. Likewise, `ToolsetManager.getSnapshot()` defers pending temporary-tool releases detected during reads to a microtask, keeping transition hooks outside render.

### Vue 3

```vue
<script setup lang="ts">
import { useCommandQueue, useHistory } from "editor-command-core/vue";
import { history, queue } from "./editor";

const canUndo = useHistory(history, (s) => s.canUndo);   // Readonly<ShallowRef<boolean>>
const counts = useCommandQueue(
  queue,
  (s) => ({ pending: s.pendingCount, running: s.runningCount }),
  (a, b) => a.pending === b.pending && a.running === b.running,
);
</script>

<template>
  <button :disabled="!canUndo">Undo ({{ counts.pending }} pending)</button>
</template>
```

The selector runs on each notification, and the ref is only assigned when `isEqual(previous, next)` is `false`. The usual scope rules still apply.

### Svelte

```svelte
<script lang="ts">
  import { createCommandQueueStore, createHistoryStore } from "editor-command-core/svelte";
  import { history, queue } from "./editor";

  const canUndo = createHistoryStore(history, (s) => s.canUndo);
  const counts = createCommandQueueStore(
    queue,
    (s) => ({ pending: s.pendingCount, running: s.runningCount }),
    (a, b) => a.pending === b.pending && a.running === b.running,
  );
</script>

<button disabled={!$canUndo}>Undo ({$counts.pending} pending)</button>
```

The store only calls its subscribers when `isEqual(previous, next)` is `false`; a new subscriber receives the current selected value immediately.

## Any other framework

Every manager implements `ExternalStore`:

```ts
interface ExternalStore<TSnapshot> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): TSnapshot;
}
```

`subscribe` does not call the listener immediately, so read the snapshot once yourself.

```ts
import type { ExternalStore } from "editor-command-core";

export function watch<T>(store: ExternalStore<T>, render: (snapshot: T) => void): () => void {
  const unsubscribe = store.subscribe(() => render(store.getSnapshot()));
  render(store.getSnapshot());
  return unsubscribe;
}
```

The same snapshot object is returned until the state changes, so identity comparison is enough to skip updates.
