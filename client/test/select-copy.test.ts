import { describe, expect, test } from "vitest";
import { selectCopy } from "../src/clipboard/select";

describe("selectCopy", () => {
  test("on Linux the primary selection is always set; the box adds the clipboard and the banner", () => {
    expect(selectCopy({ text: "hello", linux: true, copyOnSelect: false })).toEqual({ clipboard: false, primary: true, banner: false });
    expect(selectCopy({ text: "hello", linux: true, copyOnSelect: true })).toEqual({ clipboard: true, primary: true, banner: true });
  });

  test("on macOS and Windows, with no primary selection, the box alone decides", () => {
    expect(selectCopy({ text: "hello", linux: false, copyOnSelect: false })).toEqual({ clipboard: false, primary: false, banner: false });
    expect(selectCopy({ text: "hello", linux: false, copyOnSelect: true })).toEqual({ clipboard: true, primary: false, banner: true });
  });

  test("an empty selection writes nothing anywhere", () => {
    for (const linux of [true, false]) {
      for (const copyOnSelect of [true, false]) {
        expect(selectCopy({ text: "", linux, copyOnSelect })).toEqual({ clipboard: false, primary: false, banner: false });
      }
    }
  });

  test("a selection too big for a copy writes nothing, as an OSC 52 copy that big is ignored", () => {
    expect(selectCopy({ text: "x".repeat(11), linux: true, copyOnSelect: true }, 10)).toEqual({ clipboard: false, primary: false, banner: false });
    // Counted in UTF-8 bytes, as the main process counts it: five é are ten.
    expect(selectCopy({ text: "é".repeat(5), linux: true, copyOnSelect: true }, 10)).toEqual({ clipboard: true, primary: true, banner: true });
    expect(selectCopy({ text: "é".repeat(6), linux: true, copyOnSelect: true }, 10).primary).toBe(false);
  });
});
