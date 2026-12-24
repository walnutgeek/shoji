// The one gate for the test seams that let a checkout act as a packaged app: SHOJI_UPDATE_AS (the
// update check, update-check.ts) and SHOJI_BUNDLED_SHOJI (the setup screen, setup.ts). Each names
// a different thing, but both are read only when the app is not packaged, so nothing in a user's
// environment can change what a packaged app does. Pure: callers pass `app.isPackaged`.

/** The seam `name`'s value when running from a checkout and it is set (not blank); else undefined. */
export function checkoutSeam(name: "SHOJI_UPDATE_AS" | "SHOJI_BUNDLED_SHOJI", packaged: boolean, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (packaged) return undefined;
  return env[name] || undefined;
}
