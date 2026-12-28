**English** | [한국어](./CHANGELOG.ko.md)

# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/releases/tag/v0.1.0
