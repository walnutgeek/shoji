import { describe, expect, test } from "vitest";
import { attachAll, shellQuote, sizeText, typedPaths, type Attachable } from "../src/attach/attachments";
import type { PutResult } from "../src/shared/api";

const MB = 1024 * 1024;

describe("shellQuote", () => {
  test("a plain path is typed as it is", () => {
    expect(shellQuote("/tmp/hc/t3/paste-090503.png")).toBe("/tmp/hc/t3/paste-090503.png");
    expect(shellQuote("/a/b_c-d.e+f@g%h=i:j,k")).toBe("/a/b_c-d.e+f@g%h=i:j,k");
  });

  test("anything else is single-quoted, with its own quotes escaped", () => {
    expect(shellQuote("/tmp/a b.png")).toBe("'/tmp/a b.png'");
    expect(shellQuote("/tmp/it's.png")).toBe("'/tmp/it'\\''s.png'");
    expect(shellQuote("/tmp/$x*")).toBe("'/tmp/$x*'");
    expect(shellQuote("/tmp/日.txt")).toBe("'/tmp/日.txt'");
    expect(shellQuote("")).toBe("''");
  });
});

test("typed paths are quoted, joined by spaces in order, end in a space and never in Enter", () => {
  expect(typedPaths(["/a/x.png", "/a/y z.txt"])).toBe("/a/x.png '/a/y z.txt' ");
  expect(typedPaths([])).toBe("");
});

describe("sizeText", () => {
  test("in MB (MiB): whole from 10, else to a tenth rounded up, so just over the limit doesn't read as the limit", () => {
    expect(sizeText(11 * MB + 300_000)).toBe("11 MB");
    expect(sizeText(8 * MB)).toBe("8 MB");
    expect(sizeText(8 * MB + 1)).toBe("8.1 MB");
    expect(sizeText(1.5 * MB)).toBe("1.5 MB");
  });

  test("under 1 MB in KB, at least 1", () => {
    expect(sizeText(2048)).toBe("2 KB");
    expect(sizeText(10)).toBe("1 KB");
  });
});

/** An attachable in memory: `size` bytes of `fill`. */
const file = (name: string, size: number, fill = 1): Attachable => ({ name, size, read: async () => new Uint8Array(size).fill(fill) });

/** A put that lands each file at /box/<name>, recording what it was given. */
function fakePut(results: Record<string, PutResult | Error> = {}) {
  const calls: { name: string; size: number }[] = [];
  const put = async (name: string, bytes: Uint8Array): Promise<PutResult> => {
    calls.push({ name, size: bytes.length });
    const r = results[name];
    if (r instanceof Error) throw r;
    return r ?? { path: `/box/${name}` };
  };
  return { put, calls };
}

describe("attachAll", () => {
  test("puts each file in order, saying which is being sent, and gives their paths", async () => {
    const { put, calls } = fakePut();
    const lines: (string | null)[] = [];
    const paths = await attachAll([file("a.png", 3), file("b.txt", 2)], put, (l) => lines.push(l));
    expect(paths).toEqual(["/box/a.png", "/box/b.txt"]);
    expect(calls).toEqual([{ name: "a.png", size: 3 }, { name: "b.txt", size: 2 }]);
    expect(lines).toEqual(["attaching a.png…", "attaching b.txt…", null]);
  });

  test("a file over the limit is skipped with a message that stays; the rest go", async () => {
    const { put, calls } = fakePut();
    const lines: (string | null)[] = [];
    const paths = await attachAll([file("a.png", 3), file("big.mov", 11 * MB), file("c.txt", 1)], put, (l) => lines.push(l));
    expect(paths).toEqual(["/box/a.png", "/box/c.txt"]);
    expect(calls.map((c) => c.name)).toEqual(["a.png", "c.txt"]);
    expect(lines.at(-1)).toBe("big.mov is 11 MB; attachments are limited to 8 MB");
    expect(lines).toContain("big.mov is 11 MB; attachments are limited to 8 MB · attaching c.txt…");
  });

  test("a folder is skipped with a message, never read", async () => {
    const { put } = fakePut();
    const lines: (string | null)[] = [];
    const folder: Attachable = { name: "src", size: 0, folder: true, read: () => Promise.reject(new Error("read a folder")) };
    expect(await attachAll([folder, file("a", 1)], put, (l) => lines.push(l))).toEqual(["/box/a"]);
    expect(lines.at(-1)).toBe("src is a folder; attach files instead");
  });

  test("hc refusing a file as too large says so too", async () => {
    const { put } = fakePut({ "x.bin": { error: "too-large", size: 9 * MB, limit: 8 * MB } });
    const lines: (string | null)[] = [];
    expect(await attachAll([file("x.bin", 5)], put, (l) => lines.push(l))).toEqual([]);
    expect(lines.at(-1)).toBe("x.bin is 9 MB; attachments are limited to 8 MB");
  });

  test("a gone terminal ends the run: nothing more is sent, and nothing typed", async () => {
    const { put, calls } = fakePut({ "a.png": { error: "gone" } });
    const lines: (string | null)[] = [];
    expect(await attachAll([file("a.png", 1), file("b.png", 1)], put, (l) => lines.push(l))).toEqual([]);
    expect(calls.map((c) => c.name)).toEqual(["a.png"]);
    expect(lines.at(-1)).toBe("the terminal has finished; nothing attached");
  });

  test("a failed file is left out with its reason; the rest go", async () => {
    const { put } = fakePut({ "a.png": new Error("box unreachable") });
    const lines: (string | null)[] = [];
    expect(await attachAll([file("a.png", 1), file("b.png", 1)], put, (l) => lines.push(l))).toEqual(["/box/b.png"]);
    expect(lines.at(-1)).toBe("couldn't attach a.png: box unreachable");
  });

  test("a file that can't be read is left out too", async () => {
    const { put } = fakePut();
    const lines: (string | null)[] = [];
    const bad: Attachable = { name: "gone.txt", size: 1, read: () => Promise.reject(new Error("no such file")) };
    expect(await attachAll([bad], put, (l) => lines.push(l))).toEqual([]);
    expect(lines.at(-1)).toBe("couldn't attach gone.txt: no such file");
  });

  test("nothing to attach shows nothing", async () => {
    const lines: (string | null)[] = [];
    expect(await attachAll([], fakePut().put, (l) => lines.push(l))).toEqual([]);
    expect(lines).toEqual([null]);
  });
});
