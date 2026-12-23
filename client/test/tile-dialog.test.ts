// The + tile dialog (Ctrl+B A): its rows, and a pure state machine from key presses to a choice. No DOM.
import { describe, expect, test } from "vitest";
import type { KeyPress } from "../src/keys/keymap";
import { openTileDialog, rerow, tileDialogKey, tileRows, type TileDialogState, type TileRow } from "../src/keys/tile-dialog";
import type { AgentChoice } from "../src/space/agents";

const key = (k: string, mods: Partial<Omit<KeyPress, "key">> = {}): KeyPress => ({ key: k, code: "", ctrl: false, alt: false, shift: false, meta: false, ...mods });
const entry = (name: string): AgentChoice => ({ name, kind: "other", note: null });
const rows = (names: string[], own: string | null) => tileRows(names.map(entry), own);
/** What a row adds: an agent entry's name, `shell` or `viewer`. */
const adds = (r: TileRow) => (r.tile === "agent" ? r.choice.name : r.tile);

/** Presses keys in order; the row selected at the end, and each outcome (a chosen row as what it adds). */
function run(state: TileDialogState, ...keys: KeyPress[]) {
  const out = keys.map((k) => {
    const r = tileDialogKey(state, k);
    state = r.state;
    return r.outcome.type === "chosen" ? adds(r.outcome.row) : r.outcome.type;
  });
  return { state, on: adds(state.rows[state.index]!), out };
}

describe("the rows", () => {
  test("the space's own agent first, then the box's others in its order, then shell and viewer; each with its keys", () => {
    expect(rows(["claude", "pi", "ultra"], "pi").map((r) => [adds(r), r.keys.join(" ")])).toEqual([
      ["pi", "a 1"],
      ["claude", "2"],
      ["ultra", "3"],
      ["shell", "s"],
      ["viewer", "v"],
    ]);
  });

  test("in a shell space no agent is its own, so none has the key a", () => {
    expect(rows(["claude", "pi"], null).map((r) => [adds(r), r.keys.join(" ")])).toEqual([
      ["claude", "1"],
      ["pi", "2"],
      ["shell", "s"],
      ["viewer", "v"],
    ]);
  });

  test("an own agent the box no longer lists has no row", () => {
    expect(rows(["claude"], "gone").map(adds)).toEqual(["claude", "shell", "viewer"]);
  });

  test("a box with no agents still offers a shell and a viewer; past nine, an agent has no number", () => {
    expect(rows([], "claude").map(adds)).toEqual(["shell", "viewer"]);
    const many = rows(["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10"], null);
    expect(many[8]!.keys).toEqual(["9"]);
    expect(many[9]!.keys).toEqual([]);
  });
});

describe("the keys", () => {
  const p = openTileDialog(rows(["claude", "pi"], "pi"));

  test("opens on the first row, the space's own agent; Enter chooses the selected one", () => {
    expect(run(p, key("Enter")).out).toEqual(["pi"]);
  });

  test("arrows and Tab move the selection, wrapping around", () => {
    expect(run(p, key("ArrowDown")).on).toBe("claude");
    expect(run(p, key("ArrowUp")).on).toBe("viewer");
    expect(run(p, key("ArrowUp"), key("ArrowDown")).on).toBe("pi");
    expect(run(p, key("Tab")).on).toBe("claude");
    expect(run(p, key("Tab", { shift: true })).on).toBe("viewer");
    expect(run(p, key("End")).on).toBe("viewer");
    expect(run(p, key("End"), key("Home")).on).toBe("pi");
    expect(run(p, key("ArrowDown"), key("ArrowDown"), key("Enter")).out).toEqual(["moved", "moved", "shell"]);
  });

  test("a row's own key chooses it at once, wherever the selection is", () => {
    expect(run(p, key("a")).out).toEqual(["pi"]);
    expect(run(p, key("1")).out).toEqual(["pi"]);
    expect(run(p, key("2")).out).toEqual(["claude"]);
    expect(run(p, key("ArrowDown"), key("s")).out).toEqual(["moved", "shell"]);
    expect(run(p, key("v")).out).toEqual(["viewer"]);
    // With Caps Lock on, or Shift still held from Ctrl+B A.
    expect(run(p, key("S", { shift: true })).out).toEqual(["shell"]);
  });

  test("a does nothing in a shell space", () => {
    expect(run(openTileDialog(rows(["claude", "pi"], null)), key("a")).out).toEqual(["ignored"]);
  });

  test("Escape cancels; so does the Ctrl+B prefix", () => {
    expect(run(p, key("Escape")).out).toEqual(["cancelled"]);
    expect(run(p, key("b", { code: "KeyB", ctrl: true })).out).toEqual(["cancelled"]);
  });

  test("a held key moves, but chooses nothing: the A of Ctrl+B A still down", () => {
    expect(run(p, key("A", { shift: true, repeat: true })).out).toEqual(["ignored"]);
    expect(run(p, key("Enter", { repeat: true })).out).toEqual(["ignored"]);
    expect(run(p, key("ArrowDown", { repeat: true })).on).toBe("claude");
  });

  test("any other key does nothing (and the dialog keeps it from the terminal)", () => {
    for (const k of [key("x"), key("p"), key("c"), key("3"), key("0"), key("F5"), key("s", { ctrl: true }), key("s", { alt: true }), key("Shift"), key("a", { composing: true })]) {
      const r = tileDialogKey(p, k);
      expect(r.outcome).toEqual({ type: "ignored" });
      expect(r.state).toBe(p);
    }
  });
});

test("rows changing while it is open (the box's agents came in, one went) keep the selected row, else the first", () => {
  // Not moved yet: the space's own agent is preselected once the entries are read.
  expect(run(rerow(openTileDialog(rows([], "claude")), rows(["claude", "pi"], "claude"))).on).toBe("claude");
  const onShell = run(openTileDialog(rows([], "claude")), key("ArrowDown"), key("ArrowUp")).state;
  expect(run(rerow(onShell, rows(["claude", "pi"], "claude"))).on).toBe("shell");
  const onPi = run(openTileDialog(rows(["claude", "pi"], "claude")), key("ArrowDown")).state;
  expect(run(rerow(onPi, rows(["claude"], "claude"))).on).toBe("claude");
  // An entry may be called "viewer": it isn't the viewer's row.
  const onViewer = run(openTileDialog(rows([], null)), key("End")).state;
  expect(rerow(onViewer, rows(["viewer"], null)).index).toBe(2);
});
