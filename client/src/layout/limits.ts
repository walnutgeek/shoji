// The layout engine's numbers, in one place so trial adjustments don't touch the rules.
// Terminal widths are in character cells; their size in px depends on the terminal font, so the
// engine is given the cell size (`Cell`) and converts.

/** Minimum width of each tile type: terminals in columns of cells, the viewer in px. */
export const MIN_WIDTH = {
  agent: { cols: 90 },
  shell: { cols: 80 },
  viewer: { px: 640 },
} as const;

/**
 * Maximum width of a tile type, in columns of cells: only agent tiles have one, so a wide screen
 * doesn't stretch the agent's lines too far for the eyes. Spare width goes to the other columns.
 * A width you set yourself (dragging a column) is not capped.
 */
export const MAX_WIDTH = {
  agent: { cols: 120 },
} as const;

/**
 * The column engine's floors (predictable layout, `columns.ts`): any terminal 80 columns of cells,
 * the viewer 640 px. A column's floor is the largest of its tiles'. (MIN_WIDTH above is the old
 * engine's, with a wider agent; it goes with that engine in ticket 03.)
 */
export const FLOOR = {
  terminal: { value: 80, unit: "cells" },
  viewer: { value: 640, unit: "px" },
} as const;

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
