import { EventEmitter } from "../core/event-emitter.js";
import { resolveErrorHandler } from "../core/report-error.js";
import { bindShortcuts, type ShortcutBinding } from "../shortcuts/shortcuts.js";
import {
  DISPOSE_SYMBOL,
  StoreEmitter,
  type DisposableStore,
  type StoreListener,
  type Unsubscribe,
} from "../core/store.js";

export interface ToolTransitionInfo<TToolId extends string> {
  from: TToolId | null;
  to: TToolId;
  isTemporary: boolean;
}

export interface ToolSuspendInfo<TToolId extends string> {
  suspendedBy: TToolId;
}

export interface ToolResumeInfo<TToolId extends string> {
  resumedFrom: TToolId;
}

export interface ToolDefinition<TToolId extends string, TContext = unknown> {
  id: TToolId;
  label?: string;
  /** Activates the tool on keydown, e.g. "v" or "Ctrl+K". */
  shortcut?: string;
  /** Pushes the tool while the key is held, e.g. "Space". */
  holdShortcut?: string;
  canActivate?: (ctx: TContext, from: TToolId) => boolean;
  onEnter?: (ctx: TContext, info: ToolTransitionInfo<TToolId>) => void;
  onExit?: (ctx: TContext, info: ToolTransitionInfo<TToolId>) => void;
  onSuspend?: (ctx: TContext, info: ToolSuspendInfo<TToolId>) => void;
  onResume?: (ctx: TContext, info: ToolResumeInfo<TToolId>) => void;
}

export interface ToolsetManagerOptions {
  onError?: (error: unknown) => void;
}

export interface ToolsetConfig<TToolId extends string, TContext = unknown> extends ToolsetManagerOptions {
  initialTool: TToolId;
  tools: readonly ToolDefinition<TToolId, TContext>[];
  transitions?: Partial<Record<TToolId, readonly TToolId[]>>;
  context: TContext;
}

export interface ToolsetSnapshot<TToolId extends string> {
  activeTool: TToolId;
  baseTool: TToolId;
  temporaryStack: readonly TToolId[];
  isTemporary: boolean;
  /** Tools passing `canTransitionTo` as of the last state change or `refresh()`. */
  availableTools: readonly TToolId[];
}

export type ToolsetEvent<TToolId extends string> =
  | { readonly type: "activate"; readonly from: TToolId; readonly to: TToolId; readonly timestamp: number }
  | { readonly type: "push"; readonly from: TToolId; readonly to: TToolId; readonly timestamp: number }
  | { readonly type: "pop"; readonly from: TToolId; readonly to: TToolId; readonly timestamp: number }
  | { readonly type: "dispose"; readonly timestamp: number };

export type ToolsetEventListener<TToolId extends string> = (event: ToolsetEvent<TToolId>) => void;

interface Frame<TToolId> {
  id: TToolId;
  /** Set when the hold key was released while another tool was on top. */
  released: boolean;
}

/** Runs a hook, collecting its error so the state transition can still complete. */
function attempt(errors: unknown[], hook: () => void): void {
  try {
    hook();
  } catch (error) {
    errors.push(error);
  }
}

function throwCollected(errors: unknown[]): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Tool lifecycle hooks failed.");
}

/**
 * Base-tool FSM with a push-down stack of temporary tools.
 * Calls that change tools from inside a lifecycle hook are rejected.
 */
export class ToolsetManager<TToolId extends string, TContext = unknown>
  implements DisposableStore<ToolsetSnapshot<TToolId>> {
  private readonly tools = new Map<TToolId, ToolDefinition<TToolId, TContext>>();
  private readonly transitions?: ReadonlyMap<TToolId, ReadonlySet<TToolId>>;
  private readonly context: TContext;
  private readonly stack: Frame<TToolId>[] = [];
  private readonly bindings = new Set<Unsubscribe>();
  private readonly events: EventEmitter<ToolsetEvent<TToolId>>;
  private readonly onError: (error: unknown) => void;
  private readonly store: StoreEmitter<ToolsetSnapshot<TToolId>>;
  private baseTool: TToolId;
  private busy = false;
  private disposed = false;
  private flushScheduled = false;

  constructor(config: ToolsetConfig<TToolId, TContext>, options?: ToolsetManagerOptions) {
    const onError = options?.onError ?? config.onError;
    this.onError = resolveErrorHandler(onError);
    this.events = new EventEmitter(onError);
    for (const tool of config.tools) {
      if (this.tools.has(tool.id)) throw new Error(`Duplicate tool "${tool.id}".`);
      this.tools.set(tool.id, tool);
    }
    const initial = this.tools.get(config.initialTool);
    if (!initial) throw new Error(`Unknown initial tool "${config.initialTool}".`);
    if (config.transitions) {
      const map = new Map<TToolId, ReadonlySet<TToolId>>();
      for (const [key, targets] of Object.entries(config.transitions) as [TToolId, readonly TToolId[] | undefined][]) {
        if (targets) map.set(key, new Set(targets));
      }
      this.transitions = map;
    }
    this.context = config.context;
    this.baseTool = initial.id;
    this.store = new StoreEmitter<ToolsetSnapshot<TToolId>>(() => ({
      activeTool: this.activeTool,
      baseTool: this.baseTool,
      temporaryStack: Object.freeze(this.stack.map((frame) => frame.id)),
      isTemporary: this.stack.length > 0,
      availableTools: Object.freeze(
        this.disposed ? [] : (() => {
          const available: TToolId[] = [];
          for (const id of this.tools.keys()) {
            if (this.disposed) return [];
            try {
              if (this.checkTransition(id) && !this.disposed) available.push(id);
            } catch (error) {
              // One broken guard must not interrupt a transition in progress.
              this.onError(error);
            }
          }
          return this.disposed ? [] : available;
        })(),
      ),
    }), { lazy: true, onError });
    this.run(() => {
      initial.onEnter?.(this.context, { from: null, to: initial.id, isTemporary: false });
    });
  }

  getSnapshot = (): ToolsetSnapshot<TToolId> => {
    const snapshot = this.store.getSnapshot();
    if (!this.busy && !this.disposed && this.stack.at(-1)?.released && !this.flushScheduled) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        if (!this.flushScheduled) return;
        this.flushReleased();
      });
    }
    return snapshot;
  };

  subscribe = (listener: StoreListener): Unsubscribe => {
    if (!this.disposed) this.getSnapshot();
    return this.store.subscribe(listener);
  };

  onEvent(listener: ToolsetEventListener<TToolId>): Unsubscribe {
    if (this.disposed) return () => {};
    return this.events.on(listener);
  }

  getTool(toolId: TToolId): ToolDefinition<TToolId, TContext> | undefined {
    return this.tools.get(toolId);
  }

  canTransitionTo(toolId: TToolId): boolean {
    try {
      return this.checkTransition(toolId);
    } finally {
      if (!this.busy) this.flushReleased();
    }
  }

  private checkTransition(toolId: TToolId): boolean {
    const tool = this.tools.get(toolId);
    if (this.disposed || !tool) return false;
    const allowed = this.transitions?.get(this.baseTool);
    // Returning to the base tool from a temporary one is not a base transition.
    if (toolId !== this.baseTool && allowed && !allowed.has(toolId)) return false;
    return this.run(() => tool.canActivate?.(this.context, this.activeTool) ?? true);
  }

  /** Recomputes `availableTools` and notifies subscribers after `context` changes. */
  refresh(): void {
    if (this.disposed) return;
    this.store.invalidate(true);
    if (!this.busy) {
      this.flushScheduled = false;
      this.flushReleased();
    }
  }

  /** Hook errors are rethrown after the transition completes (`AggregateError` if several). */
  activate(toolId: TToolId): boolean {
    if (this.busy || this.disposed || (toolId === this.baseTool && this.stack.length === 0)) {
      return false;
    }
    let allowed: boolean;
    try {
      allowed = this.checkTransition(toolId);
    } catch (error) {
      this.flushReleased();
      throw error;
    }
    if (!allowed || this.disposed) {
      this.flushReleased();
      return false;
    }
    return this.run(() => {
      const errors: unknown[] = [];
      let frame = this.stack.pop();
      while (frame) {
        const { id } = frame;
        this.store.invalidate(true);
        if (this.disposed) {
          throwCollected(errors);
          return false;
        }
        attempt(errors, () => this.tools.get(id)?.onExit?.(
          this.context, { from: id, to: toolId, isTemporary: true },
        ));
        if (this.disposed) {
          throwCollected(errors);
          return false;
        }
        frame = this.stack.pop();
      }
      const from = this.baseTool;
      const info = { from, to: toolId, isTemporary: false };
      attempt(errors, () => this.tools.get(from)?.onExit?.(this.context, info));
      if (this.disposed) {
        throwCollected(errors);
        return false;
      }
      this.baseTool = toolId;
      this.store.invalidate(true);
      if (this.disposed) {
        throwCollected(errors);
        return false;
      }
      attempt(errors, () => this.tools.get(toolId)?.onEnter?.(this.context, info));
      this.store.invalidate(true);
      if (!this.disposed) {
        this.events.emit({ type: "activate", from, to: toolId, timestamp: Date.now() });
      }
      throwCollected(errors);
      return true;
    });
  }

  /** If `onEnter` throws, the push is rolled back and the error rethrown. */
  pushTemporary(toolId: TToolId): boolean {
    const tool = this.tools.get(toolId);
    const from = this.activeTool;
    if (this.busy || this.disposed || !tool || toolId === from) return false;
    let allowed: boolean;
    try {
      allowed = this.run(() => tool.canActivate?.(this.context, from) ?? true);
    } catch (error) {
      this.flushReleased();
      throw error;
    }
    if (!allowed || this.disposed) {
      this.flushReleased();
      return false;
    }
    return this.run(() => {
      try {
        this.tools.get(from)?.onSuspend?.(this.context, { suspendedBy: toolId });
      } catch (error) {
        this.flushReleased();
        throw error;
      }
      if (this.disposed) return false;
      this.stack.push({ id: toolId, released: false });
      this.store.invalidate(true);
      if (this.disposed) {
        this.stack.pop();
        this.store.invalidate(true);
        return false;
      }
      try {
        tool.onEnter?.(this.context, { from, to: toolId, isTemporary: true });
      } catch (error) {
        this.stack.pop();
        this.store.invalidate(true);
        if (!this.disposed) {
          try {
            this.tools.get(from)?.onResume?.(this.context, { resumedFrom: toolId });
          } catch (resumeError) {
            this.onError(resumeError);
          }
        }
        const releaseErrors: unknown[] = [];
        this.popReleased(releaseErrors);
        for (const releaseError of releaseErrors) {
          this.onError(releaseError);
        }
        throw error;
      }
      this.store.invalidate(true);
      if (!this.disposed) {
        this.events.emit({ type: "push", from, to: toolId, timestamp: Date.now() });
      }
      return true;
    });
  }

  popTemporary(): TToolId | undefined {
    if (this.busy || this.disposed || this.stack.length === 0) return undefined;
    const errors: unknown[] = [];
    const popped = this.popFrame(errors);
    this.popReleased(errors);
    throwCollected(errors);
    return popped;
  }

  bindShortcuts(target: EventTarget): Unsubscribe {
    if (this.disposed) return () => {};
    const shortcuts: ShortcutBinding[] = [];
    for (const tool of this.tools.values()) {
      if (tool.holdShortcut !== undefined) {
        shortcuts.push({
          shortcut: tool.holdShortcut,
          captureHold: () => {
            if (!this.pushTemporary(tool.id) || this.disposed) return;
            const frame = this.stack.at(-1)!;
            return () => { frame.released = true; };
          },
        });
      }
      if (tool.shortcut !== undefined) {
        shortcuts.push({ shortcut: tool.shortcut, onPress: () => this.activate(tool.id) });
      }
    }
    const unbindShortcuts = bindShortcuts(target, shortcuts, {
      onError: this.onError,
      onRelease: () => {
        if (this.busy || this.disposed) return;
        const errors: unknown[] = [];
        this.popReleased(errors);
        throwCollected(errors);
      },
    });
    const unbind = () => {
      if (this.bindings.delete(unbind)) unbindShortcuts();
    };
    this.bindings.add(unbind);
    return unbind;
  }

  dispose(): void {
    if (this.disposed) return;
    this.flushScheduled = false;
    this.disposed = true;
    try {
      this.store.invalidate(true);
      this.events.emit({ type: "dispose", timestamp: Date.now() });
    } finally {
      try {
        for (const unbind of [...this.bindings]) {
          try {
            unbind();
          } catch (error) {
            this.onError(error);
          }
        }
      } finally {
        this.bindings.clear();
        this.events.clear();
        try {
          this.store.flush();
        } finally {
          this.store.dispose();
        }
      }
    }
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }

  private get activeTool(): TToolId {
    return this.stack[this.stack.length - 1]?.id ?? this.baseTool;
  }

  private popFrame(errors: unknown[]): TToolId | undefined {
    const frame = this.stack.pop();
    if (!frame) return undefined;
    const to = this.activeTool;
    this.store.invalidate(true);
    if (this.disposed) return frame.id;
    this.run(() => {
      attempt(errors, () => this.tools.get(frame.id)?.onExit?.(
        this.context, { from: frame.id, to, isTemporary: true },
      ));
      if (!this.disposed) {
        attempt(errors, () => this.tools.get(to)?.onResume?.(this.context, { resumedFrom: frame.id }));
      }
      // Emitted inside `run`, like activate and push, after state is fresh.
      this.store.invalidate(true);
      if (!this.disposed) {
        this.events.emit({ type: "pop", from: frame.id, to, timestamp: Date.now() });
      }
    });
    return frame.id;
  }

  private popReleased(errors: unknown[]): void {
    while (!this.disposed && this.stack[this.stack.length - 1]?.released) this.popFrame(errors);
  }

  private flushReleased(): void {
    this.flushScheduled = false;
    const releaseErrors: unknown[] = [];
    this.popReleased(releaseErrors);
    for (const releaseError of releaseErrors) {
      this.onError(releaseError);
    }
  }

  private run<T>(operation: () => T): T {
    // Restored rather than cleared: guards also run while a transition is in progress.
    const previous = this.busy;
    this.busy = true;
    try {
      return operation();
    } finally {
      this.busy = previous;
    }
  }
}
