// The settings dialog (ticket 18): this client's own settings (`settings/settings.ts`), the floors
// for now, from the gear in the sidebar footer or Ctrl+, (Cmd+, on macOS). A small modal over the
// tiles: each field is a number field (`number-field.ts`) that sets its setting as you type, so
// there is no Save; Escape or a click outside closes it. Which fields, in what words, is
// `settings/form.ts`. It opens and closes through `popup` (popups.ts), so a viewer tile under it
// shows its snapshot.
import type { SettingsApi } from "../shared/api";
import { SETTING_FIELDS, settingField } from "../settings/form";
import { settingProblem, type SettingKey, type Settings } from "../settings/settings";
import { NumberField } from "./number-field";
import { onEscape } from "./overlay";
import { popup } from "./popups";
import { el } from "./sidebar";

export interface SettingsDialogHooks {
  /** It opened: the keyboard comes to this page (from a viewer's view). */
  opened(): void;
  /** It closed: the keyboard goes back to the tiles. */
  closed(): void;
  /** The settings couldn't be read, so it didn't open. */
  report(e: Error): void;
}

export class SettingsDialog {
  readonly el: HTMLElement;
  /** While open: its fields, by setting. */
  private fields: Map<SettingKey, NumberField> | null = null;
  /** Asked to open, and the settings not read yet: a close meanwhile cancels it. */
  private opening = false;

  /** `gear`: the sidebar footer's button, which opens it (or closes it, when open). */
  constructor(
    private readonly api: Pick<SettingsApi, "get" | "set" | "reset" | "onChange">,
    gear: HTMLElement,
    private readonly hooks: SettingsDialogHooks,
  ) {
    this.el = el("div", { class: "settings", "data-testid": "settings", role: "dialog", "aria-label": "Settings" });
    this.el.hidden = true;
    document.body.append(this.el);
    gear.onclick = () => this.toggle();
    onEscape(() => this.close(), { when: () => this.open });
    window.addEventListener(
      "pointerdown",
      (e) => {
        const t = e.target as Node | null;
        if (!this.open || this.el.contains(t) || gear.contains(t)) return;
        this.close();
      },
      true,
    );
    // A change from anywhere (this dialog, another window) shows in the fields; what you are typing stays.
    api.onChange((s) => this.take(s));
  }

  get open(): boolean {
    return this.fields !== null || this.opening;
  }

  toggle(): void {
    if (this.open) this.close();
    else this.show();
  }

  /** Opens it on the settings now, the keyboard in its first field. */
  show(): void {
    if (this.open) return;
    this.opening = true;
    this.hooks.opened();
    void this.api.get().then(
      (s) => {
        if (!this.opening) return;
        this.opening = false;
        this.draw(s);
        this.el.hidden = false;
        popup(this.el, true);
        this.fields?.values().next().value?.focus();
      },
      (e: Error) => {
        // Nothing to show: it stays shut, the keyboard goes back, and the error shows in the bar.
        if (!this.opening) return;
        this.close();
        this.hooks.report(e);
      },
    );
  }

  close(): void {
    if (!this.open) return;
    const wasShown = this.fields !== null;
    this.opening = false;
    this.fields = null;
    if (wasShown) {
      this.el.hidden = true;
      this.el.replaceChildren();
      popup(this.el, false);
    }
    this.hooks.closed();
  }

  private take(s: Settings): void {
    for (const [key, field] of this.fields ?? []) {
      const f = settingField(s, key);
      field.update(f.value, f.reset);
    }
  }

  private draw(s: Settings): void {
    this.fields = new Map();
    const rows = SETTING_FIELDS.map(({ key, label }) => {
      const f = settingField(s, key);
      const field = new NumberField({
        label,
        unit: f.unit,
        value: f.value,
        reset: f.reset,
        validate: (v) => settingProblem(key, v),
        commit: (v) => this.api.set(key, v!),
        onReset: () => void this.api.reset(key),
        resetTitle: "Back to the default",
        testid: `setting-${key}`,
      });
      this.fields!.set(key, field);
      return el("label", { class: "row" }, el("span", { class: "name" }, label), field.el);
    });
    this.el.replaceChildren(el("h2", {}, "Settings"), ...rows, el("p", {}, "For this client only. Changes apply as you type; Esc closes."));
  }
}
