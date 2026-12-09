// This client's settings on disk (ticket 17), as the main process keeps them: read once, set or
// reset one at a time, written back with only what differs from the defaults, and every change
// told to whoever listens (the windows, whose layout follows at once). Pure, no Electron; temp dirs only.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { clientStatePath, prefsPath } from "../src/main/client-state";
import { loadSettings, saveSettings, settingsPath, SettingsStore } from "../src/main/settings";
import { defaultSettings, type Settings } from "../src/settings/settings";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "shoji-settings-"));
  dirs.push(d);
  return d;
}
const onDisk = (base: string) => JSON.parse(readFileSync(settingsPath(base), "utf8"));

describe("the settings file", () => {
  test("lives beside the other per-client files, where no box's file can be", () => {
    const base = tmp();
    expect(settingsPath(base)).toBe(join(base, ".settings.json"));
    for (const box of ["settings", ".settings", ".settings.json"]) expect(clientStatePath(base, box)).not.toBe(settingsPath(base));
    expect(settingsPath(base)).not.toBe(prefsPath(base));
  });

  test("no file, or an unreadable one: the defaults, so a terminal column's floor is 60 columns", () => {
    const base = tmp();
    expect(loadSettings(base)).toEqual(defaultSettings());
    expect(loadSettings(base)["floor.terminal"]).toBe(60);
    writeFileSync(settingsPath(base), "{not json");
    expect(loadSettings(base)).toEqual(defaultSettings());
  });

  test("malformed or out-of-range values fall back to their defaults", () => {
    const base = tmp();
    writeFileSync(settingsPath(base), JSON.stringify({ schema: 1, "floor.terminal": 900, "floor.viewer": 1000 }));
    expect(loadSettings(base)).toEqual({ ...defaultSettings(), "floor.terminal": 60, "floor.viewer": 1000 });
  });

  test("written with only what differs from the defaults, in one step", () => {
    const base = join(tmp(), "nested");
    saveSettings(base, { ...defaultSettings(), "floor.terminal": 72, "floor.viewer": 640 });
    expect(onDisk(base)).toEqual({ schema: 1, "floor.terminal": 72 });
    expect(existsSync(settingsPath(base) + ".tmp")).toBe(false);
    saveSettings(base, defaultSettings());
    expect(onDisk(base)).toEqual({ schema: 1 });
  });
});

describe("the store", () => {
  test("reads the file once, then sets one setting at a time and writes it", () => {
    const base = tmp();
    writeFileSync(settingsPath(base), JSON.stringify({ "floor.viewer": 800 }));
    const store = new SettingsStore(base);
    expect(store.get()).toEqual({ ...defaultSettings(), "floor.terminal": 60, "floor.viewer": 800 });
    expect(store.set("floor.terminal", 90)).toEqual({ ...defaultSettings(), "floor.terminal": 90, "floor.viewer": 800 });
    expect(onDisk(base)).toEqual({ schema: 1, "floor.terminal": 90, "floor.viewer": 800 });
    expect(new SettingsStore(base).get()).toEqual(store.get());
  });

  test("reset puts one setting back to its default and drops it from the file", () => {
    const base = tmp();
    const store = new SettingsStore(base);
    store.set("floor.terminal", 90);
    store.set("floor.viewer", 1000);
    expect(store.reset("floor.terminal")).toEqual({ ...defaultSettings(), "floor.terminal": 60, "floor.viewer": 1000 });
    expect(onDisk(base)).toEqual({ schema: 1, "floor.viewer": 1000 });
  });

  test("a bad key or value is refused: nothing changes, nothing is written, nobody is told", () => {
    const base = tmp();
    const store = new SettingsStore(base);
    const heard: Settings[] = [];
    store.onChange((s) => heard.push(s));
    expect(() => store.set("floor.terminal", 20)).toThrow("40 to 200 cols");
    expect(() => store.set("floor.terminal", "80")).toThrow("a whole number");
    expect(() => store.set("theme", 1)).toThrow("no such setting");
    expect(() => store.reset("theme")).toThrow("no such setting");
    expect(store.get()).toEqual(defaultSettings());
    expect(existsSync(settingsPath(base))).toBe(false);
    expect(heard).toEqual([]);
  });

  test("every change is told, with all the settings; one that changes nothing isn't", () => {
    const store = new SettingsStore(tmp());
    const heard: Settings[] = [];
    const stop = store.onChange((s) => heard.push(s));
    store.set("floor.terminal", 90);
    store.set("floor.terminal", 90);
    store.reset("floor.viewer");
    store.reset("floor.terminal");
    expect(heard).toEqual([
      { ...defaultSettings(), "floor.terminal": 90, "floor.viewer": 640 },
      { ...defaultSettings(), "floor.terminal": 60, "floor.viewer": 640 },
    ]);
    stop();
    store.set("floor.viewer", 700);
    expect(heard).toHaveLength(2);
  });

  test("text, stepped and on/off settings (ticket 20) are set, written and read back like the floors", () => {
    const base = tmp();
    const store = new SettingsStore(base);
    store.set("terminal.font", "Hack");
    store.set("terminal.lineHeight", 1.2);
    store.set("terminal.copyOnSelect", true);
    expect(onDisk(base)).toEqual({ schema: 1, "terminal.font": "Hack", "terminal.lineHeight": 1.2, "terminal.copyOnSelect": true });
    expect(new SettingsStore(base).get()).toEqual(store.get());
    expect(() => store.set("terminal.copyOnSelect", "yes")).toThrow("on or off");
    expect(() => store.set("terminal.font", 12)).toThrow("a name");
    expect(() => store.set("terminal.lineHeight", 1.25)).toThrow("in steps of 0.1");
    store.reset("terminal.copyOnSelect");
    expect(onDisk(base)).toEqual({ schema: 1, "terminal.font": "Hack", "terminal.lineHeight": 1.2 });
  });

  test("what get gives is a copy: changing it changes nothing", () => {
    const store = new SettingsStore(tmp());
    const s = store.get();
    s["floor.terminal"] = 199;
    expect(store.get()["floor.terminal"]).toBe(60);
  });
});
