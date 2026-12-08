// The column inspector (predictable layout, ticket 06): a popover from a column's info button (the
// last of its column controls) or a right-click on its spine, near the pointer. Escape or a click
// outside closes it; it is drawn again on every layout (`refresh`, from main.ts's `apply`), so it
// stays live while open. What it says is `layout/inspect.ts`; this only draws it. It opens and
// closes through `popup` (popups.ts), so a viewer tile under it shows its snapshot.
//
// The minimum and maximum are number fields (`number-field.ts`, ticket 19): what you type is set in
// the shared doc as you type (`layout/width-limits.ts` has the rules), and each has a reset that
// clears just that limit. The fields are built once per column shown and only updated after, never
// drawn again, so a layout while you type (yours, or another client's) leaves what you typed alone.
import type { Inspection } from "../layout/inspect";
import type { LimitKind } from "../layout/width-limits";
import { NumberField } from "./number-field";
import { onEscape } from "./overlay";
import { popup } from "./popups";
import { el } from "./sidebar";

export interface InspectorDeps {
  /** What to show for a column of the shown space; null once it is gone (the popover closes). */
  model: (column: string) => Inspection | null;
  /** The reset-widths button: clear the column's width limits in the doc. */
  reset: (column: string) => void;
  /** What is wrong with `value` (null: none) as the column's limit; null when it may be set. */
  limitProblem: (column: string, which: LimitKind, value: number | null) => string | null;
  /** Sets the column's limit (null: clears it) in the doc, for every client. */
  setLimit: (column: string, which: LimitKind, value: number | null) => void;
  /** A field took the keyboard (from a viewer's page, say). */
  typing: () => void;
  /** It closed with the keyboard in a field: the keyboard goes back to the focused tile. */
  doneTyping: () => void;
}

/** What is built once per column shown: the parts a layout updates in place. */
interface Drawn {
  column: string;
  /** The column's own lines, by field. */
  lines: Map<string, HTMLElement>;
  limits: Record<LimitKind, { field: NumberField; source: HTMLElement }>;
  tiles: HTMLElement;
  /** The unit its fields were built in: a column that changes kind is built again. */
  unit: string;
}

/** The column inspector popover: one per window, opened on a column and drawn again on every layout. */
export class Inspector {
  readonly el: HTMLElement;
  /** The column shown, and where the popover was asked for. */
  private at: { column: string; x: number; y: number } | null = null;
  /** What is drawn now (the inspection as JSON): only a change draws it again. */
  private drawn = "";
  /** The column's parts, built when it was first drawn. */
  private parts: Drawn | null = null;

  constructor(private deps: InspectorDeps) {
    this.el = el("div", { class: "inspector", "data-testid": "inspector", role: "dialog" });
    this.el.hidden = true;
    // Its buttons never take the keyboard from the focused tile.
    this.el.addEventListener("mousedown", (e) => {
      if ((e.target as Element).closest("button")) e.preventDefault();
    });
    document.body.append(this.el);
    this.el.addEventListener("focusin", () => this.deps.typing());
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
    const typing = this.el.contains(document.activeElement);
    this.at = null;
    this.drawn = "";
    this.parts = null;
    this.el.hidden = true;
    this.el.replaceChildren();
    popup(this.el, false);
    if (typing) this.deps.doneTyping();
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
    if (this.parts?.column !== m.id || this.parts.unit !== m.unit) this.parts = this.build(m);
    const p = this.parts;
    const lines: [string, string][] = [
      ["position", m.position],
      ["state", m.state],
      ["pinned", m.pinned],
      ["width", m.width],
      ["folds", m.folds],
    ];
    for (const [field, v] of lines) p.lines.get(field)!.textContent = v;
    for (const which of ["min", "max"] as const) {
      const l = m[which];
      p.limits[which].field.update(l.amount, l.set);
      p.limits[which].source.textContent = l.source === "none" ? "" : `(${l.source})`;
    }
    p.tiles.replaceChildren(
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
    );
  }

  /** The column's parts, empty: `draw` fills them in. */
  private build(m: Inspection): Drawn {
    const column = m.id;
    const lines = new Map<string, HTMLElement>();
    const line = (field: string) => {
      const dd = el("dd", { "data-field": field });
      lines.set(field, dd);
      return dd;
    };
    const limit = (which: LimitKind, label: string) => {
      const l = m[which];
      const field = new NumberField({
        label: `${label} width`,
        unit: m.unit,
        value: l.amount,
        reset: l.set,
        emptyIsNone: which === "max",
        validate: (v) => this.deps.limitProblem(column, which, v),
        commit: (v) => this.deps.setLimit(column, which, v),
        onReset: () => this.deps.setLimit(column, which, null),
        resetTitle: `Clear this column's ${label}, for every client`,
        testid: `limit-${which}`,
      });
      const source = el("span", { class: "source", "data-testid": "limit-source" });
      return { field, source, dd: el("dd", { "data-field": which, class: "limit" }, field.el, source) };
    };
    const min = limit("min", "minimum");
    const max = limit("max", "maximum");
    const tiles = el("div", {});
    const reset = el("button", { "data-testid": "inspector-reset", title: "Clear this column's minimum and maximum, for every client" }, "Reset widths");
    reset.onclick = () => this.deps.reset(column);
    const close = el("button", { "data-testid": "inspector-close" }, "Close");
    close.onclick = () => this.close();
    this.el.dataset.columnId = column;
    this.el.replaceChildren(
      el("h3", {}, `Column ${column}`),
      el(
        "dl",
        {},
        ...([
          ["position", "position"],
          ["state", "state"],
          ["pinned", "pinned"],
          ["width", "width now"],
        ] as const).flatMap(([field, k]) => [el("dt", {}, k), line(field)]),
        el("dt", {}, "minimum"),
        min.dd,
        el("dt", {}, "maximum"),
        max.dd,
        el("dt", {}, "if the window shrinks"),
        line("folds"),
      ),
      tiles,
      el("div", { class: "actions" }, reset, close),
    );
    return { column, lines, limits: { min, max }, tiles, unit: m.unit };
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

/** Lines of a definition list: each its field, what it is called, and its text. */
function dl(pairs: [string, string, string][]): HTMLElement {
  return el("dl", {}, ...pairs.flatMap(([field, k, v]) => [el("dt", {}, k), el("dd", { "data-field": field }, v)]));
}
