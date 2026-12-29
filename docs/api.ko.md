[English](./api.md) | **한국어**

# API 레퍼런스

| 진입점 | 내용 |
| --- | --- |
| `editor-command-core` | 코어 클래스, 타입, 스토어 기본 요소 |
| `editor-command-core/react` | React 훅 |
| `editor-command-core/vue` | Vue 3 컴포저블 |
| `editor-command-core/svelte` | Svelte 스토어 팩토리 |

위 진입점 네 개는 ESM과 CommonJS를 제공하며 패키지는 `sideEffects: false`를 선언합니다.

## PriorityCommandQueue

```ts
class PriorityCommandQueue implements DisposableStore<CommandQueueSnapshot> {
  constructor(options?: PriorityCommandQueueOptions);
  enqueue<TResult>(command: QueuedCommand<TResult>): CommandHandle<TResult>;
  pause(): void;
  resume(): void;
  clear(reason?: unknown): void;
  drain(options?: { includeCancelled?: boolean }): Promise<void>;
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
| `onError` | `(error: unknown) => void` | — | 리스너 및 내부 정리 에러를 처리합니다. |

`enqueue`는 큐가 dispose된 경우 throw하며, `priority`가 유한하지 않으면 `RangeError`를 던집니다.

취소하면 핸들이 즉시 reject되고 `execute(signal)`에 전달된 신호가 abort됩니다. 실행 중인 커맨드는 `execute`가 끝날 때까지 동시 실행 슬롯을 차지합니다. 기본 `drain()`은 대기 중인 커맨드와 취소되지 않은 실행 중 커맨드를 기다립니다. `drain({ includeCancelled: true })`는 취소 후 마무리 중인 작업도 기다리며, 큐를 `dispose()`한 뒤에도 이 조건이 적용됩니다.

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

`recentEvents`는 이벤트 로그의 구조 버전이 바뀔 때만 다시 만드는 동결 배열입니다.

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
  execute(command: HistoryCommand, options?: HistoryExecutionOptions): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  transaction<T>(
    label: string,
    fn: (tx: TransactionContext) => T | Promise<T>,
    options?: HistoryExecutionOptions,
  ): Promise<T>;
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
| `onError` | `(error: unknown) => void` | — | 리스너 및 퇴출 훅 에러를 처리합니다. |

`clear()`는 아무것도 되돌리지 않고 두 스택을 비웁니다. dirty 문서는 dirty 상태로 남습니다. `dispose()` 이후의 `clear()`는 다른 변경 메서드처럼 reject됩니다.

트랜잭션 콜백 안에서는 `tx`를 사용하세요. 그 안에서 매니저의 메서드를 동기적으로 호출하면 reject됩니다. `await` 이후의 호출은 외부 호출과 구분할 수 없어 트랜잭션 뒤에 대기하므로, 콜백 안에서 이를 await하면 끝나지 않습니다. 중첩 트랜잭션이 실행되는 동안 바깥 `tx`는 reject됩니다. await하거나 catch하지 않은 중첩 트랜잭션이 실패하면 바깥 트랜잭션도 롤백됩니다. 트랜잭션·`execute()` 롤백 또는 `undo()`/`redo()` 복구에 실패하면 `isDirty`가 `true`가 되며, 롤백 실패는 `AggregateError`로 reject됩니다(중첩 롤백 실패는 catch해도 바깥 트랜잭션이 reject됩니다).

**커맨드 훅 안에서 매니저를 호출하지 마세요.** 커맨드의 `execute`, `undo`, `redo` 안에서 `history.execute()`, `undo()`, `redo()`, `transaction()`을 호출하고 그 Promise를 await하거나 return하면 직렬화 큐가 교착 상태에 빠집니다. 새 작업은 현재 작업을 기다리고, 현재 작업은 새 작업을 기다리기 때문입니다. 트랜잭션 안에서의 동기 호출은 교착 대신 reject됩니다.

```ts
interface HistoryCommand {
  id?: string;
  label: string;
  mergeKey?: string;
  timestamp?: number;          // 기본값 Date.now()
  execute(signal?: AbortSignal): void | Promise<void>;
  undo(signal?: AbortSignal): void | Promise<void>;
  redo?(signal?: AbortSignal): void | Promise<void>;
  mergeWith?(next: HistoryCommand): HistoryCommand;
  dispose?(): void;            // called when the entry is evicted
}

interface TransactionContext {
  readonly signal?: AbortSignal;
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

interface HistoryExecutionOptions {
  signal?: AbortSignal;
}

interface HistoryManagerOptions {
  onError?: (error: unknown) => void;
  maxDepth?: number;
  mergeWindowMs?: number;
  onEvict?: (command: HistoryCommand, reason: HistoryEvictReason) => void;
}
```

`execute(command, { signal })`과 `transaction(label, fn, { signal })`은 시작 전과 커밋 전에 취소를 확인합니다. 신호는 커맨드의 `execute`, `tx.signal`, 중첩 트랜잭션에 전달됩니다. 커밋 전 취소 시 실행을 마친 커맨드를 역순으로 롤백하며, 이때 `undo`에는 신호를 전달하지 않습니다. 실행 도중 일부 상태를 변경한 뒤 throw하는 커맨드는 직접 복구해야 합니다. 매니저의 `undo()`와 `redo()`에는 신호 옵션이 없습니다.

`undoStack`과 `redoStack`은 각각 구조 버전이 바뀔 때만 다시 만드는 동결 배열입니다. `isBusy`처럼 스택과 무관한 값이 바뀌면 기존 배열 참조를 재사용합니다.

## ToolsetManager

```ts
class ToolsetManager<TToolId extends string, TContext = unknown>
  implements DisposableStore<ToolsetSnapshot<TToolId>> {
  constructor(config: ToolsetConfig<TToolId, TContext>, options?: ToolsetManagerOptions);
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

interface ToolsetManagerOptions {
  onError?: (error: unknown) => void;
}

interface ToolsetConfig<TToolId extends string, TContext = unknown> extends ToolsetManagerOptions {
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

`EditorCore`는 큐와 히스토리를 묶고 필요에 따라 도구 모음을 추가합니다. 각 매니저는 기존 인스턴스나 새 인스턴스를 만들 설정을 받습니다. `createEditorCore()`로 기본 큐와 히스토리를 생성합니다. `toolset`을 제공하면 반환 타입에 매니저가 포함되고, 생략하면 `editor.toolset`은 `undefined`입니다. 선택적 `toolset`이 있는 설정은 두 가능성을 모두 반환 타입에 반영합니다.

```ts
type QueuedHistoryOptions = Omit<QueuedCommand<unknown>, "execute">;

interface EditorCoreConfig<TToolId extends string, TContext = unknown> {
  queue?: PriorityCommandQueue | PriorityCommandQueueOptions;
  history?: HistoryManager | HistoryManagerOptions;
  toolset?: ToolsetManager<TToolId, TContext> | ToolsetConfig<TToolId, TContext>;
  onError?: (error: unknown) => void;
}

type ConfigWithToolset<TToolId extends string, TContext> = EditorCoreConfig<TToolId, TContext> &
  Required<Pick<EditorCoreConfig<TToolId, TContext>, "toolset">>;
type HeadlessConfig = EditorCoreConfig<never> & { toolset?: undefined };

class EditorCore<
  TToolId extends string = never,
  TContext = unknown,
  TConfig extends EditorCoreConfig<TToolId, TContext> =
    [TToolId] extends [never] ? HeadlessConfig : ConfigWithToolset<TToolId, TContext>,
> implements DisposableResource {
  readonly queue: PriorityCommandQueue;
  readonly history: HistoryManager;
  readonly toolset: TConfig extends { toolset: object }
    ? ToolsetManager<TToolId, TContext>
    : TConfig extends HeadlessConfig
      ? undefined
      : "toolset" extends keyof TConfig ? ToolsetManager<TToolId, TContext> | undefined : undefined;
  constructor(...args: [config?: EditorCoreConfig<TToolId, TContext> & TConfig] &
    (TConfig extends { toolset: object } ? [config: TConfig] : unknown));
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
  config: ConfigWithToolset<TToolId, TContext>,
): EditorCore<TToolId, TContext, ConfigWithToolset<TToolId, TContext>>;
function createEditorCore(config?: HeadlessConfig): EditorCore<never, unknown, HeadlessConfig>;
function createEditorCore<TToolId extends string, TContext = unknown>(
  config: EditorCoreConfig<TToolId, TContext>,
): EditorCore<TToolId, TContext, EditorCoreConfig<TToolId, TContext>>;
```

- `executeQueued(command, options?)`는 `history.execute(command, { signal })`을 호출하는 큐 작업을 등록합니다. 큐의 `label` 기본값은 `command.label`입니다. `options`에는 `id`, `label`, `priority`, `coalesceKey`, `signal`을 지정할 수 있습니다.
- `transactionQueued(label, fn, options?)`는 큐의 신호를 `history.transaction(label, fn, { signal })`에 전달합니다. 두 헬퍼 모두 취소 시 핸들이 즉시 reject됩니다. 롤백까지 기다리려면 `editor.queue.drain({ includeCancelled: true })`를 사용하세요.
- `onError`는 퍼사드가 새로 생성하는 매니저에 기본값으로 적용됩니다. 매니저 자체의 `onError`가 우선하며, 전달한 기존 인스턴스는 기존 핸들러를 사용합니다.
- `dispose()`는 도구 모음이 있으면 먼저 해제한 뒤 큐와 히스토리를 해제합니다. 반복 호출해도 안전합니다. 실패가 하나면 해당 에러를, 여러 개면 `AggregateError("Failed to dispose editor core.")`를 던집니다.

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
  captureHold?: (event: KeyboardEvent) => (() => void) | undefined;
}

interface BindShortcutsOptions {
  onError?: (error: unknown) => void;
  onRelease?: () => void;
}

function parseShortcut(value: string): ParsedShortcut;
function matchesShortcut(event: KeyboardEvent, shortcut: ParsedShortcut): boolean;
function bindShortcuts(
  target: EventTarget,
  bindings: readonly ShortcutBinding[],
  options?: BindShortcutsOptions,
): Unsubscribe;
function isEditableTarget(target: EventTarget | null | undefined): boolean;
function isSpaceControlTarget(target: EventTarget | null | undefined): boolean;
function getOwnerWindow(target: EventTarget): EventTarget | undefined;
```

## 이벤트와 퇴출

`onEvent(listener)`는 큐(`CommandExecutionEvent`), 히스토리(`HistoryEvent`), 도구 모음(`ToolsetEvent`)에서 동결된 이벤트를 전달합니다. 등록 시 `Unsubscribe`를 반환하며, 해제 후 등록하면 아무 일도 하지 않는 함수를 반환합니다. 히스토리와 도구 모음은 리스너를 제거하기 전에 마지막 `dispose` 이벤트를 발행합니다.

루트 진입점은 매니저가 내부에서 사용하는 `EventEmitter<TEvent>`도 내보냅니다. `emit`은 이벤트를 얕게 동결해 현재 리스너에게 동기적으로 전달합니다. 발행 도중 해제된 리스너는 건너뛰며, 리스너 에러는 `onError`로 전달한 뒤 나머지 리스너에 계속 알립니다.

`StoreEmitter`와 각 매니저는 `onError?: (error: unknown) => void`를 받습니다. `ToolsetManager`는 두 번째 인수의 `onError`를 설정 객체의 값보다 우선 적용합니다. 핸들러가 없으면 내부 `reportAsyncError`가 전역 `reportError`를 호출하거나 microtask에서 에러를 던집니다. 사용자 핸들러가 던진 에러도 같은 방식으로 보고됩니다.

```ts
class EventEmitter<TEvent> {
  constructor(onError?: (error: unknown) => void);
  get hasListeners(): boolean;
  on(listener: (event: TEvent) => void): Unsubscribe;
  emit(event: TEvent): void;
  clear(): void;
}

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

자원 정리: 항목이 히스토리를 떠날 때마다 `HistoryCommand.dispose?(): void`와 `HistoryManagerOptions.onEvict(command, reason)`가 실행됩니다. 사유는 `"depth"`(`maxDepth` 초과), `"branch"`(새 커맨드로 redo 스택 폐기), `"clear"`(`clear()`), `"dispose"`(`dispose()`, 진행 중이던 커맨드 포함)입니다. 기본 병합에서는 원본 커맨드 둘 다 dispose 합니다. 두 훅에서 던진 에러는 설정된 에러 핸들러에 전달되며 히스토리는 계속 동작합니다. 기록된 항목이 제거되면 이후 `"evict"` 이벤트가 발생합니다.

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
  onError?: (error: unknown) => void;
}

class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  constructor(readSnapshot: () => TSnapshot, options?: boolean | StoreEmitterOptions);
  getSnapshot(): TSnapshot;
  subscribe(listener: StoreListener): Unsubscribe;
  invalidate(eagerWithListeners?: boolean): void;
  flush(): void;       // 대기 중인 알림을 즉시 전달
  dispose(): void;
  [Symbol.dispose](): void;
}
```

`StoreEmitter`는 `options: boolean | StoreEmitterOptions`를 받습니다. 기본값 `true`는 알림을 microtask 단위로 묶습니다. 세 매니저 모두 `lazy: true`를 사용합니다. lazy 모드에서는 스냅샷을 읽거나 활성 리스너에 알림을 전달할 때 다시 계산합니다. `invalidate(true)`를 호출하면 리스너가 있을 때 즉시 계산하되 알림 배치 설정은 그대로 따릅니다.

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

React 어댑터는 스토어, `selector`, `isEqual`의 참조를 기준으로 읽기 캐시를 관리하고, 커밋된 선택 값은 effect에서 기록합니다. 참조가 바뀌면 다음 읽기에서 다시 계산합니다. 반복 계산을 줄이려면 모듈 수준 함수나 `useCallback`으로 참조를 유지하세요.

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
