// A typed-in field (tickets 18, 20, 22): a text box, a ↺ reset shown only when there is something to
// reset, and an inline error. The number field (`number-field.ts`) and the text field
// (`text-field.ts`) are this with their own idea of what the text means; the font field
// (`font-field.ts`) is the text field with a list to pick from.
//
// Every change is live: what you type is checked (`check`) a moment after you stop, or at once on
// Enter or on leaving the field, and committed (`commit`) when it passes. One that doesn't shows its
// problem beside the field and commits nothing, so the last good value stays. The value coming back
// (`update`, after a commit or from elsewhere) never overwrites what you are typing.
import { el, remoteMessage } from "./sidebar";

/** How long after the last keystroke the text is checked and committed. */
const SETTLE_MS = 300;

/** What the field's text stands for: a value to commit, or why it can't be. */
export type FieldCheck<V> = { commit: V } | { problem: string };

/** What every field is given, whatever it holds. */
export interface FieldOptions<V> {
  /** What the field is called (its accessible name; the caller draws any visible label). */
  label: string;
  /** The value now. */
  value: V;
  /** Whether the ↺ reset shows (a setting: the value isn't the default; a limit: it is set). */
  reset: boolean;
  /** Sets the value. A rejection shows its message as the problem. */
  commit(value: V): void | Promise<unknown>;
  /** The ↺ was clicked. The value it sets comes back through `update`, which then shows it. */
  onReset(): void;
  /** The ↺'s tooltip. */
  resetTitle?: string;
  /** The field's `data-testid` (its input, reset and error have their own, inside it). */
  testid?: string;
}

/** How one kind of typed-in field reads and writes its text, and how it looks. */
export interface InputKind<V> {
  /** What the text stands for. */
  check(text: string): FieldCheck<V>;
  /** How a value is written in the box. */
  format(value: V): string;
  /** The field's own class, beside `input-field` ("number-field", "text-field"). */
  className: string;
  /** More attributes for the box (`inputmode`, `maxlength`). */
  inputAttrs?: Record<string, string>;
  /** Shown after the box, if given ("cols", "px"; "" keeps the space). */
  unit?: string;
}

/** One typed-in field: append `el` where it goes, and call `update` when its value changes. */
export class InputField<V> {
  readonly el: HTMLElement;
  protected readonly input: HTMLInputElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly error: HTMLElement;
  /** The value now (the last committed, or from elsewhere). */
  protected value: V;
  /** Whether you typed since the field last showed its value: what you typed stays until you leave it. */
  private edited = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly opts: FieldOptions<V>,
    private readonly kind: InputKind<V>,
  ) {
    this.value = opts.value;
    this.input = el("input", { type: "text", spellcheck: "false", autocomplete: "off", ...kind.inputAttrs, "aria-label": opts.label, "data-testid": "field-input" }) as HTMLInputElement;
    this.resetButton = el("button", { type: "button", class: "reset", "data-testid": "field-reset", title: opts.resetTitle ?? "Reset", "aria-label": `Reset ${opts.label}` }, "↺") as HTMLButtonElement;
    this.error = el("div", { class: "field-error", "data-testid": "field-error", "aria-live": "polite" });
    const unit = kind.unit === undefined ? [] : [el("span", { class: "unit", "data-testid": "field-unit" }, kind.unit)];
    this.el = el("div", { class: `input-field ${kind.className}`, ...(opts.testid ? { "data-testid": opts.testid } : {}) }, this.input, ...unit, this.resetButton, this.error);
    this.input.value = kind.format(opts.value);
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
  update(value: V, reset: boolean): void {
    this.value = value;
    this.resetButton.hidden = !reset;
    if (!this.typing()) this.show(value);
  }

  /** Puts the keyboard in the field, its text selected. */
  focus(): void {
    this.input.focus();
    this.input.select();
  }

  /** Puts `text` in the box as if typed, and checks and commits it at once (a pick from a list). */
  protected type(text: string): void {
    this.input.value = text;
    this.edited = true;
    this.settle();
  }

  private typing(): boolean {
    return this.edited && document.activeElement === this.input;
  }

  private show(value: V): void {
    this.edited = false;
    this.input.value = this.kind.format(value);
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
  private settle(): { ok: true; value: V } | { ok: false } {
    this.cancelTimer();
    if (!this.edited) return { ok: true, value: this.value };
    const r = this.kind.check(this.input.value);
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
