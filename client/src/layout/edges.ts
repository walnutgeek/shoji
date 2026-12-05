// Dragging edges (predictable layout, ticket 04): a column's right edge sets its width limits, a
// line between stacked tiles sets their height shares. Pure, on top of `columns.ts`: where the
// handles go, a drag replayed from where it began on every move (the layout follows it live on this
// client), and the one doc write it ends in. `renderer/edges.ts` draws the handles and runs drags.
import { arrange, dragDivider, dragEdge, resetWidths, type Arrangement, type ClientState, type Column, type Layout, type Row, type Screen, type Width } from "./columns";
import { GAP_PX } from "./limits";

/**
 * A drag handle. `edge`: the right edge of shown column `column`, at the gap starting at `x` (every
 * column but the last in the row, also next to a spine; a spine has none). `divider`: the line
 * below tile `j` of a shown column, at the gap starting at `y`, across `x`..`x + width`.
 */
export type Handle = { kind: "edge"; column: string; x: number } | { kind: "divider"; column: string; j: number; x: number; width: number; y: number };

/** The one doc write a drag ends in: a column's limits in its unit (null: none), or its height shares. */
export type EdgeWrite = { kind: "widths"; column: string; min: number | null; max: number | null } | { kind: "heights"; column: string; heights: number[] };

/** Where the handles go, for a row as `arrange` placed it. */
export function handles(g: Arrangement): Handle[] {
  const out: Handle[] = [];
  g.columns.forEach((c, i) => {
    if (c.spine) return;
    if (i < g.columns.length - 1) out.push({ kind: "edge", column: c.id, x: c.x + c.width });
    c.tiles.slice(0, -1).forEach((t, j) => out.push({ kind: "divider", column: c.id, j, x: c.x, width: c.width, y: t.y + t.height }));
  });
  return out;
}

/** A drag under way: the row, state and screen it began with, and what it began from. */
export interface Drag {
  handle: Handle;
  row: Row;
  state: ClientState;
  screen: Screen;
  /** An edge: the column's width when the drag began. */
  width: number;
  /** A divider: the column's tile heights in px when the drag began. */
  heights: number[];
  min0: Width | null;
  max0: Width | null;
}

/** Begins a drag of `h` (null if its column is gone or a spine now). */
export function beginDrag(r: Row, s: ClientState, screen: Screen, h: Handle): Drag | null {
  const c = r.columns.find((x) => x.id === h.column);
  const at = arrange(r, s, screen).columns.find((x) => x.id === h.column);
  if (!c || !at || at.spine) return null;
  return { handle: h, row: r, state: s, screen, width: at.width, heights: at.tiles.map((t) => t.height), min0: c.min, max0: c.max };
}

/**
 * The layout with the handle moved by `delta` px from where the drag began (right or down is
 * positive): the new columns, to show live, and this client's state (a narrower drag can bring an
 * auto-folded column back). Heights never fold anything.
 */
export function dragTo(d: Drag, delta: number): Layout {
  const h = d.handle;
  if (h.kind === "edge") return dragEdge(d.row, d.state, d.screen, h.column, { from: d.width, to: d.width + delta, min0: d.min0, max0: d.max0 });
  return { columns: dragDivider(d.row, d.screen, h.column, h.j, d.heights, delta), state: d.state };
}

/** What a drag that ended at `columns` writes to the doc: null if its column didn't change. */
export function dragWrite(d: Drag, columns: Column[]): EdgeWrite | null {
  const before = d.row.columns.find((c) => c.id === d.handle.column);
  const after = columns.find((c) => c.id === d.handle.column);
  if (!before || !after) return null;
  if (d.handle.kind === "divider") return sameNumbers(before.heights, after.heights) ? null : { kind: "heights", column: after.id, heights: after.heights };
  if (sameWidth(before.min, after.min) && sameWidth(before.max, after.max)) return null;
  return { kind: "widths", column: after.id, min: after.min?.value ?? null, max: after.max?.value ?? null };
}

/** A double-click on a column's edge: its limits cleared, shown now, and the write (null if it has none). */
export function reset(r: Row, s: ClientState, screen: Screen, column: string): { layout: Layout; write: EdgeWrite | null } {
  const c = r.columns.find((x) => x.id === column);
  const layout = resetWidths(r, s, screen, column);
  return { layout, write: c && (c.min || c.max) ? { kind: "widths", column, min: null, max: null } : null };
}

/** A handle's hit area in px within the main area: the gap, and a little either side of it. */
export function hitArea(h: Handle, pad = 2): { left: number; top: number; width: number; height: number | null } {
  return h.kind === "edge" ? { left: h.x - pad, top: 0, width: GAP_PX + 2 * pad, height: null } : { left: h.x, top: h.y - pad, width: h.width, height: GAP_PX + 2 * pad };
}

function sameWidth(a: Width | null, b: Width | null): boolean {
  return a === b || (a !== null && b !== null && a.value === b.value && a.unit === b.unit);
}

function sameNumbers(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) < 1e-9);
}
