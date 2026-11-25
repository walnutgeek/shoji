// This client's layout state on disk (folds, focus, column widths, use times): one JSON file per
// box, `<base>/<box>.json`, holding each space's `ClientLayout`. Per client by design (screen size
// drives folding), so it never goes into the shared `shoji` doc. The base dir is injectable:
// tests and e2e runs point it at a temp dir.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseLayout, type ClientLayout } from "../layout/engine";

export const CLIENT_STATE_SCHEMA = 1;

/** Space id → that space's layout on this client. */
export type ClientState = Record<string, ClientLayout>;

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
export function loadClientState(base: string, box: string): ClientState {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(clientStatePath(base, box), "utf8"));
  } catch {
    return {};
  }
  const spaces = typeof raw === "object" && raw !== null ? (raw as { spaces?: unknown }).spaces : undefined;
  if (typeof spaces !== "object" || spaces === null || Array.isArray(spaces)) return {};
  const out: ClientState = {};
  for (const [id, v] of Object.entries(spaces)) if (typeof v === "object" && v !== null && !Array.isArray(v)) out[id] = parseLayout(v);
  return out;
}

/** Saves the box's state, replacing the file in one step (write, then rename). */
export function saveClientState(base: string, box: string, state: ClientState): void {
  mkdirSync(base, { recursive: true });
  const path = clientStatePath(base, box);
  writeFileSync(`${path}.tmp`, JSON.stringify({ schema: CLIENT_STATE_SCHEMA, spaces: state }, null, 1));
  renameSync(`${path}.tmp`, path);
}
