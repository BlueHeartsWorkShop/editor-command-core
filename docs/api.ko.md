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

class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  constructor(readSnapshot: () => TSnapshot, batchNotifications?: boolean);
  getSnapshot(): TSnapshot;
  subscribe(listener: StoreListener): Unsubscribe;
  invalidate(): void;  // 스냅샷을 다시 읽고 알림
  flush(): void;       // 대기 중인 알림을 즉시 전달
  dispose(): void;
  [Symbol.dispose](): void;
}
```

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

## React

```ts
function useExternalStore<TSnapshot>(store: ExternalStore<TSnapshot>): TSnapshot;
function useCommandQueue(queue: PriorityCommandQueue): CommandQueueSnapshot;
function useHistory(history: HistoryManager): HistorySnapshot;
function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): ToolsetSnapshot<TToolId>;
```

## Vue

```ts
function useExternalStore<TSnapshot>(store: ExternalStore<TSnapshot>): Readonly<ShallowRef<TSnapshot>>;
function useExternalStoreWithStop<TSnapshot>(
  store: ExternalStore<TSnapshot>,
): { snapshot: Readonly<ShallowRef<TSnapshot>>; stop: Unsubscribe };
function useCommandQueue(queue: PriorityCommandQueue): Readonly<ShallowRef<CommandQueueSnapshot>>;
function useHistory(history: HistoryManager): Readonly<ShallowRef<HistorySnapshot>>;
function useToolset<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): Readonly<ShallowRef<ToolsetSnapshot<TToolId>>>;
```

## Svelte

```ts
interface SvelteReadable<TSnapshot> {
  subscribe(run: (value: TSnapshot) => void): Unsubscribe;
}

function toSvelteStore<TSnapshot>(store: ExternalStore<TSnapshot>): SvelteReadable<TSnapshot>;
function createCommandQueueStore(queue: PriorityCommandQueue): SvelteReadable<CommandQueueSnapshot>;
function createHistoryStore(history: HistoryManager): SvelteReadable<HistorySnapshot>;
function createToolsetStore<TToolId extends string, TContext = unknown>(
  toolset: ToolsetManager<TToolId, TContext>,
): SvelteReadable<ToolsetSnapshot<TToolId>>;
```
