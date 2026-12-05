// The column inspector (predictable layout, ticket 06): a popover from a column's info button (the
// last of its column controls) or a right-click on its spine, near the pointer. Escape or a click
// outside closes it; it is drawn again on every layout (`refresh`, from main.ts's `apply`), so it
// stays live while open. What it says is `layout/inspect.ts`; this only draws it. It opens and
// closes through `popup` (popups.ts), so a viewer tile under it shows its snapshot.
import type { Inspection } from "../layout/inspect";
import { onEscape } from "./overlay";
import { popup } from "./popups";
import { el } from "./sidebar";

export interface InspectorDeps {
  /** What to show for a column of the shown space; null once it is gone (the popover closes). */
  model: (column: string) => Inspection | null;
  /** The reset-widths button: clear the column's width limits in the doc. */
  reset: (column: string) => void;
}

/** The column inspector popover: one per window, opened on a column and drawn again on every layout. */
export class Inspector {
  readonly el: HTMLElement;
  /** The column shown, and where the popover was asked for. */
  private at: { column: string; x: number; y: number } | null = null;
  /** What is drawn now (the inspection as JSON): only a change draws it again. */
  private drawn = "";

  constructor(private deps: InspectorDeps) {
    this.el = el("div", { class: "inspector", "data-testid": "inspector", role: "dialog" });
    this.el.hidden = true;
    // Its buttons never take the keyboard from the focused tile.
    this.el.addEventListener("mousedown", (e) => {
      if ((e.target as Element).closest("button")) e.preventDefault();
    });
    document.body.append(this.el);
    onEscape(() => this.close(), { when: () => !!this.at });
    window.addEventListener(
      "pointerdown",
      (e) => {
        const t = e.target as Element | null;
        if (!this.at || this.el.contains(t) || t?.closest?.("[data-testid=column-info]")) return;
        this.close();
      },
      true,
    );
  }

  /** The column shown, or null while closed. */
  get column(): string | null {
    return this.at?.column ?? null;
  }

  /**
   * The info button for a tile header's column controls: it inspects the column the controls are
   * for (their `data-column`), or closes the popover if that column is already shown. `enabled`:
   * whether the tile is the shown space's.
   */
  button(enabled: () => boolean): HTMLElement {
    const b = el("button", { class: "column-info", "data-testid": "column-info", title: "Inspect this column" }, "ⓘ");
    // Not a click on the tile: inspecting another column leaves the focus where it is, and the
    // button never takes the keyboard (which would focus its tile).
    b.onpointerdown = (e) => e.stopPropagation();
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = (e) => {
      const column = b.closest<HTMLElement>("[data-column]")?.dataset.column;
      if (!enabled() || !column) return;
      if (this.at?.column === column) return this.close();
      this.open(column, e.clientX, e.clientY);
    };
    return b;
  }

  /** Opens the popover on a column, near the pointer. */
  open(column: string, x: number, y: number): void {
    this.at = { column, x, y };
    this.drawn = "";
    this.refresh();
  }

  close(): void {
    if (!this.at) return;
    this.at = null;
    this.drawn = "";
    this.el.hidden = true;
    this.el.replaceChildren();
    popup(this.el, false);
  }

  /** Draws it again from the current layout (only what changed); closes it if its column is gone. */
  refresh(): void {
    if (!this.at) return;
    const m = this.deps.model(this.at.column);
    if (!m) return this.close();
    const json = JSON.stringify(m);
    if (json !== this.drawn) {
      this.drawn = json;
      this.draw(m);
    }
    const wasHidden = this.el.hidden;
    this.el.hidden = false;
    this.place();
    if (wasHidden) popup(this.el, true);
  }

  private draw(m: Inspection): void {
    const dl = (pairs: [string, string, string][]) => el("dl", {}, ...pairs.flatMap(([field, k, v]) => [el("dt", {}, k), el("dd", { "data-field": field }, v)]));
    const limit = (l: Inspection["min"]) => (l.source === "none" ? "none" : `${l.value} (${l.source})`);
    const reset = el("button", { "data-testid": "inspector-reset", title: "Clear this column's minimum and maximum, for every client" }, "Reset widths");
    reset.onclick = () => this.at && this.deps.reset(this.at.column);
    const close = el("button", { "data-testid": "inspector-close" }, "Close");
    close.onclick = () => this.close();
    this.el.dataset.columnId = m.id;
    this.el.replaceChildren(
      el("h3", {}, `Column ${m.id}`),
      dl([
        ["position", "position", m.position],
        ["state", "state", m.state],
        ["pinned", "pinned", m.pinned],
        ["width", "width now", m.width],
        ["min", "minimum", limit(m.min)],
        ["max", "maximum", limit(m.max)],
        ["folds", "if the window shrinks", m.folds],
      ]),
      ...m.tiles.map((t) =>
        el(
          "section",
          { "data-testid": "inspector-tile", "data-tile-id": t.id },
          el("h3", {}, `Tile ${t.id}`),
          dl([
            ["address", "address", t.address],
            ["type", "type", t.type],
            ["size", "size now", t.size],
            ["share", "height share", t.share],
            ["pinned", "pinned", t.pinned],
            ["started", "started by", t.startedBy],
          ]),
        ),
      ),
      el("div", { class: "actions" }, reset, close),
    );
  }

  /** Near where it was asked for, kept inside the window. */
  private place(): void {
    if (!this.at) return;
    const r = this.el.getBoundingClientRect();
    const left = Math.max(4, Math.min(this.at.x, window.innerWidth - r.width - 4));
    const top = Math.max(4, Math.min(this.at.y + 12, window.innerHeight - r.height - 4));
    Object.assign(this.el.style, { left: `${left}px`, top: `${top}px` });
  }
}
