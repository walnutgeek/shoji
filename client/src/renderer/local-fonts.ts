// This machine's monospace fonts, for the font field (ticket 22). Chromium's Local Font Access API
// (`queryLocalFonts`, granted to our own page only, in `main/permissions.ts`) names every installed
// face; each family is drawn on a canvas to see whether it is monospace (`isMonospace`), and the
// ones that are come in the dropdown's order (`orderFonts`). Asked once, on the first open of the
// settings, and kept: a font installed later shows after a restart. Without the API, or refused,
// the list is the bundled font alone.
import { isMonospace, orderFonts, rendersOwnFace } from "../settings/font-list";
import { cssString } from "../settings/terminal-font";

/** The size the widths are measured at: large, so a real difference is many hundredths of a px. */
const MEASURE_PX = 40;
/** How many families are measured before the page gets a turn, so a long list doesn't freeze it. */
const BATCH = 40;

let listed: Promise<string[]> | null = null;
let ctx: CanvasRenderingContext2D | null = null;

/** The monospace fonts to offer, in order, the bundled one first. Asked once and kept. */
export function localFonts(): Promise<string[]> {
  listed ??= listFonts();
  return listed;
}

/**
 * Whether a name draws a face of its own here: text in it (with a fallback after it) measures
 * apart from the fallback alone, for a monospace and a serif fallback. A font the list leaves out
 * (not monospace, or no API) still counts as there.
 */
export function fontRenders(name: string): boolean {
  const text = "mmmmmmmmmmlli1WWwwOO";
  return rendersOwnFace(["monospace", "serif"].map((fallback) => [widthOf(text, `${cssString(name)}, ${fallback}`), widthOf(text, fallback)] as const));
}

async function listFonts(): Promise<string[]> {
  let families: string[] = [];
  try {
    // One entry per face (Regular, Bold, …): a family once.
    families = [...new Set(((await window.queryLocalFonts?.()) ?? []).map((f) => f.family))];
  } catch {
    // Refused (or failed): the bundled font, and whatever is typed.
  }
  const mono: string[] = [];
  for (let i = 0; i < families.length; i += BATCH) {
    if (i > 0) await new Promise((next) => setTimeout(next, 0));
    for (const family of families.slice(i, i + BATCH)) if (monospace(family)) mono.push(family);
  }
  return orderFonts(mono);
}

/** Whether a family draws `i`, `W` and `m` the same width. Its fallback is sans-serif, so a family that draws nothing never passes. */
function monospace(family: string): boolean {
  const font = `${cssString(family)}, sans-serif`;
  const run = (c: string) => widthOf(c.repeat(10), font);
  return isMonospace({ i: run("i"), W: run("W"), m: run("m") });
}

function widthOf(text: string, family: string): number {
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return 0;
  ctx.font = `${MEASURE_PX}px ${family}`;
  return ctx.measureText(text).width;
}
