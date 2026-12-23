// Shoji's claude status hooks (src/hooks/claude-status.sh) in claude's settings.json: merged in
// beside the user's own hooks, never over them, and idempotently, so a rerun of install changes
// nothing. Ours are recognised by their command naming `.../shoji/claude-status.sh`.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, chmodSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
// @ts-ignore -- text import, bundled into the binary
import HOOK_SCRIPT from "./hooks/claude-status.sh" with { type: "text" };
import { BOX_CONFIG_PATH, expandHome, jsonWhere, readJson } from "./box-json";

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

/** What installing did to one config dir: our hooks added, or they were there already. */
export type HooksInstalled = "added" | "already";

/** Whether `shojiHome` holds this build's hook script, executable. */
export function hookScriptCurrent(shojiHome: string): boolean {
  const path = join(shojiHome, "claude-status.sh");
  try { return readFileSync(path, "utf8") === HOOK_SCRIPT && (statSync(path).mode & 0o777) === 0o755; } catch { return false; }
}

/**
 * Writes the hook script into `shojiHome` and merges our hooks into claude's settings
 * (`$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`). Writes are atomic, and a
 * symlinked settings file is written through; a script or settings already right are left alone.
 * Its errors name `settings.json` but never its dir or its text (a settings file can hold env
 * values). `dryRun` writes nothing, but answers (and throws) the same.
 */
export function installClaudeHooks(opts: { shojiHome: string; env?: NodeJS.ProcessEnv; dryRun?: boolean }): HooksInstalled {
  const env = opts.env ?? process.env;
  const hookPath = join(opts.shojiHome, "claude-status.sh");
  if (!hookScriptCurrent(opts.shojiHome) && !opts.dryRun) {
    mkdirSync(opts.shojiHome, { recursive: true });
    atomicWrite(hookPath, HOOK_SCRIPT as string);
    chmodSync(hookPath, 0o755);
  }

  const configDir = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");
  let settingsPath = join(configDir, "settings.json");
  let text: string | null = null;
  if (existsSync(settingsPath)) {
    settingsPath = realpathSync(settingsPath);
    text = readFileSync(settingsPath, "utf8");
  }
  let parsed: unknown = null;
  if (text !== null && text.trim()) {
    const r = readJson(text);
    if (!r.ok) throw new Error(`settings.json is not plain JSON (${jsonWhere(r)}); left it alone, add the hooks by hand`);
    parsed = r.value;
  }
  let merged: Json;
  try {
    merged = mergeClaudeHooks(parsed, hookPath);
  } catch (e) {
    throw new Error(`settings.json: ${(e as Error).message}; left it alone`);
  }
  if (parsed !== null && JSON.stringify(merged) === JSON.stringify(parsed)) return "already";
  if (opts.dryRun) return "added";
  mkdirSync(dirname(settingsPath), { recursive: true });
  atomicWrite(settingsPath, `${JSON.stringify(merged, null, 2)}\n`);
  return "added";
}

/** A config dir to install into, and the box.json claude entries that use it. */
export interface ClaudeConfigDir {
  dir: string;
  names: string[];
}

/**
 * The `CLAUDE_CONFIG_DIR` of each claude entry in the box's `~/.config/shoji/box.json` (ticket
 * 27's agent entries), `~` and `~/…` expanded to `home`, each once, in file order, with the
 * entries that name it. Such an entry doesn't read `~/.claude/settings.json`, so the hooks go into
 * its own dir too. `defaultNames`: the claude entries without one. No file: none. A file that isn't
 * JSON or has no list: none, and what is wrong (the client names the same in its sidebar), never
 * the file's text. Entries are read leniently: one that isn't a claude entry is skipped.
 */
export function boxClaudeConfigDirs(home: string): { dirs: ClaudeConfigDir[]; defaultNames: string[]; problem: string | null } {
  const path = join(home, BOX_CONFIG_PATH);
  const none = { dirs: [], defaultNames: [] };
  if (!existsSync(path)) return { ...none, problem: null };
  const r = readJson(readFileSync(path, "utf8"));
  if (!r.ok) return { ...none, problem: `box.json is not valid JSON (${jsonWhere(r)})` };
  const v = r.value;
  if (!isObject(v) || (v.agents !== undefined && !Array.isArray(v.agents))) return { ...none, problem: "box.json: expected an object with an agents list" };
  const dirs: ClaudeConfigDir[] = [];
  const defaultNames: string[] = [];
  for (const a of (v.agents as unknown[] | undefined) ?? []) {
    if (!isObject(a) || a.kind !== "claude") continue;
    const name = typeof a.name === "string" ? a.name : "?";
    const dir = isObject(a.env) ? a.env.CLAUDE_CONFIG_DIR : undefined;
    if (typeof dir !== "string" || !dir) {
      defaultNames.push(name);
      continue;
    }
    const full = expandHome(dir, home);
    const known = dirs.find((d) => d.dir === full);
    if (known) known.names.push(name);
    else dirs.push({ dir: full, names: [name] });
  }
  return { dirs, defaultNames, problem: null };
}

/**
 * `installClaudeHooks` for the default config dir (`$CLAUDE_CONFIG_DIR`, else `~/.claude`) and
 * then for each one box.json's claude entries name (`boxClaudeConfigDirs`), each once. What it
 * says names entries (the default dir is `default` when no entry uses it), never a dir: one
 * line for the installer to print, whether it changed anything (with `dryRun`: would, writing
 * nothing), the dirs it couldn't change, and what is wrong with box.json.
 */
export function installAllClaudeHooks(opts: { shojiHome: string; env?: NodeJS.ProcessEnv; dryRun?: boolean }): {
  summary: string; changed: boolean; problems: string[]; boxProblem: string | null;
} {
  const env = opts.env ?? process.env;
  const scriptChanged = !hookScriptCurrent(opts.shojiHome);
  const home = env.HOME || homedir();
  const first = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const box = boxClaudeConfigDirs(home);
  const sameAsFirst = box.dirs.find((d) => d.dir === first)?.names ?? [];
  const targets: ClaudeConfigDir[] = [{ dir: first, names: [...box.defaultNames, ...sameAsFirst] }, ...box.dirs.filter((d) => d.dir !== first)];
  const added: string[] = [];
  const already: string[] = [];
  const problems: string[] = [];
  for (const { dir, names } of targets) {
    const label = names.length ? names.join(", ") : "default";
    try {
      (installClaudeHooks({ shojiHome: opts.shojiHome, env: { ...env, CLAUDE_CONFIG_DIR: dir }, dryRun: opts.dryRun }) === "added" ? added : already).push(label);
    } catch (e) {
      problems.push(`${label}: ${(e as Error).message}`);
    }
  }
  const parts = [added.length ? `${opts.dryRun ? "to install" : "installed"} for ${added.join(", ")}` : "", already.length ? `already in place for ${already.join(", ")}` : ""].filter(Boolean);
  const n = targets.length;
  const summary = parts.length ? `claude status hooks ${parts.join("; ")} (${n} config dir${n === 1 ? "" : "s"})` : "";
  return { summary, changed: scriptChanged || added.length > 0, problems, boxProblem: box.problem && `${box.problem}; the hooks went into the default config dir only` };
}

export function atomicWrite(path: string, content: string): void {
  const tmp = `${path}.shoji-${process.pid}.tmp`;
  writeFileSync(tmp, content);
  if (existsSync(path)) chmodSync(tmp, statSync(path).mode & 0o7777); // keep e.g. a private 0600
  renameSync(tmp, path);
}
