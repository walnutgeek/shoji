// The column layout engine (predictable layout, `.scratch/predictable-layout/spec.md`): a space's
// tiles form a row of columns; a column that doesn't fit becomes a spine. Pure functions over
// plain data, with no DOM or Electron, so every rule is testable.
//
// Inputs, as in the spec's Model table:
// - the `Row`, shared in the doc: the columns (id, tiles top to bottom, height shares, width
//   minimum and maximum) and the tiles (id, type, pinned);
// - this client's `ClientState`, saved per client: folded and auto-folded columns in the order
//   they folded, the focused tile, last use per tile, badges;
// - the `Screen`: the main area in px, the terminal font's cell and this client's floors.
// Functions that change only this client return a new `ClientState`; those that change the
// shared columns return a `Layout` with the new columns too, which the caller writes to the doc.
//
// The rule: nothing moves unless it must, and then the column farthest from the focused one goes.
// Every function ends in `settle`: auto-fold until the row fits, then bring back the column
// auto-folded last while it fits.
import { GAP_PX, MIN_ROWS, SPINE_PX, TERMINAL_CHROME, VIEWER_CHROME, type Floors } from "./limits";

export type { Floors };

export type TileKind = "agent" | "shell" | "viewer";

/** A tile as the engine sees it (shared, from the doc). */
export interface LayoutTile {
  id: string;
  type: TileKind;
  pinned: boolean;
}

/** What a width limit is counted in: columns of cells when its column has a terminal, CSS px when it holds only viewers. */
export type WidthUnit = "cells" | "px";
/** The same, as you read it in a form or the inspector: `cols` for columns of cells (the doc keeps `cells`). */
export type ShownUnit = "cols" | "px";

export function shownUnit(u: WidthUnit): ShownUnit {
  return u === "cells" ? "cols" : "px";
}
/**
 * A column's width minimum or maximum, as set by dragging its edge: the tile's content width
 * (chrome is added when it is converted to px). Stored in the doc as it is here.
 */
export interface Width {
  value: number;
  unit: WidthUnit;
}

/** Whether two width limits (or their absence) are the same. */
export function sameWidth(a: Width | null, b: Width | null): boolean {
  return a === b || (a !== null && b !== null && a.value === b.value && a.unit === b.unit);
}

/** A column of a space's row, as shared in the doc (`space/doc.ts` stores, parses and mends it). */
export interface Column {
  id: string;
  /** 1 to 3 tile ids, top to bottom. */
  tiles: string[];
  /** Each tile's height share, in the order of `tiles`: fractions summing to 1. */
  heights: number[];
  /** The minimum you set, by dragging its edge or in the inspector (null: the floor). */
  min: Width | null;
  /** The maximum you set, by dragging its edge or in the inspector (null: none). */
  max: Width | null;
}

/** The shared row: columns left to right, and the space's tiles. */
export interface Row {
  columns: Column[];
  tiles: LayoutTile[];
}

/** This client's state of one space, saved per client and never in the doc. */
export interface ClientState {
  /** Columns you folded, in the order you folded them. */
  folded: string[];
  /** Columns folded for lack of room, in the order they folded. */
  autoFolded: string[];
  /** The focused tile; its column never auto-folds. */
  focus: string | null;
  /** When you last used each tile (a clock or ms; 0 or missing = never). */
  used: Record<string, number>;
  /** Tiles an agent wants you to look at; cleared when you focus one. */
  badged: string[];
  /**
   * Px the row may run over, so that an arriving spine never folds anything: the shown columns are
   * squeezed by those px instead. It only shrinks, and is gone as soon as there is room.
   */
  slack: number;
  /**
   * Columns this client has laid out. A column in the row that isn't here is one you didn't make
   * here (an agent's, another client's): it arrives by `arrive`. `follow.ts` keeps it.
   */
  seen: string[];
  /**
   * Tiles this client has laid out. An agent's tile not here is new, and its column arrives with a
   * badge; one that is here only moved (another client's rearrangement), so it arrives without.
   */
  seenTiles: string[];
}

/** A terminal character cell, in px. */
export interface Cell {
  width: number;
  height: number;
}

/** The main area in px, the terminal font's cell, and this client's floors (a setting). */
export interface Screen {
  width: number;
  height: number;
  cell: Cell;
  floors: Floors;
}

/** What a column's width limits are worked out from: the screen's cell and floors. */
export type Measures = Pick<Screen, "cell" | "floors">;

/** The result of a change to the shared columns: write `columns` to the doc, save `state` here. */
export interface Layout {
  columns: Column[];
  state: ClientState;
}

export function emptyState(): ClientState {
  return { folded: [], autoFolded: [], focus: null, used: {}, badged: [], slack: 0, seen: [], seenTiles: [] };
}

/** Reads saved per-client state: malformed fields read as empty. Run `settle` on it before use, which drops what is gone. */
export function parse(v: unknown): ClientState {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return emptyState();
  const r = v as Record<string, unknown>;
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
  const used = typeof r.used === "object" && r.used !== null && !Array.isArray(r.used) ? Object.fromEntries(Object.entries(r.used).filter(([, n]) => typeof n === "number" && Number.isFinite(n))) : {};
  return {
    folded: strings(r.folded),
    autoFolded: strings(r.autoFolded),
    focus: typeof r.focus === "string" ? r.focus : null,
    used,
    badged: strings(r.badged),
    slack: typeof r.slack === "number" && Number.isFinite(r.slack) && r.slack > 0 ? r.slack : 0,
    seen: strings(r.seen),
    seenTiles: strings(r.seenTiles),
  };
}

// ── Widths ──

function tileMap(r: Row): Map<string, LayoutTile> {
  return new Map(r.tiles.map((t) => [t.id, t]));
}

function kindOf(r: Row, id: string): TileKind {
  return r.tiles.find((t) => t.id === id)?.type ?? "shell";
}

/** Whether the column holds a terminal: its width limits are then in cells. */
export function hasTerminal(r: Row, c: Column): boolean {
  return c.tiles.some((t) => kindOf(r, t) !== "viewer");
}

/** A width limit in px of column width (chrome included), for this cell size. */
export function widthPx(w: Width, cell: Cell): number {
  return w.unit === "cells" ? w.value * cell.width + TERMINAL_CHROME.x : w.value + VIEWER_CHROME.x;
}

/**
 * A column width in px (chrome included) as a width in the column's unit: cells when it has a
 * terminal, else px, rounded with `round` (the one px↔cells conversion: callers pick the rounding).
 */
export function toWidth(px: number, terminal: boolean, cell: Cell, round: (x: number) => number): Width {
  return terminal ? { value: round((px - TERMINAL_CHROME.x) / cell.width), unit: "cells" } : { value: round(px - VIEWER_CHROME.x), unit: "px" };
}

/** A column's floor in px: the largest of its tiles' floors (by default terminal 60 cols, viewer 640 px), plus chrome. */
export function floorPx(r: Row, c: Column, { cell, floors }: Measures): number {
  const types = new Set(c.tiles.map((t) => kindOf(r, t)));
  let floor = 0;
  if (types.has("viewer")) floor = Math.max(floor, widthPx({ value: floors.viewer, unit: "px" }, cell));
  if (types.has("agent") || types.has("shell")) floor = Math.max(floor, widthPx({ value: floors.terminal, unit: "cells" }, cell));
  return floor;
}

/**
 * A column's minimum in px: its floor, or the minimum set by drag if larger. A minimum below the
 * floor stays in the doc and counts again if this client's floor is lowered.
 */
function minPx(r: Row, c: Column, m: Measures): number {
  return Math.max(floorPx(r, c, m), c.min ? widthPx(c.min, m.cell) : 0);
}

/** A column's maximum in px (Infinity: none); never below its minimum. */
function maxPx(r: Row, c: Column, m: Measures): number {
  return c.max ? Math.max(widthPx(c.max, m.cell), minPx(r, c, m)) : Infinity;
}

// ── The rule ──

export function isSpine(s: ClientState, colId: string): boolean {
  return s.folded.includes(colId) || s.autoFolded.includes(colId);
}

export function columnOf(r: Row, tile: string): Column | null {
  return r.columns.find((c) => c.tiles.includes(tile)) ?? null;
}

function indexOf(r: Row, colId: string): number {
  return r.columns.findIndex((c) => c.id === colId);
}

function isPinned(r: Row, c: Column): boolean {
  const tiles = tileMap(r);
  return c.tiles.some((t) => tiles.get(t)?.pinned);
}

function focusColumn(r: Row, s: ClientState): Column | null {
  return s.focus ? columnOf(r, s.focus) : null;
}

/** The width the row needs: every shown column at its minimum, every spine, and the gaps. */
export function need(r: Row, s: ClientState, m: Measures): number {
  return r.columns.reduce((w, c) => w + (isSpine(s, c.id) ? SPINE_PX : minPx(r, c, m)), 0) + GAP_PX * Math.max(0, r.columns.length - 1);
}

/** Whether the row fits the main area (with the slack an arriving spine left). */
export function fits(r: Row, s: ClientState, screen: Screen): boolean {
  return need(r, s, screen) <= screen.width + s.slack;
}

/**
 * The order in which shown columns would auto-fold: unpinned first, then pinned; within each,
 * farthest from the focused column in row positions (spines counted), the rightmost on a tie.
 * Never the focused column.
 */
export function foldOrder(r: Row, s: ClientState): string[] {
  const fc = focusColumn(r, s);
  const f = fc ? indexOf(r, fc.id) : 0;
  return r.columns
    .map((c, i) => ({ c, i, pinned: isPinned(r, c) ? 1 : 0 }))
    .filter(({ c }) => !isSpine(s, c.id) && c !== fc)
    .sort((a, b) => a.pinned - b.pinned || Math.abs(b.i - f) - Math.abs(a.i - f) || b.i - a.i)
    .map((x) => x.c.id);
}

/** Where a shown column stands in the auto-fold order (1: folds first), or null for a spine or the focused column. */
export function foldRank(r: Row, s: ClientState, colId: string): number | null {
  const n = foldOrder(r, s).indexOf(colId);
  return n < 0 ? null : n + 1;
}

/**
 * Nothing moves unless it must: while the row doesn't fit, the next column in `foldOrder`
 * auto-folds; then, while the row fits with it shown, the column auto-folded last comes back.
 * Also drops state for columns and tiles that are gone. Run it after every change.
 */
export function settle(r: Row, s0: ClientState, screen: Screen): ClientState {
  const s = clean(r, s0);
  s.slack = Math.max(0, Math.min(s.slack, need(r, s, screen) - screen.width));
  while (!fits(r, s, screen)) {
    const [id] = foldOrder(r, s);
    if (!id) break;
    s.autoFolded.push(id);
  }
  while (s.autoFolded.length) {
    const id = s.autoFolded.pop()!;
    if (!fits(r, s, screen)) {
      s.autoFolded.push(id);
      break;
    }
  }
  s.slack = Math.max(0, Math.min(s.slack, need(r, s, screen) - screen.width)); // a fold may have made room
  return s;
}

/** A copy of the state without columns and tiles that are gone, and with the focus on a shown column. */
function clean(r: Row, s: ClientState): ClientState {
  const cols = new Set(r.columns.map((c) => c.id));
  const tiles = new Set(r.columns.flatMap((c) => c.tiles));
  const folded = s.folded.filter((id) => cols.has(id));
  const next: ClientState = {
    folded,
    autoFolded: s.autoFolded.filter((id) => cols.has(id) && !folded.includes(id)),
    focus: s.focus && tiles.has(s.focus) ? s.focus : null,
    used: Object.fromEntries(Object.entries(s.used).filter(([id]) => tiles.has(id))),
    badged: s.badged.filter((id) => tiles.has(id)),
    slack: s.slack,
    seen: s.seen.filter((id) => cols.has(id)),
    seenTiles: s.seenTiles.filter((id) => tiles.has(id)),
  };
  const fc = focusColumn(r, next);
  if (!next.focus || (fc && isSpine(next, fc.id))) {
    // The focused tile is gone, or its column became a spine (another client moved it): the
    // nearest shown column, right first, from where it was.
    const n = nearestShown(r, next, fc ? indexOf(r, fc.id) : 0);
    next.focus = n ? lastUsedIn(next, n) : null;
  }
  return next;
}

/** The nearest shown column to position `i`, right first. */
function nearestShown(r: Row, s: ClientState, i: number): Column | null {
  for (let d = 0; d <= r.columns.length; d++)
    for (const j of [i + d, i - d]) {
      const c = r.columns[j];
      if (c && !isSpine(s, c.id)) return c;
    }
  return null;
}

/** The tile in a column you used last (the top one on a tie). */
export function lastUsedIn(s: ClientState, c: Column): string {
  return c.tiles.reduce((best, t) => ((s.used[t] ?? 0) > (s.used[best] ?? 0) ? t : best), c.tiles[0]!);
}

function unspine(s: ClientState, colId: string): void {
  s.folded = s.folded.filter((x) => x !== colId);
  s.autoFolded = s.autoFolded.filter((x) => x !== colId);
}

/** You use a tile: it is focused, its last use is `now`, its badge is cleared. */
function use(s: ClientState, tile: string, now: number): void {
  s.focus = tile;
  s.used = { ...s.used, [tile]: now };
  s.badged = s.badged.filter((x) => x !== tile);
}

function copy(s: ClientState): ClientState {
  return { ...s, folded: [...s.folded], autoFolded: [...s.autoFolded], used: { ...s.used }, badged: [...s.badged], seen: [...s.seen], seenTiles: [...s.seenTiles] };
}

function copyColumns(columns: Column[]): Column[] {
  return columns.map((c) => ({ ...c, tiles: [...c.tiles], heights: [...c.heights] }));
}

// ── Your actions ──

/** First open on a client with no saved state: nothing folded, focus on the agent tile (the leftmost tile in a shell space), the rule decides what fits. */
export function initial(r: Row, screen: Screen): ClientState {
  const tiles = r.columns.flatMap((c) => c.tiles);
  const agent = tiles.find((t) => kindOf(r, t) === "agent") ?? tiles[0] ?? null;
  return settle(r, { ...emptyState(), focus: agent }, screen);
}

/**
 * You fold a column (its fold control, `Ctrl+B f`): it becomes folded, also when it was
 * auto-folded. If it held the focus, focus goes to the nearest shown column, right first (one the
 * freed room brought back counts), and in it to the tile you used last.
 */
export function fold(r: Row, s0: ClientState, screen: Screen, colId: string): ClientState {
  const i = indexOf(r, colId);
  if (i < 0) return settle(r, s0, screen);
  const s = copy(s0);
  unspine(s, colId);
  s.folded.push(colId);
  return settle(r, focusColumn(r, s)?.id === colId ? refocus(r, s, screen, i) : s, screen);
}

/**
 * Focus to the nearest shown column from position `i`, right first, and in it to the tile you used
 * last: after the room the change freed (a fold, a close) has brought auto-folded columns back, so
 * a neighbour coming back can take it.
 */
function refocus(r: Row, s: ClientState, screen: Screen, i: number): ClientState {
  const back = settle(r, { ...s, focus: null }, screen);
  const next = { ...s, autoFolded: s.autoFolded.filter((x) => back.autoFolded.includes(x)) };
  const n = nearestShown(r, next, i);
  return { ...next, focus: n ? lastUsedIn(next, n) : null };
}

/**
 * You focus a tile (a click, or a click on its name on a spine): it is a use, and clears its
 * badge. A tile on a spine unfolds its column; if the row no longer fits, the rule applies from
 * the new focus.
 */
export function focus(r: Row, s0: ClientState, screen: Screen, tile: string, now: number): ClientState {
  const c = columnOf(r, tile);
  if (!c) return settle(r, s0, screen);
  const s = copy(s0);
  unspine(s, c.id);
  use(s, tile, now);
  return settle(r, s, screen);
}

/** `Ctrl+B u`: unfolds the column you folded last, focused at the tile you used last in it. */
export function unfoldLast(r: Row, s: ClientState, screen: Screen, now: number): ClientState {
  const c = r.columns.find((x) => x.id === s.folded[s.folded.length - 1]);
  return c ? focus(r, s, screen, lastUsedIn(s, c), now) : settle(r, s, screen);
}

export type Direction = "left" | "right" | "up" | "down";

/**
 * `Ctrl+B h/j/k/l`: up and down within the column; left and right to the next column, at the
 * tile you used last in it. Onto a spine unfolds it. Nothing at the edges. Moving between shown
 * columns changes nothing else.
 */
export function moveFocus(r: Row, s: ClientState, screen: Screen, dir: Direction, now: number): ClientState {
  const c = focusColumn(r, s);
  if (!c) return settle(r, s, screen);
  let to: string | undefined;
  if (dir === "up" || dir === "down") to = c.tiles[c.tiles.indexOf(s.focus!) + (dir === "up" ? -1 : 1)];
  else {
    const n = r.columns[indexOf(r, c.id) + (dir === "left" ? -1 : 1)];
    to = n && lastUsedIn(s, n);
  }
  return to ? focus(r, s, screen, to, now) : settle(r, s, screen);
}

/**
 * You close a tile: it leaves its column, its height share going to the others in proportion; a
 * column that loses its last tile is gone. If it was focused, focus goes to the tile below, else
 * the one above; if its column is gone, to the nearest shown column, right first.
 */
export function close(r: Row, s0: ClientState, screen: Screen, tile: string): Layout {
  const c = columnOf(r, tile);
  if (!c) return { columns: r.columns, state: settle(r, s0, screen) };
  const i = indexOf(r, c.id);
  const j = c.tiles.indexOf(tile);
  const columns = removeFrom(r, copyColumns(r.columns), tile, screen.cell);
  const next: Row = { columns, tiles: r.tiles.filter((t) => t.id !== tile) };
  const s = copy(s0);
  if (s.focus === tile) {
    const left = columns.find((x) => x.id === c.id);
    if (left) s.focus = left.tiles[Math.min(j, left.tiles.length - 1)]!;
    else {
      unspine(s, c.id);
      return { columns, state: settle(next, refocus(next, s, screen, i), screen) };
    }
  }
  return { columns, state: settle(next, s, screen) };
}

/** Takes a tile out of its column (mutating `columns`): the others' height shares grow in proportion; an empty column is removed. */
function removeFrom(r: Row, columns: Column[], tile: string, cell: Cell): Column[] {
  const c = columns.find((x) => x.tiles.includes(tile));
  if (!c) return columns;
  const before = hasTerminal(r, c);
  const hs = shares(c);
  const j = c.tiles.indexOf(tile);
  c.tiles.splice(j, 1);
  hs.splice(j, 1);
  if (!c.tiles.length) return columns.filter((x) => x !== c);
  const total = sum(hs);
  c.heights = hs.map((h) => h / total);
  convertLimits(r, c, before, cell);
  return columns;
}

/**
 * When a column changes between terminal and viewer-only, its limits are converted once (in place)
 * with this cell size, keeping their px width. `before`: whether it had a terminal before.
 */
function convertLimits(r: Row, c: Column, before: boolean, cell: Cell): void {
  const now = hasTerminal(r, c);
  if (now === before) return;
  const conv = (w: Width | null) => (w ? toWidth(widthPx(w, cell), now, cell, Math.round) : null);
  c.min = conv(c.min);
  c.max = conv(c.max);
}

// ── Widths and heights ──

/**
 * A drag of a column's right edge, from width `from` to `to` px (focused or not). `startMin`/`startMax`
 * are the limits the column had when the drag began, so the drag can be replayed on every move.
 * - Wider sets the minimum, and raises the maximum if it was lower. It stops where another column
 *   would have to auto-fold: a drag never folds anything.
 * - Narrower sets the maximum, and lowers the minimum if it was higher, never below the floor.
 * - Back where it began: the limits it began with.
 * Limits are stored in cells when the column has a terminal, else in px.
 */
export function dragEdge(r: Row, s: ClientState, screen: Screen, colId: string, drag: { from: number; to: number; startMin: Width | null; startMax: Width | null }): Layout {
  const columns = copyColumns(r.columns);
  const c = columns.find((x) => x.id === colId);
  if (!c || isSpine(s, colId)) return { columns: r.columns, state: settle(r, s, screen) };
  const { cell } = screen;
  const terminal = hasTerminal(r, c);
  const floor = floorPx(r, c, screen);
  // What the rest of the row needs: without this column's minimum as it stands mid-drag.
  const others = need(r, s, screen) - minPx(r, r.columns.find((x) => x.id === colId)!, screen);
  const { startMin, startMax } = drag;
  c.min = startMin;
  c.max = startMax;
  if (drag.to > drag.from) {
    const room = screen.width + s.slack - others;
    const to = Math.min(Math.max(floor, drag.to), room);
    if (to > drag.from) {
      c.min = toWidth(to, terminal, cell, Math.floor);
      if (startMax && widthPx(startMax, cell) < to) c.max = c.min;
    }
  } else if (drag.to < drag.from) {
    const to = Math.max(floor, drag.to);
    c.max = toWidth(to, terminal, cell, Math.round);
    if (startMin && widthPx(startMin, cell) > to) c.min = toWidth(to, terminal, cell, Math.floor);
  }
  return { columns, state: settle({ ...r, columns }, s, screen) };
}

/** A double-click on a column's edge, or the inspector's reset: clears its minimum and maximum. */
export function resetWidths(r: Row, s: ClientState, screen: Screen, colId: string): Layout {
  const columns = r.columns.map((c) => (c.id === colId ? { ...c, min: null, max: null } : c));
  return { columns, state: settle({ ...r, columns }, s, screen) };
}

/** A stacked tile's minimum height in px for a divider drag (MIN_ROWS terminal rows plus chrome). */
function minHeightPx(cell: Cell): number {
  return MIN_ROWS * cell.height + TERMINAL_CHROME.y;
}

/**
 * A drag of the line below tile `j` of a column by `dy` px; `start` is the column's tile heights
 * in px when the drag began (from `arrange`). Sets the height shares; neither tile goes below
 * MIN_ROWS rows. Heights never fold anything, so only the columns change.
 */
export function dragDivider(r: Row, screen: Screen, colId: string, j: number, start: number[], dy: number): Column[] {
  const minH = minHeightPx(screen.cell);
  const h = [...start];
  const total = (h[j] ?? 0) + (h[j + 1] ?? 0);
  if (j < 0 || j + 1 >= h.length || total < 2 * minH) return r.columns;
  h[j] = Math.min(total - minH, Math.max(minH, h[j]! + dy));
  h[j + 1] = total - h[j]!;
  const all = sum(h);
  return r.columns.map((c) => (c.id === colId && c.tiles.length === h.length ? { ...c, heights: h.map((x) => x / all) } : c));
}

// ── Moves ──

/**
 * Where a dragged tile lands (`space/doc.ts` moves it): `column`, a new column at a gap (0..n: 0
 * is left of the first, counted before the move); `stack`, into the column `column` at `index` (0
 * is the top, counted before the move; a column of `MAX_STACK` other tiles refuses); `swap`, the
 * other tile's place.
 */
export type TileDrop = { kind: "column"; index: number } | { kind: "stack"; column: string; index: number } | { kind: "swap"; tile: string };

// ── Columns you didn't make ──

/**
 * Columns that are new to this client (an agent's tile, another client's column; already in
 * `r.columns`, where the doc put them): each, in turn, is shown if the row fits with it shown
 * without folding anything; otherwise it lands auto-folded (its tiles badged when `badge` says so,
 * for an agent's) and comes back by rule 2. Focus never moves. An arriving spine never folds
 * anything: if even the spines don't fit, the shown columns are squeezed by those px (`slack`).
 * Pass every new column in one call: a column not passed counts as shown.
 */
export function arrive(r: Row, s0: ClientState, screen: Screen, columnIds: string[], opts: { badge: boolean | ((columnId: string) => boolean) }): ClientState {
  const known = clean(r, s0);
  const ids = columnIds.filter((id) => indexOf(r, id) >= 0 && !isSpine(known, id));
  // The row without them first, by the rule as usual (a shrink in the same change folds), so the
  // squeeze below is only ever for the arriving spines.
  const s = copy(settle({ ...r, columns: r.columns.filter((c) => !ids.includes(c.id)) }, known, screen));
  s.autoFolded.push(...ids);
  for (const id of ids) {
    const shown = { ...s, autoFolded: s.autoFolded.filter((x) => x !== id) };
    if (fits(r, shown, screen)) s.autoFolded = shown.autoFolded;
    else if (typeof opts.badge === "function" ? opts.badge(id) : opts.badge) for (const t of r.columns[indexOf(r, id)]!.tiles) if (!s.badged.includes(t)) s.badged.push(t);
  }
  if (ids.length && !fits(r, s, screen)) s.slack = need(r, s, screen) - screen.width;
  return settle(r, s, screen);
}

/**
 * A new review for the viewer `tile`: if you folded its column, it unfolds when the row fits with
 * it shown, else it stays folded with a badge; an auto-folded viewer gets a badge; a shown one
 * nothing. Focus never moves, and it isn't a use. (A closed viewer is reopened by the doc as a new
 * column right of the agent's: pass that to `arrive`.)
 */
export function review(r: Row, s0: ClientState, screen: Screen, tile: string): ClientState {
  const c = columnOf(r, tile);
  const s = clean(r, s0);
  if (!c || !isSpine(s, c.id)) return settle(r, s, screen);
  const shown = { ...s, folded: s.folded.filter((x) => x !== c.id) };
  if (s.folded.includes(c.id) && fits(r, shown, screen)) return settle(r, { ...shown, badged: s.badged.filter((x) => x !== tile) }, screen);
  if (!s.badged.includes(tile)) s.badged.push(tile);
  return settle(r, s, screen);
}

// ── Where everything goes ──

export interface Arrangement {
  columns: { id: string; spine: boolean; x: number; width: number; tiles: { id: string; y: number; height: number }[] }[];
  /** The shown columns are squeezed below their minimums: nothing more could fold. */
  overflow: boolean;
}

/**
 * Where each column and tile goes, in whole px within the main area. Spines are SPINE_PX wide in
 * their place. Shown columns aim for an equal share, clamped to their minimum and maximum; what
 * clamped columns can't take goes equally to the rest; with every column at its maximum, the rest
 * is shared equally past the maximums. Short of their minimums, they are squeezed in proportion.
 * Stacked tiles get their height shares of the column.
 */
export function arrange(r: Row, s: ClientState, screen: Screen): Arrangement {
  const shown = r.columns.filter((c) => !isSpine(s, c.id));
  const n = r.columns.length;
  const avail = Math.max(0, screen.width - GAP_PX * Math.max(0, n - 1) - SPINE_PX * (n - shown.length));
  const mins = shown.map((c) => minPx(r, c, screen));
  const maxs = shown.map((c) => maxPx(r, c, screen));
  const sumMins = sum(mins);
  const overflow = sumMins > avail;
  let widths: number[];
  if (overflow) widths = mins.map((m) => (m * avail) / sumMins);
  else if (sum(maxs) <= avail) widths = maxs.map((m) => m + (avail - sum(maxs)) / shown.length);
  else widths = waterFill(mins, maxs, avail);
  const px = integral(widths, avail);
  let x = 0;
  let k = 0;
  const columns = r.columns.map((c) => {
    const spine = isSpine(s, c.id);
    const width = spine ? SPINE_PX : px[k++]!;
    const hs = integral(shares(c), Math.max(0, screen.height - GAP_PX * Math.max(0, c.tiles.length - 1)));
    let y = 0;
    const tiles = c.tiles.map((id, j) => {
      const t = { id, y, height: hs[j]! };
      y += hs[j]! + GAP_PX;
      return t;
    });
    const out = { id: c.id, spine, x, width, tiles };
    x += width + GAP_PX;
    return out;
  });
  return { columns, overflow };
}

/** A column's height shares, summing to 1 (equal ones when they are missing or malformed). */
function shares(c: Column): number[] {
  const ok = c.heights.length === c.tiles.length && c.heights.every((h) => Number.isFinite(h) && h > 0);
  const hs = ok ? c.heights : c.tiles.map(() => 1);
  const total = sum(hs);
  return hs.map((h) => h / total);
}

/** Widths clamped to [min, max] at one common level, chosen so they sum to `total` (between the sums of the mins and the maxs). */
function waterFill(mins: number[], maxs: number[], total: number): number[] {
  const at = (level: number) => mins.map((m, i) => Math.min(maxs[i]!, Math.max(m, level)));
  // Between two breakpoints (a min or a max) the sum grows linearly with the level, by one per column still free.
  const points = [...new Set([...mins, ...maxs.filter(Number.isFinite)])].sort((a, b) => a - b);
  let lo = points[0] ?? 0;
  for (const p of points) {
    if (sum(at(p)) > total) break;
    lo = p;
  }
  const free = mins.filter((m, i) => m <= lo && maxs[i]! > lo).length;
  return at(free > 0 ? lo + (total - sum(at(lo))) / free : lo);
}

function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

/** Whole px that sum to `total`, proportional to `parts` (the last part takes the rounding). */
function integral(parts: number[], total: number): number[] {
  if (parts.length === 0) return [];
  const all = sum(parts);
  const out = parts.map((p) => Math.floor(all === 0 ? 0 : (p * total) / all));
  out[out.length - 1]! += Math.round(total) - sum(out);
  return out;
}
