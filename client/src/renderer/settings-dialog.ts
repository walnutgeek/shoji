// The settings dialog (tickets 18, 20, 22): this client's own settings (`settings/settings.ts`), from
// the gear in the sidebar footer or Ctrl+, (Cmd+, on macOS). A small modal over the tiles, in two
// sections: Layout (the floors) and Terminal (font, size, line height, copy on select). Each field
// sets its setting as you type or click, so there is no Save, and each has its own ↺ back to the
// default; Escape or a click outside closes it. A number is a number field (`number-field.ts`), a
// name a text field (`text-field.ts`), the font a text field with the installed fonts to pick from
// (`font-field.ts`), on/off a checkbox (`checkbox-field.ts`). Which fields go
// where, in what words, is `settings/form.ts`. It opens and closes through `popup` (popups.ts), so
// a viewer tile under it shows its snapshot.
import type { SettingsApi } from "../shared/api";
import { buildsLine } from "../settings/builds";
import { SETTING_SECTIONS, settingField } from "../settings/form";
import { checkSetting, settingProblem, type SettingKey, type Settings } from "../settings/settings";
import { CheckboxField } from "./checkbox-field";
import { FontField } from "./font-field";
import { fontRenders, localFonts } from "./local-fonts";
import { NumberField } from "./number-field";
import { TextField } from "./text-field";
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
  /** Set up again: the setup screen, whatever this machine needs (this dialog has closed). */
  setUpAgain(): void;
}

/** One drawn field, whatever its control: it shows the settings now and can take the keyboard. */
interface Control {
  el: HTMLElement;
  take(s: Settings): void;
  focus(): void;
}

export class SettingsDialog {
  readonly el: HTMLElement;
  /** While open: its fields, by setting. */
  private fields: Map<SettingKey, Control> | null = null;
  /** Asked to open, and the settings not read yet: a close meanwhile cancels it. */
  private opening = false;

  /** `gear`: the sidebar footer's button, which opens it (or closes it, when open). */
  constructor(
    private readonly api: Pick<SettingsApi, "get" | "set" | "reset" | "onChange" | "builds">,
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
        // Nothing to show: it stays shut, the keyboard goes back, and the error shows in the sidebar.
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
    for (const field of this.fields?.values() ?? []) field.take(s);
  }

  private draw(s: Settings): void {
    this.fields = new Map();
    const sections = SETTING_SECTIONS.map(({ title, fields }) =>
      el(
        "section",
        { "data-testid": `settings-section-${title.toLowerCase()}` },
        el("h3", {}, title),
        ...fields.map(({ key, label }) => {
          const field = this.control(s, key, label);
          this.fields!.set(key, field);
          return el("label", { class: "row" }, el("span", { class: "name" }, label), field.el);
        }),
      ),
    );
    // At the bottom, which build this is, filled in when the main process has asked the CLI; and
    // in a packaged app, Set up again: this app's install-local over whatever is installed.
    const line = el("span", { "data-testid": "settings-builds" });
    const builds = el("p", { class: "builds" }, line);
    this.el.replaceChildren(el("h2", {}, "Settings"), ...sections, el("p", {}, "For this client only. Changes apply as you type; Esc closes."), builds);
    void this.api.builds().then(
      (b) => {
        line.textContent = buildsLine(b);
        if (!b.setUp) return;
        const again = el("button", { type: "button", "data-testid": "settings-setup-again", title: "Run this app's shoji install-local on this machine, whatever is installed" }, "Set up again") as HTMLButtonElement;
        again.onclick = () => {
          this.close();
          this.hooks.setUpAgain();
        };
        builds.append(" ", again);
      },
      (e: Error) => console.warn(`settings: builds: ${e.message}`),
    );
  }

  /** The field for one setting, by the control its kind wants (`settingField`). */
  private control(s: Settings, key: SettingKey, label: string): Control {
    const f = settingField(s, key);
    const common = {
      label,
      reset: f.reset,
      // The field's value comes back untyped; checkSetting checks it for this key (as the main process does again).
      commit: (v: unknown) => this.api.set(key, checkSetting(key, v)),
      validate: (v: unknown) => settingProblem(key, v),
      onReset: () => void this.api.reset(key),
      resetTitle: "Back to the default",
      testid: `setting-${key}`,
    };
    switch (f.control) {
      case "number":
        return controlOf(new NumberField({ ...common, value: f.value, unit: f.unit, decimals: f.decimals }), key);
      case "text":
        return controlOf(new TextField({ ...common, value: f.value, maxLength: f.maxLength }), key);
      case "font":
        return controlOf(new FontField({ ...common, value: f.value, maxLength: f.maxLength, listFonts: localFonts, renders: fontRenders }), key);
      case "checkbox":
        return controlOf(new CheckboxField({ ...common, value: f.value }), key);
    }
  }
}

/** The dialog's hold on a drawn field for `key`: its element, its focus, and showing the settings now in it. */
function controlOf<V>(field: { el: HTMLElement; focus(): void; update(value: V, reset: boolean): void }, key: SettingKey): Control {
  return { el: field.el, focus: () => field.focus(), take: (s) => field.update(...valueAndReset<V>(s, key)) };
}

/** A field's value for the settings now, and whether its ↺ shows. */
function valueAndReset<V>(s: Settings, key: SettingKey): [V, boolean] {
  const f = settingField(s, key);
  return [f.value as V, f.reset];
}
