// The column inspector's content (predictable layout, ticket 06): what the popover says about a
// column and its tiles, worked out from the row, this client's state and the screen.
import { describe, expect, test } from "vitest";
import { emptyState, type ClientState, type Column, type LayoutTile, type Row, type Screen } from "../src/layout/columns";
import { inspect, ordinal, type TileFacts } from "../src/layout/inspect";
import { FLOOR, GAP_PX, SPINE_PX, TERMINAL_CHROME, VIEWER_CHROME } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const T = 60 * cell.width + TERMINAL_CHROME.x;
const V = 640 + VIEWER_CHROME.x;
const agent = (id: string, pinned = false): LayoutTile => ({ id, type: "agent", pinned });
const shell = (id: string, pinned = false): LayoutTile => ({ id, type: "shell", pinned });
const viewer = (id: string): LayoutTile => ({ id, type: "viewer", pinned: false });
const col = (id: string, tiles: string[], extra: Partial<Column> = {}): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null, ...extra });
const state = (s: Partial<ClientState> = {}): ClientState => ({ ...emptyState(), ...s });
const screen = (width: number, height = 800): Screen => ({ width, height, cell, floors: FLOOR });
const facts = (extra: Record<string, Partial<TileFacts>> = {}) => (id: string): TileFacts => ({ address: `box/t-${id}`, parent: null, parentName: null, ...extra[id] });

/** Four shell columns ca..cd, focus on a. */
const four = (): Row => ({ tiles: ["a", "b", "c", "d"].map((id) => shell(id)), columns: ["a", "b", "c", "d"].map((id) => col("c" + id, [id])) });
const wide = screen(4 * T + 3 * GAP_PX);

describe("the column", () => {
  test("id, position, state and pinned", () => {
    const r = four();
    const i = inspect(r, state({ focus: "a" }), wide, "cb", facts())!;
    expect(i).toMatchObject({ id: "cb", position: "2 of 4", state: "shown", pinned: "no" });
    const pinned: Row = { ...r, tiles: r.tiles.map((t) => (t.id === "c" ? { ...t, pinned: true } : t)) };
    expect(inspect(pinned, state({ focus: "a" }), wide, "cc", facts())!.pinned).toBe("yes: auto-folds last");
    expect(inspect(r, state({ focus: "a", folded: ["cb"] }), wide, "cb", facts())!.state).toBe("folded");
    expect(inspect(r, state({ focus: "a", autoFolded: ["cd"] }), wide, "cd", facts())!.state).toBe("auto-folded");
  });

  test("a column that isn't in the row has nothing to inspect", () => {
    expect(inspect(four(), state(), wide, "nope", facts())).toBeNull();
  });

  test("width now: cells and px for a terminal column, px for a viewer-only one, spine for a spine", () => {
    const r: Row = { tiles: [shell("a"), viewer("v")], columns: [col("ca", ["a"]), col("cv", ["v"])] };
    const s = screen(T + V + GAP_PX);
    expect(inspect(r, state({ focus: "a" }), s, "ca", facts())!.width).toBe(`60 cols (${T} px)`);
    expect(inspect(r, state({ focus: "a" }), s, "cv", facts())!.width).toBe(`${V} px`);
    expect(inspect(r, state({ focus: "a", folded: ["cv"] }), s, "cv", facts())!.width).toBe(`spine (${SPINE_PX} px)`);
  });

  test("minimum and maximum, each with where it comes from", () => {
    const plain = inspect(four(), state({ focus: "a" }), wide, "ca", facts())!;
    expect(plain.unit).toBe("cols");
    expect(plain.min).toEqual({ value: "60 cols", amount: 60, source: "type floor", set: false });
    expect(plain.max).toEqual({ value: "none", amount: null, source: "none", set: false });
    const r: Row = { tiles: [shell("a"), viewer("v")], columns: [col("ca", ["a"], { min: { value: 100, unit: "cells" }, max: { value: 120, unit: "cells" } }), col("cv", ["v"], { max: { value: 900, unit: "px" } })] };
    const s = screen(2000);
    const a = inspect(r, state({ focus: "a" }), s, "ca", facts())!;
    expect(a.min).toEqual({ value: "100 cols", amount: 100, source: "set", set: true });
    expect(a.max).toEqual({ value: "120 cols", amount: 120, source: "set", set: true });
    const v = inspect(r, state({ focus: "a" }), s, "cv", facts())!;
    expect(v.unit).toBe("px");
    expect(v.min).toEqual({ value: "640 px", amount: 640, source: "type floor", set: false });
    expect(v.max).toEqual({ value: "900 px", amount: 900, source: "set", set: true });
  });

  test("a minimum set below the floor (a column that gained a bigger floor) reads as the floor, still set (its ↺ clears it)", () => {
    const r: Row = { tiles: [shell("a")], columns: [col("ca", ["a"], { min: { value: 50, unit: "cells" } })] };
    expect(inspect(r, state({ focus: "a" }), wide, "ca", facts())!.min).toEqual({ value: "60 cols", amount: 60, source: "type floor", set: true });
  });

  test("the floors are this client's: other floors show as the type floor, and a minimum below them comes back when they are lowered", () => {
    const floors = { terminal: 100, viewer: 1000 };
    const big = { width: 4000, height: 800, cell, floors };
    const r: Row = { tiles: [shell("a"), viewer("v")], columns: [col("ca", ["a"], { min: { value: 70, unit: "cells" } }), col("cv", ["v"])] };
    const a = inspect(r, state({ focus: "a" }), big, "ca", facts())!;
    expect(a.min).toEqual({ value: "100 cols", amount: 100, source: "type floor", set: true });
    expect(inspect(r, state({ focus: "a" }), big, "cv", facts())!.min).toEqual({ value: "1000 px", amount: 1000, source: "type floor", set: false });
    const low = { ...big, floors: { terminal: 50, viewer: 400 } };
    expect(inspect(r, state({ focus: "a" }), low, "ca", facts())!.min).toEqual({ value: "70 cols", amount: 70, source: "set", set: true });
    expect(inspect(r, state({ focus: "a" }), low, "cv", facts())!.min).toEqual({ value: "400 px", amount: 400, source: "type floor", set: false });
  });

  test("its place in the auto-fold order: folds Nth, never while focused, already a spine", () => {
    const r = four();
    const s = state({ focus: "a" });
    expect(inspect(r, s, wide, "cd", facts())!.folds).toBe("folds 1st if the window shrinks");
    expect(inspect(r, s, wide, "cc", facts())!.folds).toBe("folds 2nd if the window shrinks");
    expect(inspect(r, s, wide, "cb", facts())!.folds).toBe("folds 3rd if the window shrinks");
    expect(inspect(r, s, wide, "ca", facts())!.folds).toBe("never auto-folds while focused");
    expect(inspect(r, state({ focus: "a", folded: ["cc"] }), wide, "cc", facts())!.folds).toBe("already a spine");
    // Focus moves: the order follows it.
    expect(inspect(r, state({ focus: "d" }), wide, "ca", facts())!.folds).toBe("folds 1st if the window shrinks");
  });
});

describe("its tiles", () => {
  test("address, type, size now, height share, pinned, who started it", () => {
    const r: Row = { tiles: [agent("a", true), shell("b")], columns: [col("ca", ["a", "b"], { heights: [0.75, 0.25] })] };
    const s = screen(T, 404);
    const i = inspect(r, state({ focus: "a" }), s, "ca", facts({ b: { parent: "a", parentName: "agent" } }))!;
    // Heights: 404 - one gap = 400, shared 300/100.
    const rows = (h: number) => Math.floor((h - TERMINAL_CHROME.y) / cell.height);
    expect(i.tiles).toEqual([
      { id: "a", address: "box/t-a", type: "agent", size: `60 cols × ${rows(300)} rows`, share: "75%", pinned: "yes", startedBy: "a Shoji client" },
      { id: "b", address: "box/t-b", type: "shell", size: `60 cols × ${rows(100)} rows`, share: "25%", pinned: "no", startedBy: "agent (tile a)" },
    ]);
  });

  test("who started it, as far as the doc knows: a tile in this space, one elsewhere, or none", () => {
    const r: Row = { tiles: [shell("a"), shell("b")], columns: [col("ca", ["a", "b"])] };
    const i = inspect(r, state({ focus: "a" }), screen(T), "ca", facts({ a: { parent: "x" }, b: { parent: "a", parentName: "shell t-a" } }))!;
    expect(i.tiles.map((t) => t.startedBy)).toEqual(["tile x, in another space", "shell t-a (tile a)"]);
  });

  test("a viewer's size is in px and it has no terminal; a folded tile has no size", () => {
    const r: Row = { tiles: [viewer("v")], columns: [col("cv", ["v"])] };
    const i = inspect(r, state({ focus: "v" }), screen(V, 500), "cv", facts({ v: { address: null } }))!;
    expect(i.tiles[0]).toMatchObject({ address: "none (a viewer has no terminal)", type: "viewer", size: `640 × ${500 - VIEWER_CHROME.y} px`, share: "100%" });
    expect(inspect(r, state({ folded: ["cv"] }), screen(V, 500), "cv", facts())!.tiles[0]!.size).toBe("folded");
  });
});

test("ordinals", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st"]);
});
