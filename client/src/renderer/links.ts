// Links in terminal tiles (ticket 44): OSC 8 hyperlinks (xterm's `linkHandler`) and bare
// http(s):// text (`@xterm/addon-web-links`). Either opens with Ctrl+click, Cmd+click on macOS
// (`opensLink`), and goes to `open`: the renderer sends an artifact link (ticket 45) or a box
// server link (ticket 49; see `classifyLink`) to a viewer tab, and anything else to the main
// process, for the everyday browser. A plain click opens nothing,
// so it still selects, and copy on select still copies. Setting a handler of our own also drops
// xterm's "Do you want to navigate…" confirm and its window.open.
//
// A link looks like one (underline, pointer cursor) only while the modifier is held, so text you
// are about to select doesn't flicker as the mouse crosses it. xterm decides a link's looks when
// the mouse first reaches it, and has no public way to change them after, nor to reach the hovered
// link: `hoveredLink` reads it from xterm's internals. Should those change, links stay underlined
// on hover as xterm draws them by default, and still open only on a modified click.
import { WebLinksAddon } from "@xterm/addon-web-links";
import type { ILink, ILinkHandler, Terminal } from "@xterm/xterm";
import { opensLink, type Modifiers } from "../links/links";

const MAC = navigator.userAgent.includes("Mac");

/** Whether the modifier that opens a link is held now, as the last key or mouse event said. */
let held = false;
/** Terminals with a link under the mouse: their link's looks follow `held`. */
const hovering = new Set<Terminal>();

/** Takes the terminal's links: a modified click on one hands its URL to `open`. */
export function takeLinks(term: Terminal, open: (url: string) => void): void {
  const activate = (e: MouseEvent, url: string) => {
    if (opensLink(e, MAC)) open(url);
  };
  const hover = (e: MouseEvent) => {
    held = opensLink(e, MAC);
    hovering.add(term);
    // xterm makes the link's looks changeable only once its hover callback returns.
    queueMicrotask(() => decorate(term));
  };
  const leave = () => void hovering.delete(term);
  const handler: ILinkHandler = { activate, hover, leave };
  term.options.linkHandler = handler;
  term.loadAddon(new WebLinksAddon(activate, { hover, leave }));
}

/** The link under the mouse in `term`, as xterm keeps it (see the top of this file). */
function hoveredLink(term: Terminal): ILink | undefined {
  const core = (term as unknown as { _core?: { linkifier?: { _currentLink?: { link?: ILink } } } })._core;
  return core?.linkifier?._currentLink?.link;
}

/** Shows the hovered link in `term` as a link while the modifier is held, as plain text when not. */
function decorate(term: Terminal): void {
  const d = hoveredLink(term)?.decorations;
  if (!d) return;
  d.underline = held;
  d.pointerCursor = held;
}

function track(e: Modifiers): void {
  const now = opensLink(e, MAC);
  if (now === held) return;
  held = now;
  for (const term of hovering) decorate(term);
}

// Capture on the window, added when this module is first imported. main.ts imports it, and every
// import runs before main.ts's own body, which is where the key map adds its listener; so these
// come first. They have to: a key the key map takes never reaches later listeners, and the
// modifier's own press or release must always be seen.
window.addEventListener("keydown", track, true);
window.addEventListener("keyup", track, true);
window.addEventListener("mousemove", track, { capture: true, passive: true });
// Leaving the window, a release isn't heard.
window.addEventListener("blur", () => track({ ctrlKey: false, metaKey: false }));
