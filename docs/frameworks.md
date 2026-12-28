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
