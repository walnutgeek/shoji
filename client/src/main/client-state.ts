// This client's layout state on disk (folded and auto-folded columns, focus, use times, badges):
// one JSON file per box, `<base>/<box>.json`, holding each space's state by column id
// (`SavedLayout`: the column engine's `ClientState`, or the old engine's layout until it is
// migrated). Per client by design (screen size drives folding), so it never goes into the shared
// `shoji` doc. The base dir is injectable:
// tests and e2e runs point it at a temp dir. Beside them, `.boxes.json` holds what this client
// remembers across its boxes (ticket 18): which boxes, collapsed ones, new-space directories.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseSaved, type SavedLayout } from "../layout/follow";
import { parsePrefs, type ClientPrefs } from "../space/box-set";

export const CLIENT_STATE_SCHEMA = 1;

/** Space id → that space's layout on this client. */
export type SavedLayouts = Record<string, SavedLayout>;

/** `$SHOJI_CONFIG_DIR`, else `$XDG_CONFIG_HOME/shoji`, else `~/.config/shoji`. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SHOJI_CONFIG_DIR) return env.SHOJI_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "shoji");
  return join(env.HOME || homedir(), ".config", "shoji");
}

/** The box's file; a box name that isn't a plain file name (`me@host:22`, slashes) is made into one. */
export function clientStatePath(base: string, box: string): string {
  const name = box.replace(/[^A-Za-z0-9@._-]/g, "_").replace(/\.{2,}|^\./g, "_");
  return join(base, `${name || "_"}.json`);
}

/** What was saved for the box; a missing or unreadable file is nothing saved. */
export function loadClientState(base: string, box: string): SavedLayouts {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(clientStatePath(base, box), "utf8"));
  } catch {
    return {};
  }
  const spaces = typeof raw === "object" && raw !== null ? (raw as { spaces?: unknown }).spaces : undefined;
  if (typeof spaces !== "object" || spaces === null || Array.isArray(spaces)) return {};
  const out: SavedLayouts = {};
  for (const [id, v] of Object.entries(spaces)) if (typeof v === "object" && v !== null && !Array.isArray(v)) out[id] = parseSaved(v);
  return out;
}

/** Saves the box's state, replacing the file in one step (write, then rename). */
export function saveClientState(base: string, box: string, state: SavedLayouts): void {
  mkdirSync(base, { recursive: true });
  const path = clientStatePath(base, box);
  writeFileSync(`${path}.tmp`, JSON.stringify({ schema: CLIENT_STATE_SCHEMA, spaces: state }, null, 1));
  renameSync(`${path}.tmp`, path);
}

/** The client's prefs file. A box's own file never starts with a dot (`clientStatePath`), so no box can take this one. */
export function prefsPath(base: string): string {
  return join(base, ".boxes.json");
}

/** What this client remembers across boxes; a missing or unreadable file is nothing remembered. */
export function loadPrefs(base: string): ClientPrefs {
  try {
    return parsePrefs(JSON.parse(readFileSync(prefsPath(base), "utf8")));
  } catch {
    return parsePrefs(null);
  }
}

export function savePrefs(base: string, prefs: ClientPrefs): void {
  mkdirSync(base, { recursive: true });
  const path = prefsPath(base);
  writeFileSync(`${path}.tmp`, JSON.stringify({ schema: CLIENT_STATE_SCHEMA, ...prefs }, null, 1));
  renameSync(`${path}.tmp`, path);
}
