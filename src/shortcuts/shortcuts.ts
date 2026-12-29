import { resolveErrorHandler } from "../core/report-error.js";
import type { Unsubscribe } from "../core/store.js";

export interface ParsedShortcut {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export interface ShortcutBinding {
  /** Shortcut descriptor, e.g. `"v"`, `"Ctrl+Z"`, `"Shift+1"`, or `"Space"`. */
  shortcut: string;
  /** When `true`, fires `onHoldStart` on keydown and `onHoldEnd` on keyup/blur. */
  hold?: boolean;
  /** Called for press shortcuts (`hold` falsy). */
  onPress?: (event: KeyboardEvent) => void;
  /** Called when a hold shortcut starts. Return `false` to decline holding. */
  onHoldStart?: (event: KeyboardEvent) => boolean | void;
  /** Called when an active hold shortcut ends (keyup, blur, focusout, or unbind). */
  onHoldEnd?: () => void;
  /** Starts a hold with a release callback specific to this key press. */
  captureHold?: (event: KeyboardEvent) => (() => void) | undefined;
}

export interface BindShortcutsOptions {
  onError?: (error: unknown) => void;
  /** Runs once after the holds in a release have been marked. */
  onRelease?: () => void;
}

const MODIFIER_PREFIX = /^(ctrl|control|meta|cmd|alt|option|shift)\+(.+)$/i;
const KEY_ALIASES = new Map([["ctrl", "control"], ["cmd", "meta"], ["option", "alt"]]);
/** Controls where Space means "press", so shortcuts must leave it alone. */
const SPACE_CONTROLS = 'button, a[href], summary, [role="button"], [role="link"], ' +
  '[role="checkbox"], [role="switch"], [role="radio"]';

export function parseShortcut(value: string): ParsedShortcut {
  // A literal " " means Space; other whitespace around "+" is ignored.
  const text = value.replace(/(^|\+) $/, "$1space").trim().replace(/\s*\+\s*/g, "+");
  let key = text;
  let ctrl = false;
  let meta = false;
  let alt = false;
  let shift = false;
  let match = MODIFIER_PREFIX.exec(key);
  while (match) {
    const modifier = (match[1] as string).toLowerCase();
    if (modifier === "ctrl" || modifier === "control") ctrl = true;
    else if (modifier === "meta" || modifier === "cmd") meta = true;
    else if (modifier === "alt" || modifier === "option") alt = true;
    else shift = true;
    key = match[2] as string;
    match = MODIFIER_PREFIX.exec(key);
  }
  const normalized = key.toLowerCase();
  return Object.freeze({
    key: KEY_ALIASES.get(normalized) ?? normalized,
    ctrl,
    meta,
    alt,
    shift,
  });
}

export function matchesShortcut(event: KeyboardEvent, shortcut: ParsedShortcut): boolean {
  if (!shortcut.key) return false;
  // A standalone modifier shortcut always carries its own flag, so ignore that one.
  const own = shortcut.key;
  if ((own !== "control" && event.ctrlKey !== shortcut.ctrl) ||
      (own !== "meta" && event.metaKey !== shortcut.meta) ||
      (own !== "alt" && event.altKey !== shortcut.alt) ||
      (shortcut.shift && !event.shiftKey) ||
      (!shortcut.shift && own !== "shift" && event.shiftKey &&
        (/^[a-z0-9]$/.test(shortcut.key) || shortcut.key.length > 1))) return false;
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

export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  const element = target as Partial<HTMLElement> | null | undefined;
  if (!element || typeof element.tagName !== "string") return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) || element.isContentEditable) return true;
  // Fallback for DOM implementations without `isContentEditable`.
  const host = element.closest?.("[contenteditable]");
  return !!host && host.getAttribute("contenteditable") !== "false";
}

export function isSpaceControlTarget(target: EventTarget | null | undefined): boolean {
  return !!(target as Partial<Element> | null | undefined)?.closest?.(SPACE_CONTROLS);
}

export function getOwnerWindow(target: EventTarget): EventTarget | undefined {
  const node = target as Partial<Node>;
  const doc = node.nodeType === 9 ? (target as Document) : node.ownerDocument;
  return doc?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
}

/**
 * Binds press and hold keyboard shortcuts to a DOM `EventTarget` (e.g. `window` or an editor element).
 * Ignores editable fields, IME composition, and Space on interactive controls.
 */
export function bindShortcuts(
  target: EventTarget,
  bindings: readonly ShortcutBinding[],
  options: BindShortcutsOptions = {},
): Unsubscribe {
  const bound = bindings.map((binding) => ({
    binding,
    hold: Boolean(binding.hold || binding.captureHold),
    shortcut: parseShortcut(binding.shortcut),
  })).sort((a, b) => Number(b.shortcut.shift) - Number(a.shortcut.shift));

  const onError = resolveErrorHandler(options.onError);
  const held = new Map<string, () => void>();
  const pendingHolds = new Set<{ physical: string; released: boolean }>();
  let active = true;

  const endHold = (onEnd: () => void) => {
    try {
      onEnd();
    } catch (error) {
      onError(error);
    }
  };

  const releaseImmediately = (onEnd: () => void) => {
    endHold(onEnd);
    try {
      options.onRelease?.();
    } catch (error) {
      onError(error);
    }
  };

  const releaseAll = () => {
    for (const hold of pendingHolds) hold.released = true;
    const enders = [...held.values()];
    held.clear();
    for (const onEnd of enders) endHold(onEnd);
    options.onRelease?.();
  };

  const keydown = (raw: Event) => {
    if (!active) return;
    const event = raw as KeyboardEvent;
    const physical = event.code || (event.key ?? "").toLowerCase();
    const origin = event.composedPath?.()[0] ?? event.target;
    const isSpace = event.code === "Space" || event.key === " ";
    const editable = isEditableTarget(origin);
    const stale = held.get(physical);
    if (stale) {
      if (event.repeat) {
        if (isSpace && !editable) event.preventDefault();
        return;
      }
      held.delete(physical);
      releaseImmediately(stale);
      if (!active) return;
    }
    if (event.repeat || event.isComposing || event.key === "Process" || event.keyCode === 229 ||
        event.defaultPrevented || editable ||
        (isSpace && isSpaceControlTarget(origin))) return;
    const match = bound.find((entry) => matchesShortcut(event, entry.shortcut));
    if (!match) return;
    event.preventDefault();
    if (!match.hold) {
      match.binding.onPress?.(event);
      return;
    }
    const hold = { physical, released: false };
    pendingHolds.add(hold);
    let onEnd: (() => void) | undefined;
    try {
      if (match.binding.captureHold) {
        onEnd = match.binding.captureHold(event);
      } else if (match.binding.onHoldStart?.(event) !== false) {
        onEnd = () => match.binding.onHoldEnd?.();
      }
    } finally {
      pendingHolds.delete(hold);
    }
    if (!onEnd) return;
    if (hold.released || !active) {
      releaseImmediately(onEnd);
    } else {
      held.set(physical, onEnd);
    }
  };

  const keyup = (raw: Event) => {
    const event = raw as KeyboardEvent;
    const physical = event.code || (event.key ?? "").toLowerCase();
    for (const hold of pendingHolds) {
      if (hold.physical === physical) hold.released = true;
    }
    const onEnd = held.get(physical);
    if (!onEnd) return;
    held.delete(physical);
    endHold(onEnd);
    options.onRelease?.();
  };

  const focusout = (raw: Event) => {
    const next = (raw as FocusEvent).relatedTarget as Node | null;
    if (!next || !(target as Node).contains(next)) releaseAll();
  };

  const isElement = (target as Partial<Node>).nodeType === 1;
  const blurType = isElement ? "focusout" : "blur";
  const onBlur = isElement ? focusout : releaseAll;
  const owner = getOwnerWindow(target);
  const root = owner === target ? undefined : owner;
  const listeners: readonly (readonly [EventTarget, string, EventListener])[] = [
    [target, "keydown", keydown],
    [target, "keyup", keyup],
    [target, blurType, onBlur],
    ...(root ? [[root, "keyup", keyup], [root, "blur", releaseAll]] as const : []),
  ];
  for (const [eventTarget, type, listener] of listeners) {
    eventTarget.addEventListener(type, listener);
  }

  return () => {
    if (!active) return;
    active = false;
    const errors: unknown[] = [];
    for (const [eventTarget, type, listener] of listeners) {
      try {
        eventTarget.removeEventListener(type, listener);
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      releaseAll();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Failed to unbind shortcuts.");
  };
}
