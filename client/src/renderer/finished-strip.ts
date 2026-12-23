// Draws a terminal tile's finished strip (what it says and offers is `space/finished.ts`), under
// its terminal, which gives it the room, so the last screen stays readable. It never takes the
// keyboard: not when it appears, and not when a button is clicked.
import type { FinishedAction, FinishedStrip } from "../space/finished";
import { el } from "./sidebar";

export class FinishedStripUi {
  readonly root = el("div", { class: "finished-strip", "data-testid": "finished-strip", "aria-live": "polite" });
  /** This client is starting the tile again. */
  starting = false;
  /** Why the last start failed; the old screen is still there. Not shown once it can't be started at all (the strip's note says why). */
  error: string | null = null;
  private drawn = "";

  /** `act`: what a click asks for; beside the buttons, only the tile's focus. */
  constructor(private readonly act: (what: FinishedAction["do"] | "focus") => void) {
    this.root.hidden = true;
    // As the header's buttons: a press isn't a click on the tile, and leaves the keyboard where it is.
    this.root.onmousedown = (e) => e.preventDefault();
    this.root.onpointerdown = (e) => e.stopPropagation();
    this.root.onclick = () => this.act("focus");
  }

  render(strip: FinishedStrip | null): void {
    const sig = JSON.stringify([strip, this.starting, this.error]);
    // Drawn only when it changes, so a click on a button is never lost to a redraw.
    if (sig === this.drawn) return;
    this.drawn = sig;
    this.root.hidden = strip === null;
    if (!strip) return;
    const button = (a: FinishedAction) => {
      const b = el("button", { type: "button", tabindex: "-1", "data-testid": `finished-${a.do}` }, a.label, el("kbd", {}, `Ctrl+B ${a.key}`));
      b.onclick = (e) => {
        e.stopPropagation();
        this.act(a.do);
      };
      return b;
    };
    this.root.replaceChildren(
      el("span", { class: "text", "data-testid": "finished-text" }, [strip.text, strip.note].filter(Boolean).join(" · ")),
      ...(this.starting ? [el("span", { class: "starting" }, "Starting…")] : [el("span", { class: "actions" }, ...strip.actions.map(button))]),
      ...(this.error && !this.starting && !strip.note ? [el("span", { class: "why", "data-testid": "finished-error" }, `Could not start: ${this.error}`)] : []),
    );
  }
}
