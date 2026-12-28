import {
  DISPOSE_SYMBOL,
  StoreEmitter,
  type DisposableStore,
  type StoreListener,
  type Unsubscribe,
} from "./store.js";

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

export interface ToolsetConfig<TToolId extends string, TContext = unknown> {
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
  /** Tools passing `canTransitionTo` as of the last state change. */
  availableTools: readonly TToolId[];
}

interface Frame<TToolId> {
  id: TToolId;
  /** Set when the hold key was released while another tool was on top. */
  released: boolean;
}

interface Shortcut {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

const MODIFIER_PREFIX = /^(ctrl|control|meta|cmd|alt|option|shift)\+(.+)$/i;

function parseShortcut(value: string): Shortcut {
  const shortcut: Shortcut = { key: value, ctrl: false, meta: false, alt: false, shift: false };
  let match = MODIFIER_PREFIX.exec(shortcut.key);
  while (match) {
    const modifier = (match[1] as string).toLowerCase();
    if (modifier === "ctrl" || modifier === "control") shortcut.ctrl = true;
    else if (modifier === "meta" || modifier === "cmd") shortcut.meta = true;
    else if (modifier === "alt" || modifier === "option") shortcut.alt = true;
    else shortcut.shift = true;
    shortcut.key = match[2] as string;
    match = MODIFIER_PREFIX.exec(shortcut.key);
  }
  shortcut.key = shortcut.key.toLowerCase();
  return shortcut;
}

function matchesShortcut(event: KeyboardEvent, shortcut: Shortcut): boolean {
  if (event.ctrlKey !== shortcut.ctrl || event.metaKey !== shortcut.meta ||
      event.altKey !== shortcut.alt || (shortcut.shift && !event.shiftKey)) return false;
  const key = event.key.toLowerCase();
  const code = event.code.toLowerCase();
  if (shortcut.key === "space") return code === "space" || key === " ";
  if (key === shortcut.key || code === shortcut.key) return true;
  // Non-Latin layouts (and macOS Option) report a non-ASCII `key`; use the physical key.
  return /^[^\x00-\x7f]$/.test(key) && code === `key${shortcut.key}`;
}

function isEditable(target: EventTarget | null | undefined): boolean {
  const element = target as Partial<HTMLElement> | null | undefined;
  if (!element || typeof element.tagName !== "string") return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) || element.isContentEditable) return true;
  // Fallback for DOM implementations without `isContentEditable`.
  const host = element.closest?.("[contenteditable]");
  return !!host && host.getAttribute("contenteditable") !== "false";
}

/**
 * Base-tool FSM with a push-down stack of temporary tools.
 * Calls that change tools from inside a lifecycle hook are rejected.
 */
export class ToolsetManager<TToolId extends string, TContext = unknown>
  implements DisposableStore<ToolsetSnapshot<TToolId>> {
  private readonly tools = new Map<TToolId, ToolDefinition<TToolId, TContext>>();
  private readonly transitions?: Partial<Record<TToolId, readonly TToolId[]>>;
  private readonly context: TContext;
  private readonly stack: Frame<TToolId>[] = [];
  private readonly bindings = new Set<Unsubscribe>();
  private readonly store: StoreEmitter<ToolsetSnapshot<TToolId>>;
  private baseTool: TToolId;
  private busy = false;
  private disposed = false;

  constructor(config: ToolsetConfig<TToolId, TContext>) {
    for (const tool of config.tools) {
      if (this.tools.has(tool.id)) throw new Error(`Duplicate tool "${tool.id}".`);
      this.tools.set(tool.id, tool);
    }
    const initial = this.tools.get(config.initialTool);
    if (!initial) throw new Error(`Unknown initial tool "${config.initialTool}".`);
    this.transitions = config.transitions;
    this.context = config.context;
    this.baseTool = initial.id;
    this.store = new StoreEmitter<ToolsetSnapshot<TToolId>>(() => ({
      activeTool: this.activeTool,
      baseTool: this.baseTool,
      temporaryStack: Object.freeze(this.stack.map((frame) => frame.id)),
      isTemporary: this.stack.length > 0,
      availableTools: Object.freeze(
        [...this.tools.keys()].filter((id) => this.canTransitionTo(id)),
      ),
    }));
    this.run(() => {
      initial.onEnter?.(this.context, { from: null, to: initial.id, isTemporary: false });
    });
    this.store.invalidate();
  }

  getSnapshot = (): ToolsetSnapshot<TToolId> => this.store.getSnapshot();

  subscribe = (listener: StoreListener): Unsubscribe => this.store.subscribe(listener);

  getTool(toolId: TToolId): ToolDefinition<TToolId, TContext> | undefined {
    return this.tools.get(toolId);
  }

  canTransitionTo(toolId: TToolId): boolean {
    const tool = this.tools.get(toolId);
    if (this.disposed || !tool) return false;
    const allowed = this.transitions?.[this.baseTool];
    // Returning to the base tool from a temporary one is not a base transition.
    if (toolId !== this.baseTool && allowed && !allowed.includes(toolId)) return false;
    return tool.canActivate?.(this.context, this.activeTool) ?? true;
  }

  activate(toolId: TToolId): boolean {
    if (this.busy || (toolId === this.baseTool && this.stack.length === 0) ||
        !this.canTransitionTo(toolId)) return false;
    return this.run(() => {
      let frame = this.stack.pop();
      while (frame) {
        this.store.invalidate();
        this.tools.get(frame.id)?.onExit?.(
          this.context, { from: frame.id, to: toolId, isTemporary: true },
        );
        frame = this.stack.pop();
      }
      const from = this.baseTool;
      const info = { from, to: toolId, isTemporary: false };
      this.tools.get(from)?.onExit?.(this.context, info);
      this.baseTool = toolId;
      this.store.invalidate();
      this.tools.get(toolId)?.onEnter?.(this.context, info);
      return true;
    });
  }

  pushTemporary(toolId: TToolId): boolean {
    const tool = this.tools.get(toolId);
    const from = this.activeTool;
    if (this.busy || this.disposed || !tool || toolId === from ||
        !(tool.canActivate?.(this.context, from) ?? true)) return false;
    return this.run(() => {
      this.tools.get(from)?.onSuspend?.(this.context, { suspendedBy: toolId });
      this.stack.push({ id: toolId, released: false });
      this.store.invalidate();
      tool.onEnter?.(this.context, { from, to: toolId, isTemporary: true });
      return true;
    });
  }

  popTemporary(): TToolId | undefined {
    if (this.busy || this.disposed || this.stack.length === 0) return undefined;
    const popped = this.popFrame();
    this.popReleased();
    return popped;
  }

  bindShortcuts(target: EventTarget): Unsubscribe {
    if (this.disposed) return () => {};
    const held = new Map<string, Frame<TToolId>>();
    const bound = [...this.tools.values()].flatMap((tool) => [
      ...(tool.holdShortcut === undefined
        ? [] : [{ id: tool.id, hold: true, shortcut: parseShortcut(tool.holdShortcut) }]),
      ...(tool.shortcut === undefined
        ? [] : [{ id: tool.id, hold: false, shortcut: parseShortcut(tool.shortcut) }]),
    ]).sort((a, b) => Number(b.shortcut.shift) - Number(a.shortcut.shift));

    const release = (frames: Iterable<Frame<TToolId>>) => {
      for (const frame of frames) frame.released = true;
      if (!this.busy && !this.disposed) this.popReleased();
    };
    const releaseAll = () => {
      const frames = [...held.values()];
      held.clear();
      release(frames);
    };
    const keydown = (raw: Event) => {
      const event = raw as KeyboardEvent;
      const physical = event.code || event.key.toLowerCase();
      if (held.has(physical)) {
        // Auto-repeat of a held key must not scroll the page.
        if (event.code === "Space" || event.key === " ") event.preventDefault();
        return;
      }
      if (event.repeat || event.isComposing ||
          isEditable(event.composedPath()[0] ?? event.target)) return;
      const match = bound.find((binding) => matchesShortcut(event, binding.shortcut));
      if (!match) return;
      if (match.hold) {
        if (match.shortcut.key === "space") event.preventDefault();
        if (this.pushTemporary(match.id)) {
          held.set(physical, this.stack[this.stack.length - 1] as Frame<TToolId>);
        }
      } else if (this.activate(match.id)) {
        const { ctrl, meta, alt } = match.shortcut;
        if (ctrl || meta || alt) event.preventDefault();
      }
    };
    const keyup = (raw: Event) => {
      const event = raw as KeyboardEvent;
      const physical = event.code || event.key.toLowerCase();
      const frame = held.get(physical);
      if (!frame) return;
      held.delete(physical);
      release([frame]);
    };

    const root = typeof window !== "undefined" && target !== window ? window : undefined;
    target.addEventListener("keydown", keydown);
    target.addEventListener("keyup", keyup);
    target.addEventListener("blur", releaseAll);
    root?.addEventListener("blur", releaseAll);

    const unbind = () => {
      if (!this.bindings.delete(unbind)) return;
      target.removeEventListener("keydown", keydown);
      target.removeEventListener("keyup", keyup);
      target.removeEventListener("blur", releaseAll);
      root?.removeEventListener("blur", releaseAll);
      releaseAll();
    };
    this.bindings.add(unbind);
    return unbind;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unbind of [...this.bindings]) unbind();
    this.store.dispose();
  }

  [DISPOSE_SYMBOL](): void {
    this.dispose();
  }

  private get activeTool(): TToolId {
    return this.stack[this.stack.length - 1]?.id ?? this.baseTool;
  }

  private popFrame(): TToolId | undefined {
    const frame = this.stack.pop();
    if (!frame) return undefined;
    const to = this.activeTool;
    this.store.invalidate();
    this.run(() => {
      this.tools.get(frame.id)?.onExit?.(this.context, { from: frame.id, to, isTemporary: true });
      this.tools.get(to)?.onResume?.(this.context, { resumedFrom: frame.id });
    });
    return frame.id;
  }

  private popReleased(): void {
    while (this.stack[this.stack.length - 1]?.released) this.popFrame();
  }

  private run<T>(operation: () => T): T {
    this.busy = true;
    try {
      return operation();
    } finally {
      this.busy = false;
    }
  }
}
