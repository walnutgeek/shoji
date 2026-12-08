// Per-client settings (ticket 17): what the settings file reads as, and what is written back. The
// floors are the first settings; any field that is missing, malformed or out of range is its default.
import { describe, expect, test } from "vitest";
import { FLOOR } from "../src/layout/limits";
import { defaultSettings, floorsOf, isSettingKey, parseSettings, serializeSettings, settingProblem, SETTINGS, withSetting } from "../src/settings/settings";

describe("the settings and their ranges", () => {
  test("the floors: terminal 60 columns (40 to 200), viewer 640 px (320 to 2000)", () => {
    expect(SETTINGS["floor.terminal"]).toMatchObject({ default: 60, min: 40, max: 200, unit: "columns" });
    expect(SETTINGS["floor.viewer"]).toMatchObject({ default: 640, min: 320, max: 2000, unit: "px" });
  });

  test("the defaults are the engine's floors", () => {
    expect(defaultSettings()).toEqual({ "floor.terminal": 60, "floor.viewer": 640 });
    expect(floorsOf(defaultSettings())).toEqual(FLOOR);
  });

  test("floorsOf gives the engine the floors set", () => {
    expect(floorsOf({ "floor.terminal": 72, "floor.viewer": 900 })).toEqual({ terminal: 72, viewer: 900 });
  });

  test("keys", () => {
    expect(isSettingKey("floor.terminal")).toBe(true);
    expect(isSettingKey("floor.viewer")).toBe(true);
    expect(isSettingKey("floor")).toBe(false);
    expect(isSettingKey(7)).toBe(false);
  });
});

describe("reading the file", () => {
  test("no file, or not an object: every default", () => {
    for (const raw of [null, undefined, "x", 3, [], [60]]) expect(parseSettings(raw)).toEqual(defaultSettings());
  });

  test("values in range are read", () => {
    expect(parseSettings({ "floor.terminal": 40, "floor.viewer": 2000 })).toEqual({ "floor.terminal": 40, "floor.viewer": 2000 });
    expect(parseSettings({ schema: 1, "floor.terminal": 200, "floor.viewer": 320 })).toEqual({ "floor.terminal": 200, "floor.viewer": 320 });
  });

  test("a missing, malformed or out-of-range field is its default; the others still read", () => {
    expect(parseSettings({ "floor.viewer": 800 })).toEqual({ "floor.terminal": 60, "floor.viewer": 800 });
    for (const bad of [39, 201, 60.5, "72", null, true, Number.NaN, {}])
      expect(parseSettings({ "floor.terminal": bad, "floor.viewer": 800 })).toEqual({ "floor.terminal": 60, "floor.viewer": 800 });
    for (const bad of [319, 2001, -640, "640"]) expect(parseSettings({ "floor.viewer": bad })["floor.viewer"]).toBe(640);
  });

  test("unknown fields are ignored", () => {
    expect(parseSettings({ "floor.other": 3, theme: "dark" })).toEqual(defaultSettings());
  });
});

describe("writing the file", () => {
  test("only values that differ from the default", () => {
    expect(serializeSettings(defaultSettings())).toEqual({});
    expect(serializeSettings({ "floor.terminal": 72, "floor.viewer": 640 })).toEqual({ "floor.terminal": 72 });
    expect(serializeSettings({ "floor.terminal": 72, "floor.viewer": 900 })).toEqual({ "floor.terminal": 72, "floor.viewer": 900 });
  });

  test("what is written reads back the same", () => {
    const s = { "floor.terminal": 100, "floor.viewer": 1200 };
    expect(parseSettings(JSON.parse(JSON.stringify(serializeSettings(s))))).toEqual(s);
  });
});

describe("changing one setting", () => {
  test("a value in range is set; the others stay", () => {
    expect(withSetting(defaultSettings(), "floor.terminal", 80)).toEqual({ "floor.terminal": 80, "floor.viewer": 640 });
  });

  test("what is wrong with a value, for a settings form: null when it is fine", () => {
    expect(settingProblem("floor.terminal", 80)).toBeNull();
    expect(settingProblem("floor.terminal", 39)).toBe("40 to 200 columns");
    expect(settingProblem("floor.terminal", 72.5)).toBe("a whole number, 40 to 200 columns");
    expect(settingProblem("floor.viewer", 2001)).toBe("320 to 2000 px");
    expect(settingProblem("floor.viewer", "640")).toBe("a whole number, 320 to 2000 px");
    expect(settingProblem("floor.nope", 1)).toBe("no such setting");
  });

  test("a bad key or value is refused, and nothing changes", () => {
    const s = defaultSettings();
    expect(() => withSetting(s, "floor.terminal", 500)).toThrow("40 to 200 columns");
    expect(() => withSetting(s, "floor.nope" as never, 60)).toThrow("no such setting");
    expect(s).toEqual(defaultSettings());
  });
});
