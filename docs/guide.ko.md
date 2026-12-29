[English](./guide.md) | **한국어**

# 가이드

`editor-command-core`는 서로 독립적인 세 가지 매니저를 제공합니다. 필요한 것만 골라 쓸 수 있습니다.

| 매니저 | 역할 |
| --- | --- |
| `PriorityCommandQueue` | 비동기 작업을 우선순위대로 실행합니다. |
| `HistoryManager` | 되돌릴 수 있는 변경을 기록합니다. |
| `ToolsetManager` | 어떤 에디터 도구가 활성 상태인지 관리합니다. |

큐와 히스토리는 서로 연결되어 있지 않습니다. 큐에 넣은 커맨드가 자동으로 히스토리에 기록되지는 않습니다.

## 설치

```sh
pnpm add editor-command-core
```

React, Vue, Svelte는 선택적 peer dependency입니다. [프레임워크](./frameworks.ko.md)를 참고하세요.

## 빠른 시작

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

### 우선순위

값이 작을수록 먼저 실행됩니다. 우선순위가 같으면 넣은 순서대로 실행됩니다. 유한한 숫자라면 어떤 값이든 쓸 수 있습니다.

| 상수 | 값 |
| --- | --- |
| `CommandPriority.CRITICAL` | 0 |
| `CommandPriority.HIGH` | 10 |
| `CommandPriority.NORMAL` (기본값) | 20 |
| `CommandPriority.LOW` | 30 |
| `CommandPriority.IDLE` | 40 |

우선순위는 대기 중인 커맨드의 순서만 정합니다. 실행 중인 커맨드를 선점하지 않습니다.

### 동시 실행

`concurrency`(기본 1)는 동시에 실행되는 커맨드의 최대 개수입니다. 커맨드는 microtask에서 시작하므로, 같은 tick에 넣은 커맨드들은 어느 하나가 시작되기 전에 우선순위대로 정렬됩니다.

### 취소와 AbortSignal

핸들로 취소하거나 직접 만든 `signal`을 전달합니다.

```ts
import { CommandCancelledError } from "editor-command-core";

const controller = new AbortController();
const upload = queue.enqueue({
  signal: controller.signal,
  execute: (signal) => fetch("/api/shapes", { signal }),
});

controller.abort("user left"); // 또는: upload.cancel("user left")

try {
  await upload.promise;
} catch (error) {
  if (!(error instanceof CommandCancelledError)) throw error;
}
```

Promise는 즉시 reject되며 취소 사유는 `error.cause`에 담깁니다. 취소는 협력적으로 동작합니다. 실행 중인 커맨드는 `execute`가 끝날 때까지 동시 실행 슬롯을 차지하므로, signal을 하위 작업에 넘기거나 직접 확인하세요.

### 병합(coalescing)

새 커맨드는 같은 `coalesceKey`를 가진 **대기 중** 커맨드를 대체합니다. 기존의 큐 위치를 이어받고, 두 우선순위 중 더 급한 쪽을 사용합니다. 이미 실행 중인 커맨드에는 영향이 없습니다.

```ts
import { CommandCoalescedError } from "editor-command-core";

queue.pause();
const first = queue.enqueue({ coalesceKey: "preview", execute: () => "old" });
first.promise.catch((error) => error instanceof CommandCoalescedError); // 처리
const second = queue.enqueue({ coalesceKey: "preview", execute: () => "new" });
queue.resume();
await second.promise; // "new"
```

::: warning reject는 항상 처리하세요
커맨드가 실패, 취소, 대체되면 `handle.promise`가 reject됩니다. 이런 커맨드의 Promise를 무시하면 런타임이 unhandled rejection을 보고합니다. 취소나 병합이 일어날 수 있다면 반드시 `catch`를 붙이세요.
:::

### pause, resume, clear, drain

```ts
queue.pause();            // 실행 중인 커맨드는 끝까지 실행, 대기 커맨드는 보류
queue.resume();
queue.clear("reset");     // 대기 중인 커맨드만 취소
await queue.drain({ includeCancelled: true }); // 취소된 작업이 끝날 때까지도 대기
```

기본 `drain()`은 대기 중인 커맨드와 취소되지 않은 실행 중 커맨드를 기다립니다. 취소된 작업의 정리나 롤백까지 기다리려면 위처럼 `includeCancelled`를 지정하세요. 일시정지 상태에 대기 커맨드가 남아 있으면 두 방식 모두 `resume()` 또는 `clear()` 이후에 완료될 수 있습니다. `autoStart: false`로 큐를 일시정지 상태에서 시작합니다.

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

커맨드에는 `label`, `execute`, `undo`가 필요합니다. `redo`는 선택 항목이며, 없으면 redo 때 `execute`를 다시 호출합니다.

### execute, undo, redo

```ts
await history.execute(moveTo(10));
await history.undo(); // x === 0
await history.redo(); // x === 10
```

모든 작업은 직렬화되므로 비동기 커맨드가 겹쳐 실행되지 않습니다. 새 `execute`는 redo 스택을 비웁니다. 스택이 비어 있으면 `undo()`와 `redo()`는 아무것도 하지 않습니다. 커맨드가 throw하면 Promise가 reject되고 스택은 그대로 유지됩니다.

### 트랜잭션과 롤백

```ts
await history.transaction("Align shapes", async (tx) => {
  await tx.execute(moveTo(20));
  await tx.transaction("Snap", async (nested) => {
    await nested.execute(moveTo(24));
  });
});
```

트랜잭션 전체가 undo 항목 하나가 됩니다. 콜백이 throw하거나 내부 커맨드가 하나라도 실패하면(그 에러를 catch했더라도), 적용된 커맨드를 역순으로 되돌리고 트랜잭션은 reject됩니다. 단, 중첩 트랜잭션의 실패를 catch하면 그 중첩 범위만 롤백되며, 중첩 롤백 자체가 실패한 경우에는 바깥 트랜잭션도 함께 중단·롤백됩니다.

::: danger `history`가 아니라 `tx`를 사용하세요
콜백 안에서 호출한 `history` 작업은 실행 중인 트랜잭션 뒤에 대기합니다. 그 자리에서 await하면 교착 상태가 됩니다.
:::

::: danger 커맨드 훅 안에서 `history`를 호출하지 마세요
커맨드의 `execute`, `undo`, `redo` 안에서 `history.execute()`, `undo()`, `redo()`, `transaction()`을 호출하고 그 Promise를 await하거나 return하면 직렬화 큐가 교착 상태에 빠집니다.
:::

### 병합

다음 조건을 모두 만족하면 커맨드가 직전 항목에 병합됩니다.

- 두 커맨드의 `mergeKey`가 같고,
- 직전 커맨드로부터 `mergeWindowMs`(기본 500) 이내이며,
- redo 스택이 비어 있어야 합니다.

기본 병합 항목은 **첫** 커맨드의 `undo`로 되돌리고 **마지막** 커맨드의 `redo`/`execute`로 다시 실행합니다. 절대값을 설정하는 커맨드에 알맞습니다. `x += 5` 같은 상대 변경이라면 두 커맨드를 합친 커맨드를 반환하는 `mergeWith(next)`를 제공하세요.

### 저장 지점: `markSaved`와 `isDirty`

```ts
await saveDocument();
history.markSaved();
history.getSnapshot().isDirty; // false
```

`isDirty`는 현재 위치와 저장 위치를 비교하므로, 저장한 상태까지 undo하면 다시 `false`가 됩니다. 저장한 상태로 더는 돌아갈 수 없게 되면(undo 후 새 분기, 저장 지점을 넘는 병합, `maxDepth` 초과로 제거) `savedCursor`가 `null`이 되고, 다음 `markSaved()`까지 dirty 상태가 유지됩니다.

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

### 전환과 가드

`activate(id)`는 기본 도구를 전환하고 성공 여부를 반환합니다. `transitions[baseTool]`은 허용되는 대상 목록이며, 항목이 없는 기본 도구는 어디로든 전환할 수 있습니다. `canActivate(ctx, from)`은 도구별 가드입니다.

```ts
toolset.activate("rect"); // true
toolset.activate("pan");  // false: rect는 "select"만 허용
```

라이프사이클 훅은 `onEnter`, `onExit`, `onSuspend`, `onResume`입니다. 훅 안에서 도구를 바꾸는 호출은 거부됩니다.

### 임시 도구(PDA 스택)

```ts
toolset.pushTemporary("pan"); // 활성 도구를 일시 중단
toolset.getSnapshot();        // { activeTool: "pan", baseTool: "rect", isTemporary: true, ... }
toolset.popTemporary();       // "pan", "rect"가 재개됨
```

임시 push는 `canActivate`를 확인하지만 `transitions` 표는 확인하지 않습니다.

### 키보드 단축키

```ts
const unbind = toolset.bindShortcuts(window);
// 나중에
unbind();
```

`shortcut`은 keydown 때 도구를 활성화합니다. `holdShortcut`은 키를 누르는 동안 push하고, 키를 놓거나 창이 blur되면 pop합니다. 지원하는 수정 키는 `Ctrl`, `Meta`/`Cmd`, `Alt`/`Option`, `Shift`이며 예: `"Ctrl+K"`. `input`, `textarea`, `select`, `contenteditable` 요소에 입력 중이거나 IME 조합, 키 반복 중일 때는 무시합니다.

## 상태 구독

```ts
const unsubscribe = history.subscribe(() => {
  console.log(history.getSnapshot().canUndo);
});
```

알림은 microtask 단위로 묶입니다. 매니저 중에서는 큐만 `batchNotifications: false` 옵션을 노출합니다(직접 생성한 `StoreEmitter`에서도 설정 가능).

## 매니저 조합과 생명주기 {#v0-2-0-새-기능}

### 하나의 퍼사드: `createEditorCore`

`EditorCore`는 큐, 히스토리, 선택적 도구 모음을 조합합니다. 각 부분은 기존 인스턴스나 새 인스턴스의 설정을 받습니다. `createEditorCore()`로 기본 큐와 히스토리만 만들 수 있습니다. 아래 예제는 도구 모음도 구성합니다.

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

### 큐에서 실행한 히스토리 작업 취소

`executeQueued(command, options)`와 `transactionQueued(label, fn, options)`는 큐 작업의 신호를 히스토리에 전달합니다. `options.signal`에 외부 신호를 넘기거나 핸들의 `cancel()`을 호출하면 큐가 작업의 신호를 abort합니다. 히스토리를 직접 사용한다면 `history.execute(command, { signal })` 또는 `history.transaction(label, fn, { signal })`을 호출하세요. 트랜잭션 콜백과 중첩 콜백에서는 `tx.signal`로 이 신호를 읽을 수 있습니다.

다음 예제는 커맨드가 적용된 뒤 커밋하기 전에 취소되도록 구성합니다. 큐 핸들은 즉시 reject되고, 히스토리는 이미 실행을 마친 커맨드를 롤백합니다. 롤백의 `undo`에는 취소된 신호가 전달되지 않습니다.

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

### `onEvent`로 텔레메트리·로깅

`onEvent`는 큐, 히스토리, 도구 모음에서 동결된 타입 이벤트를 전달합니다. 리스너가 에러를 던지면 `onError`로 전달하고 나머지 리스너를 호출합니다. `EditorCore`의 `onError`는 새 매니저의 기본값으로 사용되며, 매니저마다 덮어쓸 수 있습니다. 핸들러를 생략하면 내부 `reportAsyncError`가 전역 `reportError`를 사용하거나 microtask에서 에러를 던집니다. 자체 이벤트에는 루트에서 가져온 `EventEmitter<TEvent>`를 사용할 수 있습니다.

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

### 자원 정리: `command.dispose`와 `onEvict`

커맨드가 히스토리를 떠나면(`"depth"`, `"branch"`, `"clear"`, `"dispose"`) 선택적 `dispose()`가 실행되고 이어서 `onEvict`가 호출됩니다. 커맨드가 소유한 object URL, GPU 버퍼 같은 자원을 해제하는 데 쓰세요.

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

퇴출 훅의 에러는 설정된 에러 핸들러에 전달되며 히스토리는 계속 동작합니다. 롤백·복구 단계가 실패하면 `RollbackFailureError`(`code === "ROLLBACK_FAILURE"`)로 reject 되며, 문서가 히스토리 커서와 더 이상 일치하지 않을 수 있다는 뜻입니다.

### 단독 단축키

`bindShortcuts`는 `ToolsetManager.bindShortcuts`의 엔진으로, 도구 모음 없이 쓸 수 있습니다. 편집 가능 필드 입력, IME 조합, 키 반복, 버튼·링크 위의 Space는 무시합니다.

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

## 정리와 `Symbol.dispose`

모든 매니저는 `dispose()`를 가지며 `Symbol.dispose`를 구현합니다.

```ts
{
  using queue = new PriorityCommandQueue();
  queue.enqueue({ execute: () => 1 });
  await queue.drain();
} // 여기서 queue.dispose() 실행
```

`using`은 TypeScript 5.2 이상과 이를 지원하는 런타임 또는 빌드 단계가 필요합니다. 그렇지 않으면 `dispose()`를 호출하세요.

| 매니저 | `dispose()`의 효과 |
| --- | --- |
| `PriorityCommandQueue` | 대기·실행 중인 커맨드를 취소하며, 이후 `enqueue`는 throw합니다. |
| `HistoryManager` | 이후 작업과 아직 시작하지 않은 작업이 reject됩니다. |
| `ToolsetManager` | 단축키 바인딩을 해제하고 리스너를 제거합니다. |
| `EditorCore` | 도구 모음이 있으면 먼저 해제하고, 이어서 큐와 히스토리를 해제합니다. 모인 에러를 다시 던집니다(여럿이면 `AggregateError`). |

## 트러블슈팅 및 레시피

### 단축키 충돌 (`Ctrl+Z` vs `Ctrl+Shift+Z`)

`matchesShortcut`은 영문자·숫자·이름 있는 키에서 예상치 못한 `Shift`를 거부합니다(`Ctrl+Shift+Z`가 `Ctrl+Z`와 일치하거나 `Shift+V`가 `v`와 일치하지 않습니다). `"?"`, `"+"` 같은 Shift 구두점은 정상적으로 일치하며, IME 조합(`isComposing`, `key === "Process"`, `keyCode === 229`)은 자동으로 무시됩니다.

```ts
bindShortcuts(window, [
  { shortcut: "Ctrl+Z", onPress: () => void history.undo() },
  { shortcut: "Ctrl+Shift+Z", onPress: () => void history.redo() },
]);
```

### `RollbackFailureError` 처리

`HistoryManager` 내부의 undo/redo 복구 단계가 실패하면 `RollbackFailureError`(`code === "ROLLBACK_FAILURE"`)로 reject되고 `savedCursor`가 `null`이 됩니다. 다시 `markSaved()`를 호출하기 전에 원본 상태와 문서를 동기화하세요.

```ts
import { RollbackFailureError } from "editor-command-core";

try {
  await history.transaction("Batch edit", async (tx) => {
    await tx.execute(cmd);
  });
} catch (error) {
  if (error instanceof RollbackFailureError) {
    console.error("복구 실패; 문서가 히스토리와 어긋났을 수 있습니다:", error.errors);
  }
}
```

### `maxEventLog: 0`으로 큐 이벤트 스트리밍

`queue.onEvent(...)`로 이벤트를 외부 로거/텔레메트리에 직접 전송하고 스냅샷의 `recentEvents` 메모리를 유지하고 싶지 않다면 `maxEventLog: 0`을 설정하세요.

### 동적 `ToolsetManager` 가드

생성자는 초기 도구의 `onEnter`를 호출합니다. `availableTools`에 사용하는 `canActivate` 검사는 스냅샷을 계산할 때 실행되므로 `onEnter`에서 공유 상태를 초기화할 수 있습니다. 외부 `context`를 변경한 뒤에는 `toolset.refresh()`로 스냅샷을 갱신하세요.

## 다음 문서

- [프레임워크](./frameworks.ko.md)
- [아키텍처](./architecture.ko.md)
- [비교](./comparison.ko.md)
- [API 레퍼런스](./api.ko.md)
