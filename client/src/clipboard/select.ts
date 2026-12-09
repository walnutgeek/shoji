// Copy on select in terminal tiles (ticket 23): what a selection you made writes, once the mouse
// button comes up. On Linux the primary selection always gets it (middle-click paste, as every
// Linux terminal does); the `terminal.copyOnSelect` box adds the clipboard, with the same banner
// an OSC 52 copy shows. macOS and Windows have no primary selection, so there the box alone decides.
// Pure, so the renderer and tests share it.
import { MAX_COPY_BYTES } from "./osc52";

export interface SelectCopy {
  /** Put it on the clipboard (Ctrl/Cmd+V). */
  clipboard: boolean;
  /** Put it in the primary selection (Linux's middle-click paste). */
  primary: boolean;
  /** Show the "copied" banner: only for a copy to the clipboard. */
  banner: boolean;
}

const NOTHING: SelectCopy = { clipboard: false, primary: false, banner: false };

/**
 * Where the selected `text` goes. Nothing for an empty selection, or one bigger than a copy may be
 * (`limit` UTF-8 bytes, as for OSC 52; the main process would refuse it anyway).
 */
export function selectCopy(s: { text: string; linux: boolean; copyOnSelect: boolean }, limit = MAX_COPY_BYTES): SelectCopy {
  if (s.text === "" || new TextEncoder().encode(s.text).length > limit) return NOTHING;
  return { clipboard: s.copyOnSelect, primary: s.linux, banner: s.copyOnSelect };
}
