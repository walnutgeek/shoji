// The update notice in the sidebar footer (ticket 37): a quiet "vX.Y.Z available" above "+ box".
// A click shows the upgrade step for how this copy was installed: a command with a copy button
// (brew, the curl install), or a button that opens the link in the browser (the .deb, the release
// page). The × hides it until a newer version. The main process decides all of it
// (`main/update-check.ts`); this only shows what it says.
import type { ClipboardApi, UpdateApi, UpdateNotice } from "../shared/api";

export class UpdateNoticeUi {
  private notice: UpdateNotice | null = null;
  private readonly open: HTMLButtonElement;
  private readonly step: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly api: UpdateApi,
    private readonly clipboard: ClipboardApi,
  ) {
    root.innerHTML = `<div class="line"><button type="button" class="link" data-testid="update-open" aria-expanded="false"></button><button type="button" class="dismiss" data-testid="update-dismiss" title="Dismiss until a newer version" aria-label="Dismiss">×</button></div><div class="step" data-testid="update-step" hidden></div>`;
    this.open = root.querySelector<HTMLButtonElement>("[data-testid=update-open]")!;
    this.step = root.querySelector<HTMLElement>("[data-testid=update-step]")!;
    this.open.onclick = () => this.toggle();
    root.querySelector<HTMLButtonElement>("[data-testid=update-dismiss]")!.onclick = () => {
      if (this.notice) api.dismiss(this.notice.version);
      this.show(null);
    };
    api.onNotice((n) => this.show(n));
    api.get().then(
      (n) => this.show(n),
      () => this.show(null),
    );
  }

  private show(n: UpdateNotice | null): void {
    const same = n && this.notice && n.version === this.notice.version;
    this.notice = n;
    this.root.hidden = n === null;
    if (!n) return;
    this.open.textContent = `v${n.version} available`;
    this.root.dataset.method = n.method;
    if (!same) this.fold(true);
    this.fillStep(n);
  }

  private toggle(): void {
    this.fold(!this.step.hidden);
  }

  private fold(folded: boolean): void {
    this.step.hidden = folded;
    this.open.setAttribute("aria-expanded", String(!folded));
  }

  private fillStep(n: UpdateNotice): void {
    this.step.replaceChildren();
    const s = n.step;
    if (s.kind === "command") {
      const code = document.createElement("code");
      code.dataset.testid = "update-command";
      code.textContent = s.command;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.dataset.testid = "update-copy";
      copy.textContent = "Copy";
      copy.onclick = () => {
        this.clipboard.write(s.command);
        copy.textContent = "Copied";
        setTimeout(() => (copy.textContent = "Copy"), 1500);
      };
      this.step.append(code, copy);
    } else {
      const link = document.createElement("button");
      link.type = "button";
      link.className = "link";
      link.dataset.testid = "update-link";
      link.dataset.url = s.url;
      link.title = s.url;
      link.textContent = `${s.label} ↗`;
      link.onclick = () => this.api.open();
      this.step.append(link);
    }
  }
}
