**English** | [한국어](./api.ko.md)

# API Reference

| Entry point | Contents |
| --- | --- |
| `editor-command-core` | Core classes, types and store primitives |
| `editor-command-core/react` | React hooks |
| `editor-command-core/vue` | Vue 3 composables |
| `editor-command-core/svelte` | Svelte store factories |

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

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `concurrency` | `number` | `1` | Positive integer, otherwise `RangeError`. |
| `maxEventLog` | `number` | `50` | Nonnegative integer; `0` disables the log. |
| `autoStart` | `boolean` | `true` | `false` creates a paused queue. |
| `batchNotifications` | `boolean` | `true` | Notify in a microtask. |

`enqueue` throws if the queue is disposed, or `RangeError` if `priority` is not finite.

**Respect the abort signal.** `execute(signal)` should stop when `signal` aborts. Cancelling rejects the handle at once and `drain()` stops waiting for that command, but a command that ignores the signal keeps running and holds its concurrency slot until it settles. `dispose()` releases every `drain()` waiter and publishes a final idle snapshot.

```ts
interface QueuedCommand<TResult = unknown> {
  id?: string;                 // default "command-N"
  label?: string;
  priority?: CommandPriority;  // default CommandPriority.NORMAL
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

### CommandPriority and errors

```ts
const CommandPriority: { CRITICAL: 0; HIGH: 10; NORMAL: 20; LOW: 30; IDLE: 40 };
type CommandPriority = number;
```

| Error | `code` | Properties |
| --- | --- | --- |
| `CommandCoalescedError` | `"COMMAND_COALESCED"` | `id` of the superseded command |
| `CommandCancelledError` | `"COMMAND_CANCELLED"` | `id`, `cause` (the cancel reason) |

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

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `maxDepth` | `number` | `Infinity` | Nonnegative integer or `Infinity`. |
| `mergeWindowMs` | `number` | `500` | Finite and nonnegative. |
| `onEvict` | `(command, reason) => void` | — | Called when a command is evicted (`"depth"`, `"branch"`, `"clear"`, `"dispose"`). See [Events and eviction](#events-and-eviction). |

`clear()` empties both stacks without undoing anything. A dirty document stays dirty. After `dispose()`, `clear()` rejects like the other mutators.

Inside a transaction callback, use `tx`. Calling the manager's own methods synchronously there rejects. After an `await` such a call cannot be told apart from an outside caller, so it is queued behind the transaction: awaiting it inside the callback never settles. While a nested transaction runs, the outer `tx` rejects. A failed nested transaction that was never awaited or caught rolls back the outer one. If rollback or recovery fails — in a transaction, a failed `execute()`, or a failed `undo()`/`redo()` — `isDirty` becomes `true` (and rollback failures reject with `AggregateError`; nested rollback failures still reject the outer transaction even when caught).

**Do not call the manager from a command hook.** Calling `history.execute()`, `undo()`, `redo()` or `transaction()` from inside a command's `execute`, `undo` or `redo` and awaiting or returning that promise deadlocks the serialized queue: the new operation waits for the current one, which waits for the new one. Inside a transaction, a synchronous call rejects instead.

```ts
interface HistoryCommand {
  id?: string;
  label: string;
  mergeKey?: string;
  timestamp?: number;          // default Date.now()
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
  transactionSize?: number;    // direct children of a transaction entry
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

The constructor throws on duplicate tool ids or an unknown `initialTool`, and calls the initial tool's `onEnter` with `from: null`.

| Method | Returns `false` / `undefined` when |
| --- | --- |
| `canTransitionTo` | Unknown tool, disposed, disallowed by `transitions`, or `canActivate` fails |
| `activate` | Called from a hook, disposed, already the only active tool, or `canTransitionTo` fails |
| `pushTemporary` | Called from a hook, disposed, unknown, already active, or `canActivate` fails |
| `popTemporary` | Called from a hook, disposed, or the stack is empty |

`refresh()` recomputes `availableTools` and notifies subscribers; call it after changing `context`.

Hook errors: if `onEnter` throws in `pushTemporary`, the push is rolled back. In `activate` and `popTemporary` the transition completes and the errors are rethrown (`AggregateError` if several). A `canActivate` that throws while the snapshot is computed marks that tool unavailable and reports the error.

Shortcuts: standalone modifiers (`"Alt"`, `"Shift"`, …) and shifted digits (`"Shift+1"`) are supported. A matching keydown is `preventDefault`ed. Events already `defaultPrevented`, typing in editable fields, and Space on buttons, links and similar controls are ignored.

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
  availableTools: readonly TToolId[]; // as of the last state change or refresh()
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

Optional facade (v0.2.0) that composes the three managers. Each of `queue`, `history` and `toolset` accepts either a ready instance (used as is) or the options/config for a new one. `toolset` is required.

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

- `executeQueued(command, options?)` enqueues a task that calls `history.execute(command)`. The queue `label` defaults to `command.label`; `options` (`id`, `label`, `priority`, `coalesceKey`, `signal`) override it. The handle resolves when the history operation settles, and the task throws if its `signal` is already aborted.
- `transactionQueued(label, fn, options?)` does the same for `history.transaction(label, fn)`.
- `dispose()` disposes `toolset`, `queue` and `history` in that order and is idempotent. One failure is rethrown as is; several are thrown as `AggregateError("Failed to dispose editor core.")`.

## Shortcuts

The shortcut engine used by `ToolsetManager.bindShortcuts` is exported on its own (v0.2.0), so you can bind keys without a toolset. Same rules as the toolset: matching keydowns are `preventDefault`ed; `defaultPrevented` events, editable targets, IME composition, key repeat and Space on buttons or links are ignored. Hold bindings end on keyup, blur/focusout or when the returned `Unsubscribe` runs.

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

## Events and eviction

`onEvent(listener)` is available on `PriorityCommandQueue` (listener receives `CommandExecutionEvent`), `HistoryManager` (`HistoryEvent`) and `ToolsetManager` (`ToolsetEvent`). It returns an `Unsubscribe`, and returns a no-op after `dispose()`. Events are frozen. A listener that throws does not affect the others; its error is reported asynchronously. Listeners are cleared on `dispose()`; history and toolset emit a final `dispose` event first.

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

Resource cleanup: `HistoryCommand.dispose?(): void` and `HistoryManagerOptions.onEvict(command, reason)` run whenever an entry leaves history: `"depth"` (over `maxDepth`), `"branch"` (redo stack dropped by a new command), `"clear"` (`clear()`), or `"dispose"` (`dispose()`, including commands still in flight). A merged entry disposes both source commands. Errors thrown by either hook are reported asynchronously and never break history; an `"evict"` event is emitted afterwards.

`RollbackFailureError` (exported) is what rollback/recovery failures reject with, so you can detect that the document may no longer match the history cursor: `error instanceof RollbackFailureError` or `error.code === "ROLLBACK_FAILURE"`.

## Store primitives

```ts
type StoreListener = () => void;
type Unsubscribe = () => void;

interface ExternalStore<TSnapshot> {
  subscribe(listener: StoreListener): Unsubscribe;
  getSnapshot(): TSnapshot;
}

interface DisposableResource { [Symbol.dispose](): void; } // structurally the standard Disposable

interface DisposableStore<TSnapshot> extends ExternalStore<TSnapshot>, DisposableResource {
  dispose(): void;
}

const DISPOSE_SYMBOL: typeof Symbol.dispose; // falls back to Symbol.for("Symbol.dispose")

interface StoreEmitterOptions {
  batchNotifications?: boolean;  // default true
  lazy?: boolean;                // default false
}

class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  constructor(readSnapshot: () => TSnapshot, options?: boolean | StoreEmitterOptions);
  getSnapshot(): TSnapshot;
  subscribe(listener: StoreListener): Unsubscribe;
  invalidate(): void;  // mark dirty (lazy) or re-read (eager), then notify
  flush(): void;       // deliver a pending notification now
  dispose(): void;
  [Symbol.dispose](): void;
}
```

`StoreEmitter` accepts `options: boolean | StoreEmitterOptions` (default `true`, meaning `batchNotifications`). With `lazy: true`, `invalidate()` only marks the snapshot dirty; it is recomputed on `getSnapshot()` or when a notification is flushed to active listeners. `PriorityCommandQueue` and `HistoryManager` use lazy emitters.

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
  toArray(): T[];                                   // heap order, not sorted
  find(predicate: (item: T) => boolean): T | undefined;
  removeWhere(predicate: (item: T) => boolean): T[];
  replaceWhere(predicate: (item: T) => boolean, updater: (item: T) => T): boolean; // first match
}
```

## IndexedBinaryHeap

Min-heap with a key-to-index map (v0.2.0). `PriorityCommandQueue` uses it for pending commands, so keyed lookup is O(1) and keyed update/removal is O(log n). The queue's event log is an internal fixed-size ring buffer (O(1) append, not exported).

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

Every adapter accepts an optional `selector` and `isEqual` (default `Object.is`). The selected value is only republished when `isEqual` says it changed. `SnapshotSelector` and `EqualityFn` are exported from each adapter entry point.

React: a new selector reference invalidates the cached result and re-runs on the next read, so keep selectors stable (module-level function or `useCallback`). If the selector returns a new object each time, pass an `isEqual` such as a shallow comparison.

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
