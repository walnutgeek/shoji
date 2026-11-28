// Reading box.json's JSON without quoting it back: only where it goes wrong (src/box-json.ts).
import { expect, test } from "bun:test";
import { expandHome, readJson } from "../src/box-json";

test("readJson: the value, or the line and column of the first bad character, never the text", () => {
  expect(readJson('{"a": [1, 2.5e3, true, null, "x\\u00e9"]}')).toEqual({ ok: true, value: { a: [1, 2500, true, null, "xé"] } });
  expect(readJson("{ nope")).toEqual({ ok: false, line: 1, column: 3 });
  expect(readJson('{\n  "env": {"K": sk-1}\n}')).toEqual({ ok: false, line: 2, column: 16 });
  expect(readJson('{\n  "a": 1,\n')).toEqual({ ok: false, line: 3, column: 1 }); // ends too soon
  expect(readJson("[1,]")).toEqual({ ok: false, line: 1, column: 4 });
  expect(readJson("{} x")).toEqual({ ok: false, line: 1, column: 4 });
  expect(readJson('"a\tb"')).toEqual({ ok: false, line: 1, column: 3 });
  expect(readJson("")).toEqual({ ok: false, line: 1, column: 1 });
});

test("expandHome: ~ and ~/… only", () => {
  expect(expandHome("~", "/h")).toBe("/h");
  expect(expandHome("~/x", "/h")).toBe("/h/x");
  expect(expandHome("~u/x", "/h")).toBe("~u/x");
  expect(expandHome("/a/~", "/h")).toBe("/a/~");
});
