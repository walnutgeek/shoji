// The setup screen's logic (ticket 36), pure: no Electron, DOM or hc. The packaged app carries
// its own `shoji` (main/bundled.ts); when this machine has none in ~/.local/bin, or an older
// release, the app offers to run the bundled `shoji install-local` (src/install-local.ts at the
// repo root), listing what it would change from its `--dry-run --json` report. An ssh box gets no
// screen: when its shoji is missing or of another release, the sidebar shows what to run there.
//
// "Older" compares release tags (`v` + semver) as semver does, a prerelease below its release,
// except that a prerelease word with a number in it is in natural order (rc2 before rc10). A build
// id that isn't a release tag (a checkout's `1f3916f-20261224T193522Z`, `dev`) is someone's own
// build: it is never called older or newer.

/** What to run on an ssh box to install the CLI there. #35's install.sh; kept in this one place. */
export const INSTALL_ONE_LINER = "curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh -s -- --cli-only";

/** The same from a machine with a checkout of the repo: the release's binary, pushed over ssh. */
export function checkoutInstall(box: string): string {
  return `scripts/install.sh ${box} --release`;
}

export interface Tag {
  major: number;
  minor: number;
  patch: number;
  /** The prerelease's dot-separated identifiers; none for a release. */
  pre: string[];
}

const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** A release tag (`v0.1.0`, `v0.1.0-rc2`), or null for any other build id. */
export function parseTag(id: string): Tag | null {
  const m = TAG.exec(id);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split(".") : [] };
}

const sign = (n: number) => (n < 0 ? -1 : n > 0 ? 1 : 0);
const numeric = (s: string) => /^\d+$/.test(s);

/** Runs of digits by value, other runs as text: `rc2` < `rc10`. */
function natural(a: string, b: string): number {
  const ra = a.match(/\d+|\D+/g) ?? [];
  const rb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(ra.length, rb.length); i++) {
    const x = ra[i]!;
    const y = rb[i]!;
    if (x === y) continue;
    if (numeric(x) && numeric(y)) return sign(Number(x) - Number(y));
    return x < y ? -1 : 1;
  }
  return sign(ra.length - rb.length);
}

function preIdentifier(a: string, b: string): number {
  if (numeric(a) && numeric(b)) return sign(Number(a) - Number(b));
  if (numeric(a) !== numeric(b)) return numeric(a) ? -1 : 1;
  return natural(a, b);
}

/** -1, 0 or 1 as `a` is older than, the same as, or newer than `b`. */
export function compareTags(a: Tag, b: Tag): number {
  for (const k of ["major", "minor", "patch"] as const) if (a[k] !== b[k]) return sign(a[k] - b[k]);
  if (a.pre.length === 0 || b.pre.length === 0) return sign(b.pre.length - a.pre.length);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const c = preIdentifier(a.pre[i]!, b.pre[i]!);
    if (c) return c;
  }
  return sign(a.pre.length - b.pre.length);
}

/** `~/.local/bin/shoji` as found: not there, or there with the build id it gave (null: it gave none). */
export type InstalledCli = { state: "missing" } | { state: "present"; build: string | null };

/**
 * What the app should offer, given what is installed and its own bundled build (null: it has
 * none, run from a checkout or the Nix app):
 * - `first-run`: nothing installed; `upgrade`: an older release, or one that gives no build id;
 * - `app-older`: a newer release installed; no screen, a hint to update the app;
 * - `none`: the same build, a dev build installed, or no bundled binary.
 */
export type SetupNeed =
  | { kind: "first-run"; bundled: string }
  | { kind: "upgrade"; installed: string | null; bundled: string }
  | { kind: "app-older"; installed: string; bundled: string }
  | { kind: "none" };

export function decideSetup(installed: InstalledCli, bundled: string | null): SetupNeed {
  if (bundled === null) return { kind: "none" };
  if (installed.state === "missing") return { kind: "first-run", bundled };
  if (installed.build === null) return { kind: "upgrade", installed: null, bundled };
  if (installed.build === bundled) return { kind: "none" };
  const have = parseTag(installed.build);
  const ours = parseTag(bundled);
  if (!have || !ours) return { kind: "none" };
  const c = compareTags(have, ours);
  if (c < 0) return { kind: "upgrade", installed: installed.build, bundled };
  if (c > 0) return { kind: "app-older", installed: installed.build, bundled };
  return { kind: "none" };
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
  const steps = v.steps.map((s: Record<string, unknown>, i): SetupStep => {
    const ok = typeof s === "object" && s !== null && typeof s.id === "string" && typeof s.action === "string" && ACTIONS.includes(s.action) && typeof s.path === "string" && typeof s.detail === "string" && (s.error === undefined || typeof s.error === "string");
    if (!ok) throw new Error(`install-local's report has a step it can't read (step ${i + 1})`);
    return { id: s.id as string, action: s.action as StepAction, path: s.path as string, detail: s.detail as string, ...(s.error !== undefined ? { error: s.error as string } : {}) };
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
 * What follows a setup: after a first-run that worked, a client that remembers no boxes (and
 * isn't on SHOJI_BOX) remembers `local` (`boxes`, to set) and opens its new space form.
 */
export function afterSetup(o: { kind: SetupNeed["kind"]; ok: boolean; remembered: string[] | null; override: boolean; current: string[] }): { boxes: string[] | null; openForm: string | null } {
  if (!o.ok || o.kind !== "first-run" || o.override || (o.remembered && o.remembered.length > 0)) return { boxes: null, openForm: null };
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

/** What to say about the box's shoji; null when it couldn't be asked. A dev build there is its owner's. */
export function judgeBoxCli(box: string, probe: CliProbe, expected: string | null): BoxCli | null {
  if (probe.state === "unknown") return null;
  if (probe.state === "missing") return { box, state: "missing", found: null, expected };
  const mismatch = expected !== null && probe.build !== expected && parseTag(probe.build) !== null;
  return { box, state: mismatch ? "mismatch" : "ok", found: probe.build, expected };
}
