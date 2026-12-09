// The number field (tickets 18, 20): what its text means and how it writes a value, whole or with
// decimals (the line height). No DOM. The settings dialog's fields are in settings-form.test.ts.
import { describe, expect, test } from "vitest";
import { checkText, parseText, textOf } from "../src/forms/number-field";
import { settingProblem } from "../src/settings/settings";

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
    expect(checkText("20", { emptyIsNone: false, validate: floor })).toEqual({ problem: "40 to 200 cols" });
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

describe("how the field writes a value", () => {
  test("a number as it is; none as empty", () => {
    expect(textOf(70)).toBe("70");
    expect(textOf(null)).toBe("");
  });
});

describe("a field with decimals (the line height)", () => {
  const lineHeight = (v: number | null) => settingProblem("terminal.lineHeight", v);

  test("a number with or without its decimals is a value", () => {
    expect(parseText("1.2", false, 1)).toEqual({ type: "value", value: 1.2 });
    expect(parseText(" 2 ", false, 1)).toEqual({ type: "value", value: 2 });
    expect(parseText("1.", false, 1)).toEqual({ type: "value", value: 1 });
    expect(parseText(".5", false, 1)).toEqual({ type: "value", value: 0.5 });
  });

  test("anything else is a problem, in words for a number", () => {
    for (const t of ["", "abc", "1,2", "1e0", "1.2.3", ".", "1.2x"]) expect(parseText(t, false, 1)).toEqual({ type: "problem", problem: "a number" });
  });

  test("a number off the step goes to the rule, which refuses it", () => {
    expect(checkText("1.25", { emptyIsNone: false, decimals: 1, validate: lineHeight })).toEqual({ problem: "1.0 to 2.0, in steps of 0.1" });
    expect(checkText("1.3", { emptyIsNone: false, decimals: 1, validate: lineHeight })).toEqual({ commit: 1.3 });
  });

  test("written with its decimals", () => {
    expect(textOf(1, 1)).toBe("1.0");
    expect(textOf(1.5, 1)).toBe("1.5");
    expect(textOf(null, 1)).toBe("");
  });
});
