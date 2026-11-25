// What a tile's agent status shows on this screen, and a space's most urgent one (pure).
import { describe, expect, test } from "vitest";
import { Attention, mostUrgent } from "../src/space/attention";

describe("a tile's attention", () => {
  test("working, blocked and error show as they are said; idle shows idle; nothing said shows nothing", () => {
    const a = new Attention();
    for (const w of ["working", "blocked", "error", "idle"]) {
      a.observe(w, w, false);
      expect(a.of(w)).toBe(w);
    }
    a.observe("u", null, false);
    expect(a.of("u")).toBeNull();
    expect(a.of("never-seen")).toBeNull();
  });

  test("a turn that ends while you aren't looking shows done until you look; then idle", () => {
    const a = new Attention();
    a.observe("t", "working", false);
    a.observe("t", "done", false);
    expect(a.of("t")).toBe("done");
    a.look("t");
    expect(a.of("t")).toBe("idle");
    // An interrupted turn (working, then idle) you didn't watch is done too.
    a.observe("t", "working", false);
    a.observe("t", "idle", false);
    expect(a.of("t")).toBe("done");
  });

  test("a turn that ends while you look at it shows idle", () => {
    const a = new Attention();
    a.observe("t", "working", false);
    a.observe("t", "done", true);
    expect(a.of("t")).toBe("idle");
  });

  test("done stays done through later quiet reports until you look; a new turn starts fresh", () => {
    const a = new Attention();
    a.observe("t", "working", false);
    a.observe("t", "done", false);
    a.observe("t", "idle", false); // e.g. a report saying idle again
    expect(a.of("t")).toBe("done");
    a.observe("t", "working", true);
    expect(a.of("t")).toBe("working");
    a.observe("t", "done", true);
    expect(a.of("t")).toBe("idle");
  });

  test("a status first seen as done (opening the window after it finished) counts as unseen, unless you're looking", () => {
    const a = new Attention();
    a.observe("t", "done", false);
    expect(a.of("t")).toBe("done");
    a.observe("u", "done", true);
    expect(a.of("u")).toBe("idle");
    a.observe("v", "idle", false);
    expect(a.of("v")).toBe("idle");
  });

  test("the same word again changes nothing (reports repeat)", () => {
    const a = new Attention();
    a.observe("t", "working", false);
    a.observe("t", "done", false);
    a.observe("t", "done", true);
    expect(a.of("t")).toBe("done");
  });

  test("words it doesn't know read as idle; a program that stops reporting shows nothing", () => {
    const a = new Attention();
    a.observe("t", "thinking-hard", false);
    expect(a.of("t")).toBe("idle");
    a.observe("t", null, false);
    expect(a.of("t")).toBeNull();
  });

  test("forgetting tiles that are gone", () => {
    const a = new Attention();
    a.observe("t", "done", false);
    a.observe("u", "working", false);
    a.keep(["u"]);
    expect(a.of("t")).toBeNull();
    expect(a.of("u")).toBe("working");
  });
});

describe("a space's most urgent status", () => {
  test("blocked > error > done > working > idle; tiles that say nothing don't count", () => {
    expect(mostUrgent(["idle", "working", "done", "error", "blocked"])).toBe("blocked");
    expect(mostUrgent(["idle", "error", "done"])).toBe("error");
    expect(mostUrgent(["working", null, "done", "idle"])).toBe("done");
    expect(mostUrgent(["idle", "working"])).toBe("working");
    expect(mostUrgent([null, "idle"])).toBe("idle");
    expect(mostUrgent([null, null])).toBeNull();
    expect(mostUrgent([])).toBeNull();
  });
});
