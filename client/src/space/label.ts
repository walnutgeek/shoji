// What a tile is called in its header and on a spine (an agent tile by its entry, a shell tile by
// the program it names: what runs in its terminal's foreground, unless that is its own shell at the
// prompt), and the window's title.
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
  /** The entry an agent tile runs (`tileEntry`); null when that isn't known, and for other tiles. */
  agentEntry: string | null;
}

/** `agent · claude`; `shell · fresh` while a program runs in a shell tile; else the tile's type alone. */
function name(tile: LabelledTile): string {
  const what = tile.type === "agent" ? tile.agentEntry : tile.type === "shell" ? tile.program : null;
  return what ? `${tile.type} · ${what}` : tile.type;
}

/** A terminal tile's header: `shell · fresh · pinned · from t3`. `parentTerminal`: the terminal it was started from. */
export function tileLabel(tile: LabelledTile, parentTerminal?: string | null): string {
  return name(tile) + (tile.pinned ? " · pinned" : "") + (parentTerminal ? ` · from ${parentTerminal}` : "");
}

/** A tile's name on a spine, without the started-from arrow: `shell · fresh t4 ·pinned`. */
export function spineLabel(tile: LabelledTile): string {
  return `${name(tile)}${tile.terminal ? ` ${tile.terminal}` : ""}${tile.pinned ? " ·pinned" : ""}`;
}

/**
 * The window's title: `Tiles · /home/me/w/shoji · oma — Shoji`, the shown space's name only when you
 * renamed it, then its full path and its box. With no space, the box if there is one.
 */
export function windowTitle(space: { name?: string; dir: string } | null, box: string | null): string {
  const what = [space?.name, space?.dir, box].filter(Boolean).join(" · ");
  return what ? `${what} — Shoji` : "Shoji";
}
