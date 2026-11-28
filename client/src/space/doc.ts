// The `shoji` doc: the spaces on one box and their tiles, shared by every client of that box.
// Pure data and pure changes (each returns a new doc), so a change can be applied again to a
// fresher doc when a write loses a version race. No hc, DOM or Electron here.
//
// Shape (JSON, schema 1; 2 while a space's agent is neither claude nor pi, see `SCHEMA`):
//   { schema: 1 | 2,
//     spaces: [{ id, dir, project, agent: <entry name> | "shell", name?,   // "claude", "claude-ultra"
//                tiles: [{ id, type: "agent" | "shell", terminal: "t7", order, pinned }
//                      | { id, type: "viewer", order, pinned }] }],   // a viewer has no terminal
//     unplaced: ["t9"] }        // live terminals in no space, with no parent in one (ticket 10)
// `terminal` is the terminal's address on this box without the box prefix (`t7`, not `box/t7`):
// the doc lives on the box, and each client may call the box by a different name.
// Fields this client doesn't know are kept through its changes, so an older client never drops
// what a newer one wrote.

/** The hc doc name. */
export const DOC_NAME = "shoji";
/**
 * The newest schema this client knows. A doc is schema 1 unless a space's agent is something other
 * than `claude` or `pi`: a shell space (`agent: "shell"`, ticket 21) or another agent entry
 * (`claude-ultra`, ticket 27). While one is there it is 2, and removing the last one drops it back
 * to 1. A schema 1 client drops a space whose agent it doesn't know when it reads the doc, so its
 * next write would lose that space: at 2 it refuses to write at all ("update it") and the stored
 * doc stays whole. A schema 2 client from before ticket 27 keeps a space of any agent name and
 * treats one it doesn't know as a shell space, so entries needed no schema 3. A client finding a
 * schema newer than this one says so (`isNewerDoc`).
 */
export const SCHEMA = 2;
/** What a doc whose spaces all run claude or pi is, so older clients keep working with it. */
const BASE_SCHEMA = 1;
const SHELL_SPACE_SCHEMA = 2;

/** The agent programs Shoji knows by name, for telling an agent's terminal from a shell's (`agentKindOf`). */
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
  return space.agent === "shell" ? null : space.agent;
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
   * An agent tile started from an entry other than its space's own (the picker's choice): that
   * entry's name, for its usage badge (ticket 28). Absent: the space's entry. Older clients keep it
   * (tiles are copied whole), so no schema change.
   */
  entry?: string;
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
  tiles: Tile[];
}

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
  /** It runs one of the agent kinds' programs, so it is an agent tile. */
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

/** The doc was saved by a newer Shoji (a schema this client doesn't know): this client must not write it. */
export function isNewerDoc(doc: Pick<ShojiDoc, "schema">): boolean {
  return doc.schema > SCHEMA;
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
export function addTile(doc: ShojiDoc, spaceId: string, tile: NewTile, after?: string): ShojiDoc {
  return mapSpace(doc, spaceId, (s) => {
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

/** Pins or unpins a tile (pinned tiles are never folded automatically). */
export function setPinned(doc: ShojiDoc, spaceId: string, tileId: string, pinned: boolean): ShojiDoc {
  return mapSpace(doc, spaceId, (s) =>
    s.tiles.some((t) => t.id === tileId && t.pinned !== pinned) ? { ...s, tiles: s.tiles.map((t) => (t.id === tileId ? { ...t, pinned } : t)) } : s,
  );
}

export function removeTile(doc: ShojiDoc, spaceId: string, tileId: string): ShojiDoc {
  return mapSpace(doc, spaceId, (s) => (s.tiles.some((t) => t.id === tileId) ? { ...s, tiles: s.tiles.filter((t) => t.id !== tileId) } : s));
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
  for (const t of byNumber) {
    if (placed.has(t.terminal) || !t.parent) continue;
    const parent = placed.get(t.parent);
    if (!parent) continue;
    // After the parent and the tiles right behind it that descend from it: siblings keep their order.
    let after: Tile = parent.tile;
    for (const x of parent.space.tiles.slice(parent.space.tiles.indexOf(parent.tile) + 1)) {
      if (!isTerminalTile(x) || !descends(x.terminal, t.parent)) break;
      after = x;
    }
    next = addTile(next, parent.space.id, { id: newId(), type: t.agent ? "agent" : "shell", terminal: t.terminal, pinned: false }, after.id);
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
 */
export function placeUnplaced(doc: ShojiDoc, terminal: string, spaceId: string, tile: { id: string; type: TerminalTileType }, after?: string): ShojiDoc {
  if (!findSpace(doc, spaceId) || doc.spaces.some((s) => s.tiles.some((t) => isTerminalTile(t) && t.terminal === terminal))) return doc;
  const next = addTile(doc, spaceId, { ...tile, terminal, pinned: false }, after);
  return { ...next, unplaced: next.unplaced.filter((x) => x !== terminal) };
}

/** The agent kind whose program `argv` runs (by its basename, also behind `env`), else null. */
export function agentKindOf(argv: readonly string[] | null): AgentKind | null {
  if (!argv) return null;
  let i = 0;
  if (basename(argv[0] ?? "") === "env") {
    i = 1;
    while (i < argv.length && (argv[i]!.startsWith("-") || argv[i]!.includes("="))) i += argv[i] === "-u" || argv[i] === "-C" ? 2 : 1;
  }
  const program = basename(argv[i] ?? "");
  return AGENT_KINDS.find((k) => k === program) ?? null;
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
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

function parseSpace(s: Record<string, unknown> & Omit<Space, "tiles">): Space {
  const tiles = Array.isArray(s.tiles) ? s.tiles.filter(isTile) : [];
  const { name, ...rest } = s;
  return { ...rest, ...(typeof name === "string" && name ? { name } : {}), tiles: tiles.map(parseTile).sort((a, b) => a.order - b.order) };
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

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
