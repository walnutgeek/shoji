import { describe, expect, test } from "vitest";
import { SelectPress, selectCopy } from "../src/clipboard/select";

describe("SelectPress: which selection change is yours", () => {
  test("a left press that changes its terminal's selection is copied from that terminal once settled", () => {
    const p = new SelectPress<string>();
    p.down("a");
    p.changed("a");
    expect(p.up(true)?.()).toBe("a");
  });

  test("a press that changed nothing, or only another terminal, copies nothing", () => {
    const p = new SelectPress<string>();
    p.down("a");
    expect(p.up(true)?.()).toBeNull();
    p.down("a");
    p.changed("b");
    expect(p.up(true)?.()).toBeNull();
  });

  test("a change made while the button comes up (xterm settling it) still counts", () => {
    const p = new SelectPress<string>();
    p.down("a");
    const settle = p.up(true)!;
    p.changed("a");
    expect(settle()).toBe("a");
  });

  test("a change with no press (a search's match) is never copied, even by a later mouseup", () => {
    const p = new SelectPress<string>();
    p.changed("a");
    expect(p.up(true)).toBeNull();
  });

  test("a lost mouseup: losing focus ends the press, so a later change and mouseup copy nothing", () => {
    const p = new SelectPress<string>();
    p.down("a");
    p.cancel();
    p.changed("a");
    expect(p.up(true)).toBeNull();
  });

  test("any other button coming up ends the press with nothing copied", () => {
    const p = new SelectPress<string>();
    p.down("a");
    expect(p.up(false)).toBeNull();
    p.changed("a");
    expect(p.up(true)).toBeNull();
  });

  test("a fresh press starts unchanged; a press outside the terminals ends the last", () => {
    const p = new SelectPress<string>();
    p.down("a");
    p.changed("a");
    p.down("a");
    expect(p.up(true)?.()).toBeNull();
    p.down("a");
    p.changed("a");
    p.down(null);
    expect(p.up(true)).toBeNull();
  });
});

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
