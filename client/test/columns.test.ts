// The column layout engine (predictable layout, spec.md): every rule of the spec on the pure
// engine. Window widths are built from the columns' floors, so each case says exactly what fits.
import { describe, expect, test } from "vitest";
import {
  arrange,
  foldRank,
  parse,
  dragDivider,
  dragEdge,
  resetWidths,
  arrive,
  review,
  close,
  emptyState,
  fold,
  focus,
  initial,
  moveFocus,
  unfoldLast,
  fits,
  floorPx,
  foldOrder,
  need,
  settle,
  type ClientState,
  type Column,
  type LayoutTile,
  type Row,
  type Screen,
} from "../src/layout/columns";
import { FLOOR, GAP_PX, MIN_ROWS, SPINE_PX, TERMINAL_CHROME, VIEWER_CHROME } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const agent = (id: string, pinned = false): LayoutTile => ({ id, type: "agent", pinned });
const shell = (id: string, pinned = false): LayoutTile => ({ id, type: "shell", pinned });
const viewer = (id: string, pinned = false): LayoutTile => ({ id, type: "viewer", pinned });
/** A terminal column's floor (60 cols) and a viewer column's (640 px), in px with chrome. */
const T = 60 * cell.width + TERMINAL_CHROME.x;
const V = 640 + VIEWER_CHROME.x;
/** The cell and the default floors, as `floorPx` and `need` take them. */
const m = { cell, floors: FLOOR };

const col = (id: string, tiles: string[], extra: Partial<Column> = {}): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null, ...extra });
/** A row of one-tile columns `c<tile>`, e.g. row([shell("a"), shell("b")]) has columns ca, cb. */
function row(tiles: LayoutTile[], columns?: Column[]): Row {
  return { tiles, columns: columns ?? tiles.map((t) => col("c" + t.id, [t.id])) };
}
/** A screen exactly as wide as these px widths side by side with gaps, plus `extra`. */
function screen(widths: number[], extra = 0): Screen {
  return { width: widths.reduce((a, b) => a + b, 0) + GAP_PX * Math.max(0, widths.length - 1) + extra, height: 800, cell, floors: FLOOR };
}
/** A screen exactly wide enough for `shown` terminal columns at their floor and `spines` spines. */
function room(shown: number, spines = 0, extra = 0): Screen {
  return screen([...Array(shown).fill(T), ...Array(spines).fill(SPINE_PX)], extra);
}
const state = (s: Partial<ClientState> = {}): ClientState => ({ ...emptyState(), ...s });
/** Five shell columns a..e, focus on a. */
const five = () => row(["a", "b", "c", "d", "e"].map((id) => shell(id)));

describe("when the row fits", () => {
  test("a column's floor is its largest tile floor: terminal 60 cols, viewer 640 px, plus chrome", () => {
    const r = row([shell("a"), viewer("v"), agent("g")], [col("c1", ["a", "v"]), col("c2", ["v"]), col("c3", ["g"])]);
    expect(floorPx(r, r.columns[0]!, m)).toBe(Math.max(T, V));
    expect(floorPx(r, r.columns[1]!, m)).toBe(V);
    expect(floorPx(r, r.columns[2]!, m)).toBe(T);
  });

  test("the row needs every shown column at its minimum, 24 px per spine, and 4 px gaps", () => {
    const r = five();
    expect(need(r, state(), m)).toBe(5 * T + 4 * GAP_PX);
    expect(need(r, state({ folded: ["cb"], autoFolded: ["cc"] }), m)).toBe(3 * T + 2 * SPINE_PX + 4 * GAP_PX);
    expect(fits(r, state(), screen([T, T, T, T, T]))).toBe(true);
    expect(fits(r, state(), screen([T, T, T, T, T], -1))).toBe(false);
  });

  test("a minimum set by drag counts when larger than the floor", () => {
    const r = row([shell("a"), shell("b")], [col("ca", ["a"], { min: { value: 100, unit: "cells" } }), col("cb", ["b"], { min: { value: 50, unit: "cells" } })]);
    expect(need(r, state(), m)).toBe(100 * cell.width + TERMINAL_CHROME.x + T + GAP_PX);
  });
});

describe("floors are per client", () => {
  /** A terminal column's floor in px at `cols` columns of cells. */
  const at = (cols: number) => cols * cell.width + TERMINAL_CHROME.x;
  const floors = (terminal: number, viewer = 640) => ({ terminal, viewer });

  test("the defaults: terminal 60 columns, viewer 640 px", () => {
    expect(FLOOR).toEqual({ terminal: 60, viewer: 640 });
  });

  test("a column's floor follows the floors it is given", () => {
    const r = row([shell("a"), viewer("v")], [col("ca", ["a"]), col("cv", ["v"]), col("cb", ["a", "v"])]);
    const f = { cell, floors: { terminal: 100, viewer: 1000 } };
    expect(floorPx(r, r.columns[0]!, f)).toBe(at(100));
    expect(floorPx(r, r.columns[1]!, f)).toBe(1000 + VIEWER_CHROME.x);
    expect(floorPx(r, r.columns[2]!, f)).toBe(Math.max(at(100), 1000 + VIEWER_CHROME.x));
  });

  test("raising the floor auto-folds what no longer fits; lowering it brings it back", () => {
    const r = five();
    const sc = { ...room(5), floors: floors(60) };
    const s = settle(r, state({ focus: "a" }), sc);
    expect(s.autoFolded).toEqual([]);
    const raised = settle(r, s, { ...sc, floors: floors(100) });
    expect(raised.autoFolded.length).toBeGreaterThan(0);
    expect(fits(r, raised, { ...sc, floors: floors(100) })).toBe(true);
    expect(settle(r, raised, sc).autoFolded).toEqual([]);
  });

  test("a stored minimum below the floor reads as the floor, and counts again when the floor is lowered", () => {
    const r = row([shell("a"), shell("b")], [col("ca", ["a"], { min: { value: 70, unit: "cells" } }), col("cb", ["b"])]);
    expect(need(r, state(), { cell, floors: floors(80) })).toBe(2 * at(80) + GAP_PX);
    expect(need(r, state(), { cell, floors: floors(50) })).toBe(at(70) + at(50) + GAP_PX);
    // The doc's minimum is untouched either way.
    expect(r.columns[0]!.min).toEqual({ value: 70, unit: "cells" });
  });

  test("arrange keeps every column at least at the floors it is given", () => {
    const r = row([shell("a"), shell("b")], [col("ca", ["a"], { max: { value: 70, unit: "cells" } }), col("cb", ["b"])]);
    const sc: Screen = { width: 3000, height: 800, cell, floors: floors(90) };
    // A maximum below the floor reads as the floor.
    expect(arrange(r, state(), sc).columns[0]!.width).toBe(at(90));
    expect(arrange(r, state(), { ...sc, floors: floors(50) }).columns[0]!.width).toBe(at(70));
  });

  test("a narrower drag stops at the floors it is given", () => {
    const r = row([shell("a"), shell("b")]);
    const sc: Screen = { width: 3000, height: 800, cell, floors: floors(90) };
    const l = dragEdge(r, state(), sc, "ca", { from: 1500, to: 10, startMin: null, startMax: null });
    expect(l.columns[0]!.max).toEqual({ value: 90, unit: "cells" });
  });
});

describe("the rule: auto-fold", () => {
  test("the order: farthest from the focused column first, rightmost on a tie, never the focused one", () => {
    const r = five();
    expect(foldOrder(r, state({ focus: "a" }))).toEqual(["ce", "cd", "cc", "cb"]);
    expect(foldOrder(r, state({ focus: "c" }))).toEqual(["ce", "ca", "cd", "cb"]);
  });

  test("unpinned columns go first, then pinned ones; a column is pinned if any tile is", () => {
    const r = row([shell("a"), shell("b", true), shell("c"), shell("d")], [col("ca", ["a"]), col("cb", ["b"]), col("cc", ["c"]), col("cd", ["d"])]);
    expect(foldOrder(r, state({ focus: "d" }))).toEqual(["ca", "cc", "cb"]);
  });

  test("distance counts spines; spines aren't in the order", () => {
    const r = five();
    expect(foldOrder(r, state({ focus: "a", folded: ["cd"] }))).toEqual(["ce", "cc", "cb"]);
  });

  test("a shrink folds the farthest until it fits; nothing comes back to fill leftover room", () => {
    const r = five();
    const s = settle(r, state({ focus: "a" }), room(3, 2, 30));
    expect(s.autoFolded).toEqual(["ce", "cd"]);
    expect(fits(r, s, room(3, 2, 30))).toBe(true);
  });

  test("no column is skipped: a wide far column folds even when a narrow nearer one would do", () => {
    const r = row([shell("a"), shell("b"), viewer("v")], [col("ca", ["a"]), col("cb", ["b"]), col("cv", ["v"], { min: { value: 1000, unit: "px" } })]);
    // The row is 1 px short: folding cb would be enough, but cv is farther.
    const sc = screen([T, T, 1000 + VIEWER_CHROME.x], -1);
    expect(settle(r, state({ focus: "a" }), sc).autoFolded).toEqual(["cv"]);
  });

  test("growing brings auto-folded columns back, last folded first, stopping at the first that doesn't fit", () => {
    const r = five();
    const s1 = settle(r, state({ focus: "a" }), screen([T]));
    expect(s1.autoFolded).toEqual(["ce", "cd", "cc", "cb"]);
    const s2 = settle(r, s1, room(3, 2));
    expect(s2.autoFolded).toEqual(["ce", "cd"]);
  });

  test("a shrink then a grow returns the same layout", () => {
    const r = five();
    const s0 = settle(r, state({ focus: "c" }), screen([T, T, T, T, T]));
    expect(s0.autoFolded).toEqual([]);
    let s = s0;
    for (const w of [4, 3, 2, 1, 2, 3, 4, 5]) s = settle(r, s, room(w, 5 - w));
    expect(s).toEqual(s0);
  });

  test("a fold of yours survives a grow", () => {
    const r = five();
    let s = settle(r, state({ focus: "a", folded: ["cb"] }), screen([T, T]));
    expect(s.folded).toEqual(["cb"]);
    expect(s.autoFolded.length).toBeGreaterThan(0);
    s = settle(r, s, screen([T, T, T, T, T], 1000));
    expect(s.folded).toEqual(["cb"]);
    expect(s.autoFolded).toEqual([]);
  });

  test("pinned folds last, but it does fold", () => {
    const r = row([shell("a", true), shell("b"), shell("c"), shell("d")]);
    const s = settle(r, state({ focus: "d" }), room(2, 2));
    expect(s.autoFolded).toEqual(["cb", "cc"]);
    const s2 = settle(r, s, room(1, 3));
    expect(s2.autoFolded).toEqual(["cb", "cc", "ca"]);
  });

  test("overflow: with only the focused column and spines left, nothing more folds", () => {
    const r = five();
    const s = settle(r, state({ focus: "c" }), screen([100]));
    expect(s.autoFolded).toHaveLength(4);
    expect(s.autoFolded).not.toContain("cc");
  });
});

describe("widths", () => {
  const widths = (r: Row, s: ClientState, sc: Screen) => arrange(r, s, sc).columns.map((c) => c.width);

  test("spare room: an equal share each; columns and spines in place with gaps, covering the width", () => {
    const r = row([shell("a"), shell("b"), shell("c")]);
    const sc = screen([1000, 1000, SPINE_PX]);
    const a = arrange(r, state({ folded: ["cc"] }), sc);
    expect(a.overflow).toBe(false);
    expect(a.columns.map((c) => [c.id, c.spine, c.x, c.width])).toEqual([
      ["ca", false, 0, 1000],
      ["cb", false, 1000 + GAP_PX, 1000],
      ["cc", true, 2000 + 2 * GAP_PX, SPINE_PX],
    ]);
  });

  test("a column clamped at its maximum leaves the rest to the others", () => {
    const r = row([shell("a"), shell("b"), shell("c")], [col("ca", ["a"], { max: { value: 100, unit: "cells" } }), col("cb", ["b"]), col("cc", ["c"])]);
    const max = 100 * cell.width + TERMINAL_CHROME.x;
    expect(widths(r, state(), screen([max, 1500, 1500]))).toEqual([max, 1500, 1500]);
  });

  test("a column clamped at its minimum takes it, the rest share what is left", () => {
    const min = 200 * cell.width + TERMINAL_CHROME.x;
    const r = row([shell("a"), shell("b"), shell("c")], [col("ca", ["a"], { min: { value: 200, unit: "cells" } }), col("cb", ["b"]), col("cc", ["c"])]);
    expect(widths(r, state(), screen([min, 800, 800]))).toEqual([min, 800, 800]);
  });

  test("every column at its maximum: the rest is shared equally past the maximums", () => {
    const r = row([shell("a"), viewer("v")], [col("ca", ["a"], { max: { value: 100, unit: "cells" } }), col("cv", ["v"], { max: { value: 700, unit: "px" } })]);
    const ma = 100 * cell.width + TERMINAL_CHROME.x;
    const mv = 700 + VIEWER_CHROME.x;
    expect(widths(r, state(), screen([ma + 50, mv + 50]))).toEqual([ma + 50, mv + 50]);
  });

  test("short of room, columns above their minimum give up width equally", () => {
    const r = row([shell("a"), shell("b")]);
    expect(widths(r, state(), screen([T + 10, T + 10]))).toEqual([T + 10, T + 10]);
  });

  test("overflow: the shown columns are squeezed in proportion to their minimums, no scroll", () => {
    const r = row([shell("a")]);
    const a = arrange(r, state({ focus: "a" }), screen([T / 2]));
    expect(a.overflow).toBe(true);
    expect(a.columns[0]!.width).toBe(T / 2);
  });

  test("whole px that cover the main area exactly", () => {
    const r = row([shell("a"), shell("b"), shell("c")]);
    const sc = screen([700, 700, 700], 2);
    const ws = widths(r, state(), sc);
    expect(ws.every(Number.isInteger)).toBe(true);
    expect(ws.reduce((a, b) => a + b, 0) + 2 * GAP_PX).toBe(sc.width);
  });
});

describe("heights", () => {
  test("stacked tiles get their height shares of the column, with gaps", () => {
    const r = row([shell("a"), shell("b")], [col("c1", ["a", "b"], { heights: [0.25, 0.75] })]);
    const a = arrange(r, state(), { width: 2000, height: 404, cell, floors: FLOOR });
    expect(a.columns[0]!.tiles).toEqual([
      { id: "a", y: 0, height: 100 },
      { id: "b", y: 100 + GAP_PX, height: 300 },
    ]);
  });

  test("a window too short squeezes stacked tiles in proportion; height never folds anything", () => {
    const r = row([shell("a"), shell("b"), shell("c")], [col("c1", ["a", "b", "c"])]);
    const sc = { width: 2000, height: 68, cell, floors: FLOOR };
    const s = settle(r, state({ focus: "a" }), sc);
    expect(s.autoFolded).toEqual([]);
    expect(arrange(r, s, sc).columns[0]!.tiles.map((t) => t.height)).toEqual([20, 20, 20]);
  });
});

describe("your actions", () => {
  test("first open: nothing folded, focus on the agent tile, the rule decides what fits", () => {
    const r = row([shell("a"), agent("g"), shell("b"), shell("c")]);
    const s = initial(r, room(2, 2));
    expect(s.focus).toBe("g");
    expect(s.folded).toEqual([]);
    expect(s.autoFolded).toEqual(["cc", "cb"]);
    expect(initial(row([shell("a"), shell("b")]), room(2)).focus).toBe("a");
  });

  test("fold: the column becomes folded, also when auto-folded; nothing else moves", () => {
    const r = five();
    const sc = room(3, 2);
    const s = settle(r, state({ focus: "a" }), sc);
    expect(s.autoFolded).toEqual(["ce", "cd"]);
    const s2 = fold(r, s, sc, "cd");
    expect(s2.folded).toEqual(["cd"]);
    expect(s2.autoFolded).toEqual(["ce"]);
  });

  test("a fold makes room: auto-folded columns come back", () => {
    const r = five();
    const sc = room(3, 2);
    const s = fold(r, settle(r, state({ focus: "a" }), sc), sc, "cb");
    expect(s.folded).toEqual(["cb"]);
    expect(s.autoFolded).toEqual(["ce"]);
  });

  test("folding the focused column: focus to the nearest shown column, right first, its tile used last", () => {
    const r = row([shell("a"), shell("b"), shell("c"), shell("d")], [col("ca", ["a"]), col("cb", ["b"]), col("cc", ["c", "d"])]);
    const sc = room(3, 0, 1000);
    const s = state({ focus: "b", used: { a: 9, b: 1, c: 2, d: 3 } });
    expect(fold(r, s, sc, "cb").focus).toBe("d");
    const s2 = fold(r, state({ ...s, folded: ["cc"] }), sc, "cb");
    expect(s2.focus).toBe("a");
    expect(fold(r, fold(r, s2, sc, "ca"), sc, "cc").focus).toBeNull();
  });

  test("unfold a tile on a spine: shown and that tile focused, its badge cleared", () => {
    const r = row([shell("a"), shell("b"), shell("c")], [col("ca", ["a"]), col("cb", ["b", "c"])]);
    const sc = room(2, 0, 1000);
    const s = focus(r, state({ focus: "a", folded: ["cb"], badged: ["c"] }), sc, "c", 7);
    expect(s.folded).toEqual([]);
    expect(s.focus).toBe("c");
    expect(s.used.c).toBe(7);
    expect(s.badged).toEqual([]);
  });

  test("unfold with no room: the rule applies from the new focus", () => {
    const r = five();
    const sc = room(3, 2);
    const s = settle(r, state({ focus: "a" }), sc);
    const s2 = focus(r, s, sc, "e", 3);
    expect(s2.focus).toBe("e");
    expect(s2.autoFolded).toEqual(["cd", "ca"]);
  });

  test("Ctrl+B u unfolds the column you folded last, at the tile you used last in it", () => {
    const r = row([shell("a"), shell("b"), shell("c"), shell("d")], [col("ca", ["a"]), col("cb", ["b"]), col("cc", ["c", "d"])]);
    const sc = room(3, 0, 1000);
    const s = unfoldLast(r, state({ focus: "a", folded: ["cc", "cb"], used: { c: 1, d: 2 } }), sc, 9);
    expect(s.folded).toEqual(["cc"]);
    expect(s.focus).toBe("b");
    const s2 = unfoldLast(r, s, sc, 10);
    expect(s2.folded).toEqual([]);
    expect(s2.focus).toBe("d");
    expect(unfoldLast(r, s2, sc, 11)).toEqual(s2);
  });

  test("focus moves between shown columns change nothing", () => {
    const r = five();
    const sc = room(3, 2);
    const s = settle(r, state({ focus: "a" }), sc);
    const s2 = moveFocus(r, focus(r, s, sc, "c", 2), sc, "left", 3);
    expect(s2.focus).toBe("b");
    expect(s2.autoFolded).toEqual(s.autoFolded);
    expect(s2.folded).toEqual(s.folded);
  });

  test("moving focus: up and down in the column, left and right to the tile used last; nothing at the edges", () => {
    const r = row([shell("a"), shell("b"), shell("c")], [col("ca", ["a"]), col("cb", ["b", "c"])]);
    const sc = room(2, 0, 1000);
    const s = state({ focus: "a", used: { b: 1, c: 2 } });
    expect(moveFocus(r, s, sc, "right", 5).focus).toBe("c");
    expect(moveFocus(r, s, sc, "left", 5).focus).toBe("a");
    expect(moveFocus(r, state({ focus: "c" }), sc, "up", 5).focus).toBe("b");
    expect(moveFocus(r, state({ focus: "c" }), sc, "down", 5).focus).toBe("c");
  });

  test("moving focus onto a spine unfolds it", () => {
    const r = five();
    const sc = room(3, 2);
    const s = settle(r, state({ focus: "c" }), sc);
    expect(s.autoFolded).toEqual(["ce", "ca"]);
    const s2 = moveFocus(r, focus(r, s, sc, "d", 2), sc, "right", 3);
    expect(s2.focus).toBe("e");
    expect(s2.autoFolded).toEqual(["ca", "cb"]);
  });

  test("close: focus to the tile below, else the one above; the share goes to the others in proportion", () => {
    const r = row([shell("a"), shell("b"), shell("c")], [col("c1", ["a", "b", "c"], { heights: [0.5, 0.25, 0.25] })]);
    const sc = room(1, 0, 1000);
    const l = close(r, state({ focus: "a" }), sc, "a");
    expect(l.state.focus).toBe("b");
    expect(l.columns).toEqual([col("c1", ["b", "c"], { heights: [0.5, 0.5] })]);
    const l2 = close(r, state({ focus: "c" }), sc, "c");
    expect(l2.state.focus).toBe("b");
    expect(l2.columns[0]!.heights).toEqual([2 / 3, 1 / 3]);
  });

  test("close the last tile: the column is gone, focus to the nearest shown column, right first", () => {
    const r = row([shell("a"), shell("b"), shell("c"), shell("d")]);
    const sc = room(4);
    const l = close(r, state({ focus: "b", used: {} }), sc, "b");
    expect(l.columns.map((c) => c.id)).toEqual(["ca", "cc", "cd"]);
    expect(l.state.focus).toBe("c");
    const l2 = close(r, state({ focus: "b", folded: ["cc", "cd"] }), sc, "b");
    expect(l2.state.focus).toBe("a");
  });

  test("closing the focused column: an auto-folded neighbour the freed room brings back takes the focus", () => {
    const r = row([shell("a"), shell("b"), shell("c"), shell("d")]);
    const sc = room(2, 2);
    const s = settle(r, state({ focus: "d" }), sc);
    expect(s.autoFolded).toEqual(["ca", "cb"]);
    const l = close(r, s, sc, "d");
    expect(l.state).toMatchObject({ autoFolded: ["ca"], focus: "c" });
    const r2 = row([shell("a"), shell("b"), shell("c")]);
    const s2 = settle(r2, state({ focus: "c" }), room(1, 2));
    expect(s2.autoFolded).toEqual(["ca", "cb"]);
    expect(close(r2, s2, room(1, 2), "c").state).toMatchObject({ autoFolded: ["ca"], focus: "b" });
  });

  test("folding the focused column: a neighbour the freed room brings back takes the focus", () => {
    const r = row([shell("a"), shell("b"), shell("c")]);
    const sc = room(2, 1);
    const s = settle(r, state({ focus: "c" }), sc);
    expect(s.autoFolded).toEqual(["ca"]);
    expect(fold(r, s, sc, "cc")).toMatchObject({ folded: ["cc"], autoFolded: [], focus: "b" });
  });

  test("closing an unfocused tile keeps the focus; room freed brings auto-folded columns back", () => {
    const r = five();
    const sc = room(3, 2);
    const s = settle(r, state({ focus: "a" }), sc);
    const l = close(r, s, sc, "b");
    expect(l.state.focus).toBe("a");
    expect(l.state.autoFolded).toEqual(["ce"]);
  });
});

describe("columns you didn't make", () => {
  /** a b c shown and settled, focus on a, then column cn (tile n) arrives right of a. */
  function arrival(sc: Screen, badge: boolean) {
    const before = row([shell("a"), shell("b"), shell("c")]);
    const s = settle(before, state({ focus: "a" }), sc);
    const r = row([shell("a"), shell("n"), shell("b"), shell("c")], [col("ca", ["a"]), col("cn", ["n"]), col("cb", ["b"]), col("cc", ["c"])]);
    return { r, s, after: arrive(r, s, sc, ["cn"], { badge }) };
  }

  test("a column appears if the row fits with it shown, never focused", () => {
    const { after } = arrival(room(4), true);
    expect(after.autoFolded).toEqual([]);
    expect(after.focus).toBe("a");
    expect(after.badged).toEqual([]);
  });

  test("otherwise it lands auto-folded, an agent's with a badge, and folds nothing", () => {
    const { after } = arrival(room(3, 1), true);
    expect(after.autoFolded).toEqual(["cn"]);
    expect(after.folded).toEqual([]);
    expect(after.focus).toBe("a");
    expect(after.badged).toEqual(["n"]);
    expect(arrival(room(3, 1), false).after.badged).toEqual([]);
  });

  test("an arrived spine comes back by rule 2 when there is room", () => {
    const { r, after } = arrival(room(3, 1), true);
    expect(settle(r, after, room(4)).autoFolded).toEqual([]);
  });

  test("an agent's spine with no room squeezes the shown columns and folds nothing", () => {
    const { r, after } = arrival(room(3), true);
    expect(after.autoFolded).toEqual(["cn"]);
    expect(after.slack).toBe(SPINE_PX + GAP_PX);
    const a = arrange(r, after, room(3));
    expect(a.overflow).toBe(true);
    expect(a.columns[1]!.width).toBe(SPINE_PX);
    expect(a.columns.reduce((x, c) => x + c.width, 0) + 3 * GAP_PX).toBe(room(3).width);
  });

  test("the squeeze ends as soon as there is room, and a later shrink folds as usual", () => {
    const { r, after } = arrival(room(3), true);
    const grown = settle(r, after, room(3, 1));
    expect(grown.slack).toBe(0);
    expect(grown.autoFolded).toEqual(["cn"]);
    const back = settle(r, after, room(3, 0, 10));
    expect(back.slack).toBe(SPINE_PX + GAP_PX - 10);
    const shrunk = settle(r, back, room(2, 2));
    expect(shrunk.autoFolded).toEqual(["cn", "cc"]);
    expect(shrunk.slack).toBe(0);
  });

  test("the squeeze is only for arriving spines: a row already too wide folds as usual", () => {
    const { r, s } = arrival(room(3), true);
    const after = arrive(r, s, room(2, 1), ["cn"], { badge: true });
    expect(after.autoFolded).toEqual(["cc", "cn"]);
    expect(after.slack).toBe(SPINE_PX + GAP_PX);
    const nothing = arrive(r, { ...after, slack: 0, seen: ["ca", "cn", "cb", "cc"] }, room(1, 2), [], { badge: false });
    expect(nothing.slack).toBe(0);
    expect(nothing.autoFolded).toEqual(["cc", "cn", "cb"]);
  });

  test("another client's columns arrive the same way, each in turn", () => {
    const r = row([shell("a"), shell("b"), shell("x"), shell("y")]);
    const before = row([shell("a"), shell("b")]);
    const sc = room(3, 1);
    const s = arrive(r, settle(before, state({ focus: "a" }), sc), sc, ["cx", "cy"], { badge: false });
    expect(s.autoFolded).toEqual(["cy"]);
    expect(s.badged).toEqual([]);
  });

  describe("a new review for the viewer", () => {
    const r = row([agent("g"), viewer("v"), shell("b")]);
    test("your folded viewer unfolds if the row fits with it shown; focus stays", () => {
      const sc = screen([T, V, T]);
      const s = review(r, settle(r, state({ focus: "b", folded: ["cv"] }), sc), sc, "v");
      expect(s.folded).toEqual([]);
      expect(s.focus).toBe("b");
      expect(s.badged).toEqual([]);
    });

    test("otherwise it gets a badge and stays folded, also when there is room later", () => {
      const sc = screen([T, SPINE_PX, T]);
      const s = review(r, settle(r, state({ focus: "b", folded: ["cv"] }), sc), sc, "v");
      expect(s.folded).toEqual(["cv"]);
      expect(s.badged).toEqual(["v"]);
      expect(settle(r, s, screen([T, V, T], 100)).folded).toEqual(["cv"]);
    });

    test("an auto-folded viewer gets a badge; a shown one nothing", () => {
      const sc = screen([T, SPINE_PX, T]);
      const r2 = row([agent("g"), viewer("v"), shell("b", true)]);
      const s = settle(r2, state({ focus: "g" }), sc);
      expect(s.autoFolded).toEqual(["cv"]);
      expect(review(r2, s, sc, "v").badged).toEqual(["v"]);
      const wide = screen([T, V, T]);
      const s2 = settle(r, state({ focus: "g" }), wide);
      expect(review(r, s2, wide, "v")).toEqual(s2);
    });
  });
});

describe("dragging a column's right edge", () => {
  const r = row([shell("a"), shell("b"), viewer("v")]);
  const cols = (n: number) => n * cell.width + TERMINAL_CHROME.x;
  const start = (c: Column) => ({ startMin: c.min, startMax: c.max });

  test("wider sets the minimum, in cells for a terminal column", () => {
    const sc = screen([T, T, V], 400);
    const l = dragEdge(r, state({ focus: "b" }), sc, "ca", { from: T, to: cols(100), ...start(r.columns[0]!) });
    expect(l.columns[0]).toMatchObject({ min: { value: 100, unit: "cells" }, max: null });
    expect(l.state.autoFolded).toEqual([]);
  });

  test("wider raises the maximum if it was lower", () => {
    const r2 = { ...r, columns: [col("ca", ["a"], { max: { value: 90, unit: "cells" } }), ...r.columns.slice(1)] };
    const l = dragEdge(r2, state(), screen([T, T, V], 400), "ca", { from: cols(90), to: cols(100), startMin: null, startMax: { value: 90, unit: "cells" } });
    expect(l.columns[0]).toMatchObject({ min: { value: 100, unit: "cells" }, max: { value: 100, unit: "cells" } });
  });

  test("the drag stops where another column would have to auto-fold", () => {
    const sc = screen([T, T, V], 100);
    const l = dragEdge(r, state({ focus: "a" }), sc, "ca", { from: T, to: T + 1000, startMin: null, startMax: null });
    expect(l.columns[0]!.min).toEqual({ value: 60 + Math.floor(100 / cell.width), unit: "cells" });
    expect(l.state.autoFolded).toEqual([]);
    expect(fits({ ...r, columns: l.columns }, l.state, sc)).toBe(true);
  });

  test("a drag replayed on every move: each step goes from the limits the drag began with", () => {
    const sc = screen([T, T, V], 400);
    const step1 = dragEdge(r, state(), sc, "ca", { from: T, to: cols(100), startMin: null, startMax: null });
    const step2 = dragEdge({ ...r, columns: step1.columns }, step1.state, sc, "ca", { from: T, to: T + 1000, startMin: null, startMax: null });
    expect(step2.columns[0]!.min).toEqual({ value: 60 + 400 / cell.width, unit: "cells" });
    const step3 = dragEdge({ ...r, columns: step2.columns }, step2.state, sc, "ca", { from: T, to: cols(90), startMin: null, startMax: null });
    expect(step3.columns[0]!.min).toEqual({ value: 90, unit: "cells" });
  });

  test("with no room at all, a wider drag changes nothing", () => {
    const sc = screen([T, T, V]);
    const r2 = { ...r, columns: [col("ca", ["a"], { max: { value: 85, unit: "cells" } }), ...r.columns.slice(1)] };
    const l = dragEdge(r2, state(), sc, "ca", { from: T, to: T + 50, startMin: null, startMax: { value: 85, unit: "cells" } });
    expect(l.columns).toEqual(r2.columns);
  });

  test("narrower sets the maximum, and lowers the minimum if it was higher, never below the floor", () => {
    const r2 = { ...r, columns: [col("ca", ["a"], { min: { value: 120, unit: "cells" } }), ...r.columns.slice(1)] };
    const sc = screen([T, T, V], 2000);
    const l = dragEdge(r2, state(), sc, "ca", { from: cols(300), to: cols(100), startMin: { value: 120, unit: "cells" }, startMax: null });
    expect(l.columns[0]).toMatchObject({ min: { value: 100, unit: "cells" }, max: { value: 100, unit: "cells" } });
    const l2 = dragEdge(r2, state(), sc, "ca", { from: cols(300), to: 10, startMin: { value: 120, unit: "cells" }, startMax: null });
    expect(l2.columns[0]).toMatchObject({ min: { value: 60, unit: "cells" }, max: { value: 60, unit: "cells" } });
    const l3 = dragEdge(r, state(), sc, "ca", { from: cols(300), to: cols(200), startMin: null, startMax: null });
    expect(l3.columns[0]).toMatchObject({ min: null, max: { value: 200, unit: "cells" } });
  });

  test("a viewer-only column's limits are in px", () => {
    const sc = screen([T, T, V], 2000);
    const l = dragEdge(r, state(), sc, "cv", { from: 2000, to: 900 + VIEWER_CHROME.x, startMin: null, startMax: null });
    expect(l.columns[2]).toMatchObject({ max: { value: 900, unit: "px" } });
  });

  test("a drag back to where it began restores the limits it began with", () => {
    const sc = screen([T, T, V], 400);
    const l = dragEdge(r, state(), sc, "ca", { from: T, to: cols(100), startMin: null, startMax: null });
    const back = dragEdge({ ...r, columns: l.columns }, l.state, sc, "ca", { from: T, to: T, startMin: null, startMax: null });
    expect(back.columns[0]).toMatchObject({ min: null, max: null });
  });

  test("a double-click clears both", () => {
    const r2 = { ...r, columns: [col("ca", ["a"], { min: { value: 100, unit: "cells" }, max: { value: 120, unit: "cells" } }), ...r.columns.slice(1)] };
    expect(resetWidths(r2, state(), screen([T, T, V]), "ca").columns[0]).toMatchObject({ min: null, max: null });
  });

  test("a narrower maximum gives the room to the others; nothing folds back by itself unless it fits", () => {
    const sc = screen([T, T, V], 500);
    const l = dragEdge(r, state(), sc, "ca", { from: T + 166, to: T, startMin: null, startMax: null });
    const a = arrange({ ...r, columns: l.columns }, l.state, sc);
    expect(a.columns[0]!.width).toBe(T);
  });
});

describe("dragging a line between stacked tiles", () => {
  const r = row([shell("a"), shell("b")], [col("c1", ["a", "b"])]);
  const minH = MIN_ROWS * cell.height + TERMINAL_CHROME.y;

  test("sets their height shares", () => {
    const cs = dragDivider(r, { width: 2000, height: 1004, cell, floors: FLOOR }, "c1", 0, [500, 500], 100);
    expect(cs[0]!.heights).toEqual([0.6, 0.4]);
  });

  test("a tile can't be dragged below 12 rows", () => {
    const cs = dragDivider(r, { width: 2000, height: 1004, cell, floors: FLOOR }, "c1", 0, [500, 500], 1000);
    expect(cs[0]!.heights[1]! * 1000).toBeCloseTo(minH);
    const up = dragDivider(r, { width: 2000, height: 1004, cell, floors: FLOOR }, "c1", 0, [500, 500], -1000);
    expect(up[0]!.heights[0]! * 1000).toBeCloseTo(minH);
  });
});

describe("the inspector's fold rank", () => {
  test("where a shown column stands in the auto-fold order; none for a spine or the focused column", () => {
    const r = five();
    const s = state({ focus: "a", folded: ["cc"] });
    expect(foldRank(r, s, "ce")).toBe(1);
    expect(foldRank(r, s, "cd")).toBe(2);
    expect(foldRank(r, s, "cb")).toBe(3);
    expect(foldRank(r, s, "cc")).toBeNull();
    expect(foldRank(r, s, "ca")).toBeNull();
  });

  test("pinning a tile moves its column to the end of the order", () => {
    const r = five();
    const pinned = { ...r, tiles: r.tiles.map((t) => (t.id === "e" ? { ...t, pinned: true } : t)) };
    expect(foldRank(r, state({ focus: "a" }), "ce")).toBe(1);
    expect(foldRank(pinned, state({ focus: "a" }), "ce")).toBe(4);
  });
});

describe("saved state", () => {
  test("parse keeps what is well formed and drops the rest", () => {
    expect(parse({ folded: ["c1", 2], autoFolded: ["c2"], focus: "t1", used: { t1: 5, t2: "x" }, badged: ["t3"], slack: 7, seen: ["c1", 3], seenTiles: ["t1", 4] })).toEqual({
      folded: ["c1"],
      autoFolded: ["c2"],
      focus: "t1",
      used: { t1: 5 },
      badged: ["t3"],
      slack: 7,
      seen: ["c1"],
      seenTiles: ["t1"],
    });
    expect(parse(null)).toEqual(emptyState());
    expect(parse([])).toEqual(emptyState());
    expect(parse({ focus: 3, used: [], slack: -1 })).toEqual(emptyState());
  });

  test("settle drops columns and tiles that are gone; a lost focus goes to a shown column", () => {
    const r = row([shell("a"), shell("b")]);
    const s = settle(r, state({ folded: ["cx", "cb"], autoFolded: ["cy"], focus: "z", used: { a: 1, z: 2 }, badged: ["z", "b"], seenTiles: ["z", "a"] }), room(2, 0, 1000));
    expect(s).toEqual({ folded: ["cb"], autoFolded: [], focus: "a", used: { a: 1 }, badged: ["b"], slack: 0, seen: [], seenTiles: ["a"] });
  });

  test("another client moved the focused tile into a column folded here: focus to the nearest shown column", () => {
    const r = row([shell("a"), shell("b"), shell("c")], [col("ca", ["a"]), col("cb", ["b", "c"])]);
    expect(settle(r, state({ focus: "c", folded: ["cb"] }), room(2, 0, 1000)).focus).toBe("a");
  });

  test("a column both folded and auto-folded counts as folded", () => {
    const r = five();
    expect(settle(r, state({ focus: "a", folded: ["cb"], autoFolded: ["cb"] }), room(5)).folded).toEqual(["cb"]);
    expect(settle(r, state({ focus: "a", folded: ["cb"], autoFolded: ["cb"] }), room(5)).autoFolded).toEqual([]);
  });
});
