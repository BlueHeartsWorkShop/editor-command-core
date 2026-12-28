import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { HistoryEntryMeta } from "editor-command-core";
import {
  useCommandQueue,
  useExternalStore,
  useHistory,
  useToolset,
} from "editor-command-core/react";
import {
  createEditor,
  priorityName,
  PRIORITY_NAMES,
  TOOLS,
  type Editor,
  type Point,
  type ShapeKind,
  type ShapeNode,
} from "./editor";

type Drag = { pointerId: number; start: Point } & (
  | { mode: "move"; id: string; origin: Point; last: Point; timestamp: number }
  | { mode: "draw"; kind: ShapeKind }
  | { mode: "pan"; origin: Point }
);

interface Box extends Point {
  width: number;
  height: number;
}

const MIN_SIZE = 12;
const DEFAULT_SIZE = 90;

function boxFrom(kind: ShapeKind, start: Point, end: Point): Box {
  let width = Math.abs(end.x - start.x);
  let height = Math.abs(end.y - start.y);
  // A click without a drag creates a default-sized shape centred on the pointer.
  if (width < MIN_SIZE && height < MIN_SIZE) {
    return {
      x: Math.round(start.x - DEFAULT_SIZE / 2),
      y: Math.round(start.y - DEFAULT_SIZE / 2),
      width: DEFAULT_SIZE,
      height: DEFAULT_SIZE,
    };
  }
  width = Math.max(width, MIN_SIZE);
  height = Math.max(height, MIN_SIZE);
  if (kind === "circle") width = height = Math.max(width, height);
  return {
    x: Math.round(end.x < start.x ? start.x - width : start.x),
    y: Math.round(end.y < start.y ? start.y - height : start.y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function Shape({ kind, x, y, width, height }: Box & { kind: ShapeKind }) {
  return kind === "rect" ? (
    <rect x={x} y={y} width={width} height={height} rx={8} />
  ) : (
    <ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} />
  );
}

function Canvas({ editor }: { editor: Editor }) {
  const nodes = useExternalStore(editor.nodes);
  const { activeTool } = useToolset(editor.toolset);
  const { isInTransaction } = useHistory(editor.history);
  const [selected, setSelected] = useState<string | null>(null);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [draft, setDraft] = useState<(Box & { kind: ShapeKind }) | null>(null);
  const drag = useRef<Drag | null>(null);

  const screenPoint = (event: ReactPointerEvent<SVGSVGElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const toWorld = (point: Point): Point => ({ x: point.x - pan.x, y: point.y - pan.y });

  function handlePointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const screen = screenPoint(event);
    const world = toWorld(screen);
    const base = { pointerId: event.pointerId };

    if (activeTool === "pan") {
      drag.current = { ...base, mode: "pan", start: screen, origin: pan };
    } else if (isInTransaction) {
      return;
    } else if (activeTool === "rect" || activeTool === "circle") {
      drag.current = { ...base, mode: "draw", start: world, kind: activeTool };
      setDraft({ kind: activeTool, ...world, width: 0, height: 0 });
    } else {
      const id = (event.target as Element).closest("[data-node-id]")?.getAttribute("data-node-id");
      const node = nodes.find((candidate) => candidate.id === id);
      setSelected(node?.id ?? null);
      if (!node) return;
      const origin = { x: node.x, y: node.y };
      drag.current = {
        ...base,
        mode: "move",
        start: world,
        id: node.id,
        origin,
        last: origin,
        timestamp: Date.now(),
      };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const screen = screenPoint(event);

    if (current.mode === "pan") {
      setPan({
        x: current.origin.x + screen.x - current.start.x,
        y: current.origin.y + screen.y - current.start.y,
      });
      return;
    }

    const world = toWorld(screen);
    if (current.mode === "draw") {
      setDraft({ kind: current.kind, ...boxFrom(current.kind, current.start, world) });
      return;
    }

    const next = {
      x: Math.round(current.origin.x + world.x - current.start.x),
      y: Math.round(current.origin.y + world.y - current.start.y),
    };
    if (next.x === current.last.x && next.y === current.last.y) return;
    // One shared timestamp per drag keeps the whole gesture in a single undo step.
    editor.moveNode(current.id, current.last, next, current.timestamp);
    current.last = next;
  }

  function endDrag(event: ReactPointerEvent<SVGSVGElement>, commit: boolean) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
    if (commit && current.mode === "draw") {
      const world = toWorld(screenPoint(event));
      setSelected(editor.createNode(current.kind, boxFrom(current.kind, current.start, world)));
    }
  }

  function handleNodeKey(event: ReactKeyboardEvent, node: ShapeNode) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const step = event.shiftKey ? 20 : 4;
    const offsets: Record<string, Point> = {
      ArrowLeft: { x: -step, y: 0 },
      ArrowRight: { x: step, y: 0 },
      ArrowUp: { x: 0, y: -step },
      ArrowDown: { x: 0, y: step },
    };
    const offset = offsets[event.key];
    if (offset && !isInTransaction) {
      event.preventDefault();
      setSelected(node.id);
      editor.moveNode(node.id, node, { x: node.x + offset.x, y: node.y + offset.y });
    } else if (event.key === "Enter") {
      event.preventDefault();
      setSelected(node.id);
    } else if ((event.key === "Delete" || event.key === "Backspace") && !isInTransaction) {
      event.preventDefault();
      editor.deleteNode(node.id);
    }
  }

  return (
    <main className="workspace">
      <svg
        className="canvas"
        data-tool={activeTool}
        tabIndex={0}
        role="group"
        aria-label={`Drawing canvas, ${activeTool} tool active`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => endDrag(event, true)}
        onPointerCancel={(event) => endDrag(event, false)}
      >
        <defs>
          <pattern
            id="grid"
            width="24"
            height="24"
            patternUnits="userSpaceOnUse"
            patternTransform={`translate(${pan.x} ${pan.y})`}
          >
            <circle className="grid-dot" cx="1" cy="1" r="1" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#grid)" />
        <g transform={`translate(${pan.x} ${pan.y})`}>
          {nodes.map((node) => (
            <g
              key={node.id}
              className="node"
              data-node-id={node.id}
              data-selected={node.id === selected || undefined}
              tabIndex={0}
              role="button"
              aria-pressed={node.id === selected}
              aria-label={`${node.label} at ${node.x}, ${node.y}. Arrow keys move, Delete removes.`}
              onKeyDown={(event) => handleNodeKey(event, node)}
            >
              <Shape {...node} />
              <text x={node.x + node.width / 2} y={node.y + node.height / 2}>
                {node.label}
              </text>
            </g>
          ))}
          {draft && draft.width > 0 && (
            <g className="draft">
              <Shape {...draft} />
            </g>
          )}
        </g>
      </svg>
      <p className="canvas-info">
        pan {Math.round(pan.x)}, {Math.round(pan.y)}
        <button type="button" onClick={() => setPan({ x: 0, y: 0 })}>
          Reset view
        </button>
      </p>
    </main>
  );
}

function ToolStack({ editor }: { editor: Editor }) {
  const { baseTool, temporaryStack, activeTool } = useToolset(editor.toolset);
  return (
    <p className="stack" aria-label={`Tool stack: base ${baseTool}, active ${activeTool}`}>
      <span className="badge" data-status="base">
        base: {baseTool}
      </span>
      {temporaryStack.map((tool, index) => (
        <span className="badge" data-status="running" key={`${tool}-${index}`}>
          ▲ temporary: {tool}
        </span>
      ))}
    </p>
  );
}

function Header({ editor }: { editor: Editor }) {
  const { activeTool } = useToolset(editor.toolset);
  const { canUndo, canRedo, isDirty } = useHistory(editor.history);

  return (
    <header className="topbar">
      <h1>editor-command-core</h1>
      <div className="group" role="toolbar" aria-label="Drawing tools">
        {TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            aria-pressed={activeTool === tool.id}
            title={`${tool.label} (${tool.hint})`}
            onClick={() => editor.toolset.activate(tool.id)}
          >
            {tool.label} <kbd>{tool.hint}</kbd>
          </button>
        ))}
      </div>
      <div className="group" role="toolbar" aria-label="History">
        <button type="button" disabled={!canUndo} onClick={editor.undo} title="Cmd/Ctrl+Z">
          Undo
        </button>
        <button type="button" disabled={!canRedo} onClick={editor.redo} title="Cmd/Ctrl+Shift+Z">
          Redo
        </button>
        <button type="button" onClick={() => editor.history.markSaved()}>
          Mark Saved
        </button>
        <span className="badge" data-status={isDirty ? "queued" : "completed"} role="status">
          {isDirty ? "● unsaved changes" : "✓ saved"}
        </span>
      </div>
      <ToolStack editor={editor} />
    </header>
  );
}

function QueuePanel({ editor }: { editor: Editor }) {
  const { pendingCount, runningCount, completedCount, cancelledCount, isPaused, recentEvents } =
    useCommandQueue(editor.queue);

  return (
    <section aria-labelledby="queue-heading">
      <h2 id="queue-heading">Priority Command Queue</h2>
      <div className="group">
        {PRIORITY_NAMES.map((name) => (
          <button key={name} type="button" onClick={() => editor.enqueue(name)}>
            + {name}
          </button>
        ))}
      </div>
      <div className="group">
        <button type="button" onClick={editor.burst}>
          Burst Mixed-Priority Jobs
        </button>
        <button
          type="button"
          onClick={() => (isPaused ? editor.queue.resume() : editor.queue.pause())}
        >
          {isPaused ? "Resume" : "Pause"}
        </button>
        <button type="button" disabled={pendingCount === 0} onClick={() => editor.queue.clear()}>
          Cancel pending
        </button>
      </div>
      <p className="meta">
        {isPaused ? "Paused · " : ""}
        {pendingCount} pending · {runningCount} running · {completedCount} completed ·{" "}
        {cancelledCount} cancelled
      </p>
      <div
        className="scroll log"
        role="log"
        aria-live="polite"
        aria-label="Execution event log, newest first"
        tabIndex={0}
      >
        <ul>
          {recentEvents
            .slice()
            .reverse()
            .map((event) => (
              <li key={`${event.id}-${event.status}`}>
                <span className="badge" data-status={event.status}>
                  {event.status}
                </span>
                <span>{event.label ?? event.id}</span>
                <span className="meta">
                  {priorityName(event.priority)}
                  {event.durationMs === undefined ? "" : ` · ${event.durationMs} ms`}
                </span>
              </li>
            ))}
        </ul>
      </div>
    </section>
  );
}

function EntryList({ title, entries }: { title: string; entries: readonly HistoryEntryMeta[] }) {
  return (
    <>
      <h3>
        {title} ({entries.length})
      </h3>
      <ol>
        {entries
          .slice()
          .reverse()
          .map((entry) => (
            <li key={entry.id}>
              <span>{entry.label}</span>
              {entry.transactionSize !== undefined && (
                <span className="badge" data-status="base">
                  transaction × {entry.transactionSize}
                </span>
              )}
            </li>
          ))}
      </ol>
    </>
  );
}

function HistoryPanel({ editor }: { editor: Editor }) {
  const { undoStack, redoStack, isInTransaction } = useHistory(editor.history);

  return (
    <section aria-labelledby="history-heading">
      <h2 id="history-heading">Transaction History</h2>
      <div className="group">
        <button type="button" disabled={isInTransaction} onClick={editor.alignAndDistribute}>
          Align &amp; Distribute (Transaction)
        </button>
        <button type="button" disabled={isInTransaction} onClick={editor.simulateFailingTransaction}>
          Simulate Failing Transaction (Rollback)
        </button>
      </div>
      <div className="scroll history" tabIndex={0} aria-label="Undo and redo stacks">
        <EntryList title="Undo stack" entries={undoStack} />
        <EntryList title="Redo stack" entries={redoStack} />
      </div>
    </section>
  );
}

function StatusLine({ editor }: { editor: Editor }) {
  const { message } = useExternalStore(editor.status);
  return (
    <p className="status" role="status">
      {message}
    </p>
  );
}

export function App() {
  const [editor] = useState(createEditor);

  useEffect(() => {
    // Keeps Space working as "press" on keyboard-focused buttons. This listener sits on
    // `document`, so it runs before the toolset's `window` listener.
    const keepButtonSpace = (event: KeyboardEvent) => {
      if (event.code === "Space" && event.target instanceof HTMLButtonElement) {
        event.stopPropagation();
      }
    };
    const historyKeys = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) editor.redo();
        else editor.undo();
      } else if (key === "y") {
        event.preventDefault();
        editor.redo();
      }
    };
    // Mouse clicks must not leave focus on a button, or Space would press it instead of panning.
    const keepFocus = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("button")) {
        event.preventDefault();
      }
    };

    document.addEventListener("keydown", keepButtonSpace);
    document.addEventListener("mousedown", keepFocus);
    window.addEventListener("keydown", historyKeys);
    const unbind = editor.toolset.bindShortcuts(window);
    return () => {
      unbind();
      window.removeEventListener("keydown", historyKeys);
      document.removeEventListener("mousedown", keepFocus);
      document.removeEventListener("keydown", keepButtonSpace);
    };
  }, [editor]);

  return (
    <div className="app">
      <Header editor={editor} />
      <Canvas editor={editor} />
      <aside className="inspector scroll" aria-label="Inspector">
        <StatusLine editor={editor} />
        <QueuePanel editor={editor} />
        <HistoryPanel editor={editor} />
      </aside>
    </div>
  );
}
