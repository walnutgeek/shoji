// The `shoji` doc: the spaces on one box and their tiles, shared by every client of that box.
// Pure data and pure changes (each returns a new doc), so a change can be applied again to a
// fresher doc when a write loses a version race. No hc, DOM or Electron here.
//
// Shape (JSON, schema 1):
//   { schema: 1,
//     spaces: [{ id, dir, project, agent: "claude" | "pi", name?,
//                tiles: [{ id, type: "agent" | "shell", terminal: "t7", order, pinned }] }],
//     unplaced: ["t9"] }
// `terminal` is the terminal's address on this box without the box prefix (`t7`, not `box/t7`):
// the doc lives on the box, and each client may call the box by a different name.
// Fields this client doesn't know are kept through its changes, so an older client never drops
// what a newer one wrote.

/** The hc doc name. */
export const DOC_NAME = "shoji";
export const SCHEMA = 1;

export type AgentKind = "claude" | "pi";
export const AGENT_KINDS: readonly AgentKind[] = ["claude", "pi"];
export type TileType = "agent" | "shell";

export interface Tile {
  id: string;
  type: TileType;
  /** Box-relative terminal address (`t7`). */
  terminal: string;
  /** Position in the space's row: ascending, not necessarily contiguous. */
  order: number;
  /** Never folded automatically. */
  pinned: boolean;
}

export interface Space {
  id: string;
  /** The project directory on the box, absolute. */
  dir: string;
  /** The gateway's name for that project (git top-level basename, slugified). */
  project: string;
  agent: AgentKind;
  /** What the sidebar calls the space, when you renamed it; otherwise its project. */
  name?: string;
  tiles: Tile[];
}

export interface ShojiDoc {
  schema: number;
  spaces: Space[];
  /** Terminals in no space (ticket 10). */
  unplaced: string[];
}

export function emptyDoc(): ShojiDoc {
  return { schema: SCHEMA, spaces: [], unplaced: [] };
}

/** Reads a doc value as stored; anything malformed is dropped rather than failing the whole doc. */
export function parseDoc(value: unknown): ShojiDoc {
  if (!isRecord(value)) return emptyDoc();
  return {
    ...value,
    schema: typeof value.schema === "number" ? value.schema : SCHEMA,
    spaces: Array.isArray(value.spaces) ? value.spaces.flatMap((s) => (isSpace(s) ? [parseSpace(s)] : [])) : [],
    unplaced: Array.isArray(value.unplaced) ? value.unplaced.filter((t): t is string => typeof t === "string") : [],
  };
}

export function addSpace(doc: ShojiDoc, space: Space): ShojiDoc {
  return { ...doc, spaces: [...doc.spaces, space] };
}

/** Removes the space and its tiles from the doc (ending their terminals is the caller's job). */
export function removeSpace(doc: ShojiDoc, spaceId: string): ShojiDoc {
  return doc.spaces.some((s) => s.id === spaceId) ? { ...doc, spaces: doc.spaces.filter((s) => s.id !== spaceId) } : doc;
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
 * or at the end of the row when `after` is not given or not in the space.
 */
export function addTile(doc: ShojiDoc, spaceId: string, tile: Omit<Tile, "order">, after?: string): ShojiDoc {
  return mapSpace(doc, spaceId, (s) => {
    const prev = after === undefined ? undefined : s.tiles.find((t) => t.id === after);
    if (!prev) {
      const order = s.tiles.reduce((max, t) => Math.max(max, t.order + 1), 0);
      return { ...s, tiles: [...s.tiles, { ...tile, order }] };
    }
    const order = prev.order + 1;
    const moved = s.tiles.map((t) => (t.order >= order ? { ...t, order: t.order + 1 } : t));
    return { ...s, tiles: [...moved, { ...tile, order }].sort((a, b) => a.order - b.order) };
  });
}

/** Pins or unpins a tile (pinned tiles are never folded automatically). */
export function setPinned(doc: ShojiDoc, spaceId: string, tileId: string, pinned: boolean): ShojiDoc {
  return mapSpace(doc, spaceId, (s) =>
    s.tiles.some((t) => t.id === tileId && t.pinned !== pinned) ? { ...s, tiles: s.tiles.map((t) => (t.id === tileId ? { ...t, pinned } : t)) } : s,
  );
}

export function removeTile(doc: ShojiDoc, spaceId: string, tileId: string): ShojiDoc {
  return mapSpace(doc, spaceId, (s) => (s.tiles.some((t) => t.id === tileId) ? { ...s, tiles: s.tiles.filter((t) => t.id !== tileId) } : s));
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

function parseSpace(s: Record<string, unknown> & Omit<Space, "tiles">): Space {
  const tiles = Array.isArray(s.tiles) ? s.tiles.filter(isTile) : [];
  const { name, ...rest } = s;
  return { ...rest, ...(typeof name === "string" && name ? { name } : {}), tiles: tiles.map((t) => ({ ...t })).sort((a, b) => a.order - b.order) };
}

function isSpace(v: unknown): v is Record<string, unknown> & Omit<Space, "tiles"> {
  return (
    isRecord(v) &&
    typeof v.id === "string" &&
    typeof v.dir === "string" &&
    typeof v.project === "string" &&
    AGENT_KINDS.includes(v.agent as AgentKind)
  );
}

function isTile(v: unknown): v is Tile {
  return (
    isRecord(v) &&
    typeof v.id === "string" &&
    (v.type === "agent" || v.type === "shell") &&
    typeof v.terminal === "string" &&
    typeof v.order === "number" &&
    typeof v.pinned === "boolean"
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
