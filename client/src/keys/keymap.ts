// Shoji's own keys: the Ctrl+B prefix (as in herdr and tmux) followed by one key. A pure state machine
// from key presses to commands, with no DOM: the renderer feeds it every keydown before xterm
// sees it, and stops each one whose outcome says `consume`, so no prefix sequence reaches the
// terminal.
//
// - Ctrl+B arms the prefix. There is no timeout: it stays armed until the next key (or until
//   the window loses focus, which cancels it), and the window shows that it is armed.
// - The next key runs its command and disarms. Holding Ctrl on that key changes nothing
//   (Ctrl+B then Ctrl+f folds), so the prefix can be typed without letting go of Ctrl.
// - Ctrl+B twice sends one literal Ctrl+B (\x02, readline's back-char) to the focused terminal.
// - Ctrl+Space is no longer the prefix (the macOS input-source switcher takes it): it passes.
// - Escape cancels. Any other key is swallowed, reported, and disarms: it never reaches the
//   terminal, so a mistyped command can't type into an agent.
// - Modifier keys alone keep it armed (Shift is how you type `?`). Keys an IME is composing pass.

import type { NavAction } from "../shared/viewer-nav";

/** One keydown, as the DOM reports it: `key` is the character or key name, `code` the physical key. */
export interface KeyPress {
  key: string;
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  composing?: boolean;
  /** The key is held down: this press repeats an earlier one. */
  repeat?: boolean;
}

export type Direction = "left" | "right" | "up" | "down";
export type NewTile = "agent" | "shell" | "viewer";

export type Command =
  | { type: "focus"; dir: Direction }
  | { type: "new"; tile: NewTile }
  /** Opens the + tile dialog: any of the box's agents, a shell or a viewer. */
  | { type: "pick-tile" }
  | { type: "fold" }
  | { type: "unfold" }
  | { type: "pin" }
  | { type: "close" }
  /** Starts the focused tile again, once its program has ended (`restartKey` in src/space/finished.ts). */
  | { type: "restart"; key: "r" | "R" }
  | { type: "space"; to: "next" | "previous" | number }
  | { type: "search" }
  | { type: "help" }
  | { type: "literal"; data: string };

/** What to do with a key press. `consume`: stop it, so the terminal (and everything else) never sees it. */
export type Outcome =
  | { type: "pass"; consume: false }
  | { type: "armed"; consume: true }
  | { type: "waiting"; consume: true }
  | { type: "cancelled"; consume: true }
  | { type: "unknown"; consume: true; key: string }
  | { type: "command"; consume: true; command: Command };

export interface KeyState {
  armed: boolean;
}

export interface Binding {
  /** As `KeyPress.key` reports them (except "Ctrl+B", the prefix again), and as the help shows them. */
  keys: string[];
  help: string;
  /** The command for one of `keys`; null for a key that only cancels. */
  command: (key: string) => Command | null;
}

const run = (c: Command) => () => c;

/** The key map, in the order the help lists it. */
export const BINDINGS: readonly Binding[] = [
  { keys: ["h", "ArrowLeft"], help: "focus the column on the left (onto a spine unfolds it)", command: run({ type: "focus", dir: "left" }) },
  { keys: ["j", "ArrowDown"], help: "focus the tile below", command: run({ type: "focus", dir: "down" }) },
  { keys: ["k", "ArrowUp"], help: "focus the tile above", command: run({ type: "focus", dir: "up" }) },
  { keys: ["l", "ArrowRight"], help: "focus the column on the right (onto a spine unfolds it)", command: run({ type: "focus", dir: "right" }) },
  { keys: ["a"], help: "new tile of the space's own agent, as a column right of the focused one (in a shell space: the + tile dialog)", command: run({ type: "new", tile: "agent" }) },
  { keys: ["A"], help: "+ tile: pick any agent, a shell or a viewer", command: run({ type: "pick-tile" }) },
  { keys: ["s", "c"], help: "new shell tile, as a column right of the focused one", command: run({ type: "new", tile: "shell" }) },
  { keys: ["v"], help: "new viewer tile, as a column right of the focused one", command: run({ type: "new", tile: "viewer" }) },
  { keys: ["f"], help: "fold the focused tile's column", command: run({ type: "fold" }) },
  { keys: ["u"], help: "unfold the column you folded last", command: run({ type: "unfold" }) },
  { keys: ["t"], help: "pin or unpin the focused tile (its column auto-folds last)", command: run({ type: "pin" }) },
  { keys: ["x"], help: "close the focused tile (asks first while a program runs)", command: run({ type: "close" }) },
  { keys: ["R"], help: "in a finished agent tile: start a new session in it", command: run({ type: "restart", key: "R" }) },
  { keys: ["r"], help: "in a finished tile: resume the session of its agent (claude or pi), or start a new shell", command: run({ type: "restart", key: "r" }) },
  { keys: ["n", "N"], help: "next space", command: run({ type: "space", to: "next" }) },
  { keys: ["p", "P"], help: "previous space", command: run({ type: "space", to: "previous" }) },
  { keys: ["1", "2", "3", "4", "5", "6", "7", "8", "9"], help: "jump to space 1–9", command: (k) => ({ type: "space", to: Number(k) }) },
  { keys: ["/"], help: "search the focused terminal", command: run({ type: "search" }) },
  { keys: ["?"], help: "show or hide these keys", command: run({ type: "help" }) },
  { keys: ["Ctrl+B"], help: "send Ctrl+B to the terminal", command: run({ type: "literal", data: "\x02" }) },
  { keys: ["Escape"], help: "cancel", command: () => null },
];

const byKey = new Map<string, Binding>(BINDINGS.flatMap((b) => b.keys.map((k) => [k, b] as const)));
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "OS", "Hyper", "Super"]);

export function idle(): KeyState {
  return { armed: false };
}

/** Whether this key press is the prefix itself: Ctrl+B, by its physical key, with no other modifier. */
export function isPrefix(k: KeyPress): boolean {
  return k.code === "KeyB" && k.ctrl && !k.alt && !k.shift && !k.meta;
}

/**
 * Whether this key press opens the settings (ticket 18): Ctrl+, (Cmd+, on macOS, `mac`), with no
 * other modifier. Not a Ctrl+B command: the renderer checks it before the prefix, as apps do.
 */
export function isSettingsKey(k: KeyPress, mac: boolean): boolean {
  return k.key === "," && !k.composing && !k.alt && !k.shift && (mac ? k.meta && !k.ctrl : k.ctrl && !k.meta);
}

/**
 * What this key press does in a viewer whose selected tab is a box server (#53), as a browser's
 * keys would: back, forward, refresh; null for anything else. macOS (`mac`): Cmd+[, Cmd+], Cmd+R.
 * Linux: Alt+←, Alt+→, Ctrl+R and F5. No other modifier with them. Not a Ctrl+B command: the viewer
 * checks it only when the prefix isn't armed, so Ctrl+B ←, → and r stay the prefix's.
 */
export function boxServerNavKey(k: KeyPress, mac: boolean): NavAction | null {
  if (k.composing || k.shift) return null;
  const only = (mod: "ctrl" | "alt" | "meta" | null) => (["ctrl", "alt", "meta"] as const).every((m) => k[m] === (m === mod));
  const r = k.key === "r" || k.key === "R";
  if (mac) {
    if (!only("meta")) return null;
    return k.key === "[" ? "back" : k.key === "]" ? "forward" : r ? "reload" : null;
  }
  if (only("alt")) return k.key === "ArrowLeft" ? "back" : k.key === "ArrowRight" ? "forward" : null;
  if (only("ctrl") && r) return "reload";
  if (only(null) && k.key === "F5") return "reload";
  return null;
}

/** Feeds one keydown to the state machine: the next state, and what to do with the key. */
export function press(state: KeyState, k: KeyPress): { state: KeyState; outcome: Outcome } {
  if (k.composing) return { state, outcome: { type: "pass", consume: false } };
  if (!state.armed) {
    if (isPrefix(k)) return { state: { armed: true }, outcome: { type: "armed", consume: true } };
    return { state, outcome: { type: "pass", consume: false } };
  }
  if (MODIFIERS.has(k.key)) return { state, outcome: { type: "waiting", consume: true } };
  const disarmed = idle();
  if (isPrefix(k)) return { state: disarmed, outcome: { type: "command", consume: true, command: byKey.get("Ctrl+B")!.command("Ctrl+B")! } };
  if (k.key === "Escape" && !k.alt && !k.meta) return { state: disarmed, outcome: { type: "cancelled", consume: true } };
  // Shift only counts through the character it makes (`?`, `N`): a shifted named key is no command.
  const named = k.key.length > 1;
  const binding = k.alt || k.meta || (named && k.shift) ? undefined : byKey.get(k.key);
  const command = binding?.command(k.key);
  if (!command) return { state: disarmed, outcome: { type: "unknown", consume: true, key: describe(k) } };
  return { state: disarmed, outcome: { type: "command", consume: true, command } };
}

/** Cancels an armed prefix (the window lost focus). */
export function cancel(_state: KeyState): KeyState {
  return idle();
}

/**
 * Which space a space command goes to, given the box's spaces in order and the shown one: next
 * and previous wrap around; a number is 1-based. Null when nothing would change (one space, the
 * shown one, or a number past the end).
 */
export function spaceTarget(ids: readonly string[], current: string | null, to: "next" | "previous" | number): string | null {
  if (ids.length === 0) return null;
  let target: string | undefined;
  if (typeof to === "number") target = ids[to - 1];
  else {
    const i = current === null ? -1 : ids.indexOf(current);
    if (i < 0) target = to === "next" ? ids[0] : ids[ids.length - 1];
    else target = ids[(i + (to === "next" ? 1 : -1) + ids.length) % ids.length];
  }
  return target === undefined || target === current ? null : target;
}

function describe(k: KeyPress): string {
  const mods = [k.ctrl && "Ctrl", k.alt && "Alt", k.meta && "Meta", k.shift && k.key.length > 1 && "Shift"].filter(Boolean);
  return [...mods, k.key === " " ? "Space" : k.key].join("+");
}
