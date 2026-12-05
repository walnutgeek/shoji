// What a tile is called in its header and on a spine, and the program a shell tile names
// there: what runs in its terminal's foreground, unless that is its own shell at the prompt.
import type { TerminalInfo } from "../runtime/runtime";
import type { TileType } from "./doc";

/** A shell sitting at its prompt: no program to name, and closing its tile needs no yes. */
export const SHELLS: ReadonlySet<string> = new Set(["bash", "zsh", "sh", "dash", "fish", "ksh", "mksh", "tcsh", "csh", "nu", "elvish", "xonsh"]);

/**
 * The program running in the terminal's foreground, as the OS names it (`vim`, `node`), when it
 * isn't the terminal's own shell at its prompt; null for that, and when finished or unknown.
 * A terminal started with a program directly (an agent, a dev server) names that program.
 */
export function programOf(t: TerminalInfo | undefined | null): string | null {
  const fg = t?.state === "live" ? t.foreground : null;
  if (!fg || (fg.pid === t!.pid && SHELLS.has(fg.name))) return null;
  return fg.name;
}

export interface LabelledTile {
  type: TileType;
  terminal: string | null;
  pinned: boolean;
  /** `programOf` its terminal. */
  program: string | null;
}

/** `shell · fresh` while a program runs in a shell tile; the tile's type otherwise. */
function name(tile: LabelledTile): string {
  return tile.type === "shell" && tile.program ? `shell · ${tile.program}` : tile.type;
}

/** A terminal tile's header: `shell · fresh · pinned · from t3`. `parentTerminal`: the terminal it was started from. */
export function tileLabel(tile: LabelledTile, parentTerminal?: string | null): string {
  return name(tile) + (tile.pinned ? " · pinned" : "") + (parentTerminal ? ` · from ${parentTerminal}` : "");
}

/** A tile's name on a spine, without the started-from arrow: `shell · fresh t4 ·pinned`. */
export function spineLabel(tile: LabelledTile): string {
  return `${name(tile)}${tile.terminal ? ` ${tile.terminal}` : ""}${tile.pinned ? " ·pinned" : ""}`;
}
