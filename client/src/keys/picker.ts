// A small keyboard picker (ticket 21's agent picker, Ctrl+B A): a pure state machine from key
// presses to a choice, with no DOM. While it is open the window feeds it every keydown and stops
// each one, so nothing typed reaches a terminal.
//
// - Arrows (and Tab / Shift+Tab) move the selection, wrapping; Home and End go to the ends.
// - Enter chooses the selected item.
// - A first letter only one item has chooses it at once; one several share moves to the next of them.
// - Escape cancels, and so does the Ctrl+B prefix. Any other key does nothing.
import { isPrefix, type KeyPress } from "./keymap";

export interface PickerState<T extends string> {
  items: readonly T[];
  /** The selected item. */
  index: number;
}

export type PickerOutcome<T extends string> = { type: "moved" } | { type: "chosen"; item: T } | { type: "cancelled" } | { type: "ignored" };

/** A picker over `items` (not empty), on `selected` when it is one of them, else the first. */
export function openPicker<T extends string>(items: readonly T[], selected?: T): PickerState<T> {
  const i = selected === undefined ? -1 : items.indexOf(selected);
  return { items, index: Math.max(0, i) };
}

export function pickerKey<T extends string>(state: PickerState<T>, k: KeyPress): { state: PickerState<T>; outcome: PickerOutcome<T> } {
  const ignored = { state, outcome: { type: "ignored" } as const };
  if (k.composing) return ignored;
  if (isPrefix(k) || (k.key === "Escape" && !k.ctrl && !k.alt && !k.meta)) return { state, outcome: { type: "cancelled" } };
  if (k.ctrl || k.alt || k.meta) return ignored;
  const n = state.items.length;
  const to = (index: number) => ({ state: { ...state, index: ((index % n) + n) % n }, outcome: { type: "moved" } as const });
  switch (k.key) {
    case "Enter":
      return { state, outcome: { type: "chosen", item: state.items[state.index]! } };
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
  if (k.key.length !== 1) return ignored;
  const letter = k.key.toLowerCase();
  const matching = state.items.flatMap((item, i) => (item.toLowerCase().startsWith(letter) ? [i] : []));
  if (matching.length === 0) return ignored;
  if (matching.length === 1) return { state, outcome: { type: "chosen", item: state.items[matching[0]!]! } };
  return to(matching.find((i) => i > state.index) ?? matching[0]!);
}
