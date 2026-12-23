// The `shoji` doc: the spaces on one box and their tiles, shared by every client of that box.
// Pure data and pure changes (each returns a new doc), so a change can be applied again to a
// fresher doc when a write loses a version race. No hc, DOM or Electron here.
//
// Shape (JSON, schema 1; 2 while a space's agent is neither claude nor pi; 3 once a space's
// columns are written; see `SCHEMA`):
//   { schema: 1 | 2 | 3,
//     spaces: [{ id, dir, project, agent: <entry name> | "shell", name?,   // "claude", "claude-ultra"
//                tiles: [{ id, type: "agent" | "shell", terminal: "t7", order, pinned }
//                      | { id, type: "viewer", order, pinned }],   // a viewer has no terminal
//                columns?: [{ id, tiles: ["a", "b"], heights: [0.6, 0.4],   // top to bottom
//                             min: { value: 100, unit: "cells" } | null, max: ... }] }],
//     unplaced: ["t9"] }        // live terminals in no space, with no parent in one (ticket 10)
// `terminal` is the terminal's address on this box without the box prefix (`t7`, not `box/t7`):
// the doc lives on the box, and each client may call the box by a different name.
// Fields this client doesn't know are kept through its changes, so an older client never drops
// what a newer one wrote.

import { MAX_STACK, TERMINAL_CHROME, VIEWER_CHROME } from "../layout/limits";
import { sameWidth, type Cell as LayoutCell, type Column, type TileDrop, type Width, type WidthUnit } from "../layout/columns";

// One column type for the doc and the layout engine: the doc stores the engine's `Column` as it is.
export type { Column, TileDrop, Width, WidthUnit };

/** The hc doc name. */
export const DOC_NAME = "shoji";
/** A space with no agent of its own (ticket 21): its `agent`. Never an entry name. */
export const SHELL = "shell";
/**
 * The newest schema this client knows. A doc is schema 1 unless a space's agent is something other
 * than `claude` or `pi`: a shell space (`agent: "shell"`, ticket 21) or another agent entry
 * (`claude-ultra`, ticket 27). While one is there it is 2, and removing the last one drops it back
 * to 1. A schema 1 client drops a space whose agent it doesn't know when it reads the doc, so its
 * next write would lose that space: at 2 it refuses to write at all ("update it") and the stored
 * doc stays whole. A schema 2 client from before ticket 27 keeps a space of any agent name and
 * treats one it doesn't know as a shell space, so entries needed no schema 3 then.
 *
 * Schema 3 (predictable layout): a space's `columns` are shared. A doc is raised to 3 the first
 * time a space's columns are written (`adoptColumns` and every other column change), and is never
 * lowered. A schema 2 client keeps the columns field when it reads the doc, but would not keep it
 * right through its own tile changes, so it refuses to write a schema 3 doc. A client finding a
 * schema newer than this one says so (`isNewerDoc`).
 */
export const SCHEMA = 3;
/** What a doc whose spaces all run claude or pi is, so older clients keep working with it. */
const BASE_SCHEMA = 1;
const SHELL_SPACE_SCHEMA = 2;
const COLUMNS_SCHEMA = 3;

/** The agent kinds whose programs Shoji knows by name (`claude`, `pi`): a space's agent before ticket 27. */
export type AgentKind = "claude" | "pi";
export const AGENT_KINDS: readonly AgentKind[] = ["claude", "pi"];
/**
 * What a space runs: the name of one of its box's agent entries (ticket 27: `claude`,
 * `claude-ultra`, `aider`, see `agents.ts`), or "shell" (one pinned shell tile and no agent,
 * ticket 21). A name the box no longer lists is kept as it is: the space shows "unknown agent".
 */
export type SpaceAgent = string;
/**
 * The names a schema 1 client knows (before ticket 21 a space's agent was one of these kinds). A
 * doc whose spaces all use them stays schema 1, exactly as it was.
 */
export const BASE_AGENTS: readonly string[] = ["claude", "pi"];

/** The entry name a space's `a` key opens; null for a shell space. */
export function spaceEntry(space: Pick<Space, "agent">): string | null {
  return space.agent === SHELL ? null : space.agent;
}

/** A schema 1 client would keep the space: its agent is one of the names it knew. */
function isBaseSpace(space: Pick<Space, "agent">): boolean {
  return BASE_AGENTS.includes(space.agent);
}
export type TerminalTileType = "agent" | "shell";
export type TileType = TerminalTileType | "viewer";

interface TileBase {
  id: string;
  /** Position in the space's row: ascending, not necessarily contiguous. */
  order: number;
  /** Never folded automatically. */
  pinned: boolean;
}

/** A tile showing an hc terminal on the box. */
export interface TerminalTile extends TileBase {
  type: TerminalTileType;
  /** Box-relative terminal address (`t7`). */
  terminal: string;
  /**
   * An agent tile started from an entry other than its space's own (your choice in the + tile dialog): that
   * entry's name, for its usage badge (ticket 28). Null: which entry isn't known (an agent another
   * agent started, or one added by hand that could be several), so it is never started again as the
   * wrong one. Absent: the space's entry. Older clients keep it (tiles are copied whole), so no
   * schema change.
   */
  entry?: string | null;
  /**
   * The finished terminal this tile had before it was started again (`restartTile`): placing leaves
   * it alone until it is removed. Older clients keep it too.
   */
  replaced?: string;
}

/** A tile showing the gateway's viewer page for the space's project (ticket 12): no terminal behind it. */
export interface ViewerTile extends TileBase {
  type: "viewer";
}

export type Tile = TerminalTile | ViewerTile;
/** A tile as `addTile` takes it: `order` comes from where it goes. */
export type NewTile = Omit<TerminalTile, "order"> | Omit<ViewerTile, "order">;

export function isTerminalTile(t: Tile): t is TerminalTile {
  return t.type !== "viewer";
}

export interface Space {
  id: string;
  /** The project directory on the box, absolute. */
  dir: string;
  /** The gateway's name for that project (git top-level basename, slugified). */
  project: string;
  agent: SpaceAgent;
  /** What the sidebar calls the space, when you renamed it; otherwise its project. */
  name?: string;
  /** In row order: ascending `order`. With columns stored, that is the columns' order, left to right and top to bottom. */
  tiles: Tile[];
  /**
   * The space's columns, left to right, as shared (schema 3). Absent until a client first writes
   * them: read them with `spaceColumns`, which gives one column per tile then. When present, every
   * tile is in exactly one column.
   */
  columns?: Column[];
}

/**
 * A client's terminal cell width in px (of the layout engine's `Cell`): converts a column's width
 * limits between cells and px when it changes between holding a terminal and only viewers.
 */
export type Cell = Pick<LayoutCell, "width">;

export interface ShojiDoc {
  schema: number;
  spaces: Space[];
  /**
   * Live terminals on the box in no space and with no parent in one (started from a shell outside
   * Shoji, say), box-relative, oldest first. The sidebar lists them; you add them to a space by hand.
   */
  unplaced: string[];
}

/** What placing needs to know about one terminal on the box. */
export interface BoxTerminal {
  /** Box-relative (`t7`). */
  terminal: string;
  /** The terminal it was started from (hc's `parent`, set once at start), box-relative; null for none. */
  parent: string | null;
  live: boolean;
  /** It runs one of the box's agent entries (by its argv, `kindOfArgv`), so it is an agent tile. */
  agent: boolean;
  /**
   * Just started, perhaps by a client about to add it as a tile itself: not offered as unplaced yet.
   * (Joining its parent's space doesn't wait: no client adds a terminal that has a parent.)
   */
  settling?: boolean;
}

export function emptyDoc(): ShojiDoc {
  return { schema: BASE_SCHEMA, spaces: [], unplaced: [] };
}

/** Reads a doc value as stored; anything malformed is dropped rather than failing the whole doc. */
export function parseDoc(value: unknown): ShojiDoc {
  if (!isRecord(value)) return emptyDoc();
  return {
    ...value,
    schema: typeof value.schema === "number" ? value.schema : BASE_SCHEMA,
    spaces: Array.isArray(value.spaces) ? value.spaces.flatMap((s) => (isSpace(s) ? [parseSpace(s)] : [])) : [],
    unplaced: Array.isArray(value.unplaced) ? value.unplaced.filter((t): t is string => typeof t === "string") : [],
  };
}

/** Adds the space; a space whose agent isn't claude or pi (a shell space, or another entry) raises the doc to schema 2 (see `SCHEMA`). */
export function addSpace(doc: ShojiDoc, space: Space): ShojiDoc {
  const schema = isBaseSpace(space) ? doc.schema : Math.max(doc.schema, SHELL_SPACE_SCHEMA);
  return { ...doc, schema, spaces: [...doc.spaces, space] };
}

/**
 * Removes the space and its tiles from the doc (ending their terminals is the caller's job). When
 * the last space whose agent isn't claude or pi goes (shell spaces, other entries: a schema 1
 * client would drop them), a schema 2 doc drops back to 1, so older clients can write it again.
 * A schema newer than 2 is never lowered.
 */
export function removeSpace(doc: ShojiDoc, spaceId: string): ShojiDoc {
  if (!doc.spaces.some((s) => s.id === spaceId)) return doc;
  const spaces = doc.spaces.filter((s) => s.id !== spaceId);
  const schema = doc.schema === SHELL_SPACE_SCHEMA && spaces.every(isBaseSpace) ? BASE_SCHEMA : doc.schema;
  return { ...doc, schema, spaces };
}

/**
 * The doc was saved by a newer Shoji (a schema this client doesn't know): this client must not
 * write it. `known`: the schema the client knows, this one's by default (tests ask for an older client's).
 */
export function isNewerDoc(doc: Pick<ShojiDoc, "schema">, known: number = SCHEMA): boolean {
  return doc.schema > known;
}

/** Names the space; a blank name drops it, so the space is called after its project again. */
export function renameSpace(doc: ShojiDoc, spaceId: string, name: string): ShojiDoc {
  const trimmed = name.trim();
  return mapSpace(doc, spaceId, (s) => {
    if ((s.name ?? "") === trimmed) return s;
    const { name: _old, ...rest } = s;
    return trimmed ? { ...rest, name: trimmed } : rest;
  });
}

/** What the sidebar shows for a space: its name, else its project. */
export function spaceName(space: Pick<Space, "name" | "project">): string {
  return space.name || space.project;
}

/**
 * Adds a tile right after the tile `after` in the space's row (the tiles behind it move along),
 * or at the end of the row when `after` is not given or not in the space. With columns stored, the
 * tile is a new column right of the column `after` is in, or at the end.
 */
export function addTile(doc: ShojiDoc, spaceId: string, tile: NewTile, after?: string): ShojiDoc {
  return mapSpace(doc, spaceId, (s) => {
    if (s.columns) {
      const at = after === undefined ? -1 : s.columns.findIndex((c) => c.tiles.includes(after));
      return withNewTileColumn(s, tile, at < 0 ? s.columns.length : at + 1);
    }
    const prev = after === undefined ? undefined : s.tiles.find((t) => t.id === after);
    if (!prev) {
      const order = s.tiles.reduce((max, t) => Math.max(max, t.order + 1), 0);
      return { ...s, tiles: [...s.tiles, { ...tile, order } as Tile] };
    }
    const order = prev.order + 1;
    const moved = s.tiles.map((t) => (t.order >= order ? { ...t, order: t.order + 1 } : t));
    return { ...s, tiles: [...moved, { ...tile, order } as Tile].sort((a, b) => a.order - b.order) };
  });
}

/** Pins or unpins a tile (a column with a pinned tile auto-folds last). */
export function setPinned(doc: ShojiDoc, spaceId: string, tileId: string, pinned: boolean): ShojiDoc {
  return mapSpace(doc, spaceId, (s) =>
    s.tiles.some((t) => t.id === tileId && t.pinned !== pinned) ? { ...s, tiles: s.tiles.map((t) => (t.id === tileId ? { ...t, pinned } : t)) } : s,
  );
}

/**
 * Starts a finished tile again: `terminal`, just started, takes the place of `finished` under the
 * same tile, which keeps its id, place, width and pin. A tile not on `finished` (any more: another
 * client was first) is left alone.
 */
export function restartTile(doc: ShojiDoc, tileId: string, finished: string, terminal: string): ShojiDoc {
  const s = doc.spaces.find((x) => x.tiles.some((t) => t.id === tileId && isTerminalTile(t) && t.terminal === finished));
  if (!s) return doc;
  return mapSpace(doc, s.id, (x) => ({ ...x, tiles: x.tiles.map((t) => (t.id === tileId ? ({ ...t, terminal, replaced: finished } as TerminalTile) : t)) }));
}

/**
 * Removes the tile. With columns stored, its column loses it: the tile's height share goes to the
 * others in proportion, and a column left empty is removed. A column left with only viewers has
 * its width limits converted to px with `cell`, the caller's cell size (without one they keep
 * their unit).
 */
export function removeTile(doc: ShojiDoc, spaceId: string, tileId: string, cell?: Cell): ShojiDoc {
  return mapSpace(doc, spaceId, (s) => {
    if (!s.tiles.some((t) => t.id === tileId)) return s;
    const tiles = s.tiles.filter((t) => t.id !== tileId);
    if (!s.columns) return { ...s, tiles };
    return withStoredColumns({ ...s, tiles }, fitUnits(withoutTile(s.columns, tileId), tiles, cell));
  });
}

/**
 * Brings the doc in line with the box's terminals (all of them, in any order). Only terminal tiles
 * count; viewer tiles (no terminal) are left where they are:
 * - a terminal in no space whose parent is a tile's terminal joins that tile's space, unpinned,
 *   right after the parent and the parent's earlier children (an agent-started tile: a sub-agent, a
 *   dev server, a test watcher). Its children follow it, also in this same change;
 * - a live terminal in no space with no parent in one goes into the unplaced list, unless settling;
 * - unplaced entries for terminals gone, finished, or now in a space are dropped.
 * `newId` names new tiles. The same doc comes back when nothing changes, and applying it again to
 * its own result changes nothing, so every client of the box can run it on every change.
 */
export function placeTerminals(doc: ShojiDoc, terminals: BoxTerminal[], newId: () => string): ShojiDoc {
  const byNumber = [...terminals].sort((a, b) => terminalNumber(a.terminal) - terminalNumber(b.terminal) || (a.terminal < b.terminal ? -1 : 1));
  const parentOf = new Map(terminals.map((t) => [t.terminal, t.parent]));
  const descends = (t: string, ancestor: string) => {
    for (let p = parentOf.get(t), hops = 0; p && hops < 64; p = parentOf.get(p), hops++) if (p === ancestor) return true;
    return false;
  };
  let next = doc;
  const where = () => new Map(next.spaces.flatMap((s) => s.tiles.filter(isTerminalTile).map((t) => [t.terminal, { space: s, tile: t }] as const)));
  let placed = where();
  // Finished terminals whose tiles were started again: about to be removed, not to be placed.
  const replaced = new Set(doc.spaces.flatMap((s) => s.tiles.flatMap((t) => (isTerminalTile(t) && t.replaced ? [t.replaced] : []))));
  for (const t of byNumber) {
    if (placed.has(t.terminal) || !t.parent || (!t.live && replaced.has(t.terminal))) continue;
    const parent = placed.get(t.parent);
    if (!parent) continue;
    // After the parent and the tiles right behind it that descend from it: siblings keep their order.
    let after: Tile = parent.tile;
    for (const x of parent.space.tiles.slice(parent.space.tiles.indexOf(parent.tile) + 1)) {
      if (!isTerminalTile(x) || !descends(x.terminal, t.parent)) break;
      after = x;
    }
    next = addTile(next, parent.space.id, { id: newId(), type: t.agent ? "agent" : "shell", terminal: t.terminal, pinned: false, ...(t.agent ? { entry: null } : {}) }, after.id);
    placed = where();
  }
  const live = new Map(terminals.map((t) => [t.terminal, t]));
  const kept = next.unplaced.filter((x) => live.get(x)?.live === true && !placed.has(x));
  const added = byNumber.filter((t) => t.live && !t.settling && !placed.has(t.terminal) && !kept.includes(t.terminal)).map((t) => t.terminal);
  const unplaced = [...kept, ...added];
  if (unplaced.length !== next.unplaced.length || unplaced.some((x, i) => x !== next.unplaced[i])) next = { ...next, unplaced };
  return next;
}

/**
 * You add an unplaced terminal to a space: as a tile right after `after` (the focused tile), and
 * out of the unplaced list. A terminal already in a space, or a space that isn't there, changes nothing.
 * `entry`: an agent tile's, as the doc keeps it (`TerminalTile.entry`).
 */
export function placeUnplaced(doc: ShojiDoc, terminal: string, spaceId: string, tile: Pick<TerminalTile, "id" | "type" | "entry">, after?: string): ShojiDoc {
  if (!findSpace(doc, spaceId) || doc.spaces.some((s) => s.tiles.some((t) => isTerminalTile(t) && t.terminal === terminal))) return doc;
  const next = addTile(doc, spaceId, { ...tile, terminal, pinned: false }, after);
  return { ...next, unplaced: next.unplaced.filter((x) => x !== terminal) };
}

/** `t12` → 12, so terminals sort in the order they started; other shapes sort last. */
function terminalNumber(terminal: string): number {
  const m = /^t(\d+)$/.exec(terminal);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

export function findSpace(doc: ShojiDoc, spaceId: string): Space | undefined {
  return doc.spaces.find((s) => s.id === spaceId);
}

function mapSpace(doc: ShojiDoc, spaceId: string, f: (s: Space) => Space): ShojiDoc {
  let changed = false;
  const spaces = doc.spaces.map((s) => {
    if (s.id !== spaceId) return s;
    const next = f(s);
    if (next !== s) changed = true;
    return next;
  });
  return changed ? { ...doc, spaces } : doc;
}

function parseSpace(s: Record<string, unknown> & Omit<Space, "tiles" | "columns">): Space {
  const tiles = Array.isArray(s.tiles) ? s.tiles.filter(isTile) : [];
  const { name, columns, ...rest } = s;
  const space: Space = { ...rest, ...(typeof name === "string" && name ? { name } : {}), tiles: tiles.map(parseTile).sort((a, b) => a.order - b.order) };
  return Array.isArray(columns) ? withStoredColumns(space, mendColumns(space.tiles, columns)) : space;
}

/** A copy of a stored tile; a viewer that names a terminal (it has none) reads without one. */
function parseTile(t: Tile): Tile {
  if (t.type !== "viewer") return { ...t };
  const { terminal: _none, ...rest } = t as ViewerTile & { terminal?: unknown };
  return rest;
}

function isSpace(v: unknown): v is Record<string, unknown> & Omit<Space, "tiles"> {
  return (
    isRecord(v) &&
    typeof v.id === "string" &&
    typeof v.dir === "string" &&
    typeof v.project === "string" &&
    // Any string: an entry name, which the box may not list (then "unknown agent").
    typeof v.agent === "string" &&
    v.agent !== ""
  );
}

function isTile(v: unknown): v is Tile {
  return (
    isRecord(v) &&
    typeof v.id === "string" &&
    (((v.type === "agent" || v.type === "shell") && typeof v.terminal === "string") || v.type === "viewer") &&
    typeof v.order === "number" &&
    typeof v.pinned === "boolean"
  );
}

// ---- Columns ----

/**
 * The space's columns: as shared, or, when none are stored yet, one column per tile in row order
 * (in memory only: nothing is written until a column change, or `adoptColumns`).
 */
export function spaceColumns(space: Pick<Space, "tiles" | "columns">): Column[] {
  return space.columns ?? mendColumns(space.tiles, []);
}

/**
 * The first upgraded client to open a space writes its columns as the shared ones (migration to
 * schema 3). A space that already has columns stored keeps them: the first writer wins. The columns
 * are mended as when read (see `mendColumns`).
 */
export function adoptColumns(doc: ShojiDoc, spaceId: string, columns: Column[]): ShojiDoc {
  const s = findSpace(doc, spaceId);
  if (!s || s.columns) return doc;
  return raise(mapSpace(doc, spaceId, (x) => withStoredColumns(x, mendColumns(x.tiles, columns))));
}

/** A new column's id for `tileId`, unique among `columns`: `c-<tile id>`, with `-2`, `-3`... when taken. Exported so a client that drags a tile out knows the column it makes. */
export function columnIdFor(columns: Column[], tileId: string): string {
  const taken = new Set(columns.map((c) => c.id));
  let id = `c-${tileId}`;
  for (let n = 2; taken.has(id); n++) id = `c-${tileId}-${n}`;
  return id;
}

function newColumn(id: string, tiles: string[]): Column {
  return { id, tiles, heights: equalShares(tiles.length), min: null, max: null };
}

function equalShares(n: number): number[] {
  return Array.from({ length: n }, () => 1 / n);
}

/**
 * Columns as given (stored, or adopted) made right for the space's tiles: a column that isn't
 * one, or whose id another column already has, is dropped; unknown tiles are dropped, a tile in
 * two columns stays in the first, a column keeps at most `MAX_STACK` tiles, and a column left with
 * none is gone; a tile in no column then gets its own column at the end, in row order. Heights that
 * don't fit the tiles become equal shares, and a malformed limit reads as none. A column's other
 * fields are kept, for a newer client.
 */
function mendColumns(tiles: Tile[], given: readonly unknown[]): Column[] {
  const known = new Set(tiles.map((t) => t.id));
  const placed = new Set<string>();
  const ids = new Set<string>();
  const out: Column[] = [];
  for (const c of given) {
    if (!isRecord(c) || typeof c.id !== "string" || ids.has(c.id) || !Array.isArray(c.tiles)) continue;
    ids.add(c.id);
    const raw: unknown[] = c.tiles;
    const heights = Array.isArray(c.heights) && c.heights.length === raw.length && c.heights.every(isShare) ? (c.heights as number[]) : null;
    const keep: number[] = [];
    raw.forEach((t, i) => {
      if (typeof t === "string" && known.has(t) && !placed.has(t) && keep.length < MAX_STACK) {
        placed.add(t);
        keep.push(i);
      }
    });
    if (!keep.length) continue;
    out.push({
      ...c,
      id: c.id,
      tiles: keep.map((i) => raw[i] as string),
      heights: heights ? normalized(keep.map((i) => heights[i]!)) : equalShares(keep.length),
      min: parseLimit(c.min),
      max: parseLimit(c.max),
    });
  }
  for (const t of tiles) if (!placed.has(t.id)) out.push(newColumn(columnIdFor(out, t.id), [t.id]));
  return out;
}

function isShare(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function parseLimit(v: unknown): Width | null {
  return isRecord(v) && isShare(v.value) && (v.unit === "cells" || v.unit === "px") ? { ...v, value: v.value, unit: v.unit } : null;
}

/** The space with these (mended) columns stored, its tiles in their order: left to right, top to bottom. */
function withStoredColumns(space: Space, columns: Column[]): Space {
  const byId = new Map(space.tiles.map((t) => [t.id, t]));
  const tiles = columns.flatMap((c) => c.tiles).map((id, order) => ({ ...byId.get(id)!, order }));
  return { ...space, tiles, columns };
}

/** The space with `tile` added as a new column at `index` in its row (its columns are stored). */
function withNewTileColumn(s: Space, tile: NewTile, index: number): Space {
  const columns = s.columns ?? spaceColumns(s);
  const next = [...columns];
  next.splice(index, 0, newColumn(columnIdFor(columns, tile.id), [tile.id]));
  return withStoredColumns({ ...s, tiles: [...s.tiles, { ...tile, order: 0 } as Tile] }, next);
}

/**
 * A new tile as a column of its own, right of the column `afterColumn` (at the end when not given
 * or not there). Writes the space's columns.
 */
export function addTileColumn(doc: ShojiDoc, spaceId: string, tile: NewTile, afterColumn?: string): ShojiDoc {
  return raiseIfChanged(doc, mapSpace(doc, spaceId, (s) => {
    const columns = spaceColumns(s);
    const at = afterColumn === undefined ? -1 : columns.findIndex((c) => c.id === afterColumn);
    return withNewTileColumn({ ...s, columns }, tile, at < 0 ? columns.length : at + 1);
  }));
}

/**
 * Moves a tile (a drag). A tile dragged out makes a new column with no limits; a tile dropped into
 * a stack gets an equal height share and the others scale down; a swap leaves both columns' ids,
 * heights and limits where they are. A column that changes between holding a terminal and only
 * viewers has its limits converted with `cell`, the caller's cell size. A drop that changes nothing
 * (or is refused) returns the doc as it was. Writes the space's columns.
 */
export function moveTile(doc: ShojiDoc, spaceId: string, tileId: string, drop: TileDrop, cell?: Cell): ShojiDoc {
  return changeColumns(doc, spaceId, cell, (columns) => {
    const src = columns.find((c) => c.tiles.includes(tileId));
    if (!src) return null;
    const i = columns.indexOf(src);
    if (drop.kind === "swap") {
      const dst = columns.find((c) => c.tiles.includes(drop.tile));
      if (!dst || drop.tile === tileId) return null;
      const swap = (c: Column) => ({ ...c, tiles: c.tiles.map((t) => (t === tileId ? drop.tile : t === drop.tile ? tileId : t)) });
      return columns.map((c) => (c === src || c === dst ? swap(c) : c));
    }
    if (drop.kind === "stack") {
      const dst = columns.find((c) => c.id === drop.column);
      if (!dst) return null;
      if (dst === src) {
        const j = src.tiles.indexOf(tileId);
        const at = Math.min(Math.max(0, j < drop.index ? drop.index - 1 : drop.index), src.tiles.length - 1);
        if (at === j) return null;
        const tiles = src.tiles.filter((t) => t !== tileId);
        const heights = src.heights.filter((_, k) => k !== j);
        tiles.splice(at, 0, tileId);
        heights.splice(at, 0, src.heights[j]!);
        return columns.map((c) => (c === src ? { ...c, tiles, heights } : c));
      }
      if (dst.tiles.length >= MAX_STACK) return null;
      return withoutTile(columns, tileId).map((c) => (c.id === dst.id ? insertInto(c, tileId, drop.index) : c));
    }
    // A new column. A tile alone in its column, dropped right beside it, stays where it is.
    if (src.tiles.length === 1 && (drop.index === i || drop.index === i + 1)) return null;
    const gone = src.tiles.length === 1;
    const next = withoutTile(columns, tileId);
    const at = Math.min(Math.max(0, gone && i < drop.index ? drop.index - 1 : drop.index), next.length);
    next.splice(at, 0, newColumn(columnIdFor(columns, tileId), [tileId]));
    return next;
  });
}

/** Moves a column (a drag by its grip or spine) to `index`, a place between columns counted before the move. */
export function moveColumn(doc: ShojiDoc, spaceId: string, columnId: string, index: number): ShojiDoc {
  return changeColumns(doc, spaceId, undefined, (columns) => {
    const from = columns.findIndex((c) => c.id === columnId);
    if (from < 0) return null;
    const to = Math.min(Math.max(0, from < index ? index - 1 : index), columns.length - 1);
    if (to === from) return null;
    const next = columns.filter((_, k) => k !== from);
    next.splice(to, 0, columns[from]!);
    return next;
  });
}

/**
 * Sets the height shares of a column's tiles (a drag of a line in the stack): one positive number
 * per tile, stored as fractions summing to 1; else nothing changes.
 */
export function setHeights(doc: ShojiDoc, spaceId: string, columnId: string, heights: number[]): ShojiDoc {
  return changeColumns(doc, spaceId, undefined, (columns) => {
    const c = columns.find((x) => x.id === columnId);
    if (!c || heights.length !== c.tiles.length || !heights.every(isShare)) return null;
    const next = normalized(heights);
    if (next.every((h, k) => h === c.heights[k])) return null;
    return columns.map((x) => (x === c ? { ...x, heights: next } : x));
  });
}

/** Shares as fractions summing to 1. */
function normalized(heights: number[]): number[] {
  const sum = heights.reduce((a, b) => a + b, 0);
  return heights.map((h) => h / sum);
}

/**
 * Sets a column's width minimum and/or maximum (a drag of its edge), counted in the column's unit
 * (`columnUnit`: cells when it has a terminal, px when it holds only viewers). Null clears one, a
 * field not given is kept, and a value that isn't a positive number changes nothing. Keeping
 * minimum below maximum and above the floor is the caller's rule.
 */
export function setWidthLimits(doc: ShojiDoc, spaceId: string, columnId: string, limits: { min?: number | null; max?: number | null }): ShojiDoc {
  const ok = (v: number | null | undefined) => v === undefined || v === null || isShare(v);
  if (!ok(limits.min) || !ok(limits.max)) return doc;
  return changeColumns(doc, spaceId, undefined, (columns, s) => {
    const c = columns.find((x) => x.id === columnId);
    if (!c) return null;
    const unit = columnUnit(s, c);
    const limit = (v: number | null | undefined, old: Width | null) => (v === undefined ? old : v === null ? null : { value: v, unit });
    const next = { ...c, min: limit(limits.min, c.min), max: limit(limits.max, c.max) };
    if (sameWidth(next.min, c.min) && sameWidth(next.max, c.max)) return null;
    return columns.map((x) => (x === c ? next : x));
  });
}

/** Clears a column's width minimum and maximum (a double-click on its edge). */
export function clearWidthLimits(doc: ShojiDoc, spaceId: string, columnId: string): ShojiDoc {
  return setWidthLimits(doc, spaceId, columnId, { min: null, max: null });
}

/** What the column's width limits are counted in: cells when it has a terminal, px when it holds only viewers. */
export function columnUnit(space: Pick<Space, "tiles">, column: Pick<Column, "tiles">): WidthUnit {
  return space.tiles.some((t) => column.tiles.includes(t.id) && isTerminalTile(t)) ? "cells" : "px";
}

/**
 * A column change: `f` gets the space's columns (stored, or one per tile when none are) and returns
 * them changed, or null for no change. The result is stored, the tiles' order follows it, limits
 * whose column changed kind are converted with `cell`, and the doc is raised to schema 3.
 */
function changeColumns(doc: ShojiDoc, spaceId: string, cell: Cell | undefined, f: (columns: Column[], s: Space) => Column[] | null): ShojiDoc {
  return raiseIfChanged(doc, mapSpace(doc, spaceId, (s) => {
    const next = f(spaceColumns(s), s);
    return next ? withStoredColumns(s, fitUnits(next, s.tiles, cell)) : s;
  }));
}

/** The columns without the tile: its height share goes to the others in proportion, and a column left empty is gone. */
function withoutTile(columns: Column[], tileId: string): Column[] {
  return columns.flatMap((c) => {
    const j = c.tiles.indexOf(tileId);
    if (j < 0) return [c];
    if (c.tiles.length === 1) return [];
    const heights = c.heights.filter((_, k) => k !== j);
    const sum = heights.reduce((a, b) => a + b, 0);
    return [{ ...c, tiles: c.tiles.filter((t) => t !== tileId), heights: heights.map((h) => h / sum) }];
  });
}

/** The column with the tile stacked at `index`: an equal share of the height, the others scaled down in proportion. */
function insertInto(c: Column, tileId: string, index: number): Column {
  const n = c.tiles.length + 1;
  const sum = c.heights.reduce((a, b) => a + b, 0);
  const at = Math.min(Math.max(0, index), c.tiles.length);
  const tiles = [...c.tiles];
  const heights = c.heights.map((h) => ((h / sum) * (n - 1)) / n);
  tiles.splice(at, 0, tileId);
  heights.splice(at, 0, 1 / n);
  return { ...c, tiles, heights };
}

/**
 * Each column's limits in its unit: one that changed between holding a terminal and only viewers
 * is converted with the caller's cell size, keeping the column's width in px (chrome included).
 * Without a cell size a limit keeps its old unit, which it carries, so readers still know it.
 */
function fitUnits(columns: Column[], tiles: Tile[], cell: Cell | undefined): Column[] {
  if (!cell) return columns;
  return columns.map((c) => {
    const unit = columnUnit({ tiles }, c);
    const min = convertLimit(c.min, unit, cell);
    const max = convertLimit(c.max, unit, cell);
    return min === c.min && max === c.max ? c : { ...c, min, max };
  });
}

function convertLimit(limit: Width | null, unit: WidthUnit, cell: Cell): Width | null {
  if (!limit || limit.unit === unit) return limit;
  const value =
    unit === "px"
      ? Math.round(limit.value * cell.width + TERMINAL_CHROME.x - VIEWER_CHROME.x)
      : Math.round((limit.value + VIEWER_CHROME.x - TERMINAL_CHROME.x) / cell.width);
  return { ...limit, value: Math.max(1, value), unit };
}

function raiseIfChanged(before: ShojiDoc, after: ShojiDoc): ShojiDoc {
  return after === before ? before : raise(after);
}

/** A doc with columns written is schema 3 at least. */
function raise(doc: ShojiDoc): ShojiDoc {
  return doc.schema >= COLUMNS_SCHEMA ? doc : { ...doc, schema: COLUMNS_SCHEMA };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
