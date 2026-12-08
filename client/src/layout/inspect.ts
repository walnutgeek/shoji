// What the column inspector says (predictable layout, ticket 06; spec.md "Column controls and the
// inspector"): a column's id, position, state, whether it counts as pinned, its width now, its
// minimum and maximum with where each comes from, and its place in the auto-fold order; then each
// tile's address, type, size now, height share, pinned and who started it. Pure, from the row,
// this client's state and the screen, so the popover (`renderer/inspector.ts`) only draws it.
import { arrange, floorPx, foldRank, hasTerminal, isSpine, toWidth, widthPx, type ClientState, type Row, type Screen, type ShownUnit, type Width } from "./columns";
import { SPINE_PX, TERMINAL_CHROME, VIEWER_CHROME } from "./limits";
import type { SpaceView } from "../shared/api";
import { spineLabel } from "../space/label";
import { floorValue, limitValue } from "./width-limits";

/** What the doc knows about a tile beyond the row: its terminal's address, and the tile that started it. */
export interface TileFacts {
  /** The box-qualified terminal address (`box/t7`); null for a viewer. */
  address: string | null;
  /** The tile whose terminal started this one's, in any space; null for none. */
  parent: string | null;
  /** What that tile is called, when it is in this space; null otherwise. */
  parentName: string | null;
}

/** What the doc knows about the space's tiles beyond the row: address, and the tile that started each. */
export function tileFacts(space: SpaceView): (tile: string) => TileFacts {
  return (id) => {
    const t = space.tiles.find((x) => x.id === id);
    const parent = t?.parent ?? null;
    const p = parent ? space.tiles.find((x) => x.id === parent) : undefined;
    return { address: t?.address ?? null, parent, parentName: p ? spineLabel(p) : null };
  };
}

/** A minimum or maximum, and where it comes from. */
export interface Limit {
  /** As text: `90 cols`, `640 px`, `none`. */
  value: string;
  /** The number in the column's unit (the inspector's field shows it); null for none. */
  amount: number | null;
  /** `set`: by a drag of the edge or in the inspector, for every client. */
  source: "type floor" | "set" | "none";
  /** Whether the doc has it, even below this client's floor: its reset shows. */
  set: boolean;
}

/** A tile of the inspected column, as the inspector shows it: each field a line of text. */
export interface TileInspection {
  id: string;
  address: string;
  type: string;
  size: string;
  share: string;
  pinned: string;
  startedBy: string;
}

/** A column as the inspector shows it (`inspect`): each field a line of text, then its tiles. */
export interface Inspection {
  id: string;
  /** `2 of 4`. */
  position: string;
  state: "shown" | "folded" | "auto-folded";
  pinned: string;
  width: string;
  /** What the limits are counted in: columns of cells with a terminal, else px. */
  unit: ShownUnit;
  min: Limit;
  max: Limit;
  /** Its place in the auto-fold order: `folds 2nd if the window shrinks`. */
  folds: string;
  tiles: TileInspection[];
}

/** `1st`, `2nd`, `3rd`, `4th`, `11th`, `21st`. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/** The column `colId` as the inspector shows it; null when it isn't in the row. */
export function inspect(r: Row, s: ClientState, screen: Screen, colId: string, facts: (tile: string) => TileFacts): Inspection | null {
  const i = r.columns.findIndex((c) => c.id === colId);
  const c = r.columns[i];
  if (!c) return null;
  const at = arrange(r, s, screen).columns[i]!;
  const cell = screen.cell;
  const terminal = hasTerminal(r, c);
  const spine = isSpine(s, c.id);
  const tileById = new Map(r.tiles.map((t) => [t.id, t]));
  const cols = (px: number) => toWidth(px, true, cell, Math.floor).value;
  const floor = floorValue(r, c, screen);
  const unit = floor.unit;
  const amount = (w: Width) => limitValue(r, c, w, screen);
  const min: Limit =
    c.min && widthPx(c.min, cell) > floorPx(r, c, screen)
      ? { value: `${amount(c.min)} ${unit}`, amount: amount(c.min), source: "set", set: true }
      : { value: `${floor.value} ${unit}`, amount: floor.value, source: "type floor", set: c.min !== null };
  const max: Limit = c.max ? { value: `${amount(c.max)} ${unit}`, amount: amount(c.max), source: "set", set: true } : { value: "none", amount: null, source: "none", set: false };

  const rank = foldRank(r, s, c.id);
  const folds = spine ? "already a spine" : rank === null ? "never auto-folds while focused" : `folds ${ordinal(rank)} if the window shrinks`;

  const total = c.heights.length === c.tiles.length && c.heights.every((h) => Number.isFinite(h) && h > 0) ? c.heights.reduce((a, b) => a + b, 0) : 0;
  const tiles = c.tiles.map((id, j): TileInspection => {
    const t = tileById.get(id);
    const type = t?.type ?? "shell";
    const f = facts(id);
    const p = at.tiles[j];
    const size = spine || !p ? "folded" : type === "viewer" ? `${at.width - VIEWER_CHROME.x} × ${p.height - VIEWER_CHROME.y} px` : `${cols(at.width)} cols × ${Math.floor((p.height - TERMINAL_CHROME.y) / cell.height)} rows`;
    const share = total > 0 ? c.heights[j]! / total : 1 / c.tiles.length;
    return {
      id,
      address: f.address ?? "none (a viewer has no terminal)",
      type,
      size,
      share: `${Math.round(share * 100)}%`,
      pinned: t?.pinned ? "yes" : "no",
      startedBy: f.parent === null ? "a Shoji client" : f.parentName ? `${f.parentName} (tile ${f.parent})` : `tile ${f.parent}, in another space`,
    };
  });

  return {
    id: c.id,
    position: `${i + 1} of ${r.columns.length}`,
    state: s.folded.includes(c.id) ? "folded" : s.autoFolded.includes(c.id) ? "auto-folded" : "shown",
    pinned: c.tiles.some((id) => tileById.get(id)?.pinned) ? "yes: auto-folds last" : "no",
    width: spine ? `spine (${SPINE_PX} px)` : terminal ? `${cols(at.width)} cols (${at.width} px)` : `${at.width} px`,
    unit,
    min,
    max,
    folds,
    tiles,
  };
}
