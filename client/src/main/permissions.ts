// The page's permissions (ticket 22): `local-fonts`, so the settings' font field can list this
// machine's fonts (`renderer/local-fonts.ts`), only for our own renderer, the top frame of one of
// our windows. Every other permission is left as Electron has it (granted). Viewer tiles load
// gateway pages in partitions of their own (`viewers.ts`), so this session's handlers never see
// them; asked from any other page or frame here, local-fonts is refused.
import { session, type WebContents } from "electron";

/** `ours`: whether a page is one of our windows' own renderers. */
export function grantLocalFonts(ours: (wc: WebContents) => boolean): void {
  const allowed = (wc: WebContents | null, permission: string, isMainFrame: boolean) => permission !== "local-fonts" || (!!wc && isMainFrame && ours(wc));
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => allowed(wc, permission, details.isMainFrame));
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => callback(allowed(wc, permission, details.isMainFrame)));
}
