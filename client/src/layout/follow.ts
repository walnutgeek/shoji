// How this client follows a space's shared row (predictable layout, ticket 03): what the
// renderer feeds the column engine (`columns.ts`) when the doc, the window or an agent changes
// something. Pure, like the engine.
// - `follow`: after any change to the row, this client's state for it. Columns it hasn't laid out
//   yet ("Columns you didn't make") arrive by the engine's `arrive`: an agent's new tile with a
//   badge, another client's column or rearrangement without one; a column holding a tile you just made here is focused instead.
//   A focused tile that is gone moves focus as a close does.
// - `shown`: something new was shown for the space: a review brings its viewer back.
// - The old engine's saved layout (before the columns were shared), and its migration.
import { arrive, close, columnOf, emptyState, focus, initial, isSpine, parse, review, settle, type ClientState, type Column, type Row, type Screen } from "./columns";

/** What changed that the row alone doesn't say. Tile ids. */
export interface Hints {
  /** Tiles you just made here (a new tile, an unplaced terminal you added): their new column is focused. */
  mine?: ReadonlySet<string>;
  /** Tiles an agent started, or reopened for a review: their column gets a badge if it lands auto-folded, when the tile is new to this client. */
  agents?: ReadonlySet<string>;
}

/**
 * This client's state after the row changed (or the window, or nothing). `s0` null: first open on
 * this client, so nothing is folded and focus goes to the agent tile. `prev`: the row as this
 * client last laid it out, if it did in this session; a focused tile gone from it moves focus as
 * a close does (the tile below, else above, else the nearest shown column, right first).
 */
export function follow(row: Row, prev: Row | null, s0: ClientState | null, screen: Screen, hints: Hints = {}, now = 0): ClientState {
  const laidOut = (s: ClientState): ClientState => ({ ...s, seen: row.columns.map((c) => c.id), seenTiles: row.columns.flatMap((c) => c.tiles) });
  if (!s0) return laidOut(initial(row, screen));
  let s = s0;
  const tiles = new Set(row.columns.flatMap((c) => c.tiles));
  if (prev && s.focus && !tiles.has(s.focus) && columnOf(prev, s.focus)) s = close(prev, s, screen, s.focus).state;
  const seen = new Set(s.seen);
  const fresh = row.columns.filter((c) => !seen.has(c.id));
  const mine = fresh.flatMap((c) => c.tiles.filter((t) => hints.mine?.has(t)).slice(0, 1));
  const others = fresh.filter((c) => !c.tiles.some((t) => hints.mine?.has(t)));
  // Only a tile new to this client: an agent's tile that just moved to a new column (another
  // client's rearrangement) arrives without a badge.
  const known = new Set(s.seenTiles);
  const byAgent = (c: Column) => c.tiles.some((t) => hints.agents?.has(t) && !known.has(t));
  const agents = new Set(others.filter(byAgent).map((c) => c.id));
  // Your own first, in the row without the arriving ones (which never take room from yours), then those.
  const arriving = new Set(others.map((c) => c.id));
  const withoutArriving = { ...row, columns: row.columns.filter((c) => !arriving.has(c.id)) };
  for (const t of mine) s = focus(withoutArriving, s, screen, t, now);
  s = arrive(row, s, screen, others.map((c) => c.id), { badge: (id) => agents.has(id) });
  return settle(row, laidOut(s), screen);
}

/** You used a tile without moving focus (typing, scrolling): its last use is `now`. */
export function touch(s: ClientState, tile: string, now: number): ClientState {
  return { ...s, used: { ...s.used, [tile]: now } };
}

/** What was shown: a new review (`show … --review`), or a plain artifact. */
export type ShowKind = "review" | "artifact";

/** A tile as `shown` needs to know it. */
export interface ShownTile {
  id: string;
  type: "agent" | "shell" | "viewer";
  pinned: boolean;
}

/**
 * Something was shown for the space. A shown viewer needs nothing (its page follows). Otherwise:
 * - a review: a viewer you folded unfolds if the row fits with it shown, else it gets a badge; an
 *   auto-folded one gets a badge. With no viewer, `open` says to reopen one as a new column right
 *   of the agent's (`after`, the agent tile; in a shell space, its pinned shell tile).
 * - a plain artifact: a viewer on a spine gets a badge.
 * Focus never moves.
 */
export function shown(row: Row, s: ClientState, screen: Screen, tiles: ShownTile[], what: ShowKind): { state: ClientState; open: { after: string | null } | null } {
  const viewers = tiles.filter((t) => t.type === "viewer" && columnOf(row, t.id));
  const onSpine = (id: string) => isSpine(s, columnOf(row, id)!.id);
  if (viewers.some((v) => !onSpine(v.id))) return { state: s, open: null };
  const v = viewers[0];
  if (!v) {
    const agent = tiles.find((t) => t.type === "agent" && t.pinned) ?? tiles.find((t) => t.type === "agent") ?? tiles.find((t) => t.type === "shell" && t.pinned);
    return { state: s, open: what === "review" ? { after: agent?.id ?? null } : null };
  }
  if (what === "review") return { state: review(row, s, screen, v.id), open: null };
  return { state: s.badged.includes(v.id) ? s : { ...s, badged: [...s.badged, v.id] }, open: null };
}

/** This client's state of a row in tiles, for tests and the sidebar: each column's tiles, by its state. */
export interface TileView {
  /** Every column's tiles, left to right. */
  row: string[][];
  /** The shown columns' tiles. */
  shown: string[][];
  /** Tiles of columns you folded, in the order you folded them. */
  folded: string[];
  /** Tiles of auto-folded columns, in the order they folded. */
  autoFolded: string[];
  focus: string | null;
  badged: string[];
  used: Record<string, number>;
}

export function tileView(row: Row, s: ClientState): TileView {
  const tilesOf = (ids: string[]) => ids.flatMap((id) => row.columns.find((c) => c.id === id)?.tiles ?? []);
  return {
    row: row.columns.map((c) => [...c.tiles]),
    shown: row.columns.filter((c) => !isSpine(s, c.id)).map((c) => [...c.tiles]),
    folded: tilesOf(s.folded),
    autoFolded: tilesOf(s.autoFolded),
    focus: s.focus,
    badged: [...s.badged],
    used: { ...s.used },
  };
}

// ── The old engine's saved layout ──

/** A space's layout as the old engine saved it (before ticket 03), kept until it is migrated. `widths` is dropped. */
export interface LegacyLayout {
  legacy: true;
  /** Visible tiles: columns left to right, each top to bottom. */
  columns: string[][];
  /** Folded tiles, in the order they were folded. */
  folded: string[];
  badged: string[];
  focus: string | null;
  used: Record<string, number>;
}

/** What this client saved for a space: its state, or the old engine's layout not yet migrated. */
export type SavedLayout = ClientState | LegacyLayout;

export function isLegacy(v: SavedLayout): v is LegacyLayout {
  return "legacy" in v;
}

/** Reads a saved layout: the old engine's (it has `columns`) or a `ClientState`. */
export function parseSaved(v: unknown): SavedLayout {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return emptyState();
  const r = v as Record<string, unknown>;
  if (!("columns" in r) && !("legacy" in r)) return parse(v);
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
  const s = parse(v);
  return {
    legacy: true,
    columns: Array.isArray(r.columns) ? r.columns.map(strings).filter((c) => c.length > 0) : [],
    folded: s.folded,
    badged: s.badged,
    focus: s.focus,
    used: s.used,
  };
}

/**
 * The shared columns a client writes from its old layout, when a space has none yet (migration):
 * in the row's order, each of its old columns as one column, every other tile (folded ones) a
 * column of its own. Ids as the doc gives new ones: `c-<top tile id>`.
 */
export function legacyColumns(l: LegacyLayout, rowTiles: string[]): Column[] {
  const known = new Set(rowTiles);
  const placed = new Set<string>();
  const out: Column[] = [];
  for (const t of rowTiles) {
    if (placed.has(t)) continue;
    const tiles = (l.columns.find((c) => c.includes(t)) ?? [t]).filter((x) => known.has(x) && !placed.has(x));
    for (const x of tiles) placed.add(x);
    out.push({ id: `c-${tiles[0]}`, tiles, heights: tiles.map(() => 1 / tiles.length), min: null, max: null });
  }
  return out;
}

/**
 * This client's state from its old layout, for the shared columns: a column is folded if all its
 * tiles were (in the order they folded), and seen if all its tiles were known; focus, use and
 * badges carry over; every known tile is seen. Run `follow` on it next.
 */
export function migrate(l: LegacyLayout, columns: Column[]): ClientState {
  const known = new Set([...l.columns.flat(), ...l.folded]);
  const foldedAt = (c: Column) => Math.max(...c.tiles.map((t) => l.folded.indexOf(t)));
  const folded = columns
    .filter((c) => c.tiles.every((t) => l.folded.includes(t)))
    .sort((a, b) => foldedAt(a) - foldedAt(b))
    .map((c) => c.id);
  return { ...emptyState(), folded, focus: l.focus, used: { ...l.used }, badged: [...l.badged], seen: columns.filter((c) => c.tiles.every((t) => known.has(t))).map((c) => c.id), seenTiles: columns.flatMap((c) => c.tiles).filter((t) => known.has(t)) };
}
