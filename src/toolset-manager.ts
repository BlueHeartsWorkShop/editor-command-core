import { reportAsyncError } from "./report-error.js";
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
  /** Tools passing `canTransitionTo` as of the last state change or `refresh()`. */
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
const KEY_ALIASES = new Map([["ctrl", "control"], ["cmd", "meta"], ["option", "alt"]]);
/** Controls where Space means "press", so shortcuts must leave it alone. */
const SPACE_CONTROLS = 'button, a[href], summary, [role="button"], [role="link"], ' +
  '[role="checkbox"], [role="switch"], [role="radio"]';

function parseShortcut(value: string): Shortcut {
  // A literal " " means Space; other whitespace around "+" is ignored.
  const text = value.replace(/(^|\+) $/, "$1space").trim().replace(/\s*\+\s*/g, "+");
  const shortcut: Shortcut = { key: text, ctrl: false, meta: false, alt: false, shift: false };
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
  const key = shortcut.key.toLowerCase();
  shortcut.key = KEY_ALIASES.get(key) ?? key;
  return shortcut;
}

function matchesShortcut(event: KeyboardEvent, shortcut: Shortcut): boolean {
  // A standalone modifier shortcut always carries its own flag, so ignore that one.
  const own = shortcut.key;
  if ((own !== "control" && event.ctrlKey !== shortcut.ctrl) ||
      (own !== "meta" && event.metaKey !== shortcut.meta) ||
      (own !== "alt" && event.altKey !== shortcut.alt) ||
      (shortcut.shift && !event.shiftKey)) return false;
  const key = (event.key ?? "").toLowerCase();
  const code = (event.code ?? "").toLowerCase();
  if (shortcut.key === "space") return code === "space" || key === " ";
  if (key === shortcut.key || code === shortcut.key) return true;
  // Shift turns a digit into punctuation; match the physical digit key.
  if (shortcut.shift && /^\d$/.test(shortcut.key) && code === `digit${shortcut.key}`) return true;
  // Non-Latin layouts (and macOS Option) report a non-ASCII `key`, or "Dead" for macOS
  // Option+E/I/U/N; use the physical key.
  return (/^[^\x00-\x7f]$/.test(key) || (event.altKey && key === "dead")) &&
    code === `key${shortcut.key}`;
}

function isEditable(target: EventTarget | null | undefined): boolean {
  const element = target as Partial<HTMLElement> | null | undefined;
  if (!element || typeof element.tagName !== "string") return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) || element.isContentEditable) return true;
  // Fallback for DOM implementations without `isContentEditable`.
  const host = element.closest?.("[contenteditable]");
  return !!host && host.getAttribute("contenteditable") !== "false";
}

function isSpaceControl(target: EventTarget | null | undefined): boolean {
  return !!(target as Partial<Element> | null | undefined)?.closest?.(SPACE_CONTROLS);
}

function ownerWindow(target: EventTarget): EventTarget | undefined {
  const node = target as Partial<Node>;
  const doc = node.nodeType === 9 ? (target as Document) : node.ownerDocument;
  return doc?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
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
        this.disposed ? [] : (() => {
          const available: TToolId[] = [];
          for (const id of this.tools.keys()) {
            if (this.disposed) return [];
            try {
              if (this.checkTransition(id) && !this.disposed) available.push(id);
            } catch (error) {
              // One broken guard must not interrupt a transition in progress.
              reportAsyncError(error);
            }
          }
          return this.disposed ? [] : available;
        })(),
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
    try {
      return this.checkTransition(toolId);
    } finally {
      if (!this.busy) this.flushReleased();
    }
  }

  private checkTransition(toolId: TToolId): boolean {
    const tool = this.tools.get(toolId);
    if (this.disposed || !tool) return false;
    // `hasOwn` keeps IDs such as "toString" from reading Object.prototype.
    let allowed: readonly TToolId[] | undefined;
    if (this.transitions && Object.hasOwn(this.transitions, this.baseTool)) {
      allowed = this.transitions[this.baseTool];
    }
    // Returning to the base tool from a temporary one is not a base transition.
    if (toolId !== this.baseTool && allowed && !allowed.includes(toolId)) return false;
    return this.run(() => tool.canActivate?.(this.context, this.activeTool) ?? true);
  }

  /** Recomputes `availableTools` and notifies subscribers after `context` changes. */
  refresh(): void {
    if (this.disposed) return;
    this.store.invalidate();
    if (!this.busy) this.flushReleased();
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
        this.store.invalidate();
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
      this.store.invalidate();
      if (this.disposed) {
        throwCollected(errors);
        return false;
      }
      attempt(errors, () => this.tools.get(toolId)?.onEnter?.(this.context, info));
      if (errors.length > 0) this.store.invalidate();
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
      this.store.invalidate();
      if (this.disposed) {
        this.stack.pop();
        this.store.invalidate();
        return false;
      }
      try {
        tool.onEnter?.(this.context, { from, to: toolId, isTemporary: true });
      } catch (error) {
        this.stack.pop();
        this.store.invalidate();
        if (!this.disposed) {
          try {
            this.tools.get(from)?.onResume?.(this.context, { resumedFrom: toolId });
          } catch (resumeError) {
            reportAsyncError(resumeError);
          }
        }
        const releaseErrors: unknown[] = [];
        this.popReleased(releaseErrors);
        for (const releaseError of releaseErrors) {
          reportAsyncError(releaseError);
        }
        throw error;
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
    const held = new Map<string, Frame<TToolId>>();
    const pendingHolds = new Set<{ physical: string; released: boolean }>();
    const bound = [...this.tools.values()].flatMap((tool) => [
      ...(tool.holdShortcut === undefined
        ? [] : [{ id: tool.id, hold: true, shortcut: parseShortcut(tool.holdShortcut) }]),
      ...(tool.shortcut === undefined
        ? [] : [{ id: tool.id, hold: false, shortcut: parseShortcut(tool.shortcut) }]),
    ]).sort((a, b) => Number(b.shortcut.shift) - Number(a.shortcut.shift));

    const release = (frames: Iterable<Frame<TToolId>>) => {
      for (const frame of frames) frame.released = true;
      if (this.busy || this.disposed) return;
      const errors: unknown[] = [];
      this.popReleased(errors);
      throwCollected(errors);
    };
    const releaseAll = () => {
      for (const hold of pendingHolds) hold.released = true;
      const frames = [...held.values()];
      held.clear();
      release(frames);
    };
    const keydown = (raw: Event) => {
      const event = raw as KeyboardEvent;
      const physical = event.code || (event.key ?? "").toLowerCase();
      const origin = event.composedPath()[0] ?? event.target;
      const isSpace = event.code === "Space" || event.key === " ";
      const editable = isEditable(origin);
      const stale = held.get(physical);
      if (stale) {
        if (event.repeat) {
          // Auto-repeat of a held key must not scroll the page, but must still type.
          if (isSpace && !editable) event.preventDefault();
          return;
        }
        // A fresh press of a held key means its keyup was lost.
        held.delete(physical);
        try {
          release([stale]);
        } catch (error) {
          reportAsyncError(error);
        }
        if (!this.bindings.has(unbind)) return;
      }
      if (event.repeat || event.isComposing || event.defaultPrevented || editable ||
          (isSpace && isSpaceControl(origin))) return;
      const match = bound.find((binding) => matchesShortcut(event, binding.shortcut));
      if (!match) return;
      event.preventDefault();
      if (!match.hold) {
        this.activate(match.id);
      } else {
        const hold = { physical, released: false };
        pendingHolds.add(hold);
        let pushed = false;
        try {
          pushed = this.pushTemporary(match.id);
        } finally {
          pendingHolds.delete(hold);
        }
        if (pushed) {
          const frame = this.stack[this.stack.length - 1] as Frame<TToolId>;
          if (hold.released || this.disposed) {
            frame.released = true;
            this.flushReleased();
          } else {
            held.set(physical, frame);
          }
        }
      }
    };
    const keyup = (raw: Event) => {
      const event = raw as KeyboardEvent;
      const physical = event.code || (event.key ?? "").toLowerCase();
      for (const hold of pendingHolds) {
        if (hold.physical === physical) hold.released = true;
      }
      const frame = held.get(physical);
      if (!frame) return;
      held.delete(physical);
      release([frame]);
    };
    const focusout = (raw: Event) => {
      // Focus moving within the target keeps held tools.
      const next = (raw as FocusEvent).relatedTarget as Node | null;
      if (!next || !(target as Node).contains(next)) releaseAll();
    };

    // An element's own "blur" also fires when focus moves to its child.
    const isElement = (target as Partial<Node>).nodeType === 1;
    const blurType = isElement ? "focusout" : "blur";
    const onBlur = isElement ? focusout : releaseAll;
    // The owner window still sees keyup and blur after focus leaves the target.
    const owner = ownerWindow(target);
    const root = owner === target ? undefined : owner;
    target.addEventListener("keydown", keydown);
    target.addEventListener("keyup", keyup);
    target.addEventListener(blurType, onBlur);
    root?.addEventListener("keyup", keyup);
    root?.addEventListener("blur", releaseAll);

    const unbind = () => {
      if (!this.bindings.delete(unbind)) return;
      target.removeEventListener("keydown", keydown);
      target.removeEventListener("keyup", keyup);
      target.removeEventListener(blurType, onBlur);
      root?.removeEventListener("keyup", keyup);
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

  private popFrame(errors: unknown[]): TToolId | undefined {
    const frame = this.stack.pop();
    if (!frame) return undefined;
    const to = this.activeTool;
    this.store.invalidate();
    if (this.disposed) return frame.id;
    this.run(() => {
      attempt(errors, () => this.tools.get(frame.id)?.onExit?.(
        this.context, { from: frame.id, to, isTemporary: true },
      ));
      if (!this.disposed) {
        attempt(errors, () => this.tools.get(to)?.onResume?.(this.context, { resumedFrom: frame.id }));
      }
    });
    if (errors.length > 0) this.store.invalidate();
    return frame.id;
  }

  private popReleased(errors: unknown[]): void {
    while (!this.disposed && this.stack[this.stack.length - 1]?.released) this.popFrame(errors);
  }

  private flushReleased(): void {
    const releaseErrors: unknown[] = [];
    this.popReleased(releaseErrors);
    for (const releaseError of releaseErrors) {
      reportAsyncError(releaseError);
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
