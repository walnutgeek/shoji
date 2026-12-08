// Typing a column's width limits (ticket 19): the minimum and maximum fields of the column inspector
// (`renderer/inspector.ts`). Pure, on top of `columns.ts`; it ends in the same doc write as a drag of
// the column's edge (`EdgeWrite`, `edges.ts`), so every client sees it.
//
// A typed limit is in the column's unit (columns of cells with a terminal, else px) and follows a
// drag's rules: a minimum above the maximum raises the maximum to match, a maximum below the minimum
// lowers the minimum to match. Neither goes below this client's floor: one that would is refused,
// and a minimum equal to the floor clears it (the floor is what an unset minimum means). Unlike a
// drag, which never folds anything, a minimum that doesn't fit is allowed: the other columns
// auto-fold to make room.
import { columnOf, floorPx, hasTerminal, isSpine, lastUsedIn, sameWidth, settle, widthPx, type ClientState, type Column, type Layout, type Measures, type Row, type Screen, type Width } from "./columns";
import type { EdgeWrite } from "./edges";
import { TERMINAL_CHROME, VIEWER_CHROME } from "./limits";

/** Which limit: the column's minimum or its maximum. */
export type LimitKind = "min" | "max";

/** A limit's number in the column's unit, as the inspector writes it: `cols` (of cells) or `px`. */
export interface LimitValue {
  value: number;
  unit: "cols" | "px";
}

/** A column's floor in its unit: rounded up to whole cells, so a value at it is never below it. */
export function floorValue(r: Row, c: Column, m: Measures): LimitValue {
  const px = floorPx(r, c, m);
  return hasTerminal(r, c) ? { value: Math.ceil((px - TERMINAL_CHROME.x) / m.cell.width), unit: "cols" } : { value: Math.round(px - VIEWER_CHROME.x), unit: "px" };
}

/** A stored limit in the column's unit now (one stored before the column changed kind is converted). */
export function limitValue(r: Row, c: Column, w: Width, m: Measures): number {
  const terminal = hasTerminal(r, c);
  if ((w.unit === "cells") === terminal) return w.value;
  const px = widthPx(w, m.cell);
  return terminal ? Math.floor((px - TERMINAL_CHROME.x) / m.cell.width) : Math.round(px - VIEWER_CHROME.x);
}

/** What is wrong with typing `value` (null: none) as the column's limit; null when it may be set. */
export function limitProblem(r: Row, m: Measures, colId: string, which: LimitKind, value: number | null): string | null {
  const c = r.columns.find((x) => x.id === colId);
  if (!c) return "the column is gone";
  if (value === null) return null;
  const floor = floorValue(r, c, m);
  return value < floor.value ? `the floor here is ${floor.value} ${floor.unit}` : null;
}

/**
 * Sets the column's minimum or maximum to `value` (null: clears it, the field's ↺ or an empty
 * maximum): the new layout to show now and the doc write (null when the limits didn't change),
 * or the problem when it is refused.
 */
export function setLimit(r: Row, s: ClientState, screen: Screen, colId: string, which: LimitKind, value: number | null): { layout: Layout; write: EdgeWrite | null } | { problem: string } {
  const problem = limitProblem(r, screen, colId, which, value);
  if (problem) return { problem };
  const c = r.columns.find((x) => x.id === colId)!;
  const unit = hasTerminal(r, c) ? "cells" : "px";
  const floor = floorValue(r, c, screen).value;
  const width = (v: number | null): Width | null => (v === null ? null : { value: v, unit });
  let min = c.min ? limitValue(r, c, c.min, screen) : null;
  let max = c.max ? limitValue(r, c, c.max, screen) : null;
  if (which === "min") {
    min = value === null || value === floor ? null : value;
    if (min !== null && max !== null && max < min) max = min;
  } else {
    max = value;
    if (max !== null && min !== null && min > max) min = max === floor ? null : max;
  }
  const next: Column = { ...c, min: width(min), max: width(max) };
  const columns = r.columns.map((x) => (x === c ? next : x));
  const write: EdgeWrite | null = sameWidth(c.min, next.min) && sameWidth(c.max, next.max) ? null : { kind: "widths", column: colId, min, max };
  return { layout: { columns, state: settleAround({ ...r, columns }, s, screen, next) }, write };
}

/**
 * `settle`, but a shown column whose limit was set never auto-folds for it: the others fold, as if
 * it held the focus. The focus stays where it was while its column is still shown; else it is in
 * the column set.
 */
function settleAround(r: Row, s: ClientState, screen: Screen, c: Column): ClientState {
  if (isSpine(s, c.id)) return settle(r, s, screen);
  const next = settle(r, { ...s, focus: lastUsedIn(s, c) }, screen);
  const was = s.focus ? columnOf(r, s.focus) : null;
  return was && !isSpine(next, was.id) ? { ...next, focus: s.focus } : next;
}
