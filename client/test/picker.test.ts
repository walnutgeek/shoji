// The agent picker (ticket 21, Ctrl+B A): a pure state machine from key presses to a choice. No DOM.
import { describe, expect, test } from "vitest";
import type { KeyPress } from "../src/keys/keymap";
import { openPicker, pickerKey, type PickerOutcome, type PickerState } from "../src/keys/picker";

const key = (k: string, mods: Partial<Omit<KeyPress, "key">> = {}): KeyPress => ({ key: k, code: "", ctrl: false, alt: false, shift: false, meta: false, ...mods });

function run(state: PickerState<string>, ...keys: KeyPress[]): { state: PickerState<string>; out: PickerOutcome<string>[] } {
  const out = keys.map((k) => {
    const r = pickerKey(state, k);
    state = r.state;
    return r.outcome;
  });
  return { state, out };
}

describe("the agent picker", () => {
  test("opens on the first kind; Enter chooses the selected one", () => {
    const p = openPicker(["claude", "pi"]);
    expect(p).toEqual({ items: ["claude", "pi"], index: 0 });
    expect(run(p, key("Enter")).out).toEqual([{ type: "chosen", item: "claude" }]);
  });

  test("opens on a given kind when it is listed", () => {
    expect(openPicker(["claude", "pi"], "pi").index).toBe(1);
    expect(openPicker(["claude", "pi"], "codex").index).toBe(0);
  });

  test("arrows and Tab move the selection, wrapping around", () => {
    const p = openPicker(["claude", "pi", "codex"]);
    expect(run(p, key("ArrowDown")).state.index).toBe(1);
    expect(run(p, key("ArrowUp")).state.index).toBe(2);
    expect(run(p, key("ArrowRight"), key("ArrowRight"), key("ArrowRight")).state.index).toBe(0);
    expect(run(p, key("ArrowLeft")).state.index).toBe(2);
    expect(run(p, key("Tab")).state.index).toBe(1);
    expect(run(p, key("Tab", { shift: true })).state.index).toBe(2);
    expect(run(p, key("End")).state.index).toBe(2);
    expect(run(p, key("ArrowDown"), key("Home")).state.index).toBe(0);
    const { out } = run(p, key("ArrowDown"), key("Enter"));
    expect(out).toEqual([{ type: "moved" }, { type: "chosen", item: "pi" }]);
  });

  test("a first letter that only one kind has chooses it at once, either case", () => {
    const p = openPicker(["claude", "pi"]);
    expect(run(p, key("p")).out).toEqual([{ type: "chosen", item: "pi" }]);
    expect(run(p, key("C", { shift: true })).out).toEqual([{ type: "chosen", item: "claude" }]);
  });

  test("a first letter several kinds share moves to the next of them; Enter then chooses", () => {
    const p = openPicker(["claude", "codex", "pi"]);
    const { state, out } = run(p, key("c"));
    expect(out).toEqual([{ type: "moved" }]);
    expect(state.index).toBe(1);
    expect(run(state, key("c")).state.index).toBe(0);
    expect(run(state, key("Enter")).out).toEqual([{ type: "chosen", item: "codex" }]);
  });

  test("Escape cancels; so does the Ctrl+B prefix", () => {
    const p = openPicker(["claude", "pi"]);
    expect(run(p, key("Escape")).out).toEqual([{ type: "cancelled" }]);
    expect(run(p, key("b", { code: "KeyB", ctrl: true })).out).toEqual([{ type: "cancelled" }]);
  });

  test("any other key does nothing (and the picker keeps it from the terminal)", () => {
    const p = openPicker(["claude", "pi"]);
    for (const k of [key("x"), key("1"), key("F5"), key("p", { ctrl: true }), key("p", { alt: true }), key("Shift"), key("a", { composing: true })]) {
      const r = pickerKey(p, k);
      expect(r.outcome).toEqual({ type: "ignored" });
      expect(r.state).toBe(p);
    }
  });
});
