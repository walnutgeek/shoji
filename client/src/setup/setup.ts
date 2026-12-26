// The setup screen's logic (ticket 36), pure: no Electron, DOM or hc. The packaged app carries
// its own `shoji` (main/bundled.ts); when this machine has none in ~/.local/bin, or an older
// release, the app offers to run the bundled `shoji install-local` (src/install-local.ts at the
// repo root), listing what it would change from its `--dry-run --json` report. An ssh box gets no
// screen: when its shoji is missing or of another release, the sidebar shows what to run there.
//
// "Older" compares release tags (`v` + semver) as shared/version.ts does (`judgeBuild`). A
// checkout's build id starts with the tag it is after (`v0.1.0-rc5+3-8ea5bcd-<time>`, src/build.ts):
// after an older release than this app's, it is older; at or after this app's release, it is its
// owner's newer work, left alone. One from before build ids had a tag (`1f3916f-20261224T193522Z`)
// is older than any release. `dev`, or an id of no known shape, is someone's own: never judged.
import { compareVersions, parseVersion } from "../shared/version";

/** A release tag (`v0.1.0`, `v0.1.0-rc2`); null for any other build id. */
const parseTag = (id: string) => parseVersion(id, { requireV: true });

/** A checkout build id with a tag: the tag, before the `+`. */
const CHECKOUT_TAGGED = /^(v[^+\s]+)\+\d+-[0-9a-f]+(?:-dirty)?-\d{8}T\d{6}Z$/;
/** A checkout build id from before ids had a tag: commit (or `nogit`), `-dirty`, the build time. */
const CHECKOUT_UNTAGGED = /^(?:[0-9a-f]{4,40}|nogit)(?:-dirty)?-\d{8}T\d{6}Z$/;

/**
 * An installed build against this app's bundled one: the same, older, newer, or its owner's (a
 * checkout build at or after this release, `dev`, an id of no known shape, or a bundled build that
 * isn't a release).
 */
export function judgeBuild(installed: string, bundled: string): "same" | "older" | "newer" | "own" {
  if (installed === bundled) return "same";
  const ours = parseTag(bundled);
  if (!ours) return "own";
  const have = parseTag(installed);
  if (have) {
    const c = compareVersions(have, ours);
    return c < 0 ? "older" : c > 0 ? "newer" : "same";
  }
  const after = CHECKOUT_TAGGED.exec(installed);
  const base = after ? parseTag(after[1]!) : null;
  if (base) return compareVersions(base, ours) < 0 ? "older" : "own";
  return CHECKOUT_UNTAGGED.test(installed) ? "older" : "own";
}

/** The same from a machine with a checkout of the repo: the release's binary, pushed over ssh. */
export function checkoutInstall(box: string): string {
  return `scripts/install.sh ${box} --release`;
}

/** `~/.local/bin/shoji` as found: not there, or there with the build id it gave (null: it gave none). */
export type InstalledCli = { state: "missing" } | { state: "present"; build: string | null };

/**
 * What the app should offer, given what is installed and its own bundled build (null: it has
 * none, run from a checkout or the Nix app):
 * - `first-run`: nothing installed; `upgrade`: an older release (or a checkout build after one, or
 *   from before ids had a tag), or one that gives no build id;
 * - `unfinished`: the same build installed, but install-local's dry run still has changes to make
 *   (a run that failed after copying the binary: hc's download, say);
 * - `app-older`: a newer release installed; no screen, a hint to update the app;
 * - `none`: the same build and nothing left to do, its owner's build installed (`judgeBuild`), or no
 *   bundled binary.
 */
export type SetupNeed =
  | { kind: "first-run"; bundled: string }
  | { kind: "upgrade"; installed: string | null; bundled: string }
  | { kind: "unfinished"; bundled: string }
  | { kind: "app-older"; installed: string; bundled: string }
  | { kind: "none" };

/** The kinds the setup screen opens for. */
export type ScreenNeed = Extract<SetupNeed, { kind: "first-run" | "upgrade" | "unfinished" }>;

export function needsScreen(n: SetupNeed): n is ScreenNeed {
  return n.kind === "first-run" || n.kind === "upgrade" || n.kind === "unfinished";
}

export function decideSetup(installed: InstalledCli, bundled: string | null): SetupNeed {
  if (bundled === null) return { kind: "none" };
  if (installed.state === "missing") return { kind: "first-run", bundled };
  if (installed.build === null) return { kind: "upgrade", installed: null, bundled };
  const j = judgeBuild(installed.build, bundled);
  if (j === "older") return { kind: "upgrade", installed: installed.build, bundled };
  if (j === "newer") return { kind: "app-older", installed: installed.build, bundled };
  return { kind: "none" };
}

/**
 * Whether the binary alone can't tell (the same release build installed as bundled), so
 * install-local's dry run is asked whether the rest is in place. Any other answer is the binary's.
 */
export function planNeeded(installed: InstalledCli, bundled: string | null): boolean {
  return bundled !== null && installed.state === "present" && installed.build === bundled;
}

/** The dry run's verdict for the same build: `unfinished` while a step would create or update, or has an error. */
export function judgePlan(bundled: string, plan: { report: SetupReport | null; error?: string | null }): SetupNeed {
  const left = plan.report?.steps.some((s) => s.error || s.action === "create" || s.action === "update");
  return left ? { kind: "unfinished", bundled } : { kind: "none" };
}

// --- install-local's report (`--json`, format 1) ------------------------------------------------

export type StepAction = "create" | "update" | "none" | "skip";

/** One change, as src/install-local.ts's `Step`. `id` is kept as given: a newer binary may add one. */
export interface SetupStep {
  id: string;
  action: StepAction;
  path: string;
  /** One line for a person, paths with `~`. */
  detail: string;
  error?: string;
}

export interface SetupReport {
  format: 1;
  dryRun: boolean;
  build: string;
  hc: string;
  changed: boolean;
  ok: boolean;
  steps: SetupStep[];
  notes: string[];
}

const ACTIONS: readonly string[] = ["create", "update", "none", "skip"];

/** One step of the report as install-local writes it: every field of its kind, `error` only if a string. */
function validStep(s: unknown): s is SetupStep {
  if (typeof s !== "object" || s === null) return false;
  const v = s as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.action === "string" &&
    ACTIONS.includes(v.action) &&
    typeof v.path === "string" &&
    typeof v.detail === "string" &&
    (v.error === undefined || typeof v.error === "string")
  );
}

/** install-local's `--json` output, checked; throws saying what is wrong with it. */
export function parseReport(text: string): SetupReport {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`install-local gave no report: ${text.trim().slice(0, 300) || "(nothing)"}`);
  }
  if (typeof v !== "object" || v === null) throw new Error("install-local gave no report");
  if (v.format !== 1) throw new Error(`install-local's report is format ${String(v.format)}, not 1: this app is older than its bundled shoji`);
  for (const k of ["dryRun", "changed", "ok"] as const) if (typeof v[k] !== "boolean") throw new Error(`install-local's report has no ${k}`);
  for (const k of ["build", "hc"] as const) if (typeof v[k] !== "string") throw new Error(`install-local's report has no ${k}`);
  if (!Array.isArray(v.steps)) throw new Error("install-local's report has no steps");
  const steps = (v.steps as unknown[]).map((s, i): SetupStep => {
    if (!validStep(s)) throw new Error(`install-local's report has a step it can't read (step ${i + 1})`);
    return { id: s.id, action: s.action, path: s.path, detail: s.detail, ...(s.error !== undefined ? { error: s.error } : {}) };
  });
  if (!Array.isArray(v.notes) || !v.notes.every((n) => typeof n === "string")) throw new Error("install-local's report has notes it can't read");
  return { format: 1, dryRun: v.dryRun as boolean, build: v.build as string, hc: v.hc as string, changed: v.changed as boolean, ok: v.ok as boolean, steps, notes: v.notes as string[] };
}

/** A step's word: what it will do (a dry run) or did, as `formatReport` in src/install-local.ts says it. */
export function stepVerb(s: SetupStep, dryRun: boolean): string {
  if (s.error) return dryRun ? "problem" : "failed";
  if (s.action === "none") return "ok";
  if (s.action === "skip") return "skipped";
  return dryRun ? `will ${s.action}` : `${s.action}d`;
}

/** The screen's name for each step. */
export const STEP_NAMES: Record<string, string> = {
  binary: "shoji",
  show: "show",
  "skill-claude": "skill for claude",
  "skill-agents": "skill for agents",
  "claude-hooks": "claude hooks",
  "pi-extension": "pi extension",
  hc: "hc",
};

/**
 * What follows a setup: after a first-run (or the finish of an unfinished one) that worked, a
 * client that remembers no boxes (and isn't on SHOJI_BOX) remembers `local` (`boxes`, to set) and
 * opens its new space form.
 */
export function afterSetup(o: { kind: SetupNeed["kind"]; ok: boolean; remembered: string[] | null; override: boolean; current: string[] }): { boxes: string[] | null; openForm: string | null } {
  if (!o.ok || (o.kind !== "first-run" && o.kind !== "unfinished") || o.override || (o.remembered && o.remembered.length > 0)) return { boxes: null, openForm: null };
  return { boxes: o.current.includes("local") ? o.current : [...o.current, "local"], openForm: "local" };
}

// --- An ssh box's shoji --------------------------------------------------------------------------

/** What asking the box's `~/.local/bin/shoji build-id` came to. */
export type CliProbe = { state: "found"; build: string } | { state: "missing" } | { state: "unknown" };

/** The probe's result (`space/box-cli.ts` runs it): exit 127 is "not there", as a shell says it. */
export function probeResult(r: { code: number | null; stdout: string; stderr?: string }): CliProbe {
  if (r.code === 127) return { state: "missing" };
  const build = r.stdout.trim().split("\n").pop()?.trim() ?? "";
  return r.code === 0 && build ? { state: "found", build } : { state: "unknown" };
}

/** A line that can't start hc on the box (its shell's 127): neither is installed there. */
export function linkSaysMissing(problem: string | null): boolean {
  return !!problem && /exited \(127\)/.test(problem);
}

/** An ssh box's shoji, as the sidebar tells it: fine, not there, or of another release than this app's. */
export interface BoxCli {
  box: string;
  state: "ok" | "missing" | "mismatch";
  found: string | null;
  /** This app's bundled build, null without one. */
  expected: string | null;
}

/**
 * What to say about the box's shoji; null when it couldn't be asked. Another release, older or
 * newer, or an older checkout build (`judgeBuild`) is a mismatch; its owner's build there is fine.
 */
export function judgeBoxCli(box: string, probe: CliProbe, expected: string | null): BoxCli | null {
  if (probe.state === "unknown") return null;
  if (probe.state === "missing") return { box, state: "missing", found: null, expected };
  const j = expected === null ? "own" : judgeBuild(probe.build, expected);
  const mismatch = j === "older" || j === "newer";
  return { box, state: mismatch ? "mismatch" : "ok", found: probe.build, expected };
}
