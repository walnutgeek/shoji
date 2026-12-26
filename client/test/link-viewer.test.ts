// Which viewer a terminal's artifact link opens in (ticket 45): the space's one viewer, the one
// used last of several, or a new one next to the terminal; a viewer on a spine unfolds, focused.
import { describe, expect, test } from "vitest";
import { emptyState, type ClientState, type Column, type LayoutTile, type Row, type Screen } from "../src/layout/columns";
import { viewerForLink } from "../src/layout/link-viewer";
import { FLOOR, GAP_PX, SPINE_PX, TERMINAL_CHROME, VIEWER_CHROME } from "../src/layout/limits";

const cell = { width: 8, height: 16 };
const T = 60 * cell.width + TERMINAL_CHROME.x;
const V = 640 + VIEWER_CHROME.x;
const agent = (id: string): LayoutTile => ({ id, type: "agent", pinned: false });
const shell = (id: string): LayoutTile => ({ id, type: "shell", pinned: false });
const viewer = (id: string): LayoutTile => ({ id, type: "viewer", pinned: false });
const col = (id: string, tiles: string[]): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null });
const row = (tiles: LayoutTile[], columns?: Column[]): Row => ({ tiles, columns: columns ?? tiles.map((t) => col("c" + t.id, [t.id])) });
const screen = (widths: number[]): Screen => ({ width: widths.reduce((a, b) => a + b, 0) + GAP_PX * Math.max(0, widths.length - 1), height: 800, cell, floors: FLOOR });
const state = (s: Partial<ClientState> = {}): ClientState => ({ ...emptyState(), ...s });

describe("viewerForLink", () => {
  test("one viewer: that one, focused", () => {
    const r = row([agent("g"), shell("s"), viewer("v")]);
    const out = viewerForLink(r, state({ focus: "s" }), screen([T, T, V]), "s", 5);
    expect(out).toMatchObject({ kind: "use", viewer: "v", state: { focus: "v", used: { v: 5 } } });
  });

  test("two viewers: the one used last, wherever it is", () => {
    const r = row([agent("g"), viewer("v1"), shell("s"), viewer("v2")]);
    const s = state({ focus: "s", used: { v1: 3, v2: 2, s: 4 } });
    expect(viewerForLink(r, s, screen([T, V, T, V]), "s", 9)).toMatchObject({ kind: "use", viewer: "v1" });
    expect(viewerForLink(r, { ...s, used: { v1: 3, v2: 7 } }, screen([T, V, T, V]), "s", 9)).toMatchObject({ kind: "use", viewer: "v2" });
  });

  test("two viewers neither used yet: the first in row order, a stacked one in its column's place", () => {
    const r = row([agent("g"), shell("s"), viewer("v1"), viewer("v2")], [col("cg", ["g"]), col("cs", ["s", "v2"]), col("cv", ["v1"])]);
    expect(viewerForLink(r, state({ focus: "s" }), screen([T, T, V]), "s", 1)).toMatchObject({ kind: "use", viewer: "v2" });
  });

  test("none: add one right of the terminal's column, not the focused one's", () => {
    const r = row([agent("g"), shell("s"), shell("t")]);
    expect(viewerForLink(r, state({ focus: "t" }), screen([T, T, T]), "s", 1)).toEqual({ kind: "add", afterColumn: "cs" });
  });

  test("a viewer you folded unfolds and is focused", () => {
    const r = row([agent("g"), shell("s"), viewer("v")]);
    const out = viewerForLink(r, state({ focus: "s", folded: ["cv"] }), screen([T, T, V]), "s", 1);
    expect(out.kind === "use" && out.state).toMatchObject({ focus: "v", folded: [], autoFolded: [] });
  });

  test("an auto-folded viewer unfolds and is focused; the farthest column auto-folds for it", () => {
    const r = row([agent("g"), shell("s"), viewer("v")]);
    // Room for two: the viewer was auto-folded, with focus on s.
    const out = viewerForLink(r, state({ focus: "s", autoFolded: ["cv"] }), screen([T, V, SPINE_PX]), "s", 1);
    expect(out.kind === "use" && out.state).toMatchObject({ focus: "v", folded: [], autoFolded: ["cg"] });
  });
});
