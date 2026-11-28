// This client's layout state on disk: one file per box under an injectable base dir, never the
// shared doc. Every test uses its own temp dir, never the real ~/.config.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { clientStatePath, configDir, loadClientState, loadPrefs, prefsPath, saveClientState, savePrefs } from "../src/main/client-state";
import { emptyLayout } from "../src/layout/engine";

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "shoji-cfg-"));
  dirs.push(d);
  return join(d, "shoji");
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const layout = { columns: [["a"], ["b", "c"]], folded: ["d"], badged: ["d"], focus: "b", used: { a: 1, b: 2, c: 0, d: 3 }, widths: { a: 900 } };

describe("per-client layout state", () => {
  test("folds, focus, widths and use times round-trip per space, in <base>/<box>.json", () => {
    const base = temp();
    saveClientState(base, "devbox", { s1: layout });
    expect(clientStatePath(base, "devbox")).toBe(join(base, "devbox.json"));
    expect(JSON.parse(readFileSync(join(base, "devbox.json"), "utf8"))).toMatchObject({ schema: 1, spaces: { s1: layout } });
    expect(loadClientState(base, "devbox")).toEqual({ s1: layout });
  });

  test("each box has its own file", () => {
    const base = temp();
    saveClientState(base, "one", { s1: layout });
    expect(loadClientState(base, "two")).toEqual({});
  });

  test("a box name that isn't a plain file name still gets one file inside the base dir", () => {
    const base = temp();
    saveClientState(base, "me@host:22/../x", { s1: layout });
    expect(clientStatePath(base, "me@host:22/../x").startsWith(base + "/")).toBe(true);
    expect(clientStatePath(base, "me@host:22/../x")).not.toContain("..");
    expect(loadClientState(base, "me@host:22/../x")).toEqual({ s1: layout });
  });

  test("a missing or broken file reads as nothing saved; broken entries are dropped", () => {
    const base = temp();
    expect(loadClientState(base, "box")).toEqual({});
    saveClientState(base, "box", {});
    writeFileSync(clientStatePath(base, "box"), "{not json");
    expect(loadClientState(base, "box")).toEqual({});
    writeFileSync(clientStatePath(base, "box"), JSON.stringify({ schema: 1, spaces: { s1: layout, s2: "junk", s3: { columns: [[1]], folded: [] } } }));
    const back = loadClientState(base, "box");
    expect(back.s1).toEqual(layout);
    expect(back.s2).toBeUndefined();
    expect(back.s3).toEqual(emptyLayout());
  });

  test("the base dir is $SHOJI_CONFIG_DIR, else $XDG_CONFIG_HOME/shoji, else ~/.config/shoji", () => {
    expect(configDir({ SHOJI_CONFIG_DIR: "/x/y", XDG_CONFIG_HOME: "/c", HOME: "/h" })).toBe("/x/y");
    expect(configDir({ XDG_CONFIG_HOME: "/c", HOME: "/h" })).toBe("/c/shoji");
    expect(configDir({ HOME: "/h" })).toBe("/h/.config/shoji");
  });

  test("a save leaves no temp file behind", () => {
    const base = temp();
    saveClientState(base, "box", { s1: layout });
    saveClientState(base, "box", { s1: emptyLayout() });
    expect(existsSync(clientStatePath(base, "box") + ".tmp")).toBe(false);
    expect(loadClientState(base, "box")).toEqual({ s1: emptyLayout() });
  });
});

describe("per-client prefs (ticket 18): the boxes, collapse and new-space directories", () => {
  test("round-trip in <base>/.boxes.json, a name no box's own file can have", () => {
    const base = temp();
    const prefs = { boxes: ["local", "oma"], collapsed: ["oma"], lastDir: { oma: "/home/u/w/" }, lastAgent: { oma: "shell" as const }, known: { oma: [{ id: "s1", dir: "/home/u/w/shoji", project: "shoji", agent: "claude" as const, name: "Build" }] } };
    savePrefs(base, prefs);
    expect(prefsPath(base)).toBe(join(base, ".boxes.json"));
    expect(loadPrefs(base)).toEqual(prefs);
    for (const box of [".boxes", ".boxes.json", "..boxes"]) expect(clientStatePath(base, box)).not.toBe(prefsPath(base));
    expect(existsSync(prefsPath(base) + ".tmp")).toBe(false);
  });

  test("a missing or broken file is nothing remembered: boxes null (so local), nothing collapsed", () => {
    const base = temp();
    expect(loadPrefs(base)).toEqual({ boxes: null, collapsed: [], lastDir: {}, lastAgent: {}, known: {} });
    savePrefs(base, { boxes: [], collapsed: [], lastDir: {}, lastAgent: {}, known: {} });
    expect(loadPrefs(base).boxes).toEqual([]);
    writeFileSync(prefsPath(base), "{oops");
    expect(loadPrefs(base)).toEqual({ boxes: null, collapsed: [], lastDir: {}, lastAgent: {}, known: {} });
  });
});
