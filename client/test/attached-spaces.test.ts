// Which spaces keep their terminals attached as you switch between them: pure, no hc.
import { describe, expect, test } from "vitest";
import { attachedSpaces, KEEP_PREVIOUS_SPACES } from "../src/space/attached-spaces";

describe("attached spaces", () => {
  const all = ["a", "b", "c"];

  test("the shown space and the one you used just before it stay attached; older ones are detached", () => {
    expect(KEEP_PREVIOUS_SPACES).toBe(1);
    let r = attachedSpaces([], "a", all);
    expect(r).toEqual({ recent: ["a"], attached: ["a"] });
    r = attachedSpaces(r.recent, "b", all);
    expect(r).toEqual({ recent: ["b", "a"], attached: ["b", "a"] });
    r = attachedSpaces(r.recent, "c", all);
    expect(r).toEqual({ recent: ["c", "b", "a"], attached: ["c", "b"] });
    // Back to a: it is reattached, and c (just left) stays; b goes.
    r = attachedSpaces(r.recent, "a", all);
    expect(r.attached).toEqual(["a", "c"]);
  });

  test("toggling between two spaces never detaches either", () => {
    let r = attachedSpaces([], "a", all);
    for (const to of ["b", "a", "b", "a"]) {
      r = attachedSpaces(r.recent, to, all);
      expect([...r.attached].sort()).toEqual(["a", "b"]);
    }
  });

  test("with nothing kept, only the shown space is attached", () => {
    const r = attachedSpaces(["b", "a"], "c", all, 0);
    expect(r.attached).toEqual(["c"]);
  });

  test("removed spaces drop out, so an older one isn't kept in their place", () => {
    const r = attachedSpaces(["b", "a"], "c", ["a", "c"]);
    expect(r).toEqual({ recent: ["c", "a"], attached: ["c", "a"] });
  });

  test("with no space shown, nothing is attached", () => {
    expect(attachedSpaces(["a"], null, all).attached).toEqual([]);
  });
});
