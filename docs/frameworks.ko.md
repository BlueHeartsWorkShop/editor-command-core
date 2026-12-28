[English](./frameworks.md) | **한국어**

# 프레임워크

각 어댑터는 별도의 진입점입니다. 코어는 UI 프레임워크를 import하지 않으며, 어댑터는 코어를 다시 export하지 않습니다. 매니저는 `editor-command-core`에서 import하세요.

아래 예제는 다음 모듈을 공유합니다. 매니저는 렌더 함수 밖에서 한 번만 생성하세요.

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

`editor-command-core/react`는 React 18 이상이 필요하며 `useSyncExternalStore` 위에 만들어졌습니다.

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

`useExternalStore(store)`는 모든 `ExternalStore`에 사용할 수 있습니다. 서버 렌더링에서도 같은 스냅샷을 읽습니다.

## Vue 3

컴포저블은 readonly shallow ref를 반환합니다.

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

현재 effect scope가 해제되면 구독이 끝납니다. 컴포저블은 컴포넌트 `setup`이나 `effectScope` 안에서 호출하세요. scope 밖에서는 구독하지 않으므로 갱신되지 않는 현재 스냅샷을 받고 콘솔 경고가 출력됩니다. 수명을 직접 관리하려면 `{ snapshot, stop }`을 반환하는 `useExternalStoreWithStop(store)`를 사용하세요.

## Svelte 4와 5

팩토리 함수는 Svelte store 계약을 만족하는 객체를 반환하므로 `$` 자동 구독을 쓸 수 있습니다.

```svelte
<script lang="ts">
  import { createHistoryStore, createToolsetStore } from "editor-command-core/svelte";
  import { history, toolset } from "./editor";

  const historyState = createHistoryStore(history);
  const toolsetState = createToolsetStore(toolset);
</script>

<!-- Svelte 5. Svelte 4에서는 onclick 대신 on:click을 사용합니다. -->
<button disabled={!$historyState.canUndo} onclick={() => history.undo()}>
  Undo ({$toolsetState.activeTool})
</button>
```

큐에는 `createCommandQueueStore(queue)`를 사용하고, 다른 `ExternalStore`는 `toSvelteStore(store)`로 변환합니다.

## 그 밖의 프레임워크

모든 매니저는 `ExternalStore`를 구현합니다.

```ts
interface ExternalStore<TSnapshot> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): TSnapshot;
}
```

`subscribe`는 리스너를 즉시 호출하지 않으므로, 최초 스냅샷은 직접 한 번 읽으세요.

```ts
import type { ExternalStore } from "editor-command-core";

export function watch<T>(store: ExternalStore<T>, render: (snapshot: T) => void): () => void {
  const unsubscribe = store.subscribe(() => render(store.getSnapshot()));
  render(store.getSnapshot());
  return unsubscribe;
}
```

상태가 바뀌기 전까지는 같은 스냅샷 객체가 반환되므로, 동일성 비교만으로 불필요한 갱신을 건너뛸 수 있습니다.
