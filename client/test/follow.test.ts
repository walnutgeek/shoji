// How the client follows a space's shared row (ticket 03): arrivals, your own new tiles, a closed
// focused tile, a show for the viewer, and the old saved layout's migration.
import { describe, expect, test } from "vitest";
import { emptyState, type ClientState, type Column, type LayoutTile, type Row, type Screen } from "../src/layout/columns";
import { follow, isLegacy, legacyColumns, migrate, parseSaved, shown, tileView, touch, type LegacyLayout } from "../src/layout/follow";
import { FLOOR, GAP_PX, SPINE_PX, TERMINAL_CHROME, VIEWER_CHROME } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const T = 60 * cell.width + TERMINAL_CHROME.x;
const V = 640 + VIEWER_CHROME.x;
const agent = (id: string, pinned = false): LayoutTile => ({ id, type: "agent", pinned });
const shell = (id: string): LayoutTile => ({ id, type: "shell", pinned: false });
const viewer = (id: string): LayoutTile => ({ id, type: "viewer", pinned: false });
const col = (id: string, tiles: string[]): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null });
const row = (tiles: LayoutTile[], columns?: Column[]): Row => ({ tiles, columns: columns ?? tiles.map((t) => col("c" + t.id, [t.id])) });
const screen = (widths: number[], extra = 0): Screen => ({ width: widths.reduce((a, b) => a + b, 0) + GAP_PX * Math.max(0, widths.length - 1) + extra, height: 800, cell, floors: FLOOR });
const state = (s: Partial<ClientState> = {}): ClientState => ({ ...emptyState(), ...s });

describe("follow", () => {
  test("first open: nothing folded, focus on the agent tile, every column seen", () => {
    const r = row([shell("s"), agent("g"), shell("t")]);
    const s = follow(r, null, null, screen([T, T, SPINE_PX]));
    expect(s).toMatchObject({ focus: "g", folded: [], seen: ["cs", "cg", "ct"] });
    expect(s.autoFolded).toEqual(["ct"]);
  });

  test("nothing new: only settle, so it changes nothing twice", () => {
    const r = row([agent("g"), shell("a")]);
    const s0 = follow(r, null, null, screen([T, T]));
    expect(follow(r, r, s0, screen([T, T]))).toEqual(s0);
  });

  test("an agent's new column: shown when it fits, never focused", () => {
    const before = row([agent("g"), shell("a")]);
    const s0 = follow(before, null, null, screen([T, T, T]));
    const r = row([agent("g"), shell("c"), shell("a")]);
    const s = follow(r, before, { ...s0, focus: "a" }, screen([T, T, T]), { agents: new Set(["c"]) });
    expect(s).toMatchObject({ focus: "a", autoFolded: [], badged: [], seen: ["cg", "cc", "ca"] });
  });

  test("an agent's new column with no room: auto-folded with a badge, nothing else folds, the spine squeezes", () => {
    const before = row([agent("g"), shell("a")]);
    const s0 = { ...follow(before, null, null, screen([T, T])), focus: "a" };
    const r = row([agent("g"), shell("c"), shell("a")]);
    const s = follow(r, before, s0, screen([T, T]), { agents: new Set(["c"]) });
    expect(s).toMatchObject({ focus: "a", autoFolded: ["cc"], badged: ["c"], slack: SPINE_PX + GAP_PX });
  });

  test("another client's new column with no room: auto-folded without a badge", () => {
    const before = row([agent("g"), shell("a")]);
    const s0 = follow(before, null, null, screen([T, T]));
    const r = row([agent("g"), shell("a"), shell("o")]);
    const s = follow(r, before, s0, screen([T, T], SPINE_PX + GAP_PX));
    expect(s).toMatchObject({ autoFolded: ["co"], badged: [], slack: 0 });
  });

  test("an agent's tile another client dragged out to a new column with no room: auto-folded without a badge", () => {
    const before = row([agent("g"), shell("c"), shell("a")], [col("cg", ["g"]), col("cca", ["c", "a"])]);
    const s0 = { ...follow(before, null, null, screen([T, T])), focus: "a" };
    const r = row([agent("g"), shell("c"), shell("a")], [col("cg", ["g"]), col("cc", ["c"]), col("cca", ["a"])]);
    const s = follow(r, before, s0, screen([T, T]), { agents: new Set(["c"]) });
    expect(s).toMatchObject({ focus: "a", autoFolded: ["cc"], badged: [] });
  });

  test("the same from saved state, with no row from this session", () => {
    const before = row([agent("g"), shell("c"), shell("a")], [col("cg", ["g"]), col("cca", ["c", "a"])]);
    const s0 = { ...follow(before, null, null, screen([T, T])), focus: "a" };
    const r = row([agent("g"), shell("c"), shell("a")], [col("cg", ["g"]), col("cc", ["c"]), col("cca", ["a"])]);
    expect(follow(r, null, s0, screen([T, T]), { agents: new Set(["c"]) }).badged).toEqual([]);
  });

  test("a column holding a tile you just made is focused, and the farthest auto-folds for it", () => {
    const before = row([agent("g", true), shell("a"), shell("b")]);
    const s0 = { ...follow(before, null, null, screen([T, T, T])), focus: "a" };
    const r = row([agent("g", true), shell("a"), shell("n"), shell("b")]);
    const s = follow(r, before, s0, screen([T, T, T], SPINE_PX + GAP_PX), { mine: new Set(["n"]) }, 5);
    expect(s).toMatchObject({ focus: "n", autoFolded: ["cb"], used: { n: 5 } });
  });

  test("the focused tile gone (closed here or elsewhere): focus to the tile below in its column, else above", () => {
    const before = row([agent("g"), shell("a"), shell("b")], [col("cg", ["g"]), col("cab", ["a", "b"])]);
    const s0 = { ...follow(before, null, null, screen([T, T])), focus: "a" };
    const r = row([agent("g"), shell("b")], [col("cg", ["g"]), col("cab", ["b"])]);
    expect(follow(r, before, s0, screen([T, T])).focus).toBe("b");
  });

  test("the focused tile's column gone: focus to the nearest shown column, right first", () => {
    const before = row([agent("g"), shell("a"), shell("b")]);
    const s0 = { ...follow(before, null, null, screen([T, T, T])), focus: "a", used: { g: 9 } };
    const r = row([agent("g"), shell("b")]);
    expect(follow(r, before, s0, screen([T, T, T])).focus).toBe("b");
  });

  test("touch: a use without a focus move", () => {
    expect(touch(state({ focus: "a" }), "b", 7)).toMatchObject({ focus: "a", used: { b: 7 } });
  });
});

describe("shown: something new for the space's viewer", () => {
  const tiles = [agent("g", true), shell("a"), viewer("v")];
  const r = row(tiles);

  test("a shown viewer needs nothing", () => {
    const s = state({ focus: "a", seen: ["cg", "ca", "cv"] });
    expect(shown(r, s, screen([T, T, V]), tiles, "review")).toEqual({ state: s, open: null });
  });

  test("a review unfolds a viewer you folded when it fits, without taking focus", () => {
    const s = state({ focus: "a", folded: ["cv"] });
    const out = shown(r, s, screen([T, T, V]), tiles, "review");
    expect(out.state).toMatchObject({ folded: [], focus: "a" });
  });

  test("a review with no room: the folded viewer stays folded with a badge", () => {
    const s = state({ focus: "a", folded: ["cv"] });
    expect(shown(r, s, screen([T, T, SPINE_PX]), tiles, "review").state).toMatchObject({ folded: ["cv"], badged: ["v"] });
  });

  test("a plain artifact only badges a viewer on a spine", () => {
    const s = state({ focus: "a", folded: ["cv"] });
    expect(shown(r, s, screen([T, T, V]), tiles, "artifact").state).toMatchObject({ folded: ["cv"], badged: ["v"] });
  });

  test("no viewer: a review reopens one after the agent tile; an artifact does nothing", () => {
    const t2 = [agent("g", true), shell("a")];
    const r2 = row(t2);
    expect(shown(r2, state(), screen([T, T]), t2, "review").open).toEqual({ after: "g" });
    expect(shown(r2, state(), screen([T, T]), t2, "artifact").open).toBeNull();
    const shellSpace = [{ id: "s", type: "shell" as const, pinned: true }];
    expect(shown(row(shellSpace), state(), screen([T]), shellSpace, "review").open).toEqual({ after: "s" });
  });
});

describe("tileView", () => {
  test("columns by state, in tiles", () => {
    const r = row([agent("g"), shell("a"), shell("b"), shell("c")], [col("cg", ["g"]), col("cab", ["a", "b"]), col("cc", ["c"])]);
    expect(tileView(r, state({ folded: ["cab"], autoFolded: ["cc"], focus: "g" }))).toMatchObject({
      row: [["g"], ["a", "b"], ["c"]],
      shown: [["g"]],
      folded: ["a", "b"],
      autoFolded: ["c"],
      focus: "g",
    });
  });
});

describe("the old engine's saved layout", () => {
  const old = { columns: [["g"], ["a", "b"]], folded: ["d", "c"], badged: ["c"], focus: "a", used: { a: 3 }, widths: { g: 900 } };

  test("parseSaved tells the old layout from a state, and drops widths", () => {
    const l = parseSaved(old);
    expect(isLegacy(l)).toBe(true);
    expect(l).toEqual({ legacy: true, columns: [["g"], ["a", "b"]], folded: ["d", "c"], badged: ["c"], focus: "a", used: { a: 3 } });
    expect(parseSaved(JSON.parse(JSON.stringify(l)))).toEqual(l);
    const s = parseSaved({ folded: ["c1"], autoFolded: [], focus: "a", used: {}, badged: [], slack: 0, seen: ["c1"] });
    expect(isLegacy(s)).toBe(false);
    expect(parseSaved(null)).toEqual(emptyState());
  });

  test("legacyColumns: the old columns in row order, every other tile a column of its own", () => {
    const l = parseSaved(old) as LegacyLayout;
    expect(legacyColumns(l, ["g", "c", "a", "b", "d", "e"]).map((c) => [c.id, c.tiles])).toEqual([
      ["c-g", ["g"]],
      ["c-c", ["c"]],
      ["c-a", ["a", "b"]],
      ["c-d", ["d"]],
      ["c-e", ["e"]],
    ]);
    expect(legacyColumns(l, ["b", "g"]).map((c) => c.tiles)).toEqual([["b"], ["g"]]);
  });

  test("migrate: a column is folded if all its tiles were, in fold order; seen if all were known", () => {
    const l = parseSaved(old) as LegacyLayout;
    const columns = [col("x", ["g"]), col("y", ["a", "b"]), col("z", ["c"]), col("w", ["d"]), col("n", ["e"]), col("m", ["c", "a"])];
    expect(migrate(l, columns)).toEqual({ ...emptyState(), folded: ["w", "z"], focus: "a", used: { a: 3 }, badged: ["c"], seen: ["x", "y", "z", "w", "m"], seenTiles: ["g", "a", "b", "c", "d", "c", "a"] });
  });
});
