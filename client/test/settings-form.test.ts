// The settings dialog's fields (tickets 18, 20): its two sections, which fields go where in what
// words, and what each field shows for the settings now. No DOM.
import { describe, expect, test } from "vitest";
import { settingField, SETTING_SECTIONS } from "../src/settings/form";
import { defaultSettings, SETTINGS } from "../src/settings/settings";

describe("the sections", () => {
  test("Layout has the floors; Terminal has font, size, line height and copy on select; Updates the check; Setup the hooks", () => {
    expect(SETTING_SECTIONS.map((s) => [s.title, s.fields.map((f) => [f.key, f.label])])).toEqual([
      [
        "Layout",
        [
          ["floor.terminal", "Terminal floor"],
          ["floor.viewer", "Viewer floor"],
        ],
      ],
      [
        "Terminal",
        [
          ["terminal.font", "Font"],
          ["terminal.fontSize", "Size"],
          ["terminal.lineHeight", "Line height"],
          ["terminal.copyOnSelect", "Copy on select"],
        ],
      ],
      ["Updates", [["updates.check", "Check for updates"]]],
      ["Setup", [["setup.skipHooks", "Skip agent hooks"]]],
    ]);
  });

  test("every setting is in exactly one section", () => {
    const keys = SETTING_SECTIONS.flatMap((s) => s.fields.map((f) => f.key));
    expect([...keys].sort()).toEqual(Object.keys(SETTINGS).sort());
  });
});

describe("one field for the settings now", () => {
  test("whole numbers: a number field in their units, no decimals", () => {
    const s = defaultSettings();
    expect(settingField(s, "floor.terminal")).toEqual({ control: "number", value: 60, unit: "cols", decimals: 0, reset: false });
    expect(settingField(s, "floor.viewer")).toEqual({ control: "number", value: 640, unit: "px", decimals: 0, reset: false });
    expect(settingField(s, "terminal.fontSize")).toEqual({ control: "number", value: 14, unit: "px", decimals: 0, reset: false });
  });

  test("the line height: a number field with its step's one decimal and no unit", () => {
    expect(settingField(defaultSettings(), "terminal.lineHeight")).toEqual({ control: "number", value: 1, unit: "", decimals: 1, reset: false });
  });

  test("the font: a font field (a text field with the installed fonts to pick from), with its limit", () => {
    expect(settingField(defaultSettings(), "terminal.font")).toEqual({ control: "font", value: "JetBrains Mono", maxLength: 100, reset: false });
  });

  test("copy on select: a checkbox", () => {
    expect(settingField(defaultSettings(), "terminal.copyOnSelect")).toEqual({ control: "checkbox", value: false, reset: false });
  });

  test("the update check: a checkbox, on", () => {
    expect(settingField(defaultSettings(), "updates.check")).toEqual({ control: "checkbox", value: true, reset: false });
  });

  test("skip hooks: a checkbox, off", () => {
    expect(settingField(defaultSettings(), "setup.skipHooks")).toEqual({ control: "checkbox", value: false, reset: false });
  });

  test("the reset shows only when the value differs from its default", () => {
    const s = { ...defaultSettings(), "floor.terminal": 70, "terminal.font": "Hack", "terminal.lineHeight": 1.5, "terminal.copyOnSelect": true };
    expect(settingField(s, "floor.terminal").reset).toBe(true);
    expect(settingField(s, "floor.viewer").reset).toBe(false);
    expect(settingField(s, "terminal.font")).toMatchObject({ value: "Hack", reset: true });
    expect(settingField(s, "terminal.lineHeight")).toMatchObject({ value: 1.5, reset: true });
    expect(settingField(s, "terminal.copyOnSelect")).toMatchObject({ value: true, reset: true });
    expect(settingField(s, "terminal.fontSize").reset).toBe(false);
  });
});
