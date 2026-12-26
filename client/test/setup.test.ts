// The setup screen's logic (ticket 36): which builds are older, whether the screen shows, the
// install-local report it lists, what follows a first-run setup, and what an ssh box's shoji
// needs. Pure: no Electron, DOM or hc.
import { describe, expect, test } from "vitest";
import { afterSetup, decideSetup, judgeBoxCli, judgePlan, linkSaysMissing, parseReport, planNeeded, probeResult, stepVerb, type SetupReport } from "../src/setup/setup";

describe("whether the setup screen shows", () => {
  const BUNDLED = "v0.1.0-rc3";

  test("never without a bundled binary (a checkout, the Nix app), whatever is installed", () => {
    expect(decideSetup({ state: "missing" }, null)).toEqual({ kind: "none" });
    expect(decideSetup({ state: "present", build: "v0.0.1" }, null)).toEqual({ kind: "none" });
  });

  test("no ~/.local/bin/shoji: the first-run screen", () => {
    expect(decideSetup({ state: "missing" }, BUNDLED)).toEqual({ kind: "first-run", bundled: BUNDLED });
  });

  test("an older release installed: the upgrade screen, from that release", () => {
    expect(decideSetup({ state: "present", build: "v0.1.0-rc2" }, "v0.1.0-rc10")).toEqual({ kind: "upgrade", installed: "v0.1.0-rc2", bundled: "v0.1.0-rc10" });
    expect(decideSetup({ state: "present", build: "v0.1.0-rc2" }, BUNDLED)).toEqual({ kind: "upgrade", installed: "v0.1.0-rc2", bundled: BUNDLED });
    expect(decideSetup({ state: "present", build: "v0.1.0-rc3" }, "v0.1.0")).toEqual({ kind: "upgrade", installed: "v0.1.0-rc3", bundled: "v0.1.0" });
  });

  test("an installed shoji that gives no build id (broken, or from before build-id): the upgrade screen", () => {
    expect(decideSetup({ state: "present", build: null }, BUNDLED)).toEqual({ kind: "upgrade", installed: null, bundled: BUNDLED });
  });

  test("the same build: no screen", () => {
    expect(decideSetup({ state: "present", build: BUNDLED }, BUNDLED)).toEqual({ kind: "none" });
  });

  test("a newer release installed: no screen, the hint that this app is older", () => {
    expect(decideSetup({ state: "present", build: "v0.1.0" }, BUNDLED)).toEqual({ kind: "app-older", installed: "v0.1.0", bundled: BUNDLED });
    expect(decideSetup({ state: "present", build: "v0.2.0-rc1" }, "v0.1.5")).toEqual({ kind: "app-older", installed: "v0.2.0-rc1", bundled: "v0.1.5" });
  });

  test("a checkout build after an older release (its tag before the +): the upgrade screen", () => {
    const b = "v0.1.0-rc2+3-8ea5bcd-dirty-20261226T101500Z";
    expect(decideSetup({ state: "present", build: b }, BUNDLED)).toEqual({ kind: "upgrade", installed: b, bundled: BUNDLED });
  });

  test("a checkout build at or after this app's release: no screen, it is yours", () => {
    expect(decideSetup({ state: "present", build: "v0.1.0-rc3+0-8ea5bcd-20261226T101500Z" }, BUNDLED)).toEqual({ kind: "none" });
    expect(decideSetup({ state: "present", build: "v0.1.0-rc3+12-8ea5bcd-20261226T101500Z" }, BUNDLED)).toEqual({ kind: "none" });
    expect(decideSetup({ state: "present", build: "v0.2.0+1-8ea5bcd-20261226T101500Z" }, BUNDLED)).toEqual({ kind: "none" });
  });

  test("a checkout build from before build ids had a tag (commit-time): older than any release, the upgrade screen", () => {
    for (const b of ["1f3916f-20261224T193522Z", "1f3916f-dirty-20261224T193522Z", "nogit-20261224T193522Z"]) {
      expect(decideSetup({ state: "present", build: b }, BUNDLED)).toEqual({ kind: "upgrade", installed: b, bundled: BUNDLED });
    }
  });

  test("dev (run from source), or a build id of no known shape: no screen", () => {
    expect(decideSetup({ state: "present", build: "dev" }, BUNDLED)).toEqual({ kind: "none" });
    expect(decideSetup({ state: "present", build: "my-own-build" }, BUNDLED)).toEqual({ kind: "none" });
  });

  test("a bundled binary that isn't a release (a test build): only a missing shoji shows the screen", () => {
    expect(decideSetup({ state: "missing" }, "abc-123")).toEqual({ kind: "first-run", bundled: "abc-123" });
    expect(decideSetup({ state: "present", build: "v0.1.0" }, "abc-123")).toEqual({ kind: "none" });
  });
});

describe("a setup that didn't finish (the same build installed)", () => {
  const BUNDLED = "v0.1.0";
  const step = (id: string, action: string, error?: string) => ({ id, action, path: `/h/${id}`, detail: id, ...(error ? { error } : {}) });
  const report = (steps: ReturnType<typeof step>[]) => ({ report: { format: 1 as const, dryRun: true, build: BUNDLED, hc: "0.1.23", changed: false, ok: true, steps, notes: [] } as SetupReport, error: null });

  test("only the same release build installed asks install-local's dry run", () => {
    expect(planNeeded({ state: "present", build: BUNDLED }, BUNDLED)).toBe(true);
    // Each of these is decided by the binary alone: no dry run.
    expect(planNeeded({ state: "missing" }, BUNDLED)).toBe(false);
    expect(planNeeded({ state: "present", build: null }, BUNDLED)).toBe(false);
    expect(planNeeded({ state: "present", build: "v0.0.9" }, BUNDLED)).toBe(false);
    expect(planNeeded({ state: "present", build: "v0.2.0" }, BUNDLED)).toBe(false);
    expect(planNeeded({ state: "present", build: "1f3916f-20261224T193522Z" }, BUNDLED)).toBe(false);
    expect(planNeeded({ state: "present", build: "dev" }, BUNDLED)).toBe(false);
    expect(planNeeded({ state: "present", build: BUNDLED }, null)).toBe(false);
  });

  test("a step to create or update, or one with an error: unfinished", () => {
    expect(judgePlan(BUNDLED, report([step("binary", "none"), step("hc", "create")]))).toEqual({ kind: "unfinished", bundled: BUNDLED });
    expect(judgePlan(BUNDLED, report([step("binary", "none"), step("claude-hooks", "update")]))).toEqual({ kind: "unfinished", bundled: BUNDLED });
    expect(judgePlan(BUNDLED, report([step("binary", "none"), step("claude-hooks", "none", "cannot parse settings.json")]))).toEqual({ kind: "unfinished", bundled: BUNDLED });
  });

  test("everything in place, or skipped: nothing to do", () => {
    expect(judgePlan(BUNDLED, report([step("binary", "none"), step("claude-hooks", "skip"), step("pi-extension", "skip"), step("hc", "none")]))).toEqual({ kind: "none" });
  });

  test("a dry run that gave no report: nothing shown (it isn't known to be unfinished)", () => {
    expect(judgePlan(BUNDLED, { report: null, error: "cannot run it" })).toEqual({ kind: "none" });
  });
});

const STEPS = [
  { id: "binary", action: "create", path: "/h/.local/bin/shoji", detail: "copy shoji v0.1.0 to ~/.local/bin/shoji" },
  { id: "show", action: "create", path: "/h/.local/bin/show", detail: "link ~/.local/bin/show to shoji" },
  { id: "skill-claude", action: "create", path: "/h/.claude/skills/shoji-kit/SKILL.md", detail: "write the shoji-kit skill to ~/.claude/skills/shoji-kit/SKILL.md" },
  { id: "skill-agents", action: "none", path: "/h/.agents/skills/shoji-kit/SKILL.md", detail: "the shoji-kit skill in ~/.agents/skills/shoji-kit/SKILL.md is current" },
  { id: "claude-hooks", action: "update", path: "/h/.claude/settings.json", detail: "claude status hooks", error: "cannot parse settings.json" },
  { id: "pi-extension", action: "skip", path: "/h/.pi/agent/extensions/shoji-status.ts", detail: "pi status extension: skipped (--skip-hooks)" },
  { id: "hc", action: "create", path: "/h/.local/bin/herdr-core", detail: "download hc 0.1.23 into ~/.local/bin/herdr-core" },
];
const REPORT = { format: 1, dryRun: true, build: "v0.1.0", hc: "0.1.23", changed: true, ok: false, steps: STEPS, notes: ["~/.local/bin is not on PATH; add it so `show` and `shoji` are found"] };

describe("the install-local report", () => {
  test("format 1 is read as it is", () => {
    expect(parseReport(JSON.stringify(REPORT))).toEqual(REPORT);
  });

  test("anything else is refused, saying why", () => {
    expect(() => parseReport("not json")).toThrow(/install-local gave no report/);
    expect(() => parseReport(JSON.stringify({ ...REPORT, format: 2 }))).toThrow(/format 2/);
    expect(() => parseReport(JSON.stringify({ ...REPORT, steps: [{ id: "binary" }] }))).toThrow(/step/);
    expect(() => parseReport(JSON.stringify({ ...REPORT, steps: [{ ...STEPS[0], action: "explode" }] }))).toThrow(/step/);
    expect(() => parseReport(JSON.stringify({ ...REPORT, notes: [1] }))).toThrow(/notes/);
  });

  test("an unknown step id (a newer install-local) is kept: the screen shows its detail as it comes", () => {
    const r = parseReport(JSON.stringify({ ...REPORT, steps: [...STEPS, { id: "later", action: "create", path: "/x", detail: "something new" }] }));
    expect(r.steps.at(-1)!.id).toBe("later");
  });

  test("each step's word, before and after, as install-local's own text report says it", () => {
    const words = (dry: boolean) => STEPS.map((s) => stepVerb(s as SetupReport["steps"][number], dry));
    expect(words(true)).toEqual(["will create", "will create", "will create", "ok", "problem", "skipped", "will create"]);
    expect(words(false)).toEqual(["created", "created", "created", "ok", "failed", "skipped", "created"]);
  });
});

describe("after a setup", () => {
  test("a first-run setup with no boxes remembered: local is remembered and its new space form opens", () => {
    expect(afterSetup({ kind: "first-run", ok: true, remembered: null, override: false, current: ["local"] })).toEqual({ boxes: ["local"], openForm: "local" });
    expect(afterSetup({ kind: "first-run", ok: true, remembered: [], override: false, current: [] })).toEqual({ boxes: ["local"], openForm: "local" });
  });

  test("finishing an unfinished first run counts as one", () => {
    expect(afterSetup({ kind: "unfinished", ok: true, remembered: null, override: false, current: ["local"] })).toEqual({ boxes: ["local"], openForm: "local" });
  });

  test("boxes already remembered, a failed setup, an upgrade, or SHOJI_BOX: nothing more", () => {
    expect(afterSetup({ kind: "first-run", ok: true, remembered: ["oma"], override: false, current: ["oma"] })).toEqual({ boxes: null, openForm: null });
    expect(afterSetup({ kind: "first-run", ok: false, remembered: null, override: false, current: ["local"] })).toEqual({ boxes: null, openForm: null });
    expect(afterSetup({ kind: "upgrade", ok: true, remembered: null, override: false, current: ["local"] })).toEqual({ boxes: null, openForm: null });
    expect(afterSetup({ kind: "first-run", ok: true, remembered: null, override: true, current: ["local"] })).toEqual({ boxes: null, openForm: null });
  });
});

describe("an ssh box's shoji", () => {
  test("the probe: a build id, missing (127), or unknown (anything else)", () => {
    expect(probeResult({ code: 0, stdout: "v0.1.0\n", stderr: "" })).toEqual({ state: "found", build: "v0.1.0" });
    expect(probeResult({ code: 127, stdout: "", stderr: "" })).toEqual({ state: "missing" });
    expect(probeResult({ code: 0, stdout: "", stderr: "" })).toEqual({ state: "unknown" });
    expect(probeResult({ code: 1, stdout: "", stderr: "boom" })).toEqual({ state: "unknown" });
    expect(probeResult({ code: null, stdout: "", stderr: "" })).toEqual({ state: "unknown" });
  });

  test("a line that can't start hc there (exit 127 from the box's shell) means shoji isn't installed either", () => {
    expect(linkSaysMissing("ssh exited (127): bash: line 1: /home/me/.local/bin/herdr-core: No such file or directory")).toBe(true);
    expect(linkSaysMissing("ssh exited (127): sh: 1: ~/.local/bin/herdr-core: not found")).toBe(true);
    expect(linkSaysMissing("ssh exited (255): ssh: connect to host oma port 22: Network is unreachable")).toBe(false);
    expect(linkSaysMissing(null)).toBe(false);
  });

  test("a checkout build there: said when it is after an older release or has no tag; at or after this app's, or dev: fine", () => {
    expect(judgeBoxCli("oma", { state: "found", build: "v0.1.0-rc5+3-8ea5bcd-20261226T101500Z" }, "v0.1.0")?.state).toBe("mismatch");
    expect(judgeBoxCli("oma", { state: "found", build: "1f3916f-20261224T193522Z" }, "v0.1.0")?.state).toBe("mismatch");
    expect(judgeBoxCli("oma", { state: "found", build: "v0.1.0+3-8ea5bcd-20261226T101500Z" }, "v0.1.0")?.state).toBe("ok");
    expect(judgeBoxCli("oma", { state: "found", build: "dev" }, "v0.1.0")?.state).toBe("ok");
    expect(judgeBoxCli("oma", { state: "found", build: "1f3916f-20261224T193522Z" }, null)?.state).toBe("ok");
  });

  test("missing: always said; a release of another build than this app's: said; no build here: fine", () => {
    expect(judgeBoxCli("oma", { state: "missing" }, null)).toEqual({ box: "oma", state: "missing", found: null, expected: null });
    expect(judgeBoxCli("oma", { state: "found", build: "v0.1.0-rc2" }, "v0.1.0")).toEqual({ box: "oma", state: "mismatch", found: "v0.1.0-rc2", expected: "v0.1.0" });
    expect(judgeBoxCli("oma", { state: "found", build: "v0.2.0" }, "v0.1.0")?.state).toBe("mismatch");
    expect(judgeBoxCli("oma", { state: "found", build: "v0.1.0" }, "v0.1.0")?.state).toBe("ok");
    expect(judgeBoxCli("oma", { state: "found", build: "v0.1.0" }, null)?.state).toBe("ok");
    expect(judgeBoxCli("oma", { state: "unknown" }, "v0.1.0")).toBeNull();
  });
});
