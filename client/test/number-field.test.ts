// The number field (ticket 18): what its text means, what it shows when a value comes in, and the
// settings dialog's fields. No DOM.
import { describe, expect, test } from "vitest";
import { checkText, parseText, shownText, textOf } from "../src/forms/number-field";
import { settingField, SETTING_FIELDS } from "../src/settings/form";
import { defaultSettings, settingProblem } from "../src/settings/settings";

describe("parsing the field's text", () => {
  test("a whole number, with spaces around it, is a value", () => {
    expect(parseText("60", false)).toEqual({ type: "value", value: 60 });
    expect(parseText("  120 ", false)).toEqual({ type: "value", value: 120 });
    expect(parseText("0", false)).toEqual({ type: "value", value: 0 });
  });

  test("anything else is a problem", () => {
    for (const t of ["6.5", "abc", "1e3", "60px", "-", "+", "0x10", "6 0"]) expect(parseText(t, false)).toEqual({ type: "problem", problem: "a whole number" });
  });

  test("a negative whole number is a value (the range refuses it)", () => {
    expect(parseText("-5", false)).toEqual({ type: "value", value: -5 });
  });

  test("empty is none where the field allows it, else a problem", () => {
    expect(parseText("", true)).toEqual({ type: "none" });
    expect(parseText("   ", true)).toEqual({ type: "none" });
    expect(parseText("", false)).toEqual({ type: "problem", problem: "a whole number" });
  });
});

describe("checking the text against the field's own rule", () => {
  const floor = (v: number | null) => settingProblem("floor.terminal", v);

  test("a value in range is committed", () => {
    expect(checkText("70", { emptyIsNone: false, validate: floor })).toEqual({ commit: 70 });
  });

  test("a value out of range is refused with the rule's words", () => {
    expect(checkText("20", { emptyIsNone: false, validate: floor })).toEqual({ problem: "40 to 200 columns" });
  });

  test("text that is no number is refused before the rule sees it", () => {
    let seen = false;
    expect(checkText("x", { emptyIsNone: false, validate: () => ((seen = true), null) })).toEqual({ problem: "a whole number" });
    expect(seen).toBe(false);
  });

  test("empty, where it means none, goes to the rule as null", () => {
    expect(checkText("", { emptyIsNone: true, validate: () => null })).toEqual({ commit: null });
    expect(checkText("", { emptyIsNone: true, validate: (v) => (v === null ? "required here" : null) })).toEqual({ problem: "required here" });
  });
});

describe("what the field shows when its value comes in", () => {
  test("the value, unless you are typing in it", () => {
    expect(shownText("65", 70, false)).toBe("70");
    expect(shownText("6", 70, true)).toBe("6");
  });

  test("none shows as empty", () => {
    expect(textOf(null)).toBe("");
    expect(shownText("12", null, false)).toBe("");
  });
});

describe("the settings dialog's fields", () => {
  test("two floors, labelled, in their units", () => {
    expect(SETTING_FIELDS.map((f) => f.label)).toEqual(["Terminal floor", "Viewer floor"]);
    const s = defaultSettings();
    expect(settingField(s, "floor.terminal")).toEqual({ value: 60, unit: "columns", reset: false });
    expect(settingField(s, "floor.viewer")).toEqual({ value: 640, unit: "px", reset: false });
  });

  test("the reset shows only when the value differs from its default", () => {
    expect(settingField({ ...defaultSettings(), "floor.terminal": 70 }, "floor.terminal").reset).toBe(true);
    expect(settingField({ ...defaultSettings(), "floor.terminal": 70 }, "floor.viewer").reset).toBe(false);
  });
});
