// Copies from terminal tiles (ticket 19): a program's OSC 52 write goes to the system clipboard
// (through the main process) and a banner says so for a moment; a read request is swallowed and
// never answered, so nothing goes back to the pty. Parsing is in src/clipboard/osc52.ts.
//
// Copy on select (ticket 23): a selection you make with the mouse in a terminal tile is copied when
// the button comes up, never while you drag. Where to is `selectCopy` (src/clipboard/select.ts):
// on Linux the primary selection always, and with the `terminal.copyOnSelect` box the clipboard
// too, with the same banner. Only a selection made by your press counts: a search's match, or a
// selection left from before, is not copied; which press counts is `SelectPress`.
import type { Terminal } from "@xterm/xterm";
import { copiedText, parseOsc52 } from "../clipboard/osc52";
import { SelectPress, selectCopy } from "../clipboard/select";
import { popup } from "./popups";
import type { ClipboardApi } from "../shared/api";

/** How long the banner stays up. */
const BANNER_MS = 2000;

const banner = document.getElementById("copied")!;
let timer: ReturnType<typeof setTimeout> | null = null;

/** The banner never takes focus: it is a plain element that pointer events pass through. */
function show(text: string): void {
  if (timer) clearTimeout(timer);
  banner.textContent = text;
  banner.hidden = false;
  popup(banner, true);
  timer = setTimeout(() => {
    banner.hidden = true;
    popup(banner, false);
    timer = null;
  }, BANNER_MS);
}

/** Takes the terminal's OSC 52 sequences; `label` gives the tile's header as it is at copy time. */
export function takeCopies(term: Terminal, label: () => string, clipboard: ClipboardApi): void {
  term.parser.registerOscHandler(52, (data) => {
    const osc = parseOsc52(data);
    if (osc.type === "write") {
      clipboard.write(osc.text);
      show(copiedText(osc.text, label()));
    }
    // Handled either way: xterm does nothing more with it, and nothing is answered.
    return true;
  });
}

/** Linux has a primary selection (middle-click paste); macOS and Windows don't. */
const LINUX = navigator.userAgent.includes("Linux");

/** The `terminal.copyOnSelect` setting, as last read. */
let copyOnSelect = false;

/** Takes the `terminal.copyOnSelect` setting, at start and on each change. */
export function setCopyOnSelect(on: boolean): void {
  copyOnSelect = on;
}

/** A terminal tile as copy on select knows it: its xterm, and how a selection there is copied. */
interface Selecting {
  term: Terminal;
  copy(text: string): void;
}

/** The left press whose selection change counts, if any (`SelectPress`). */
const press = new SelectPress<Selecting>();

// One set of listeners for every tile: the button may come up anywhere, even outside the window's
// tiles. Any press ends the last one first (a tile's own listener, after this one, starts a fresh
// press there), and so does losing focus: a release outside the window may never come.
window.addEventListener("mousedown", () => press.down(null), true);
window.addEventListener("blur", () => press.cancel());
window.addEventListener("mouseup", (e) => {
  const settled = press.up(e.button === 0);
  if (!settled) return;
  // xterm settles the selection in its own mouseup handler, which may run after this one.
  setTimeout(() => {
    const s = settled();
    if (s) s.copy(s.term.getSelection());
  });
}, true);

/** Copies the selections you make in the terminal (copy on select); `label` gives the tile's header as it is at copy time. */
export function takeSelections(term: Terminal, label: () => string, clipboard: ClipboardApi): void {
  const copy = (text: string) => {
    const d = selectCopy({ text, linux: LINUX, copyOnSelect });
    // A clipboard write sets the primary selection too, on Linux, where `d.primary` is always set.
    if (d.clipboard) clipboard.write(text);
    else if (d.primary) clipboard.writePrimary(text);
    if (d.banner) show(copiedText(text, label()));
  };
  const me: Selecting = { term, copy };
  term.element?.addEventListener("mousedown", (e) => {
    if (e.button === 0) press.down(me);
  }, true);
  // Only a selection made with the mouse is copied. xterm makes no selection from the keyboard
  // itself, and copying every selection change would copy each search match too.
  term.onSelectionChange(() => press.changed(me));
}
