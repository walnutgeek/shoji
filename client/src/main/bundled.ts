// The `shoji` binary a packaged app carries: electron-builder copies the one built for the app's own
// platform and arch, for the same tag, to <resources>/bin/shoji (extraResources in
// electron-builder.yml). Run from a checkout, Electron's resources hold no such file.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Where the bundled binary sits, below the app's resources directory. */
export const BUNDLED_SHOJI = join("bin", "shoji");

/**
 * The packaged app's own `shoji`, or null when there is none (a checkout, or the Nix Shoji.app).
 * Its build id is the release tag, `v` + app.getVersion().
 */
export function bundledShoji(resourcesPath: string = process.resourcesPath): string | null {
  if (!resourcesPath) return null;
  const path = join(resourcesPath, BUNDLED_SHOJI);
  return existsSync(path) ? path : null;
}
