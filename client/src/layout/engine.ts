// The layout engine: which tiles of a space are visible, in which columns, and which are folded,
// following Shoji's seven layout rules (DESIGN.md). Pure functions over plain data, with no DOM
// or Electron, so every rule is testable and the same input always gives the same layout.
//
// Inputs: the space's tiles in row order (shared, from the doc: id, type, pinned), this client's
// `ClientLayout` (persisted per client, never in the doc), and the `Screen`: the main area's size
// in px and the terminal font's cell size. Every change returns a new `ClientLayout`.
//
// The rules where DESIGN.md leaves details open (they are documented in ticket 05's comments):
// - Placing a tile next to an anchor (the focused tile, or for a tile another client added, the
//   tile before it in the row): first as its own column right of the anchor's column; if that
//   doesn't fit, stacked under the anchor (columns hold up to MAX_STACK); if that doesn't fit
//   either, a tile you asked for goes to whichever of the two fits with the fewest auto-folds
//   (rule 3; beside on a tie), while a
//   tile an agent asked for opens folded with a badge and nothing else moves (rule 6). "Fits"
//   means no worse than the layout already is, which matters when pinned tiles overflow it.
//   An agent's tile is anchored to its parent tile (the agent that started it), wherever the
//   focus is; if you folded that parent here, it opens folded with a badge too.
// - Auto-fold picks, among visible tiles that are neither pinned nor focused, and whose folding
//   actually makes the layout fit better, the least recently used; on a tie, the rightmost (and
//   in a column the lowest) goes first. It repeats until everything fits or nothing is left to
//   fold: then the layout overflows (columns are squeezed), and nothing else breaks.
// - "Used" is your own last use on this client: focus, typing, clicks, scrolling. A tile you
//   created counts as used when created; a tile another client added, when this client first saw
//   it; a tile an agent started, never (0) until you use it: agent activity is never use.
// - A bigger window unfolds nothing and moves nothing: folded tiles are one click away in the
//   strip, and the main area only changes when you act. A smaller window auto-folds (rule 3).
// - Unfolding (clicking a folded tile) places it like a new tile next to the focused one and
//   focuses it.
// - Spare width (ticket 23): agent tiles stop growing at MAX_WIDTH, and the rest goes to the
//   other columns; only when no other column can take it does an agent column grow past it. A
//   width you set yourself (dragging a column edge) is never capped.
import { GAP_PX, MAX_STACK, MAX_WIDTH, MIN_ROWS, MIN_WIDTH, TERMINAL_CHROME, VIEWER_CHROME } from "./limits";

export type TileKind = "agent" | "shell" | "viewer";
/** Who asked for a tile: you on this client, an agent (rule 6), or someone else (another client, an earlier session). */
export type Origin = "user" | "agent" | "other";

export interface LayoutTile {
  id: string;
  type: TileKind;
  pinned: boolean;
}

/** A terminal character cell, in px. */
export interface Cell {
  width: number;
  height: number;
}

/** The main area in px, and the terminal font's cell. */
export interface Screen {
  width: number;
  height: number;
  cell: Cell;
}

/** One client's layout of one space. Persisted per client and box, never in the shared doc. */
export interface ClientLayout {
  /** Visible tiles: columns left to right, each top to bottom. */
  columns: string[][];
  /** Folded tiles, in the order they were folded. */
  folded: string[];
  /** Tiles an agent wants you to look at (rule 6); cleared when you focus or unfold one. */
  badged: string[];
  /** The focused tile; never auto-folded (rule 5). */
  focus: string | null;
  /** When you last used each tile (ms; 0 = never), for least-recently-used auto-fold. */
  used: Record<string, number>;
  /** Your preferred column widths in px, keyed by the column's top tile. */
  widths: Record<string, number>;
}

export interface Arrangement {
  columns: { x: number; width: number; tiles: { id: string; y: number; height: number }[] }[];
  /** Some tiles are below their minimum size: nothing more could be folded (pinned or focused tiles). */
  overflow: boolean;
}

export function emptyLayout(): ClientLayout {
  return { columns: [], folded: [], badged: [], focus: null, used: {}, widths: {} };
}

/** A tile type's minimum width in px for this terminal font. */
export function minWidth(type: TileKind, cell: Cell): number {
  if (type === "viewer") return MIN_WIDTH.viewer.px + VIEWER_CHROME.x;
  return MIN_WIDTH[type].cols * cell.width + TERMINAL_CHROME.x;
}

/** A tile type's maximum width in px for this terminal font (Infinity: no cap). */
export function maxWidth(type: TileKind, cell: Cell): number {
  return type === "agent" ? MAX_WIDTH.agent.cols * cell.width + TERMINAL_CHROME.x : Infinity;
}

/** A stacked tile's minimum height in px (MIN_ROWS terminal rows). */
export function minHeight(cell: Cell): number {
  return MIN_ROWS * cell.height + TERMINAL_CHROME.y;
}

/**
 * Brings the layout in line with the space's tiles: drops tiles that are gone, and places tiles
 * this client hasn't seen yet. `origins` says who asked for a new tile (default "other"): pass
 * "user" for a tile you just created here, "agent" for one an agent started.
 */
export function sync(l: ClientLayout, tiles: LayoutTile[], screen: Screen, now: number, origins: Record<string, Origin> = {}, anchors: Record<string, string> = {}): ClientLayout {
  const ids = new Set(tiles.map((t) => t.id));
  const keep = (id: string) => ids.has(id);
  let next: ClientLayout = {
    columns: l.columns.map((c) => c.filter(keep)).filter((c) => c.length > 0),
    folded: l.folded.filter(keep),
    badged: l.badged.filter(keep),
    focus: l.focus && ids.has(l.focus) ? l.focus : null,
    used: pick(l.used, keep),
    widths: pick(l.widths, keep),
  };
  for (const t of tiles) {
    if (isVisible(next, t.id) || next.folded.includes(t.id)) continue;
    next = place(next, tiles, screen, t.id, origins[t.id] ?? "other", now, anchors[t.id]);
  }
  if (!next.focus || !isVisible(next, next.focus)) next = { ...next, focus: fallbackFocus(next, null) };
  return next;
}

/**
 * A new tile (rule 2): placed next to `anchor` (default: the focused tile). From "user" it is
 * focused and may auto-fold others; from "agent" it opens visible only if it fits without folding
 * anything, else folded with a badge, and focus never moves (rules 6, 7).
 */
export function insert(l: ClientLayout, tiles: LayoutTile[], screen: Screen, id: string, origin: Origin, now: number, anchor?: string): ClientLayout {
  if (!tiles.some((t) => t.id === id) || isVisible(l, id) || l.folded.includes(id)) return l;
  return place(l, tiles, screen, id, origin, now, anchor);
}

/** You unfold a folded tile (a click in the strip): it is placed next to the focused tile and focused; others may auto-fold. */
export function unfold(l: ClientLayout, tiles: LayoutTile[], screen: Screen, id: string, now: number): ClientLayout {
  if (isVisible(l, id)) return focus(l, id, now);
  if (!l.folded.includes(id) || !tiles.some((t) => t.id === id)) return l;
  return place({ ...l, folded: l.folded.filter((x) => x !== id) }, tiles, screen, id, "user", now);
}

/**
 * An agent wants a folded tile back (ticket 22: a new review for a folded viewer): placed next to
 * `anchor` like a tile an agent asked for (rule 6), visible only if it fits without folding
 * anything, else folded again with a badge; focus never moves (rule 7), and it isn't a use.
 */
export function reveal(l: ClientLayout, tiles: LayoutTile[], screen: Screen, id: string, now: number, anchor?: string): ClientLayout {
  if (!l.folded.includes(id) || !tiles.some((t) => t.id === id)) return l;
  return place({ ...l, folded: l.folded.filter((x) => x !== id) }, tiles, screen, id, "agent", now, anchor);
}

/** You fold a tile (any tile, pinned or focused too: only auto-fold spares those). Focus goes to the visible tile you used last. */
export function fold(l: ClientLayout, id: string): ClientLayout {
  if (!isVisible(l, id)) return l;
  const next = foldOne(l, id);
  return next.focus === id ? { ...next, focus: fallbackFocus(next, id) } : next;
}

/** You focus a visible tile: that is a use, and clears its badge. */
export function focus(l: ClientLayout, id: string, now: number): ClientLayout {
  if (!isVisible(l, id)) return l;
  return { ...l, focus: id, used: { ...l.used, [id]: now }, badged: l.badged.filter((x) => x !== id) };
}

/** You used a tile (typing, a click, scrolling). Terminal output must never call this (rule 4). */
export function touch(l: ClientLayout, id: string, now: number): ClientLayout {
  if (!(id in l.used) && !isVisible(l, id) && !l.folded.includes(id)) return l;
  return { ...l, used: { ...l.used, [id]: now } };
}

/** Sets your preferred width for the column whose top tile is `top`. */
export function setWidth(l: ClientLayout, top: string, px: number): ClientLayout {
  if (!l.columns.some((c) => c[0] === top)) return l;
  return { ...l, widths: { ...l.widths, [top]: Math.round(px) } };
}

/**
 * Rule 3: while the visible tiles don't fit the screen, folds the least recently used tile that
 * is neither pinned nor focused (and whose folding helps). Call it when the screen changes.
 */
export function fit(l: ClientLayout, tiles: LayoutTile[], screen: Screen): ClientLayout {
  const types = typesOf(tiles);
  let next = l;
  for (;;) {
    const now = excess(next.columns, types, screen);
    if (now === 0) return next;
    let best: { id: string; used: number; pos: number } | null = null;
    next.columns.forEach((col, ci) =>
      col.forEach((id, ri) => {
        if (id === next.focus || tiles.find((t) => t.id === id)?.pinned) return;
        if (excess(without(next.columns, id), types, screen) >= now) return;
        const used = next.used[id] ?? 0;
        const pos = ci * MAX_STACK + ri;
        if (!best || used < best.used || (used === best.used && pos > best.pos)) best = { id, used, pos };
      }),
    );
    if (!best) return next;
    next = foldOne(next, (best as { id: string }).id);
  }
}

/** Where each visible tile goes, in px within the main area. */
export function arrange(l: ClientLayout, tiles: LayoutTile[], screen: Screen): Arrangement {
  const types = typesOf(tiles);
  const cols = l.columns.filter((c) => c.length > 0);
  const mins = cols.map((c) => columnMin(c, types, screen.cell));
  const available = Math.max(0, screen.width - GAP_PX * Math.max(0, cols.length - 1));
  const sumMin = mins.reduce((a, b) => a + b, 0);
  let widths: number[];
  let overflow = false;
  if (sumMin > available) {
    overflow = true;
    widths = mins.map((m) => (m * available) / sumMin);
  } else {
    const extra = available - sumMin;
    const want = cols.map((c, i) => (l.widths[c[0]!] === undefined ? null : Math.max(0, l.widths[c[0]!]! - mins[i]!)));
    const sumWant = want.reduce<number>((a, w) => a + (w ?? 0), 0);
    if (sumWant >= extra) widths = mins.map((m, i) => m + (sumWant === 0 ? 0 : ((want[i] ?? 0) * extra) / sumWant));
    else {
      // What the set widths leave goes first to the columns without one, each up to its cap; what
      // they can't take, to the columns with a set width (a width you chose is never capped); and
      // when every column is a free one at its cap (an agent alone, only agents), to all equally.
      widths = mins.map((m, i) => m + (want[i] ?? 0));
      const caps = cols.map((c) => columnMax(c, types, screen.cell));
      let rest = share(widths, extra - sumWant, widths.map((w, i) => (want[i] === null ? caps[i]! - w : 0)));
      rest = share(widths, rest, want.map((w) => (w === null ? 0 : Infinity)));
      if (rest > 0) widths = widths.map((w) => w + rest / cols.length);
    }
  }
  const px = integral(widths, available);
  let x = 0;
  const columns = cols.map((c, i) => {
    const heights = integral(
      c.map(() => 1),
      Math.max(0, screen.height - GAP_PX * (c.length - 1)),
    );
    if (c.length * minHeight(screen.cell) + GAP_PX * (c.length - 1) > screen.height) overflow = true;
    let y = 0;
    const col = {
      x,
      width: px[i]!,
      tiles: c.map((id, j) => {
        const t = { id, y, height: heights[j]! };
        y += heights[j]! + GAP_PX;
        return t;
      }),
    };
    x += px[i]! + GAP_PX;
    return col;
  });
  return { columns, overflow };
}

/**
 * The tile you move focus to from `id` in a direction (a key command). Up and down stay in the
 * column; left and right go to the next column, to the tile beside this one (overlapping it in
 * height) that you used most recently, the topmost on a tie. Null at the edges: focus doesn't
 * wrap. Only visible tiles are in columns, so a move never lands on a folded tile.
 */
export function neighbour(l: ClientLayout, id: string, dir: "left" | "right" | "up" | "down"): string | null {
  const ci = l.columns.findIndex((c) => c.includes(id));
  if (ci < 0) return null;
  const col = l.columns[ci]!;
  const ri = col.indexOf(id);
  if (dir === "up" || dir === "down") return col[ri + (dir === "up" ? -1 : 1)] ?? null;
  const next = l.columns[ci + (dir === "left" ? -1 : 1)];
  if (!next) return null;
  // Tile i of n spans [i/n, (i+1)/n) of the height: compare in whole numbers.
  const [n, m] = [col.length, next.length];
  let best: string | null = null;
  next.forEach((t, j) => {
    if (!(j * n < (ri + 1) * m && ri * m < (j + 1) * n)) return;
    if (best === null || (l.used[t] ?? 0) > (l.used[best] ?? 0)) best = t;
  });
  return best;
}

export function isVisible(l: ClientLayout, id: string): boolean {
  return l.columns.some((c) => c.includes(id));
}

function place(l: ClientLayout, tiles: LayoutTile[], screen: Screen, id: string, origin: Origin, now: number, anchorId?: string): ClientLayout {
  const types = typesOf(tiles);
  const tile = tiles.find((t) => t.id === id)!;
  let anchor = anchorId ?? (origin === "other" ? before(l, tiles, id) : l.focus);
  // An agent's tile whose parent you folded here stays out of the way with it, badged.
  if (origin === "agent" && anchorId && l.folded.includes(anchorId)) return foldNew(l, id, 0, true);
  if (anchor && !isVisible(l, anchor)) anchor = null;
  const ci = anchor ? l.columns.findIndex((c) => c.includes(anchor)) : -1;
  // Beside the anchor; with no anchor, at the end (or, for a tile with nothing visible before it in the row, at the start).
  const at = anchor ? ci + 1 : origin === "other" ? 0 : l.columns.length;
  const beside = [...l.columns.slice(0, at), [id], ...l.columns.slice(at)];
  const stacked =
    anchor && l.columns[ci]!.length < MAX_STACK
      ? l.columns.map((c, i) => (i === ci ? [...c.slice(0, c.indexOf(anchor) + 1), id, ...c.slice(c.indexOf(anchor) + 1)] : c))
      : null;
  const used = { ...l.used, [id]: l.used[id] ?? (origin === "agent" ? 0 : now) };
  if (origin === "user") used[id] = now;
  const base = { ...l, used };

  // "Fits": no worse than the layout already is (pinned or focused tiles may overflow it already).
  const limit = excess(l.columns, types, screen);
  const fitted = [beside, stacked].find((cols) => cols && excess(cols, types, screen) <= limit);
  let next: ClientLayout;
  if (fitted) next = { ...base, columns: fitted };
  else if (origin === "user" || (origin === "other" && (tile.pinned || l.columns.length === 0))) {
    // Beside or under the anchor, whichever ends up fitting best with the fewest folds (beside on a tie).
    const tries = [beside, stacked].flatMap((cols) => (cols ? [fit({ ...base, columns: cols, focus: origin === "user" ? id : base.focus }, tiles, screen)] : []));
    const cost = (r: ClientLayout) => [excess(r.columns, types, screen), r.folded.length - base.folded.length];
    next = tries.reduce((best, r) => {
      const [e1, f1] = cost(r);
      const [e0, f0] = cost(best);
      return e1! < e0! || (e1 === e0 && f1! < f0!) ? r : best;
    });
  } else return foldNew(l, id, base.used[id]!, origin === "agent");
  if (origin === "user") next = { ...next, focus: id, badged: next.badged.filter((x) => x !== id) };
  return next;
}

/** A new tile that opens folded (badged: an agent's, rule 6); nothing else changes. */
function foldNew(l: ClientLayout, id: string, used: number, badge: boolean): ClientLayout {
  return {
    ...l,
    used: { ...l.used, [id]: l.used[id] ?? used },
    folded: [...l.folded, id],
    badged: badge && !l.badged.includes(id) ? [...l.badged, id] : l.badged,
  };
}

/** The nearest tile before `id` in the row that is visible here. */
function before(l: ClientLayout, tiles: LayoutTile[], id: string): string | null {
  const i = tiles.findIndex((t) => t.id === id);
  for (let j = i - 1; j >= 0; j--) if (isVisible(l, tiles[j]!.id)) return tiles[j]!.id;
  return null;
}

function foldOne(l: ClientLayout, id: string): ClientLayout {
  const widths = { ...l.widths };
  const col = l.columns.find((c) => c.includes(id));
  if (col && col[0] === id && id in widths) {
    if (col.length > 1) widths[col[1]!] = widths[id]!; // the column keeps its width under its new top
    delete widths[id];
  }
  return { ...l, columns: without(l.columns, id), folded: l.folded.includes(id) ? l.folded : [...l.folded, id], widths };
}

/** The visible tile used most recently (on a tie, the leftmost), never one an agent started that you haven't used. */
function fallbackFocus(l: ClientLayout, not: string | null): string | null {
  let best: string | null = null;
  for (const id of l.columns.flat()) {
    if (id === not) continue;
    const u = l.used[id] ?? 0;
    if (u > 0 && (best === null || u > (l.used[best] ?? 0))) best = id;
  }
  return best;
}

/** How far the columns are from fitting the screen, in px (0 = they fit). */
function excess(columns: string[][], types: Map<string, TileKind>, screen: Screen): number {
  const cols = columns.filter((c) => c.length > 0);
  const width = cols.reduce((a, c) => a + columnMin(c, types, screen.cell), 0) + GAP_PX * Math.max(0, cols.length - 1);
  let e = Math.max(0, width - screen.width);
  for (const c of cols) e += Math.max(0, c.length * minHeight(screen.cell) + GAP_PX * (c.length - 1) - screen.height);
  return e;
}

function columnMin(col: string[], types: Map<string, TileKind>, cell: Cell): number {
  return Math.max(...col.map((id) => minWidth(types.get(id) ?? "shell", cell)));
}

/** A column's maximum width: its narrowest-capped tile's (a column stacking an agent and a shell has the agent's cap). */
function columnMax(col: string[], types: Map<string, TileKind>, cell: Cell): number {
  return Math.min(...col.map((id) => maxWidth(types.get(id) ?? "shell", cell)));
}

/** Adds `amount` px to `widths` in equal shares, none past its `room`, refilling as columns fill up; returns what is left. */
function share(widths: number[], amount: number, room: number[]): number {
  const left = [...room];
  let rest = amount;
  for (;;) {
    const open = left.flatMap((r, i) => (r > 0 ? [i] : []));
    if (rest <= 0 || open.length === 0) return rest;
    const each = Math.min(rest / open.length, ...open.map((i) => left[i]!));
    for (const i of open) {
      widths[i]! += each;
      left[i]! -= each;
    }
    if (each === rest / open.length) return 0;
    rest -= each * open.length;
  }
}

function without(columns: string[][], id: string): string[][] {
  return columns.map((c) => c.filter((x) => x !== id)).filter((c) => c.length > 0);
}

function typesOf(tiles: LayoutTile[]): Map<string, TileKind> {
  return new Map(tiles.map((t) => [t.id, t.type]));
}

function pick<V>(r: Record<string, V>, keep: (k: string) => boolean): Record<string, V> {
  return Object.fromEntries(Object.entries(r).filter(([k]) => keep(k)));
}

/** Whole px that sum to `total`, proportional to `parts` (the last part takes the rounding). */
function integral(parts: number[], total: number): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  if (parts.length === 0) return [];
  const out = parts.map((p) => Math.floor(sum === 0 ? 0 : (p * total) / sum));
  out[out.length - 1]! += Math.round(total) - out.reduce((a, b) => a + b, 0);
  return out;
}

/** Reads a saved layout. One whose columns are malformed reads as an empty layout; other bad fields are dropped. */
export function parseLayout(v: unknown): ClientLayout {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return emptyLayout();
  const r = v as Record<string, unknown>;
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string");
  const numbers = (x: unknown): Record<string, number> =>
    typeof x === "object" && x !== null && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter(([, n]) => typeof n === "number" && Number.isFinite(n))) : {};
  if (!Array.isArray(r.columns) || !r.columns.every((c) => strings(c) && c.length > 0)) return emptyLayout();
  return {
    columns: r.columns as string[][],
    folded: strings(r.folded) ? r.folded : [],
    badged: strings(r.badged) ? r.badged : [],
    focus: typeof r.focus === "string" ? r.focus : null,
    used: numbers(r.used),
    widths: numbers(r.widths),
  };
}
