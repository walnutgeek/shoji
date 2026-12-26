// Which viewer a terminal's artifact link opens in (ticket 45), in the terminal's space: its one
// viewer; of several, the one you used last (focusing a tile is a use, so that is the one you
// focused last unless you've typed or scrolled in another since); with none, a new viewer tile,
// added as + tile → viewer adds one, but next to the terminal rather than the focused column. A
// viewer on a spine (folded or auto-folded) unfolds, and either way it is focused: you clicked to
// see it. Pure, like the column engine it drives.
import { columnOf, focus, type ClientState, type Row, type Screen } from "./columns";

export type LinkViewer =
  /** Open it in `viewer`; `state` is this client's state with that viewer unfolded and focused. */
  | { kind: "use"; viewer: string; state: ClientState }
  /** No viewer in the space: add one in a new column right of `afterColumn` (the terminal's). */
  | { kind: "add"; afterColumn: string | null };

/** Where a link clicked in the tile `terminal` opens, at time `now` (for the viewer's use). */
export function viewerForLink(r: Row, s: ClientState, screen: Screen, terminal: string, now: number): LinkViewer {
  const viewers = new Set(r.tiles.filter((t) => t.type === "viewer").map((t) => t.id));
  // Row order, left to right and top to bottom, so a tie (none used yet) is the leftmost.
  const inRow = r.columns.flatMap((c) => c.tiles).filter((t) => viewers.has(t));
  const pick = inRow.reduce<string | null>((best, t) => (best === null || (s.used[t] ?? 0) > (s.used[best] ?? 0) ? t : best), null);
  if (pick === null) return { kind: "add", afterColumn: columnOf(r, terminal)?.id ?? null };
  return { kind: "use", viewer: pick, state: focus(r, s, screen, pick, now) };
}
