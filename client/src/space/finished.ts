// The finished strip: what a terminal tile whose program ended says and offers at its bottom, and
// what `Ctrl+B r` and `Ctrl+B R` do in a tile. Pure: the renderer draws it (`finished-strip.ts`).
// The keys are prefix keys only: a program can end while you are typing, so a plain key does nothing.
import type { AgentChoice } from "./agents";
import type { TileView } from "./spaces";

export type FinishedTile = Pick<TileView, "type" | "status" | "agentEntry" | "parent">;

/** The tile's box: its line is down (reconnecting), and its agent entries (null: not read yet). */
export interface FinishedBox {
  down: boolean;
  choices: readonly AgentChoice[] | null;
}

/** `restart`: starts the tile again (`restartTile`): a new session of its entry, or a new shell. */
export interface FinishedAction {
  do: "restart" | "close";
  label: string;
  /** Its key, as the button shows it. */
  key: string;
}

export interface FinishedStrip {
  text: string;
  /** Why it can't be started again; null when it can. */
  note: string | null;
  actions: FinishedAction[];
}

const CLOSE: FinishedAction = { do: "close", label: "Close", key: "Ctrl+B x" };

/** The tile's strip; null while its program runs, and while its box is reconnecting (what it had is then not known to be gone). */
export function finishedStrip(tile: FinishedTile, box: FinishedBox): FinishedStrip | null {
  if (tile.type === "viewer" || tile.status.state === "live" || box.down) return null;
  // What an agent started in a shell tile (a dev server) ran without a shell.
  const who = tile.type === "agent" ? "Agent" : tile.parent ? "Program" : "Shell";
  const note = tile.type === "agent" ? cannotStart(tile.agentEntry, box.choices) : null;
  const start: FinishedAction = tile.type === "agent" ? { do: "restart", label: "New session", key: "Ctrl+B R" } : { do: "restart", label: "New shell", key: "Ctrl+B r" };
  return { text: `${who} ${ending(tile.status)}`, note, actions: note ? [CLOSE] : [start, CLOSE] };
}

function ending(status: Exclude<TileView["status"], { state: "live" }>): string {
  if (status.state === "missing") return "gone from its box";
  if (status.exitCode !== null) return `exited (${status.exitCode})`;
  if (status.reason === "exited") return "ended by a signal";
  if (status.reason === "killed") return "killed";
  return status.reason ? `ended (${status.reason.replaceAll("_", " ")})` : "ended";
}

/** Why an agent tile's entry can't be started again; entries not read yet are no reason. */
function cannotStart(entry: string | null, choices: readonly AgentChoice[] | null): string | null {
  if (entry === null) return "which agent ran here isn't known";
  return choices && !choices.some((c) => c.name === entry) ? `unknown agent ${entry}` : null;
}

/** What `Ctrl+B r` or `R` does in the focused tile (null: none): starts it again, or only hints. */
export function restartKey(key: "r" | "R", tile: FinishedTile | null, box: FinishedBox): { start: true } | { hint: string } {
  if (tile && box.down) return { hint: "The box is reconnecting" };
  const strip = tile && finishedStrip(tile, box);
  if (!strip) return { hint: "Nothing has finished in this tile" };
  if (strip.note) return { hint: `${strip.note}: Ctrl+B x closes the tile` };
  const start = strip.actions.find((a) => a.do === "restart")!;
  if (start.key.endsWith(key)) return { start: true };
  return { hint: `${start.key} starts a ${start.label.toLowerCase()} here` };
}
