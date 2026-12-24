// Per-client settings (tickets 17, 20): what the settings file reads as, and what is written back.
// Four kinds: whole numbers (the floors, the font size), numbers in steps (the line height), text
// (the font) and on/off (copy on select). Any field that is missing, malformed, out of range or of
// the wrong kind is its default.
import { describe, expect, test } from "vitest";
import { FLOOR } from "../src/layout/limits";
import { checkSetting, defaultSettings, floorsOf, isSettingKey, parseSettings, serializeSettings, settingProblem, SETTINGS, withSetting } from "../src/settings/settings";

const DEFAULTS = {
  "floor.terminal": 60,
  "floor.viewer": 640,
  "terminal.font": "JetBrains Mono",
  "terminal.fontSize": 14,
  "terminal.lineHeight": 1,
  "terminal.copyOnSelect": false,
  "updates.check": true,
  "setup.skipHooks": false,
};

describe("the settings and their ranges", () => {
  test("the floors: terminal 60 columns (40 to 200), viewer 640 px (320 to 2000)", () => {
    expect(SETTINGS["floor.terminal"]).toMatchObject({ kind: "whole", default: 60, min: 40, max: 200, unit: "cols" });
    expect(SETTINGS["floor.viewer"]).toMatchObject({ kind: "whole", default: 640, min: 320, max: 2000, unit: "px" });
  });

  test("the terminal: font, size, line height, copy on select", () => {
    expect(SETTINGS["terminal.font"]).toMatchObject({ kind: "text", default: "JetBrains Mono", maxLength: 100, control: "font" });
    expect(SETTINGS["terminal.fontSize"]).toMatchObject({ kind: "whole", default: 14, min: 8, max: 32, unit: "px" });
    expect(SETTINGS["terminal.lineHeight"]).toMatchObject({ kind: "stepped", default: 1, min: 1, max: 2, step: 0.1 });
    expect(SETTINGS["terminal.copyOnSelect"]).toMatchObject({ kind: "onOff", default: false });
  });

  test("the update check (ticket 37): on by default", () => {
    expect(SETTINGS["updates.check"]).toMatchObject({ kind: "onOff", default: true });
  });

  test("skip hooks (ticket 36): the setup screen's choice, off by default", () => {
    expect(SETTINGS["setup.skipHooks"]).toMatchObject({ kind: "onOff", default: false });
  });

  test("the defaults; the floors are the engine's", () => {
    expect(defaultSettings()).toEqual(DEFAULTS);
    expect(floorsOf(defaultSettings())).toEqual(FLOOR);
  });

  test("floorsOf gives the engine the floors set", () => {
    expect(floorsOf({ ...DEFAULTS, "floor.terminal": 72, "floor.viewer": 900 })).toEqual({ terminal: 72, viewer: 900 });
  });

  test("keys", () => {
    expect(isSettingKey("floor.terminal")).toBe(true);
    expect(isSettingKey("terminal.copyOnSelect")).toBe(true);
    expect(isSettingKey("floor")).toBe(false);
    expect(isSettingKey("toString")).toBe(false);
    expect(isSettingKey(7)).toBe(false);
  });
});

describe("reading the file", () => {
  test("no file, or not an object: every default", () => {
    for (const raw of [null, undefined, "x", 3, [], [60]]) expect(parseSettings(raw)).toEqual(defaultSettings());
  });

  test("values in range are read", () => {
    expect(parseSettings({ "floor.terminal": 40, "floor.viewer": 2000 })).toMatchObject({ "floor.terminal": 40, "floor.viewer": 2000 });
    expect(parseSettings({ schema: 1, "floor.terminal": 200, "floor.viewer": 320 })).toMatchObject({ "floor.terminal": 200, "floor.viewer": 320 });
    expect(parseSettings({ "terminal.font": "Fira Code", "terminal.fontSize": 18, "terminal.lineHeight": 1.2, "terminal.copyOnSelect": true })).toEqual({
      ...DEFAULTS,
      "terminal.font": "Fira Code",
      "terminal.fontSize": 18,
      "terminal.lineHeight": 1.2,
      "terminal.copyOnSelect": true,
    });
  });

  test("a missing, malformed or out-of-range field is its default; the others still read", () => {
    expect(parseSettings({ "floor.viewer": 800 })).toMatchObject({ "floor.terminal": 60, "floor.viewer": 800 });
    for (const bad of [39, 201, 60.5, "72", null, true, Number.NaN, {}])
      expect(parseSettings({ "floor.terminal": bad, "floor.viewer": 800 })).toMatchObject({ "floor.terminal": 60, "floor.viewer": 800 });
    for (const bad of [319, 2001, -640, "640"]) expect(parseSettings({ "floor.viewer": bad })["floor.viewer"]).toBe(640);
    for (const bad of [7, 33, 14.5, "14"]) expect(parseSettings({ "terminal.fontSize": bad })["terminal.fontSize"]).toBe(14);
    for (const bad of [0.9, 2.1, 1.25, "1.2", Number.POSITIVE_INFINITY, Number.NaN]) expect(parseSettings({ "terminal.lineHeight": bad })["terminal.lineHeight"]).toBe(1);
    for (const bad of ["", "   ", " Hack", "x".repeat(101), 3, null]) expect(parseSettings({ "terminal.font": bad })["terminal.font"]).toBe("JetBrains Mono");
    for (const bad of ["true", 1, 0, null]) expect(parseSettings({ "terminal.copyOnSelect": bad })["terminal.copyOnSelect"]).toBe(false);
  });

  test("a value of the wrong kind is its default", () => {
    expect(parseSettings({ "terminal.font": 14, "terminal.fontSize": "Hack", "terminal.lineHeight": true, "terminal.copyOnSelect": 1.5 })).toEqual(DEFAULTS);
  });

  test("a step is on its step whatever the float arithmetic: 1.3, 1.7 and 2.0 are line heights", () => {
    for (const v of [1, 1.1, 1.3, 1.7, 1.9, 2, 0.1 * 13]) expect(settingProblem("terminal.lineHeight", v)).toBeNull();
  });

  test("text up to the limit is read as written", () => {
    const long = "y".repeat(100);
    expect(parseSettings({ "terminal.font": long })["terminal.font"]).toBe(long);
  });

  test("unknown fields are ignored", () => {
    expect(parseSettings({ "floor.other": 3, theme: "dark" })).toEqual(defaultSettings());
  });
});

describe("writing the file", () => {
  test("only values that differ from the default", () => {
    expect(serializeSettings(defaultSettings())).toEqual({});
    expect(serializeSettings({ ...DEFAULTS, "floor.terminal": 72 })).toEqual({ "floor.terminal": 72 });
    expect(serializeSettings({ ...DEFAULTS, "floor.terminal": 72, "floor.viewer": 900 })).toEqual({ "floor.terminal": 72, "floor.viewer": 900 });
    expect(serializeSettings({ ...DEFAULTS, "terminal.font": "Hack", "terminal.lineHeight": 1.5, "terminal.copyOnSelect": true })).toEqual({
      "terminal.font": "Hack",
      "terminal.lineHeight": 1.5,
      "terminal.copyOnSelect": true,
    });
  });

  test("what is written reads back the same", () => {
    const s = { "floor.terminal": 100, "floor.viewer": 1200, "terminal.font": "Iosevka", "terminal.fontSize": 9, "terminal.lineHeight": 1.4, "terminal.copyOnSelect": true, "updates.check": false, "setup.skipHooks": true };
    expect(parseSettings(JSON.parse(JSON.stringify(serializeSettings(s))))).toEqual(s);
  });
});

describe("changing one setting", () => {
  test("a value in range is set; the others stay", () => {
    expect(withSetting(defaultSettings(), "floor.terminal", 80)).toEqual({ ...DEFAULTS, "floor.terminal": 80 });
    expect(withSetting(defaultSettings(), "terminal.font", "Hack")).toEqual({ ...DEFAULTS, "terminal.font": "Hack" });
    expect(withSetting(defaultSettings(), "terminal.copyOnSelect", true)).toEqual({ ...DEFAULTS, "terminal.copyOnSelect": true });
  });

  test("a stepped value is kept exactly on its step: float noise is rounded away", () => {
    expect(withSetting(defaultSettings(), "terminal.lineHeight", 0.1 * 13)["terminal.lineHeight"]).toBe(1.3);
    expect(parseSettings({ "terminal.lineHeight": 0.1 * 13 })["terminal.lineHeight"]).toBe(1.3);
  });

  test("what is wrong with a value, for a settings form: null when it is fine", () => {
    expect(settingProblem("floor.terminal", 80)).toBeNull();
    expect(settingProblem("floor.terminal", 39)).toBe("40 to 200 cols");
    expect(settingProblem("floor.terminal", 72.5)).toBe("a whole number, 40 to 200 cols");
    expect(settingProblem("floor.viewer", 2001)).toBe("320 to 2000 px");
    expect(settingProblem("floor.viewer", "640")).toBe("a whole number, 320 to 2000 px");
    expect(settingProblem("terminal.fontSize", 40)).toBe("8 to 32 px");
    expect(settingProblem("terminal.lineHeight", 1.5)).toBeNull();
    expect(settingProblem("terminal.lineHeight", 2.5)).toBe("1.0 to 2.0, in steps of 0.1");
    expect(settingProblem("terminal.lineHeight", 1.25)).toBe("1.0 to 2.0, in steps of 0.1");
    expect(settingProblem("terminal.lineHeight", "1.5")).toBe("a number, 1.0 to 2.0, in steps of 0.1");
    expect(settingProblem("terminal.font", "Hack")).toBeNull();
    expect(settingProblem("terminal.font", "")).toBe("a name, up to 100 characters");
    expect(settingProblem("terminal.font", " ")).toBe("a name, up to 100 characters");
    expect(settingProblem("terminal.font", "Hack ")).toBe("a name, up to 100 characters");
    expect(settingProblem("terminal.font", "x".repeat(101))).toBe("a name, up to 100 characters");
    expect(settingProblem("terminal.font", 3)).toBe("a name, up to 100 characters");
    expect(settingProblem("terminal.copyOnSelect", true)).toBeNull();
    expect(settingProblem("terminal.copyOnSelect", "yes")).toBe("on or off");
    expect(settingProblem("floor.nope", 1)).toBe("no such setting");
  });

  test("a bad key or value is refused, and nothing changes", () => {
    const s = defaultSettings();
    expect(() => withSetting(s, "floor.terminal", 500)).toThrow("40 to 200 cols");
    expect(() => withSetting(s, "terminal.copyOnSelect", "on" as never)).toThrow("on or off");
    expect(() => withSetting(s, "floor.nope" as never, 60 as never)).toThrow("no such setting");
    expect(s).toEqual(defaultSettings());
  });

  test("an untyped value (over IPC, from a form) comes back typed when it may be set, else throws", () => {
    expect(checkSetting("terminal.fontSize", 16)).toBe(16);
    expect(checkSetting("terminal.copyOnSelect", true)).toBe(true);
    expect(() => checkSetting("terminal.copyOnSelect", "on")).toThrow("on or off");
    expect(() => checkSetting("terminal.font", " Hack")).toThrow("a name, up to 100 characters");
  });
});
