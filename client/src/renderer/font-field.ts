// The font field (ticket 22): the text field (`text-field.ts`) with this machine's monospace fonts
// to pick from, in a small dropdown under the box, each shown in its own font. The ▾, a click in
// the box or ArrowDown opens it; typing narrows it to the names holding what is typed
// (`filterFonts`); ArrowUp/ArrowDown and Enter, or a click, pick one, which sets it at once. Any
// other name can still be typed, as in a text field. When the saved font isn't installed (and
// isn't the bundled one), a note under the field says so; the value stays as written, and the
// terminals use the fallback. Escape closes the whole dialog, list and all.
import { BUNDLED_FONT, filterFonts, FONT_MISSING, fontMissing, orderFonts } from "../settings/font-list";
import { cssFontFamily } from "../settings/terminal-font";
import { el } from "./sidebar";
import { TextField, type TextFieldOptions } from "./text-field";

export interface FontFieldOptions extends TextFieldOptions {
  /** The fonts to offer, in order (asked when the field is made; `local-fonts.ts`). */
  listFonts(): Promise<string[]>;
  /** Whether a name draws a face of its own here, for a saved font the list leaves out. */
  renders(name: string): boolean;
}

let lists = 0;

/** One font field: append `el` where it goes, and call `update` when its value changes. */
export class FontField extends TextField {
  private readonly list: HTMLElement;
  private readonly note: HTMLElement;
  /** The fonts to offer, once known (the list's aria-busy goes false); until then, the bundled one alone. */
  private listed: string[] | null = null;
  /** What the open list shows now (empty while shut). */
  private shown: string[] = [];
  /** What the open list was narrowed to. */
  private typedFilter = "";
  /** The highlighted entry in `shown`, or -1. */
  private active = -1;
  private readonly listId = `font-list-${++lists}`;

  constructor(private readonly fontOpts: FontFieldOptions) {
    super(fontOpts);
    this.el.classList.add("font-field");
    const toggle = el("button", { type: "button", class: "font-open", "data-testid": "font-open", tabindex: "-1", title: "Installed fonts", "aria-label": `Pick ${fontOpts.label}` }, "▾");
    this.list = el("ul", { class: "font-list", id: this.listId, role: "listbox", "data-testid": "font-list", "aria-label": "Installed monospace fonts", "aria-busy": "true" });
    this.list.hidden = true;
    this.note = el("div", { class: "field-note", "data-testid": "font-note", "aria-live": "polite" });
    this.note.hidden = true;
    const box = el("span", { class: "font-box" });
    this.input.replaceWith(box);
    box.append(this.input, toggle, this.list);
    this.el.append(this.note);
    Object.entries({ role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": this.listId }).forEach(([k, v]) => this.input.setAttribute(k, v));

    this.input.addEventListener("input", () => this.openList(this.input.value));
    this.input.addEventListener("click", () => {
      if (this.list.hidden) this.openList("");
    });
    this.input.addEventListener("blur", () => this.closeList());
    toggle.addEventListener("mousedown", (e) => e.preventDefault());
    toggle.addEventListener("click", (e) => {
      e.preventDefault();
      if (this.list.hidden) this.openList("");
      else this.closeList();
      this.input.focus();
    });
    // Before the field's own Enter (which commits what is typed): an Enter on a highlighted entry picks it instead.
    box.addEventListener("keydown", (e) => this.key(e), true);

    void fontOpts.listFonts().then((fonts) => {
      this.listed = fonts;
      this.list.setAttribute("aria-busy", "false");
      this.showNote();
      if (!this.list.hidden) this.openList(this.typedFilter);
    });
  }

  override update(value: string, reset: boolean): void {
    super.update(value, reset);
    this.showNote();
  }

  private key(e: KeyboardEvent): void {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (this.list.hidden) return this.openList("");
      if (this.shown.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      this.highlight((this.active + step + this.shown.length) % this.shown.length);
    } else if (e.key === "Enter" && !this.list.hidden) {
      const name = this.shown[this.active];
      this.closeList();
      if (name === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      this.type(name);
    } else if (e.key === "Tab") {
      this.closeList();
    }
  }

  /** Opens the list (or redraws it, open) on the fonts holding `typed`; it shuts when none do. */
  private openList(typed: string): void {
    this.typedFilter = typed;
    this.shown = filterFonts(this.listed ?? orderFonts([]), typed);
    this.active = -1;
    this.list.replaceChildren(
      ...this.shown.map((name, i) => {
        const li = el(
          "li",
          { id: `${this.listId}-${i}`, role: "option", "aria-selected": "false", "data-testid": "font-option", "data-font": name, style: `font-family:${cssFontFamily(name)}`, ...(name === this.value ? { class: "current" } : {}) },
          name,
          ...(name === BUNDLED_FONT ? [el("span", { class: "tag" }, "bundled")] : []),
        );
        // Keeps the keyboard in the box; preventing the click stops the row's label sending it on to the box.
        li.addEventListener("mousedown", (e) => e.preventDefault());
        li.addEventListener("click", (e) => {
          e.preventDefault();
          this.closeList();
          this.type(name);
        });
        return li;
      }),
    );
    const open = this.shown.length > 0;
    this.list.hidden = !open;
    this.input.setAttribute("aria-expanded", String(open));
    this.input.removeAttribute("aria-activedescendant");
  }

  private closeList(): void {
    this.list.hidden = true;
    this.shown = [];
    this.active = -1;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
  }

  private highlight(i: number): void {
    this.active = i;
    [...this.list.children].forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
    const li = this.list.children[i] as HTMLElement | undefined;
    if (!li) return;
    this.input.setAttribute("aria-activedescendant", li.id);
    li.scrollIntoView({ block: "nearest" });
  }

  /** The note under the field: shown once the fonts are known, when the saved font isn't here. */
  private showNote(): void {
    const missing = this.listed !== null && fontMissing(this.value, this.listed, this.fontOpts.renders(this.value));
    this.note.textContent = missing ? FONT_MISSING : "";
    this.note.hidden = !missing;
  }
}
