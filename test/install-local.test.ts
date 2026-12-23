import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hcVersion } from "../scripts/hc-pin";

// `shoji install-local` from a compiled binary, in temp HOMEs (never the real one), with hc from a
// fake release service.
const ROOT = join(import.meta.dir, "..");
const PIN = hcVersion();
const SKILL = readFileSync(join(ROOT, "skills", "shoji-kit", "SKILL.md"), "utf8");
const PI_EXT = readFileSync(join(ROOT, "src", "pi", "shoji-status.ts"), "utf8");
const HC_TARGETS = ["linux-x86_64", "linux-aarch64", "macos-aarch64", "macos-x86_64"];
let work: string;
let server: ReturnType<typeof Bun.serve>;
const hcReleases: Record<string, { manifest: string; archive: string }> = {};
const builds: Record<string, string> = {};

// A stand-in herdr-core: reports its version and swaps itself on `update --from`, logging each call.
const fakeCore = (version: string) => `#!/bin/sh
log="$(dirname "$0")/core.log"
case "$1" in
  --version) echo "hc ${version}" ;;
  update) echo "update $2" >> "$log"; cp "$3" "$0.swap" && mv -f "$0.swap" "$0" ;;
  *) echo "unexpected: $*" >> "$log"; exit 9 ;;
esac
`;

async function hcRelease(version: string) {
  const dir = mkdtempSync(join(work, "hc-"));
  writeFileSync(join(dir, "herdr-core"), fakeCore(version));
  chmodSync(join(dir, "herdr-core"), 0o755);
  expect(Bun.spawnSync(["tar", "-czf", join(dir, "a.tgz"), "-C", dir, "herdr-core"]).exitCode).toBe(0);
  const archive = join(dir, "a.tgz");
  const sha = new Bun.CryptoHasher("sha256").update(readFileSync(archive)).digest("hex");
  const targets = Object.fromEntries(HC_TARGETS.map((t) => [t, { url: `${base()}/core/${version}/herdr-core-${t}.tar.gz`, sha256: sha }]));
  hcReleases[version] = { manifest: JSON.stringify({ version, targets }), archive };
}

/** Compiles src/cli.ts with build id `id`, as scripts/build.ts does for the host. */
function compile(id: string): string {
  const out = join(work, `shoji-${id}`);
  const p = Bun.spawnSync(["bun", "build", "--compile", "--define", `SHOJI_BUILD=${JSON.stringify(id)}`, join(ROOT, "src", "cli.ts"), "--outfile", out], { stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`build failed: ${p.stderr}`);
  if (process.platform === "darwin") Bun.spawnSync(["codesign", "--force", "--sign", "-", out]);
  return out;
}

const base = () => `http://127.0.0.1:${server.port}`;

// Async: the fake release service runs in this process, so a sync spawn would starve it.
async function run(exe: string, home: string, ...args: string[]) {
  const p = Bun.spawn([exe, "install-local", ...args], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, HERDR_RELEASES_URL: base() },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

const bin = (home: string, name = "shoji") => join(home, ".local", "bin", name);
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const buildOf = (home: string) => Bun.spawnSync([bin(home), "build-id"], { env: { PATH: "/usr/bin:/bin" } }).stdout.toString().trim();
const coreVersion = (home: string) => Bun.spawnSync([bin(home, "herdr-core"), "--version"]).stdout.toString().trim();
const SETTINGS = (home: string) => join(home, ".claude", "settings.json");
const PI_PATH = (home: string) => join(home, ".pi", "agent", "extensions", "shoji-status.ts");

/** Every file under `dir` with its inode and mtime, to tell that nothing was written. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir, { recursive: true }) as string[]) {
    const s = statSync(join(dir, f), { throwIfNoEntry: false } as any);
    if (s) out[f] = `${s.ino}:${s.mtimeMs}:${s.size}`;
  }
  return out;
}

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "shoji-install-local-"));
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const m = new URL(req.url).pathname.match(/^\/core\/([^/]+)\/(manifest\.json|herdr-core-.+\.tar\.gz)$/);
      const rel = m && hcReleases[m[1]!];
      if (!rel) return new Response("not found", { status: 404 });
      return new Response(m![2] === "manifest.json" ? rel.manifest : Bun.file(rel.archive));
    },
  });
  await hcRelease(PIN);
  builds.b1 = compile("b1");
  builds.b2 = compile("b2");
});

afterAll(() => {
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
});

test("on a fresh HOME it installs the binary, show, the skill in both places, the hooks, the pi extension and hc", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await run(builds.b1!, home);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(buildOf(home)).toBe("b1");
  expect(statSync(bin(home)).mode & 0o777).toBe(0o755);
  expect(readlinkSync(bin(home, "show"))).toBe("shoji");
  expect(read(join(home, ".claude/skills/shoji-kit/SKILL.md"))).toBe(SKILL);
  expect(read(join(home, ".agents/skills/shoji-kit/SKILL.md"))).toBe(SKILL);
  expect(read(SETTINGS(home))).toContain("/shoji/claude-status.sh");
  expect(existsSync(join(home, ".local/share/shoji/claude-status.sh"))).toBe(true);
  expect(read(PI_PATH(home))).toBe(PI_EXT);
  expect(coreVersion(home)).toBe(`hc ${PIN}`);
  expect(readlinkSync(bin(home, "hc"))).toBe("herdr-core");
  expect(r.out).toContain("installed shoji b1");
});

test("a second run changes nothing, and says so", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await run(builds.b1!, home)).code).toBe(0);
  const before = snapshot(home);
  const r = await run(builds.b1!, home);
  expect(r.code).toBe(0);
  expect(r.out).toContain("nothing changed");
  expect(snapshot(home)).toEqual(before);

  const j = await run(builds.b1!, home, "--json");
  const report = JSON.parse(j.out);
  expect(report).toMatchObject({ format: 1, dryRun: false, build: "b1", hc: PIN, changed: false, ok: true });
  expect(report.steps.map((s: any) => s.action)).toEqual(report.steps.map(() => "none"));
  expect(snapshot(home)).toEqual(before);
});

test("the installed binary, run again, finds itself in place", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await run(builds.b1!, home)).code).toBe(0);
  const before = snapshot(home);
  const r = await run(bin(home), home);
  expect(r.code).toBe(0);
  expect(r.out).toContain("nothing changed");
  expect(snapshot(home)).toEqual(before);
});

test("a newer build replaces the binary by renaming over it, and says the gateway will follow", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await run(builds.b1!, home)).code).toBe(0);
  const ino = statSync(bin(home)).ino;
  // A gateway of the old build is running (as far as its pid file says).
  writeFileSync(join(home, ".local/share/shoji/gateway.pid"), "999999");
  const r = await run(builds.b2!, home, "--json");
  expect(r.code).toBe(0);
  const report = JSON.parse(r.out);
  expect(report.changed).toBe(true);
  expect(report.steps.find((s: any) => s.id === "binary")).toMatchObject({ action: "update", path: bin(home) });
  expect(report.steps.filter((s: any) => s.action !== "none").map((s: any) => s.id)).toEqual(["binary"]);
  expect(report.notes.join("\n")).toContain("next `show`");
  expect(buildOf(home)).toBe("b2");
  expect(statSync(bin(home)).ino).not.toBe(ino);
  expect(readdirSync(join(home, ".local/bin")).filter((f) => f.includes(".new"))).toEqual([]);
});

test("--dry-run lists each change and writes nothing", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await run(builds.b1!, home, "--dry-run", "--json");
  expect(r.code).toBe(0);
  expect(readdirSync(home)).toEqual([]);
  const report = JSON.parse(r.out);
  expect(report).toMatchObject({ format: 1, dryRun: true, build: "b1", hc: PIN, changed: true, ok: true });
  expect(report.steps.map((s: any) => [s.id, s.action])).toEqual([
    ["binary", "create"], ["show", "create"], ["skill-claude", "create"], ["skill-agents", "create"],
    ["claude-hooks", "create"], ["pi-extension", "create"], ["hc", "create"],
  ]);
  for (const s of report.steps) {
    expect(typeof s.path).toBe("string");
    expect(typeof s.detail).toBe("string");
  }

  const text = await run(builds.b1!, home, "--dry-run");
  expect(text.code).toBe(0);
  expect(text.out).toContain(bin(home).replace(home, "~"));
  expect(text.out).toContain("7 changes");
  expect(readdirSync(home)).toEqual([]);
});

test("--dry-run after an install has nothing to list", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await run(builds.b1!, home)).code).toBe(0);
  const before = snapshot(home);
  const r = await run(builds.b1!, home, "--dry-run");
  expect(r.code).toBe(0);
  expect(r.out).toContain("nothing to change");
  expect(snapshot(home)).toEqual(before);
});

test("--skip-hooks leaves claude's settings and the pi extension alone", async () => {
  const home = mkdtempSync(join(work, "home-"));
  mkdirSync(join(home, ".claude"));
  writeFileSync(SETTINGS(home), '{ "theme": "dark" }\n');
  const r = await run(builds.b1!, home, "--skip-hooks", "--json");
  expect(r.code).toBe(0);
  const report = JSON.parse(r.out);
  expect(report.steps.filter((s: any) => s.action === "skip").map((s: any) => s.id)).toEqual(["claude-hooks", "pi-extension"]);
  expect(read(SETTINGS(home))).toBe('{ "theme": "dark" }\n');
  expect(existsSync(join(home, ".pi"))).toBe(false);
  expect(existsSync(join(home, ".local/share/shoji/claude-status.sh"))).toBe(false);
  expect(buildOf(home)).toBe("b1");
  expect(read(join(home, ".claude/skills/shoji-kit/SKILL.md"))).toBe(SKILL);
});

test("an older hc is upgraded with herdr-core update --from", async () => {
  const home = mkdtempSync(join(work, "home-"));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(bin(home, "herdr-core"), fakeCore("0.0.1"));
  chmodSync(bin(home, "herdr-core"), 0o755);
  const plan = JSON.parse((await run(builds.b1!, home, "--dry-run", "--json")).out);
  expect(plan.steps.find((s: any) => s.id === "hc")).toMatchObject({ action: "update" });
  expect(plan.steps.find((s: any) => s.id === "hc").detail).toContain("0.0.1");
  const r = await run(builds.b1!, home);
  expect(r.code).toBe(0);
  expect(coreVersion(home)).toBe(`hc ${PIN}`);
  expect(read(bin(home, "core.log"))).toBe("update --from\n");
});

test("an hc newer than the pin is left alone with a note, and the install succeeds", async () => {
  const home = mkdtempSync(join(work, "home-"));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(bin(home, "herdr-core"), fakeCore("99.0.0"));
  chmodSync(bin(home, "herdr-core"), 0o755);
  // The same words as scripts/install-hc.sh's (test/install-hc.test.ts).
  const note = `hc 99.0.0 is newer than the pin ${PIN}; left alone`;
  const plan = await run(builds.b1!, home, "--dry-run", "--json");
  expect(plan.code).toBe(0);
  const report = JSON.parse(plan.out);
  expect(report.ok).toBe(true);
  const hc = report.steps.find((s: any) => s.id === "hc");
  expect(hc).toMatchObject({ action: "none", detail: note });
  expect(hc.error).toBeUndefined();
  const r = await run(builds.b1!, home);
  expect(r.code).toBe(0);
  expect(r.out).toContain(note);
  expect(r.out).toContain("installed shoji b1");
  expect(read(bin(home, "core.log"))).toBe("");
  expect(coreVersion(home)).toBe("hc 99.0.0");
  expect(buildOf(home)).toBe("b1");
  expect(read(PI_PATH(home))).toBe(PI_EXT);
});

test("run from source, it refuses: there is no binary to copy", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const p = Bun.spawnSync(["bun", join(ROOT, "src", "cli.ts"), "install-local", "--dry-run"], {
    env: { PATH: process.env.PATH!, HOME: home }, stdout: "pipe", stderr: "pipe",
  });
  expect(p.exitCode).toBe(1);
  expect(p.stderr.toString()).toContain("built binary");
  expect(existsSync(join(home, ".local"))).toBe(false);
});
