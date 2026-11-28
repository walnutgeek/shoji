// The window across a restart (ticket 24): the space it showed at quit, and its bounds and
// monitor, per client in `<config>/.window.json` beside `.boxes.json`. A window whose monitor is
// gone comes back centred on the primary display; one partly or wholly off its monitor is moved
// back inside that monitor's work area. Pure apart from the file; Electron is wired in index.ts.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const WINDOW_PREFS_SCHEMA = 1;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A monitor as Electron's `screen` reports it: its id and work area (without panels and docks). */
export interface DisplayArea {
  id: number;
  workArea: Rect;
}

export interface SavedWindow {
  /** The window's normal (not maximized) bounds. */
  bounds: Rect;
  /** The monitor it was on. */
  display?: number;
  maximized?: boolean;
}

export interface WindowPrefs {
  /** The space shown at quit, as a space key (`box/spaceId`). */
  shown: string | null;
  window: SavedWindow | null;
}

const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * Where to open the window: the saved bounds on the saved monitor, kept inside its work area; on
 * the primary, centred, when that monitor is gone (or, with none saved, when no monitor shows any
 * of it). Never bigger than the work area. Null with nothing saved: the window's default size.
 */
export function placeWindow(saved: SavedWindow | null, displays: readonly DisplayArea[], primary: DisplayArea): Rect | null {
  if (!saved) return null;
  const b = saved.bounds;
  let on: DisplayArea | undefined;
  if (saved.display !== undefined) on = displays.find((d) => d.id === saved.display);
  else {
    const best = [...displays].sort((p, q) => overlap(b, q.workArea) - overlap(b, p.workArea))[0];
    if (best && overlap(b, best.workArea) > 0) on = best;
  }
  const area = (on ?? primary).workArea;
  const width = Math.min(b.width, area.width);
  const height = Math.min(b.height, area.height);
  if (!on) return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
  return { x: clamp(b.x, area.x, area.x + area.width - width), y: clamp(b.y, area.y, area.y + area.height - height), width, height };
}

function parseRect(v: unknown): Rect | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
  if (!num(r.x) || !num(r.y) || !num(r.width) || !num(r.height) || r.width <= 0 || r.height <= 0) return null;
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

export function parseWindowPrefs(raw: unknown): WindowPrefs {
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const w = typeof o.window === "object" && o.window !== null ? (o.window as Record<string, unknown>) : {};
  const bounds = parseRect(w.bounds);
  const window: SavedWindow | null = bounds
    ? { bounds, ...(typeof w.display === "number" ? { display: w.display } : {}), ...(w.maximized === true ? { maximized: true } : {}) }
    : null;
  return { shown: typeof o.shown === "string" ? o.shown : null, window };
}

/** A box's own file never starts with a dot (`clientStatePath`), so no box can take this one. */
export function windowPrefsPath(base: string): string {
  return join(base, ".window.json");
}

export function loadWindowPrefs(base: string): WindowPrefs {
  try {
    return parseWindowPrefs(JSON.parse(readFileSync(windowPrefsPath(base), "utf8")));
  } catch {
    return parseWindowPrefs(null);
  }
}

/** Replaces the file in one step (write, then rename). */
export function saveWindowPrefs(base: string, prefs: WindowPrefs): void {
  mkdirSync(base, { recursive: true });
  const path = windowPrefsPath(base);
  writeFileSync(`${path}.tmp`, JSON.stringify({ schema: WINDOW_PREFS_SCHEMA, ...prefs }, null, 1));
  renameSync(`${path}.tmp`, path);
}
