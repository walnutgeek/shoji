// The number field (ticket 18): a whole number, its unit, a ↺ reset shown only when there is
// something to reset, and an inline error. Built once for the settings dialog (the floors) and the
// column inspector (a column's width limits, ticket 19). What its text means is
// `forms/number-field.ts`; this draws it and wires it.
//
// Every change is live: what you type is checked (`validate`) a moment after you stop, or at once
// on Enter or on leaving the field, and committed (`commit`) when it passes. One that doesn't shows
// its problem beside the field and commits nothing, so the last good value stays. The value coming
// back (`update`, after a commit or from elsewhere) never overwrites what you are typing.
import { checkText, shownText } from "../forms/number-field";
import { el, remoteMessage } from "./sidebar";

/** How long after the last keystroke the text is checked and committed. */
const SETTLE_MS = 300;

export interface NumberFieldOptions {
  /** What the field is called (its accessible name; the caller draws any visible label). */
  label: string;
  /** What the number counts, shown after it ("columns", "px"). */
  unit: string;
  /** The value now; null for none (shown empty). */
  value: number | null;
  /** Whether the ↺ reset shows (the settings: the value isn't the default; a limit: it is set). */
  reset: boolean;
  /** Whether empty text means none (a column's max); otherwise it is no number. */
  emptyIsNone?: boolean;
  /** What is wrong with a value (null for none) in a few words; null when it may be committed. */
  validate(value: number | null): string | null;
  /** Sets the value. A rejection shows its message as the problem. */
  commit(value: number | null): void | Promise<unknown>;
  /** The ↺ was clicked. The value it sets comes back through `update`, which then shows it. */
  onReset(): void;
  /** The ↺'s tooltip. */
  resetTitle?: string;
  /** The field's `data-testid` (its input, unit, reset and error have their own, inside it). */
  testid?: string;
}

/** One number field: append `el` where it goes, and call `update` when its value changes. */
export class NumberField {
  readonly el: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly error: HTMLElement;
  private value: number | null;
  /** Whether you typed since the field last showed its value: what you typed stays until you leave it. */
  private edited = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: NumberFieldOptions) {
    this.value = opts.value;
    this.input = el("input", { type: "text", inputmode: "numeric", spellcheck: "false", autocomplete: "off", "aria-label": opts.label, "data-testid": "field-input" }) as HTMLInputElement;
    this.resetButton = el("button", { type: "button", class: "reset", "data-testid": "field-reset", title: opts.resetTitle ?? "Reset", "aria-label": `Reset ${opts.label}` }, "↺") as HTMLButtonElement;
    this.error = el("div", { class: "field-error", "data-testid": "field-error", "aria-live": "polite" });
    this.el = el("div", { class: "number-field", ...(opts.testid ? { "data-testid": opts.testid } : {}) }, this.input, el("span", { class: "unit", "data-testid": "field-unit" }, opts.unit), this.resetButton, this.error);
    this.input.value = shownText("", opts.value, false);
    this.resetButton.hidden = !opts.reset;
    this.showProblem(null);

    this.input.addEventListener("input", () => {
      this.edited = true;
      this.settleLater();
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.settle();
    });
    this.input.addEventListener("blur", () => {
      const r = this.settle();
      // Left with a good value: it shows as the field writes it ("070" becomes "70"). A bad one stays, with its problem.
      if (r.ok) this.show(r.value);
    });
    this.resetButton.onclick = () => {
      this.cancelTimer();
      this.edited = false;
      this.showProblem(null);
      opts.onReset();
    };
  }

  /** The value now and whether the ↺ shows, after a commit or a change from elsewhere. */
  update(value: number | null, reset: boolean): void {
    this.value = value;
    this.resetButton.hidden = !reset;
    if (!this.typing()) this.show(value);
  }

  /** Puts the keyboard in the field, its text selected. */
  focus(): void {
    this.input.focus();
    this.input.select();
  }

  private typing(): boolean {
    return this.edited && document.activeElement === this.input;
  }

  private show(value: number | null): void {
    this.edited = false;
    this.input.value = shownText(this.input.value, value, false);
    this.showProblem(null);
  }

  private settleLater(): void {
    this.cancelTimer();
    this.timer = setTimeout(() => this.settle(), SETTLE_MS);
  }

  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Checks what is typed now and commits it if it passes: the value it stands for, or not ok. */
  private settle(): { ok: true; value: number | null } | { ok: false } {
    this.cancelTimer();
    if (!this.edited) return { ok: true, value: this.value };
    const r = checkText(this.input.value, { emptyIsNone: this.opts.emptyIsNone ?? false, validate: this.opts.validate });
    if ("problem" in r) {
      this.showProblem(r.problem);
      return { ok: false };
    }
    this.showProblem(null);
    if (r.commit !== this.value) {
      Promise.resolve()
        .then(() => this.opts.commit(r.commit))
        .catch((e: Error) => this.showProblem(remoteMessage(e)));
    }
    return { ok: true, value: r.commit };
  }

  private showProblem(problem: string | null): void {
    this.error.textContent = problem ?? "";
    this.error.hidden = problem === null;
    this.input.setAttribute("aria-invalid", String(problem !== null));
  }
}
