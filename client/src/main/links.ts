// Where a link clicked in Shoji goes (ticket 44): every link, from a terminal tile, a page's
// window.open or a viewer's page, comes through `openLink`, so one place decides. For now that is
// always the everyday browser. Only http(s) ever leaves (`outsideUrl`): the URL came from a
// renderer, and in a terminal a program on a box chose it.
import { ipcMain, shell, type WebContents } from "electron";
import { outsideUrl } from "../links/links";

/** Opens `url` in the everyday browser if it is an http(s) URL; anything else is dropped. */
export function openLink(url: unknown): void {
  const u = outsideUrl(url);
  if (u) void shell.openExternal(u).catch(() => {});
}

/** The renderer's `window.shoji.link.open`: a Ctrl/Cmd+clicked terminal link. */
export function handleLinks(): void {
  ipcMain.on("link:open", (_e, url: unknown) => openLink(url));
}

/**
 * No page ever opens a window of its own: a bare Electron window has no Shoji around it. Its URL
 * goes where a clicked link would.
 */
export function denyWindows(wc: WebContents): void {
  wc.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
}
