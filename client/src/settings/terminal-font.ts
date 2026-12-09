// The terminal's font from the settings (ticket 21): font, size and line height, as every xterm is
// given them and as the layout measures a cell when no terminal is mounted (as xterm does). The
// family is the font named, quoted, then the system's monospace font, so a font that isn't
// installed falls back to that and nothing breaks.
// JetBrains Mono, the default, ships with the client (`renderer/public/fonts`). Pure: the
// renderer (`renderer/main.ts`) sets these on its terminals, at start and on every change.
import type { Cell } from "../layout/columns";
import type { Settings } from "./settings";

/** What an xterm takes for its font. */
export interface TermFont {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
}

/** A font name as a CSS string: in double quotes, with any quote or backslash in it escaped. */
export function cssString(name: string): string {
  return `"${name.replace(/[\\"]/g, (c) => `\\${c}`).replace(/\n/g, "\\A ")}"`;
}

/** The CSS family list for a font name: that font, else the system's monospace font. */
export function cssFontFamily(name: string): string {
  return `${cssString(name)}, monospace`;
}

/** The terminal font the settings name. */
export function termFont(s: Settings): TermFont {
  return { fontFamily: cssFontFamily(s["terminal.font"]), fontSize: s["terminal.fontSize"], lineHeight: s["terminal.lineHeight"] };
}

/** What `document.fonts.load` is asked for before the first layout: the named font alone, at its size. */
export function fontToLoad(s: Settings): string {
  return `${s["terminal.fontSize"]}px ${cssString(s["terminal.font"])}`;
}

/**
 * Whether the font the settings name has a face to load: one of the page's @font-face families
 * (`faces`, as `document.fonts` names them, quoted or not), which today is only the bundled font.
 * An installed font, or one not there at all, has nothing to load, so nothing waits for it.
 */
export function hasFaceToLoad(s: Settings, faces: Iterable<string>): boolean {
  const name = s["terminal.font"];
  for (const f of faces) if (f.replace(/^"(.*)"$/, "$1") === name) return true;
  return false;
}

/** Whether two terminal fonts are the same (null, none yet, is never the same). */
export function sameFont(a: TermFont | null, b: TermFont): boolean {
  return !!a && a.fontFamily === b.fontFamily && a.fontSize === b.fontSize && a.lineHeight === b.lineHeight;
}

/** The font a canvas measures a cell in when no terminal is mounted: the terminal's size and family, as xterm sets it. */
export function measureFont(f: TermFont): string {
  return `${f.fontSize}px ${f.fontFamily}`;
}

/**
 * The cell xterm lays out for a font whose "W" measures `glyph` on a canvas (its width, and its
 * font's ascent plus descent: xterm's own char measure), at `dpr` device px per CSS px. As xterm's
 * WebGL renderer works it out: the char's width floored and its height ceiled to device px, the
 * row that height times the line height, floored; then back in CSS px.
 */
export function xtermCell(glyph: { width: number; height: number }, lineHeight: number, dpr: number): Cell {
  const charWidth = Math.floor(glyph.width * dpr);
  const charHeight = Math.ceil(glyph.height * dpr);
  return { width: charWidth / dpr, height: Math.floor(charHeight * lineHeight) / dpr };
}
