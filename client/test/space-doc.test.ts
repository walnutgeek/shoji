// The `shoji` doc's shape and the changes made to it: pure, no hc.
import { describe, expect, test } from "vitest";
import { addSpace, addTile, agentKindOf, emptyDoc, isNewerDoc, parseDoc, placeTerminals, placeUnplaced, removeSpace, removeTile, renameSpace, SCHEMA, setPinned, BASE_AGENTS, spaceEntry, spaceName, type BoxTerminal, type ShojiDoc, type TerminalTile } from "../src/space/doc";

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
    // Already in a space (another client was first), or no such space: nothing changes.
    expect(placeUnplaced(out, "t9", "s2", { id: "again", type: "shell" })).toBe(out);
    expect(placeUnplaced(doc, "t9", "nope", { id: "m", type: "shell" })).toBe(doc);
  });

  test("an agent's program: claude or pi, by path too, also behind env", () => {
    expect(agentKindOf(["claude", "--resume"])).toBe("claude");
    expect(agentKindOf(["/home/u/.local/bin/pi"])).toBe("pi");
    expect(agentKindOf(["env", "FOO=1", "-u", "BAR", "pi", "-p", "x"])).toBe("pi");
    expect(agentKindOf(["env", "FOO=1", "claude"])).toBe("claude");
    expect(agentKindOf(["sleep", "600"])).toBe(null);
    expect(agentKindOf(["npm", "run", "dev"])).toBe(null);
    expect(agentKindOf(null)).toBe(null);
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
    expect(SCHEMA).toBe(2);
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
    const doc = parseDoc({ schema: 3, spaces: [{ ...space, id: "s2", agent: "shell", tiles: [] }], unplaced: [] });
    expect(removeSpace(doc, "s2").schema).toBe(3);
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
