import type { HistoryCommand } from "./types.js";

export function redoCommand(command: HistoryCommand): void | Promise<void> {
  return command.redo ? command.redo() : command.execute();
}

// Both merge helpers are top-level so their closures cannot retain earlier merged commands.
function bindUndo(command: HistoryCommand): HistoryCommand["undo"] {
  return () => command.undo();
}

function bindDispose(command: HistoryCommand): () => void {
  return () => command.dispose!();
}

function flatMerge(
  next: HistoryCommand,
  undo: HistoryCommand["undo"],
  disposables: readonly (() => void)[],
  hasDispose: boolean,
  onError: (error: unknown) => void,
): HistoryCommand {
  return {
    label: next.label,
    mergeKey: next.mergeKey,
    execute: () => next.execute(),
    undo,
    redo: () => redoCommand(next),
    ...(hasDispose
      ? {
        dispose() {
          for (const fn of disposables) {
            try {
              fn();
            } catch (error) {
              onError(error);
            }
          }
        },
      }
      : {}),
  };
}

export class CommandMerger {
  /** The first command's undo for each default-merged command, so chains never nest. */
  private readonly mergedUndo = new WeakMap<HistoryCommand, HistoryCommand["undo"]>();
  private readonly mergedDisposables = new WeakMap<HistoryCommand, (() => void)[]>();

  constructor(private readonly onError: (error: unknown) => void) {}

  prepare(
    previous: HistoryCommand,
    next: HistoryCommand,
  ): { command: HistoryCommand; commit?: () => void } {
    if (previous.mergeWith) return { command: previous.mergeWith(next) };
    const undo = this.mergedUndo.get(previous) ?? bindUndo(previous);
    const disposables = this.mergedDisposables.get(previous) ??
      (previous.dispose ? [bindDispose(previous)] : []);
    const disposeNext = next.dispose ? bindDispose(next) : undefined;
    const merged = flatMerge(next, undo, disposables, disposables.length > 0 || !!disposeNext, this.onError);
    return {
      command: merged,
      commit: () => {
        // The prior entry shares this list until the merge reaches the undo stack.
        if (disposeNext) disposables.push(disposeNext);
        this.mergedUndo.set(merged, undo);
        if (disposables.length > 0) this.mergedDisposables.set(merged, disposables);
      },
    };
  }
}
