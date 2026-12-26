// The setup screen's main-process side (main/setup.ts) against stand-in binaries in a temp HOME:
// what it offers at start, and which processes it runs to know that. The bundled shoji logs each
// call and answers install-local with the report in $FAKE_REPORT.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { LocalSetup } from "../src/main/setup";

const BUNDLED = "v0.1.0";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function script(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

const step = (id: string, action: string) => ({ id, action, path: `/h/${id}`, detail: id });
const report = (steps: ReturnType<typeof step>[]) => ({ format: 1, dryRun: true, build: BUNDLED, hc: "0.1.23", changed: steps.some((s) => s.action === "create" || s.action === "update"), ok: true, steps, notes: [] });
const DONE = report([step("binary", "none"), step("claude-hooks", "none"), step("hc", "none")]);
const NO_HC = report([step("binary", "none"), step("claude-hooks", "none"), step("hc", "create")]);
const HOOKS_SKIPPED = report([step("binary", "none"), step("claude-hooks", "skip"), step("hc", "none")]);

/** A temp HOME with `installed` as ~/.local/bin/shoji's build id (null: none there), and the bundled stand-in. */
function machine(installed: string | null, plan: object = DONE) {
  const dir = mkdtempSync(join(tmpdir(), "shoji-local-setup-"));
  dirs.push(dir);
  const home = join(dir, "home");
  const log = join(dir, "calls.log");
  writeFileSync(join(dir, "report.json"), JSON.stringify(plan));
  writeFileSync(log, "");
  const bundled = join(dir, "bundled", "shoji");
  script(bundled, `#!/bin/sh\necho "$*" >>"${log}"\ncase "$1" in build-id) echo ${BUNDLED} ;; install-local) cat "$FAKE_REPORT" ;; esac\n`);
  if (installed !== null) script(join(home, ".local", "bin", "shoji"), `#!/bin/sh\n[ "$1" = build-id ] && echo ${installed}\n`);
  const env = { PATH: "/usr/bin:/bin", HOME: home, SHOJI_BUNDLED_SHOJI: bundled, FAKE_REPORT: join(dir, "report.json") };
  const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  return { env, calls };
}

describe("what is offered at start", () => {
  test("the same build, everything in place: nothing, after one dry run", async () => {
    const m = machine(BUNDLED);
    expect(await new LocalSetup(false, m.env).need()).toEqual({ kind: "none" });
    expect(m.calls()).toEqual(["build-id", "install-local --json --dry-run"]);
  });

  test("the same build, hc missing (a run whose hc step failed): the unfinished screen", async () => {
    const m = machine(BUNDLED, NO_HC);
    expect(await new LocalSetup(false, m.env).need()).toEqual({ kind: "unfinished", bundled: BUNDLED });
  });

  test("Skip hooks remembered: the dry run skips them too, so skipped hooks bring no screen back", async () => {
    const m = machine(BUNDLED, HOOKS_SKIPPED);
    expect(await new LocalSetup(false, m.env, () => true).need()).toEqual({ kind: "none" });
    expect(m.calls()).toEqual(["build-id", "install-local --json --dry-run --skip-hooks"]);
  });

  test("first run, upgrade, a newer or a checkout build installed: decided by the binary, no dry run", async () => {
    for (const [installed, kind] of [
      [null, "first-run"],
      ["v0.0.9", "upgrade"],
      ["v0.2.0", "app-older"],
      // A checkout build from before ids had a tag: older; one after this app's release: its owner's.
      ["1f3916f-20261224T193522Z", "upgrade"],
      ["v9.0.0+1-1f3916f-20261224T193522Z", "none"],
    ] as const) {
      const m = machine(installed, NO_HC);
      expect((await new LocalSetup(false, m.env).need()).kind).toBe(kind);
      expect(m.calls()).toEqual(["build-id"]);
    }
  });

  test("no bundled binary (a checkout without the seam, a packaged app ignores it): nothing, and nothing run", async () => {
    const m = machine(BUNDLED, NO_HC);
    expect(await new LocalSetup(true, m.env).need()).toEqual({ kind: "none" });
    expect(m.calls()).toEqual([]);
  });

  test("whether ~/.local/bin/shoji is missing, asked without running anything", () => {
    const missing = machine(null);
    expect(new LocalSetup(false, missing.env).localMissing()).toBe(true);
    expect(missing.calls()).toEqual([]);
    expect(new LocalSetup(false, machine(BUNDLED).env).localMissing()).toBe(false);
    // No bundled binary: the local box is never held back.
    expect(new LocalSetup(true, machine(null).env).localMissing()).toBe(false);
  });
});
