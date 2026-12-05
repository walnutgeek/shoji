# Predictable layout: decisions from the grill

Input: [togrill_layout-concept-and-rules.md](togrill_layout-concept-and-rules.md). Current behaviour: [layout-concept-and-rules.md](layout-concept-and-rules.md).

## Round 1 (2026-12-04)

1. **Shared and per client.** The columns are shared in the doc: their order, which tiles are in each, height ratios and width constraints. Fold, focus, use and badges stay per client.
2. **Two kinds of fold.** A fold you make stays until you unfold it. An auto-folded column comes back by itself, in place, when there is room. They look different. Resizes need no debounce.
3. **Auto-fold order.** The column farthest from the focused column folds first, the rightmost on a tie. Least recently used no longer decides it.
4. **Pin becomes a hint.** A pinned column auto-folds last, but it can fold. Only the focused column never auto-folds.
5. **A new tile** makes a new column right of the focused column. Stacking happens only by your drag or key. With no room, the farthest column auto-folds. An agent's new column lands folded with a badge and folds nothing.
6. **Width constraints by dragging a column's edge.**
   - A wider drag sets the minimum, and raises the maximum if it was lower.
   - A narrower drag sets the maximum, and lowers the minimum if it was higher, never below the type floor (terminal 80 cols, viewer 640 px).
   - A double-click on the edge clears both.
   - Stored in columns of cells for terminal columns and CSS px for a viewer column.
   - The agent's 120-column cap is dropped. With room and no maximum, columns are equally wide.
   - A column's floor is the largest floor of its tiles.
7. **A window too short** squeezes stacked tiles in proportion to their height ratios. Nothing folds for height. The 12-row minimum only limits a drag of an inner divider.
8. **A folded column is a spine** about 24 px wide, in its place in the row.
   - It shows each tile's name written vertically in stack order, the agent status dot and badges.
   - A click on a tile's name unfolds the column and focuses that tile.
   - Hover shows the full names.
   - Bars count toward what fits.
   - The strip is retired.
9. **Keyboard focus moving onto a bar** unfolds it and focuses it.
10. **Dragging.**
    - **Tile:** by its header, with a wireframe showing where it lands.
      - Top or bottom third of a tile: stack above or below. A column of 3 refuses, shown in red.
      - Left or right third: a new column beside it.
      - Centre: swap the two tiles.
      - A gap between columns: a new column there.
    - **Column:** by a grip at the left of the top tile's header, shown when the column has more than one tile.
    - **Border:** a vertical edge sets width constraints; a horizontal edge inside a column sets height ratios.
    - Escape cancels. Keyboard counterparts come in a later ticket.

## Round 2 (2026-12-04)

11. **Names.** **Pinned** stays, meaning "its column auto-folds last". A column folded for lack of room is **auto-folded**. The thin bar is a **spine**.
12. **Nothing moves unless it must.** Moving focus between visible columns changes nothing. "Farthest from focus" is consulted only when something needs room: a shrink, an unfold or a new column. On growth, auto-folded columns come back in the reverse of the order they folded, so the client keeps that order.
13. **Auto-fold details.**
    - Distance is counted in column positions, spines included.
    - Unpinned columns go first, farthest first, the rightmost on a tie; then pinned ones in the same order. The focused column never goes.
    - Strict: fold in that order until the row fits. No skipping, and no bringing a nearer one back to fill a leftover space.
    - Before any fold, every column shrinks to its minimum.
    - When only the focused column and spines remain and it still doesn't fit, the focused column is squeezed below its minimum. No scroll.
14. **Fold and unfold.**
    - Unfolding a folded or auto-folded column focuses it. With no room, the column farthest from it auto-folds.
    - Folding an auto-folded column by hand makes it folded.
    - Folding the focused column moves focus to the nearest visible column, right first, and within it to the tile used most recently.
    - Fold is per column only. To hide one tile of a stack, drag it out first.
15. **The strip's jobs.**
    - Title, close and pin toggle stay in each tile's header.
    - One fold control per column, in the top tile's header.
    - `Ctrl+B f` folds the focused tile's column. `Ctrl+B u` unfolds the column you folded most recently.
    - Badges for folded tiles are on the spine, at the tile's name.
    - Pin is stored per tile. A column counts as pinned if any of its tiles is.
16. **Columns you didn't make** follow one rule: a column appears if it fits without folding anything ("fits" allows shrinking the others to their minimums); otherwise it lands auto-folded.
    - An agent's new tile: a new column right of its parent agent's column, never focused, with a badge if it lands auto-folded. This replaces decision 5's "lands folded".
    - Another client's new column or rearrangement: the same, without a badge.
    - A new review while you have the viewer's column folded: it unfolds if it fits without folding anything; otherwise a badge.
    - A closed viewer is reopened as a new column right of the agent's column.
17. **Columns have their own ids in the doc.** A tile dragged out makes a new column, unfolded on every client. A tile dropped into a column takes that column's fold state. A column that loses its last tile is gone.
18. **Sharing out width**, after spines and gaps.
    - Spare room: every column aims for an equal share, clamped to its minimum and maximum. What the clamped ones can't take goes equally to the rest.
    - Every column at its maximum with room left: the extra is shared equally past the maximums.
    - Short of room, before folding: columns above their minimum give up width equally.
    - A drag on an edge acts on the column to its left, focused or not.
    - Heights: a tile added to a column gets an equal share and the others scale down in proportion. A removed tile's share goes to the others in proportion.
19. **Migration** to doc schema 3.
    - The first upgraded client to open a space writes its own columns as the shared ones.
    - A column is folded on a client if that client had all of its tiles folded.
    - Older clients see the "saved by a newer Shoji" notice and their writes are refused (ticket 21's rule).
    - `used` is kept. `widths` is dropped.

## Round 3 (2026-12-04)

20. **Column controls** sit in the top tile's header, as a cluster at its left: grip, fold, info. Every column has it, a one-tile column too. A column has no title or header row of its own.
21. **Info inspector.** A click on the info button opens a popover; Escape or a click outside closes it. A right-click on a spine opens the same one.
    - Column: id, position in the row, state (shown, folded, auto-folded), whether it counts as pinned, current width, minimum and maximum each marked "type floor", "set by drag" or "none", a reset-widths button, and where it stands in the auto-fold order ("folds 2nd if the window shrinks").
    - Per tile: address, type, current size (cols × rows, or px for a viewer), height share, pinned, who started it.
22. **Spine looks.** Folded: a solid spine with names at normal contrast. Auto-folded: a dashed outline with dimmed names.
23. **Dragging and spines.**
    - A drop onto a spine is refused, shown in red. Unfold it first.
    - A drop in the gap beside a spine makes a new column there.
    - Dragging a spine reorders the column, still folded.
    - The focused tile stays focused when dragged out of its column.
    - A drop that makes the row not fit auto-folds the column farthest from the focused one.
24. **Width constraints when a column's makeup changes.**
    - A tile dragged out into a new column starts with only its type's floor.
    - A column that gains or loses tiles keeps its constraints, raised to the new floor if needed.
    - Stored in cells whenever the column has a terminal, in px when it holds only viewers. When the kind changes, they are converted once with the cell size of the client that made the change.
    - Swapping two tiles leaves both columns' constraints where they are.
25. **Closing a tile, and first open.**
    - Closing the focused tile moves focus to the tile below it in the column, else the one above. If the column is gone, to the nearest visible column, right first.
    - Room freed by a close brings auto-folded columns back, in reverse order.
    - First open on a client with no saved state: nothing is folded, the rule decides what fits, and focus goes to the agent tile (the leftmost tile in a shell space).
    - With everything folded by hand, the main area shows only spines; a click or `Ctrl+B u` unfolds one.
26. **Next step:** a throwaway prototype of the fold rule, spines, control cluster, inspector and drag zones, tried by hand before the spec and tickets.

## From the prototype (2026-12-04)

Prototype: [prototype-layout.html](prototype-layout.html). Building it showed two gaps, decided on cards r17 and r18.

27. **An arriving spine never folds anything.** When a column you didn't make lands auto-folded and even its spine doesn't fit, the shown columns are squeezed by those few px below their minimums. Nothing folds. The squeeze ends as soon as there is room.
28. **A drag never folds anything.** Dragging a column's edge wider stops at the point where another column would have to auto-fold. To go wider, fold a column yourself first.
