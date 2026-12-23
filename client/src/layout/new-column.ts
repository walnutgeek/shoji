// Where a new column of yours goes (layout rule 6: right of the focused column), as the + tile
// dialog shows it: the line marking the place, drawn like a drop's (`drop.ts`), and the dialog's
// own place over that line. Pure; `renderer/tile-dialog.ts` draws both.
import type { Arrangement } from "./columns";
import { gaps, gapWire, type Point, type Rect, type Size } from "./drop";

/** The dialog keeps this far (px) from the window's edges. */
const MARGIN = 8;

/** The gap a new column right of the column `after` goes in (none given: at the row's end), in main-area px; null with no columns. */
export function newColumnLine(arranged: Arrangement, size: Size, after: string | undefined): Rect | null {
  const n = arranged.columns.length;
  if (n === 0) return null;
  const i = arranged.columns.findIndex((c) => c.id === after);
  return gapWire(gaps(arranged, size)[i < 0 ? n : i + 1]!, size);
}

/** The top left of a box of size `box` centred on `at`, shifted to stay inside `window` (all in window px). */
export function placeOver(at: Point, box: Size, window: Size): Point {
  const fit = (middle: number, length: number, room: number) => Math.max(MARGIN, Math.min(middle - length / 2, room - length - MARGIN));
  return { x: fit(at.x, box.width, window.width), y: fit(at.y, box.height, window.height) };
}
