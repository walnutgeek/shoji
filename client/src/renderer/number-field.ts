// The number field (tickets 18, 20): a number (whole, or with a set number of decimals), its unit,
// a ↺ reset shown only when there is something to reset, and an inline error. Built for the
// settings dialog (the floors, the terminal's font size and line height) and the column inspector
// (a column's width limits, ticket 19). What its text means is `forms/number-field.ts`; how it
// settles and commits as you type is `input-field.ts`.
import { checkText, textOf } from "../forms/number-field";
import { InputField, type FieldOptions } from "./input-field";

export interface NumberFieldOptions extends FieldOptions<number | null> {
  /** What the number counts, shown after it ("cols", "px"; "" for nothing). */
  unit: string;
  /** How many decimals it writes and takes (the line height: 1); none (whole numbers) when not given. */
  decimals?: number;
  /** Whether empty text means none (a column's max); otherwise it is no number. */
  emptyIsNone?: boolean;
  /** What is wrong with a value (null for none) in a few words; null when it may be committed. */
  validate(value: number | null): string | null;
}

/** One number field: append `el` where it goes, and call `update` when its value changes. */
export class NumberField extends InputField<number | null> {
  constructor(opts: NumberFieldOptions) {
    const decimals = opts.decimals ?? 0;
    super(opts, {
      check: (text) => checkText(text, { emptyIsNone: opts.emptyIsNone ?? false, decimals, validate: opts.validate }),
      format: (value) => textOf(value, decimals),
      className: "number-field",
      inputAttrs: { inputmode: decimals > 0 ? "decimal" : "numeric" },
      unit: opts.unit,
    });
  }
}
