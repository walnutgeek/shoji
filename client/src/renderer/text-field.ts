// The text field (ticket 20): a name (the terminal's font), a ↺ reset shown only when the value
// isn't the default, and an inline error, next to the number field. What its text commits is
// `forms/text-field.ts`; how it settles and commits as you type is `input-field.ts`.
import { checkName } from "../forms/text-field";
import { InputField, type FieldOptions } from "./input-field";

export interface TextFieldOptions extends FieldOptions<string> {
  /** The most characters it takes. */
  maxLength: number;
  /** What is wrong with a name (without the spaces around it) in a few words; null when it may be committed. */
  validate(value: string): string | null;
}

/** One text field: append `el` where it goes, and call `update` when its value changes. */
export class TextField extends InputField<string> {
  constructor(opts: TextFieldOptions) {
    super(opts, {
      check: (text) => checkName(text, opts.validate),
      format: (value) => value,
      className: "text-field",
      inputAttrs: { maxlength: String(opts.maxLength) },
    });
  }
}
