// The font dropdown's list (ticket 22): which families count as monospace, the order they are
// offered in, what typing narrows it to, and when the saved font isn't there.
import { describe, expect, test } from "vitest";
import { BUNDLED_FONT, filterFonts, fontMissing, isMonospace, orderFonts, rendersOwnFace } from "../src/settings/font-list";

describe("isMonospace", () => {
  test("i, W and m the same width: monospace", () => {
    expect(isMonospace({ i: 192, W: 192, m: 192 })).toBe(true);
  });

  test("a hair apart (rounding in the measure) still counts", () => {
    expect(isMonospace({ i: 192, W: 192.04, m: 191.98 })).toBe(true);
  });

  test("a proportional font: i narrower than W and m", () => {
    expect(isMonospace({ i: 70, W: 290, m: 260 })).toBe(false);
    expect(isMonospace({ i: 192, W: 192, m: 200 })).toBe(false);
  });

  test("nothing drawn (zero widths) is not a font at all", () => {
    expect(isMonospace({ i: 0, W: 0, m: 0 })).toBe(false);
  });
});

describe("orderFonts", () => {
  test("nothing installed (or no font API): just the bundled font", () => {
    expect(orderFonts([])).toEqual([BUNDLED_FONT]);
  });

  test("bundled first, then the popular ones in their own order, then the rest A to Z", () => {
    expect(orderFonts(["Noto Mono", "Menlo", "anonymous Pro", "Fira Code", "Courier New", "Hack"])).toEqual([
      "JetBrains Mono",
      "Fira Code",
      "Hack",
      "Menlo",
      "anonymous Pro",
      "Courier New",
      "Noto Mono",
    ]);
  });

  test("no duplicates: the bundled font installed too, a family listed twice, names differing only in case or spaces", () => {
    expect(orderFonts(["JetBrains Mono", "Hack", "hack", " Hack ", "Courier", "Courier", "jetbrains mono", ""])).toEqual(["JetBrains Mono", "Hack", "Courier"]);
  });

  test("a popular font that isn't installed isn't offered", () => {
    expect(orderFonts(["Consolas"])).toEqual(["JetBrains Mono", "Consolas"]);
  });
});

describe("filterFonts", () => {
  const list = ["JetBrains Mono", "Fira Code", "DejaVu Sans Mono", "Hack"];

  test("nothing typed, or the font already chosen: the whole list", () => {
    expect(filterFonts(list, "")).toEqual(list);
    expect(filterFonts(list, "  ")).toEqual(list);
  });

  test("what is typed narrows it, anywhere in the name, in any case", () => {
    expect(filterFonts(list, "mono")).toEqual(["JetBrains Mono", "DejaVu Sans Mono"]);
    expect(filterFonts(list, "FIRA")).toEqual(["Fira Code"]);
    expect(filterFonts(list, "zzz")).toEqual([]);
  });
});

describe("rendersOwnFace", () => {
  test("every measure the same as the fallback's: the name draws nothing of its own", () => {
    expect(rendersOwnFace([[100, 100], [120, 120]])).toBe(false);
  });

  test("any measure apart from its fallback's: the font is there", () => {
    expect(rendersOwnFace([[100, 100], [118, 120]])).toBe(true);
    expect(rendersOwnFace([[96, 100], [120, 120]])).toBe(true);
  });
});

describe("fontMissing", () => {
  const listed = ["JetBrains Mono", "Fira Code"];

  test("the bundled font is never missing", () => {
    expect(fontMissing("JetBrains Mono", [], false)).toBe(false);
    expect(fontMissing("jetbrains mono", [], false)).toBe(false);
  });

  test("a listed font isn't missing, whatever its case", () => {
    expect(fontMissing("fira code", listed, false)).toBe(false);
  });

  test("not listed but it draws its own face (a font the list leaves out, or no font API): not missing", () => {
    expect(fontMissing("Arial", listed, true)).toBe(false);
  });

  test("not listed and drawn in the fallback: missing", () => {
    expect(fontMissing("No Such Font 22", listed, false)).toBe(true);
  });
});
