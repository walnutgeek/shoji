// `shoji install-local`: sets up the machine it runs on from the running binary. It is the one
// place that does it: scripts/install.sh runs it (from a checkout's build or a downloaded release,
// locally or over ssh), and so will the packaged app's setup screen and the curl script.
//
// Each step looks at what is there first and changes only what isn't right yet, so a second run
// changes nothing; `planInstall` is that look on its own (`--dry-run`), `applyInstall` acts on it.
//   binary         ~/.local/bin/shoji: a copy of this binary, renamed over the old one (a running
//                  gateway keeps its old file); left alone when it is already this build
//   show           ~/.local/bin/show -> shoji
//   skill-claude   ~/.claude/skills/shoji-kit/SKILL.md   } the kit skill, embedded in the binary
//   skill-agents   ~/.agents/skills/shoji-kit/SKILL.md   }
//   claude-hooks   claude's status hooks (src/claude-hooks.ts)      } not with --skip-hooks
//   pi-extension   pi's status extension (src/pi-extension.ts)      }
//   hc             herdr-core at HC_VERSION (mise.toml), downloaded by scripts/install-hc.sh,
//                  embedded and run with sh: it upgrades with `herdr-core update --from`, and on
//                  macOS installs the signed Herdr Core.app. hc itself is never bundled.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { atomicWrite, installAllClaudeHooks } from "./claude-hooks";
import { installPiExtension, PI_EXTENSION_NAME, piAgentDir } from "./pi-extension";
// @ts-ignore -- text import, bundled into the binary
import SKILL_TEXT from "../skills/shoji-kit/SKILL.md" with { type: "text" };
// @ts-ignore -- text import, bundled into the binary
import INSTALL_HC_TEXT from "../scripts/install-hc.sh" with { type: "text" };
// @ts-ignore -- text import, bundled into the binary
import MISE_TEXT from "../mise.toml" with { type: "text" };

const SKILL = SKILL_TEXT as unknown as string;
const INSTALL_HC = INSTALL_HC_TEXT as unknown as string;

/** The pinned hc version, from the mise.toml this binary was built from. */
export const HC_VERSION: string = (() => {
  const m = (MISE_TEXT as unknown as string).match(/^HC_VERSION = "([^"]+)"$/m);
  if (!m) throw new Error("HC_VERSION missing from mise.toml");
  return m[1]!;
})();

/** install-hc.sh's printf format for an hc newer than the pin (its NEWER): one wording for both. */
const HC_NEWER: string = (() => {
  const m = INSTALL_HC.match(/^NEWER='(.*%s.*%s.*)'$/m);
  if (!m) throw new Error("NEWER missing from install-hc.sh");
  return m[1]!;
})();
export const hcNewer = (have: string, pin: string): string => HC_NEWER.replace("%s", have).replace("%s", pin);

export type StepId = "binary" | "show" | "skill-claude" | "skill-agents" | "claude-hooks" | "pi-extension" | "hc";

/**
 * One change install-local makes (or would make), in a stable shape the app renders:
 * - `action`: `create` (nothing there yet), `update` (there, but not right), `none` (already
 *   right), `skip` (left alone on request: `--skip-hooks`);
 * - `path`: the file it is about (for the hooks, the default claude settings.json);
 * - `detail`: one line for a person;
 * - `error`: in a plan, why the step would fail; after applying, why it did.
 */
export interface Step { id: StepId; action: "create" | "update" | "none" | "skip"; path: string; detail: string; error?: string }

/** What `--json` prints. `format` changes only when a field changes meaning or goes away. */
export interface Report {
  format: 1;
  dryRun: boolean;
  /** This binary's build id, and the hc version it installs. */
  build: string;
  hc: string;
  /** Whether any step changes (or, in a dry run, would change) something. */
  changed: boolean;
  /** False when any step has an error. */
  ok: boolean;
  steps: Step[];
  /** Things to know that aren't steps: PATH, the running gateway. */
  notes: string[];
}

export interface InstallOptions {
  /** The binary to install: the running one (`process.execPath` when compiled). */
  self: string;
  build: string;
  /** Where shoji keeps its state and the claude hook script (`SHOJI_HOME`, else ~/.local/share/shoji). */
  shojiHome: string;
  env?: NodeJS.ProcessEnv;
  skipHooks?: boolean;
}

const home = (env: NodeJS.ProcessEnv) => env.HOME || homedir();
const binDir = (env: NodeJS.ProcessEnv) => join(home(env), ".local", "bin");
/** Where install-hc.sh puts herdr-core: `HC_INSTALL_DIR`, else beside shoji. */
const hcDir = (env: NodeJS.ProcessEnv) => env.HC_INSTALL_DIR || binDir(env);
const tilde = (p: string, env: NodeJS.ProcessEnv) => (p.startsWith(`${home(env)}/`) ? `~${p.slice(home(env).length)}` : p);

/** Whether hc version `a` (a.b.c, as `herdr-core --version` and the pin give it) is older (-1), the same (0) or newer (1) than `b`: hc's numbers only, not a Shoji release tag (client/src/shared/version.ts compares those). */
export function compareHcVersions(a: string, b: string): number {
  const x = a.split(/[.-]/).map((n) => Number(n) || 0);
  const y = b.split(/[.-]/).map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  return 0;
}

/** What `exe args` prints, trimmed; "" when it doesn't run. SHOJI_BUILD_ID is not passed on. */
function output(exe: string, args: string[], env: NodeJS.ProcessEnv): string {
  const { SHOJI_BUILD_ID: _, ...rest } = env;
  try {
    const p = Bun.spawnSync([exe, ...args], { env: rest, stdout: "pipe", stderr: "ignore", timeout: 10_000 });
    return p.exitCode === 0 ? p.stdout.toString().trim() : "";
  } catch { return ""; }
}

const exists = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };
const sameFile = (a: string, b: string) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };

function binaryStep(o: InstallOptions, env: NodeJS.ProcessEnv): Step {
  const path = join(binDir(env), "shoji");
  const at = tilde(path, env);
  if (!exists(path)) return { id: "binary", action: "create", path, detail: `copy shoji ${o.build} to ${at}` };
  if (sameFile(path, o.self)) return { id: "binary", action: "none", path, detail: `${at} is this binary (${o.build})` };
  const there = output(path, ["build-id"], env);
  // A `dev` id says nothing about the bytes, so only a real build id counts as the same build.
  if (there === o.build && o.build !== "dev") return { id: "binary", action: "none", path, detail: `${at} is already shoji ${o.build}` };
  return { id: "binary", action: "update", path, detail: `replace ${at} (${there ? `shoji ${there}` : "an unknown build"}) with shoji ${o.build}` };
}

function showStep(env: NodeJS.ProcessEnv): Step {
  const path = join(binDir(env), "show");
  const at = tilde(path, env);
  let target: string | null = null;
  try { target = readlinkSync(path); } catch {}
  if (target === "shoji") return { id: "show", action: "none", path, detail: `${at} already links to shoji` };
  if (!exists(path)) return { id: "show", action: "create", path, detail: `link ${at} to shoji` };
  return { id: "show", action: "update", path, detail: `relink ${at} to shoji (it ${target === null ? "is not a link" : `links to ${target}`})` };
}

function skillStep(id: "skill-claude" | "skill-agents", dir: string, env: NodeJS.ProcessEnv): Step {
  const path = join(home(env), dir, "skills", "shoji-kit", "SKILL.md");
  const at = tilde(path, env);
  let text: string | null = null;
  try { text = readFileSync(path, "utf8"); } catch {}
  if (text === SKILL) return { id, action: "none", path, detail: `the shoji-kit skill in ${at} is current` };
  return text === null
    ? { id, action: "create", path, detail: `write the shoji-kit skill to ${at}` }
    : { id, action: "update", path, detail: `update the shoji-kit skill in ${at}` };
}

// The installers' dry runs: what they would change, writing nothing.
const planClaudeHooks = (o: InstallOptions, env: NodeJS.ProcessEnv) => installAllClaudeHooks({ shojiHome: o.shojiHome, env, dryRun: true });
const planPiExtension = (env: NodeJS.ProcessEnv) => installPiExtension({ env, dryRun: true });

/** The claude-hooks step's line: the installer's summary, and what is wrong with box.json. */
const hooksDetail = (r: ReturnType<typeof installAllClaudeHooks>, fallback = "") =>
  [r.summary || fallback, r.boxProblem && `warning: ${r.boxProblem}`].filter(Boolean).join("; ");

function claudeHooksStep(o: InstallOptions, env: NodeJS.ProcessEnv): Step {
  const path = join(env.CLAUDE_CONFIG_DIR || join(home(env), ".claude"), "settings.json");
  if (o.skipHooks) return { id: "claude-hooks", action: "skip", path, detail: "claude status hooks: skipped (--skip-hooks)" };
  const r = planClaudeHooks(o, env);
  const step: Step = {
    id: "claude-hooks", action: r.changed ? (exists(path) ? "update" : "create") : "none", path,
    detail: hooksDetail(r, "claude status hooks"),
  };
  if (r.problems.length) step.error = r.problems.join("; ");
  return step;
}

function piStep(o: InstallOptions, env: NodeJS.ProcessEnv): Step {
  if (o.skipHooks) {
    const path = join(piAgentDir(env), "extensions", PI_EXTENSION_NAME);
    return { id: "pi-extension", action: "skip", path, detail: "pi status extension: skipped (--skip-hooks)" };
  }
  const r = planPiExtension(env);
  const at = tilde(r.path, env);
  if (!r.changed) return { id: "pi-extension", action: "none", path: r.path, detail: `the pi status extension in ${at} is current` };
  return exists(r.path)
    ? { id: "pi-extension", action: "update", path: r.path, detail: `update the pi status extension in ${at}` }
    : { id: "pi-extension", action: "create", path: r.path, detail: `write the pi status extension to ${at}` };
}

function hcStep(env: NodeJS.ProcessEnv): Step {
  const path = join(hcDir(env), "herdr-core");
  const at = tilde(path, env);
  if (!exists(path)) return { id: "hc", action: "create", path, detail: `download hc ${HC_VERSION} into ${at}` };
  const have = output(path, ["--version"], env).replace(/^hc /, "");
  if (!have) return { id: "hc", action: "update", path, detail: `replace ${at} (it doesn't run) with hc ${HC_VERSION}` };
  const cmp = compareHcVersions(have, HC_VERSION);
  if (cmp === 0) return { id: "hc", action: "none", path, detail: `hc ${HC_VERSION} is already in ${at}` };
  if (cmp < 0) return { id: "hc", action: "update", path, detail: `upgrade hc ${have} to ${HC_VERSION} in ${at} (herdr-core update --from: terminals keep running)` };
  // hc's saved state only moves forward, so it is never downgraded: left alone, in install-hc.sh's words.
  return { id: "hc", action: "none", path, detail: hcNewer(have, HC_VERSION) };
}

/** Every step, in the order they're applied, as things are now. Writes nothing. */
export function planInstall(o: InstallOptions): Step[] {
  const env = o.env ?? process.env;
  return [
    binaryStep(o, env),
    showStep(env),
    skillStep("skill-claude", ".claude", env),
    skillStep("skill-agents", ".agents", env),
    claudeHooksStep(o, env),
    piStep(o, env),
    hcStep(env),
  ];
}

/** Renames `tmp` over `path`, so whoever has the old file open keeps it. */
function replace(tmp: string, path: string, write: (tmp: string) => void) {
  mkdirSync(dirname(path), { recursive: true });
  rmSync(tmp, { force: true });
  try { write(tmp); renameSync(tmp, path); }
  catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** Makes the planned change. Returns a better line for the step than the plan's, if it has one. */
async function apply(step: Step, o: InstallOptions, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  switch (step.id) {
    case "binary":
      replace(`${step.path}.new`, step.path, (tmp) => { copyFileSync(o.self, tmp); chmodSync(tmp, 0o755); });
      return;
    case "show":
      replace(`${step.path}.new`, step.path, (tmp) => symlinkSync("shoji", tmp));
      return;
    case "skill-claude":
    case "skill-agents":
      mkdirSync(dirname(step.path), { recursive: true });
      atomicWrite(step.path, SKILL);
      return;
    case "claude-hooks": {
      const r = installAllClaudeHooks({ shojiHome: o.shojiHome, env });
      if (r.problems.length) throw new Error(r.problems.join("; "));
      return r.summary ? hooksDetail(r) : undefined;
    }
    case "pi-extension":
      installPiExtension({ env });
      return;
    case "hc": {
      // As over ssh: the script on stdin, the version as its argument.
      const p = Bun.spawn(["sh", "-s", "--", HC_VERSION], { env, stdin: new Blob([INSTALL_HC]), stdout: "pipe", stderr: "pipe" });
      const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
      if (code !== 0) throw new Error(err.trim() || out.trim() || `install-hc.sh exited ${code}`);
      return out.trim() ? out.trim().split("\n").pop()! : undefined;
    }
  }
}

/** Whether a step changes (or would change) something. */
const changes = (s: Step) => s.action === "create" || s.action === "update";

/** What a person should know beyond the steps. */
function notes(steps: Step[], o: InstallOptions, env: NodeJS.ProcessEnv, dryRun: boolean): string[] {
  const out: string[] = [];
  const bin = binDir(env);
  if (!(env.PATH ?? "").split(delimiter).includes(bin)) out.push(`${tilde(bin, env)} is not on PATH; add it so \`show\` and \`shoji\` are found`);
  if (steps.find((s) => s.id === "binary")?.action === "update" && existsSync(join(o.shojiHome, "gateway.pid")))
    // Each build has its own id (scripts/build.ts); see ensureGateway and superviseGateway in cli.ts.
    out.push(`the running gateway is the previous build; the next \`show\` (or the Shoji client's supervisor) ${dryRun ? "would replace" : "replaces"} it`);
  return out;
}

/**
 * Plans, and unless `dryRun`, applies each step that changes something. A step that fails is
 * reported and the rest still run (they don't depend on each other).
 */
export async function installLocal(o: InstallOptions & { dryRun?: boolean }): Promise<Report> {
  const env = o.env ?? process.env;
  const planned = planInstall(o);
  const steps: Step[] = [];
  for (const step of planned) {
    if (o.dryRun || step.error || !changes(step)) { steps.push(step); continue; }
    try {
      const detail = await apply(step, o, env);
      steps.push(detail ? { ...step, detail } : step);
    } catch (e) { steps.push({ ...step, error: (e as Error).message }); }
  }
  return {
    format: 1, dryRun: !!o.dryRun, build: o.build, hc: HC_VERSION,
    changed: steps.some((s) => changes(s) && !s.error),
    ok: steps.every((s) => !s.error), steps, notes: notes(steps, o, env, !!o.dryRun),
  };
}

/** The report for a person: one line per step, then a summary line, then the notes. */
export function formatReport(r: Report): string {
  const verb = (s: Step) => {
    if (s.error) return r.dryRun ? "problem" : "failed";
    if (s.action === "none") return "ok";
    if (s.action === "skip") return "skipped";
    return r.dryRun ? `will ${s.action}` : `${s.action}d`;
  };
  const lines = r.steps.map((s) => [`${verb(s).padEnd(13)} ${s.id.padEnd(13)} ${s.detail}`, ...(s.error?.split("\n") ?? []).map((l) => `${" ".repeat(28)}${l}`)].join("\n"));
  const n = r.steps.filter(changes).length;
  const plural = `${n} change${n === 1 ? "" : "s"}`;
  if (r.dryRun) lines.push(n ? `${plural} to make for shoji ${r.build} (dry run: nothing written)` : `nothing to change: shoji ${r.build} is already set up here`);
  else if (!r.ok) lines.push(`shoji ${r.build}: some steps failed (above)`);
  else lines.push(r.changed ? `installed shoji ${r.build} and hc ${r.hc}: ${plural}` : `nothing changed: shoji ${r.build} and hc ${r.hc} are already set up here`);
  for (const note of r.notes) lines.push(`note: ${note}`);
  return lines.join("\n");
}
