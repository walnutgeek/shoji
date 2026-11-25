// Which spaces keep their terminals attached in this window. Pure: no DOM, hc or Electron.
//
// The spec attaches only the shown space's tiles. But when the last viewer detaches, hc resizes a
// terminal to its headless size (200x120) until a viewer comes back, and the program redraws for
// it: a shell whose prompt or unsent command line wraps at the tile's width loses the line above
// it and shows the line twice (measured in ticket 07). Toggling between two spaces is the common
// case, so the space you used just before the shown one stays attached too, as the spec allows.
// Its tiles stay mounted and hidden; older spaces are detached and get hc's first paint back.

/** How many spaces you used before the shown one stay attached. 0 attaches the shown space only. */
export const KEEP_PREVIOUS_SPACES = 1;

/**
 * Shows `shown`: `recent` (space ids, most recently shown first) gains it at the front and loses
 * spaces no longer in `existing`; `attached` is the shown space and the `keep` before it.
 */
export function attachedSpaces(recent: string[], shown: string | null, existing: string[], keep = KEEP_PREVIOUS_SPACES): { recent: string[]; attached: string[] } {
  const live = new Set(existing);
  const next = [...(shown === null ? [] : [shown]), ...recent.filter((id) => id !== shown)].filter((id) => live.has(id));
  return { recent: next, attached: shown === null ? [] : next.slice(0, 1 + keep) };
}
