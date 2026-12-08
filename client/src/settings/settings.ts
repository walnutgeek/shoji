// Per-client settings (ticket 17): this client's own choices, which never go into the shared doc.
// The floors are the first: what fits is worked out per client from its own screen and font, so a
// laptop and a big monitor want different floors. Pure: the main process keeps the file
// (`main/settings.ts`), and a settings form can check a value here before it sets it.
//
// Any field that is missing, malformed or out of range reads as its default, and only values that
// differ from their default are written, so a default changed later reaches everyone who left it.
import type { ShownUnit } from "../layout/columns";
import { FLOOR, type Floors } from "../layout/limits";

/** One setting: its default and the range it may be set in (whole numbers only), and what it counts. */
export interface SettingSpec {
  default: number;
  min: number;
  max: number;
  unit: ShownUnit;
}

/** Every setting, by key. */
export const SETTINGS = {
  /** The terminal floor, in columns of cells. */
  "floor.terminal": { default: FLOOR.terminal, min: 40, max: 200, unit: "cols" },
  /** The viewer floor, in CSS px. */
  "floor.viewer": { default: FLOOR.viewer, min: 320, max: 2000, unit: "px" },
} as const satisfies Record<string, SettingSpec>;

export type SettingKey = keyof typeof SETTINGS;

/** Every setting's value; one not set is its default. */
export type Settings = Record<SettingKey, number>;

const KEYS = Object.keys(SETTINGS) as SettingKey[];

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === "string" && Object.hasOwn(SETTINGS, key);
}

export function defaultSettings(): Settings {
  return Object.fromEntries(KEYS.map((k) => [k, SETTINGS[k].default])) as Settings;
}

/** What is wrong with `value` for the setting `key`, in a few words for a form; null when it may be set. */
export function settingProblem(key: string, value: unknown): string | null {
  if (!isSettingKey(key)) return "no such setting";
  const { min, max, unit } = SETTINGS[key];
  const range = `${min} to ${max} ${unit}`;
  if (typeof value !== "number" || !Number.isInteger(value)) return `a whole number, ${range}`;
  return value < min || value > max ? range : null;
}

/** Reads the settings file: what isn't a valid value of a known setting is its default. */
export function parseSettings(raw: unknown): Settings {
  const out = defaultSettings();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const k of KEYS) if (settingProblem(k, r[k]) === null) out[k] = r[k] as number;
  return out;
}

/** What to write to the file: only the values that differ from their default. */
export function serializeSettings(s: Settings): Partial<Settings> {
  return Object.fromEntries(KEYS.filter((k) => s[k] !== SETTINGS[k].default).map((k) => [k, s[k]]));
}

/** The settings with `key` set to `value`; throws (with `settingProblem`'s words) when it may not be. */
export function withSetting(s: Settings, key: SettingKey, value: number): Settings {
  const problem = settingProblem(key, value);
  if (problem) throw new Error(problem);
  return { ...s, [key]: value };
}

/** The floors for the layout engine's `Screen`. */
export function floorsOf(s: Settings): Floors {
  return { terminal: s["floor.terminal"], viewer: s["floor.viewer"] };
}
