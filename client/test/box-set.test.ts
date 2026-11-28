// The set of boxes one client is connected to (ticket 18), and the window state keyed by box:
// pure, no Electron, DOM or hc.
import { describe, expect, test } from "vitest";
import { addBox, checkBoxName, defaultAgent, defaultDir, knownSpaces, parseBoxList, parentDir, parsePrefs, pickShown, refKey, removeBox, splitRef, startingBoxes, visibleSpaces } from "../src/space/box-set";

describe("box names and the box list", () => {
  test("SHOJI_BOX is a comma list: trimmed, empty entries and repeats dropped; unset is null", () => {
    expect(parseBoxList("local, oma ,,oma")).toEqual(["local", "oma"]);
    expect(parseBoxList("oma")).toEqual(["oma"]);
    expect(parseBoxList(undefined)).toBeNull();
    expect(parseBoxList("")).toBeNull();
    expect(parseBoxList(" , ")).toBeNull();
  });

  test("the boxes to start with: SHOJI_BOX overrides the remembered list; nothing remembered is local", () => {
    expect(startingBoxes("a,b", ["oma"])).toEqual(["a", "b"]);
    expect(startingBoxes(undefined, ["oma", "local"])).toEqual(["oma", "local"]);
    expect(startingBoxes(undefined, null)).toEqual(["local"]);
    // Every box forgotten on purpose: none.
    expect(startingBoxes(undefined, [])).toEqual([]);
  });

  test("a box name is an ssh host or local: no blanks, slashes, commas or a leading dash (an ssh option)", () => {
    expect(checkBoxName("  oma ")).toBe("oma");
    expect(checkBoxName("me@oma.lan")).toBe("me@oma.lan");
    for (const bad of ["", "  ", "a b", "-oProxyCommand=x", "a/b", "a,b", "a\nb"]) expect(() => checkBoxName(bad)).toThrow();
    expect(() => checkBoxName("a b")).toThrow(`"a b" isn't a box name: a host from your ssh config, or local`);
  });

  test("boxes keep the order added; adding one twice or forgetting one not there is refused", () => {
    expect(addBox(["local"], " oma")).toEqual(["local", "oma"]);
    expect(() => addBox(["local", "oma"], "oma")).toThrow(/already/);
    expect(removeBox(["local", "oma", "b"], "oma")).toEqual(["local", "b"]);
    expect(removeBox(["local"], "oma")).toEqual(["local"]);
  });
});

describe("addresses", () => {
  test("a space or tile is its box and its id there", () => {
    expect(refKey("oma", "s1")).toBe("oma/s1");
    expect(refKey("local", "s1")).not.toBe(refKey("oma", "s1"));
    expect(splitRef("me@oma/s1")).toEqual({ box: "me@oma", id: "s1" });
  });
});

describe("per-client prefs", () => {
  test("parses what was saved, dropping what doesn't fit", () => {
    expect(parsePrefs({ schema: 1, boxes: ["local", "oma", 3], collapsed: ["oma"], lastDir: { oma: "/home/u/w/", x: 1 } })).toEqual({ boxes: ["local", "oma"], collapsed: ["oma"], lastDir: { oma: "/home/u/w/" }, lastAgent: {}, known: {} });
    expect(parsePrefs(null)).toEqual({ boxes: null, collapsed: [], lastDir: {}, lastAgent: {}, known: {} });
    expect(parsePrefs({ boxes: "oma" })).toEqual({ boxes: null, collapsed: [], lastDir: {}, lastAgent: {}, known: {} });
  });

  test("each box's last known spaces: what the sidebar lists while it can't be reached", () => {
    const s1 = { id: "s1", dir: "/w/shoji", project: "shoji", agent: "claude" };
    const s2 = { id: "s2", dir: "/w/x", project: "x", agent: "pi", name: "Build" };
    expect(parsePrefs({ known: { oma: [s1, s2], bad: "x", odd: [{ id: "s3" }, 4, { ...s1, agent: 3 }] } }).known).toEqual({ oma: [s1, s2], odd: [] });
  });

  test("a box's known spaces keep only what a sidebar row needs, not tiles", () => {
    const tiles = [{ id: "t1" }];
    const spaces = [{ id: "s1", dir: "/w/shoji", project: "shoji", agent: "claude" as const, tiles }, { id: "s2", dir: "/w/x", project: "x", agent: "pi" as const, name: "Build", tiles }];
    expect(knownSpaces(spaces)).toEqual([
      { id: "s1", dir: "/w/shoji", project: "shoji", agent: "claude" },
      { id: "s2", dir: "/w/x", project: "x", agent: "pi", name: "Build" },
    ]);
  });
});

describe("the new space form's agent (ticket 21)", () => {
  test("each box remembers its last choice: an entry name or shell; anything else is dropped", () => {
    expect(parsePrefs({ lastAgent: { oma: "shell", local: "pi", x: "claude-ultra", y: 2, z: "" } }).lastAgent).toEqual({ oma: "shell", local: "pi", x: "claude-ultra" });
  });

  test("the form starts at the box's last choice while the box still offers it, else its first entry, else shell (ticket 27)", () => {
    const offered = ["claude", "claude-ultra", "shell"];
    expect(defaultAgent("shell", offered)).toBe("shell");
    expect(defaultAgent("claude-ultra", offered)).toBe("claude-ultra");
    expect(defaultAgent("pi", offered)).toBe("claude");
    expect(defaultAgent(undefined, offered)).toBe("claude");
    expect(defaultAgent(undefined, ["pi", "shell"])).toBe("pi");
    expect(defaultAgent("pi", ["shell"])).toBe("shell");
  });
});

describe("the new space form's directory", () => {
  test("the parent of a space's directory, ending in /", () => {
    expect(parentDir("/home/u/w/shoji")).toBe("/home/u/w/");
    expect(parentDir("/home/u/w/shoji/")).toBe("/home/u/w/");
    expect(parentDir("/srv")).toBe("/");
    expect(parentDir("/")).toBe("/");
  });

  test("~ on a box with no spaces; then the parent of the last space made there, as remembered, else of its last space", () => {
    expect(defaultDir(undefined, [])).toBe("~/");
    expect(defaultDir("/home/u/w/", [{ dir: "/srv/x" }])).toBe("/home/u/w/");
    expect(defaultDir(undefined, [{ dir: "/a/one" }, { dir: "/b/two" }])).toBe("/b/");
    // Remembered, though every space there has since gone.
    expect(defaultDir("/home/u/w/", [])).toBe("/home/u/w/");
  });
});

describe("the window over several boxes", () => {
  const boxes = [
    { box: "local", collapsed: false, spaces: [{ id: "a" }] },
    { box: "oma", collapsed: true, spaces: [{ id: "a" }, { id: "b" }] },
    { box: "c", collapsed: false, spaces: [{ id: "x" }, { id: "y" }] },
  ];

  test("the spaces you can see, top to bottom, skipping collapsed boxes: what Ctrl+B 1–9 and n/p count", () => {
    expect(visibleSpaces(boxes)).toEqual(["local/a", "c/x", "c/y"]);
    expect(visibleSpaces([])).toEqual([]);
  });

  test("the shown space: the one chosen while it exists (in a collapsed box too), else the first you can see, else any", () => {
    expect(pickShown(boxes, "oma/b")).toBe("oma/b");
    expect(pickShown(boxes, "oma/gone")).toBe("local/a");
    expect(pickShown(boxes, null)).toBe("local/a");
    expect(pickShown([{ box: "oma", collapsed: true, spaces: [{ id: "b" }] }], null)).toBe("oma/b");
    expect(pickShown([{ box: "oma", collapsed: false, spaces: [] }], "oma/b")).toBeNull();
  });

});
