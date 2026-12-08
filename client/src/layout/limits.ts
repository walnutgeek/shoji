// The column engine's numbers (`columns.ts`), in one place so trial adjustments don't touch the
// rules. Terminal widths are in character cells; their size in px depends on the terminal font, so
// the engine is given the cell size (`Cell`) and converts.

/**
 * The floors, content width: one for any terminal (an agent too) in columns of cells, one for the
 * viewer in px. A column's floor is the largest of its tiles'. No tile type has a maximum.
 * Floors are per client, a setting (`settings/settings.ts`), since what fits depends on this
 * client's screen and font: the engine is given them on the `Screen`.
 */
export interface Floors {
  /** Columns of cells. */
  terminal: number;
  /** CSS px. */
  viewer: number;
}

/** The floors with nothing set: terminal 60 columns, viewer 640 px. */
export const FLOOR: Floors = { terminal: 60, viewer: 640 };

/** A folded or auto-folded column's spine, in px. */
export const SPINE_PX = 24;

/** At most this many tiles stacked in one column. */
export const MAX_STACK = 3;
/** Each stacked terminal tile keeps at least this many rows. */
export const MIN_ROWS = 12;

/** Space between columns, and between stacked tiles, in px. */
export const GAP_PX = 4;

/** The tile header's height in px, part of the vertical chrome below. */
export const HEADER_PX = 22;
/**
 * Px a tile spends around its content: the border, the terminal's inset and xterm's scrollbar
 * (horizontally), and the border, inset and header (vertically). The renderer's CSS must match.
 */
export const TERMINAL_CHROME = { x: 2 + 4 + 14, y: 2 + 4 + HEADER_PX };
export const VIEWER_CHROME = { x: 2, y: 2 + HEADER_PX };
