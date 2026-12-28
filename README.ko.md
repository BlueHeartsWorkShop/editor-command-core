[English](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/README.md) | **한국어**

# editor-command-core

[![npm](https://img.shields.io/npm/v/editor-command-core.svg)](https://www.npmjs.com/package/editor-command-core)
[![CI](https://github.com/BlueHeartsWorkShop/editor-command-core/actions/workflows/ci.yml/badge.svg)](https://github.com/BlueHeartsWorkShop/editor-command-core/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/LICENSE)
![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen.svg)
![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)

에디터를 만들기 위한 의존성 없는 TypeScript 코어입니다. 우선순위 비동기 커맨드 큐, 트랜잭션 undo/redo, 작은 도구 상태 머신을 제공합니다. 렌더링 방식에 묶이지 않으며 React, Vue 3, Svelte용 선택적 어댑터가 포함됩니다.

**[문서 사이트](https://blueheartsworkshop.github.io/editor-command-core/ko/)** · **[라이브 데모](https://blueheartsworkshop.github.io/editor-command-core/demo/)**

## 세 가지 핵심

| 모듈 | 역할 |
| --- | --- |
| `PriorityCommandQueue` (`IndexedBinaryHeap` 기반) | 동시 실행 수를 제한하며 비동기 커맨드를 우선순위대로 실행합니다. 키 기반 병합(coalescing), `AbortSignal` 취소, pause/resume, 이벤트 로그를 지원합니다. |
| `HistoryManager` | 직렬화된 undo/redo, 원자적 트랜잭션(자동 롤백), 시간 창 기반 병합, 저장 지점 표시를 제공합니다. |
| `ToolsetManager` | 경량 PDA/FSM입니다. 기본 도구 하나와 임시 도구 스택, 누름·홀드 단축키를 관리합니다. |

세 클래스 모두 `subscribe()`와 `getSnapshot()`을 제공하므로 어떤 UI 계층에서도 외부 스토어로 쓸 수 있습니다. 스토어 알림은 기본적으로 microtask 단위로 묶여 전달됩니다.

## v0.2.0 새 기능

- **`EditorCore` / `createEditorCore`**: 큐, 히스토리, 도구 모음을 묶는 선택적 퍼사드. `executeQueued`, `transactionQueued`, 단일 `dispose()`를 제공합니다.
- **`IndexedBinaryHeap` + 링 버퍼**: 큐가 대기 커맨드를 키 기반 힙(조회 O(1), 갱신·삭제 O(log n))에, 이벤트 로그를 O(1) 링 버퍼에 보관합니다.
- **lazy `StoreEmitter`** (`{ lazy: true }`): 큐와 히스토리 모두 스냅샷을 읽거나 리스너에 전달할 때만 다시 만듭니다.
- **독립 단축키**: `bindShortcuts`, `parseShortcut`, `matchesShortcut`과 대상 헬퍼를 도구 모음 없이 사용할 수 있습니다.
- **타입 있는 `onEvent` 훅**: `PriorityCommandQueue`, `HistoryManager`, `ToolsetManager`.
- **자원 생명주기**: `HistoryCommand.dispose`, `HistoryManagerOptions.onEvict`, export 된 `RollbackFailureError`.
- **React / Vue / Svelte 어댑터**가 `selector`와 사용자 정의 `isEqual`을 받습니다. React에서는 selector 참조를 안정적으로 유지하세요.

```ts
import { createEditorCore } from "editor-command-core";

const editor = createEditorCore({
  history: { maxDepth: 100, onEvict: (command, reason) => console.debug(command.label, reason) },
  toolset: { initialTool: "select", context: {}, tools: [{ id: "select" }, { id: "pan" }] },
});

editor.queue.onEvent((event) => console.debug(event.status, event.id));
await editor.executeQueued({ label: "Edit", execute() {}, undo() {} }).promise;
editor.dispose();
```

[가이드](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/guide.ko.md), [API 레퍼런스](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/api.ko.md), [변경 이력](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CHANGELOG.ko.md)를 참고하세요.

## 설치

```sh
pnpm add editor-command-core
```

React, Vue, Svelte는 선택적 peer dependency입니다. 사용하는 것만 설치하면 됩니다.

## 빠른 시작

### Core

```ts
import {
  CommandPriority,
  HistoryManager,
  PriorityCommandQueue,
  ToolsetManager,
} from "editor-command-core";

// 우선순위 큐
const queue = new PriorityCommandQueue({ concurrency: 1 });
const handle = queue.enqueue({
  label: "Render preview",
  priority: CommandPriority.LOW,
  coalesceKey: "preview", // 같은 키의 대기 중 커맨드를 대체
  execute: async (signal) => {
    signal.throwIfAborted();
    return "done";
  },
});
await handle.promise; // CommandCoalescedError 또는 CommandCancelledError로 reject될 수 있음
await queue.drain();

// 히스토리
const history = new HistoryManager({ mergeWindowMs: 500, maxDepth: 100 });
let x = 0;
const moveTo = (next: number) => {
  const previous = x;
  return {
    label: "Move",
    mergeKey: "move-node-1", // 연속 이동은 undo 한 단계로 병합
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
}); // undo 항목 하나. 중간에 throw되면 적용된 커맨드를 되돌림

history.markSaved();
history.getSnapshot().isDirty; // false

// 도구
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

매니저 인스턴스는 렌더 함수 밖에서 한 번만 생성하세요.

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

컴포저블은 readonly shallow ref를 반환하며, effect scope가 해제되면 구독도 해제됩니다.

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

팩토리 함수는 readable store를 반환합니다.

```svelte
<script lang="ts">
  import { HistoryManager } from "editor-command-core";
  import { createHistoryStore } from "editor-command-core/svelte";

  const history = new HistoryManager();
  const snapshot = createHistoryStore(history);
</script>

<button disabled={!$snapshot.canUndo} on:click={() => history.undo()}>Undo</button>
```

## 명시적 자원 관리 (`using`)

모든 매니저는 `Symbol.dispose`를 구현합니다.

```ts
{
  using queue = new PriorityCommandQueue();
  queue.enqueue({ execute: () => 1 });
  await queue.drain();
} // 여기서 queue.dispose() 실행
```

큐를 dispose하면 대기 중·실행 중 커맨드가 모두 취소됩니다. `using`은 TypeScript 5.2 이상과 이를 지원하는 런타임 또는 빌드 단계가 필요합니다. 그렇지 않으면 `dispose()`를 직접 호출하세요.

## API 요약

### `PriorityCommandQueue`

옵션: `concurrency`(1), `maxEventLog`(50), `autoStart`(true), `batchNotifications`(true).

| 멤버 | 설명 |
| --- | --- |
| `enqueue(command)` | `{ id, promise, cancel }`을 반환합니다. 커맨드는 `execute(signal)`과 선택 항목 `id`, `label`, `priority`, `coalesceKey`, `signal`을 가집니다. |
| `pause()` / `resume()` | 대기 커맨드 실행을 멈추거나 재개합니다. |
| `clear(reason?)` | 대기 중인 커맨드를 취소합니다. |
| `drain()` | 대기·실행 중인 커맨드가 없으면 resolve됩니다. |
| `getSnapshot()` | 각종 카운트, `isPaused`, `isIdle`, `recentEvents`. |
| `dispose()` | 모두 취소하고 리스너를 해제합니다. |

우선순위(값이 작을수록 먼저 실행): `CRITICAL` 0, `HIGH` 10, `NORMAL` 20, `LOW` 30, `IDLE` 40.

### `HistoryManager`

옵션: `maxDepth`(Infinity), `mergeWindowMs`(500), `onEvict`.

| 멤버 | 설명 |
| --- | --- |
| `execute(command)` | `{ label, execute, undo, redo?, mergeKey?, mergeWith?, dispose? }`를 실행하고 기록합니다. |
| `undo()` / `redo()` | Promise를 반환하며 작업은 직렬화됩니다. |
| `transaction(label, fn)` | `tx.execute` 호출들을 항목 하나로 기록합니다. 중첩 `tx.transaction`을 지원합니다. |
| `markSaved()` | 현재 상태를 저장된 상태로 표시합니다(`isDirty`가 false). |
| `clear()` | 두 스택을 비웁니다. |
| `getSnapshot()` | `canUndo`, `canRedo`, `isDirty`, `isInTransaction`, `undoStack`, `redoStack` 등. |
| `dispose()` | 이후 및 미시작 작업을 reject하고 리스너를 해제합니다. |

트랜잭션 콜백 안에서는 `history`가 아니라 `tx`를 사용하세요. `history` 호출은 실행 중인 트랜잭션 뒤에 대기하므로, 콜백 안에서 await하면 교착 상태가 됩니다.

### `ToolsetManager`

설정: `initialTool`, `tools`, `context`, 선택 항목 `transitions`.

| 멤버 | 설명 |
| --- | --- |
| `activate(id)` | 기본 도구를 전환하고 임시 스택을 비웁니다. |
| `pushTemporary(id)` / `popTemporary()` | 활성 도구를 일시 중단했다가 다시 재개합니다. |
| `canTransitionTo(id)` / `getTool(id)` | 조회. |
| `refresh()` | `context` 변경 후 `availableTools`를 재계산하고 구독자에게 알립니다. |
| `bindShortcuts(target)` | `shortcut`과 `holdShortcut`을 바인딩하고 해제 함수를 반환합니다. 입력 가능한 필드는 무시합니다. |
| `getSnapshot()` | `activeTool`, `baseTool`, `temporaryStack`, `isTemporary`, `availableTools`. |
| `dispose()` | 단축키를 해제하고 리스너를 제거합니다. |

도구 훅: `canActivate`, `onEnter`, `onExit`, `onSuspend`, `onResume`.

### `EditorCore`

`createEditorCore({ queue?, history?, toolset })`는 `queue`, `history`, `toolset`, `executeQueued(command, options?)`, `transactionQueued(label, fn, options?)`, `dispose()`를 가진 `EditorCore`를 반환합니다. `onEvent(listener)`는 세 매니저 모두에 있습니다. 독립 단축키 헬퍼: `bindShortcuts`, `parseShortcut`, `matchesShortcut`, `isEditableTarget`, `isSpaceControlTarget`, `getOwnerWindow`.

### 어댑터

| import 경로 | export |
| --- | --- |
| `editor-command-core/react` | `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStore` |
| `editor-command-core/vue` | `useCommandQueue`, `useHistory`, `useToolset`, `useExternalStore`, `useExternalStoreWithStop` |
| `editor-command-core/svelte` | `createCommandQueueStore`, `createHistoryStore`, `createToolsetStore`, `toSvelteStore` |

모든 어댑터 함수는 선택적 `selector`와 `isEqual`을 받으며 `SnapshotSelector`, `EqualityFn` 타입을 export 합니다.

## 인터랙티브 데모

코어와 React 어댑터로 만든 작은 벡터 노드 에디터입니다.

```sh
pnpm install
pnpm demo:dev     # 개발 서버
pnpm demo:build   # demo/dist에 정적 빌드
```

| 키 | 동작 |
| --- | --- |
| `V` / `R` / `C` / `H` | 선택, 사각형, 원, 팬 |
| `Space` 누르고 있기 | 임시 팬 |
| `Cmd/Ctrl+Z` | 실행 취소 |
| `Cmd/Ctrl+Shift+Z`, `Cmd/Ctrl+Y` | 다시 실행 |
| 방향키 (`Shift+방향키` 20px) / `Delete`, `Backspace` | 포커스된 노드 이동·삭제 |

## 다른 라이브러리와 비교

| 요구 사항 | `editor-command-core` | 주요 대안 |
| --- | --- | --- |
| 우선순위 비동기 큐 + 키 기반 병합 | 내장 (`PriorityCommandQueue`) | [`p-queue`](https://github.com/sindresorhus/p-queue) (속도 제한 큐에 강점, 키 병합·외부 스토어 미내장) |
| 비동기 커맨드·중첩 롤백 undo/redo | 내장 (`HistoryManager`) | [`zundo`](https://github.com/charkour/zundo) / [`redux-undo`](https://github.com/omnidan/redux-undo) (동기 상태 스냅샷), [`immer`](https://immerjs.github.io/immer/patches/) (동기 패치), [`yjs`](https://docs.yjs.dev/api/undo-manager) (CRDT 멀티플레이어) |
| 기본 도구 + 임시 홀드 스택 (`Space` 팬) | 내장 (`ToolsetManager`) | [`xstate`](https://github.com/statelyai/xstate) (범용 스테이트차트·액터 엔진, 도구 스택·단축키 미내장) |
| 완성형 캔버스·리치 텍스트 에디터 | 미포함 (렌더링 무관 코어) | [`tldraw`](https://github.com/tldraw/tldraw), [`ProseMirror`](https://prosemirror.net/), [`Lexical`](https://lexical.dev/) |

자세한 트레이드오프는 [비교 문서](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/comparison.ko.md)를 참고하세요.

## 문서

- [가이드](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/guide.ko.md)
- [프레임워크](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/frameworks.ko.md)
- [아키텍처](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/architecture.ko.md)
- [비교](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/comparison.ko.md)
- [API 레퍼런스](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/api.ko.md)
- [릴리스](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/docs/releasing.ko.md)
- [변경 이력](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CHANGELOG.ko.md)
- [기여 안내](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CONTRIBUTING.md)
- [보안 정책](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/SECURITY.md)

## 엔지니어링 노트

설계 배경과 핵심 아키텍처 트레이드오프는 기술 블로그에서 자세히 다룹니다:

- [에디터 커맨드 파이프라인 · 중첩 트랜잭션 롤백 · PDA 툴 스택](https://blueheartsworkshop.github.io/notes/editor-command-core-architecture.html)

## 라이선스

[MIT](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/LICENSE) — BlueHeartsWorkShop
