import { describe, expect, test } from "vitest";
import { copiedText, MAX_COPY_BYTES, parseOsc52 } from "../src/clipboard/osc52";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("parseOsc52", () => {
  test("a write to the clipboard gives its decoded text", () => {
    expect(parseOsc52(`c;${b64("hello world")}`)).toEqual({ type: "write", text: "hello world" });
  });

  test("decodes UTF-8", () => {
    expect(parseOsc52(`c;${b64("naïve — 日本 🎉")}`)).toEqual({ type: "write", text: "naïve — 日本 🎉" });
  });

  test("any selection target is a clipboard write: empty, p, s, digits, several", () => {
    for (const target of ["", "p", "s", "0", "pc", "cs7"]) {
      expect(parseOsc52(`${target};${b64("x")}`)).toEqual({ type: "write", text: "x" });
    }
  });

  test("a read request is a read, whatever the target", () => {
    expect(parseOsc52("c;?")).toEqual({ type: "read" });
    expect(parseOsc52(";?")).toEqual({ type: "read" });
    expect(parseOsc52("p;?")).toEqual({ type: "read" });
  });

  test("base64 without padding, or wrapped across lines, still decodes", () => {
    expect(parseOsc52(`c;${b64("ab").replace(/=+$/, "")}`)).toEqual({ type: "write", text: "ab" });
    const wrapped = b64("a fairly long line of text to wrap").replace(/(.{8})/g, "$1\n");
    expect(parseOsc52(`c;${wrapped}`)).toEqual({ type: "write", text: "a fairly long line of text to wrap" });
  });

  test("invalid base64 is ignored", () => {
    expect(parseOsc52("c;not*base64!").type).toBe("ignored");
    expect(parseOsc52("c;abcde").type).toBe("ignored"); // a length no encoding has
    expect(parseOsc52("c;ab=c").type).toBe("ignored");
  });

  test("bytes that aren't UTF-8 are ignored", () => {
    expect(parseOsc52(`c;${Buffer.from([0xff, 0xfe, 0x41]).toString("base64")}`).type).toBe("ignored");
  });

  test("an empty payload (a request to clear) is ignored", () => {
    expect(parseOsc52("c;").type).toBe("ignored");
  });

  test("no separator, or a target that isn't one, is ignored", () => {
    expect(parseOsc52("").type).toBe("ignored");
    expect(parseOsc52(b64("x")).type).toBe("ignored");
    expect(parseOsc52(`c x;${b64("x")}`).type).toBe("ignored");
  });

  test("up to the limit is written; one byte over is ignored, without decoding it", () => {
    expect(parseOsc52(`c;${b64("a".repeat(10))}`, 10)).toEqual({ type: "write", text: "a".repeat(10) });
    expect(parseOsc52(`c;${b64("a".repeat(11))}`, 10).type).toBe("ignored");
    expect(parseOsc52(`c;${b64("a".repeat(MAX_COPY_BYTES))}`).type).toBe("write");
    expect(parseOsc52(`c;${b64("a".repeat(MAX_COPY_BYTES + 1))}`).type).toBe("ignored");
  });
});

describe("copiedText", () => {
  test("counts characters, not bytes or UTF-16 units, and names the tile", () => {
    expect(copiedText("x".repeat(42), "shell · fresh")).toBe("Copied 42 characters from shell · fresh");
    expect(copiedText("🎉é", "agent")).toBe("Copied 2 characters from agent");
    expect(copiedText("a", "shell")).toBe("Copied 1 character from shell");
  });
});
