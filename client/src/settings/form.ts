// The settings dialog's fields (tickets 18, 20, 22): its sections, which settings each shows in what
// order and words, and what each field shows for the settings now. Pure;
// `renderer/settings-dialog.ts` draws it.
//
// **Layout** has the floors; **Terminal** has the font, its size and line height, and copy on
// select; **Updates** whether to check for a newer release (ticket 37); **Setup** whether the
// setup screen leaves the agents' hooks out (ticket 36). Each setting's kind says
// how it is edited: a number field (whole, or with its step's decimals), a text field, or a
// checkbox. A text setting whose spec says `control: "font"` (the
// font) is a text field with the installed monospace fonts to pick from (a font field).
import { decimalsOf, SETTINGS, specOf, type SettingKey, type Settings } from "./settings";

/** One section of the dialog: its heading and its fields, in order. */
interface SettingSection {
  title: string;
  fields: readonly { key: SettingKey; label: string }[];
}

/** The dialog's sections, in order; every setting is in one. */
export const SETTING_SECTIONS: readonly SettingSection[] = [
  {
    title: "Layout",
    fields: [
      { key: "floor.terminal", label: "Terminal floor" },
      { key: "floor.viewer", label: "Viewer floor" },
    ],
  },
  {
    title: "Terminal",
    fields: [
      { key: "terminal.font", label: "Font" },
      { key: "terminal.fontSize", label: "Size" },
      { key: "terminal.lineHeight", label: "Line height" },
      { key: "terminal.copyOnSelect", label: "Copy on select" },
    ],
  },
  {
    title: "Updates",
    fields: [{ key: "updates.check", label: "Check for updates" }],
  },
  {
    title: "Setup",
    fields: [{ key: "setup.skipHooks", label: "Skip agent hooks" }],
  },
];

/**
 * One field for the settings now: which control edits it, its value, and whether its reset shows
 * (only when the value isn't the default). A number field has its unit ("" for none) and how many
 * decimals it writes; a text or font field its longest.
 */
export type SettingField =
  | { control: "number"; value: number; unit: string; decimals: number; reset: boolean }
  | { control: "text" | "font"; value: string; maxLength: number; reset: boolean }
  | { control: "checkbox"; value: boolean; reset: boolean };

export function settingField(s: Settings, key: SettingKey): SettingField {
  const spec = specOf(key);
  const value = s[key];
  const reset = value !== SETTINGS[key].default;
  switch (spec.kind) {
    case "whole":
      return { control: "number", value: value as number, unit: spec.unit, decimals: 0, reset };
    case "stepped":
      return { control: "number", value: value as number, unit: spec.unit ?? "", decimals: decimalsOf(spec.step), reset };
    case "text":
      return { control: spec.control ?? "text", value: value as string, maxLength: spec.maxLength, reset };
    case "onOff":
      return { control: "checkbox", value: value as boolean, reset };
  }
}
