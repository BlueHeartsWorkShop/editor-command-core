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

class StoreEmitter<TSnapshot> implements DisposableStore<TSnapshot> {
  constructor(readSnapshot: () => TSnapshot, batchNotifications?: boolean);
  getSnapshot(): TSnapshot;
  subscribe(listener: StoreListener): Unsubscribe;
  invalidate(): void;  // re-read the snapshot and notify
  flush(): void;       // deliver a pending notification now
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
  toArray(): T[];                                   // heap order, not sorted
  find(predicate: (item: T) => boolean): T | undefined;
  removeWhere(predicate: (item: T) => boolean): T[];
  replaceWhere(predicate: (item: T) => boolean, updater: (item: T) => T): boolean; // first match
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
