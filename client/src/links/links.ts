// Links clicked in Shoji (ticket 44): which click opens one, and which URLs may leave the app at
// all. A plain click in a terminal is for selecting text (and copy on select), so a link opens only
// with Ctrl+click, or Cmd+click on macOS, where Ctrl+click is the right-click. The main process
// opens only http(s) URLs: whatever the renderer or a page hands it is checked here first, since a
// program on a box decides what a terminal link says. Pure, so the renderer, main and tests share it.

/** The modifiers of a mouse or key event, as far as links care. */
export interface Modifiers {
  ctrlKey: boolean;
  metaKey: boolean;
}

/** Whether a click with these modifiers opens a link (and, held, shows links as links). */
export function opensLink(e: Modifiers, mac: boolean): boolean {
  return mac ? e.metaKey : e.ctrlKey;
}

/** The URL to open outside the app, or null when `url` is not an http(s) URL. */
export function outsideUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
}
