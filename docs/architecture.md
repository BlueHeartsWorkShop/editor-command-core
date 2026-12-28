**English** | [한국어](./architecture.ko.md)

# Architecture

```text
BinaryHeap ──▶ PriorityCommandQueue ─┐
                    HistoryManager ──┼─▶ StoreEmitter ──▶ ExternalStore ──▶ adapters
                    ToolsetManager ──┘
```

The three managers do not depend on each other. They share only the store layer.

## BinaryHeap and FIFO tie-breaking

`BinaryHeap<T>` is an array-backed min-heap ordered by a comparator.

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

## Notifications and snapshots

State changes call `invalidate()`, which builds a new frozen snapshot **synchronously** and schedules one microtask to notify listeners.

- `getSnapshot()` is current immediately after a change.
- Several changes in one tick produce one notification.
- Between changes, `getSnapshot()` returns the same object. `useSyncExternalStore` requires this referential stability to avoid render loops.
- A listener that throws does not stop the others; its error is rethrown in a separate microtask.

Snapshots are frozen shallowly, and their arrays are frozen copies.
