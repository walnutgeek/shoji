// Copies from terminal tiles (ticket 19): a program's OSC 52 write goes to the system clipboard
// (through the main process) and a banner says so for a moment; a read request is swallowed and
// never answered, so nothing goes back to the pty. Parsing is in src/clipboard/osc52.ts.
//
// Copy on select (ticket 23): a selection you make with the mouse in a terminal tile is copied when
// the button comes up, never while you drag. Where to is `selectCopy` (src/clipboard/select.ts):
// on Linux the primary selection always, and with the `terminal.copyOnSelect` box the clipboard
// too, with the same banner. Only a selection made by your press counts: a search's match, or a
// selection left from before, is not copied.
import type { Terminal } from "@xterm/xterm";
import { copiedText, parseOsc52 } from "../clipboard/osc52";
import { selectCopy } from "../clipboard/select";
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

/** The terminal a left button press began in, until its selection is settled; whether that press changed the selection. */
let pressed: { term: Terminal; changed: boolean; copy: (text: string) => void } | null = null;

// One listener for every tile: the button may come up anywhere, even outside the window's tiles.
window.addEventListener("mouseup", (e) => {
  const p = pressed;
  if (!p || e.button !== 0) return;
  // xterm settles the selection in its own mouseup handler, which may run after this one.
  setTimeout(() => {
    if (pressed === p) pressed = null;
    if (p.changed) p.copy(p.term.getSelection());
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
  term.element?.addEventListener("mousedown", (e) => {
    if (e.button === 0) pressed = { term, changed: false, copy };
  }, true);
  term.onSelectionChange(() => {
    if (pressed?.term === term) pressed.changed = true;
  });
}
