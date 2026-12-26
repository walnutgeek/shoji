// The setup screen (ticket 36): the packaged app setting up this machine with its own `shoji
// install-local`. It opens by itself at start when ~/.local/bin/shoji is missing (first run), an
// older release (upgrade), or the same build with install-local's dry run still having changes to
// make (unfinished: a run that failed after copying the binary): a modal like the settings, listing each change install-local's dry run
// would make (what is written where, and its notes), with Set up, Skip hooks and Not now. Set up
// shows each step's outcome, errors too. Not now (or Escape) closes it. On a first run the local
// box then shows it isn't set up, with Set up… (sidebar.ts), and isn't reached; on an upgrade it
// keeps working with the shoji it has. A note at the top of the sidebar says what is left, with a
// button that opens it again (on a first run, only when no box says it already). A newer release
// installed than the app's own shows no screen, only a hint there to update the app. Run from a
// checkout, the app has no shoji of its own and none of this shows.
import type { SetupApi, SetupNeed, SetupOutcome, SetupReport } from "../shared/api";
import { needsScreen, STEP_NAMES, stepVerb } from "../setup/setup";
import { onEscape } from "./overlay";
import { popup } from "./popups";
import { el } from "./sidebar";

export interface SetupScreenHooks {
  /** It opened: the keyboard comes to this page. */
  opened(): void;
  /** It closed: the keyboard goes back to the tiles. */
  closed(): void;
  /** A first-run setup on a client with no boxes finished: open this box's new space form. */
  openForm(box: string): void;
  /** Whether a box in the sidebar says it isn't set up (with its own Set up…): the first run's note at the top is left out then. */
  boxSaysIt(): boolean;
  report(e: Error): void;
}

const SKIP_HOOKS_NOTE = "Skip hooks leaves claude's and pi's settings as they are; the agents' status dots won't work then.";

export class SetupScreen {
  readonly el: HTMLElement;
  readonly notice: HTMLElement;
  private need: SetupNeed = { kind: "none" };
  /** Shown by Set up again while this machine needed nothing: its own heading and words. */
  private again = false;
  private shown = false;
  private running = false;
  /** The hint that the app is older, dismissed for this run. */
  private hintDismissed = false;
  /** After a successful first run: the box whose new space form opens when this closes. */
  private formAfter: string | null = null;
  /** Each show; a plan that comes back after the screen closed (or opened again) is dropped. */
  private showing = 0;

  /** `sidebar`: the notice goes at its top. */
  constructor(
    private readonly api: SetupApi,
    sidebar: HTMLElement,
    private readonly hooks: SetupScreenHooks,
  ) {
    this.el = el("div", { class: "setup", "data-testid": "setup", role: "dialog", "aria-label": "Set up Shoji" });
    this.el.hidden = true;
    document.body.append(this.el);
    this.notice = el("div", { class: "setup-notice", "data-testid": "setup-notice", role: "status" });
    this.notice.hidden = true;
    sidebar.prepend(this.notice);
    onEscape(() => this.close(), { when: () => this.shown && !this.running });
    api.onNeed((need) => this.take(need));
  }

  get open(): boolean {
    return this.shown;
  }

  /** At start: what this machine needs; the screen opens by itself when it needs setting up. */
  async start(): Promise<void> {
    let need: SetupNeed;
    try {
      need = await this.api.need();
    } catch (e) {
      return this.hooks.report(e as Error);
    }
    this.take(need);
    if (needsScreen(need)) this.show();
  }

  /** The sidebar's boxes changed: the note at its top again. */
  refresh(): void {
    this.renderNotice();
  }

  private take(need: SetupNeed): void {
    this.need = need;
    this.renderNotice();
  }

  /**
   * Opens it on install-local's dry run, read anew. `again` (Set up again, in the settings): even
   * when this machine needs nothing, as this app's install-local over what is there.
   */
  show(again = false): void {
    if (this.shown || (!again && !needsScreen(this.need))) return;
    this.again = !needsScreen(this.need);
    this.shown = true;
    this.formAfter = null;
    const n = ++this.showing;
    this.hooks.opened();
    this.el.replaceChildren(this.heading(), el("p", { "data-testid": "setup-progress" }, "Looking at what is there…"));
    this.el.hidden = false;
    popup(this.el, true);
    this.renderNotice();
    void this.api.plan().then(
      (plan) => {
        if (this.showing === n && this.shown) this.drawPlan(plan);
      },
      (e: Error) => {
        if (this.showing === n && this.shown) this.drawPlan({ report: null, error: e.message });
      },
    );
  }

  close(): void {
    if (!this.shown || this.running) return;
    this.shown = false;
    this.again = false;
    this.showing++;
    this.el.hidden = true;
    this.el.replaceChildren();
    popup(this.el, false);
    this.renderNotice();
    this.hooks.closed();
    const box = this.formAfter;
    this.formAfter = null;
    if (box) this.hooks.openForm(box);
  }

  private heading(): HTMLElement {
    const k = this.need.kind;
    if (this.again) return el("h2", {}, "Set up Shoji on this machine again");
    return el("h2", {}, k === "upgrade" ? "Update Shoji on this machine" : k === "unfinished" ? "Finish setting up Shoji on this machine" : "Set up Shoji on this machine");
  }

  private intro(): string {
    const n = this.need;
    if (this.again) return "Setting up again runs this app's own shoji install-local over what is on this machine, replacing ~/.local/bin/shoji if it is another build. It makes these changes:";
    if (n.kind === "upgrade") return `This app is Shoji ${n.bundled}; this machine has ${n.installed ? `shoji ${n.installed}` : "a shoji that gives no build id"}. Updating makes these changes:`;
    if (n.kind === "unfinished") return `Setting up shoji ${n.bundled} on this machine didn't finish: the binary is in place, but not everything else. Finishing makes these changes:`;
    return "The local box runs shoji and hc on this machine, and neither is set up yet. Setting up makes these changes:";
  }

  /** What Not now leaves, for this kind. */
  private notNow(): string {
    const k = this.need.kind;
    if (this.again) return "Not now leaves this machine as it is. Esc: not now.";
    if (k === "upgrade") return "Not now keeps the local box on the shoji it has; the note in the sidebar opens this again. Esc: not now.";
    if (k === "unfinished") return "Not now leaves this machine as it is; the note in the sidebar opens this again. Esc: not now.";
    return "Not now leaves the local box unavailable until you set up: Set up… in the sidebar opens this again. Esc: not now.";
  }

  private drawPlan(plan: SetupOutcome): void {
    const run = button("Set up", "setup-run", () => void this.run(false));
    run.classList.add("primary");
    const skip = button("Skip hooks", "setup-skip-hooks", () => void this.run(true));
    skip.title = SKIP_HOOKS_NOTE;
    const later = button("Not now", "setup-not-now", () => this.close());
    this.el.replaceChildren(
      this.heading(),
      el("p", {}, this.intro()),
      ...reportParts(plan, true),
      el("div", { class: "actions" }, run, skip, later),
      el("p", { class: "aside" }, SKIP_HOOKS_NOTE),
      el("p", { class: "aside" }, this.notNow()),
    );
    run.focus();
  }

  private async run(skipHooks: boolean): Promise<void> {
    if (this.running) return;
    this.running = true;
    for (const b of this.el.querySelectorAll("button")) b.disabled = true;
    this.el.querySelector(".actions")!.after(el("p", { "data-testid": "setup-progress" }, skipHooks ? "Setting up, without the hooks…" : "Setting up…"));
    let out: Awaited<ReturnType<SetupApi["run"]>>;
    try {
      out = await this.api.run(skipHooks);
    } catch (e) {
      out = { report: null, error: (e as Error).message, need: this.need, openForm: null };
    }
    this.running = false;
    this.take(out.need);
    if (!this.shown) return;
    const ok = out.report?.ok === true;
    this.formAfter = ok ? out.openForm : null;
    const parts: HTMLElement[] = [el("h2", {}, ok ? "Shoji is set up" : "Setup didn't finish"), ...reportParts(out, false)];
    if (ok && skipHooks) parts.push(el("p", { class: "aside", "data-testid": "setup-hooks-skipped" }, "Hooks skipped: the agents' status dots won't work. To add them later, run shoji install-local in a terminal."));
    if (ok) {
      const done = button(this.formAfter ? "Done: new space" : "Done", "setup-done", () => this.close());
      done.classList.add("primary");
      parts.push(el("div", { class: "actions" }, done));
      this.el.replaceChildren(...parts);
      done.focus();
    } else {
      const again = button("Try again", "setup-retry", () => {
        const wasAgain = this.again;
        this.close();
        this.show(wasAgain);
      });
      parts.push(el("div", { class: "actions" }, again, button("Close", "setup-close", () => this.close())));
      this.el.replaceChildren(...parts);
      again.focus();
    }
  }

  private renderNotice(): void {
    const n = this.need;
    if (n.kind === "app-older" && !this.hintDismissed) {
      const x = button("×", "setup-hint-dismiss", () => {
        this.hintDismissed = true;
        this.renderNotice();
      });
      x.classList.add("dismiss");
      x.title = "Dismiss";
      this.notice.dataset.kind = "app-older";
      this.notice.replaceChildren(el("span", {}, `This app (Shoji ${n.bundled}) is older than the shoji installed here (${n.installed}): update the app.`), x);
      this.notice.hidden = false;
      return;
    }
    if (needsScreen(n) && !this.shown && !(n.kind === "first-run" && this.hooks.boxSaysIt())) {
      this.notice.dataset.kind = n.kind;
      const text =
        n.kind === "upgrade"
          ? `Shoji ${n.bundled} is ready to update this machine${n.installed ? ` (it has ${n.installed})` : ""}.`
          : n.kind === "unfinished"
            ? "Setting up Shoji on this machine didn't finish."
            : "Shoji isn't set up on this machine, so the local box can't start.";
      this.notice.replaceChildren(el("span", {}, text), button(n.kind === "upgrade" ? "Update…" : n.kind === "unfinished" ? "Finish…" : "Set up…", "setup-reopen", () => this.show()));
      this.notice.hidden = false;
      return;
    }
    this.notice.hidden = true;
    this.notice.replaceChildren();
  }
}

function button(text: string, testid: string, onclick: () => void): HTMLButtonElement {
  const b = el("button", { type: "button", "data-testid": testid }, text) as HTMLButtonElement;
  b.onclick = onclick;
  return b;
}

/** A report's steps (one line each: what, where), its notes, and an error without a report. */
function reportParts(out: SetupOutcome, dryRun: boolean): HTMLElement[] {
  const parts: HTMLElement[] = [];
  if (out.error) parts.push(el("p", { class: "error", "data-testid": "setup-error" }, out.error));
  const r: SetupReport | null = out.report;
  if (!r) return parts;
  parts.push(
    el(
      "ul",
      { class: "steps", "data-testid": "setup-steps" },
      ...r.steps.map((s) =>
        el(
          "li",
          { "data-testid": "setup-step", "data-step": s.id, "data-action": s.action, "data-failed": String(!!s.error), title: s.path },
          el("span", { class: "verb" }, stepVerb(s, dryRun)),
          el("span", { class: "name" }, STEP_NAMES[s.id] ?? s.id),
          el("span", { class: "detail" }, s.detail),
          ...(s.error ? [el("span", { class: "step-error", "data-testid": "setup-step-error" }, s.error)] : []),
        ),
      ),
    ),
  );
  if (r.notes.length) parts.push(el("ul", { class: "notes" }, ...r.notes.map((n) => el("li", { "data-testid": "setup-note" }, n))));
  if (dryRun && !r.changed && r.ok) parts.push(el("p", { class: "aside" }, `Nothing to change: shoji ${r.build} is already set up here.`));
  return parts;
}
