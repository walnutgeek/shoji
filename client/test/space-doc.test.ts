// The `shoji` doc's shape and the changes made to it: pure, no hc.
import { describe, expect, test } from "vitest";
import { addSpace, addTile, addTileColumn, adoptColumns, clearWidthLimits, columnUnit, emptyDoc, isNewerDoc, moveColumn, moveTile, parseDoc, placeTerminals, placeUnplaced, removeSpace, removeTile, renameSpace, restartTile, SCHEMA, setHeights, setPinned, setWidthLimits, BASE_AGENTS, spaceColumns, spaceEntry, spaceName, type BoxTerminal, type Column, type ShojiDoc, type TerminalTile } from "../src/space/doc";

const space = { id: "s1", dir: "/home/u/w/app", project: "app", agent: "claude" as const };

describe("the shoji doc", () => {
  test("a doc never written reads as no spaces", () => {
    expect(parseDoc(null)).toEqual({ schema: 1, spaces: [], unplaced: [] });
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

  test("a space is named after its project until renamed; a blank name goes back to the project", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    expect(spaceName(doc.spaces[0]!)).toBe("app");
    doc = renameSpace(doc, "s1", "  frontend  ");
    expect(doc.spaces[0]!.name).toBe("frontend");
    expect(spaceName(doc.spaces[0]!)).toBe("frontend");
    // The project, which the viewer filters by, never changes with the name.
    expect(doc.spaces[0]!.project).toBe("app");
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    doc = renameSpace(doc, "s1", " ");
    expect(doc.spaces[0]).not.toHaveProperty("name");
    expect(spaceName(doc.spaces[0]!)).toBe("app");
    expect(renameSpace(doc, "nope", "x")).toBe(doc);
  });

  test("a name that isn't a string is dropped when read", () => {
    expect(parseDoc({ schema: 1, spaces: [{ ...space, name: 7, tiles: [] }] }).spaces[0]).not.toHaveProperty("name");
  });

  test("removing a space removes it and its tiles, and leaves the others in order", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addSpace(doc, { ...space, id: "s2", tiles: [] });
    doc = addSpace(doc, { ...space, id: "s3", tiles: [] });
    doc = addTile(doc, "s2", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = removeSpace(doc, "s2");
    expect(doc.spaces.map((s) => s.id)).toEqual(["s1", "s3"]);
    expect(removeSpace(doc, "nope")).toBe(doc);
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
        { id: "s2", dir: "/e", project: "e", agent: null, tiles: [] },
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

describe("viewer tiles", () => {
  test("a viewer tile has no terminal, and round-trips through JSON", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = addTile(doc, "s1", { id: "v", type: "viewer", pinned: false });
    expect(doc.spaces[0]!.tiles[1]).toEqual({ id: "v", type: "viewer", order: 1, pinned: false });
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });

  test("a viewer tile that names a terminal reads without it; an unknown tile type is dropped", () => {
    const doc = parseDoc({
      schema: 1,
      spaces: [{ id: "s1", dir: "/d", project: "d", agent: "pi", tiles: [{ id: "v", type: "viewer", terminal: "t1", order: 0, pinned: false }, { id: "z", type: "zork", order: 1, pinned: false }] }],
    });
    expect(doc.spaces[0]!.tiles).toEqual([{ id: "v", type: "viewer", order: 0, pinned: false }]);
  });

  test("placing terminals never drops, duplicates or moves a viewer tile, and a child goes after its parent past it", () => {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = addTile(doc, "s1", { id: "v", type: "viewer", pinned: false });
    doc = addTile(doc, "s1", { id: "w", type: "viewer", pinned: false });
    const terms: BoxTerminal[] = [{ terminal: "t1", parent: null, live: true, agent: true }];
    expect(placeTerminals(doc, terms, () => "x")).toBe(doc);
    let n = 0;
    const out = placeTerminals(doc, [...terms, { terminal: "t2", parent: "t1", live: true, agent: false }, { terminal: "t3", parent: "t1", live: true, agent: false }, { terminal: "t4", parent: null, live: true, agent: false }], () => `n${++n}`);
    expect(out.spaces[0]!.tiles.map((t) => t.id)).toEqual(["a", "n1", "n2", "v", "w"]);
    expect(out.unplaced).toEqual(["t4"]);
    expect(placeTerminals(out, [...terms, { terminal: "t2", parent: "t1", live: true, agent: false }, { terminal: "t3", parent: "t1", live: true, agent: false }, { terminal: "t4", parent: null, live: true, agent: false }], () => "y")).toBe(out);
    expect(placeUnplaced(out, "t4", "s1", { id: "m", type: "shell" }, "w").spaces[0]!.tiles.map((t) => t.id)).toEqual(["a", "n1", "n2", "v", "w", "m"]);
  });
});

describe("terminals agents start, and the unplaced list", () => {
  /** Space s1 with the agent a on t1 and a shell b on t2; s2 with its agent on t3. */
  function box(): ShojiDoc {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = addTile(doc, "s1", { id: "b", type: "shell", terminal: "t2", pinned: false });
    doc = addSpace(doc, { ...space, id: "s2", tiles: [] });
    return addTile(doc, "s2", { id: "x", type: "agent", terminal: "t3", pinned: true });
  }
  const term = (terminal: string, parent: string | null = null, more: Partial<BoxTerminal> = {}): BoxTerminal => ({ terminal, parent, live: true, agent: false, ...more });
  const known = [term("t1"), term("t2"), term("t3")];
  let n = 0;
  const newId = () => `n${++n}`;
  const row = (doc: ShojiDoc, s = "s1") => doc.spaces.find((x) => x.id === s)!.tiles.map((t) => [(t as TerminalTile).terminal, t.order]);

  test("a terminal started from a tile's terminal joins that tile's space right after it, unpinned", () => {
    const doc = placeTerminals(box(), [...known, term("t5", "t1")], newId);
    expect(row(doc)).toEqual([["t1", 0], ["t5", 1], ["t2", 2]]);
    expect(doc.spaces[0]!.tiles[1]).toMatchObject({ type: "shell", pinned: false, id: expect.any(String) });
    expect(row(doc, "s2")).toEqual([["t3", 0]]);
    expect(doc.unplaced).toEqual([]);
  });

  test("one that runs an agent's program is an agent tile", () => {
    const doc = placeTerminals(box(), [...known, term("t5", "t3", { agent: true })], newId);
    expect(doc.spaces[1]!.tiles.map((t) => [(t as TerminalTile).terminal, t.type, t.pinned])).toEqual([["t3", "agent", true], ["t5", "agent", false]]);
    // Which entry isn't known, and the doc says so: once its terminal is gone, nothing else tells it was started by another.
    expect(doc.spaces[1]!.tiles[1]).toMatchObject({ entry: null });
  });

  test("siblings keep the order they started in; a child of a child goes right after its parent", () => {
    const doc = placeTerminals(box(), [...known, term("t5", "t1"), term("t6", "t1"), term("t7", "t5"), term("t10", "t1")], newId);
    expect(row(doc).map(([t]) => t)).toEqual(["t1", "t5", "t7", "t6", "t10", "t2"]);
  });

  test("a parent that only just joined brings its children along in the same change; so does one added from the unplaced list", () => {
    expect(row(placeTerminals(box(), [...known, term("t7", "t5"), term("t5", "t2")], newId)).map(([t]) => t)).toEqual(["t1", "t2", "t5", "t7"]);
    let doc = placeTerminals(box(), [...known, term("t8"), term("t9", "t8")], newId);
    expect(doc.unplaced).toEqual(["t8", "t9"]);
    doc = placeUnplaced(doc, "t8", "s2", { id: "mine", type: "shell" });
    doc = placeTerminals(doc, [...known, term("t8"), term("t9", "t8")], newId);
    expect(row(doc, "s2").map(([t]) => t)).toEqual(["t3", "t8", "t9"]);
    expect(doc.unplaced).toEqual([]);
  });

  test("a live terminal with no parent in any space goes into the unplaced list, once", () => {
    const terms = [...known, term("t8"), term("t9", "t8"), term("t11", "t404")];
    const doc = placeTerminals(box(), terms, newId);
    expect(doc.unplaced).toEqual(["t8", "t9", "t11"]);
    expect(doc.spaces).toEqual(box().spaces);
    expect(placeTerminals(doc, terms, newId)).toBe(doc);
  });

  test("not while it is settling (a client may be about to add it as a tile), and not once finished", () => {
    const doc = placeTerminals(box(), [...known, term("t8", null, { settling: true }), term("t9", null, { live: false })], newId);
    expect(doc.unplaced).toEqual([]);
  });

  test("a finished terminal an agent started still joins its parent's space, showing how it ended", () => {
    expect(row(placeTerminals(box(), [...known, term("t5", "t1", { live: false })], newId)).map(([t]) => t)).toEqual(["t1", "t5", "t2"]);
  });

  test("entries for terminals now gone, finished, or in a space are dropped", () => {
    const doc = { ...box(), unplaced: ["t2", "t8", "t9", "t12"] };
    expect(placeTerminals(doc, [...known, term("t8"), term("t9", null, { live: false })], newId).unplaced).toEqual(["t8"]);
  });

  test("with nothing to change, the doc comes back as it was", () => {
    const doc = box();
    expect(placeTerminals(doc, known, newId)).toBe(doc);
  });

  test("adding an unplaced terminal to a space by hand: after the given tile, and out of the list", () => {
    const doc = { ...box(), unplaced: ["t8", "t9"] };
    const out = placeUnplaced(doc, "t9", "s1", { id: "mine", type: "shell" }, "a");
    expect(out.spaces[0]!.tiles.map((t) => [t.id, (t as TerminalTile).terminal, t.pinned])).toEqual([["a", "t1", true], ["mine", "t9", false], ["b", "t2", false]]);
    expect(out.unplaced).toEqual(["t8"]);
    expect(placeUnplaced(doc, "t9", "s1", { id: "mine", type: "agent", entry: null }).spaces[0]!.tiles.at(-1)).toMatchObject({ id: "mine", entry: null });
    // Already in a space (another client was first), or no such space: nothing changes.
    expect(placeUnplaced(out, "t9", "s2", { id: "again", type: "shell" })).toBe(out);
    expect(placeUnplaced(doc, "t9", "nope", { id: "m", type: "shell" })).toBe(doc);
  });
});

describe("starting a finished tile again: a new terminal under the same tile", () => {
  const col = { id: "c1", tiles: ["a", "b"], heights: [0.3, 0.7], min: { value: 90, unit: "cells" as const }, max: null };
  function box(): ShojiDoc {
    const tiles = [
      { id: "a", type: "agent" as const, terminal: "t1", order: 0, pinned: true, entry: "ultra", badge: 2 },
      { id: "b", type: "shell" as const, terminal: "t2", order: 1, pinned: false },
    ];
    return adoptColumns(addSpace(emptyDoc(), { ...space, tiles }), "s1", [col]);
  }

  test("only the terminal changes: id, place, pin, entry, column and unknown fields stay", () => {
    const doc = restartTile(box(), "a", "t1", "t9");
    expect(doc.spaces[0]!.tiles).toEqual([{ id: "a", type: "agent", terminal: "t9", replaced: "t1", order: 0, pinned: true, entry: "ultra", badge: 2 }, box().spaces[0]!.tiles[1]]);
    expect(doc.spaces[0]!.columns).toEqual([col]);
    expect(doc.schema).toBe(box().schema);
  });

  test("the first one wins: a tile no longer on the terminal that finished is left alone; so is one gone, or a viewer", () => {
    const won = restartTile(box(), "a", "t1", "t9");
    expect(restartTile(won, "a", "t1", "t10")).toBe(won);
    expect(restartTile(won, "gone", "t1", "t10")).toBe(won);
    const viewer = addTile(box(), "s1", { id: "v", type: "viewer", pinned: false });
    expect(restartTile(viewer, "v", "t1", "t10")).toBe(viewer);
  });

  test("the old terminal, until it is removed, isn't placed again as its parent's tile; a live one of that address is", () => {
    const doc = restartTile(box(), "b", "t2", "t9");
    const at = (live: boolean): BoxTerminal[] => [
      { terminal: "t1", parent: null, live: true, agent: true },
      { terminal: "t9", parent: null, live: true, agent: false },
      { terminal: "t2", parent: "t1", live, agent: false },
    ];
    expect(placeTerminals(doc, at(false), () => "n")).toBe(doc);
    expect(placeTerminals(doc, at(true), () => "n").spaces[0]!.tiles).toHaveLength(3);
  });
});

describe("shell spaces (ticket 21)", () => {
  test("a space whose agent is shell round-trips, and has no agent kind", () => {
    const doc = addSpace(emptyDoc(), { ...space, agent: "shell", tiles: [{ id: "a", type: "shell", terminal: "t1", order: 0, pinned: true }] });
    const back = parseDoc(JSON.parse(JSON.stringify(doc)));
    expect(back).toEqual(doc);
    expect(back.spaces[0]!.agent).toBe("shell");
    expect(spaceEntry(back.spaces[0]!)).toBeNull();
    expect(spaceEntry({ agent: "pi" })).toBe("pi");
    expect(BASE_AGENTS).toEqual(["claude", "pi"]);
  });

  test("a doc gets schema 2 while it holds a shell space (older clients then refuse to write it)", () => {
    expect(emptyDoc().schema).toBe(1);
    expect(parseDoc({ spaces: [] }).schema).toBe(1);
    const agents = addSpace(emptyDoc(), { ...space, tiles: [] });
    expect(agents.schema).toBe(1);
    const shell = addSpace(agents, { ...space, id: "s2", agent: "shell", tiles: [] });
    expect(shell.schema).toBe(2);
    // Removing another space keeps it at 2.
    expect(removeSpace(shell, "s1").schema).toBe(2);
  });

  test("removing the last shell space drops the doc back to schema 1, so older clients can write it again", () => {
    const two = addSpace(addSpace(addSpace(emptyDoc(), { ...space, tiles: [] }), { ...space, id: "s2", agent: "shell", tiles: [] }), { ...space, id: "s3", agent: "shell", tiles: [] });
    const one = removeSpace(two, "s2");
    expect(one.schema).toBe(2);
    expect(removeSpace(one, "s3").schema).toBe(1);
    expect(removeSpace(removeSpace(one, "s3"), "s1").schema).toBe(1);
  });

  test("a space of a kind this client doesn't know keeps schema 2 (a schema 1 client would drop it)", () => {
    const doc = parseDoc({ schema: 2, spaces: [{ ...space, agent: "codex", tiles: [] }, { ...space, id: "s2", agent: "shell", tiles: [] }], unplaced: [] });
    expect(removeSpace(doc, "s2").schema).toBe(2);
  });

  test("a doc of a schema newer than this client's is never lowered, and reads as newer", () => {
    const doc = parseDoc({ schema: 4, spaces: [{ ...space, id: "s2", agent: "shell", tiles: [] }], unplaced: [] });
    expect(removeSpace(doc, "s2").schema).toBe(4);
    expect(isNewerDoc(doc)).toBe(true);
    expect(isNewerDoc(parseDoc({ schema: 2, spaces: [] }))).toBe(false);
    expect(isNewerDoc(emptyDoc())).toBe(false);
  });

  test("any agent name is kept, not dropped, and is the space's entry; a non-string agent drops the space", () => {
    const doc = parseDoc({ schema: 2, spaces: [{ ...space, agent: "codex", tiles: [] }, { ...space, id: "s2", agent: 7, tiles: [] }], unplaced: [] });
    expect(doc.spaces.map((s) => s.id)).toEqual(["s1"]);
    expect(doc.spaces[0]!.agent).toBe("codex");
    expect(spaceEntry(doc.spaces[0]!)).toBe("codex");
  });
});

describe("a space's agent is an entry name (ticket 27)", () => {
  test("a space using a default name (claude, pi) looks exactly as before and keeps the doc at schema 1", () => {
    const doc = addSpace(addSpace(emptyDoc(), { ...space, agent: "claude", tiles: [] }), { ...space, id: "s2", agent: "pi", tiles: [] });
    expect(doc.schema).toBe(1);
    expect(JSON.parse(JSON.stringify(doc)).spaces.map((s: { agent: string }) => s.agent)).toEqual(["claude", "pi"]);
  });

  test("a space of another entry (claude-ultra) raises the doc to schema 2, as a shell space does: a schema 1 client would drop it", () => {
    const doc = addSpace(addSpace(emptyDoc(), { ...space, tiles: [] }), { ...space, id: "s2", agent: "claude-ultra", tiles: [] });
    expect(doc.schema).toBe(2);
    expect(parseDoc(JSON.parse(JSON.stringify(doc))).spaces[1]!.agent).toBe("claude-ultra");
    expect(spaceEntry(doc.spaces[1]!)).toBe("claude-ultra");
    // Gone again: back to 1.
    expect(removeSpace(doc, "s2").schema).toBe(1);
    // A shell space left keeps it at 2.
    const both = addSpace(doc, { ...space, id: "s3", agent: "shell", tiles: [] });
    expect(removeSpace(both, "s2").schema).toBe(2);
  });
});

describe("columns (schema 3, predictable layout ticket 02)", () => {
  /** Space s1: agent a (t1), viewer v, shell b (t2), shell c (t3), in that row order; no columns stored. */
  function four(): ShojiDoc {
    let doc = addSpace(emptyDoc(), { ...space, tiles: [] });
    doc = addTile(doc, "s1", { id: "a", type: "agent", terminal: "t1", pinned: true });
    doc = addTile(doc, "s1", { id: "v", type: "viewer", pinned: false });
    doc = addTile(doc, "s1", { id: "b", type: "shell", terminal: "t2", pinned: false });
    return addTile(doc, "s1", { id: "c", type: "shell", terminal: "t3", pinned: false });
  }
  const col = (id: string, tiles: string[], more: Partial<Column> = {}): Column => ({ id, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null, ...more });
  const s1 = (doc: ShojiDoc) => doc.spaces[0]!;
  const shape = (doc: ShojiDoc) => spaceColumns(s1(doc)).map((c) => c.tiles);
  const rowOrder = (doc: ShojiDoc) => s1(doc).tiles.map((t) => [t.id, t.order]);
  /** four() with columns stored: [a] [v] [b, c]. */
  const stacked = () => adoptColumns(four(), "s1", [col("ca", ["a"]), col("cv", ["v"]), col("cbc", ["b", "c"])]);
  const raw3 = (columns: unknown) => {
    const raw = JSON.parse(JSON.stringify(four()));
    raw.schema = 3;
    raw.spaces[0].columns = columns;
    return raw;
  };

  describe("reading", () => {
    test("a space without columns reads as one column per tile in row order, in memory only", () => {
      const doc = four();
      expect(spaceColumns(s1(doc))).toEqual([col("c-a", ["a"]), col("c-v", ["v"]), col("c-b", ["b"]), col("c-c", ["c"])]);
      expect(s1(doc)).not.toHaveProperty("columns");
      expect(JSON.parse(JSON.stringify(doc)).spaces[0]).not.toHaveProperty("columns");
      expect(doc.schema).toBe(1);
    });

    test("stored columns round-trip through JSON, and the tiles' order follows them", () => {
      const doc = stacked();
      expect(s1(doc).columns).toEqual([col("ca", ["a"]), col("cv", ["v"]), col("cbc", ["b", "c"])]);
      expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
      const moved = adoptColumns(four(), "s1", [col("cbc", ["c", "b"]), col("ca", ["a", "v"])]);
      expect(rowOrder(moved)).toEqual([["c", 0], ["b", 1], ["a", 2], ["v", 3]]);
    });

    test("unknown tiles are dropped, a tile in two columns stays in the first, a tile in none gets its own column at the end", () => {
      const doc = parseDoc(
        raw3([
          { id: "x", tiles: ["ghost", "b"], heights: [0.5, 0.5], min: null, max: null },
          { id: "y", tiles: ["a", "b", "v"], heights: [0.2, 0.3, 0.5], min: null, max: null },
          { id: "z", tiles: ["ghost"], heights: [1], min: null, max: null },
        ]),
      );
      expect(s1(doc).columns).toEqual([
        { id: "x", tiles: ["b"], heights: [1], min: null, max: null },
        { id: "y", tiles: ["a", "v"], heights: [0.2 / 0.7, 0.5 / 0.7], min: null, max: null },
        col("c-c", ["c"]),
      ]);
      expect(rowOrder(doc)).toEqual([["b", 0], ["a", 1], ["v", 2], ["c", 3]]);
    });

    test("malformed columns, heights and limits are mended, not fatal; a column's unknown fields are kept", () => {
      const doc = parseDoc(
        raw3([
          "junk",
          { id: 7, tiles: ["a"] },
          { id: "y", tiles: ["a", 5, "v"], heights: [1], min: { value: 100, unit: "cells" }, max: { value: -3, unit: "px" }, colour: "red" },
          { id: "y", tiles: ["b"], heights: [1], min: null, max: null },
          { id: "w", tiles: ["c", "b"], heights: [0, 2], min: { value: 900, unit: "furlongs" }, max: null },
        ]),
      );
      expect(s1(doc).columns).toEqual([
        { id: "y", tiles: ["a", "v"], heights: [0.5, 0.5], min: { value: 100, unit: "cells" }, max: null, colour: "red" },
        col("w", ["c", "b"]),
      ]);
    });

    test("a column holds at most 3 tiles: the rest get their own columns", () => {
      expect(shape(parseDoc(raw3([{ id: "x", tiles: ["a", "v", "b", "c"], heights: [1, 1, 1, 1], min: null, max: null }])))).toEqual([["a", "v", "b"], ["c"]]);
    });

    test("columns that aren't a list read as none stored", () => {
      expect(s1(parseDoc(raw3("nope")))).not.toHaveProperty("columns");
    });
  });

  describe("schema", () => {
    test("this client knows schema 3; a doc is raised to 3 when a space's columns are first written, and never lowered", () => {
      expect(SCHEMA).toBe(3);
      expect(four().schema).toBe(1);
      const doc = stacked();
      expect(doc.schema).toBe(3);
      const shell = adoptColumns(addSpace(emptyDoc(), { ...space, agent: "shell", tiles: [{ id: "a", type: "shell", terminal: "t1", order: 0, pinned: true }] }), "s1", [col("c", ["a"])]);
      expect(shell.schema).toBe(3);
      // Removing the last shell space, or every space, never lowers it.
      expect(removeSpace(shell, "s1").schema).toBe(3);
      expect(removeSpace(doc, "s1").schema).toBe(3);
    });

    test("a schema 2 client refuses to write a schema 3 doc, and this client one of schema 4", () => {
      const doc = stacked();
      expect(isNewerDoc(doc, 2)).toBe(true);
      expect(isNewerDoc(doc)).toBe(false);
      expect(isNewerDoc({ schema: 4 })).toBe(true);
    });
  });

  describe("adopting", () => {
    test("the first client to write its columns makes them the shared ones; later ones change nothing", () => {
      const doc = stacked();
      expect(adoptColumns(doc, "s1", [col("other", ["a", "v", "b"]), col("o2", ["c"])])).toBe(doc);
      expect(adoptColumns(doc, "nope", [])).toBe(doc);
    });

    test("what it adopts is mended like what it reads", () => {
      const doc = adoptColumns(four(), "s1", [col("x", ["a", "ghost"]), col("y", ["a", "v"])]);
      expect(shape(doc)).toEqual([["a"], ["v"], ["b"], ["c"]]);
      expect(s1(doc).columns!.map((c) => c.id)).toEqual(["x", "y", "c-b", "c-c"]);
    });
  });

  /** A cell 10 px wide: 100 cells (+ the terminal's 20 px chrome) is a viewer of 1018 px (+ its 2 px). */
  const cell = { width: 10 };
  const cells = (value: number) => ({ value, unit: "cells" as const });
  const px = (value: number) => ({ value, unit: "px" as const });
  const ids = (doc: ShojiDoc) => spaceColumns(s1(doc)).map((c) => c.id);
  const column = (doc: ShojiDoc, id: string) => spaceColumns(s1(doc)).find((c) => c.id === id)!;

  describe("tile changes keep the columns right", () => {
    test("a new tile is a new column right of the column of the tile it follows, or at the end", () => {
      let doc = addTile(stacked(), "s1", { id: "n", type: "shell", terminal: "t4", pinned: false }, "a");
      expect(shape(doc)).toEqual([["a"], ["n"], ["v"], ["b", "c"]]);
      expect(column(doc, "c-n")).toEqual(col("c-n", ["n"]));
      expect(rowOrder(doc)).toEqual([["a", 0], ["n", 1], ["v", 2], ["b", 3], ["c", 4]]);
      doc = addTile(doc, "s1", { id: "m", type: "viewer", pinned: false }, "b");
      expect(shape(doc)).toEqual([["a"], ["n"], ["v"], ["b", "c"], ["m"]]);
      doc = addTile(doc, "s1", { id: "o", type: "viewer", pinned: false }, "gone");
      expect(shape(doc).at(-1)).toEqual(["o"]);
      expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    });

    test("a new tile for a given column: right of it, writing the columns", () => {
      const doc = addTileColumn(four(), "s1", { id: "n", type: "shell", terminal: "t4", pinned: false }, "c-v");
      expect(s1(doc).columns!.map((c) => c.tiles)).toEqual([["a"], ["v"], ["n"], ["b"], ["c"]]);
      expect(doc.schema).toBe(3);
      expect(shape(addTileColumn(doc, "s1", { id: "m", type: "viewer", pinned: false }))).toEqual([["a"], ["v"], ["n"], ["b"], ["c"], ["m"]]);
      expect(shape(addTileColumn(doc, "s1", { id: "m", type: "viewer", pinned: false }, "gone")).at(-1)).toEqual(["m"]);
      expect(addTileColumn(doc, "nope", { id: "m", type: "viewer", pinned: false })).toBe(doc);
    });

    test("removing a tile: its share of the height goes to the others in proportion; an empty column is removed", () => {
      const three = adoptColumns(four(), "s1", [col("x", ["a", "v", "b"], { heights: [0.5, 0.3, 0.2] }), col("y", ["c"])]);
      const doc = removeTile(three, "s1", "v");
      expect(column(doc, "x").tiles).toEqual(["a", "b"]);
      expect(column(doc, "x").heights[0]).toBeCloseTo(0.5 / 0.7);
      expect(column(doc, "x").heights[1]).toBeCloseTo(0.2 / 0.7);
      expect(ids(removeTile(doc, "s1", "c"))).toEqual(["x"]);
      expect(rowOrder(removeTile(doc, "s1", "a"))).toEqual([["b", 0], ["c", 1]]);
      // No columns stored: none are written.
      expect(s1(removeTile(four(), "s1", "v"))).not.toHaveProperty("columns");
    });

    test("removing a column's last terminal converts its limits to px with the cell size given; without one they keep their unit", () => {
      const doc = adoptColumns(four(), "s1", [col("x", ["a", "v"], { min: cells(100), max: cells(120) }), col("y", ["b"]), col("z", ["c"])]);
      expect(column(removeTile(doc, "s1", "a", cell), "x")).toMatchObject({ min: px(1018), max: px(1218) });
      expect(column(removeTile(doc, "s1", "a"), "x")).toMatchObject({ min: cells(100), max: cells(120) });
      // The column still has a terminal: nothing to convert.
      expect(column(removeTile(doc, "s1", "v", cell), "x")).toMatchObject({ min: cells(100) });
    });

    test("an agent-started terminal becomes a new column right of its parent's column; an unplaced one added by hand, right of the given tile's", () => {
      let n = 0;
      const newId = () => `n${++n}`;
      const known: BoxTerminal[] = ["t1", "t2", "t3"].map((terminal) => ({ terminal, parent: null, live: true, agent: false }));
      const doc = placeTerminals(stacked(), [...known, { terminal: "t5", parent: "t1", live: true, agent: true }, { terminal: "t6", parent: "t3", live: true, agent: false }], newId);
      expect(shape(doc)).toEqual([["a"], ["n1"], ["v"], ["b", "c"], ["n2"]]);
      expect(placeTerminals(doc, [...known, { terminal: "t5", parent: "t1", live: true, agent: true }, { terminal: "t6", parent: "t3", live: true, agent: false }], newId)).toBe(doc);
      const hand = placeUnplaced({ ...stacked(), unplaced: ["t9"] }, "t9", "s1", { id: "h", type: "shell" }, "v");
      expect(shape(hand)).toEqual([["a"], ["v"], ["h"], ["b", "c"]]);
    });
  });

  describe("moving tiles", () => {
    test("into a new column, at a place between columns counted before the move", () => {
      const doc = moveTile(stacked(), "s1", "c", { kind: "column", index: 0 });
      expect(shape(doc)).toEqual([["c"], ["a"], ["v"], ["b"]]);
      expect(column(doc, "cbc").heights).toEqual([1]);
      expect(column(doc, "c-c")).toEqual(col("c-c", ["c"]));
      expect(rowOrder(doc)).toEqual([["c", 0], ["a", 1], ["v", 2], ["b", 3]]);
      // A tile alone in its column: a new column (new id, no limits) where it is dropped.
      const end = moveTile(adoptColumns(four(), "s1", [col("ca", ["a"], { min: cells(100) }), col("cv", ["v"]), col("cbc", ["b", "c"])]), "s1", "a", { kind: "column", index: 3 });
      expect(shape(end)).toEqual([["v"], ["b", "c"], ["a"]]);
      expect(column(end, "c-a")).toEqual(col("c-a", ["a"]));
    });

    test("a tile alone in its column dropped beside itself changes nothing", () => {
      const doc = stacked();
      expect(moveTile(doc, "s1", "a", { kind: "column", index: 0 })).toBe(doc);
      expect(moveTile(doc, "s1", "a", { kind: "column", index: 1 })).toBe(doc);
    });

    test("into a stack: an equal height share, the others scaled down; a column of 3 refuses", () => {
      const doc = moveTile(stacked(), "s1", "a", { kind: "stack", column: "cbc", index: 1 });
      expect(shape(doc)).toEqual([["v"], ["b", "a", "c"]]);
      expect(column(doc, "cbc").heights.map((h) => h.toFixed(3))).toEqual(["0.333", "0.333", "0.333"]);
      expect(moveTile(doc, "s1", "v", { kind: "stack", column: "cbc", index: 0 })).toBe(doc);
      expect(moveTile(doc, "s1", "v", { kind: "stack", column: "gone", index: 0 })).toBe(doc);
    });

    test("within its own stack: the tile takes its height share along", () => {
      const doc = setHeights(stacked(), "s1", "cbc", [0.7, 0.3]);
      const moved = moveTile(doc, "s1", "c", { kind: "stack", column: "cbc", index: 0 });
      expect(column(moved, "cbc")).toMatchObject({ tiles: ["c", "b"], heights: [0.3, 0.7] });
      expect(moveTile(doc, "s1", "b", { kind: "stack", column: "cbc", index: 1 })).toBe(doc);
    });

    test("a column that gains or loses its only terminal has its limits converted with the cell size given", () => {
      const doc = adoptColumns(four(), "s1", [col("x", ["a", "v"], { min: cells(100) }), col("y", ["b"]), col("z", ["c"])]);
      const withViewer = addTileColumn(doc, "s1", { id: "u", type: "viewer", pinned: false });
      const vcol = spaceColumns(s1(withViewer)).at(-1)!.id;
      const limited = setWidthLimits(withViewer, "s1", vcol, { max: 1018 });
      const moved = moveTile(limited, "s1", "a", { kind: "stack", column: vcol, index: 0 }, cell);
      expect(column(moved, "x")).toMatchObject({ tiles: ["v"], min: px(1018) });
      expect(column(moved, vcol)).toMatchObject({ tiles: ["a", "u"], max: cells(100) });
    });

    test("swapping two tiles: each takes the other's place; the columns keep their ids and limits, converted if their kind changed", () => {
      const doc = adoptColumns(four(), "s1", [col("ca", ["a"], { min: cells(100) }), col("cv", ["v"]), col("cbc", ["b", "c"], { heights: [0.7, 0.3] })]);
      const swapped = moveTile(doc, "s1", "a", { kind: "swap", tile: "v" }, cell);
      expect(spaceColumns(s1(swapped)).map((c) => [c.id, c.tiles])).toEqual([["ca", ["v"]], ["cv", ["a"]], ["cbc", ["b", "c"]]]);
      expect(column(swapped, "ca").min).toEqual(px(1018));
      expect(column(moveTile(doc, "s1", "c", { kind: "swap", tile: "b" }), "cbc")).toMatchObject({ tiles: ["c", "b"], heights: [0.7, 0.3] });
      expect(moveTile(doc, "s1", "a", { kind: "swap", tile: "a" })).toBe(doc);
      expect(moveTile(doc, "s1", "a", { kind: "swap", tile: "ghost" })).toBe(doc);
      expect(moveTile(doc, "s1", "ghost", { kind: "column", index: 0 })).toBe(doc);
    });

    test("moving a tile in a space with no columns stored writes them, and the doc becomes schema 3", () => {
      const doc = moveTile(four(), "s1", "c", { kind: "stack", column: "c-b", index: 1 });
      expect(s1(doc).columns!.map((c) => c.tiles)).toEqual([["a"], ["v"], ["b", "c"]]);
      expect(doc.schema).toBe(3);
    });

    test("changes leave the doc they were given alone", () => {
      const before = stacked();
      const json = JSON.stringify(before);
      moveTile(before, "s1", "a", { kind: "stack", column: "cbc", index: 0 });
      moveTile(before, "s1", "b", { kind: "swap", tile: "a" });
      moveColumn(before, "s1", "cbc", 0);
      setHeights(before, "s1", "cbc", [0.2, 0.8]);
      setWidthLimits(before, "s1", "ca", { min: 100 });
      removeTile(before, "s1", "b");
      expect(JSON.stringify(before)).toBe(json);
    });
  });

  describe("columns", () => {
    test("moving a column to a place between columns, counted before the move", () => {
      expect(shape(moveColumn(stacked(), "s1", "cbc", 0))).toEqual([["b", "c"], ["a"], ["v"]]);
      expect(shape(moveColumn(stacked(), "s1", "ca", 3))).toEqual([["v"], ["b", "c"], ["a"]]);
      expect(rowOrder(moveColumn(stacked(), "s1", "ca", 3))).toEqual([["v", 0], ["b", 1], ["c", 2], ["a", 3]]);
      const doc = stacked();
      expect(moveColumn(doc, "s1", "ca", 0)).toBe(doc);
      expect(moveColumn(doc, "s1", "ca", 1)).toBe(doc);
      expect(moveColumn(doc, "s1", "gone", 0)).toBe(doc);
    });

    test("height shares: one positive share per tile, stored as fractions summing to 1; else nothing changes", () => {
      const doc = setHeights(stacked(), "s1", "cbc", [0.7, 0.3]);
      expect(column(doc, "cbc").heights).toEqual([0.7, 0.3]);
      expect(setHeights(doc, "s1", "cbc", [0.7, 0.3])).toBe(doc);
      expect(setHeights(doc, "s1", "cbc", [1])).toBe(doc);
      expect(setHeights(doc, "s1", "cbc", [1, 0])).toBe(doc);
      expect(setHeights(doc, "s1", "gone", [1])).toBe(doc);
      expect(column(setHeights(doc, "s1", "cbc", [3, 1]), "cbc").heights).toEqual([0.75, 0.25]);
    });

    test("width limits are set in the column's unit: cells with a terminal, px with only viewers; cleared together", () => {
      let doc = setWidthLimits(stacked(), "s1", "cv", { min: 900 });
      expect(column(doc, "cv")).toMatchObject({ min: px(900), max: null });
      doc = setWidthLimits(doc, "s1", "cv", { max: 1200 });
      expect(column(doc, "cv")).toMatchObject({ min: px(900), max: px(1200) });
      doc = setWidthLimits(doc, "s1", "cbc", { min: 100, max: 140 });
      expect(column(doc, "cbc")).toMatchObject({ min: cells(100), max: cells(140) });
      expect(columnUnit(s1(doc), column(doc, "cbc"))).toBe("cells");
      expect(columnUnit(s1(doc), column(doc, "cv"))).toBe("px");
      expect(setWidthLimits(doc, "s1", "cv", { max: 1200 })).toBe(doc);
      expect(setWidthLimits(doc, "s1", "cv", { min: -5 })).toBe(doc);
      doc = setWidthLimits(doc, "s1", "cv", { min: null });
      expect(column(doc, "cv")).toMatchObject({ min: null, max: px(1200) });
      doc = clearWidthLimits(doc, "s1", "cbc");
      expect(column(doc, "cbc")).toMatchObject({ min: null, max: null });
      expect(clearWidthLimits(doc, "s1", "cbc")).toBe(doc);
      expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    });

    test("a column change in a space with no columns stored writes them all", () => {
      const doc = setWidthLimits(four(), "s1", "c-v", { min: 900 });
      expect(doc.schema).toBe(3);
      expect(s1(doc).columns!.map((c) => [c.id, c.min])).toEqual([["c-a", null], ["c-v", px(900)], ["c-b", null], ["c-c", null]]);
    });
  });
});
