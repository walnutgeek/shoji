// Popups over the tiles (ticket 25): the key help, a tile's close confirmation, the new space form,
// the copy banner, and any later one (the agent picker). A viewer tile's page is a native view
// drawn above all of this page's HTML, so a popup can't cover it: each viewer tile a popup is over
// shows a dimmed snapshot of its page instead (`coverViewer`, run from main.ts's `placeViewers`),
// and its live view comes back when the popup closes. Every popup says it opened and closed
// through `popup`, and nothing else: which viewer tiles it is over is worked out from its rect each
// time the tiles are placed.
import type { Rect } from "../viewer/view";

/** An element's place in the window, as a plain rect. */
export function rectOf(e: Element): Rect {
  const r = e.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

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
  return [...open].map(rectOf);
}

/** What to run when a popup opens or closes: placing the viewer tiles again. */
export function onPopups(cb: () => void): void {
  changed = cb;
}

/** A viewer tile, as covering it needs it. */
export interface Coverable {
  body: HTMLElement;
  /** The rect last sent for its view (JSON); "null" while it has none. */
  placed: string;
  /** While a popup is over it: its view's snapshot, until taken (`pending`) the view stays up. */
  cover: { pending: boolean } | null;
}

/**
 * A popup is over the viewer tile: its body shows a snapshot of the page (`snapshot`), dimmed, in
 * place of the view, and `taken` runs once it is in (to take the view down). One not shown yet
 * has no page to take: its body is dimmed and empty, as when the capture fails, never "Loading…".
 */
export function coverViewer(t: Coverable, snapshot: () => Promise<string | null>, taken: () => void): void {
  const cover = { pending: t.placed !== "null" };
  t.cover = cover;
  t.body.replaceChildren();
  t.body.classList.add("covered");
  if (!cover.pending) return;
  const done = (url: string | null) => {
    if (t.cover !== cover) return; // the popup closed meanwhile
    cover.pending = false;
    if (url) {
      const img = Object.assign(document.createElement("img"), { src: url, alt: "" });
      img.dataset.testid = "viewer-snapshot";
      t.body.replaceChildren(img);
    }
    taken();
  };
  snapshot().then(done, () => done(null));
}

/** The popup over it closed: the body is undimmed (the caller puts its note back). */
export function uncoverViewer(t: Coverable): void {
  t.cover = null;
  t.body.classList.remove("covered");
}
