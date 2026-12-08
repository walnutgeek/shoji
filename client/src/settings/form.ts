// The settings dialog's fields (ticket 18): which settings it shows, in what order and words, and
// what each field shows for the settings now. Pure; `renderer/settings-dialog.ts` draws it.
import { SETTINGS, type SettingKey, type Settings } from "./settings";

/** The dialog's fields, in order. */
export const SETTING_FIELDS: readonly { key: SettingKey; label: string }[] = [
  { key: "floor.terminal", label: "Terminal floor" },
  { key: "floor.viewer", label: "Viewer floor" },
];

/** One field for the settings now: its value, its unit, and whether its reset shows (only when the value isn't the default). */
export function settingField(s: Settings, key: SettingKey): { value: number; unit: string; reset: boolean } {
  return { value: s[key], unit: SETTINGS[key].unit, reset: s[key] !== SETTINGS[key].default };
}
