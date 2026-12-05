# Layout: concepts and rules (old behaviour)

> **Old behaviour.** This describes the first layout engine, as built through ticket 28 and replaced on 2026-12-04 by the predictable layout ([spec.md](spec.md), tickets 01–06, ADR 0005). Kept for the record of why it changed.

The layout as built through ticket 28. Sources: `DESIGN.md` (Layout rules), `GLOSSARY.md`, `docs/slice-2-spec.md`, ticket 05 (`.scratch/client-shell/issues/05-layout-engine.md`), `client/src/layout/` (`engine.ts`, `arrival.ts`, `limits.ts`), and `relayout()` in `client/src/renderer/main.ts`.

The design's goal is "you should be able to say what will happen before you click." In practice, the layout doesn't meet it yet.

## Concepts

| Term | Meaning |
|---|---|
| **Space** | A project's set of tiles. The tiles and their order are shared by every client (the hc doc). |
| **Tile** | `agent`, `shell` or `viewer`. Each tile has an id, a type and a `pinned` flag (shared). |
| **Row order** | The shared order of tiles in the doc. The strip shows it. A new tile is ordered right after the focused tile. |
| **Columns** | This client's visible tiles: a row of columns, each with 1–3 stacked tiles. There is no split tree. |
| **Folded** | Alive and listed in the strip, but not in the main area. Per client. |
| **Pinned** | Never auto-folded. The space's agent is pinned by default. Shared. |
| **Focus** | One tile per client. It is never auto-folded. |
| **Used** | Per-client timestamp of your last focus, typing, click or scroll in a tile. Agent output never counts. Auto-fold uses it as LRU. |
| **Badge** | "An agent wants you here", on a tile that an agent opened folded. Focusing or unfolding the tile clears it. |
| **Width preference** | A column width you set by dragging a divider. Keyed by the column's top tile. |
| **Strip** | Every tile: visible ones highlighted, folded ones dimmed, badged ones marked. |

Per-client state (`ClientLayout`, in `~/.config/shoji/<box>.json`) holds `columns`, `folded`, `badged`, `focus`, `used` and `widths`. The shared doc holds only the tiles, their order and the pin.

## Limits (`limits.ts`)

- **Minimum width:** agent 90 cols, shell 80 cols, viewer 640 px (plus chrome). A column's minimum is that of its widest tile.
- **Maximum width:** agent 120 cols. Spare width goes to other columns first. A width you drag is never capped.
- **Stacking:** at most 3 tiles per column, each at least 12 rows high.
- **Gap:** 4 px between tiles.

## "Fits"

The columns' minimum widths plus gaps fit within the main area's width, and every column's stacked minimum heights fit within its height. `excess` measures how far the layout is from fitting, in px. "Fits" in placement means **no worse than now**, since pinned or focused tiles can already overflow.

## Rules

1. **Placement of a new tile.** It is placed next to an anchor: the focused tile, the agent's parent tile for an agent's tile, or the visible tile before it in row order for another client's tile.
   - It goes in its own column right of the anchor if that fits; otherwise stacked under the anchor if that fits.
   - Otherwise it depends on who asked:
     - **You:** beside or stacked, whichever ends with the least excess and then the fewest auto-folds (beside on a tie). The tile is focused.
     - **An agent:** opens folded with a badge. Nothing else moves, and focus never moves.
     - **Another client:** opens folded, without a badge. If it is pinned, or the main area is empty, it is placed as yours would be.
   - With no anchor, it goes at the end of the row (another client's tile goes at the start).
2. **Auto-fold** (`fit`) runs while excess > 0.
   - Candidates are visible tiles that are not pinned, not focused, and whose folding actually reduces excess. So a shell stacked under the agent is never folded for width.
   - It picks the least recently used. On a tie, the rightmost goes first, and within a column the lowest.
   - It repeats until the layout fits or no candidates are left.
3. **Never-used times for LRU:** a tile you created uses its creation time; another client's tile uses when this client first saw it; an agent's tile uses 0, so it folds first.
4. **Overflow.** When nothing more can fold, columns are squeezed below their minimums in proportion (`#main[data-overflow]`). There is no scroll.
5. **Window resize.** A `ResizeObserver` on `#main` runs `relayout` (sync, then `fit`) on every size change.
   - **Shrinking folds**, for both width and height.
   - **Growing unfolds nothing and unstacks nothing.**
   - Changing the sidebar width or the font/cell size is also a resize.
6. **Unfold** (a click in the strip or `Ctrl+B u`). The tile is placed like a new tile of yours next to the **focused** tile, not where it was before. It is focused, counts as a use, and may auto-fold others.
7. **Fold by hand** (`Ctrl+B f`) works on any tile, pinned or focused included. Focus moves to the most recently used visible tile.
8. **Focus fallback:** the most recently used visible tile, never an agent tile you haven't used. Focus can end up empty.
9. **Width preferences.** Extra width goes to columns with a preference first (up to it), then evenly to the rest, each up to its cap. A preference never goes below the column's minimum. When the top tile folds, the preference moves to the next tile in the column. When the column's only tile folds, the preference is lost.
10. **Agents** never fold anything and never take focus. A new review for a folded viewer unfolds it next to the agent only if it fits; otherwise the viewer gets a badge. A closed viewer is reopened after the agent. A plain artifact only badges a folded viewer.
11. **A loaded layout** (startup, switching to a space) is fitted to the current window.
12. **Pin changes from another client** apply at the next fit. Unpinning folds nothing at once.

## Why it isn't predictable

1. **Shrinking ratchets.** Folds made by a shrink are never undone by growing back. The layout depends on every size the window has passed through, including the intermediate sizes during a drag, a monitor switch, or a tiling WM reflow. Resizing narrower and back does not return to where you started.
2. **The fold order depends on state you can't see.** LRU timestamps aren't shown anywhere. Which tile goes depends on scrolls and clicks you don't remember making.
3. **Unfolding moves tiles.** An unfolded tile goes next to the focused tile, not back to its column or slot, and it may fold other tiles in a cascade.
4. **Structure depends on the window size at insertion.** Beside or stacked is decided once, by what fitted at that moment, and is never revisited.
5. **Auto-folds and manual folds are the same state.** The client can't tell "folded because no room" from "folded because I chose to," so it can't safely bring the first kind back. That is why growing restores nothing.
6. **Width preferences drift.** They are keyed by the top tile and move or vanish as tiles fold.
7. **Height folds tiles too.** A shorter window can fold a stacked tile even though width is fine.

## A better direction (suggestion)

Make the visible layout a **pure function of (intent, current size)**, with no history:

- **Intent** is what you arranged: the columns and stacks, the widths you dragged, the tiles you folded by hand, and the pins. Only your actions change it. A resize never does.
- **Projection** is what is shown now. When the intent doesn't fit, tiles are **auto-hidden** by a stable, visible rule, such as "the rightmost unpinned, unfocused column first". They come back automatically, in their own slot, as soon as there is room again.
- **Shrink and grow are inverses.** The same size always gives the same picture.
- **The strip shows two states:** *folded* (your choice: stays hidden until you unfold it) and *auto-hidden* (no room: returns by itself), perhaps with a "hides next" hint on the tile that would go first.
- **Unfold restores the tile's slot in the intent** instead of placing it next to focus.
- **Placement is decided once, against the intent** (beside the anchor), not against the current window.
- **Optional:** debounce the resize, or apply auto-hide only on settled sizes, so a drag doesn't flicker tiles in and out.

Open questions for a grill:
- Should LRU still order auto-hides, or should position (more predictable) replace it?
- Should height ever hide tiles, or only squeeze them?
- Should a tile you focus on a narrow screen displace another tile in the projection without changing the intent?
