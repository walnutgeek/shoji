// The text field (ticket 20): a name typed in a form, in the settings dialog (the terminal's font).
// Pure: what its text commits; `renderer/text-field.ts` draws it and calls this. The spaces around
// a name are never part of it, so they are dropped before the field's own rule (`validate`) sees it.

/** What a field does with its text: commit a name, or show a problem and keep the last good one. */
export type CheckedName = { commit: string } | { problem: string };

/** The text without the spaces around it, put to the field's own rule (`validate`: null when it may be set). */
export function checkName(text: string, validate: (value: string) => string | null): CheckedName {
  const name = text.trim();
  const problem = validate(name);
  return problem === null ? { commit: name } : { problem };
}
