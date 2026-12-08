// Where a dragged tile or column lands (ticket 05): the drop zones of `layout/drop.ts`, over an
// arrangement from the engine.
import { describe, expect, test } from "vitest";
import { arrange, emptyState, type ClientState, type Column, type LayoutTile, type Row, type Screen } from "../src/layout/columns";
import { columnTarget, tileTarget } from "../src/layout/drop";
import { FLOOR, GAP_PX, TERMINAL_CHROME } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const T = 60 * cell.width + TERMINAL_CHROME.x; // 500
const shell = (id: string): LayoutTile => ({ id, type: "shell", pinned: false });
const col = (id: string, tiles: string[]): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null });
// Three columns, each exactly T wide: A (a, b stacked), B (c), C (d, e, f stacked).
const r: Row = {
  tiles: ["a", "b", "c", "d", "e", "f", "g"].map(shell),
  columns: [col("A", ["a", "b"]), col("B", ["c"]), col("C", ["d", "e", "f"]), col("G", ["g"])],
};
const H = 900;
const scr: Screen = { width: 4 * T + 3 * GAP_PX, height: H, cell, floors: FLOOR };
const at = (s: ClientState = emptyState()) => ({ row: r, g: arrange(r, s, scr), size: { width: scr.width, height: H } });
const x0 = (i: number) => i * (T + GAP_PX);
/** A point in column i at fraction fx of its width, and at fraction fy of its tile j's height. */
const pt = (i: number, fx: number, j: number, fy: number) => {
  const c = at().g.columns[i]!;
  const t = c.tiles[j]!;
  return { x: c.x + c.width * fx, y: t.y + t.height * fy };
};
const tile = (p: { x: number; y: number }, id: string, s?: ClientState) => {
  const { row, g, size } = at(s);
  return tileTarget(row, g, size, p, id);
};

describe("tileTarget", () => {
  test("the left or right third of another tile: a new column on that side", () => {
    expect(tile(pt(1, 0.1, 0, 0.5), "a")).toMatchObject({ drop: { kind: "column", index: 1 }, refused: false, wire: { x: x0(1), y: 0, height: H } });
    expect(tile(pt(1, 0.9, 0, 0.5), "a")).toMatchObject({ drop: { kind: "column", index: 2 }, refused: false });
    expect(tile(pt(1, 0.9, 0, 0.5), "a")!.wire.x).toBeCloseTo(x0(1) + (T * 2) / 3);
    expect(tile(pt(1, 0.9, 0, 0.5), "a")!.wire.width).toBeCloseTo(T / 3);
  });

  test("the top or bottom third: stacked above or below; the wireframe is that half of the tile", () => {
    const top = tile(pt(1, 0.5, 0, 0.1), "a")!;
    expect(top).toMatchObject({ drop: { kind: "stack", column: "B", index: 0 }, refused: false, wire: { x: x0(1), y: 0, width: T, height: H / 2 } });
    expect(tile(pt(1, 0.5, 0, 0.9), "a")).toMatchObject({ drop: { kind: "stack", column: "B", index: 1 }, wire: { y: H / 2 } });
    // Below the second of a stack of two.
    expect(tile(pt(0, 0.5, 1, 0.9), "c")).toMatchObject({ drop: { kind: "stack", column: "A", index: 2 } });
  });

  test("the centre: the two tiles swap", () => {
    const t = at().g.columns[1]!.tiles[0]!;
    expect(tile(pt(1, 0.5, 0, 0.5), "a")).toMatchObject({ drop: { kind: "swap", tile: "c" }, wire: { x: x0(1), y: t.y, width: T, height: t.height } });
  });

  test("a column of 3 refuses a stack, in red; its sides and centre don't", () => {
    expect(tile(pt(2, 0.5, 0, 0.1), "a")).toMatchObject({ drop: null, refused: true });
    expect(tile(pt(2, 0.5, 2, 0.9), "c")).toMatchObject({ drop: null, refused: true });
    expect(tile(pt(2, 0.5, 1, 0.5), "a")).toMatchObject({ drop: { kind: "swap", tile: "e" } });
    expect(tile(pt(2, 0.1, 1, 0.5), "a")).toMatchObject({ drop: { kind: "column", index: 2 } });
  });

  test("a tile of the column of 3 moves within it", () => {
    expect(tile(pt(2, 0.5, 2, 0.9), "d")).toMatchObject({ drop: { kind: "stack", column: "C", index: 3 }, refused: false });
  });

  test("the gap between columns: a new column there; the ends of the row too", () => {
    const gap = x0(2) - GAP_PX / 2;
    expect(tile({ x: gap, y: 100 }, "a")).toMatchObject({ drop: { kind: "column", index: 2 }, wire: { y: 0, height: H } });
    expect(tile({ x: gap + 6, y: 100 }, "a")).toMatchObject({ drop: { kind: "column", index: 2 } });
    expect(tile({ x: 2, y: 100 }, "c")).toMatchObject({ drop: { kind: "column", index: 0 } });
    expect(tile({ x: scr.width - 1, y: 100 }, "c")).toMatchObject({ drop: { kind: "column", index: 4 } });
    // The wireframe stays inside the main area.
    expect(tile({ x: scr.width - 1, y: 100 }, "c")!.wire.x + tile({ x: scr.width - 1, y: 100 }, "c")!.wire.width).toBeLessThanOrEqual(scr.width);
  });

  test("a spine refuses, in red; the gap beside it doesn't", () => {
    const s = { ...emptyState(), folded: ["B"] };
    const sp = at(s).g.columns[1]!;
    expect(sp.spine).toBe(true);
    expect(tile({ x: sp.x + sp.width / 2, y: 300 }, "a", s)).toMatchObject({ drop: null, refused: true, wire: { x: sp.x, y: 0, width: sp.width, height: H } });
    expect(tile({ x: sp.x + sp.width + GAP_PX / 2, y: 300 }, "a", s)).toMatchObject({ drop: { kind: "column", index: 2 } });
  });

  test("pulling a tile out of its own stack: the sides of its own tile", () => {
    expect(tile(pt(0, 0.1, 1, 0.5), "b")).toMatchObject({ drop: { kind: "column", index: 0 } });
    expect(tile(pt(0, 0.9, 1, 0.5), "b")).toMatchObject({ drop: { kind: "column", index: 1 } });
    // Its own tile's top, bottom or centre changes nothing.
    expect(tile(pt(0, 0.5, 1, 0.1), "b")).toBeNull();
    expect(tile(pt(0, 0.5, 1, 0.5), "b")).toBeNull();
  });

  test("drops that change nothing show nothing: a lone tile beside its own column, a stack move to where it is", () => {
    expect(tile(pt(1, 0.1, 0, 0.5), "c")).toBeNull();
    expect(tile(pt(1, 0.9, 0, 0.5), "c")).toBeNull();
    expect(tile({ x: x0(1) - GAP_PX / 2, y: 100 }, "c")).toBeNull();
    expect(tile({ x: x0(2) - GAP_PX / 2, y: 100 }, "c")).toBeNull();
    // The column left of it, right third: the gap c is already in.
    expect(tile(pt(0, 0.9, 0, 0.5), "c")).toBeNull();
    // a is on top of b: dropped on b's top half, it stays where it is.
    expect(tile(pt(0, 0.5, 1, 0.1), "a")).toBeNull();
    expect(tile(pt(0, 0.5, 1, 0.9), "a")).toMatchObject({ drop: { kind: "stack", column: "A", index: 2 } });
  });

  test("outside the row, or an unknown tile: nothing", () => {
    expect(tile({ x: -50, y: 100 }, "a")).toBeNull();
    expect(tile(pt(1, 0.5, 0, 0.5), "zz")).toBeNull();
  });
});

describe("columnTarget", () => {
  const target = (x: number, id: string, s?: ClientState) => {
    const { row, g, size } = at(s);
    return columnTarget(row, g, size, { x, y: 10 }, id);
  };
  test("the gap nearest the pointer, between two columns or at an end", () => {
    expect(target(x0(2) + 10, "A")).toMatchObject({ index: 2, wire: { y: 0, height: H } });
    expect(target(x0(3) - 10, "A")).toMatchObject({ index: 3 });
    expect(target(scr.width - 5, "A")).toMatchObject({ index: 4 });
    expect(target(5, "G")).toMatchObject({ index: 0, wire: { x: 0 } });
  });

  test("its own place, either side: nothing", () => {
    expect(target(x0(1) + 10, "B")).toBeNull();
    expect(target(x0(2) - 10, "B")).toBeNull();
  });

  test("a spine moves the same way", () => {
    const s = { ...emptyState(), folded: ["B"] };
    expect(target(scr.width - 5, "B", s)).toMatchObject({ index: 4 });
  });
});
