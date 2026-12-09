// The checkbox field (ticket 20): on or off (copy on select), a ↺ reset shown only when the value
// isn't the default, and an inline error, next to the number and text fields. A click commits at
// once; a commit that is refused shows why and puts the box back as it was.
import type { FieldOptions } from "./input-field";
import { el, remoteMessage } from "./sidebar";

/** One checkbox field: append `el` where it goes, and call `update` when its value changes. */
export class CheckboxField {
  readonly el: HTMLElement;
  private readonly box: HTMLInputElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly error: HTMLElement;
  private value: boolean;

  constructor(opts: FieldOptions<boolean>) {
    this.value = opts.value;
    this.box = el("input", { type: "checkbox", "aria-label": opts.label, "data-testid": "field-input" }) as HTMLInputElement;
    this.resetButton = el("button", { type: "button", class: "reset", "data-testid": "field-reset", title: opts.resetTitle ?? "Reset", "aria-label": `Reset ${opts.label}` }, "↺") as HTMLButtonElement;
    this.error = el("div", { class: "field-error", "data-testid": "field-error", "aria-live": "polite" });
    this.el = el("div", { class: "input-field checkbox-field", ...(opts.testid ? { "data-testid": opts.testid } : {}) }, this.box, this.resetButton, this.error);
    this.box.checked = opts.value;
    this.resetButton.hidden = !opts.reset;
    this.showProblem(null);

    this.box.addEventListener("change", () => {
      const next = this.box.checked;
      this.showProblem(null);
      Promise.resolve()
        .then(() => opts.commit(next))
        .catch((e: Error) => {
          this.box.checked = this.value;
          this.showProblem(remoteMessage(e));
        });
    });
    this.resetButton.onclick = () => {
      this.showProblem(null);
      opts.onReset();
    };
  }

  /** The value now and whether the ↺ shows, after a commit or a change from elsewhere. */
  update(value: boolean, reset: boolean): void {
    this.value = value;
    this.box.checked = value;
    this.resetButton.hidden = !reset;
  }

  /** Puts the keyboard on the box. */
  focus(): void {
    this.box.focus();
  }

  private showProblem(problem: string | null): void {
    this.error.textContent = problem ?? "";
    this.error.hidden = problem === null;
  }
}
