// Something new was shown for a space (ticket 22): what happens to its viewer tile here. A new
// review brings a folded or closed viewer back under rule 6 (an agent asked for it), never taking
// focus (rule 7) and never folding anything; a plain artifact only badges. Pure, no DOM.
import { describe, expect, test } from "vitest";
import { arrived } from "../src/layout/arrival";
import { emptyLayout, focus, fold, minHeight, minWidth, sync, type ClientLayout, type LayoutTile, type Screen } from "../src/layout/engine";
import { GAP_PX } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const agent = (id: string, pinned = true): LayoutTile => ({ id, type: "agent", pinned });
const shell = (id: string): LayoutTile => ({ id, type: "shell", pinned: false });
const viewer = (id: string): LayoutTile => ({ id, type: "viewer", pinned: false });
const A = minWidth("agent", cell);
const S = minWidth("shell", cell);
const V = minWidth("viewer", cell);
function screen(widths: number[]): Screen {
  return { width: widths.reduce((a, b) => a + b, 0) + GAP_PX * Math.max(0, widths.length - 1), height: minHeight(cell), cell };
}

/** The space laid out wide enough for every tile, then `v` folded by you, with focus on `on`. */
function folded(tiles: LayoutTile[], s: Screen, v: string, on: string): ClientLayout {
  const wide = screen(tiles.map((t) => minWidth(t.type, cell)));
  return focus(fold(sync(emptyLayout(), tiles, wide, 1000), v), on, 2000);
}

describe("a new review", () => {
  test("a visible viewer: nothing changes (its page follows the review itself)", () => {
    const tiles = [agent("a"), viewer("v")];
    const s = screen([A, V]);
    const l = focus(sync(emptyLayout(), tiles, s, 1000), "a", 2000);
    expect(arrived(l, tiles, s, "review", 3000)).toEqual({ layout: l, open: null });
  });

  test("a folded viewer that fits unfolds beside the agent; focus stays where it was, nothing folds", () => {
    const tiles = [agent("a"), viewer("v"), shell("b")];
    const s = screen([A, V, S]);
    const l = folded(tiles, s, "v", "b");
    expect(l.columns).toEqual([["a"], ["b"]]);
    const r = arrived(l, tiles, s, "review", 3000);
    expect(r.open).toBeNull();
    expect(r.layout.columns).toEqual([["a"], ["v"], ["b"]]);
    expect(r.layout.folded).toEqual([]);
    expect(r.layout.badged).toEqual([]);
    expect(r.layout.focus).toBe("b");
    // An agent's doing is not your use (rule 4).
    expect(r.layout.used.v).toBe(l.used.v);
  });

  test("a folded viewer with no room stays folded, badged; the other tiles stay as they are", () => {
    const tiles = [agent("a"), viewer("v"), shell("b")];
    const s = screen([A, S]);
    const l = folded(tiles, s, "v", "b");
    const r = arrived(l, tiles, s, "review", 3000);
    expect(r.open).toBeNull();
    expect(r.layout.columns).toEqual([["a"], ["b"]]);
    expect(r.layout.folded).toEqual(["v"]);
    expect(r.layout.badged).toEqual(["v"]);
    expect(r.layout.focus).toBe("b");
  });

  test("a folded viewer whose agent you folded too stays folded with it, badged", () => {
    const tiles = [agent("a", false), viewer("v"), shell("b")];
    const s = screen([A, V, S]);
    const l = fold(folded(tiles, s, "v", "b"), "a");
    const r = arrived(l, tiles, s, "review", 3000);
    expect(r.layout.columns).toEqual([["b"]]);
    expect(r.layout.badged).toEqual(["v"]);
  });

  test("a viewer you closed: one opens again right after the agent, and the engine places it as an agent's tile", () => {
    const tiles = [agent("a"), shell("b")];
    const s = screen([A, V, S]);
    const l = focus(sync(emptyLayout(), tiles, s, 1000), "b", 2000);
    const r = arrived(l, tiles, s, "review", 3000);
    expect(r).toEqual({ layout: l, open: { after: "a" } });
    // The new tile, as the doc then has it: rule 6's placement next to its anchor, the agent.
    const now = [agent("a"), viewer("n"), shell("b")];
    const placed = sync(r.layout, now, s, 4000, { n: "agent" }, { n: "a" });
    expect(placed.columns).toEqual([["a"], ["n"], ["b"]]);
    expect(placed.focus).toBe("b");
    expect(placed.badged).toEqual([]);
    // No room: it opens folded with a badge, and nothing else moves.
    const narrow = screen([A, S]);
    const tight = sync(r.layout, now, narrow, 4000, { n: "agent" }, { n: "a" });
    expect(tight.columns).toEqual([["a"], ["b"]]);
    expect(tight.folded).toEqual(["n"]);
    expect(tight.badged).toEqual(["n"]);
    expect(tight.focus).toBe("b");
  });

  test("a space with no agent tile reopens its viewer at the end of the row", () => {
    const tiles = [shell("b")];
    const s = screen([S, V]);
    const l = sync(emptyLayout(), tiles, s, 1000);
    expect(arrived(l, tiles, s, "review", 3000).open).toEqual({ after: null });
  });

  test("a shell space (ticket 21: its pinned shell tile, no agent) brings its viewer back beside that shell", () => {
    const own: LayoutTile = { id: "sh", type: "shell", pinned: true };
    const tiles = [own, shell("b")];
    const s = screen([S, V, S]);
    const l = focus(sync(emptyLayout(), tiles, s, 1000), "b", 2000);
    const r = arrived(l, tiles, s, "review", 3000);
    expect(r.open).toEqual({ after: "sh" });
    const placed = sync(r.layout, [own, viewer("n"), shell("b")], s, 4000, { n: "agent" }, { n: "sh" });
    expect(placed.columns).toEqual([["sh"], ["n"], ["b"]]);
    expect(placed.focus).toBe("b");
    // A folded one unfolds beside it too.
    const withViewer = [own, viewer("v"), shell("b")];
    const f = folded(withViewer, s, "v", "b");
    expect(arrived(f, withViewer, s, "review", 3000).layout.columns).toEqual([["sh"], ["v"], ["b"]]);
  });

  test("with two viewers, one of them visible is enough; else the first folded one comes back", () => {
    const tiles = [agent("a"), viewer("v"), viewer("w")];
    const s = screen([A, V]);
    const one = folded(tiles, screen([A, V, V]), "w", "a");
    expect(arrived(one, tiles, s, "review", 3000).layout).toBe(one);
    const both = fold(folded(tiles, s, "w", "a"), "v");
    const r = arrived(both, tiles, s, "review", 3000);
    expect(r.layout.columns).toEqual([["a"], ["v"]]);
    expect(r.layout.folded).toEqual(["w"]);
  });
});

test("a viewer an artifact badged, then brought back by a review: visible, so no longer badged", () => {
  const tiles = [agent("a"), viewer("v")];
  const s = screen([A, V]);
  const badged = arrived(folded(tiles, s, "v", "a"), tiles, s, "artifact", 3000).layout;
  expect(badged.badged).toEqual(["v"]);
  const r = arrived(badged, tiles, s, "review", 4000).layout;
  expect(r.columns).toEqual([["a"], ["v"]]);
  expect(r.badged).toEqual([]);
});

describe("a plain artifact (no review)", () => {
  test("a folded viewer gets a badge, and stays folded", () => {
    const tiles = [agent("a"), viewer("v")];
    const s = screen([A, V]);
    const l = folded(tiles, s, "v", "a");
    const r = arrived(l, tiles, s, "artifact", 3000);
    expect(r.open).toBeNull();
    expect(r.layout.columns).toEqual([["a"]]);
    expect(r.layout.folded).toEqual(["v"]);
    expect(r.layout.badged).toEqual(["v"]);
  });

  test("a visible viewer, or none: nothing changes here", () => {
    const tiles = [agent("a"), viewer("v")];
    const s = screen([A, V]);
    const l = sync(emptyLayout(), tiles, s, 1000);
    expect(arrived(l, tiles, s, "artifact", 3000)).toEqual({ layout: l, open: null });
    const none = sync(emptyLayout(), [agent("a")], s, 1000);
    expect(arrived(none, [agent("a")], s, "artifact", 3000)).toEqual({ layout: none, open: null });
  });
});
