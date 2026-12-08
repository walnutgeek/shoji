// The number field (ticket 18): a whole number typed in a form, in the settings dialog (the floors)
// and in the column inspector (a column's width limits, ticket 19). Pure: what its text means and
// what it shows when its value comes in; `renderer/number-field.ts` draws it and calls these.
//
// A field may let empty text mean "none" (a column's max); otherwise empty is no number. The
// field's own rule (a range, a floor) is the caller's `validate`, run only on a number or none.

/** What the field's text means: a whole number, none (empty, where allowed), or why it is neither. */
export type Parsed = { type: "value"; value: number } | { type: "none" } | { type: "problem"; problem: string };

const WHOLE = /^-?\d+$/;

/** What `text` means; `emptyIsNone`: whether empty text means none rather than no number. */
export function parseText(text: string, emptyIsNone: boolean): Parsed {
  const t = text.trim();
  if (t === "" && emptyIsNone) return { type: "none" };
  if (!WHOLE.test(t)) return { type: "problem", problem: "a whole number" };
  return { type: "value", value: Number(t) };
}

/** What a field does with its text: commit a value (null for none), or show a problem and keep the last good value. */
export type Checked = { commit: number | null } | { problem: string };

/** The text parsed, then put to the field's own rule (`validate`: null when the value may be set). */
export function checkText(text: string, opts: { emptyIsNone: boolean; validate: (value: number | null) => string | null }): Checked {
  const p = parseText(text, opts.emptyIsNone);
  if (p.type === "problem") return { problem: p.problem };
  const value = p.type === "value" ? p.value : null;
  const problem = opts.validate(value);
  return problem === null ? { commit: value } : { problem };
}

/** How a value is written in the field: none is empty. */
export function textOf(value: number | null): string {
  return value === null ? "" : String(value);
}

/** What the field shows when its value comes in: what you are typing stays while you type; else the value. */
export function shownText(text: string, value: number | null, typing: boolean): string {
  return typing ? text : textOf(value);
}
