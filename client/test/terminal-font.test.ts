// The terminal's font from the settings (ticket 21): the options every xterm is given, the font
// the first layout waits for, how a cell is measured when no terminal is mounted (as xterm does), and
// whether a settings change touches the font at all.
import { describe, expect, test } from "vitest";
import { defaultSettings, type Settings } from "../src/settings/settings";
import { cssFontFamily, fontToLoad, hasFaceToLoad, measureFont, sameFont, termFont, xtermCell } from "../src/settings/terminal-font";

const withFont = (over: Partial<Settings>): Settings => ({ ...defaultSettings(), ...over });

describe("termFont", () => {
  test("the defaults: bundled JetBrains Mono at 14, line height 1, falling back to monospace", () => {
    expect(termFont(defaultSettings())).toEqual({ fontFamily: '"JetBrains Mono", monospace', fontSize: 14, lineHeight: 1 });
  });

  test("follows the font, size and line height set", () => {
    expect(termFont(withFont({ "terminal.font": "Fira Code", "terminal.fontSize": 18, "terminal.lineHeight": 1.3 }))).toEqual({
      fontFamily: '"Fira Code", monospace',
      fontSize: 18,
      lineHeight: 1.3,
    });
  });
});

describe("cssFontFamily", () => {
  test("quotes the name, so one with spaces or digits is one family", () => {
    expect(cssFontFamily("Source Code Pro 2")).toBe('"Source Code Pro 2", monospace');
  });

  test("escapes quotes and backslashes, so a name can't end the string or add families", () => {
    expect(cssFontFamily('Odd"Name\\x')).toBe('"Odd\\"Name\\\\x", monospace');
    expect(cssFontFamily('a", serif, "b')).toBe('"a\\", serif, \\"b", monospace');
  });
});

describe("fontToLoad", () => {
  test("the CSS font shorthand for document.fonts.load: the size, then the named family alone", () => {
    expect(fontToLoad(defaultSettings())).toBe('14px "JetBrains Mono"');
    expect(fontToLoad(withFont({ "terminal.font": "Fira Code", "terminal.fontSize": 20 }))).toBe('20px "Fira Code"');
  });
});

describe("hasFaceToLoad", () => {
  test("only a font the page has a face for (the bundled one) is loaded, however document.fonts quotes it", () => {
    expect(hasFaceToLoad(defaultSettings(), ['"JetBrains Mono"', '"JetBrains Mono"'])).toBe(true);
    expect(hasFaceToLoad(defaultSettings(), ["JetBrains Mono"])).toBe(true);
  });

  test("an installed font, or one not there at all, has nothing to load", () => {
    expect(hasFaceToLoad(withFont({ "terminal.font": "DejaVu Sans Mono" }), ['"JetBrains Mono"'])).toBe(false);
    expect(hasFaceToLoad(withFont({ "terminal.font": "No Such Font" }), ['"JetBrains Mono"'])).toBe(false);
    expect(hasFaceToLoad(defaultSettings(), [])).toBe(false);
  });
});

describe("measuring a cell with no terminal mounted", () => {
  test("the canvas font is the terminal's size and family", () => {
    expect(measureFont(termFont(withFont({ "terminal.fontSize": 16 })))).toBe('16px "JetBrains Mono", monospace');
  });

  test("as xterm's WebGL renderer: the width floored and the height ceiled to device px, at 1x", () => {
    // JetBrains Mono at 14: "W" is 8.4 wide, ascent + descent 18.2.
    expect(xtermCell({ width: 8.4, height: 18.2 }, 1, 1)).toEqual({ width: 8, height: 19 });
  });

  test("the row is the char's height times the line height, floored in device px", () => {
    expect(xtermCell({ width: 8.4, height: 18.2 }, 1.5, 1)).toEqual({ width: 8, height: 28 });
    expect(xtermCell({ width: 10, height: 20 }, 1.3, 1)).toEqual({ width: 10, height: 26 });
  });

  test("at 1.5x the rounding is in device px, then back in CSS px", () => {
    // 8.4 × 1.5 = 12.6 → 12 device px = 8 CSS px; 18.2 × 1.5 = 27.3 → 28 → 18.67 CSS px.
    expect(xtermCell({ width: 8.4, height: 18.2 }, 1, 1.5)).toEqual({ width: 8, height: 28 / 1.5 });
    // A taller line: 28 × 1.2 = 33.6 → 33 device px.
    expect(xtermCell({ width: 8.4, height: 18.2 }, 1.2, 1.5)).toEqual({ width: 8, height: 33 / 1.5 });
  });
});

describe("sameFont", () => {
  test("only the font, size and line height count", () => {
    const a = termFont(defaultSettings());
    expect(sameFont(a, termFont(withFont({ "floor.terminal": 80, "terminal.copyOnSelect": true })))).toBe(true);
    expect(sameFont(a, termFont(withFont({ "terminal.font": "Menlo" })))).toBe(false);
    expect(sameFont(a, termFont(withFont({ "terminal.fontSize": 15 })))).toBe(false);
    expect(sameFont(a, termFont(withFont({ "terminal.lineHeight": 1.1 })))).toBe(false);
    expect(sameFont(null, a)).toBe(false);
  });
});
