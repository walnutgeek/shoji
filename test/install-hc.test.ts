import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hcVersion } from "../scripts/hc-pin";
import { compareHcVersions, hcNewer } from "../src/install-local";

// scripts/install-hc.sh against a fake release service: no network, never the real HOME.
const SCRIPT = join(import.meta.dir, "..", "scripts", "install-hc.sh");
const TARGETS = ["linux-x86_64", "linux-aarch64", "macos-aarch64", "macos-x86_64"];
let work: string;
let server: ReturnType<typeof Bun.serve>;
const releases: Record<string, { manifest: string; archive: string }> = {};

// A stand-in herdr-core: reports its version and swaps itself on `update --from`, logging each call.
function fakeCore(version: string) {
  return `#!/bin/sh
log="$(dirname "$0")/core.log"
case "$1" in
  --version) echo "hc ${version}" ;;
  update) echo "update $2 $3" >> "$log"; cp "$3" "$0.swap" && mv -f "$0.swap" "$0" ;;
  *) echo "unexpected: $*" >> "$log"; exit 9 ;;
esac
`;
}

async function release(version: string, opts: { badSum?: boolean } = {}) {
  const dir = mkdtempSync(join(work, "rel-"));
  writeFileSync(join(dir, "herdr-core"), fakeCore(version));
  chmodSync(join(dir, "herdr-core"), 0o755);
  const tar = Bun.spawnSync(["tar", "-czf", join(dir, "a.tgz"), "-C", dir, "herdr-core"]);
  expect(tar.exitCode).toBe(0);
  const archive = join(dir, "a.tgz");
  const sha = opts.badSum ? "0".repeat(64) : new Bun.CryptoHasher("sha256").update(readFileSync(archive)).digest("hex");
  const targets = Object.fromEntries(TARGETS.map((t) => [t, { url: `${base()}/core/${version}/herdr-core-${t}.tar.gz`, sha256: sha }]));
  releases[version] = { manifest: JSON.stringify({ version, generation: 1, notes: "", targets }, null, 2), archive };
}

const base = () => `http://127.0.0.1:${server.port}`;

// Async: the fake release service runs in this process, so a sync spawn would starve it.
async function install(home: string, version: string, env: Record<string, string> = {}) {
  const p = Bun.spawn(["sh", SCRIPT, version], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, HERDR_RELEASES_URL: base(), ...env },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

const binDir = (home: string) => join(home, ".local", "bin");
const coreVersion = (home: string) => Bun.spawnSync([join(binDir(home), "herdr-core"), "--version"]).stdout.toString().trim();
const coreLog = (home: string) => (existsSync(join(binDir(home), "core.log")) ? readFileSync(join(binDir(home), "core.log"), "utf8") : "");

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "shoji-hc-"));
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const m = new URL(req.url).pathname.match(/^\/core\/([^/]+)\/(manifest\.json|herdr-core-.+\.tar\.gz)$/);
      const rel = m && releases[m[1]!];
      if (!rel) return new Response("not found", { status: 404 });
      return new Response(m![2] === "manifest.json" ? rel.manifest : Bun.file(rel.archive));
    },
  });
  await release("0.1.21");
  await release("0.1.22");
  await release("0.1.23", { badSum: true });
});

afterAll(() => {
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
});

test("the pin is read from mise.toml", () => {
  expect(hcVersion()).toMatch(/^\d+\.\d+\.\d+$/);
});

test("installs the pinned hc into ~/.local/bin with an hc link", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "0.1.21");
  expect(r.code).toBe(0);
  expect(coreVersion(home)).toBe("hc 0.1.21");
  expect(readlinkSync(join(binDir(home), "hc"))).toBe("herdr-core");
  expect(coreLog(home)).toBe("");
});

test("re-running with the pin unchanged leaves hc alone", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "0.1.21")).code).toBe(0);
  const before = statSync(join(binDir(home), "herdr-core")).mtimeMs;
  const r = await install(home, "0.1.21");
  expect(r.code).toBe(0);
  expect(r.out).toContain("already");
  expect(statSync(join(binDir(home), "herdr-core")).mtimeMs).toBe(before);
  expect(coreLog(home)).toBe("");
});

test("bumping the pin upgrades through hc update --from", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "0.1.21")).code).toBe(0);
  const r = await install(home, "0.1.22");
  expect(r.code).toBe(0);
  expect(coreVersion(home)).toBe("hc 0.1.22");
  expect(coreLog(home)).toMatch(/^update --from \S+herdr-core\n$/);
});

test("a checksum mismatch installs nothing", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "0.1.23");
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum");
  expect(existsSync(join(binDir(home), "herdr-core"))).toBe(false);
});

test("an unknown version fails without touching an installed hc", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "0.1.21")).code).toBe(0);
  const r = await install(home, "9.9.9");
  expect(r.code).not.toBe(0);
  expect(coreVersion(home)).toBe("hc 0.1.21");
});

test("HC_INSTALL_DIR overrides where it goes", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const dir = join(work, "elsewhere");
  mkdirSync(dir);
  expect((await install(home, "0.1.21", { HC_INSTALL_DIR: dir })).code).toBe(0);
  expect(existsSync(join(dir, "herdr-core"))).toBe(true);
  expect(existsSync(binDir(home))).toBe(false);
});

test("an hc newer than the pin is left alone, not downgraded, and that's no failure", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "0.1.22")).code).toBe(0);
  const r = await install(home, "0.1.21");
  expect(r.code).toBe(0);
  expect(r.out.trim()).toBe("hc 0.1.22 is newer than the pin 0.1.21; left alone");
  expect(coreVersion(home)).toBe("hc 0.1.22");
  expect(coreLog(home)).toBe("");
});

test("its newer-than-the-pin compare and wording are install-local's", () => {
  // install-local plans the hc step without running the script; the two must not drift.
  const awk = readFileSync(SCRIPT, "utf8").match(/awk -v a="\$have" -v b="\$version" '([^']*)'/)?.[1];
  expect(awk).toBeDefined();
  const pairs = [["0.1.22", "0.1.21"], ["0.1.21", "0.1.22"], ["0.1.21", "0.1.21"], ["1.0.0", "0.9.9"], ["0.10.0", "0.9.0"],
    ["0.1.21-rc1", "0.1.21"], ["0.2", "0.1.9"], ["0.1.9", "0.2"]];
  for (const [a, b] of pairs) {
    const newer = Bun.spawnSync(["awk", "-v", `a=${a}`, "-v", `b=${b}`, awk!]).exitCode === 0;
    expect([a, b, newer]).toEqual([a!, b!, compareHcVersions(a!, b!) > 0]);
  }
  expect(hcNewer("0.1.22", "0.1.21")).toBe("hc 0.1.22 is newer than the pin 0.1.21; left alone");
});
