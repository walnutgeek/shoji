// The layout engine: Shoji's seven layout rules (DESIGN.md) and the cases between them. Pure, no
// DOM. Window sizes are built from the tiles' minimum widths, so each case says exactly how many
// tiles fit side by side.
import { describe, expect, test } from "vitest";
import { arrange, emptyLayout, fit, fold, focus, insert, maxWidth, minHeight, minWidth, neighbour, setWidth, sync, touch, unfold, type ClientLayout, type LayoutTile, type Screen } from "../src/layout/engine";
import { GAP_PX, MAX_STACK, MAX_WIDTH, MIN_ROWS } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const agent = (id: string, pinned = true): LayoutTile => ({ id, type: "agent", pinned });
const shell = (id: string, pinned = false): LayoutTile => ({ id, type: "shell", pinned });
const viewer = (id: string, pinned = false): LayoutTile => ({ id, type: "viewer", pinned });

/** A screen exactly wide enough for these columns side by side (plus `extra` px), and tall enough for `stack` tiles in one column. */
function screen(widths: number[], opts: { extra?: number; stack?: number } = {}): Screen {
  const width = widths.reduce((a, b) => a + b, 0) + GAP_PX * Math.max(0, widths.length - 1) + (opts.extra ?? 0);
  const k = opts.stack ?? 1;
  return { width, height: k * minHeight(cell) + GAP_PX * (k - 1), cell };
}
const A = () => minWidth("agent", cell);
const S = () => minWidth("shell", cell);
const V = () => minWidth("viewer", cell);
/** The agent tile's maximum width in px. */
const AMAX = () => maxWidth("agent", cell);

const visible = (l: ClientLayout) => l.columns.flat();

describe("limits", () => {
  test("minimum widths: agent 90 cols, shell 80 cols, viewer 640 px; 3 tiles a column, 12 rows each", () => {
    expect(minWidth("agent", cell) - minWidth("shell", cell)).toBe(10 * 8);
    expect(minWidth("agent", { width: 10, height: 20 }) - minWidth("agent", cell)).toBe(90 * 2);
    expect(minWidth("viewer", cell)).toBeGreaterThanOrEqual(640);
    expect(minWidth("viewer", cell)).toBe(minWidth("viewer", { width: 20, height: 40 }));
    expect(MAX_STACK).toBe(3);
    expect(MIN_ROWS).toBe(12);
    expect(minHeight({ width: 8, height: 20 }) - minHeight(cell)).toBe(12 * 4);
  });
});

describe("rule 1: a row of columns", () => {
  test("tiles that fit side by side each get a column, in row order", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const l = sync(emptyLayout(), tiles, screen([A(), S(), S()]), 1000);
    expect(l.columns).toEqual([["a"], ["b"], ["c"]]);
    expect(l.folded).toEqual([]);
  });

  test("arranged columns cover the width, each at least its minimum, with gaps between", () => {
    const tiles = [agent("a"), shell("b")];
    const s = screen([A(), S()], { extra: 100 });
    const g = arrange(sync(emptyLayout(), tiles, s, 1000), tiles, s);
    expect(g.overflow).toBe(false);
    expect(g.columns.map((c) => c.tiles.map((t) => t.id))).toEqual([["a"], ["b"]]);
    const [c1, c2] = g.columns;
    expect(c1!.x).toBe(0);
    expect(c1!.width).toBeGreaterThanOrEqual(A());
    expect(c2!.width).toBeGreaterThanOrEqual(S());
    expect(c2!.x).toBe(c1!.width + GAP_PX);
    expect(c2!.x + c2!.width).toBe(s.width);
    expect(c1!.tiles[0]).toMatchObject({ y: 0, height: s.height });
  });
});

/** A layout of these tiles, each in its own column, focused on `focused`, with `used` times. */
function laid(columns: string[][], focused: string | null, used: Record<string, number> = {}, folded: string[] = []): ClientLayout {
  return { ...emptyLayout(), columns, focus: focused, used, folded };
}

describe("rule 1: columns stack at most 3 tiles, each at least 12 rows", () => {
  test("a new tile stacks under the focused one when it doesn't fit beside it", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const s = screen([A(), S()], { stack: 2 });
    const l = insert(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, s, "c", "user", 10);
    expect(l.columns).toEqual([["a"], ["b", "c"]]);
    expect(l.folded).toEqual([]);
  });

  test("a column never takes a fourth tile", () => {
    const tiles = [agent("a"), shell("b"), shell("c"), shell("d"), shell("e")];
    const s = screen([A()], { stack: 4 });
    const l = insert(laid([["a", "b", "c", "d"].slice(0, 3)], "c", { a: 1, b: 2, c: 3 }), tiles, s, "d", "user", 10);
    expect(l.columns.every((c) => c.length <= 3)).toBe(true);
    expect(visible(l)).toContain("d");
  });

  test("a tile doesn't stack where it would get fewer than 12 rows", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const s = { ...screen([A(), S()], { stack: 2 }), height: 2 * minHeight(cell) + GAP_PX - 1 };
    const l = insert(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, s, "c", "user", 10);
    expect(l.columns).toEqual([["a"], ["c"]]);
    expect(l.folded).toEqual(["b"]);
  });

  test("stacked tiles share the column's height", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const s = screen([A()], { stack: 3, extra: 0 });
    const g = arrange(laid([["a", "b", "c"]], "a"), tiles, s);
    const hs = g.columns[0]!.tiles.map((t) => t.height);
    expect(hs.every((h) => h >= minHeight(cell))).toBe(true);
    expect(hs.reduce((a, b) => a + b, 0) + 2 * GAP_PX).toBe(s.height);
    expect(g.overflow).toBe(false);
  });

  test("a column is as wide as its widest tile's minimum", () => {
    const tiles = [shell("b"), agent("a")];
    const s = screen([A()], { stack: 2 });
    const l = insert(laid([["b"]], "b", { b: 1 }), tiles, s, "a", "user", 10);
    expect(l.columns).toEqual([["b", "a"]]);
    expect(arrange(l, tiles, s).overflow).toBe(false);
  });
});

describe("rule 2: a new tile is inserted next to the focused tile", () => {
  test("in a new column right of the focused tile's column", () => {
    const tiles = [agent("a"), shell("b"), shell("c"), shell("n")];
    const s = screen([A(), S(), S(), S()]);
    const l = insert(laid([["a"], ["b"], ["c"]], "b", { a: 1, b: 2, c: 3 }), tiles, s, "n", "user", 10);
    expect(l.columns).toEqual([["a"], ["b"], ["n"], ["c"]]);
  });

  test("the tile you create takes focus and counts as used", () => {
    const tiles = [agent("a"), shell("n")];
    const l = insert(laid([["a"]], "a", { a: 1 }), tiles, screen([A(), S()]), "n", "user", 10);
    expect(l.focus).toBe("n");
    expect(l.used.n).toBe(10);
  });

  test("with nothing focused, at the end of the row", () => {
    const tiles = [agent("a"), shell("b"), shell("n")];
    const l = insert(laid([["a"], ["b"]], null), tiles, screen([A(), S(), S()]), "n", "user", 10);
    expect(l.columns).toEqual([["a"], ["b"], ["n"]]);
  });

  test("a tile another client added goes after the tile before it in the row", () => {
    const tiles = [agent("a"), shell("x"), shell("b")];
    const l = sync(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, screen([A(), S(), S()]), 10);
    expect(l.columns).toEqual([["a"], ["x"], ["b"]]);
    expect(l.focus).toBe("b");
  });
});

describe("rule 3: auto-fold the least recently used unpinned tile until everything fits", () => {
  test("a new tile that doesn't fit folds the least recently used one", () => {
    const tiles = [agent("a"), shell("b"), shell("c"), shell("n")];
    const s = screen([A(), S(), S()]);
    const l = insert(laid([["a"], ["b"], ["c"]], "c", { a: 5, b: 1, c: 3 }), tiles, s, "n", "user", 10);
    expect(l.folded).toEqual(["b"]);
    expect(l.columns).toEqual([["a"], ["c"], ["n"]]);
  });

  test("it repeats until everything fits", () => {
    const tiles = [agent("a"), shell("b"), shell("c"), shell("d"), shell("n")];
    // Room for the agent and two shells; the focused d stays, and the new tile needs one more slot.
    const s = screen([A(), S(), S()]);
    const l = insert(laid([["a"], ["b"], ["c"], ["d"]], "d", { a: 1, b: 2, c: 3, d: 4 }), tiles, s, "n", "user", 10);
    expect(l.folded).toEqual(["b", "c"]);
    expect(l.columns).toEqual([["a"], ["d"], ["n"]]);
  });

  test("a tile you never used counts from when it first appeared here, an agent's tile from never", () => {
    const tiles = [agent("a"), shell("old"), shell("seen"), shell("fromAgent")];
    const wide = screen([A(), S(), S(), S()]);
    let l = sync(laid([["a"], ["old"]], "a", { a: 50, old: 5 }), tiles.slice(0, 3), wide, 20); // "seen" appears at 20
    l = insert(l, tiles, wide, "fromAgent", "agent", 30);
    expect(l.used).toMatchObject({ seen: 20, fromAgent: 0 });
    const narrow = screen([A(), S(), S()]);
    expect(fit(l, tiles, narrow).folded).toEqual(["fromAgent"]);
    expect(fit(fold(l, "fromAgent"), tiles, screen([A(), S()])).folded).toEqual(["fromAgent", "old"]);
  });

  test("on a tie the rightmost goes first", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const l = fit(laid([["a"], ["b"], ["c"]], "a", { a: 1, b: 2, c: 2 }), tiles, screen([A(), S()]));
    expect(l.folded).toEqual(["c"]);
  });

  test("only a fold that helps: a stacked tile under a wider one is not folded for width", () => {
    const tiles = [agent("a", false), shell("b"), shell("c"), shell("d")];
    // Column [a, b] is as wide as the agent; folding b wouldn't narrow the row, folding c does.
    const l = fit(laid([["a", "b"], ["c"], ["d"]], "d", { a: 9, b: 1, c: 5, d: 9 }), tiles, screen([A(), S()], { stack: 2 }));
    expect(l.folded).toEqual(["c"]);
    expect(l.columns).toEqual([["a", "b"], ["d"]]);
  });

  test("a smaller window auto-folds; a bigger one unfolds nothing", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const l = laid([["a"], ["b"], ["c"]], "a", { a: 9, b: 3, c: 5 });
    const shrunk = fit(l, tiles, screen([A(), S()]));
    expect(shrunk.folded).toEqual(["b"]);
    const grown = fit(shrunk, tiles, screen([A(), S(), S(), S()]));
    expect(grown).toEqual(shrunk);
    expect(sync(grown, tiles, screen([A(), S(), S(), S()]), 99).folded).toEqual(["b"]);
  });

  test("a shorter window folds stacked tiles that would drop below 12 rows", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const l = fit(laid([["a", "b", "c"]], "a", { a: 9, b: 3, c: 5 }), tiles, screen([A()], { stack: 2 }));
    expect(l.columns).toEqual([["a", "c"]]);
    expect(l.folded).toEqual(["b"]);
  });

  test("unfolding a tile can force another to fold", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const s = screen([A(), S()]);
    const l = unfold(laid([["a"], ["b"]], "a", { a: 9, b: 3, c: 1 }, ["c"]), tiles, s, "c", 10);
    expect(l.columns).toEqual([["a"], ["c"]]);
    expect(l.folded).toEqual(["b"]);
    expect(l.focus).toBe("c");
  });

  test("when it fits nowhere, it goes where the fewest tiles fold: under the focused tile if folding one there makes room", () => {
    const tiles = [agent("a"), shell("s1"), shell("s2"), shell("s3")];
    // The agent and one column of shells fit side by side; the column holds two.
    const s = screen([A(), S()], { stack: 2 });
    const l = unfold(laid([["a"], ["s2", "s3"]], "s3", { a: 9, s1: 1, s2: 2, s3: 3 }, ["s1"]), tiles, s, "s1", 10);
    expect(l.columns).toEqual([["a"], ["s3", "s1"]]);
    expect(l.folded).toEqual(["s2"]);
    expect(arrange(l, tiles, s).overflow).toBe(false);
  });

  test("an unfolded tile goes next to the focused tile, beside it if it fits, else under it", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const wide = unfold(laid([["a"], ["b"]], "a", { a: 9, b: 3 }, ["c"]), tiles, screen([A(), S(), S()]), "c", 10);
    expect(wide.columns).toEqual([["a"], ["c"], ["b"]]);
    const tall = unfold(laid([["a"], ["b"]], "b", { a: 9, b: 3 }, ["c"]), tiles, screen([A(), S()], { stack: 2 }), "c", 10);
    expect(tall.columns).toEqual([["a"], ["b", "c"]]);
    expect(tall.folded).toEqual([]);
  });
});

describe("rule 4: only your actions count as use", () => {
  test("focus and touch (typing, clicks, scrolling) update when a tile was used; nothing else does", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    let l = laid([["a"], ["b"], ["c"]], "a", { a: 1, b: 1, c: 1 });
    l = touch(l, "b", 7);
    l = focus(l, "c", 8);
    expect(l.used).toEqual({ a: 1, b: 7, c: 8 });
    expect(fit(l, tiles, screen([A(), S()])).folded).toEqual(["b"]);
    // Re-syncing the same tiles (as on any doc or terminal event) changes no time.
    expect(sync(l, tiles, screen([A(), S(), S()]), 100).used).toEqual(l.used);
  });
});

describe("rule 5: pinned tiles and the focused tile are never auto-folded", () => {
  test("the focused tile stays even when it is the least recently used", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const l = fit(laid([["a"], ["b"], ["c"]], "b", { a: 9, b: 0, c: 5 }), tiles, screen([A(), S()]));
    expect(l.folded).toEqual(["c"]);
  });

  test("pinned tiles stay, whatever their age", () => {
    const tiles = [agent("a"), shell("b", true), shell("c")];
    const l = fit(laid([["a"], ["b"], ["c"]], "c", { a: 0, b: 0, c: 5 }), tiles, screen([A(), S()]));
    expect(visible(l).sort()).toEqual(["a", "b", "c"]);
    expect(arrange(l, tiles, screen([A(), S()])).overflow).toBe(true);
  });

  test("a pinned tile that alone exceeds the window stays; the others fold; nothing else breaks", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const s = { width: Math.floor(A() / 2), height: 400, cell };
    const l = fit(laid([["a"], ["b"], ["c"]], "a", { a: 1, b: 9, c: 9 }), tiles, s);
    expect(l.columns).toEqual([["a"]]);
    expect(l.folded.sort()).toEqual(["b", "c"]);
    const g = arrange(l, tiles, s);
    expect(g.overflow).toBe(true);
    expect(g.columns[0]).toMatchObject({ x: 0, width: s.width });
    // Unfolding another tile still works: it is focused and shown, squeezed in where it is least
    // short of room (here under the pin: a little short in height rather than far short in width).
    const u = unfold(l, tiles, s, "b", 20);
    expect(u.columns).toEqual([["a", "b"]]);
    expect(u.focus).toBe("b");
    const ug = arrange(u, tiles, s);
    expect(ug.columns[0]).toMatchObject({ x: 0, width: s.width });
    expect(ug.columns[0]!.tiles.reduce((a, t) => a + t.height, 0) + GAP_PX).toBe(s.height);
  });

  test("while pinned tiles already overflow the window, a new tile that stacks without making it worse folds nothing", () => {
    const tiles = [agent("a"), shell("b", true), shell("n")];
    const s = { ...screen([A(), S()], { stack: 2 }), width: A() + S() - 50 };
    const l = insert(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, s, "n", "user", 10);
    expect(l.columns).toEqual([["a"], ["b", "n"]]);
    expect(l.folded).toEqual([]);
    // An agent's tile likewise opens visible there: it makes nothing worse.
    const g = insert(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, s, "n", "agent", 10);
    expect(g.columns).toEqual([["a"], ["b", "n"]]);
  });

  test("the space's agent tile, pinned, stays visible when the space first opens on a small screen", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const l = sync(emptyLayout(), tiles, { width: 300, height: 300, cell }, 1);
    expect(l.columns).toEqual([["a"]]);
    expect(l.folded).toEqual(["b", "c"]);
    expect(l.focus).toBe("a");
  });

  test("you can still fold pinned and focused tiles yourself; focus moves to the tile used last", () => {
    let l = laid([["a"], ["b"], ["c"]], "c", { a: 5, b: 7, c: 9 });
    l = fold(l, "c");
    expect(l.folded).toEqual(["c"]);
    expect(l.focus).toBe("b");
    l = fold(l, "a");
    expect(l.columns).toEqual([["b"]]);
  });
});

describe("rule 6: agents never fold anything", () => {
  test("a tile an agent starts opens visible next to its anchor if it fits", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const l = insert(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, screen([A(), S(), S()]), "sub", "agent", 10, "a");
    expect(l.columns).toEqual([["a"], ["sub"], ["b"]]);
    expect(l.badged).toEqual([]);
  });

  test("it stacks under its anchor if that fits", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const l = insert(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, screen([A(), S()], { stack: 2 }), "sub", "agent", 10, "a");
    expect(l.columns).toEqual([["a", "sub"], ["b"]]);
  });

  test("otherwise it lands folded with a badge, and no other tile moves", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const before = laid([["a"], ["b"]], "b", { a: 1, b: 2 });
    const l = insert(before, tiles, screen([A(), S()]), "sub", "agent", 10);
    expect(l.columns).toEqual(before.columns);
    expect(l.folded).toEqual(["sub"]);
    expect(l.badged).toEqual(["sub"]);
  });

  test("through sync too, with the origin given", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const l = sync(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, screen([A(), S()]), 10, { sub: "agent" });
    expect(l).toMatchObject({ columns: [["a"], ["b"]], folded: ["sub"], badged: ["sub"], focus: "b" });
  });

  test("next to its parent (the anchor) through sync, wherever the focus is, and focus stays", () => {
    const tiles = [agent("a"), shell("sub"), shell("b"), shell("c")];
    const l = sync(laid([["a"], ["b"], ["c"]], "c", { a: 1, b: 2, c: 3 }), tiles, screen([A(), S(), S(), S()]), 10, { sub: "agent" }, { sub: "a" });
    expect(l).toMatchObject({ columns: [["a"], ["sub"], ["b"], ["c"]], folded: [], badged: [], focus: "c" });
    expect(l.used.sub).toBe(0);
  });

  test("when its parent is folded here, it lands folded with a badge too, even with room to show it", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const before = laid([["b"]], "b", { a: 1, b: 2 }, ["a"]);
    const l = sync(before, tiles, screen([A(), S(), S()]), 10, { sub: "agent" }, { sub: "a" });
    expect(l).toMatchObject({ columns: [["b"]], folded: ["a", "sub"], badged: ["sub"], focus: "b" });
  });

  test("a tile that doesn't fit never makes the next fit fold anything either", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const s = screen([A(), S()]);
    const l = fit(sync(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, s, 10, { sub: "agent" }, { sub: "a" }), tiles, s);
    expect(l).toMatchObject({ columns: [["a"], ["b"]], folded: ["sub"], badged: ["sub"], focus: "b" });
  });

  test("unfolding or focusing a badged tile clears its badge", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const l = { ...laid([["a"], ["b"]], "b", { a: 1, b: 2 }, ["sub"]), badged: ["sub"] };
    expect(unfold(l, tiles, screen([A(), S(), S()]), "sub", 10).badged).toEqual([]);
  });
});

describe("rule 7: agents never take focus", () => {
  test("a visible agent tile leaves focus where it was", () => {
    const tiles = [agent("a"), shell("b"), shell("sub")];
    const l = insert(laid([["a"], ["b"]], "b", { a: 1, b: 2 }), tiles, screen([A(), S(), S()]), "sub", "agent", 10);
    expect(l.focus).toBe("b");
  });

  test("with nothing else to focus, an agent's tile you never used is not focused", () => {
    const tiles = [shell("sub")];
    const l = sync(emptyLayout(), tiles, screen([S()]), 10, { sub: "agent" });
    expect(l.columns).toEqual([["sub"]]);
    expect(l.focus).toBe(null);
  });
});

describe("sync with the shared tiles", () => {
  test("a closed tile leaves its column, and focus goes to the tile used last", () => {
    const tiles = [agent("a"), shell("c")];
    const l = sync(laid([["a"], ["b", "c"]], "b", { a: 1, b: 9, c: 5 }), tiles, screen([A(), S()]), 10);
    expect(l.columns).toEqual([["a"], ["c"]]);
    expect(l.focus).toBe("c");
    expect(l.used).toEqual({ a: 1, c: 5 });
  });

  test("a pinned flag set by another client protects the tile from then on", () => {
    const l = laid([["a"], ["b"], ["c"]], "a", { a: 9, b: 1, c: 5 });
    const pinnedB = [agent("a"), shell("b", true), shell("c")];
    expect(fit(l, pinnedB, screen([A(), S()])).folded).toEqual(["c"]);
  });
});

describe("column widths", () => {
  test("a preferred width is kept when there is room, the rest of the space goes to the other columns", () => {
    const tiles = [agent("a"), shell("b")];
    const s = screen([A(), S()], { extra: 300 });
    const l = setWidth(laid([["a"], ["b"]], "a"), "a", A() + 100);
    const g = arrange(l, tiles, s);
    expect(g.columns[0]!.width).toBe(A() + 100);
    expect(g.columns[1]!.width).toBe(S() + 200);
  });

  test("a preferred width never goes below the minimum and gives way when the window shrinks", () => {
    const tiles = [agent("a"), shell("b")];
    const l = setWidth(laid([["a"], ["b"]], "a"), "a", 10);
    expect(arrange(l, tiles, screen([A(), S()], { extra: 50 })).columns[0]!.width).toBe(A());
    const big = setWidth(l, "a", 5000);
    const g = arrange(big, tiles, screen([A(), S()], { extra: 50 }));
    expect(g.columns[1]!.width).toBeGreaterThanOrEqual(S());
    expect(g.overflow).toBe(false);
  });

  test("a column keeps its width when its top tile folds", () => {
    const l = fold(setWidth(laid([["a", "b"], ["c"]], "c", { a: 1, b: 2, c: 3 }), "a", 900), "a");
    expect(l.widths).toEqual({ b: 900 });
  });
});

describe("agent tiles stop growing at 120 columns", () => {
  const widths = (l: ClientLayout, tiles: LayoutTile[], s: Screen) => arrange(l, tiles, s).columns.map((c) => c.width);

  test("the cap is 120 columns, for agent tiles only", () => {
    expect(MAX_WIDTH.agent.cols).toBe(120);
    expect(AMAX() - A()).toBe(30 * cell.width);
    expect(maxWidth("shell", cell)).toBe(Infinity);
    expect(maxWidth("viewer", cell)).toBe(Infinity);
  });

  test("agent and viewer on a wide screen: the agent is 120 columns, the viewer gets the rest", () => {
    const tiles = [agent("a"), viewer("v")];
    const s = screen([AMAX(), V()], { extra: 1000 });
    expect(widths(laid([["a"], ["v"]], "a"), tiles, s)).toEqual([AMAX(), V() + 1000]);
  });

  test("below the cap, spare width is shared equally as before", () => {
    const tiles = [agent("a"), shell("b")];
    const s = screen([A(), S()], { extra: 100 });
    expect(widths(laid([["a"], ["b"]], "a"), tiles, s)).toEqual([A() + 50, S() + 50]);
  });

  test("an agent alone fills the screen", () => {
    const tiles = [agent("a")];
    const s = screen([AMAX()], { extra: 1000 });
    expect(widths(laid([["a"]], "a"), tiles, s)).toEqual([s.width]);
  });

  test("two agents: each grows to the cap, then both fill the screen equally", () => {
    const tiles = [agent("a"), agent("b")];
    const under = screen([A(), A()], { extra: 100 });
    expect(widths(laid([["a"], ["b"]], "a"), tiles, under)).toEqual([A() + 50, A() + 50]);
    const over = screen([AMAX(), AMAX()], { extra: 200 });
    expect(widths(laid([["a"], ["b"]], "a"), tiles, over)).toEqual([AMAX() + 100, AMAX() + 100]);
  });

  test("two agents and a shell: the agents stop at the cap, the shell takes the rest", () => {
    const tiles = [agent("a"), agent("b"), shell("c")];
    const s = screen([AMAX(), AMAX(), S()], { extra: 500 });
    expect(widths(laid([["a"], ["b"], ["c"]], "a"), tiles, s)).toEqual([AMAX(), AMAX(), S() + 500]);
  });

  test("a column stacking an agent and a shell has the agent's cap", () => {
    const tiles = [agent("a"), shell("b"), shell("c")];
    const s = screen([AMAX(), S()], { extra: 500, stack: 2 });
    expect(widths(laid([["a", "b"], ["c"]], "a"), tiles, s)).toEqual([AMAX(), S() + 500]);
  });

  test("a width you set yourself wins over the cap", () => {
    const tiles = [agent("a"), shell("b")];
    const s = screen([AMAX(), S()], { extra: 1000 });
    const l = setWidth(laid([["a"], ["b"]], "a"), "a", AMAX() + 300);
    expect(widths(l, tiles, s)).toEqual([AMAX() + 300, S() + 700]);
  });

  test("a set width on the other column: the agent still stops at its cap, the set column takes what is left", () => {
    const tiles = [agent("a"), shell("b")];
    const s = screen([AMAX(), S()], { extra: 1000 });
    const l = setWidth(laid([["a"], ["b"]], "a"), "b", S() + 100);
    expect(widths(l, tiles, s)).toEqual([AMAX(), S() + 1000]);
  });

  test("an agent with a set width beside a free agent: the free one stops at its cap, the set one takes the rest", () => {
    const tiles = [agent("a"), agent("b")];
    const s = screen([AMAX(), AMAX()], { extra: 400 });
    const l = setWidth(laid([["a"], ["b"]], "a"), "a", AMAX() + 100);
    expect(widths(l, tiles, s)).toEqual([AMAX() + 400, AMAX()]);
  });
});

describe("moving focus by key: the neighbour in a direction", () => {
  // [a] [b c] [d e f]: a alone, b over c, d over e over f.
  const l = laid([["a"], ["b", "c"], ["d", "e", "f"]], "a", { a: 5, b: 1, c: 2, d: 3, e: 1, f: 4 });

  test("up and down stay in the column; at its top or bottom there is nothing", () => {
    expect(neighbour(l, "b", "down")).toBe("c");
    expect(neighbour(l, "c", "up")).toBe("b");
    expect(neighbour(l, "e", "down")).toBe("f");
    expect(neighbour(l, "b", "up")).toBeNull();
    expect(neighbour(l, "f", "down")).toBeNull();
    expect(neighbour(l, "a", "down")).toBeNull();
  });

  test("left and right go to the next column, to the tile beside you you used last; at the row's ends there is nothing", () => {
    // a spans the whole height: every tile in the next column is beside it; c was used after b.
    expect(neighbour(l, "a", "right")).toBe("c");
    expect(neighbour(l, "b", "left")).toBe("a");
    // b (top half) is beside d and the top half of e: d was used after e.
    expect(neighbour(l, "b", "right")).toBe("d");
    // c (bottom half) is beside the bottom half of e, and f: f was used last.
    expect(neighbour(l, "c", "right")).toBe("f");
    // e (middle third) is beside both b and c: c was used after b.
    expect(neighbour(l, "e", "left")).toBe("c");
    expect(neighbour(l, "a", "left")).toBeNull();
    expect(neighbour(l, "f", "right")).toBeNull();
  });

  test("on a tie in use, the topmost tile beside you", () => {
    expect(neighbour(laid([["a"], ["b", "c"]], "a"), "a", "right")).toBe("b");
  });

  test("folded tiles are never a neighbour (only visible ones are in columns); with no focus, nothing", () => {
    const f = fold(l, "c");
    expect(neighbour(f, "a", "right")).toBe("b");
    expect(neighbour(f, "b", "down")).toBeNull();
    expect(neighbour(l, "zz", "right")).toBeNull();
  });
});
