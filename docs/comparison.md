**English** | [한국어](./comparison.ko.md)

# Comparison

`editor-command-core` focuses on the headless command, history, and tool-state layer of a custom editor. Most alternatives solve one of those three problems in isolation, bind to a specific state manager, or ship a complete domain-specific editor (canvas or rich text). Third-party features change between releases, so check each project's documentation before deciding.

## Feature table

| | `editor-command-core` | [`p-queue`](https://github.com/sindresorhus/p-queue) | [`zundo`](https://github.com/charkour/zundo) / [`redux-undo`](https://github.com/omnidan/redux-undo) | [`immer` patches](https://immerjs.github.io/immer/patches/) | [`xstate`](https://github.com/statelyai/xstate) | Full editors ([`tldraw`](https://github.com/tldraw/tldraw) / [`ProseMirror`](https://prosemirror.net/) / [`Lexical`](https://lexical.dev/)) |
| --- | --- | --- | --- | --- | --- | --- |
| Main focus | Editor core: queue + history + toolset | Async task queue | Snapshot undo/redo for Zustand / Redux | Immutable state diffs & patches | General actor & statechart engine | Complete canvas or rich-text editor |
| Runtime dependencies | Zero | Check package manifest | Zustand or Redux | `immer` | `xstate` | Framework & editor packages |
| Rendering / document model | Agnostic | Agnostic | Tied to store state | Plain JS / immutable state | Agnostic | Built-in canvas or rich-text model |
| Priority async queue + coalescing | Built-in (`coalesceKey`, FIFO tie-break, `AbortSignal`) | Priority & `AbortSignal`; no built-in key coalescing | No | No | Actor mailboxes (no priority coalescing queue) | Domain-specific internal pipelines |
| Undo/redo model | Async command pattern (`execute`/`undo`/`redo`) | No | State snapshots | Sync JSON-like patches | Custom | Domain-specific document transactions |
| Nested transactions & rollback | Built-in (`tx.transaction`, rejects with `AggregateError` on rollback failure) | No | No | Manual patch grouping | No | Built-in for own document model |
| Time-windowed command merging | Built-in (`mergeKey`, `mergeWindowMs`, `mergeWith`) | No | Throttling / equality filters | Manual patch squashing | No | Domain-specific |
| Temporary tool stack (PDA/FSM) | Built-in (`pushTemporary`/`popTemporary`) | No | No | No | General statecharts (no built-in tool stack) | Built-in (for canvas editors like `tldraw`) |
| Press & hold keyboard shortcuts | Built-in (`Space` hold, IME/editable/dead-key guards) | No | No | No | No | Built-in |
| UI framework bindings | Optional React, Vue 3, Svelte adapters | None | Zustand / Redux bindings | None | Official React, Vue, Svelte packages | Usually React or DOM-specific |
| Unified facade | `EditorCore` / `createEditorCore` (queue + history + toolset, queued history ops, one `dispose()`) | No | No | No | No | Built into the editor instance |
| Queue internals | `IndexedBinaryHeap` (O(1) lookup, O(log n) keyed update/removal), O(1) ring-buffer event log | — | — | — | — | — |
| Snapshots & subscriptions | Lazy queue snapshots; React/Vue/Svelte `selector` + `isEqual` | Event emitter | Via Zustand / Redux selectors | None | Actor subscriptions | Framework-specific |
| Typed lifecycle events | `onEvent` on queue, history and toolset | Event emitter | No | No | Inspection API | Domain-specific |
| Resource eviction | `command.dispose`, `onEvict` (`depth` / `branch` / `clear` / `dispose`) | No | Depth limit only | No | No | Domain-specific |

## Async queues (`p-queue`)

`p-queue` is a battle-tested promise queue with concurrency limits, priorities, timeouts, rate limiting (`interval`/`intervalCap`), and `AbortSignal` support. If you need general-purpose rate-limited concurrency for HTTP requests or background jobs, `p-queue` is a better fit.

`editor-command-core`'s `PriorityCommandQueue` is tailored to interactive editors:

- **Key-based coalescing (`coalesceKey`)**: repeated preview renders or layout recomputations replace the pending entry in place while preserving the higher priority (`Math.min`) and rejecting the superseded handle with `CommandCoalescedError`.
- **External store contract**: exposes `subscribe()` and `getSnapshot()` with microtask batching and a bounded `recentEvents` log, so toolbar spinners or status panels can subscribe directly without glue code.
- **No rate-limiting intervals**: `PriorityCommandQueue` focuses on concurrency, priority, pause/resume, and cancellation rather than time-based throttling.

## Store-level undo/redo (`zundo`, `redux-undo`, `immer` patches)

Snapshot middleware like `zundo` (for Zustand) and `redux-undo` (for Redux) record state snapshots automatically on every store update. `immer`'s `produceWithPatches` records minimal forward/inverse patches for synchronous state transitions. Both approaches are convenient when your entire editor state lives in a single synchronous JS store and fits comfortably in memory.

`HistoryManager` takes the **command pattern** approach instead:

- **Async & external side effects**: commands can run `async` work (e.g., WebGL/Canvas buffers, WebAssembly/Rust engines, IndexedDB, or remote asset handles) and define custom `undo()`/`redo()` logic.
- **Atomic nested transactions**: `history.transaction()` and `tx.transaction()` automatically roll back applied commands in reverse order on failure, propagate rollback failures (`AggregateError`) across nested boundaries, and mark the history dirty (`isDirty = true`) if rollback fails.
- **Time-windowed merging**: continuous drags or slider adjustments with the same `mergeKey` collapse into one undo step within `mergeWindowMs` (with flat merge chains that avoid deep call-stack growth).
- **Framework- and store-independent**: works alongside Zustand, Redux, Pinia, plain classes, or non-JS engines.

If you need multiplayer CRDT undo/redo where each user undoes only their own operations on a shared document, use a CRDT library such as [`yjs`](https://docs.yjs.dev/api/undo-manager) (`Y.UndoManager`) instead.

## State machines (`xstate`)

`xstate` is a full actor and statechart runtime supporting hierarchical states, parallel regions, spawned actors, delayed transitions, persistence, and visual tooling. For complex multi-step workflows, checkout flows, or distributed actor graphs, `xstate` is far more capable.

`ToolsetManager` intentionally stays small and editor-specific:

- **Base tool + temporary pushdown stack**: models the classic design-tool pattern (e.g., active `select` or `draw` tool temporarily suspended by holding `Space` for `pan` or `Z` for `zoom`, then resumed when released).
- **Built-in shortcut binding**: `bindShortcuts()` handles press and hold shortcuts, ignores editable fields and IME composition, recovers from lost `keyup` on `blur`/`focusout`, and falls back to physical `KeyboardEvent.code` for macOS `Alt` dead keys.

## Full editor frameworks (`tldraw`, `ProseMirror`, `Lexical`)

If you are building a whiteboard or a rich-text editor, starting from `tldraw`, `ProseMirror`, or `Lexical` will save months of work — they ship battle-tested document schemas, selection models, accessibility, and rendering pipelines.

`editor-command-core` is for **custom editors** where no off-the-shelf editor framework matches your domain: CAD/2D/3D canvas tools, node-graph editors, timeline/audio/video editors, map/diagram tools, or proprietary WebGL/Canvas2D/WASM applications.

## DIY glue (`p-queue` + `immer`/`zundo` + `xstate` + custom key listeners)

Composing separate libraries gives you independent upgrades and full flexibility per layer. The trade-off is wiring multiple dependencies, bridging different subscription models into React/Vue/Svelte, and handling editor edge cases yourself (e.g., re-entrant lifecycle hooks, nested rollback tainting, SSR subscription leaks, and stuck hold shortcuts after window blur).

## Where `editor-command-core` fits

- **Zero runtime dependencies** with strict TypeScript types and dual ESM/CJS builds.
- **Three independent modules** (`PriorityCommandQueue`, `HistoryManager`, `ToolsetManager`) that share only a tiny `subscribe`/`getSnapshot` store layer — use all three or just one.
- **Optional React, Vue 3, and Svelte adapters** with SSR-safe subscriptions and `Symbol.dispose` (`using`) support.
- **Rendering- and state-agnostic**: pairs cleanly with Canvas2D, SVG, WebGL, WebGPU, DOM, or external WASM/worker engines.
- **v0.2.0 architecture**: an optional `EditorCore` facade, an indexed heap with O(log n) keyed updates, an O(1) ring-buffer event log, lazy queue snapshots, `selector`/`isEqual` subscriptions and `onEvict`/`command.dispose` for resource cleanup.

## Trade-offs

- **No document model or renderer**: you own your scene graph, selection, and rendering.
- **Command authoring required**: unlike automatic snapshot middleware (`zundo`), each undoable action must define `execute` and `undo`.
- **Single-user local history**: no built-in CRDT or OT conflict resolution for real-time multiplayer undo.
- **No rate-limiting or full statecharts**: if you need interval-throttled queues or parallel hierarchical statecharts, `p-queue` or `xstate` will serve you better.

[Guide](./guide.md) · [Frameworks](./frameworks.md) · [Architecture](./architecture.md) · [API Reference](./api.md)
