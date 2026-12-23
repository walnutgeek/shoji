// Where a dragged tile or column lands (predictable layout, spec "Dragging"; ticket 05): the drop
// zones over the engine's arrangement, and the wireframe that shows the result. Pure, like the
// engine: the renderer (`renderer/drag.ts`) feeds it the pointer in main-area px.
// - A tile, by its title: thirds of the tile under the pointer (left or right: a new column on
//   that side; top or bottom: stacked above or below; centre: the two swap), or the gap between
//   two columns (a new column there). A spine refuses, and so does stacking into a column of
//   MAX_STACK other tiles: shown in red.
// - A column, by its grip or its spine: the gap between two columns nearest the pointer.
// A drop that would change nothing (a tile alone in its column, dropped beside it) shows nothing.
import { columnOf, type Arrangement, type Row, type TileDrop } from "./columns";
import { GAP_PX, MAX_STACK } from "./limits";

/** A pointer position in main-area px. */
export interface Point {
  x: number;
  y: number;
}

/** A rect in main-area px. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The main area's size in px. */
export interface Size {
  width: number;
  height: number;
}

/** Where a dragged tile would land, and the wireframe showing it; a refused one has no drop and is shown in red. */
export type TileTarget = { drop: TileDrop; refused: false; wire: Rect } | { drop: null; refused: true; wire: Rect };

/** Where a dragged column would land: the gap `index` (0..n, counted before the move), and its wireframe. */
export interface ColumnTarget {
  index: number;
  wire: Rect;
}

/** How near a gap (in px either side of its middle) the pointer counts as being in it. */
const NEAR_GAP = 7;
/** A gap's wireframe width. */
const GAP_WIRE = 8;

/** The middle of each gap, 0..n: the row's left end, between each two columns, its right end. */
export function gaps(arranged: Arrangement, size: Size): number[] {
  return [0, ...arranged.columns.slice(1).map((c) => c.x - GAP_PX / 2), size.width];
}

/** The line marking the gap whose middle is `x`: the full height, inside the main area. */
export function gapWire(x: number, size: Size): Rect {
  return { x: Math.min(size.width - GAP_WIRE, Math.max(0, x - GAP_WIRE / 2)), y: 0, width: GAP_WIRE, height: size.height };
}

/** Where `tile` lands when dropped at `p`; null where it lands nowhere or changes nothing. */
export function tileTarget(r: Row, arranged: Arrangement, size: Size, p: Point, tile: string): TileTarget | null {
  const src = columnOf(r, tile);
  if (!src) return null;
  const si = r.columns.indexOf(src);
  const alone = src.tiles.length === 1;
  const middles = gaps(arranged, size);
  // A new column at gap i, unless the tile is alone in its column right beside it.
  const toGap = (i: number, wire: Rect): TileTarget | null => (alone && (i === si || i === si + 1) ? null : { drop: { kind: "column", index: i }, refused: false, wire });
  const near = middles.findIndex((x) => Math.abs(p.x - x) <= NEAR_GAP);
  if (near >= 0) return toGap(near, gapWire(middles[near]!, size));
  const ci = arranged.columns.findIndex((c) => p.x >= c.x && p.x < c.x + c.width);
  if (ci < 0) return null;
  const ac = arranged.columns[ci]!;
  const c = r.columns[ci]!;
  if (ac.spine) return { drop: null, refused: true, wire: { x: ac.x, y: 0, width: ac.width, height: size.height } };
  const at = ac.tiles.find((t) => p.y >= t.y && p.y < t.y + t.height);
  if (!at) return null;
  const rx = (p.x - ac.x) / ac.width;
  const ry = (p.y - at.y) / at.height;
  const side = (i: number) => toGap(i, { x: i === ci ? ac.x : ac.x + (ac.width * 2) / 3, y: 0, width: ac.width / 3, height: size.height });
  if (at.id === tile) return alone ? null : rx < 1 / 3 ? side(ci) : rx > 2 / 3 ? side(ci + 1) : null;
  if (rx < 1 / 3) return side(ci);
  if (rx > 2 / 3) return side(ci + 1);
  if (ry < 1 / 3 || ry > 2 / 3) {
    const below = ry > 2 / 3;
    const index = c.tiles.indexOf(at.id) + (below ? 1 : 0);
    const wire = { x: ac.x, y: at.y + (below ? at.height / 2 : 0), width: ac.width, height: at.height / 2 };
    if (c.id === src.id) {
      const j = c.tiles.indexOf(tile);
      if ((j < index ? index - 1 : index) === j) return null;
    } else if (c.tiles.length >= MAX_STACK) return { drop: null, refused: true, wire };
    return { drop: { kind: "stack", column: c.id, index }, refused: false, wire };
  }
  return { drop: { kind: "swap", tile: at.id }, refused: false, wire: { x: ac.x, y: at.y, width: ac.width, height: at.height } };
}

/** Where the column `colId` lands when dropped at `p`: the nearest gap; null at its own place. */
export function columnTarget(r: Row, arranged: Arrangement, size: Size, p: Point, colId: string): ColumnTarget | null {
  const from = r.columns.findIndex((c) => c.id === colId);
  if (from < 0) return null;
  const middles = gaps(arranged, size);
  let best = 0;
  middles.forEach((x, i) => {
    if (Math.abs(p.x - x) < Math.abs(p.x - middles[best]!)) best = i;
  });
  if (best === from || best === from + 1) return null;
  return { index: best, wire: gapWire(middles[best]!, size) };
}
