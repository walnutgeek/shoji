// Dragging edges (ticket 04, `layout/edges.ts`): where the handles go, a drag followed live and
// replayed from where it began, and the one doc write it ends in.
import { describe, expect, test } from "vitest";
import { arrange, emptyState, fits, type ClientState, type Column, type LayoutTile, type Row, type Screen } from "../src/layout/columns";
import { beginDrag, dragTo, dragWrite, handles, reset } from "../src/layout/edges";
import { FLOOR, GAP_PX, MIN_ROWS, SPINE_PX, TERMINAL_CHROME } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const shell = (id: string): LayoutTile => ({ id, type: "shell", pinned: false });
const viewer = (id: string): LayoutTile => ({ id, type: "viewer", pinned: false });
const T = 60 * cell.width + TERMINAL_CHROME.x;
const cols = (n: number) => n * cell.width + TERMINAL_CHROME.x;
const col = (id: string, tiles: string[], extra: Partial<Column> = {}): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null, ...extra });
const state = (s: Partial<ClientState> = {}): ClientState => ({ ...emptyState(), ...s });
const screen = (width: number, height = 800): Screen => ({ width, height, cell, floors: FLOOR });
/** Three terminal columns at their floor side by side, plus `extra` px. */
const three = (extra: number) => screen(3 * T + 2 * GAP_PX + extra);

describe("handles", () => {
  test("an edge right of every shown column but the last; a divider between stacked tiles", () => {
    const r: Row = { tiles: ["a", "b", "c", "d"].map(shell), columns: [col("c1", ["a", "b"]), col("c2", ["c"]), col("c3", ["d"])] };
    const g = arrange(r, state(), three(0));
    const hs = handles(g);
    expect(hs.filter((h) => h.kind === "edge").map((h) => h.column)).toEqual(["c1", "c2"]);
    const edge = hs.find((h) => h.kind === "edge" && h.column === "c1")!;
    expect(edge).toMatchObject({ x: g.columns[0]!.x + g.columns[0]!.width });
    const div = hs.filter((h) => h.kind === "divider");
    expect(div).toEqual([{ kind: "divider", column: "c1", j: 0, x: 0, width: g.columns[0]!.width, y: g.columns[0]!.tiles[0]!.height }]);
  });

  test("next to a spine: the shown column left of it has an edge; a spine has none", () => {
    const r: Row = { tiles: ["a", "b", "c"].map(shell), columns: [col("c1", ["a"]), col("c2", ["b"]), col("c3", ["c"])] };
    const g = arrange(r, state({ folded: ["c2"] }), screen(2 * T + SPINE_PX + 2 * GAP_PX));
    expect(handles(g).map((h) => h.column)).toEqual(["c1"]);
  });
});

describe("a drag of a column's edge", () => {
  const r: Row = { tiles: ["a", "b", "c"].map(shell), columns: [col("c1", ["a"]), col("c2", ["b"]), col("c3", ["c"])] };
  const edge = (column: string) => handles(arrange(r, state(), three(300))).find((h) => h.kind === "edge" && h.column === column)!;

  test("wider sets the minimum, live on every move from where it began, and stops before anything folds", () => {
    const sc = three(300);
    const d = beginDrag(r, state({ focus: "b" }), sc, edge("c1"))!;
    expect(d.width).toBe(T + 100);
    const a = dragTo(d, 60);
    expect(a.columns[0]!.min).toEqual({ value: Math.floor((T + 160 - TERMINAL_CHROME.x) / cell.width), unit: "cells" });
    const far = dragTo(d, 5000);
    expect(far.state.autoFolded).toEqual([]);
    expect(fits({ ...r, columns: far.columns }, far.state, sc)).toBe(true);
    expect(far.columns[0]!.min).toEqual({ value: 60 + Math.floor(300 / cell.width), unit: "cells" });
    // The others are at their floor (give or take the cell the minimum was rounded down by): the room went to the dragged column.
    const g = arrange({ ...r, columns: far.columns }, far.state, sc);
    for (const c of g.columns.slice(1)) expect(c.width - T).toBeLessThan(cell.width);
    expect(dragWrite(d, far.columns)).toEqual({ kind: "widths", column: "c1", min: 60 + Math.floor(300 / cell.width), max: null });
  });

  test("narrower sets the maximum and gives the room to the other columns", () => {
    const sc = three(300);
    const d = beginDrag(r, state(), sc, edge("c2"))!;
    const l = dragTo(d, -100);
    const g = arrange({ ...r, columns: l.columns }, l.state, sc);
    expect(l.columns[1]!.max).toEqual({ value: 60, unit: "cells" });
    expect(g.columns[1]!.width).toBe(T);
    expect(g.columns[0]!.width + g.columns[2]!.width).toBe(2 * T + 300 - 0);
    expect(dragWrite(d, l.columns)).toEqual({ kind: "widths", column: "c2", min: null, max: 60 });
  });

  test("a narrower drag that frees room brings an auto-folded column back, live", () => {
    const r2: Row = { ...r, columns: [col("c1", ["a"], { min: { value: 100, unit: "cells" } }), col("c2", ["b"]), col("c3", ["c"])] };
    const sc = screen(cols(100) + 2 * T + 2 * GAP_PX - 1);
    const s = state({ focus: "a", autoFolded: ["c3"] });
    const d = beginDrag(r2, s, sc, { kind: "edge", column: "c1", x: 0 })!;
    const l = dragTo(d, T - d.width);
    expect(l.state.autoFolded).toEqual([]);
    expect(dragWrite(d, l.columns)).toEqual({ kind: "widths", column: "c1", min: 60, max: 60 });
  });

  test("a drag back to where it began writes nothing; a click writes nothing", () => {
    const d = beginDrag(r, state(), three(300), edge("c1"))!;
    expect(dragWrite(d, dragTo(d, 0).columns)).toBeNull();
    dragTo(d, 80);
    expect(dragWrite(d, dragTo(d, 0).columns)).toBeNull();
  });

  test("a viewer-only column's limits are written in px", () => {
    const rv: Row = { tiles: [shell("a"), viewer("v")], columns: [col("cv", ["v"]), col("ca", ["a"])] };
    const sc = screen(3000);
    const d = beginDrag(rv, state(), sc, handles(arrange(rv, state(), sc))[0]!)!;
    const w = dragWrite(d, dragTo(d, -200).columns);
    expect(w).toMatchObject({ kind: "widths", column: "cv", min: null });
    expect(w && w.kind === "widths" && w.max).toBe(d.width - 200 - 2);
  });

  test("a spine's column can't be dragged", () => {
    expect(beginDrag(r, state({ folded: ["c1"] }), three(300), { kind: "edge", column: "c1", x: 0 })).toBeNull();
  });

  test("a double-click clears both limits, and writes only if there were any", () => {
    const r2: Row = { ...r, columns: [col("c1", ["a"], { min: { value: 100, unit: "cells" }, max: { value: 120, unit: "cells" } }), col("c2", ["b"]), col("c3", ["c"])] };
    const out = reset(r2, state(), three(300), "c1");
    expect(out.layout.columns[0]).toMatchObject({ min: null, max: null });
    expect(out.write).toEqual({ kind: "widths", column: "c1", min: null, max: null });
    expect(reset(r, state(), three(300), "c1").write).toBeNull();
  });
});

describe("a drag of a line between stacked tiles", () => {
  const r: Row = { tiles: ["a", "b", "c"].map(shell), columns: [col("c1", ["a", "b"]), col("c2", ["c"])] };
  const sc = screen(2 * T + GAP_PX, 1004);
  const minH = MIN_ROWS * cell.height + TERMINAL_CHROME.y;

  test("sets the two tiles' height shares, written once at the end", () => {
    const d = beginDrag(r, state(), sc, handles(arrange(r, state(), sc)).find((h) => h.kind === "divider")!)!;
    expect(d.heights).toEqual([500, 500]);
    const l = dragTo(d, 100);
    expect(l.columns[0]!.heights).toEqual([0.6, 0.4]);
    expect(dragWrite(d, l.columns)).toEqual({ kind: "heights", column: "c1", heights: [0.6, 0.4] });
  });

  test("neither tile below 12 rows", () => {
    const d = beginDrag(r, state(), sc, { kind: "divider", column: "c1", j: 0, x: 0, width: T, y: 500 })!;
    expect(dragTo(d, 5000).columns[0]!.heights[1]! * 1000).toBeCloseTo(minH);
    expect(dragTo(d, -5000).columns[0]!.heights[0]! * 1000).toBeCloseTo(minH);
  });

  test("a click writes nothing", () => {
    const d = beginDrag(r, state(), sc, { kind: "divider", column: "c1", j: 0, x: 0, width: T, y: 500 })!;
    expect(dragWrite(d, dragTo(d, 0).columns)).toBeNull();
  });
});
