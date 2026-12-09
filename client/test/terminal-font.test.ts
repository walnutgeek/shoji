// The terminal's font from the settings (ticket 21): the options every xterm is given, the font
// the first layout waits for, the probe that measures a cell when no terminal is mounted, and
// whether a settings change touches the font at all.
import { describe, expect, test } from "vitest";
import { defaultSettings, type Settings } from "../src/settings/settings";
import { cssFontFamily, fontToLoad, probeCell, probeStyle, sameFont, termFont } from "../src/settings/terminal-font";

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

describe("the probe", () => {
  test("is styled with the terminal's family and size", () => {
    const style = probeStyle(termFont(withFont({ "terminal.fontSize": 16 })));
    expect(style).toContain('font-family:"JetBrains Mono", monospace');
    expect(style).toContain("font-size:16px");
    expect(style).toContain("line-height:normal");
    expect(style).toContain("visibility:hidden");
  });

  test("a cell is the run's width over its characters, its height times the line height", () => {
    expect(probeCell({ width: 268.8, height: 17 }, 32, termFont(defaultSettings()))).toEqual({ width: 8.4, height: 17 });
    expect(probeCell({ width: 320, height: 20 }, 32, termFont(withFont({ "terminal.lineHeight": 1.5 })))).toEqual({ width: 10, height: 30 });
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
