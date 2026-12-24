// Per-client settings (tickets 17, 20): this client's own choices, which never go into the shared
// doc. The floors came first: what fits is worked out per client from its own screen and font, so a
// laptop and a big monitor want different floors. The terminal's font, size, line height and copy
// on select (ticket 20) are per client for the same reason: the font decides the cell, and a font
// named on one machine may not be installed on another. The update check (ticket 37) and the
// setup screen's Skip hooks (ticket 36) are per install. Pure: the main process keeps the file
// (`main/settings.ts`), and a settings form can check a value here before it sets it.
//
// A setting is one of four kinds: a whole number in a range, a number in a range in steps (the line
// height), text (the font) or on/off. Any field that is missing, malformed, out of range or of the
// wrong kind reads as its default, and only values that differ from their default are written, so a
// default changed later reaches everyone who left it.
import type { ShownUnit } from "../layout/columns";
import { FLOOR, type Floors } from "../layout/limits";

/** A whole number from `min` to `max`, and what it counts. */
export interface WholeSpec {
  kind: "whole";
  default: number;
  min: number;
  max: number;
  unit: ShownUnit;
}

/** A number from `min` to `max` in steps of `step` from `min` (1.0, 1.1, … 2.0); `unit` if it counts something. */
export interface SteppedSpec {
  kind: "stepped";
  default: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

/** Text: not blank, no spaces around it, at most `maxLength` characters. */
export interface TextSpec {
  kind: "text";
  default: string;
  maxLength: number;
  /** How the settings form edits it: "font" for a font field (a text field with the installed fonts to pick from); a plain text field when absent. */
  control?: "font";
}

/** On or off. */
export interface OnOffSpec {
  kind: "onOff";
  default: boolean;
}

/** One setting: its kind, its default and what it may be set to. */
export type SettingSpec = WholeSpec | SteppedSpec | TextSpec | OnOffSpec;

/** Every setting, by key. */
export const SETTINGS = {
  /** The terminal floor, in columns of cells. */
  "floor.terminal": { kind: "whole", default: FLOOR.terminal, min: 40, max: 200, unit: "cols" },
  /** The viewer floor, in CSS px. */
  "floor.viewer": { kind: "whole", default: FLOOR.viewer, min: 320, max: 2000, unit: "px" },
  /** The terminal's font family; one not installed falls back to the system's monospace font. */
  "terminal.font": { kind: "text", default: "JetBrains Mono", maxLength: 100, control: "font" },
  /** The terminal's font size, in CSS px. */
  "terminal.fontSize": { kind: "whole", default: 14, min: 8, max: 32, unit: "px" },
  /** The terminal's line height, as a multiple of the font's. */
  "terminal.lineHeight": { kind: "stepped", default: 1, min: 1, max: 2, step: 0.1 },
  /** Whether selecting text in a terminal copies it to the clipboard. */
  "terminal.copyOnSelect": { kind: "onOff", default: false },
  /** Whether a packaged app checks GitHub Releases for a newer version (ticket 37); off, it makes no request. */
  "updates.check": { kind: "onOff", default: true },
  /**
   * Whether the setup screen's last choice was Skip hooks (ticket 36): its check at start then
   * leaves the hooks out too, so hooks skipped on purpose don't bring the screen back.
   */
  "setup.skipHooks": { kind: "onOff", default: false },
} as const satisfies Record<string, SettingSpec>;

export type SettingKey = keyof typeof SETTINGS;

/** What a setting of this spec holds. */
type ValueOf<S extends SettingSpec> = S extends TextSpec ? string : S extends OnOffSpec ? boolean : number;

/** Every setting's value; one not set is its default. */
export type Settings = { [K in SettingKey]: ValueOf<(typeof SETTINGS)[K]> };

/** Any setting's value. */
type SettingValue = Settings[SettingKey];

const KEYS = Object.keys(SETTINGS) as SettingKey[];

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === "string" && Object.hasOwn(SETTINGS, key);
}

/** A setting's spec, as the wider `SettingSpec` (to switch on its kind). */
export function specOf(key: SettingKey): SettingSpec {
  return SETTINGS[key];
}

export function defaultSettings(): Settings {
  return Object.fromEntries(KEYS.map((k) => [k, SETTINGS[k].default])) as Settings;
}

/** How many decimals a step has (0.1: 1; 0.25: 2), and so how a stepped value is written. */
export function decimalsOf(step: number): number {
  const s = String(step);
  return s.includes(".") ? s.length - s.indexOf(".") - 1 : 0;
}

/** A stepped value written with its step's decimals: 1 is "1.0" when the step is 0.1. */
function steppedText(spec: SteppedSpec, value: number): string {
  return value.toFixed(decimalsOf(spec.step));
}

/** How far off a step (or past an end) a stepped value may be and still be on it: floating-point slack. */
const STEP_SLACK = 1e-9;

/** The nearest step to `value`, exactly as the step writes it (0.1 × 13 is 1.3, not 1.3000000000000003). */
function nearestStep(spec: SteppedSpec, value: number): number {
  const n = Math.round((value - spec.min) / spec.step);
  return Number((spec.min + n * spec.step).toFixed(decimalsOf(spec.step)));
}

/** What is wrong with `value` for a setting of this spec, in a few words; null when it may be set. */
function problemFor(spec: SettingSpec, value: unknown): string | null {
  switch (spec.kind) {
    case "whole": {
      const range = `${spec.min} to ${spec.max} ${spec.unit}`;
      if (typeof value !== "number" || !Number.isInteger(value)) return `a whole number, ${range}`;
      return value < spec.min || value > spec.max ? range : null;
    }
    case "stepped": {
      const unit = spec.unit ? ` ${spec.unit}` : "";
      const range = `${steppedText(spec, spec.min)} to ${steppedText(spec, spec.max)}${unit}, in steps of ${spec.step}`;
      if (typeof value !== "number" || !Number.isFinite(value)) return `a number, ${range}`;
      const onStep = Math.abs(nearestStep(spec, value) - value) < STEP_SLACK;
      return !onStep || value < spec.min - STEP_SLACK || value > spec.max + STEP_SLACK ? range : null;
    }
    case "text": {
      const ok = typeof value === "string" && value.trim() !== "" && value.trim() === value && value.length <= spec.maxLength;
      return ok ? null : `a name, up to ${spec.maxLength} characters`;
    }
    case "onOff":
      return typeof value === "boolean" ? null : "on or off";
  }
}

/** What is wrong with `value` for the setting `key`, in a few words for a form; null when it may be set. */
export function settingProblem(key: string, value: unknown): string | null {
  if (!isSettingKey(key)) return "no such setting";
  return problemFor(SETTINGS[key], value);
}

/**
 * `value` as the setting `key`'s value, for a value that comes in untyped (over IPC, from a form);
 * throws (with `settingProblem`'s words) when it may not be set.
 */
export function checkSetting<K extends SettingKey>(key: K, value: unknown): Settings[K] {
  const problem = settingProblem(key, value);
  if (problem) throw new Error(problem);
  // The one place an untyped value becomes a typed one: settingProblem has just checked it.
  return value as Settings[K];
}

/** A good value as it is kept: a stepped one exactly on its step; the others as they are. */
function kept(key: SettingKey, value: SettingValue): SettingValue {
  const spec = specOf(key);
  return spec.kind === "stepped" ? nearestStep(spec, value as number) : value;
}

/** Reads the settings file: what isn't a valid value of a known setting is its default. */
export function parseSettings(raw: unknown): Settings {
  const out = defaultSettings() as Record<SettingKey, SettingValue>;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out as Settings;
  const r = raw as Record<string, unknown>;
  for (const k of KEYS) if (settingProblem(k, r[k]) === null) out[k] = kept(k, r[k] as SettingValue);
  return out as Settings;
}

/** What to write to the file: only the values that differ from their default. */
export function serializeSettings(s: Settings): Partial<Settings> {
  return Object.fromEntries(KEYS.filter((k) => s[k] !== SETTINGS[k].default).map((k) => [k, s[k]]));
}

/** The settings with `key` set to `value`; throws (with `settingProblem`'s words) when it may not be. */
export function withSetting<K extends SettingKey>(s: Settings, key: K, value: Settings[K]): Settings {
  return { ...s, [key]: kept(key, checkSetting(key, value)) };
}

/** The floors for the layout engine's `Screen`. */
export function floorsOf(s: Settings): Floors {
  return { terminal: s["floor.terminal"], viewer: s["floor.viewer"] };
}
