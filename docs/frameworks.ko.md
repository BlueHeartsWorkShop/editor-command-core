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

## selector와 사용자 정의 `isEqual` (v0.2.0)

모든 훅·컴포저블·스토어 팩토리는 선택적 `selector`와 `isEqual`(기본값 `Object.is`)을 받습니다: `useExternalStore`, `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStoreWithStop`(Vue), `toSvelteStore`, `createCommandQueueStore`, `createHistoryStore`, `createToolsetStore`. 결과는 `isEqual`이 변경을 보고할 때만 다시 발행되므로, 필드 하나만 읽는 컴포넌트가 무관한 갱신에 깨어나지 않습니다. `SnapshotSelector<TSnapshot, TSelected>`와 `EqualityFn<T>` 타입은 각 어댑터 진입점에서 export 됩니다.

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

React 어댑터는 `useSyncExternalStore`에 전달하는 getter에서 스냅샷과 선택 값을 캐시합니다. 스토어, `selector`, `isEqual` 참조가 바뀌면 새 getter에서 선택 값을 다시 계산합니다. 마지막으로 커밋된 선택 값은 effect에서만 공유 ref에 기록하므로 concurrent 렌더링 중에 미확정 선택 값이 공유 상태에 반영되지 않습니다.

반복 계산을 줄이려면 모듈 수준 함수 또는 `useCallback`으로 참조를 유지하세요. selector가 매번 새 객체나 배열을 만들면 위 예제처럼 `isEqual`을 전달해 내용이 동일할 때 기존 선택 값을 재사용할 수 있습니다. `ToolsetManager.getSnapshot()`도 읽는 동안 감지한 임시 도구 해제를 microtask로 넘겨 렌더 도중 전환 훅이 실행되는 일을 피합니다.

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

selector는 알림마다 실행되고, `isEqual(이전, 다음)`이 `false`일 때만 ref에 할당합니다. 스코프 규칙은 기존과 같습니다.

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

스토어는 `isEqual(이전, 다음)`이 `false`일 때만 구독자를 호출하며, 새 구독자는 현재 선택된 값을 즉시 받습니다.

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
