**English** | [한국어](./architecture.ko.md)

# Architecture

```text
IndexedBinaryHeap ──▶ PriorityCommandQueue ─┐
                         HistoryManager ────┼─▶ StoreEmitter ──▶ ExternalStore ──▶ adapters
                         ToolsetManager ────┘   (lazy: queue, history)
                              ▲  shortcuts (bindShortcuts)
                    EditorCore (optional facade over all three)
```

The three managers do not depend on each other. They share only the store layer. `EditorCore` is an optional composition layer on top.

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
- A cancelled running command still occupies its slot until `execute` settles. This keeps the concurrency limit truthful.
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

`StoreEmitter` takes `boolean | StoreEmitterOptions` (`batchNotifications`, `lazy`). In lazy mode, `invalidate()` only marks the snapshot dirty and schedules a notification. The snapshot is rebuilt when someone calls `getSnapshot()`, or when the flush reaches at least one listener. With no subscribers and no reads, a burst of queue activity builds no snapshots at all. A flush skips listeners if the rebuilt snapshot is identical to the last one notified. `PriorityCommandQueue` and `HistoryManager` are lazy; `ToolsetManager` is eager.

Referential stability is unchanged: between changes `getSnapshot()` returns the same frozen object.

## Shortcut engine (v0.2.0)

Key handling helpers live in a standalone module: `parseShortcut`, `matchesShortcut`, `bindShortcuts` and the target helpers. `ToolsetManager.bindShortcuts` reuses `parseShortcut`, `matchesShortcut`, `isEditableTarget`, `isSpaceControlTarget` and `getOwnerWindow` from that module, and implements its own keyboard/focus listener loop to coordinate temporary-tool frames and deferred releases with the manager's `busy` flag. Press bindings fire `onPress` on keydown. Hold bindings fire `onHoldStart` on keydown and `onHoldEnd` once on keyup, blur/focusout or unbind, even if the key is released while `onHoldStart` is still running.

## EditorCore facade (v0.2.0)

```text
EditorCore ── queue    (PriorityCommandQueue)
           ├─ history  (HistoryManager)
           └─ toolset  (ToolsetManager)
executeQueued / transactionQueued: queue task ──▶ history.execute / history.transaction
dispose(): toolset ▶ queue ▶ history
```

`EditorCore` adds no state of its own. Its queued helpers let history operations obey queue priority, cancellation and coalescing. Disposal always attempts all three managers and then throws the collected errors.

## Event and lifecycle flow (v0.2.0)

`onEvent` listeners are separate from `subscribe` listeners: events describe what happened, snapshots describe the state afterwards.

1. A state change updates internal state and calls `store.invalidate()`.
2. `emitEvent` runs inside the same operation, after the state is fresh, so `getSnapshot()` inside an event listener already reflects the change.
3. The event object is frozen and delivered to a copy of the listener set. A listener removed mid-emission is skipped, and a throwing listener is reported with `reportError` (or rethrown in a microtask) without affecting others.
4. Snapshot subscribers are notified later in a microtask.

History eviction: when an entry leaves the stacks (`"depth"`, `"branch"`, `"clear"`, `"dispose"`), `command.dispose()` runs, then `onEvict`, then the `"evict"` event. A merged entry carries the disposers of both commands. If `dispose()` happens while a command is in flight, that command is discarded the same way (`"dispose"`), no events are emitted after disposal, and `savedCursor` is left alone.

On `dispose()`, each manager emits its final `dispose` event (history and toolset), clears listeners, publishes a last snapshot, then disposes the store, so subscribers see the final idle state.

## Notifications and snapshots

State changes call `invalidate()`, which schedules a microtask to notify listeners (in eager mode, used by `ToolsetManager`, the new frozen snapshot is built synchronously; in lazy mode, used by `PriorityCommandQueue` and `HistoryManager`, it is rebuilt on `getSnapshot()` or when flushing to active listeners).

- `getSnapshot()` is current immediately after a change.
- Several changes in one tick produce one notification.
- Between changes, `getSnapshot()` returns the same object. `useSyncExternalStore` requires this referential stability to avoid render loops.
- A listener that throws does not stop the others; its error is rethrown in a separate microtask.

Snapshots are frozen shallowly, and their arrays are frozen copies.
