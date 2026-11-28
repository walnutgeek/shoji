// Something new was shown for a space (ticket 22): what happens to its viewer tile on this client.
// Pure, like the engine it builds on.
// - A new review brings the viewer back as if the agent had asked for it (rule 6): a folded viewer
//   unfolds next to the agent tile if it fits, else stays folded with a badge; a closed one is
//   opened again right after the agent tile, and the engine then places it the same way (the
//   caller adds the tile with origin "agent", anchored to `open.after`). Focus never moves (rule 7)
//   and nothing else folds. A shell space (ticket 21) has no agent tile: its pinned shell tile
//   stands in for it.
// - A plain artifact only badges a folded viewer.
// - A visible viewer needs nothing here: its own page follows what was shown.
import { isVisible, reveal, type ClientLayout, type LayoutTile, type Screen } from "./engine";

/** What was shown: a new review (`show … --review`), or a plain artifact. */
export type ShowKind = "review" | "artifact";

export interface Arrival {
  layout: ClientLayout;
  /** The space has no viewer tile: open one in the shared row, after this tile (null: at the end). */
  open: { after: string | null } | null;
}

/** `l` must be in line with `tiles` (after `sync`): each tile is visible or folded. */
export function arrived(l: ClientLayout, tiles: LayoutTile[], screen: Screen, what: ShowKind, now: number): Arrival {
  const viewers = tiles.filter((t) => t.type === "viewer");
  if (viewers.some((t) => isVisible(l, t.id))) return { layout: l, open: null };
  // Beside the agent; in a shell space (ticket 21: no agent) beside its own pinned shell tile.
  const agent = tiles.find((t) => t.type === "agent" && t.pinned) ?? tiles.find((t) => t.type === "agent") ?? tiles.find((t) => t.type === "shell" && t.pinned);
  const v = viewers.find((t) => l.folded.includes(t.id));
  if (!v) return { layout: l, open: what === "review" ? { after: agent?.id ?? null } : null };
  if (what === "review") {
    const next = reveal(l, tiles, screen, v.id, now, agent?.id);
    // Visible again: in front of you, so no longer a badge (an earlier artifact may have left one).
    return { layout: isVisible(next, v.id) ? { ...next, badged: next.badged.filter((x) => x !== v.id) } : next, open: null };
  }
  return { layout: l.badged.includes(v.id) ? l : { ...l, badged: [...l.badged, v.id] }, open: null };
}
