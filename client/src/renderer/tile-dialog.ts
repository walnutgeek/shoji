// The + tile dialog (the sidebar footer's "+ tile", Ctrl+B A, and `a` in a shell space): what the new
// tile is, an agent of one of the box's entries, a shell or a viewer. The rows and keys are
// `keys/tile-dialog.ts`; an agent's row says what `agentRow` does (`space/agents.ts`, the one place an
// entry becomes a row); this is the popup, over the place the new column goes, which a line marks
// like a drop's (`layout/new-column.ts`). main.ts opens it for the shown space, feeds it every key
// while it is open, and has it placed again whenever the tiles are.
import type { KeyPress } from "../keys/keymap";
import { openTileDialog, rerow, tileDialogKey, tileRows, type TileDialogState, type TileRow } from "../keys/tile-dialog";
import type { Rect } from "../layout/drop";
import { placeOver } from "../layout/new-column";
import { agentRow, type AgentChoice } from "../space/agents";
import { popup, rectOf } from "./popups";
import { el } from "./sidebar";

/** How often an open dialog redraws its rows (their age text is in minutes). */
const AGE_TICK_MS = 30_000;

export interface TileDialogHooks {
  /** The main area, where the line is drawn (in its px). */
  main: HTMLElement;
  /** The "+ tile" button, which opens it (or closes it, when open). */
  opener: HTMLElement;
  /** Where the new column goes now (`newColumnLine`); null with no tiles. */
  line(): Rect | null;
  /** A row was chosen. */
  chosen(row: TileRow): void;
  /** It closed, chosen or not: the keyboard goes back to the tiles. */
  closed(): void;
}

/** What it lists: a box's entries (null until read), in a space whose own entry is `own` (null for a shell space). */
export interface TileDialogModel {
  box: string;
  choices: readonly AgentChoice[] | null;
  own: string | null;
}

export class TileDialog {
  /** While open: its rows and selection, and what they come from. */
  private now: { state: TileDialogState; model: TileDialogModel } | null = null;
  /** While open: redraws the rows now and then, so an account line's "checked N min ago" keeps up. */
  private tick: ReturnType<typeof setInterval> | null = null;
  private readonly mark = el("div", { class: "wireframe new-column", "data-testid": "new-column-line" });

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: TileDialogHooks,
  ) {
    // A press outside closes it, as for the settings; the button's own click does that itself.
    window.addEventListener(
      "pointerdown",
      (e) => {
        const t = e.target as Node | null;
        if (this.open && !root.contains(t) && !hooks.opener.contains(t)) this.close();
      },
      true,
    );
  }

  get open(): boolean {
    return this.now !== null;
  }

  show(model: TileDialogModel): void {
    this.now = { state: openTileDialog(tileRows(model.choices ?? [], model.own)), model };
    this.tick ??= setInterval(() => this.render(), AGE_TICK_MS);
    this.root.hidden = false;
    this.render();
  }

  /** The box's entries again while open (just read, changed, or an account check came in). */
  refresh(choices: readonly AgentChoice[]): void {
    if (!this.now) return;
    const model = { ...this.now.model, choices };
    this.now = { state: rerow(this.now.state, tileRows(choices, model.own)), model };
    this.render();
  }

  close(): void {
    if (!this.now) return;
    this.now = null;
    if (this.tick !== null) clearInterval(this.tick);
    this.tick = null;
    this.root.hidden = true;
    popup(this.mark, false);
    this.mark.remove();
    popup(this.root, false);
    this.hooks.closed();
  }

  press(k: KeyPress): void {
    if (!this.now) return;
    const r = tileDialogKey(this.now.state, k);
    this.now.state = r.state;
    if (r.outcome.type === "moved") this.render();
    else if (r.outcome.type === "cancelled") this.close();
    else if (r.outcome.type === "chosen") this.pick(r.outcome.row);
  }

  /**
   * Puts the line where the new column goes and the dialog over it, vertically centred and kept
   * inside the window; with no tiles, the dialog in the main area's centre and no line.
   */
  place(): void {
    if (!this.now) return;
    const line = this.hooks.line();
    if (line) {
      Object.assign(this.mark.style, { left: `${line.x}px`, top: `${line.y}px`, width: `${line.width}px`, height: `${line.height}px` });
      if (!this.mark.isConnected) this.hooks.main.append(this.mark);
    } else this.mark.remove();
    const m = rectOf(this.hooks.main);
    const middle = line ? line.x + line.width / 2 : m.width / 2;
    const at = placeOver({ x: m.x + middle, y: m.y + m.height / 2 }, rectOf(this.root), { width: window.innerWidth, height: window.innerHeight });
    Object.assign(this.root.style, { left: `${at.x}px`, top: `${at.y}px` });
    // The viewer tiles under either of them step aside.
    popup(this.mark, line !== null);
    popup(this.root, true);
  }

  private pick(row: TileRow): void {
    this.close();
    this.hooks.chosen(row);
  }

  private render(): void {
    if (!this.now) return;
    const { state, model } = this.now;
    const items = state.rows.map((row, i) => {
      const selected = String(i === state.index);
      const agent = row.tile === "agent" ? agentRow(row.choice) : null;
      const item = el(
        "li",
        { "data-testid": "tile-dialog-item", "data-tile": row.tile, "data-name": agent?.name ?? row.tile, "data-selected": selected, role: "option", "aria-selected": selected },
        el("span", { class: "key" }, row.keys.join(" ")),
        el("span", { class: "name" }, agent?.name ?? row.tile),
        ...(agent?.kind ? [el("span", { class: "kind", "data-testid": "tile-dialog-kind" }, agent.kind)] : []),
        ...(agent?.details ?? []).map((d) => el("span", { class: "detail", "data-testid": "tile-dialog-detail" }, d)),
        ...(row.tile === "agent" && row.own ? [el("span", { class: "own" }, "this space's")] : []),
      );
      item.onclick = () => this.pick(row);
      return item;
    });
    const { box, choices } = model;
    const note = !choices ? `Still reading ${box}'s agents…` : choices.length ? null : `${box} offers no agents: list some in its ~/.config/shoji/box.json`;
    this.root.replaceChildren(
      el("h2", {}, "New tile"),
      ...(note ? [el("p", { "data-testid": "tile-dialog-note" }, note)] : []),
      el("ul", { role: "listbox" }, ...items),
      el("p", {}, "↑↓ and Enter, or a row's key; Esc to cancel"),
    );
    items[state.index]!.scrollIntoView({ block: "nearest" });
    // Its size may have changed.
    this.place();
  }
}
