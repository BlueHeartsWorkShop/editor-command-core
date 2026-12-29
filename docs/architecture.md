**English** | [한국어](./architecture.ko.md)

# Architecture

```text
IndexedBinaryHeap ──▶ PriorityCommandQueue ─┐
                         HistoryManager ────┼─▶ StoreEmitter ──▶ ExternalStore ──▶ adapters
                         ToolsetManager ────┘   (lazy snapshots)
                              ▲  shortcuts (bindShortcuts)
                    EditorCore (queue + history + optional toolset)
```

The three managers can be used independently and share store and event primitives. `EditorCore` composes them.

## Module layout (v0.3.0)

In v0.3.0, the internal modules under `src/` are grouped by responsibility.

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

The package exposes four public entry points (`.`, `./react`, `./vue`, `./svelte`) in ESM and CommonJS and declares `sideEffects: false`. The root entry point is `src/index.ts`, and each framework entry point maps to its adapter module.

## BinaryHeap and FIFO tie-breaking

`BinaryHeap<T>` is an array-backed min-heap ordered by a comparator. The queue itself now uses `IndexedBinaryHeap` (below) with the same comparator; the cost table here applies to `BinaryHeap`.

| Operation | Cost |
| --- | --- |
| `push`, `pop` | O(log n) |
| `peek`, `size` | O(1) |
| `find`, `replaceWhere` | O(n) search, O(log n) reorder |
| `removeWhere` | O(n), including re-heapify |

A binary heap is not stable on its own. The queue gives every command an increasing `sequence` and compares `priority` first, then `sequence`:

```ts
(a, b) => a.priority - b.priority || a.sequence - b.sequence
```

Equal priorities therefore run first in, first out.

## Coalescing and cancellation lifecycle

```text
queued ──▶ running ──▶ completed
  │           ├──────▶ failed
  │           └──────▶ cancelled
  ├──────────────────▶ cancelled
  └──────────────────▶ coalesced
```

- Coalescing only looks at pending commands. The replacement reuses the old `sequence` and takes `min(old, new)` priority, so repeated updates cannot starve a key.
- A superseded promise rejects with `CommandCoalescedError`. It does not count towards `cancelledCount`.
- Cancelling rejects the promise with `CommandCancelledError` and aborts the signal passed to `execute`. A later result or error from that command is ignored.
- A cancelled running command still occupies its concurrency slot until `execute` settles. `drain({ includeCancelled: true })` waits for that work as well.
- Each command ends in exactly one final status.

## Serialized history

Every operation is chained onto one promise tail, so `execute`, `undo`, `redo` and `transaction` run strictly one after another. A failed operation does not block the next one.

A transaction has its own inner chain. `tx.execute` calls run in call order, even if not awaited. The first failure stops later operations, then applied commands are undone in reverse. If an undo also fails, an `AggregateError` carries every error.

Undoing or redoing a transaction entry is atomic in the same way: if a step fails, the steps already applied are reverted.

### Savepoint cursor invariants

Every committed state gets a unique cursor number. Each entry stores the cursor `before` and `after` it.

1. `undo` moves the cursor to the entry's `before`; `redo` moves it to `after`.
2. Cursor numbers are never reused, so a new branch cannot look like the saved state.
3. `isDirty` is exactly `cursor !== savedCursor`.
4. If no stack position can reach the saved cursor, `savedCursor` becomes `null`.

Merging replaces the previous entry with one that ends at a new cursor, so a state saved between the two merged commands is no longer reachable.

## Tool state: FSM plus push-down stack

`ToolsetManager` has two layers.

| Layer | Behaves as | Changed by | Checked against |
| --- | --- | --- | --- |
| Base tool | Finite state machine | `activate` | `transitions` table and `canActivate` |
| Temporary tools | Push-down stack | `pushTemporary` / `popTemporary` | `canActivate` |

The active tool is the top of the stack, or the base tool when the stack is empty.

- `activate` clears the whole stack (calling `onExit` for each temporary tool), then leaves the old base tool and enters the new one. `onResume` is not called for tools cleared this way. Activating the current base tool while temporaries exist re-runs its `onExit` and `onEnter`.
- With hold shortcuts, keys may be released out of order. A released tool that is not on top is only marked, and is popped once it reaches the top.
- While a hook runs the manager is busy, and further tool changes return `false` or `undefined`.

## IndexedBinaryHeap and RingBuffer (v0.2.0)

`PriorityCommandQueue` stores pending commands in an `IndexedBinaryHeap<number, QueueEntry>`: a min-heap plus a `Map` from key to heap index. Every entry gets an increasing numeric key.

| Operation | Cost |
| --- | --- |
| `has`, `get`, `peek`, `size` | O(1) |
| `set` (insert or update), `delete`, `pop` | O(log n) |

Cancelling or coalescing a pending command is therefore a keyed O(log n) update instead of the O(n) scan that `BinaryHeap.find`/`removeWhere`/`replaceWhere` need. The comparator is unchanged, so FIFO tie-breaking is preserved. `BinaryHeap` is still exported.

The queue's `recentEvents` log is a fixed-size ring buffer (`maxEventLog` slots, a head index and a count). Appending overwrites the oldest slot in O(1); there is no `Array.shift`. The ring buffer is internal and not exported. A snapshot copies it out in order.

## Lazy StoreEmitter (v0.2.0)

`StoreEmitter` takes `boolean | StoreEmitterOptions`. All three managers use `lazy: true`. In lazy mode, `invalidate()` marks the snapshot dirty and schedules notification. A read or a flush to active listeners rebuilds it. On state changes, `ToolsetManager` uses `invalidate(true)` to compute the snapshot and `availableTools` immediately when subscribers are present, while still batching notifications in a microtask.

Referential stability is unchanged: between changes `getSnapshot()` returns the same frozen object.

## Shortcut engine (v0.2.0)

`ToolsetManager.bindShortcuts` uses the standalone `bindShortcuts` engine. A hold release marks a temporary frame, and the manager pops released frames from the top of the stack when it is no longer busy. Ordinary press bindings call `onPress` on keydown. Ordinary hold bindings call `onHoldStart` on keydown and `onHoldEnd` once on keyup, blur/focusout, or unbind.

## EditorCore facade (v0.2.0)

```text
EditorCore ── queue    (PriorityCommandQueue)
           ├─ history  (HistoryManager)
           └─ toolset  (optional ToolsetManager)
executeQueued / transactionQueued: queue task ──AbortSignal──▶ history.execute / history.transaction
dispose(): toolset ▶ queue ▶ history
```

`EditorCore` can compose queue and history in headless mode. Both queued helpers pass the queue task signal to history. History checks for cancellation before starting and before committing, and rolls back successfully executed commands if cancellation occurs before commit. Rollback runs without the aborted signal. Disposal attempts every configured manager and then throws any collected errors.

## Event and lifecycle flow (v0.2.0)

`onEvent` listeners are separate from `subscribe` listeners: events describe what happened, snapshots describe the state afterwards.

1. A state change updates internal state and calls `store.invalidate()`.
2. `emitEvent` runs inside the same operation, after the state is fresh, so `getSnapshot()` inside an event listener already reflects the change.
3. The public `EventEmitter<TEvent>` freezes the event and delivers it synchronously to a copy of the listener set. It skips listeners removed during emission and routes listener errors to `onError` while continuing delivery.
4. Snapshot subscribers receive batched microtask notifications by default.

Stores and managers share error handling. `EditorCore` supplies `onError` as a default for the managers it creates, and each manager can override it. With no handler, or when a custom handler throws, the internal `reportAsyncError` reports via global `reportError` or a microtask throw.

History eviction: when an entry leaves the stacks (`"depth"`, `"branch"`, `"clear"`, `"dispose"`), `command.dispose()` runs, then `onEvict`, then the `"evict"` event. By default, a merged entry carries the disposers of both commands. If `dispose()` happens while a command is in flight, that command is discarded the same way (`"dispose"`), no events are emitted after disposal, and `savedCursor` is left alone.

During `dispose()`, history and toolset emit a final `dispose` event. Each manager clears its event listeners and flushes its store before disposing the store.

## Notifications and snapshots

Reads after a change return the current snapshot, and reads between changes return the same shallow-frozen object. The history's `undoStack` and `redoStack` and the queue's `recentEvents` each use a structural version to rebuild their frozen array only when the corresponding stack or log changes. Changes to unrelated fields such as `isBusy` or `isPaused` preserve those array references.

When the top temporary tool is waiting to be released, `ToolsetManager.getSnapshot()` schedules a single microtask to flush the release. The read returns the current snapshot, and the microtask pops the temporary tool, runs its transition hooks, and updates the snapshot outside the concurrent render.

The React adapter tracks `selector` and `isEqual` in the local cache of the getter passed to `useSyncExternalStore`. It records the committed selection in an effect, keeping concurrent renders free of shared ref mutations.
