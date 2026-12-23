// The + tile dialog's rows and keys (`Ctrl+B A`): a pure state machine from key presses to a choice,
// with no DOM. While it is open the window feeds it every keydown and stops each one, so nothing
// typed reaches a terminal.
//
// - The rows, one flat list: the space's own agent entry, the box's others, a shell, a viewer.
// - A row's own key chooses it at once: `a` the space's own agent, `1`-`9` the agents in list order,
//   `s` the shell, `v` the viewer.
// - Arrows (and Tab / Shift+Tab) move the selection, wrapping; Home and End go to the ends; Enter
//   chooses the selected row.
// - Escape cancels, and so does the Ctrl+B prefix. Any other key does nothing.
import type { AgentChoice } from "../space/agents";
import { isPrefix, type KeyPress } from "./keymap";

/** One row: what it adds, and the keys that choose it (none for an agent past the ninth). */
export type TileRow = { keys: string[] } & ({ tile: "agent"; choice: AgentChoice; own: boolean } | { tile: "shell" | "viewer" });

export interface TileDialogState {
  rows: readonly TileRow[];
  /** The selected row. */
  index: number;
}

export type TileDialogOutcome = { type: "moved" } | { type: "chosen"; row: TileRow } | { type: "cancelled" } | { type: "ignored" };

/** The rows for a box's entries (`choices`), in a space whose own entry is `own` (null for a shell space). */
export function tileRows(choices: readonly AgentChoice[], own: string | null): TileRow[] {
  const agents = [...choices.filter((c) => c.name === own), ...choices.filter((c) => c.name !== own)];
  return [
    ...agents.map((choice, i): TileRow => ({ tile: "agent", choice, own: choice.name === own, keys: [...(choice.name === own ? ["a"] : []), ...(i < 9 ? [String(i + 1)] : [])] })),
    { tile: "shell", keys: ["s"] },
    { tile: "viewer", keys: ["v"] },
  ];
}

/** The dialog as it opens: on the first row. */
export function openTileDialog(rows: readonly TileRow[]): TileDialogState {
  return { rows, index: 0 };
}

/** New rows while it is open: the same one stays selected, or the first if it is gone. */
export function rerow(state: TileDialogState, rows: readonly TileRow[]): TileDialogState {
  const on = state.rows[state.index]!;
  const same = (r: TileRow) => r.tile === on.tile && (r.tile !== "agent" || on.tile !== "agent" || r.choice.name === on.choice.name);
  return { rows, index: Math.max(0, rows.findIndex(same)) };
}

export function tileDialogKey(state: TileDialogState, k: KeyPress): { state: TileDialogState; outcome: TileDialogOutcome } {
  const ignored = { state, outcome: { type: "ignored" } as const };
  if (k.composing) return ignored;
  if (isPrefix(k) || (k.key === "Escape" && !k.ctrl && !k.alt && !k.meta)) return { state, outcome: { type: "cancelled" } };
  if (k.ctrl || k.alt || k.meta) return ignored;
  const n = state.rows.length;
  const to = (index: number) => ({ state: { ...state, index: (index + n) % n }, outcome: { type: "moved" } as const });
  switch (k.key) {
    case "Enter":
      return { state, outcome: { type: "chosen", row: state.rows[state.index]! } };
    case "ArrowDown":
    case "ArrowRight":
      return to(state.index + 1);
    case "ArrowUp":
    case "ArrowLeft":
      return to(state.index - 1);
    case "Tab":
      return to(state.index + (k.shift ? -1 : 1));
    case "Home":
      return to(0);
    case "End":
      return to(n - 1);
  }
  const row = state.rows.find((r) => r.keys.includes(k.key.toLowerCase()));
  return row ? { state, outcome: { type: "chosen", row } } : ignored;
}
