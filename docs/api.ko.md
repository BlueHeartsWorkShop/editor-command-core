[English](./api.md) | **한국어**

# API 레퍼런스

| 진입점 | 내용 |
| --- | --- |
| `editor-command-core` | 코어 클래스, 타입, 스토어 기본 요소 |
| `editor-command-core/react` | React 훅 |
| `editor-command-core/vue` | Vue 3 컴포저블 |
| `editor-command-core/svelte` | Svelte 스토어 팩토리 |

## PriorityCommandQueue

```ts
class PriorityCommandQueue implements DisposableStore<CommandQueueSnapshot> {
  constructor(options?: PriorityCommandQueueOptions);
  enqueue<TResult>(command: QueuedCommand<TResult>): CommandHandle<TResult>;
  pause(): void;
  resume(): void;
  clear(reason?: unknown): void;
  drain(): Promise<void>;
  onEvent(listener: CommandEventListener): Unsubscribe;
  subscribe(listener: StoreListener): Unsubscribe;
  getSnapshot(): CommandQueueSnapshot;
  dispose(): void;
  [Symbol.dispose](): void;
}
```

| 옵션 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `concurrency` | `number` | `1` | 양의 정수. 아니면 `RangeError`. |
| `maxEventLog` | `number` | `50` | 0 이상의 정수. `0`이면 로그를 끕니다. |
| `autoStart` | `boolean` | `true` | `false`이면 일시정지 상태로 생성합니다. |
| `batchNotifications` | `boolean` | `true` | microtask에서 알립니다. |

`enqueue`는 큐가 dispose된 경우 throw하며, `priority`가 유한하지 않으면 `RangeError`를 던집니다.

**abort 신호를 따르세요.** `execute(signal)`은 `signal`이 abort되면 멈춰야 합니다. 취소하면 handle은 즉시 reject되고 `drain()`도 그 커맨드를 기다리지 않지만, 신호를 무시하는 커맨드는 계속 실행되며 끝날 때까지 concurrency 슬롯을 차지합니다. `dispose()`는 모든 `drain()` 대기를 해제하고 마지막 idle 스냅샷을 전달합니다.

```ts
interface QueuedCommand<TResult = unknown> {
  id?: string;                 // 기본값 "command-N"
  label?: string;
  priority?: CommandPriority;  // 기본값 CommandPriority.NORMAL
  coalesceKey?: string;
  signal?: AbortSignal;
  execute(signal: AbortSignal): TResult | Promise<TResult>;
}

interface CommandHandle<TResult> {
  id: string;
  promise: Promise<TResult>;
  cancel(reason?: unknown): void;
}

interface CommandExecutionEvent {
  id: string;
  label?: string;
  priority: CommandPriority;
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "coalesced";
  timestamp: number;
  durationMs?: number;
  error?: unknown;
}

interface CommandQueueSnapshot {
  pendingCount: number;
  runningCount: number;
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  isPaused: boolean;
  isIdle: boolean;
  recentEvents: readonly CommandExecutionEvent[];
}
```

### CommandPriority와 에러

```ts
const CommandPriority: { CRITICAL: 0; HIGH: 10; NORMAL: 20; LOW: 30; IDLE: 40 };
type CommandPriority = number;
```

| 에러 | `code` | 속성 |
| --- | --- | --- |
| `CommandCoalescedError` | `"COMMAND_COALESCED"` | 대체된 커맨드의 `id` |
| `CommandCancelledError` | `"COMMAND_CANCELLED"` | `id`, `cause`(취소 사유) |

## HistoryManager

```ts
class HistoryManager implements DisposableStore<HistorySnapshot> {
  constructor(options?: HistoryManagerOptions);
  execute(command: HistoryCommand): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  transaction<T>(label: string, fn: (tx: TransactionContext) => T | Promise<T>): Promise<T>;
  markSaved(): void;
  clear(): Promise<void>;
  onEvent(listener: HistoryEventListener): Unsubscribe;
  subscribe(listener: StoreListener): Unsubscribe;
  getSnapshot(): HistorySnapshot;
  dispose(): void;
  [Symbol.dispose](): void;
}
```

| 옵션 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `maxDepth` | `number` | `Infinity` | 0 이상의 정수 또는 `Infinity`. |
| `mergeWindowMs` | `number` | `500` | 0 이상의 유한한 수. |
| `onEvict` | `(command, reason) => void` | — | 커맨드가 퇴출될 때 호출(`"depth"`, `"branch"`, `"clear"`, `"dispose"`). [이벤트와 퇴출](#이벤트와-퇴출) 참고. |

`clear()`는 아무것도 되돌리지 않고 두 스택을 비웁니다. dirty 문서는 dirty 상태로 남습니다. `dispose()` 이후의 `clear()`는 다른 변경 메서드처럼 reject됩니다.

트랜잭션 콜백 안에서는 `tx`를 사용하세요. 그 안에서 매니저의 메서드를 동기적으로 호출하면 reject됩니다. `await` 이후의 호출은 외부 호출과 구분할 수 없어 트랜잭션 뒤에 대기하므로, 콜백 안에서 이를 await하면 끝나지 않습니다. 중첩 트랜잭션이 실행되는 동안 바깥 `tx`는 reject됩니다. await하거나 catch하지 않은 중첩 트랜잭션이 실패하면 바깥 트랜잭션도 롤백됩니다. 트랜잭션·`execute()` 롤백 또는 `undo()`/`redo()` 복구에 실패하면 `isDirty`가 `true`가 되며, 롤백 실패는 `AggregateError`로 reject됩니다(중첩 롤백 실패는 catch해도 바깥 트랜잭션이 reject됩니다).

**커맨드 훅 안에서 매니저를 호출하지 마세요.** 커맨드의 `execute`, `undo`, `redo` 안에서 `history.execute()`, `undo()`, `redo()`, `transaction()`을 호출하고 그 Promise를 await하거나 return하면 직렬화 큐가 교착 상태에 빠집니다. 새 작업은 현재 작업을 기다리고, 현재 작업은 새 작업을 기다리기 때문입니다. 트랜잭션 안에서의 동기 호출은 교착 대신 reject됩니다.

```ts
interface HistoryCommand {
  id?: string;
  label: string;
  mergeKey?: string;
  timestamp?: number;          // 기본값 Date.now()
  execute(): void | Promise<void>;
  undo(): void | Promise<void>;
  redo?(): void | Promise<void>;
  mergeWith?(next: HistoryCommand): HistoryCommand;
  dispose?(): void;            // called when the entry is evicted
}

interface TransactionContext {
  execute(command: HistoryCommand): Promise<void>;
  transaction<T>(label: string, fn: (tx: TransactionContext) => T | Promise<T>): Promise<T>;
}

interface HistoryEntryMeta {
  id: string;
  label: string;
  timestamp: number;
  mergeKey?: string;
  transactionSize?: number;    // 트랜잭션 항목의 직계 자식 수
}

interface HistorySnapshot {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  isBusy: boolean;
  isInTransaction: boolean;
  isDirty: boolean;
  savedCursor: number | null;
  cursor: number;
  undoStack: readonly HistoryEntryMeta[];
  redoStack: readonly HistoryEntryMeta[];
}

interface HistoryManagerOptions {
  maxDepth?: number;
  mergeWindowMs?: number;
  onEvict?: (command: HistoryCommand, reason: HistoryEvictReason) => void;
}
```

## ToolsetManager

```ts
class ToolsetManager<TToolId extends string, TContext = unknown>
  implements DisposableStore<ToolsetSnapshot<TToolId>> {
  constructor(config: ToolsetConfig<TToolId, TContext>);
  getTool(toolId: TToolId): ToolDefinition<TToolId, TContext> | undefined;
  canTransitionTo(toolId: TToolId): boolean;
  activate(toolId: TToolId): boolean;
  pushTemporary(toolId: TToolId): boolean;
  popTemporary(): TToolId | undefined;
  bindShortcuts(target: EventTarget): Unsubscribe;
  refresh(): void;
  onEvent(listener: ToolsetEventListener<TToolId>): Unsubscribe;
  subscribe(listener: StoreListener): Unsubscribe;
  getSnapshot(): ToolsetSnapshot<TToolId>;
  dispose(): void;
  [Symbol.dispose](): void;
}
```

생성자는 도구 id가 중복되거나 `initialTool`을 알 수 없으면 throw하며, 초기 도구의 `onEnter`를 `from: null`로 호출합니다.

| 메서드 | `false` / `undefined`를 반환하는 경우 |
| --- | --- |
| `canTransitionTo` | 알 수 없는 도구, dispose됨, `transitions`에서 불허, `canActivate` 실패 |
| `activate` | 훅 안에서 호출, dispose됨, 이미 유일한 활성 도구, `canTransitionTo` 실패 |
| `pushTemporary` | 훅 안에서 호출, dispose됨, 알 수 없는 도구, 이미 활성, `canActivate` 실패 |
| `popTemporary` | 훅 안에서 호출, dispose됨, 스택이 비어 있음 |

`refresh()`는 `availableTools`를 다시 계산하고 구독자에게 알립니다. `context`를 바꾼 뒤 호출하세요.

훅 에러: `pushTemporary`에서 `onEnter`가 throw하면 push가 롤백됩니다. `activate`와 `popTemporary`는 전환을 끝낸 뒤 에러를 다시 던집니다(여러 개면 `AggregateError`). 스냅샷 계산 중 `canActivate`가 throw하면 해당 도구를 사용 불가로 처리하고 에러를 보고합니다.

단축키: 단독 modifier(`"Alt"`, `"Shift"` 등)와 Shift+숫자(`"Shift+1"`)를 지원합니다. 일치한 keydown은 `preventDefault`합니다. 이미 `defaultPrevented`인 이벤트, 편집 가능한 필드의 입력, 버튼·링크 등 컨트롤 위의 Space는 무시합니다.

```ts
interface ToolDefinition<TToolId extends string, TContext = unknown> {
  id: TToolId;
  label?: string;
  shortcut?: string;
  holdShortcut?: string;
  canActivate?: (ctx: TContext, from: TToolId) => boolean;
  onEnter?: (ctx: TContext, info: ToolTransitionInfo<TToolId>) => void;
  onExit?: (ctx: TContext, info: ToolTransitionInfo<TToolId>) => void;
  onSuspend?: (ctx: TContext, info: ToolSuspendInfo<TToolId>) => void;
  onResume?: (ctx: TContext, info: ToolResumeInfo<TToolId>) => void;
}

interface ToolsetConfig<TToolId extends string, TContext = unknown> {
  initialTool: TToolId;
  tools: readonly ToolDefinition<TToolId, TContext>[];
  transitions?: Partial<Record<TToolId, readonly TToolId[]>>;
  context: TContext;
}

interface ToolsetSnapshot<TToolId extends string> {
  activeTool: TToolId;
  baseTool: TToolId;
  temporaryStack: readonly TToolId[];
  isTemporary: boolean;
  availableTools: readonly TToolId[]; // 마지막 상태 변경 또는 refresh() 시점 기준
}

interface ToolTransitionInfo<TToolId extends string> {
  from: TToolId | null;
  to: TToolId;
  isTemporary: boolean;
}

interface ToolSuspendInfo<TToolId extends string> { suspendedBy: TToolId; }
interface ToolResumeInfo<TToolId extends string> { resumedFrom: TToolId; }
```

## EditorCore

세 매니저를 묶는 선택적 퍼사드입니다(v0.2.0). `queue`, `history`, `toolset`은 준비된 인스턴스(그대로 사용) 또는 새로 만들 옵션/설정을 받습니다. `toolset`은 필수입니다.

```ts
type QueuedHistoryOptions = Omit<QueuedCommand<unknown>, "execute">;

interface EditorCoreConfig<TToolId extends string, TContext = unknown> {
  queue?: PriorityCommandQueue | PriorityCommandQueueOptions;
  history?: HistoryManager | HistoryManagerOptions;
  toolset: ToolsetManager<TToolId, TContext> | ToolsetConfig<TToolId, TContext>;
}

class EditorCore<TToolId extends string, TContext = unknown> implements DisposableResource {
  readonly queue: PriorityCommandQueue;
  readonly history: HistoryManager;
  readonly toolset: ToolsetManager<TToolId, TContext>;
  constructor(config: EditorCoreConfig<TToolId, TContext>);
  executeQueued(command: HistoryCommand, options?: QueuedHistoryOptions): CommandHandle<void>;
  transactionQueued<T>(
    label: string,
    fn: (tx: TransactionContext) => T | Promise<T>,
    options?: QueuedHistoryOptions,
  ): CommandHandle<T>;
  dispose(): void;
  [Symbol.dispose](): void;
}

function createEditorCore<TToolId extends string, TContext = unknown>(
  config: EditorCoreConfig<TToolId, TContext>,
): EditorCore<TToolId, TContext>;
```

- `executeQueued(command, options?)`는 `history.execute(command)`를 호출하는 작업을 큐에 넣습니다. 큐 `label` 기본값은 `command.label`이며 `options`(`id`, `label`, `priority`, `coalesceKey`, `signal`)로 덮어씁니다. 히스토리 작업이 끝나면 핸들이 settle 되고, `signal`이 이미 abort 상태면 작업이 throw 합니다.
- `transactionQueued(label, fn, options?)`는 `history.transaction(label, fn)`에 대해 같은 일을 합니다.
- `dispose()`는 `toolset`, `queue`, `history` 순으로 해제하며 멱등입니다. 실패가 하나면 그대로, 여럿이면 `AggregateError("Failed to dispose editor core.")`로 던집니다.

## 단축키

`ToolsetManager.bindShortcuts`가 사용하는 단축키 엔진을 단독으로 내보냅니다(v0.2.0). 도구 모음 없이도 키를 바인딩할 수 있습니다. 규칙은 도구 모음과 같습니다. 일치한 keydown은 `preventDefault` 되고, `defaultPrevented` 이벤트, 편집 가능 대상, IME 조합, 키 반복, 버튼·링크 위의 Space는 무시합니다. 홀드 바인딩은 keyup, blur/focusout, 또는 반환된 `Unsubscribe` 실행 시 종료됩니다.

```ts
interface ParsedShortcut {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

interface ShortcutBinding {
  shortcut: string;                                        // "v", "Ctrl+Z", "Shift+1", "Space"
  hold?: boolean;                                          // true: onHoldStart on keydown, onHoldEnd on keyup/blur
  onPress?: (event: KeyboardEvent) => void;                // press shortcuts (hold falsy)
  onHoldStart?: (event: KeyboardEvent) => boolean | void;  // return false to decline the hold
  onHoldEnd?: () => void;                                  // keyup, blur, focusout or unbind
}

function parseShortcut(value: string): ParsedShortcut;
function matchesShortcut(event: KeyboardEvent, shortcut: ParsedShortcut): boolean;
function bindShortcuts(target: EventTarget, bindings: readonly ShortcutBinding[]): Unsubscribe;
function isEditableTarget(target: EventTarget | null | undefined): boolean;
function isSpaceControlTarget(target: EventTarget | null | undefined): boolean;
function getOwnerWindow(target: EventTarget): EventTarget | undefined;
```

## 이벤트와 퇴출

`onEvent(listener)`는 `PriorityCommandQueue`(리스너는 `CommandExecutionEvent` 수신), `HistoryManager`(`HistoryEvent`), `ToolsetManager`(`ToolsetEvent`)에서 사용할 수 있습니다. `Unsubscribe`를 반환하며 `dispose()` 이후에는 아무 일도 하지 않는 함수를 반환합니다. 이벤트는 동결(frozen)됩니다. 리스너가 throw 해도 다른 리스너에 영향이 없으며 에러는 비동기로 보고됩니다. `dispose()` 시 리스너가 모두 제거되고, 히스토리와 도구 모음은 그 전에 마지막 `dispose` 이벤트를 발생시킵니다.

```ts
type CommandEventListener = (event: CommandExecutionEvent) => void;

type HistoryEvictReason = "depth" | "branch" | "clear" | "dispose";

type HistoryEvent =
  | { readonly type: "execute"; readonly meta: HistoryEntryMeta; readonly merged: boolean; readonly timestamp: number }
  | { readonly type: "undo"; readonly meta: HistoryEntryMeta; readonly timestamp: number }
  | { readonly type: "redo"; readonly meta: HistoryEntryMeta; readonly timestamp: number }
  | { readonly type: "transaction:start"; readonly label: string; readonly timestamp: number }
  | { readonly type: "transaction:commit"; readonly label: string; readonly meta?: HistoryEntryMeta; readonly size: number; readonly timestamp: number }
  | { readonly type: "transaction:rollback"; readonly label: string; readonly error: unknown; readonly timestamp: number }
  | { readonly type: "save"; readonly cursor: number; readonly timestamp: number }
  | { readonly type: "clear"; readonly timestamp: number }
  | { readonly type: "evict"; readonly meta: HistoryEntryMeta; readonly reason: HistoryEvictReason; readonly timestamp: number }
  | { readonly type: "dispose"; readonly timestamp: number };
type HistoryEventListener = (event: HistoryEvent) => void;

type ToolsetEvent<TToolId extends string> =
  | { readonly type: "activate"; readonly from: TToolId; readonly to: TToolId; readonly timestamp: number }
  | { readonly type: "push"; readonly from: TToolId; readonly to: TToolId; readonly timestamp: number }
  | { readonly type: "pop"; readonly from: TToolId; readonly to: TToolId; readonly timestamp: number }
  | { readonly type: "dispose"; readonly timestamp: number };
type ToolsetEventListener<TToolId extends string> = (event: ToolsetEvent<TToolId>) => void;

class RollbackFailureError extends AggregateError {
  readonly code: "ROLLBACK_FAILURE";   // name is "RollbackFailureError"
  constructor(errors: unknown[], message?: string); // default "History recovery failed."
}
```

자원 정리: 항목이 히스토리를 떠날 때마다 `HistoryCommand.dispose?(): void`와 `HistoryManagerOptions.onEvict(command, reason)`가 실행됩니다. 사유는 `"depth"`(`maxDepth` 초과), `"branch"`(새 커맨드로 redo 스택 폐기), `"clear"`(`clear()`), `"dispose"`(`dispose()`, 진행 중이던 커맨드 포함)입니다. 병합된 항목은 원본 커맨드 둘 다 dispose 합니다. 두 훅에서 던진 에러는 비동기로 보고되며 히스토리를 깨뜨리지 않고, 이후 `"evict"` 이벤트가 발생합니다.

`RollbackFailureError`(export)는 롤백/복구 실패 시 reject 되는 에러로, 문서가 히스토리 커서와 더 이상 일치하지 않을 수 있음을 감지할 때 씁니다: `error instanceof RollbackFailureError` 또는 `error.code === "ROLLBACK_FAILURE"`.

## 스토어 기본 요소

```ts
type StoreListener = () => void;
type Unsubscribe = () => void;

interface ExternalStore<TSnapshot> {
  subscribe(listener: StoreListener): Unsubscribe;
  getSnapshot(): TSnapshot;
}

interface DisposableResource { [Symbol.dispose](): void; } // 표준 Disposable과 구조 동일

interface DisposableStore<TSnapshot> extends ExternalStore<TSnapshot>, DisposableResource {
  dispose(): void;
}

const DISPOSE_SYMBOL: typeof Symbol.dispose; // 없으면 Symbol.for("Symbol.dispose")

interface StoreEmitterOptions {
  batchNotifications?: boolean;  // default true
  lazy?: boolean;                // default false
}

class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  constructor(readSnapshot: () => TSnapshot, options?: boolean | StoreEmitterOptions);
  getSnapshot(): TSnapshot;
  subscribe(listener: StoreListener): Unsubscribe;
  invalidate(): void;  // dirty 표시(lazy) 또는 스냅샷 재계산(eager) 후 알림
  flush(): void;       // 대기 중인 알림을 즉시 전달
  dispose(): void;
  [Symbol.dispose](): void;
}
```

`StoreEmitter`는 `options: boolean | StoreEmitterOptions`를 받습니다(기본값 `true`, 즉 `batchNotifications`). `lazy: true`이면 `invalidate()`는 스냅샷을 dirty로 표시만 하고, `getSnapshot()` 호출 또는 활성 리스너로의 알림 flush 시점에 다시 계산합니다. `PriorityCommandQueue`와 `HistoryManager`는 lazy emitter를 사용합니다.

## BinaryHeap

```ts
class BinaryHeap<T> {
  constructor(comparator: (a: T, b: T) => number);
  readonly size: number;
  readonly isEmpty: boolean;
  peek(): T | undefined;
  push(item: T): void;
  pop(): T | undefined;
  clear(): void;
  toArray(): T[];                                   // 정렬되지 않은 힙 순서
  find(predicate: (item: T) => boolean): T | undefined;
  removeWhere(predicate: (item: T) => boolean): T[];
  replaceWhere(predicate: (item: T) => boolean, updater: (item: T) => T): boolean; // 첫 번째 일치 항목
}
```

## IndexedBinaryHeap

키→인덱스 맵을 가진 최소 힙입니다(v0.2.0). `PriorityCommandQueue`가 대기 중인 커맨드에 사용하므로 키 조회는 O(1), 키 기반 갱신·삭제는 O(log n)입니다. 큐의 이벤트 로그는 내부 고정 크기 링 버퍼(추가 O(1), 비공개)입니다.

```ts
class IndexedBinaryHeap<TKey, TValue> {
  constructor(comparator: (a: TValue, b: TValue) => number);
  readonly size: number;
  readonly isEmpty: boolean;
  has(key: TKey): boolean;                // O(1)
  get(key: TKey): TValue | undefined;     // O(1)
  peek(): TValue | undefined;             // O(1)
  set(key: TKey, value: TValue): void;    // insert or update, O(log n)
  delete(key: TKey): TValue | undefined;  // O(log n)
  pop(): TValue | undefined;              // O(log n)
  clear(): void;
  toArray(): TValue[];                    // heap order, not sorted
}
```

## React

```ts
type SnapshotSelector<TSnapshot, TSelected> = (snapshot: TSnapshot) => TSelected;
type EqualityFn<T> = (a: T, b: T) => boolean;   // default: Object.is

function useExternalStore<TSnapshot>(store: ExternalStore<TSnapshot>): TSnapshot;
function useExternalStore<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;

function useCommandQueue(queue: PriorityCommandQueue): CommandQueueSnapshot;
function useCommandQueue<TSelected>(
  queue: PriorityCommandQueue,
  selector: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;

function useHistory(history: HistoryManager): HistorySnapshot;
function useHistory<TSelected>(
  history: HistoryManager,
  selector: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;

function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): ToolsetSnapshot<TToolId>;
function useToolset<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): TSelected;
```

모든 어댑터는 선택적 `selector`와 `isEqual`(기본값 `Object.is`)을 받습니다. 선택된 값은 `isEqual`이 변경으로 판단할 때만 다시 발행됩니다. `SnapshotSelector`, `EqualityFn` 타입은 각 어댑터 진입점에서 export 됩니다.

React: selector 참조가 바뀌면 캐시된 결과가 무효화되어 다음 읽기에서 다시 실행되므로, selector는 안정적으로 유지하세요(모듈 수준 함수 또는 `useCallback`). 매번 새 객체를 반환한다면 얕은 비교 같은 `isEqual`을 넘기세요.

## Vue

```ts
type SnapshotSelector<TSnapshot, TSelected> = (snapshot: TSnapshot) => TSelected;
type EqualityFn<T> = (a: T, b: T) => boolean;   // default: Object.is

function useExternalStore<TSnapshot>(store: ExternalStore<TSnapshot>): Readonly<ShallowRef<TSnapshot>>;
function useExternalStore<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;

function useExternalStoreWithStop<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): { snapshot: Readonly<ShallowRef<TSnapshot>>; stop: Unsubscribe };
function useExternalStoreWithStop<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): { snapshot: Readonly<ShallowRef<TSelected>>; stop: Unsubscribe };

function useCommandQueue(queue: PriorityCommandQueue): Readonly<ShallowRef<CommandQueueSnapshot>>;
function useCommandQueue<TSelected>(
  queue: PriorityCommandQueue,
  selector: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;

function useHistory(history: HistoryManager): Readonly<ShallowRef<HistorySnapshot>>;
function useHistory<TSelected>(
  history: HistoryManager,
  selector: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;

function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): Readonly<ShallowRef<ToolsetSnapshot<TToolId>>>;
function useToolset<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): Readonly<ShallowRef<TSelected>>;
```

## Svelte

```ts
type SnapshotSelector<TSnapshot, TSelected> = (snapshot: TSnapshot) => TSelected;
type EqualityFn<T> = (a: T, b: T) => boolean;   // default: Object.is

interface SvelteReadable<TSnapshot> {
  subscribe(run: (value: TSnapshot) => void): Unsubscribe;
}

function toSvelteStore<TSnapshot>(store: ExternalStore<TSnapshot>): SvelteReadable<TSnapshot>;
function toSvelteStore<TSnapshot, TSelected>(
  store: ExternalStore<TSnapshot>,
  selector: SnapshotSelector<TSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;

function createCommandQueueStore(queue: PriorityCommandQueue): SvelteReadable<CommandQueueSnapshot>;
function createCommandQueueStore<TSelected>(
  queue: PriorityCommandQueue,
  selector: SnapshotSelector<CommandQueueSnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;

function createHistoryStore(history: HistoryManager): SvelteReadable<HistorySnapshot>;
function createHistoryStore<TSelected>(
  history: HistoryManager,
  selector: SnapshotSelector<HistorySnapshot, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;

function createToolsetStore<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): SvelteReadable<ToolsetSnapshot<TToolId>>;
function createToolsetStore<TToolId extends string, TContext = unknown, TSelected = ToolsetSnapshot<TToolId>>(
  toolset: ToolsetManager<TToolId, TContext>,
  selector: SnapshotSelector<ToolsetSnapshot<TToolId>, TSelected>,
  isEqual?: EqualityFn<TSelected>,
): SvelteReadable<TSelected>;
```
