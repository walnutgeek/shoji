// The number field (tickets 18, 20): a number typed in a form, in the settings dialog (the floors,
// the terminal's font size and line height) and in the column inspector (a column's width limits,
// ticket 19). Pure: what its text means and how it writes a value; `renderer/number-field.ts` draws
// it and calls these.
//
// A field is whole numbers unless it has decimals (the line height has one): then it takes a
// number with or without them, and writes its value with them ("1.0"). A field may let empty text
// mean "none" (a column's max); otherwise empty is no number. The field's own rule (a range, a
// floor, a step) is the caller's `validate`, run only on a number or none.

/** What the field's text means: a number, none (empty, where allowed), or why it is neither. */
export type Parsed = { type: "value"; value: number } | { type: "none" } | { type: "problem"; problem: string };

const WHOLE = /^-?\d+$/;
const DECIMAL = /^-?(\d+\.?\d*|\.\d+)$/;

/** What `text` means; `emptyIsNone`: whether empty text means none rather than no number; `decimals`: how many the field writes (0: whole numbers only). */
export function parseText(text: string, emptyIsNone: boolean, decimals = 0): Parsed {
  const t = text.trim();
  if (t === "" && emptyIsNone) return { type: "none" };
  if (decimals === 0 && !WHOLE.test(t)) return { type: "problem", problem: "a whole number" };
  if (decimals > 0 && !DECIMAL.test(t)) return { type: "problem", problem: "a number" };
  return { type: "value", value: Number(t) };
}

/** What a field does with its text: commit a value (null for none), or show a problem and keep the last good value. */
export type Checked = { commit: number | null } | { problem: string };

/** The text parsed, then put to the field's own rule (`validate`: null when the value may be set). */
export function checkText(text: string, opts: { emptyIsNone: boolean; decimals?: number; validate: (value: number | null) => string | null }): Checked {
  const p = parseText(text, opts.emptyIsNone, opts.decimals ?? 0);
  if (p.type === "problem") return { problem: p.problem };
  const value = p.type === "value" ? p.value : null;
  const problem = opts.validate(value);
  return problem === null ? { commit: value } : { problem };
}

/** How a value is written in the field, with the field's decimals: none is empty. */
export function textOf(value: number | null, decimals = 0): string {
  return value === null ? "" : decimals > 0 ? value.toFixed(decimals) : String(value);
}
