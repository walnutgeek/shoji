// Popups over the tiles (ticket 25): the key help, a tile's close confirmation, the new space form,
// the copy banner, and any later one (the agent picker). A viewer tile's page is a native view
// drawn above all of this page's HTML, so a popup can't cover it: each viewer tile a popup is over
// shows a dimmed snapshot of its page instead (main.ts, `placeViewers`), and its live view comes
// back when the popup closes. Every popup says it opened and closed through `popup`, and nothing
// else: which viewer tiles it is over is worked out from its rect each time the tiles are placed.
import type { Rect } from "../viewer/view";

const open = new Set<HTMLElement>();
let changed: () => void = () => {};

/**
 * Says the popup `el` was shown (or hidden): the viewer tiles under it step aside (or come back).
 * Saying it again for a shown popup that moved or grew measures it again.
 */
export function popup(el: HTMLElement, shown: boolean): void {
  if (!shown && !open.has(el)) return;
  if (shown) open.add(el);
  else open.delete(el);
  changed();
}

/** Where each open popup is now; one taken out of the page counts as closed. */
export function popupRects(): Rect[] {
  for (const el of open) if (!el.isConnected) open.delete(el);
  return [...open].map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}

/** What to run when a popup opens or closes: placing the viewer tiles again. */
export function onPopups(cb: () => void): void {
  changed = cb;
}
