// The viewer tile's pure parts, with no Electron: what the tile's `WebContentsView` loads, which
// navigations it allows, where it goes in the window, and how its key presses reach Shoji's key
// map (`src/keys/keymap.ts`). Key events in a `WebContentsView` go to its own page, never to the
// renderer's DOM, so the main process feeds them to the same key map (`before-input-event`).
import type { KeyPress } from "../keys/keymap";

/** The step 1 viewer page for one project, through the gateway's port on this machine (forwarded on the hc ssh). */
export function viewerUrl(gatewayPort: number, project: string): string {
  return `http://127.0.0.1:${gatewayPort}/?project=${encodeURIComponent(project)}`;
}

/** Whether `url` is on the gateway's origin: the only place a viewer tile's page may go. */
export function onGateway(url: string, gatewayPort: number): boolean {
  try {
    return new URL(url).origin === `http://127.0.0.1:${gatewayPort}`;
  } catch {
    return false;
  }
}

/**
 * Each viewer tile's own session partition, so it shares nothing (cookies, storage, cache) with
 * the everyday browser nor with other viewer tiles. In memory: nothing is written to disk, and the
 * gateway's local port (the origin) changes between client runs anyway.
 */
export function partitionOf(tileId: string): string {
  return `shoji-viewer-${tileId}`;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The view's bounds in the window (DIP) for a rect in the renderer's CSS px at its zoom factor,
 * in whole px: edges are rounded, so neighbouring rects stay neighbours.
 */
export function viewBounds(rect: Rect, zoom: number): Rect {
  const x = Math.round(rect.x * zoom);
  const y = Math.round(rect.y * zoom);
  return { x, y, width: Math.max(0, Math.round((rect.x + rect.width) * zoom) - x), height: Math.max(0, Math.round((rect.y + rect.height) * zoom) - y) };
}

/**
 * The viewer tiles (by id, their bodies' rects) that any of `popups` is over. A view is native and
 * drawn above all of the window's HTML, so each of these has to step aside while the popup is
 * open. Touching is not overlapping, and an empty rect (a popup not laid out) covers nothing.
 */
export function covered(viewers: ReadonlyMap<string, Rect>, popups: readonly Rect[]): Set<string> {
  const over = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const out = new Set<string>();
  for (const [id, v] of viewers) if (popups.some((p) => p.width > 0 && p.height > 0 && over(v, p))) out.add(id);
  return out;
}

/** What `before-input-event` reports, as far as the key map needs it. */
export interface ViewInput {
  type: string;
  key: string;
  code: string;
  control: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  isComposing?: boolean;
}

/** A view's key event as the key map takes it; null for anything but a key going down. */
export function keyPressOf(input: ViewInput): KeyPress | null {
  if (input.type !== "keyDown" && input.type !== "rawKeyDown") return null;
  return { key: input.key, code: input.code, ctrl: input.control, alt: input.alt, shift: input.shift, meta: input.meta, composing: input.isComposing ?? false };
}
