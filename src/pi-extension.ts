// Shoji's pi status extension (src/pi/shoji-status.ts) into pi's global extensions directory,
// `$PI_CODING_AGENT_DIR/extensions/` else `~/.pi/agent/extensions/`, where pi loads it at startup.
// It is one file of ours there; a rerun with the same version changes nothing.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { atomicWrite } from "./claude-hooks";
// @ts-ignore -- text import, bundled into the binary
import EXTENSION_TEXT from "./pi/shoji-status.ts" with { type: "text" };
const EXTENSION = EXTENSION_TEXT as unknown as string;

export const PI_EXTENSION_NAME = "shoji-status.ts";

/** pi's agent dir, as pi resolves it: `PI_CODING_AGENT_DIR` (with `~` expanded), else `~/.pi/agent`. */
export function piAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME || homedir();
  const dir = env.PI_CODING_AGENT_DIR;
  if (!dir) return join(home, ".pi", "agent");
  return dir === "~" ? home : dir.startsWith("~/") ? join(home, dir.slice(2)) : dir;
}

/**
 * Writes the extension into pi's extensions directory, unless it is there already. Returns where,
 * whether it changed anything (with `dryRun`: would, writing nothing), and a line for the
 * installer to print.
 */
export function installPiExtension(opts: { env?: NodeJS.ProcessEnv; dryRun?: boolean } = {}): { path: string; changed: boolean; message: string } {
  const dir = join(piAgentDir(opts.env), "extensions");
  const path = join(dir, PI_EXTENSION_NAME);
  if (existsSync(path) && readFileSync(path, "utf8") === EXTENSION) return { path, changed: false, message: `pi status extension already at ${path}` };
  if (opts.dryRun) return { path, changed: true, message: `pi status extension to write to ${path}` };
  mkdirSync(dir, { recursive: true });
  atomicWrite(path, EXTENSION);
  return { path, changed: true, message: `pi status extension written to ${path}` };
}
