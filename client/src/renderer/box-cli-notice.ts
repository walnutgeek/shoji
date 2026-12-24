// An ssh box without shoji, or with another release than this app's (ticket 36): a notice under
// its header in the sidebar, with the one-liner to run there and a copy button, the same from a
// machine with a checkout, and Check again. The main process asks the box over its line each time
// the line comes up (`Box.checkCli`). The app installs nothing over ssh itself.
import type { BoxApi, BoxCli } from "../shared/api";
import { BOX_INSTALL } from "../shared/links";
import { checkoutInstall } from "../setup/setup";
import { el } from "./sidebar";

export class BoxCliNotices {
  private readonly clis = new Map<string, BoxCli | null>();
  /** Boxes whose answer was asked for at least once. */
  private readonly asked = new Set<string>();
  /** What each box's notice was drawn for, so it is drawn again only when that changes. */
  private readonly drawn = new Map<string, { key: string; slot: HTMLElement }>();

  constructor(
    private readonly api: Pick<BoxApi, "cli" | "checkCli" | "onCli">,
    private readonly copy: (text: string) => void,
    /** The box's place for notices in the sidebar, once it has a section there. */
    private readonly slot: (box: string) => HTMLElement | null,
  ) {
    api.onCli((box, cli) => {
      this.clis.set(box, cli);
      this.render([box]);
    });
  }

  /** Draws each box's notice (after the sidebar drew its sections). */
  render(boxes: readonly string[]): void {
    for (const box of boxes) {
      if (!this.asked.has(box)) {
        this.asked.add(box);
        void this.api.cli(box).then((cli) => {
          if (!this.clis.has(box)) this.clis.set(box, cli);
          this.render([box]);
        }, () => {});
      }
      const slot = this.slot(box);
      if (!slot) continue;
      const cli = this.clis.get(box) ?? null;
      const key = JSON.stringify(cli);
      const was = this.drawn.get(box);
      // A box forgotten and added again has a new section, so a new slot.
      if (was && was.key === key && was.slot === slot) continue;
      this.drawn.set(box, { key, slot });
      slot.querySelector("[data-testid=box-cli]")?.remove();
      if (cli && cli.state !== "ok") slot.append(this.notice(cli));
    }
  }

  private notice(cli: BoxCli): HTMLElement {
    const what = cli.state === "missing" ? `${cli.box} has no shoji. Run this there to install it:` : `${cli.box} has shoji ${cli.found}, and this app is ${cli.expected}. Run this there to update it:`;
    const check = el("button", { type: "button", "data-testid": "box-cli-check" }, "Check again") as HTMLButtonElement;
    check.onclick = () => {
      check.disabled = true;
      void this.api.checkCli(cli.box).then(
        (now) => {
          check.disabled = false;
          this.clis.set(cli.box, now);
          this.render([cli.box]);
        },
        () => (check.disabled = false),
      );
    };
    return el(
      "div",
      { class: "box-notice box-cli", "data-testid": "box-cli", "data-state": cli.state, role: "status" },
      el("span", {}, what),
      this.command(BOX_INSTALL, "box-cli-command"),
      el("span", {}, "Or, from a machine with a checkout of Shoji:"),
      this.command(checkoutInstall(cli.box), "box-cli-checkout"),
      check,
    );
  }

  /** A command to run, with its copy button. */
  private command(text: string, testid: string): HTMLElement {
    const copy = el("button", { type: "button", class: "copy", "data-testid": `${testid}-copy`, title: "Copy" }, "Copy") as HTMLButtonElement;
    copy.onclick = () => {
      this.copy(text);
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy"), 1500);
    };
    return el("div", { class: "command" }, el("code", { "data-testid": testid }, text), copy);
  }
}
