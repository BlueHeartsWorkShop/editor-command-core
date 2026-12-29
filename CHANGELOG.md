**English** | [한국어](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CHANGELOG.ko.md)

# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-29

### Added

- **Core & Error Handling**: Exported reusable `EventEmitter<TEvent>` and added injectable `onError?: (error: unknown) => void` across `StoreEmitter`, `PriorityCommandQueue`, `HistoryManager`, `ToolsetManager`, and `EditorCore` (falling back to `reportAsyncError`).
- **Headless `EditorCore`**: Made `EditorCoreConfig.toolset` optional so document/headless editors can compose `queue + history` without defining tools.
- **Queue ↔ History `AbortSignal` Propagation**: Added optional `signal?: AbortSignal` support to `HistoryCommand.execute/undo/redo`, `TransactionContext`, `HistoryManager.execute()`, and `HistoryManager.transaction()`, wired through `EditorCore.executeQueued()` and `EditorCore.transactionQueued()` so cancellations abort before commit and roll back executed transaction steps.
- **Winding-Down Drain**: Added `PriorityCommandQueue.drain({ includeCancelled?: boolean })` to wait for cancelled async commands that are still settling.

### Changed

- **Modular Internal Architecture**: Reorganized `src/` into cohesive `core/`, `queue/`, `history/`, `toolset/`, `shortcuts/`, and `adapters/` modules (decomposing `HistoryManager` into `types`, `merge`, `eviction`, `transaction`, and `history-manager`, and extracting `RingBuffer` and `adapters/shared.ts`) while keeping all `.`, `./react`, `./vue`, `./svelte` exports and `"sideEffects": false` 100% backward compatible.
- **Snapshot Performance & Memory**: Switched `ToolsetManager` to `lazy: true` snapshot evaluation, added structural version caching for frozen `undoStack`, `redoStack`, and `recentEvents` arrays (avoiding `O(N)` re-allocations on scalar-only changes), and cleared cached snapshot references in `StoreEmitter.dispose()`.
- **Shortcut SSOT**: Removed ~110 lines of duplicated keyboard shortcut logic from `ToolsetManager.bindShortcuts()` by delegating to `shortcuts/shortcuts.ts`.
- **React Concurrent Safety**: Removed render-phase ref mutations in `src/adapters/react.ts` and tracked `{ store, selector, isEqual, selected }` in the committed ref so selector switches with custom equality never return stale objects.

### Fixed

- **ToolsetManager Constructor Ordering**: Initialized `StoreEmitter` before invoking `initial.onEnter()` so `getSnapshot()` and `refresh()` work safely inside `onEnter`.
- **ToolsetManager `dispose()` Resource Leak**: Isolated individual `unbind()` errors with `try/catch` and `finally` so remaining unbinds, event clearing, and `store.flush()`/`store.dispose()` always execute.
- **ToolsetManager `getSnapshot()` Purity**: Deferred `flushReleased()` during `getSnapshot()` to a guarded microtask so `useSyncExternalStore` reads stay pure in React Concurrent Mode.
- **PriorityCommandQueue `dispose()` Ordering**: Preserved visible `runningCount` while pending cancellation events fire before finalizing `running.clear()` and `resolveDrains()`.

## [0.2.2] - 2026-12-28

### Fixed

- **PriorityCommandQueue**: Restored `appendEvent()` + `store.invalidate()` + `emitEvent()` for all 6 command statuses (including `maxEventLog: 0`), restored `eventListeners.clear()` in `dispose()`, and honored `notify` in `abortEntry()` so `clearPending()` notifies once under `batchNotifications: false`.
- **HistoryManager**:
  - Drained remaining `pendingEvictions` in `dispose()` with reason `"dispose"` and removed duplicate depth eviction in `commit()` so every evicted entry runs exactly once.
  - Extracted top-level `bindDispose(command)` and pushed onto the existing `disposables` array in `merge()` (O(1) amortized, avoiding retained merge closures).
  - Routed `clear()` entries through `pendingEvictions` (skipping the `"clear"` event on re-entrant `dispose()`), stopped rollback `undo()` and called `discardInFlight()` on remaining commands if `dispose()` fires mid-rollback, and rejected non-finite `command.timestamp` with `RangeError`.
- **Shortcuts & ToolsetManager**:
  - Guarded empty shortcuts in `matchesShortcut()`, rejected unexpected `Shift` on alphanumeric/named keys (preserving shifted punctuation), ignored CJK IME `Process` / `keyCode === 229` events, and guarded `event.composedPath?.()[0] ?? event.target`.
  - Ran `initial.onEnter` before materializing the initial `ToolsetManager` snapshot so `canActivate` runs once after context initialization, and snapshotted `config.transitions` into an immutable `Map<TToolId, ReadonlySet<TToolId>>`.
- **StoreEmitter**: Added a `flushing` guard and iterative `while (this.pending && !this.disposed)` loop in `flush()` to prevent recursive/duplicate notifications under `batchNotifications: false`.

### Docs & Tests

- Updated `README.md` and `README.ko.md` (`IndexedBinaryHeap`, lazy queue + history `StoreEmitter`, `onEvict` and `HistoryCommand.dispose`).
- Added symmetric Troubleshooting & Recipes sections to `docs/guide.md` and `docs/guide.ko.md`.
- Added 14 Round 1 regression tests in `tests/arch-round1-regressions.test.ts` (168/168 passing).

## [0.2.1] - 2026-12-28

### Fixed

- **PriorityCommandQueue**: Split synchronous ring-buffer append from event listener dispatch and invalidate after state + ring-buffer updates, eliminating stale/missing `recentEvents` snapshots and duplicate notifications under `batchNotifications: false`.
- **HistoryManager**: Guard `commit()` against re-entrant `dispose()` during branch eviction so deferred depth evictions and remaining redo entries are cleaned up once with `"dispose"` and never emit post-dispose events.

### Docs & Tests

- Corrected `docs/architecture*.md` and `docs/api*.md` to note that both `PriorityCommandQueue` and `HistoryManager` use lazy `StoreEmitter`s (only `ToolsetManager` is eager), and updated `invalidate()` descriptions.
- Clarified in `docs/architecture*.md` and `CHANGELOG*.md` that `ToolsetManager.bindShortcuts` reuses the shared shortcut helpers while keeping its own keyboard/focus listener loop.
- Added `0.2.x` to supported versions in `SECURITY.md`.
- Added unit tests for `RT-01`, `RT-02`, `IndexedBinaryHeap.clear()`/`toArray()`, `EditorCore` instance config and dispose error aggregation, React adapter custom `isEqual` and store swaps, and error isolation across `onEvent`, `onEvict`, and `command.dispose`.

## [0.2.0] - 2026-12-28

### Added

- `EditorCore` facade and `createEditorCore()` (with `EditorCoreConfig` and `QueuedHistoryOptions`) composing `PriorityCommandQueue`, `HistoryManager` and `ToolsetManager`, with `executeQueued()`, `transactionQueued()` and a single `dispose()`.
- `IndexedBinaryHeap<TKey, TValue>` with O(1) `has`/`get`/`peek` and O(log n) `set`/`delete`/`pop`.
- Standalone shortcut engine: `bindShortcuts`, `parseShortcut`, `matchesShortcut`, `isEditableTarget`, `isSpaceControlTarget`, `getOwnerWindow`, and the `ParsedShortcut` / `ShortcutBinding` types.
- `StoreEmitterOptions` (`batchNotifications`, `lazy`); `StoreEmitter` now accepts `boolean | StoreEmitterOptions`.
- Typed `onEvent(listener)` hooks on `PriorityCommandQueue` (`CommandEventListener`), `HistoryManager` (`HistoryEvent`, `HistoryEventListener`) and `ToolsetManager` (`ToolsetEvent`, `ToolsetEventListener`).
- `HistoryCommand.dispose()`, `HistoryManagerOptions.onEvict` and the `HistoryEvictReason` type (`"depth"`, `"branch"`, `"clear"`, `"dispose"`).
- Exported `RollbackFailureError` (`code: "ROLLBACK_FAILURE"`).
- Optional `selector` and `isEqual` arguments, plus `SnapshotSelector` and `EqualityFn` types, on the React, Vue and Svelte adapters (`useExternalStore`, `useExternalStoreWithStop`, `useCommandQueue`, `useHistory`, `useToolset`, `toSvelteStore`, `createCommandQueueStore`, `createHistoryStore`, `createToolsetStore`).

### Changed

- `PriorityCommandQueue` keeps pending commands in an `IndexedBinaryHeap`, so coalescing and cancellation no longer scan the queue, and keeps its event log in a fixed-size O(1) ring buffer.
- `PriorityCommandQueue` and `HistoryManager` use lazy `StoreEmitter`s: snapshots are rebuilt on `getSnapshot()` or when a notification reaches a listener.
- `ToolsetManager.bindShortcuts` reuses the shared shortcut parsing, matching and target helpers while keeping its own listener loop for temporary-tool frames and deferred releases.
- `ToolsetManager` refreshes its snapshot after every `activate`, `pushTemporary` and `popTemporary`, not only after hook errors.
- Updated the README, CHANGELOG, guide, API reference, architecture, frameworks, comparison and index pages (English and Korean) for v0.2.0.

### Fixed

- Lifecycle and re-entrancy hardening: disposing a `HistoryManager` during an in-flight `execute`, `undo`, `redo`, `transaction` or `mergeWith()` discards pending commands exactly once (`command.dispose`, `onEvict` with `"dispose"`), emits no events after disposal, and leaves `savedCursor` untouched.
- Errors from `command.dispose`, `onEvict` and `onEvent` listeners are reported asynchronously instead of breaking history, queue or toolset operations. Event delivery iterates a copy of the listeners and skips ones removed meanwhile.
- `dispose()` on the queue, history and toolset publishes a final snapshot before the store is disposed, so subscribers observe the final state.
- `EditorCore.dispose()` attempts every manager even if one throws, then rethrows the collected errors.

## [0.1.3] - 2026-12-28

### Added

- Bilingual comparison guide (`docs/comparison.md`, `docs/comparison.ko.md`) comparing `editor-command-core` with `p-queue`, `zundo`, `redux-undo`, `immer` patches, `yjs`, `xstate`, full editors (`tldraw`, `ProseMirror`, `Lexical`), and DIY setups, plus VitePress sidebar integration.

### Changed

- Added a comparison summary table, `useExternalStoreWithStop`, `refresh()`, and `dispose()` entries to `README.md` and `README.ko.md`, and switched all README/CHANGELOG links to absolute GitHub URLs so links work on npmjs.com.
- Clarified rollback/recovery `AggregateError` and `isDirty` semantics in `docs/api*.md`, `batchNotifications` scope in `docs/guide*.md`, tag-commit verification in `docs/releasing*.md`, and Node.js `>=20` setup/commands in `CONTRIBUTING.md`.

## [0.1.2] - 2026-12-28

### Changed

- Isolated `.github/workflows/release.yml` into separate `build` (`contents: read`) and `publish` (`id-token: write`, `environment: npm`) jobs publishing a packed tarball artifact, with `origin/main` ancestry verification and prerelease (`--tag next` / `--prerelease`) support.
- Added `typesVersions` in `package.json` for `moduleResolution: "node"` (node10) subpath type resolution and included `CHANGELOG.ko.md` in published `files`.

### Fixed

- **HistoryManager**: Propagate nested transaction rollback failures so an enclosing transaction cannot commit corrupted state even if the error is caught; skip queued-but-unstarted `tx` operations once a transaction callback throws; mark `savedCursor = null` (`isDirty = true`) whenever recovery/rollback fails; harden `maxDepth`, `mergeWith` rollback, `clear()`/`dispose()` serialization, and re-entrant operations.
- **ToolsetManager**: Use `Object.hasOwn` for transition map lookups (preventing `Object.prototype` collisions); support macOS `Alt` dead-key shortcuts via physical `code` fallback; tolerate synthetic keyboard events without `event.key`; serialize `canActivate` guards via `run()`; abort remaining lifecycle hooks after `dispose()` (including disposal inside `canActivate` during `store.invalidate()`); prevent stale-hold `unbind()`/`dispose()` from re-entering shortcuts; and flush held tools released during push-rollback `onResume`.
- **PriorityCommandQueue & StoreEmitter**: Reject command handles before calling `AbortController.abort()` so throwing abort polyfills cannot hang promises; skip `Object.freeze` on `ArrayBufferView` snapshots (e.g. `Uint8Array`); harden re-entrant listeners and disposal.
- **Vue & Svelte adapters**: Defer Vue component subscription to `onBeforeMount` when `window` is undefined (preventing SSR subscription leaks while preserving non-DOM custom renderer reactivity); warn and avoid leaking outside Vue effect scopes; add `useExternalStoreWithStop`; harden Svelte adapter error cleanup.
- **Demo & Docs**: Disable Undo/Redo during active transactions, report `"Already aligned."` when no shapes move, document command-hook re-entrancy deadlock, nested rollback semantics, and hardened release security guidance, and add Node 20 to CI matrix.

## [0.1.1] - 2026-12-28

### Fixed

- Publish via GitHub Actions OIDC Trusted Publishing with Sigstore provenance (resolving initial staged-version conflict on `0.1.0`).

## [0.1.0] - 2026-12-28

### Added

- `PriorityCommandQueue` on `BinaryHeap`: priorities with FIFO tie-breaking, concurrency limit, key-based coalescing, `AbortSignal` cancellation, pause/resume, drain and an event log.
- `HistoryManager`: serialized undo/redo, nested transactions with rollback, time-windowed merging, saved-state tracking and a depth limit.
- `ToolsetManager`: base-tool state machine, temporary tool stack, guards, lifecycle hooks and press/hold keyboard shortcuts.
- React, Vue 3 and Svelte adapters.
- `Symbol.dispose` support on all managers.
- ESM and CommonJS builds with type declarations.
- Bilingual (English/Korean) documentation site and interactive demo.

[Unreleased]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/releases/tag/v0.1.0
