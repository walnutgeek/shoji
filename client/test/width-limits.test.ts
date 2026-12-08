// Typing a column's minimum or maximum in the inspector (ticket 19, `layout/width-limits.ts`): the
// rules a typed limit follows, and the one doc write it ends in (the same as a drag's).
import { describe, expect, test } from "vitest";
import { arrange, emptyState, fits, type ClientState, type Column, type LayoutTile, type Row, type Screen } from "../src/layout/columns";
import { floorValue, limitProblem, setLimit } from "../src/layout/width-limits";
import { FLOOR, GAP_PX, TERMINAL_CHROME } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const shell = (id: string): LayoutTile => ({ id, type: "shell", pinned: false });
const viewer = (id: string): LayoutTile => ({ id, type: "viewer", pinned: false });
const T = 60 * cell.width + TERMINAL_CHROME.x;
const cells = (value: number) => ({ value, unit: "cells" as const });
const col = (id: string, tiles: string[], extra: Partial<Column> = {}): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null, ...extra });
const state = (s: Partial<ClientState> = {}): ClientState => ({ ...emptyState(), ...s });
const screen = (width: number, floors = FLOOR): Screen => ({ width, height: 800, cell, floors });
/** Three terminal columns at their floor side by side, plus `extra` px. */
const three = (extra: number) => screen(3 * T + 2 * GAP_PX + extra);

const row = (c1: Partial<Column> = {}): Row => ({ tiles: ["a", "b", "c"].map(shell), columns: [col("c1", ["a"], c1), col("c2", ["b"]), col("c3", ["c"])] });
const ok = (out: ReturnType<typeof setLimit>) => {
  if ("problem" in out) throw new Error(out.problem);
  return out;
};

describe("the floor, in the column's unit", () => {
  test("columns of cells with a terminal, px with only viewers; this client's", () => {
    const r: Row = { tiles: [shell("a"), viewer("v")], columns: [col("c1", ["a"]), col("cv", ["v"])] };
    expect(floorValue(r, r.columns[0]!, three(0))).toEqual({ value: 60, unit: "cols" });
    expect(floorValue(r, r.columns[1]!, three(0))).toEqual({ value: 640, unit: "px" });
    expect(floorValue(r, r.columns[0]!, screen(2000, { terminal: 80, viewer: 640 }))).toEqual({ value: 80, unit: "cols" });
  });
});

describe("a typed minimum", () => {
  test("above the floor is set, and the column widens into the room there is", () => {
    const sc = three(300);
    const out = ok(setLimit(row(), state({ focus: "b" }), sc, "c1", "min", 80));
    expect(out.layout.columns[0]).toMatchObject({ min: cells(80), max: null });
    expect(out.write).toEqual({ kind: "widths", column: "c1", min: 80, max: null });
    expect(out.layout.state.autoFolded).toEqual([]);
    expect(arrange({ ...row(), columns: out.layout.columns }, out.layout.state, sc).columns[0]!.width).toBeGreaterThanOrEqual(80 * cell.width + TERMINAL_CHROME.x);
  });

  test("that doesn't fit is allowed: other columns auto-fold to make room, never the column itself", () => {
    const sc = three(100);
    // c1 is the farthest from the focus, so it would fold first; it is the one being set, so the others go.
    const out = ok(setLimit(row(), state({ focus: "c" }), sc, "c1", "min", 150));
    expect(out.layout.columns[0]!.min).toEqual(cells(150));
    expect(out.layout.state.autoFolded).not.toContain("c1");
    expect(out.layout.state.autoFolded.length).toBeGreaterThan(0);
    expect(fits({ ...row(), columns: out.layout.columns }, out.layout.state, sc)).toBe(true);
  });

  test("that doesn't fit keeps the focus where it was while its column stays shown", () => {
    const sc = three(100);
    const out = ok(setLimit(row(), state({ focus: "b" }), sc, "c1", "min", 120));
    expect(out.layout.state.autoFolded).toEqual(["c3"]);
    expect(out.layout.state.focus).toBe("b");
  });

  test("below this client's floor is refused, in the column's unit", () => {
    expect(setLimit(row(), state(), three(300), "c1", "min", 59)).toEqual({ problem: "the floor here is 60 cols" });
    expect(limitProblem(row(), three(300), "c1", "min", 59)).toBe("the floor here is 60 cols");
    expect(limitProblem(row(), three(300), "c1", "min", 61)).toBeNull();
    const r: Row = { tiles: [viewer("v")], columns: [col("cv", ["v"])] };
    expect(limitProblem(r, three(300), "cv", "min", 600)).toBe("the floor here is 640 px");
  });

  test("equal to the floor clears the minimum", () => {
    const out = ok(setLimit(row({ min: cells(90) }), state(), three(300), "c1", "min", 60));
    expect(out.layout.columns[0]!.min).toBeNull();
    expect(out.write).toEqual({ kind: "widths", column: "c1", min: null, max: null });
  });

  test("above the maximum raises the maximum to match", () => {
    const out = ok(setLimit(row({ max: cells(80) }), state(), three(300), "c1", "min", 90));
    expect(out.layout.columns[0]).toMatchObject({ min: cells(90), max: cells(90) });
    expect(out.write).toEqual({ kind: "widths", column: "c1", min: 90, max: 90 });
  });

  test("none clears only the minimum (its ↺)", () => {
    const out = ok(setLimit(row({ min: cells(90), max: cells(120) }), state(), three(300), "c1", "min", null));
    expect(out.layout.columns[0]).toMatchObject({ min: null, max: cells(120) });
    expect(out.write).toEqual({ kind: "widths", column: "c1", min: null, max: 120 });
  });
});

describe("a typed maximum", () => {
  test("is set, and empty (none) clears it, keeping the minimum", () => {
    const set = ok(setLimit(row({ min: cells(70) }), state(), three(300), "c1", "max", 100));
    expect(set.layout.columns[0]).toMatchObject({ min: cells(70), max: cells(100) });
    expect(set.write).toEqual({ kind: "widths", column: "c1", min: 70, max: 100 });
    const none = ok(setLimit(row({ min: cells(70), max: cells(100) }), state(), three(300), "c1", "max", null));
    expect(none.layout.columns[0]).toMatchObject({ min: cells(70), max: null });
    expect(none.write).toEqual({ kind: "widths", column: "c1", min: 70, max: null });
  });

  test("below the minimum lowers the minimum to match", () => {
    const out = ok(setLimit(row({ min: cells(100) }), state(), three(300), "c1", "max", 80));
    expect(out.layout.columns[0]).toMatchObject({ min: cells(80), max: cells(80) });
  });

  test("at the floor, below a minimum: the minimum is lowered to the floor, which clears it", () => {
    const out = ok(setLimit(row({ min: cells(100) }), state(), three(300), "c1", "max", 60));
    expect(out.layout.columns[0]).toMatchObject({ min: null, max: cells(60) });
  });

  test("below this client's floor is refused the same way", () => {
    expect(setLimit(row(), state(), three(300), "c1", "max", 50)).toEqual({ problem: "the floor here is 60 cols" });
    expect(limitProblem(row(), three(300), "c1", "max", null)).toBeNull();
  });

  test("the same as it was writes nothing", () => {
    expect(ok(setLimit(row({ max: cells(100) }), state(), three(300), "c1", "max", 100)).write).toBeNull();
    expect(ok(setLimit(row(), state(), three(300), "c1", "min", 60)).write).toBeNull();
  });
});

test("a column that is gone: nothing to set", () => {
  expect(setLimit(row(), state(), three(300), "nope", "min", 80)).toEqual({ problem: "the column is gone" });
});
