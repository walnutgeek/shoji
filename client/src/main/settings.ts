// This client's settings on disk (ticket 17), in `<config>/.settings.json` beside `.boxes.json`
// and `.window.json`: only the values that differ from their default, as `settings/settings.ts`
// reads and writes them. The store reads the file once at start and tells its listeners (the
// windows, through `settings-ipc.ts`) about every change, so the layout follows at once. Pure
// apart from the file; Electron is wired in `settings-ipc.ts`.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkSetting, defaultSettings, isSettingKey, parseSettings, serializeSettings, SETTINGS, withSetting, type Settings } from "../settings/settings";

export const SETTINGS_SCHEMA = 1;

/** A box's own file never starts with a dot (`clientStatePath`), so no box can take this one. */
export function settingsPath(base: string): string {
  return join(base, ".settings.json");
}

/** The settings saved here; a missing or unreadable file is every default. */
export function loadSettings(base: string): Settings {
  try {
    return parseSettings(JSON.parse(readFileSync(settingsPath(base), "utf8")));
  } catch {
    return defaultSettings();
  }
}

/** Replaces the file in one step (write, then rename), with only what differs from the defaults. */
export function saveSettings(base: string, settings: Settings): void {
  mkdirSync(base, { recursive: true });
  const path = settingsPath(base);
  writeFileSync(`${path}.tmp`, JSON.stringify({ schema: SETTINGS_SCHEMA, ...serializeSettings(settings) }, null, 1));
  renameSync(`${path}.tmp`, path);
}

/** The settings as the main process holds them: one copy for every window. */
export class SettingsStore {
  private settings: Settings;
  private readonly listeners = new Set<(s: Settings) => void>();

  constructor(private readonly base: string) {
    this.settings = loadSettings(base);
  }

  /** Every setting's value (a copy). */
  get(): Settings {
    return { ...this.settings };
  }

  /** Sets one setting, writes the file and tells the listeners; a bad key or value throws, and changes nothing. */
  set(key: string, value: unknown): Settings {
    if (!isSettingKey(key)) throw new Error("no such setting");
    return this.change(withSetting(this.settings, key, checkSetting(key, value)));
  }

  /** Puts one setting back to its default (it leaves the file). */
  reset(key: string): Settings {
    if (!isSettingKey(key)) throw new Error("no such setting");
    return this.change({ ...this.settings, [key]: SETTINGS[key].default });
  }

  /** Called with every setting after each change; gives a function that stops it. */
  onChange(cb: (s: Settings) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private change(next: Settings): Settings {
    const changed = (Object.keys(next) as (keyof Settings)[]).some((k) => next[k] !== this.settings[k]);
    if (changed) {
      this.settings = next;
      saveSettings(this.base, next);
      for (const cb of this.listeners) cb(this.get());
    }
    return this.get();
  }
}
