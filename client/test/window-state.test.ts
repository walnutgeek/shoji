// Where the window comes back after a restart (ticket 24), and what this client keeps for it: the
// space shown at quit and the window's bounds and monitor. Pure, no Electron; temp dirs only.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadWindowPrefs, placeWindow, saveWindowPrefs, windowPrefsPath, type DisplayArea } from "../src/main/window-state";
import { clientStatePath, prefsPath } from "../src/main/client-state";

const left: DisplayArea = { id: 1, workArea: { x: 0, y: 30, width: 1920, height: 1050 } };
const right: DisplayArea = { id: 2, workArea: { x: 1920, y: 0, width: 2560, height: 1440 } };

describe("placeWindow", () => {
  test("nothing saved: null, so the window opens at its default size", () => {
    expect(placeWindow(null, [left], left)).toBeNull();
  });

  test("the saved monitor is still there: the saved bounds, as they were", () => {
    const bounds = { x: 2000, y: 100, width: 1400, height: 900 };
    expect(placeWindow({ bounds, display: 2 }, [left, right], left)).toEqual(bounds);
  });

  test("the saved monitor is gone: centred on the primary display, inside its work area", () => {
    const got = placeWindow({ bounds: { x: 2000, y: 100, width: 1400, height: 900 }, display: 2 }, [left], left)!;
    expect(got).toEqual({ x: 260, y: 105, width: 1400, height: 900 });
  });

  test("bigger than the primary's work area: shrunk to fit it", () => {
    const got = placeWindow({ bounds: { x: 2000, y: 0, width: 2500, height: 1400 }, display: 2 }, [left], left)!;
    expect(got).toEqual(left.workArea);
  });

  test("partly off its monitor (its resolution shrank): moved back inside it, same size", () => {
    const got = placeWindow({ bounds: { x: 1500, y: -50, width: 1000, height: 700 }, display: 1 }, [left, right], left)!;
    expect(got).toEqual({ x: 920, y: 30, width: 1000, height: 700 });
  });

  test("no monitor saved: the one it overlaps most, else the primary", () => {
    expect(placeWindow({ bounds: { x: 2100, y: 200, width: 800, height: 600 } }, [left, right], left)).toEqual({ x: 2100, y: 200, width: 800, height: 600 });
    expect(placeWindow({ bounds: { x: 9000, y: 9000, width: 800, height: 600 } }, [left, right], left)).toEqual({ x: 560, y: 255, width: 800, height: 600 });
  });

  test("an off-screen window on a monitor that is still there is brought onto it", () => {
    const got = placeWindow({ bounds: { x: -5000, y: 3000, width: 800, height: 600 }, display: 2 }, [left, right], left)!;
    expect(got).toEqual({ x: 1920, y: 840, width: 800, height: 600 });
  });
});

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "shoji-win-"));
  dirs.push(d);
  return join(d, "shoji");
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("window prefs on disk", () => {
  test("the shown space and the window round-trip in <base>/.window.json, beside .boxes.json", () => {
    const base = temp();
    const prefs = { shown: "oma/s1", window: { bounds: { x: 10, y: 20, width: 1200, height: 800 }, display: 7, maximized: true } };
    saveWindowPrefs(base, prefs);
    expect(windowPrefsPath(base)).toBe(join(base, ".window.json"));
    expect(windowPrefsPath(base)).not.toBe(prefsPath(base));
    for (const box of [".window", ".window.json"]) expect(clientStatePath(base, box)).not.toBe(windowPrefsPath(base));
    expect(JSON.parse(readFileSync(windowPrefsPath(base), "utf8"))).toMatchObject({ schema: 1, ...prefs });
    expect(loadWindowPrefs(base)).toEqual(prefs);
    expect(existsSync(windowPrefsPath(base) + ".tmp")).toBe(false);
  });

  test("missing, broken or partly broken: what is left is kept, the rest is nothing saved", () => {
    const base = temp();
    expect(loadWindowPrefs(base)).toEqual({ shown: null, window: null });
    saveWindowPrefs(base, { shown: null, window: null });
    writeFileSync(windowPrefsPath(base), "{nope");
    expect(loadWindowPrefs(base)).toEqual({ shown: null, window: null });
    writeFileSync(windowPrefsPath(base), JSON.stringify({ shown: 3, window: { bounds: { x: 1, y: 2, width: "w", height: 4 } } }));
    expect(loadWindowPrefs(base)).toEqual({ shown: null, window: null });
    writeFileSync(windowPrefsPath(base), JSON.stringify({ shown: "local/a", window: { bounds: { x: 1, y: 2, width: 300, height: 4000 }, display: "x" } }));
    expect(loadWindowPrefs(base)).toEqual({ shown: "local/a", window: { bounds: { x: 1, y: 2, width: 300, height: 4000 } } });
  });

  test("a window of no size is nothing saved", () => {
    const base = temp();
    saveWindowPrefs(base, { shown: null, window: { bounds: { x: 0, y: 0, width: 0, height: 10 } } });
    expect(loadWindowPrefs(base).window).toBeNull();
  });
});
