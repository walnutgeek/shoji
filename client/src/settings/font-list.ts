// The font dropdown's list (ticket 22): this machine's monospace fonts, in the order the settings
// dialog offers them, and whether the saved font is there at all. Pure: `renderer/local-fonts.ts`
// asks Chromium for the installed families and measures them, and `renderer/font-field.ts` draws
// the dropdown.
//
// The order: the bundled JetBrains Mono, always first; then the installed ones from a short list of
// popular terminal fonts, in that list's order; then every other monospace family, A to Z. A name
// is offered once, however many times (or in whatever case) it comes.
import { SETTINGS } from "./settings";

/** The font that ships with the client (`renderer/public/fonts`), the default. */
export const BUNDLED_FONT = SETTINGS["terminal.font"].default;

/** Popular terminal fonts, offered right after the bundled one when installed. */
export const POPULAR_FONTS: readonly string[] = [
  "Fira Code",
  "Cascadia Code",
  "Source Code Pro",
  "Hack",
  "Iosevka",
  "SF Mono",
  "Menlo",
  "Consolas",
  "Ubuntu Mono",
  "DejaVu Sans Mono",
];

/** Shown by the font field when the saved font isn't installed (and isn't the bundled one). */
export const FONT_MISSING = "not installed — using the fallback";

/** How far apart (in px, at the size measured) widths may be and still count as the same. */
const SAME_WIDTH = 0.1;

/** A name as compared: without the spaces around it, in lower case (CSS matches families so). */
const keyOf = (name: string) => name.trim().toLowerCase();

/**
 * Whether a family is monospace, from the widths of the same run of `i`, of `W` and of `m` drawn
 * in it: monospace when the three are the same (to a hair). Nothing drawn is no font at all.
 */
export function isMonospace(w: { i: number; W: number; m: number }): boolean {
  const all = [w.i, w.W, w.m];
  return Math.max(...all) > 0 && Math.max(...all) - Math.min(...all) <= SAME_WIDTH;
}

/** The families to offer, in order, from the installed monospace ones (any order, duplicates welcome). */
export function orderFonts(installed: readonly string[]): string[] {
  const byKey = new Map<string, string>();
  for (const name of installed) {
    const k = keyOf(name);
    if (k && !byKey.has(k)) byKey.set(k, name.trim());
  }
  byKey.delete(keyOf(BUNDLED_FONT));
  const popular = POPULAR_FONTS.flatMap((p) => {
    const name = byKey.get(keyOf(p));
    byKey.delete(keyOf(p));
    return name === undefined ? [] : [name];
  });
  const rest = [...byKey.values()].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  return [BUNDLED_FONT, ...popular, ...rest];
}

/** The fonts left once something is typed: those whose name holds it, in any case. Nothing typed: all. */
export function filterFonts(list: readonly string[], typed: string): string[] {
  const k = keyOf(typed);
  return k ? list.filter((name) => name.toLowerCase().includes(k)) : [...list];
}

/**
 * Whether a name draws a face of its own, from pairs of widths of the same text: in the name with
 * a fallback after it, and in that fallback alone. All pairs equal: the name falls through to its
 * fallback every time, so no such font is there.
 */
export function rendersOwnFace(pairs: readonly (readonly [number, number])[]): boolean {
  return pairs.some(([withName, fallback]) => Math.abs(withName - fallback) > SAME_WIDTH);
}

/**
 * Whether the saved font isn't here: not the bundled one, not among the listed fonts, and not
 * drawing a face of its own (`renders`, for a font the list leaves out or when there is no list).
 */
export function fontMissing(name: string, listed: readonly string[], renders: boolean): boolean {
  const k = keyOf(name);
  return k !== keyOf(BUNDLED_FONT) && !listed.some((l) => keyOf(l) === k) && !renders;
}
