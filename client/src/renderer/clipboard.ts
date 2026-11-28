// Copies from terminal tiles (ticket 19): a program's OSC 52 write goes to the system clipboard
// (through the main process) and a banner says so for a moment; a read request is swallowed and
// never answered, so nothing goes back to the pty. Parsing is in src/clipboard/osc52.ts.
import type { Terminal } from "@xterm/xterm";
import { copiedText, parseOsc52 } from "../clipboard/osc52";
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
