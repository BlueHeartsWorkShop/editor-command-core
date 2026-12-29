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
  - title: Headless EditorCore
    details: In v0.3.0 you can compose queue and history without a toolset. Queue cancellation reaches history and rolls back successfully executed commands before commit.
  - title: Events and Snapshots
    details: A public EventEmitter and configurable error handlers. Lazy snapshots reuse unchanged history stacks and recent-event arrays.
---
