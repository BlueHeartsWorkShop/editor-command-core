**English** | [한국어](./api.ko.md)

# API Reference

| Entry point | Contents |
| --- | --- |
| `editor-command-core` | Core classes, types and store primitives |
| `editor-command-core/react` | React hooks |
| `editor-command-core/vue` | Vue 3 composables |
| `editor-command-core/svelte` | Svelte store factories |

All four entry points support ESM and CommonJS. The package declares `sideEffects: false`.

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

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `concurrency` | `number` | `1` | Positive integer, otherwise `RangeError`. |
| `maxEventLog` | `number` | `50` | Nonnegative integer; `0` disables the log. |
| `autoStart` | `boolean` | `true` | `false` creates a paused queue. |
| `batchNotifications` | `boolean` | `true` | Notify in a microtask. |
| `onError` | `(error: unknown) => void` | — | Handles listener and internal cleanup errors. |

`enqueue` throws if the queue is disposed, or `RangeError` if `priority` is not finite.

Cancellation rejects the handle immediately and aborts the signal passed to `execute(signal)`. A running command holds its concurrency slot until `execute` settles. By default, `drain()` waits for pending commands and uncancelled running commands. `drain({ includeCancelled: true })` also waits for cancelled tasks to settle, including after queue disposal.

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

`recentEvents` is a frozen array cached by the event log’s structural version.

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

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `maxDepth` | `number` | `Infinity` | Nonnegative integer or `Infinity`. |
| `mergeWindowMs` | `number` | `500` | Finite and nonnegative. |
| `onEvict` | `(command, reason) => void` | — | Called when a command is evicted (`"depth"`, `"branch"`, `"clear"`, `"dispose"`). See [Events and eviction](#events-and-eviction). |
| `onError` | `(error: unknown) => void` | — | Handles listener and eviction hook errors. |

`clear()` empties both stacks without undoing anything. A dirty document stays dirty. After `dispose()`, `clear()` rejects like the other mutators.

Inside a transaction callback, use `tx`. Calling the manager's own methods synchronously there rejects. After an `await` such a call cannot be told apart from an outside caller, so it is queued behind the transaction: awaiting it inside the callback never settles. While a nested transaction runs, the outer `tx` rejects. A failed nested transaction that was never awaited or caught rolls back the outer one. If rollback or recovery fails — in a transaction, a failed `execute()`, or a failed `undo()`/`redo()` — `isDirty` becomes `true` (and rollback failures reject with `AggregateError`; nested rollback failures still reject the outer transaction even when caught).

**Do not call the manager from a command hook.** Calling `history.execute()`, `undo()`, `redo()` or `transaction()` from inside a command's `execute`, `undo` or `redo` and awaiting or returning that promise deadlocks the serialized queue: the new operation waits for the current one, which waits for the new one. Inside a transaction, a synchronous call rejects instead.

```ts
interface HistoryCommand {
  id?: string;
  label: string;
  mergeKey?: string;
  timestamp?: number;          // default Date.now()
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

`execute(command, { signal })` and `transaction(label, fn, { signal })` check for cancellation before starting and before committing. The signal reaches command `execute` hooks, `tx.signal`, and nested transactions. Cancellation before commit rolls back successfully executed commands in reverse order, with no signal passed to rollback `undo` hooks. A command that throws after applying partial changes is responsible for reverting them. The manager's `undo()` and `redo()` take no signal options.

`undoStack` and `redoStack` are frozen arrays cached by each stack’s structural version. Changes to fields such as `isBusy` reuse the existing array references.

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

`EditorCore` composes queue and history with an optional toolset. Pass existing instances or configuration for new ones. Call `createEditorCore()` for a default queue and history. Passing a `toolset` gives the return type a toolset manager, while omitting it makes `editor.toolset` `undefined`. A config typed with an optional `toolset` reflects both possibilities in the return type.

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

- `executeQueued(command, options?)` enqueues a task that calls `history.execute(command, { signal })`. The queue label defaults to `command.label`. Options accept `id`, `label`, `priority`, `coalesceKey`, and `signal`.
- `transactionQueued(label, fn, options?)` passes the queue's signal to `history.transaction(label, fn, { signal })`. Both helpers reject the handle immediately on cancellation. Use `editor.queue.drain({ includeCancelled: true })` to wait for rollback to finish.
- `onError` supplies the default handler for managers the facade creates. Each manager's own `onError` takes precedence, and prebuilt instances retain their existing handlers.
- `dispose()` disposes the toolset if present, then the queue and history. It is idempotent and throws one failure as-is or multiple failures as `AggregateError("Failed to dispose editor core.")`.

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

## Events and eviction

`onEvent(listener)` delivers frozen events from the queue (`CommandExecutionEvent`), history (`HistoryEvent`), and toolset (`ToolsetEvent`). It returns an `Unsubscribe`, or a no-op after disposal. History and toolset emit a final `dispose` event before clearing their listeners.

The root entry point also exports `EventEmitter<TEvent>`, which the managers use internally. `emit` shallow-freezes the event and delivers it synchronously to current listeners. It skips listeners removed during emission and routes listener errors to `onError` before continuing delivery.

`StoreEmitter` and each manager accept `onError?: (error: unknown) => void`. For `ToolsetManager`, the second argument's handler takes precedence over the config handler. The internal `reportAsyncError` fallback calls global `reportError` when available or throws in a microtask. It also reports errors thrown by a custom handler.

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

Resource cleanup: `HistoryCommand.dispose?(): void` and `HistoryManagerOptions.onEvict(command, reason)` run whenever an entry leaves history: `"depth"` (over `maxDepth`), `"branch"` (redo stack dropped by a new command), `"clear"` (`clear()`), or `"dispose"` (`dispose()`, including commands still in flight). By default a merged entry disposes both source commands. Errors thrown by either hook are routed to the configured error handler and history continues. An `"evict"` event follows removal of a recorded entry.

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
  onError?: (error: unknown) => void;
}

class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  constructor(readSnapshot: () => TSnapshot, options?: boolean | StoreEmitterOptions);
  getSnapshot(): TSnapshot;
  subscribe(listener: StoreListener): Unsubscribe;
  invalidate(eagerWithListeners?: boolean): void;
  flush(): void;       // deliver a pending notification now
  dispose(): void;
  [Symbol.dispose](): void;
}
```

`StoreEmitter` accepts `options: boolean | StoreEmitterOptions`. The default `true` enables microtask batching. All three managers use `lazy: true`. Lazy snapshots are rebuilt on read or when flushing to active listeners. Calling `invalidate(true)` rebuilds immediately if listeners are present and still follows the configured notification batching.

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

The React adapter scopes its read cache to the store, `selector`, and `isEqual` references and records the committed selection in an effect. A reference change recomputes the selection on the next read. Use module-level functions or `useCallback` to avoid repeated work.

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
