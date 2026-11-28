// Shoji's claude status hooks (src/hooks/claude-status.sh) in claude's settings.json: merged in
// beside the user's own hooks, never over them, and idempotently, so a rerun of install changes
// nothing. Ours are recognised by their command naming `.../shoji/claude-status.sh`.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, chmodSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
// @ts-ignore -- text import, bundled into the binary
import HOOK_SCRIPT from "./hooks/claude-status.sh" with { type: "text" };

/** Which claude hooks run ours, and with what matcher. The script maps each to a status. */
const OUR_HOOKS: { event: string; matcher?: string }[] = [
  // Not on compaction, which can happen mid-turn.
  { event: "SessionStart", matcher: "startup|resume|clear" },
  { event: "UserPromptSubmit" },
  // Back to working once a permission is granted (claude has no hook for the answer itself).
  { event: "PostToolUse" },
  // The Notification matcher is the notification type; idle_prompt and others aren't "blocked".
  { event: "Notification", matcher: "permission_prompt" },
  { event: "Stop" },
];
const TIMEOUT_S = 5;
const OURS = /\/shoji\/claude-status\.sh\b/;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** `/a b/c'd` as one shell word. */
function shellWord(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * `settings` (claude's parsed settings.json, or null when there is none) with our hooks in it,
 * running the script at `hookPath`. Earlier installs of ours (at any path) are replaced; every other
 * hook, group and setting stays as it was, in order. Throws for settings whose shape it doesn't know.
 */
export function mergeClaudeHooks(settings: unknown, hookPath: string): Json {
  if (settings !== null && !isObject(settings)) throw new Error("claude settings: expected a JSON object");
  const base: Json = settings ?? {};
  if (base.hooks !== undefined && !isObject(base.hooks)) throw new Error("claude settings: `hooks` is not an object");
  const hooks: Json = { ...((base.hooks as Json | undefined) ?? {}) };
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) throw new Error(`claude settings: hooks.${event} is not a list`);
    const kept: unknown[] = [];
    for (const g of groups) {
      if (!isObject(g) || !Array.isArray(g.hooks)) {
        kept.push(g);
        continue;
      }
      const rest = g.hooks.filter((h) => !(isObject(h) && typeof h.command === "string" && OURS.test(h.command)));
      if (rest.length === g.hooks.length) kept.push(g);
      else if (rest.length > 0) kept.push({ ...g, hooks: rest });
    }
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  const command = { type: "command", command: shellWord(hookPath), timeout: TIMEOUT_S };
  for (const { event, matcher } of OUR_HOOKS) {
    const group = matcher ? { matcher, hooks: [command] } : { hooks: [command] };
    hooks[event] = [...((hooks[event] as unknown[] | undefined) ?? []), group];
  }
  return { ...base, hooks };
}

/**
 * Writes the hook script into `shojiHome` and merges our hooks into claude's settings
 * (`$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`). Writes are atomic, and a
 * symlinked settings file is written through. Returns what it did, for the installer to print.
 */
export function installClaudeHooks(opts: { shojiHome: string; env?: NodeJS.ProcessEnv }): string {
  const env = opts.env ?? process.env;
  const hookPath = join(opts.shojiHome, "claude-status.sh");
  mkdirSync(opts.shojiHome, { recursive: true });
  atomicWrite(hookPath, HOOK_SCRIPT as string);
  chmodSync(hookPath, 0o755);

  const configDir = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");
  let settingsPath = join(configDir, "settings.json");
  let text: string | null = null;
  if (existsSync(settingsPath)) {
    settingsPath = realpathSync(settingsPath);
    text = readFileSync(settingsPath, "utf8");
  }
  let parsed: unknown = null;
  if (text !== null && text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new Error(`${settingsPath} is not plain JSON (${(e as Error).message}); left it alone, add the hooks by hand`);
    }
  }
  let merged: Json;
  try {
    merged = mergeClaudeHooks(parsed, hookPath);
  } catch (e) {
    throw new Error(`${settingsPath}: ${(e as Error).message}; left it alone`);
  }
  if (parsed !== null && JSON.stringify(merged) === JSON.stringify(parsed)) return `claude status hooks already in ${settingsPath}`;
  mkdirSync(dirname(settingsPath), { recursive: true });
  atomicWrite(settingsPath, `${JSON.stringify(merged, null, 2)}\n`);
  return `claude status hooks added to ${settingsPath} (hook: ${hookPath})`;
}

/**
 * The `CLAUDE_CONFIG_DIR` of each claude entry in the box's `~/.config/shoji/box.json` (ticket
 * 27's agent entries), `~` and `~/…` expanded to `home`, each once, in file order. Such an entry
 * doesn't read `~/.claude/settings.json`, so the hooks go into its own dir too. No file: none. A
 * file that isn't JSON or has no list: none, and what is wrong (the client names the same in its
 * sidebar). Entries are read leniently: one that isn't a claude entry with that variable is skipped.
 */
export function boxClaudeConfigDirs(home: string): { dirs: string[]; problem: string | null } {
  const path = join(home, ".config", "shoji", "box.json");
  if (!existsSync(path)) return { dirs: [], problem: null };
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { dirs: [], problem: `${path} is not valid JSON (${(e as Error).message})` };
  }
  if (!isObject(v) || (v.agents !== undefined && !Array.isArray(v.agents))) return { dirs: [], problem: `${path}: expected an object with an agents list` };
  const dirs: string[] = [];
  for (const a of (v.agents as unknown[] | undefined) ?? []) {
    if (!isObject(a) || a.kind !== "claude" || !isObject(a.env)) continue;
    const dir = a.env.CLAUDE_CONFIG_DIR;
    if (typeof dir !== "string" || !dir) continue;
    const full = dir === "~" ? home : dir.startsWith("~/") ? home + dir.slice(1) : dir;
    if (!dirs.includes(full)) dirs.push(full);
  }
  return { dirs, problem: null };
}

/**
 * `installClaudeHooks` for the default config dir (`$CLAUDE_CONFIG_DIR`, else `~/.claude`) and
 * then for each one box.json's claude entries name (`boxClaudeConfigDirs`), each once. What it did
 * per dir, the dirs it couldn't change, and what is wrong with box.json, for the installer to print.
 */
export function installAllClaudeHooks(opts: { shojiHome: string; env?: NodeJS.ProcessEnv }): { done: string[]; problems: string[]; boxProblem: string | null } {
  const env = opts.env ?? process.env;
  const home = env.HOME || homedir();
  const first = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const box = boxClaudeConfigDirs(home);
  const done: string[] = [];
  const problems: string[] = [];
  for (const dir of [first, ...box.dirs.filter((d) => d !== first)]) {
    try {
      done.push(installClaudeHooks({ shojiHome: opts.shojiHome, env: { ...env, CLAUDE_CONFIG_DIR: dir } }));
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  return { done, problems, boxProblem: box.problem && `${box.problem}; the hooks went into ${first} only` };
}

export function atomicWrite(path: string, content: string): void {
  const tmp = `${path}.shoji-${process.pid}.tmp`;
  writeFileSync(tmp, content);
  if (existsSync(path)) chmodSync(tmp, statSync(path).mode & 0o7777); // keep e.g. a private 0600
  renameSync(tmp, path);
}
