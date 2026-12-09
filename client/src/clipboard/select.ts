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

/**
 * Which selection change is yours: a left press in a terminal, from the button going down until
 * the selection it made has settled. Only a change in that terminal while it lasts counts, so a
 * search's match or a selection left from before is never copied. Any other button going down or
 * coming up ends it, and so does the window losing focus (a release outside the window may never
 * arrive). `T` is the terminal; the renderer (`renderer/clipboard.ts`) wires it to the mouse.
 */
export class SelectPress<T> {
  private press: { target: T; changed: boolean } | null = null;

  /** A button went down: a left one in a terminal (`target`) starts a fresh press there; any other ends the last. */
  down(target: T | null): void {
    this.press = target === null ? null : { target, changed: false };
  }

  /** `target`'s selection changed: it counts only during a press there. */
  changed(target: T): void {
    if (this.press?.target === target) this.press.changed = true;
  }

  /**
   * A button came up. Any but the left ends the press with nothing to copy (null). The left one
   * gives a check to run once the selection has settled (xterm settles it in its own mouseup,
   * which may run later): the terminal to copy from, or null when the press changed nothing.
   */
  up(left: boolean): (() => T | null) | null {
    const p = this.press;
    if (!left || !p) {
      this.press = null;
      return null;
    }
    return () => {
      if (this.press === p) this.press = null;
      return p.changed ? p.target : null;
    };
  }

  /** Ends any press with nothing copied (the window lost focus). */
  cancel(): void {
    this.press = null;
  }
}
