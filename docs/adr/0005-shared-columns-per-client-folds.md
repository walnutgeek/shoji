# Columns are shared, folds are per client, and auto-fold goes by position

A space's columns live in the shared hc doc: their ids, order, tiles top to bottom, height shares and width limits. Which columns are folded or auto-folded, focus, last use and badges stay in each client's `~/.config/shoji/<box>.json`. When the row doesn't fit, the column **farthest from the focused one** auto-folds (unpinned first, the rightmost on a tie), and auto-folded columns come back by themselves, in reverse order, when there is room. A column you fold stays folded until you unfold it.

The reason is predictability: you should be able to say what the layout will do before you resize, fold, unfold, add or drag. The first engine couldn't meet that ([layout-concept-and-rules.md](../../.scratch/predictable-layout/layout-concept-and-rules.md)): shrinking folded tiles and growing never brought them back, the fold order came from use times you can't see, an unfold moved the tile next to the focus, and width preferences drifted as tiles folded. Columns you arranged are your intent, so every screen should show the same ones; what fits depends on the screen, so folding stays per client. Position is visible, so the fold order can be read off the screen and shown in the inspector.

Decided in the grill of 2026-12-04 ([decisions.md](../../.scratch/predictable-layout/decisions.md), rounds 1 and 2), tried in a throwaway prototype, built in `.scratch/predictable-layout/` tickets 01 to 06.

## Considered Options

- **Columns per client, only tiles and their order shared** (the first engine). Rejected: each client built its own stacks from what fitted when a tile arrived, so the same space looked different on each machine and changed shape with the window. Widths keyed by a column's top tile moved or vanished as tiles folded.
- **Folds shared too.** Rejected: the Mac and omarchy have different screens, and a fold made for one would hide tiles on the other.
- **Least recently used decides the auto-fold** (the first engine). Rejected: use times aren't shown anywhere, so which tile goes depends on scrolls and clicks you don't remember. Distance from the focused column is on screen.
- **Rightmost first, regardless of focus.** Not taken: it would fold the column you are working beside when focus is at the right end. Farthest from focus keeps your neighbourhood and uses rightmost only to break ties.
- **One fold state for both your folds and the client's.** Rejected: the client can't tell "folded for lack of room" from "folded because you chose to", so it can't safely bring the first kind back, and growing restores nothing. Two states, drawn differently (solid and dashed spines).
- **Pinned and focused columns never auto-fold** (the first engine). Changed: pin is a hint, a pinned column folds last. Only the focused column never goes, so the rule always has something to fold.
- **Skip a column whose fold wouldn't make it fit, or bring a nearer one back to fill a leftover gap.** Rejected: fold strictly in order. Skipping makes the order depend on widths you can't see.
- **Debounce resizes.** Not needed: with auto-folds coming back in reverse order, the layout after a resize depends only on the final size.

## Consequences

- The doc goes to schema 3 on the first columns write. Older clients show the "saved by a newer Shoji" notice and can't write, so every machine is updated together. The first upgraded client to open a space writes its own columns as the shared ones.
- Each client keeps the order its columns auto-folded in, so growing undoes a shrink exactly.
- Column ids are their own (`c-<tile id>`), so a drag that pulls a tile out makes a new column, and a column that loses its last tile is gone.
- Width limits are stored in cells for a column with a terminal and in CSS px for viewers only, so they mean the same on screens with different fonts.
- Two clients showing the same space still share terminal sizes through hc, as before.
