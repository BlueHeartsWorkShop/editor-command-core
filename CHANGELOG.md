**English** | [한국어](./CHANGELOG.ko.md)

# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.2] - 2026-12-28

### Changed

- Isolated `.github/workflows/release.yml` into separate `build` (`contents: read`) and `publish` (`id-token: write`, `environment: npm`) jobs publishing a packed tarball artifact, with `origin/main` ancestry verification and prerelease (`--tag next` / `--prerelease`) support.
- Added `typesVersions` in `package.json` for `moduleResolution: "node"` (node10) subpath type resolution and included `CHANGELOG.ko.md` in published `files`.

### Fixed

- **HistoryManager**: Propagate nested transaction rollback failures so an enclosing transaction cannot commit corrupted state even if the error is caught; skip queued-but-unstarted `tx` operations once a transaction callback throws; mark `savedCursor = null` (`isDirty = true`) whenever recovery/rollback fails; harden `maxDepth`, `mergeWith` rollback, `clear()`/`dispose()` serialization, and re-entrant operations.
- **ToolsetManager**: Use `Object.hasOwn` for transition map lookups (preventing `Object.prototype` collisions); support macOS `Alt` dead-key shortcuts via physical `code` fallback; tolerate synthetic keyboard events without `event.key`; serialize `canActivate` guards via `run()`; abort remaining lifecycle hooks after `dispose()` (including disposal inside `canActivate` during `store.invalidate()`); prevent stale-hold `unbind()`/`dispose()` from re-entering shortcuts; and flush held tools released during push-rollback `onResume`.
- **PriorityCommandQueue & StoreEmitter**: Reject command handles before calling `AbortController.abort()` so throwing abort polyfills cannot hang promises; skip `Object.freeze` on `ArrayBufferView` snapshots (e.g. `Uint8Array`); harden re-entrant listeners and disposal.
- **Vue & Svelte adapters**: Defer Vue component subscription to `onBeforeMount` when `window` is undefined (preventing SSR subscription leaks while preserving non-DOM custom renderer reactivity); warn and avoid leaking outside Vue effect scopes; add `useExternalStoreWithStop`; harden Svelte adapter error cleanup.
- **Demo & Docs**: Disable Undo/Redo during active transactions, report `"Already aligned."` when no shapes move, document command-hook re-entrancy deadlock and nested rollback semantics, and add Node 20 to CI matrix.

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

[Unreleased]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/releases/tag/v0.1.0
