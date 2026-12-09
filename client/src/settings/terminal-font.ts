// The terminal's font from the settings (ticket 21): font, size and line height, as every xterm is
// given them and as the layout measures a cell. The family is the font named, quoted, then the
// system's monospace font, so a font that isn't installed falls back to that and nothing breaks.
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

/** Whether two terminal fonts are the same (null, none yet, is never the same). */
export function sameFont(a: TermFont | null, b: TermFont): boolean {
  return !!a && a.fontFamily === b.fontFamily && a.fontSize === b.fontSize && a.lineHeight === b.lineHeight;
}

/** The style of the probe span that measures a cell when no terminal is mounted: a run of characters in the terminal's font. */
export function probeStyle(f: TermFont): string {
  return `position:absolute;visibility:hidden;white-space:pre;line-height:normal;font-family:${f.fontFamily};font-size:${f.fontSize}px`;
}

/**
 * The cell from the probe's box around `chars` characters: their width over the count, and the
 * line's height times the line height, as xterm spaces its rows.
 */
export function probeCell(box: { width: number; height: number }, chars: number, f: TermFont): Cell {
  return { width: box.width / chars, height: box.height * f.lineHeight };
}
