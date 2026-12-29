[English](./architecture.md) | **한국어**

# 아키텍처

```text
IndexedBinaryHeap ──▶ PriorityCommandQueue ─┐
                         HistoryManager ────┼─▶ StoreEmitter ──▶ ExternalStore ──▶ adapters
                         ToolsetManager ────┘   (lazy snapshots)
                              ▲  shortcuts (bindShortcuts)
                    EditorCore (queue + history + optional toolset)
```

세 매니저는 독립적으로 사용할 수 있으며 스토어와 이벤트 기본 요소를 공유합니다. `EditorCore`는 이들을 조합하는 계층입니다.

## 모듈 구성 (v0.3.0)

v0.3.0의 내부 모듈은 `src/` 아래에 역할별로 배치됩니다.

```text
src/
  index.ts
  core/       store.ts, event-emitter.ts, report-error.ts, editor-core.ts
  queue/      binary-heap.ts, ring-buffer.ts, command-queue.ts
  history/    types.ts, merge.ts, eviction.ts, transaction.ts, history-manager.ts
  toolset/    toolset-manager.ts
  shortcuts/  shortcuts.ts
  adapters/   shared.ts, react.ts, vue.ts, svelte.ts
```

패키지는 ESM과 CommonJS에서 공개 진입점 네 개(`.`, `./react`, `./vue`, `./svelte`)를 제공하며 `sideEffects: false`를 선언합니다. 루트 진입점은 `src/index.ts`이고, 프레임워크별 진입점은 각각의 어댑터 모듈입니다.

## BinaryHeap과 FIFO 동률 처리

> v0.2.0부터 큐 자체는 같은 비교 함수를 쓰는 `IndexedBinaryHeap`(아래)을 사용합니다. 이 절의 비용 표는 `BinaryHeap` 기준입니다.

`BinaryHeap<T>`는 비교 함수로 정렬하는 배열 기반 최소 힙입니다.

| 연산 | 비용 |
| --- | --- |
| `push`, `pop` | O(log n) |
| `peek`, `size` | O(1) |
| `find`, `replaceWhere` | 탐색 O(n), 재정렬 O(log n) |
| `removeWhere` | 재구성 포함 O(n) |

이진 힙 자체는 안정 정렬이 아닙니다. 큐는 모든 커맨드에 증가하는 `sequence`를 부여하고, `priority`를 먼저 비교한 뒤 `sequence`를 비교합니다.

```ts
(a, b) => a.priority - b.priority || a.sequence - b.sequence
```

따라서 우선순위가 같으면 선입선출로 실행됩니다.

## 병합과 취소의 생명주기

```text
queued ──▶ running ──▶ completed
  │           ├──────▶ failed
  │           └──────▶ cancelled
  ├──────────────────▶ cancelled
  └──────────────────▶ coalesced
```

- 병합은 대기 중인 커맨드만 대상으로 합니다. 대체 커맨드는 기존 `sequence`를 재사용하고 `min(이전, 새)` 우선순위를 가지므로, 갱신이 반복되어도 해당 key가 밀려나지 않습니다.
- 대체된 Promise는 `CommandCoalescedError`로 reject됩니다. `cancelledCount`에는 포함되지 않습니다.
- 취소하면 Promise가 `CommandCancelledError`로 reject되고 `execute`에 전달한 signal이 abort됩니다. 이후 그 커맨드의 결과나 에러는 무시됩니다.
- 취소된 실행 중 커맨드도 `execute`가 끝날 때까지 동시 실행 슬롯을 차지합니다. `drain({ includeCancelled: true })`는 이 작업까지 기다립니다.
- 각 커맨드는 정확히 하나의 최종 상태로 끝납니다.

## 직렬화된 히스토리

모든 작업은 하나의 Promise 체인에 연결되므로 `execute`, `undo`, `redo`, `transaction`은 엄격하게 차례대로 실행됩니다. 실패한 작업이 다음 작업을 막지 않습니다.

트랜잭션은 자체 내부 체인을 가집니다. `tx.execute`는 await하지 않아도 호출 순서대로 실행됩니다. 첫 실패가 발생하면 이후 작업을 중단하고, 적용된 커맨드를 역순으로 되돌립니다. 되돌리기까지 실패하면 `AggregateError`에 모든 에러가 담깁니다.

트랜잭션 항목의 undo/redo도 같은 방식으로 원자적입니다. 중간 단계가 실패하면 이미 적용한 단계를 되돌립니다.

### 저장 지점 커서 불변식

커밋된 상태마다 고유한 커서 번호가 부여됩니다. 각 항목은 자신의 이전(`before`)과 이후(`after`) 커서를 저장합니다.

1. `undo`는 커서를 항목의 `before`로, `redo`는 `after`로 옮깁니다.
2. 커서 번호는 재사용하지 않으므로, 새 분기가 저장 상태로 오인되지 않습니다.
3. `isDirty`는 정확히 `cursor !== savedCursor`입니다.
4. 어떤 스택 위치로도 저장 커서에 도달할 수 없으면 `savedCursor`는 `null`이 됩니다.

병합은 직전 항목을 새 커서로 끝나는 항목으로 교체하므로, 병합되는 두 커맨드 사이에서 저장한 상태에는 더는 도달할 수 없습니다.

## 도구 상태: FSM과 push-down 스택

`ToolsetManager`는 두 계층으로 이루어집니다.

| 계층 | 동작 방식 | 변경 메서드 | 검사 대상 |
| --- | --- | --- | --- |
| 기본 도구 | 유한 상태 머신 | `activate` | `transitions` 표와 `canActivate` |
| 임시 도구 | push-down 스택 | `pushTemporary` / `popTemporary` | `canActivate` |

활성 도구는 스택의 맨 위 도구이며, 스택이 비어 있으면 기본 도구입니다.

- `activate`는 스택 전체를 비우고(임시 도구마다 `onExit` 호출) 이전 기본 도구를 벗어나 새 도구에 진입합니다. 이렇게 제거된 도구에는 `onResume`을 호출하지 않습니다. 임시 도구가 있는 상태에서 현재 기본 도구를 activate하면 그 도구의 `onExit`와 `onEnter`가 다시 실행됩니다.
- 홀드 단축키는 누른 순서와 다르게 해제될 수 있습니다. 맨 위가 아닌 도구의 키를 놓으면 표시만 해 두고, 맨 위에 올라왔을 때 pop합니다.
- 훅이 실행되는 동안 매니저는 busy 상태이며, 추가 도구 변경은 `false` 또는 `undefined`를 반환합니다.

## IndexedBinaryHeap과 RingBuffer (v0.2.0)

`PriorityCommandQueue`는 대기 중인 커맨드를 `IndexedBinaryHeap<number, QueueEntry>`에 저장합니다. 최소 힙과 키→힙 인덱스 `Map`으로 구성되며, 모든 항목에는 증가하는 숫자 키가 부여됩니다.

| 연산 | 비용 |
| --- | --- |
| `has`, `get`, `peek`, `size` | O(1) |
| `set`(삽입 또는 갱신), `delete`, `pop` | O(log n) |

따라서 대기 중인 커맨드의 취소·병합은 `BinaryHeap.find`/`removeWhere`/`replaceWhere`의 O(n) 탐색 대신 키 기반 O(log n) 갱신입니다. 비교 함수는 그대로라 FIFO 동률 처리도 유지됩니다. `BinaryHeap`도 계속 export 됩니다.

큐의 `recentEvents` 로그는 고정 크기 링 버퍼(`maxEventLog` 슬롯, head 인덱스, 개수)입니다. 추가 시 가장 오래된 슬롯을 O(1)로 덮어쓰며 `Array.shift`를 쓰지 않습니다. 링 버퍼는 내부 구현이라 export 되지 않으며, 스냅샷은 순서대로 복사해 냅니다.

## 지연(lazy) StoreEmitter (v0.2.0)

`StoreEmitter`는 `boolean | StoreEmitterOptions`를 받습니다. 세 매니저 모두 `lazy: true`를 사용합니다. lazy 모드의 `invalidate()`는 스냅샷을 dirty로 표시하고 알림을 예약합니다. 이후 스냅샷을 읽거나 활성 리스너에 알림을 전달할 때 다시 계산합니다. `ToolsetManager`는 상태 변경 시 `invalidate(true)`를 사용해 구독자가 있으면 스냅샷과 `availableTools`를 즉시 계산하고 알림은 microtask 단위로 묶습니다.

참조 안정성은 그대로입니다. 변경 사이에는 `getSnapshot()`이 같은 동결 객체를 반환합니다.

## 단축키 엔진 (v0.2.0)

`ToolsetManager.bindShortcuts`는 독립 `bindShortcuts` 엔진을 사용합니다. 홀드 해제 시 임시 도구 프레임에 표시하고, 매니저가 busy 상태를 벗어나면 스택 맨 위에 있는 해제된 프레임부터 제거합니다. 일반 누름 바인딩은 keydown에서 `onPress`를 호출합니다. 일반 홀드 바인딩은 keydown에서 `onHoldStart`를, keyup·blur/focusout·unbind 중 먼저 발생한 시점에 `onHoldEnd`를 한 번 호출합니다.

## EditorCore 퍼사드 (v0.2.0)

```text
EditorCore ── queue    (PriorityCommandQueue)
           ├─ history  (HistoryManager)
           └─ toolset  (optional ToolsetManager)
executeQueued / transactionQueued: 큐 작업 ──AbortSignal──▶ history.execute / history.transaction
dispose(): toolset ▶ queue ▶ history
```

`EditorCore`는 도구 모음 없이 큐와 히스토리만 조합할 수 있습니다. 두 큐잉 헬퍼는 큐 작업의 신호를 히스토리에 전달합니다. 히스토리는 작업 시작 전과 커밋 전에 취소를 확인하고, 커밋 전에 취소되면 이미 실행을 마친 커맨드를 롤백합니다. 롤백은 취소된 신호 없이 수행합니다. 해제 시 존재하는 매니저를 모두 해제하려고 시도한 뒤 모인 에러를 던집니다.

## 이벤트와 생명주기 흐름 (v0.2.0)

`onEvent` 리스너는 `subscribe` 리스너와 별개입니다. 이벤트는 무슨 일이 일어났는지, 스냅샷은 그 이후의 상태를 나타냅니다.

1. 상태 변경이 내부 상태를 갱신하고 `store.invalidate()`를 호출합니다.
2. `emitEvent`는 같은 작업 안에서 상태가 최신인 뒤에 실행되므로, 이벤트 리스너 안에서 `getSnapshot()`을 호출하면 이미 변경이 반영돼 있습니다.
3. 루트에서 공개하는 `EventEmitter<TEvent>`는 이벤트를 동결하고 리스너 집합의 복사본에 동기적으로 전달합니다. 발행 도중 제거된 리스너는 건너뛰고, 리스너 에러는 나머지 전달에 영향을 주지 않고 `onError`로 전달됩니다.
4. 기본 설정에서 스냅샷 구독자는 microtask로 묶인 알림을 받습니다.

스토어와 매니저는 공통 에러 핸들러를 사용합니다. `EditorCore`의 `onError`는 새로 생성하는 매니저의 기본값이고, 각 매니저에서 재정의할 수 있습니다. 핸들러가 없거나 사용자 핸들러가 에러를 던지면 내부 `reportAsyncError`가 전역 `reportError` 또는 microtask를 통해 보고합니다.

히스토리 퇴출: 항목이 스택을 떠나면(`"depth"`, `"branch"`, `"clear"`, `"dispose"`) `command.dispose()`, `onEvict`, `"evict"` 이벤트 순으로 실행됩니다. 기본 병합에서는 두 커맨드의 정리 함수를 모두 보관합니다. 진행 중인 커맨드가 있는 상태에서 `dispose()`가 호출되면 그 커맨드도 같은 방식(`"dispose"`)으로 폐기되고, 해제 이후에는 이벤트를 발생시키지 않으며 `savedCursor`는 건드리지 않습니다.

`dispose()` 중 히스토리와 도구 모음은 마지막 `dispose` 이벤트를 발생시킵니다. 각 매니저는 이벤트 리스너를 제거하고 스토어 알림을 flush한 뒤 스토어를 해제합니다.

## 알림과 스냅샷

변경 후 읽으면 최신 스냅샷을 얻고, 변경 사이에는 동일한 얕게 동결된 객체를 받습니다. 히스토리의 `undoStack`과 `redoStack`, 큐의 `recentEvents`는 각각 구조 버전을 사용해 해당 스택이나 이벤트 로그가 바뀔 때만 동결 배열을 다시 만듭니다. 따라서 `isBusy`나 `isPaused`처럼 배열과 무관한 값이 바뀌어도 배열 참조는 유지됩니다.

`ToolsetManager.getSnapshot()`은 읽는 동안 임시 도구를 스택에서 제거하거나 전환 훅을 실행하는 대신, 스택 맨 위에서 해제를 기다리는 프레임이 있으면 microtask 하나를 예약합니다. 해당 읽기는 현재 스냅샷을 반환하고, microtask에서 해제를 처리해 다음 스냅샷에 반영합니다.

React 어댑터는 `useSyncExternalStore`에 전달하는 getter의 로컬 캐시로 `selector`와 `isEqual`을 추적합니다. 커밋된 선택 값은 effect에서 기록하므로 동시 렌더링 중에 공유 ref를 변경하지 않습니다.
