// The `shoji` doc's shape and the changes made to it: pure, no hc.
import { describe, expect, test } from "vitest";
import { addSpace, addTile, emptyDoc, parseDoc, removeTile, SCHEMA, setPinned, type ShojiDoc } from "../src/space/doc";

const space = { id: "s1", dir: "/home/u/w/app", project: "app", agent: "claude" as const };

describe("the shoji doc", () => {
  test("a doc never written reads as no spaces", () => {
    expect(parseDoc(null)).toEqual({ schema: SCHEMA, spaces: [], unplaced: [] });
  });

  test("spaces and their tiles round-trip through JSON", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = addTile(doc, "s1", { id: "b", type: "shell", terminal: "t2", pinned: false });
    const back = parseDoc(JSON.parse(JSON.stringify(doc)));
    expect(back).toEqual(doc);
    expect(back.spaces[0]).toEqual({
      ...space,
      tiles: [
        { id: "a", type: "agent", terminal: "t1", order: 0, pinned: true },
        { id: "b", type: "shell", terminal: "t2", order: 1, pinned: false },
      ],
    });
  });

  test("a new tile goes after the last one, even when earlier ones were closed", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = addTile(doc, "s1", { id: "b", type: "shell", terminal: "t2", pinned: false });
    doc = removeTile(doc, "s1", "b");
    doc = addTile(doc, "s1", { id: "c", type: "shell", terminal: "t3", pinned: false });
    expect(doc.spaces[0]!.tiles.map((t) => [t.id, t.order])).toEqual([["a", 0], ["c", 1]]);
  });

  test("changes leave the doc they were given alone", () => {
    const before = addSpace(emptyDoc(), { ...space, tiles: [] });
    const json = JSON.stringify(before);
    addTile(before, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    removeTile(before, "s1", "a");
    expect(JSON.stringify(before)).toBe(json);
  });

  test("changes to a space or tile that is not there change nothing", () => {
    const doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    expect(addTile(doc, "gone", { id: "a", type: "shell", terminal: "t1", pinned: false })).toEqual(doc);
    expect(removeTile(doc, "s1", "gone")).toEqual(doc);
  });

  test("malformed spaces and tiles are dropped, not fatal", () => {
    const doc = parseDoc({
      schema: 1,
      spaces: [
        "junk",
        { id: "s1", dir: "/d", project: "d", agent: "claude", tiles: [{ id: "a", type: "agent", terminal: "t1", order: 0, pinned: true }, { id: 5 }] },
        { id: "s2", dir: "/e", project: "e", agent: "emacs", tiles: [] },
      ],
    });
    expect(doc.spaces.map((s) => s.id)).toEqual(["s1"]);
    expect(doc.spaces[0]!.tiles.map((t) => t.id)).toEqual(["a"]);
  });

  test("fields a newer client added are kept through this client's changes", () => {
    const raw = {
      schema: 1,
      future: { x: 1 },
      spaces: [{ id: "s1", dir: "/d", project: "d", agent: "pi", color: "red", tiles: [{ id: "a", type: "agent", terminal: "t1", order: 0, pinned: true, badge: 2 }] }],
      unplaced: ["t9"],
    };
    const doc = addTile(parseDoc(raw), "s1", { id: "b", type: "shell", terminal: "t2", pinned: false });
    const out = JSON.parse(JSON.stringify(doc)) as ShojiDoc & Record<string, unknown>;
    expect(out.future).toEqual({ x: 1 });
    expect(out.unplaced).toEqual(["t9"]);
    expect(out.spaces[0]).toMatchObject({ color: "red" });
    expect(out.spaces[0]!.tiles[0]).toMatchObject({ badge: 2 });
  });

  test("a tile added after another goes right after it in the row; the rest move along", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = addTile(doc, "s1", { id: "b", type: "shell", terminal: "t2", pinned: false });
    doc = addTile(doc, "s1", { id: "n", type: "shell", terminal: "t3", pinned: false }, "a");
    expect(doc.spaces[0]!.tiles.map((t) => [t.id, t.order])).toEqual([["a", 0], ["n", 1], ["b", 2]]);
    // After a tile that is gone (closed meanwhile by another client): at the end.
    doc = addTile(doc, "s1", { id: "m", type: "shell", terminal: "t4", pinned: false }, "gone");
    expect(doc.spaces[0]!.tiles.map((t) => t.id)).toEqual(["a", "n", "b", "m"]);
  });

  test("pinning and unpinning a tile", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "b", type: "shell", terminal: "t2", pinned: false });
    doc = setPinned(doc, "s1", "b", true);
    expect(doc.spaces[0]!.tiles[0]!.pinned).toBe(true);
    expect(setPinned(doc, "s1", "b", true)).toBe(doc);
    expect(setPinned(doc, "s1", "b", false).spaces[0]!.tiles[0]!.pinned).toBe(false);
  });
});
