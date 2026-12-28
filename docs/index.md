---
layout: home

hero:
  name: editor-command-core
  tagline: A zero-dependency TypeScript core for building editors — priority commands, transactional undo/redo, and tool state.
  actions:
    - theme: brand
      text: Get Started
      link: /guide
    - theme: alt
      text: Live Demo
      link: https://blueheartsworkshop.github.io/editor-command-core/demo/
    - theme: alt
      text: GitHub
      link: https://github.com/BlueHeartsWorkShop/editor-command-core

features:
  - title: Priority Command Queue
    details: Async commands run by priority with a concurrency limit, key-based coalescing, AbortSignal cancellation and pause/resume.
  - title: Transactional History
    details: Serialized undo/redo, transactions with automatic rollback, time-windowed merging and a saved-state marker.
  - title: Lightweight PDA/FSM Toolset
    details: One base tool plus a stack of temporary tools, with transition rules and press or hold shortcuts.
  - title: Multi-Framework Adapters
    details: Optional React, Vue 3 and Svelte entry points over one subscribe/getSnapshot contract.
  - title: Zero Runtime Dependencies
    details: Rendering-agnostic ESM and CommonJS builds. UI frameworks are optional peer dependencies.
  - title: Modern Resource Management
    details: Every manager implements Symbol.dispose, so it works with the using declaration.
  - title: Unified EditorCore (v0.2.0)
    details: One createEditorCore facade over queue, history and toolset, backed by an O(log n) indexed heap and an O(1) ring buffer.
  - title: Events and Eviction (v0.2.0)
    details: Typed onEvent hooks, command.dispose and onEvict for resource cleanup, standalone shortcuts, and selector/isEqual adapters.
---
