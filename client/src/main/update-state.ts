// The update notice's state on disk (ticket 37): the version whose notice was dismissed, in
// `<config>/.update.json` beside `.settings.json`. Not a setting: nothing to choose, only what was
// dismissed. A missing or unreadable file is nothing dismissed. Beside it, read only,
// `<config>/.install.json`: how scripts/install.sh installed the app (`InstallMarker`). Pure apart
// from the files.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseInstallMarker, type InstallMarker } from "../update/update";

export const UPDATE_STATE_SCHEMA = 1;

export interface UpdateState {
  /** The version whose notice was dismissed: none shows again until a newer one. */
  dismissed: string | null;
}

/** Beside `.settings.json`; a box's own file never starts with a dot, so no box can take it. */
export function updateStatePath(base: string): string {
  return join(base, ".update.json");
}

export function loadUpdateState(base: string): UpdateState {
  try {
    const raw = JSON.parse(readFileSync(updateStatePath(base), "utf8")) as { dismissed?: unknown };
    return { dismissed: typeof raw?.dismissed === "string" ? raw.dismissed : null };
  } catch {
    return { dismissed: null };
  }
}

/** Where scripts/install.sh writes its marker: the same config dir (configDir), so a test's SHOJI_CONFIG_DIR has its own. */
export function installMarkerPath(base: string): string {
  return join(base, ".install.json");
}

/** install.sh's marker; none when the file is missing or isn't one. */
export function loadInstallMarker(base: string): InstallMarker | null {
  try {
    return parseInstallMarker(readFileSync(installMarkerPath(base), "utf8"));
  } catch {
    return null;
  }
}

export function saveUpdateState(base: string, state: UpdateState): void {
  mkdirSync(base, { recursive: true });
  const path = updateStatePath(base);
  writeFileSync(`${path}.tmp`, JSON.stringify({ schema: UPDATE_STATE_SCHEMA, ...state }, null, 1));
  renameSync(`${path}.tmp`, path);
}
