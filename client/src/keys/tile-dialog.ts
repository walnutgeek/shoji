// The + tile dialog's rows and keys (`Ctrl+B A`): a pure state machine from key presses to a choice,
// with no DOM. While it is open the window feeds it every keydown and stops each one, so nothing
// typed reaches a terminal.
//
// - The rows, one flat list: the space's own agent entry, the box's others, a shell, a viewer.
// - A row's own key chooses it at once: `a` the space's own agent, `1`-`9` the agents in list order,
//   `s` the shell, `v` the viewer.
// - Arrows (and Tab / Shift+Tab) move the selection, wrapping; Home and End go to the ends; Enter
//   chooses the selected row.
// - A held key only moves the selection: the `A` of Ctrl+B A, still down, chooses nothing.
// - Escape cancels, and so does the Ctrl+B prefix. Any other key does nothing.
import type { AgentChoice } from "../space/agents";
import { isPrefix, type KeyPress } from "./keymap";

/** One row: what it adds, and the keys that choose it (none for an agent past the ninth). */
export type TileRow = { keys: string[] } & ({ tile: "agent"; choice: AgentChoice; own: boolean } | { tile: "shell" | "viewer" });

export interface TileDialogState {
  rows: readonly TileRow[];
  /** The selected row. */
  index: number;
  /** You moved the selection; until then it stays on the first row, whatever rows come in. */
  moved: boolean;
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
  return { rows, index: 0, moved: false };
}

/** New rows while it is open: the row you moved to stays selected; the first is, if it is gone or you haven't moved. */
export function rerow(state: TileDialogState, rows: readonly TileRow[]): TileDialogState {
  if (!state.moved) return openTileDialog(rows);
  const on = state.rows[state.index]!;
  const same = (r: TileRow) => r.tile === on.tile && (r.tile !== "agent" || on.tile !== "agent" || r.choice.name === on.choice.name);
  const index = rows.findIndex(same);
  return index < 0 ? openTileDialog(rows) : { rows, index, moved: true };
}

export function tileDialogKey(state: TileDialogState, k: KeyPress): { state: TileDialogState; outcome: TileDialogOutcome } {
  const ignored = { state, outcome: { type: "ignored" } as const };
  if (k.composing) return ignored;
  if (isPrefix(k) || (k.key === "Escape" && !k.ctrl && !k.alt && !k.meta)) return { state, outcome: { type: "cancelled" } };
  if (k.ctrl || k.alt || k.meta) return ignored;
  const n = state.rows.length;
  const to = (index: number) => ({ state: { ...state, index: (index + n) % n, moved: true }, outcome: { type: "moved" } as const });
  switch (k.key) {
    case "Enter":
      if (k.repeat) return ignored;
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
  if (k.repeat) return ignored;
  const row = state.rows.find((r) => r.keys.includes(k.key.toLowerCase()));
  return row ? { state, outcome: { type: "chosen", row } } : ignored;
}
