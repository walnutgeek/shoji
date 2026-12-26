// The setup screen's main-process side (ticket 36): what this machine has in ~/.local/bin/shoji
// against the packaged app's own `shoji` (bundled.ts), and running that one's `install-local`
// (`--dry-run --json` for the screen's list, `--json` to set up). Which screen shows is
// `decideSetup` (setup/setup.ts), by the binary; when that is the same build, one dry run at
// start (`judgePlan`) tells whether the rest is in place, so a run that failed after copying the
// binary is offered again on the next start too. A remembered Skip hooks (the `setup.skipHooks`
// setting) is passed to that dry run. Without a bundled binary (a checkout, the Nix app) nothing
// shows and nothing runs.
//   SHOJI_BUNDLED_SHOJI  read only in a checkout (e2e; checkout-seam.ts): the binary to treat as the bundled
//                        one, since an app run from a checkout has none
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { decideSetup, judgePlan, parseReport, planNeeded, type InstalledCli, type SetupNeed, type SetupReport } from "../setup/setup";
import { bundledShoji } from "./bundled";
import { checkoutSeam } from "./checkout-seam";

/** What a run of install-local came to: its report, or why there is none. */
export interface SetupOutcome {
  report: SetupReport | null;
  error: string | null;
}

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

/** The environment a `shoji` runs with: SHOJI_BUILD_ID would make it say another build id. */
function cliEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { SHOJI_BUILD_ID: _, ...rest } = env;
  return rest;
}

function run(exe: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(exe, args, { env: cliEnv(env), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : null) : 0;
      // A non-zero exit still has its report on stdout (install-local exits 1 when a step fails).
      resolve({ code, stdout, stderr, error: err && code === null ? err.message : null });
    });
  });
}

/** A binary's `build-id`; null when it doesn't give one. */
async function buildIdOf(exe: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const r = await run(exe, ["build-id"], env, 15_000);
  const id = r.stdout.trim();
  return r.code === 0 && id ? id : null;
}

export class LocalSetup {
  /** The bundled binary, null without one. */
  readonly bundled: string | null;
  private bundledBuildP: Promise<string | null> | null = null;
  private needP: Promise<SetupNeed> | null = null;
  private running = false;

  /**
   * `packaged`: app.isPackaged. A packaged app's bundled binary is the one in its resources (none
   * in the Nix app); from a checkout, SHOJI_BUNDLED_SHOJI's when set (checkout-seam.ts), else none,
   * as Electron's own resources hold no shoji.
   */
  constructor(
    packaged: boolean,
    private readonly env: NodeJS.ProcessEnv = process.env,
    /** Whether Skip hooks was the last choice (the `setup.skipHooks` setting). */
    private readonly skipHooks: () => boolean = () => false,
  ) {
    this.bundled = checkoutSeam("SHOJI_BUNDLED_SHOJI", packaged, env) ?? bundledShoji();
  }

  /** ~/.local/bin/shoji, where install-local puts it. */
  get installedPath(): string {
    return join(this.env.HOME || homedir(), ".local", "bin", "shoji");
  }

  /**
   * Whether this machine has no shoji yet while the app could set it up (it has one of its own):
   * then the local box isn't reached until it is set up, as there is nothing there to reach.
   * Asked without running anything.
   */
  localMissing(): boolean {
    return this.bundled !== null && !existsSync(this.installedPath);
  }

  /** The bundled binary's build id (the release tag), asked once; null without one. */
  bundledBuild(): Promise<string | null> {
    this.bundledBuildP ??= this.bundled ? buildIdOf(this.bundled, this.env) : Promise.resolve(null);
    return this.bundledBuildP;
  }

  /** ~/.local/bin/shoji as it is now: missing, or its build id. */
  async installed(): Promise<InstalledCli> {
    if (!existsSync(this.installedPath)) return { state: "missing" };
    return { state: "present", build: await buildIdOf(this.installedPath, this.env) };
  }

  /** What to offer now; looked at once (at start), and again after each run. */
  need(): Promise<SetupNeed> {
    this.needP ??= (async (): Promise<SetupNeed> => {
      const bundled = await this.bundledBuild();
      // No bundled binary: ~/.local/bin is not even looked at.
      if (bundled === null) return { kind: "none" };
      const installed = await this.installed();
      if (!planNeeded(installed, bundled)) return decideSetup(installed, bundled);
      const plan = await this.plan(this.skipHooks());
      if (plan.error) console.warn(`setup: install-local --dry-run: ${plan.error}`);
      return judgePlan(bundled, plan);
    })();
    return this.needP;
  }

  private async installLocal(args: string[]): Promise<SetupOutcome> {
    if (!this.bundled) return { report: null, error: "this app has no shoji of its own to set up with" };
    const r = await run(this.bundled, ["install-local", "--json", ...args], this.env, 10 * 60_000);
    if (r.error) return { report: null, error: `cannot run ${this.bundled}: ${r.error}` };
    try {
      return { report: parseReport(r.stdout), error: null };
    } catch (e) {
      const why = r.stderr.trim() || (e as Error).message;
      return { report: null, error: why };
    }
  }

  /** What install-local would change, writing nothing. */
  plan(skipHooks = false): Promise<SetupOutcome> {
    return this.installLocal(["--dry-run", ...(skipHooks ? ["--skip-hooks"] : [])]);
  }

  /** Sets this machine up; what is installed is looked at again after. One run at a time. */
  async apply(skipHooks: boolean): Promise<SetupOutcome> {
    if (this.running) return { report: null, error: "setup is already running" };
    this.running = true;
    try {
      return await this.installLocal(skipHooks ? ["--skip-hooks"] : []);
    } finally {
      this.running = false;
      this.needP = null;
    }
  }
}
