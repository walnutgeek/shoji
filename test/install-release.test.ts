import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `scripts/install.sh local --release` against a fake GitHub (releases and raw source): no network,
// never the real HOME, and no bun on PATH, as on a box that has none.
const SCRIPT = join(import.meta.dir, "..", "scripts", "install.sh");
const TARGETS = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"];
let work: string;
let server: ReturnType<typeof Bun.serve>;
const releases: Record<string, { assets: Record<string, string>; source: Record<string, string> }> = {};
const LATEST = "v0.0.2";

// A stand-in shoji: reports its build and logs every other call beside itself.
const fakeShoji = (version: string) => `#!/bin/sh
case "$1" in
  build-id) echo "${version}" ;;
  *) echo "$*" >> "$(dirname "$0")/shoji.log" ;;
esac
`;

function release(version: string, opts: { badSum?: boolean } = {}) {
  const assets: Record<string, string> = {};
  for (const t of TARGETS) assets[`shoji-${t}`] = fakeShoji(version);
  const sum = (s: string) => (opts.badSum ? "0".repeat(64) : new Bun.CryptoHasher("sha256").update(s).digest("hex"));
  assets.SHA256SUMS = TARGETS.map((t) => `${sum(assets[`shoji-${t}`]!)}  shoji-${t}\n`).join("");
  const source = {
    "skills/shoji-kit/SKILL.md": `kit skill ${version}\n`,
    "scripts/install-hc.sh": `echo "hc $1" >> "$HOME/hc.log"\n`,
    "mise.toml": `[tools]\nbun = "1.4.4"\n\n[env]\nHC_VERSION = "0.1.${version.slice(-1)}"\n`,
  };
  releases[version] = { assets, source };
}

const base = () => `http://127.0.0.1:${server.port}`;

// Async: the fake GitHub runs in this process, so a sync spawn would starve it.
async function install(home: string, ...args: string[]) {
  const p = Bun.spawn(["bash", SCRIPT, "local", ...args], {
    env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home,
      SHOJI_RELEASES_URL: `${base()}/releases`, SHOJI_SOURCE_URL: `${base()}/raw`,
    },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

const bin = (home: string, name = "shoji") => join(home, ".local", "bin", name);
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "shoji-release-"));
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/releases/latest") return Response.redirect(`${base()}/releases/tag/${LATEST}`, 302);
      if (path.startsWith("/releases/tag/")) return new Response("release page");
      let m = path.match(/^\/releases\/download\/([^/]+)\/([^/]+)$/);
      if (m) {
        const body = releases[m[1]!]?.assets[m[2]!];
        return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
      }
      m = path.match(/^\/raw\/([^/]+)\/(.+)$/);
      const body = m && releases[m[1]!]?.source[m[2]!];
      return body == null ? new Response("not found", { status: 404 }) : new Response(body);
    },
  });
  release("v0.0.1");
  release(LATEST);
  release("v0.0.3", { badSum: true });
});

afterAll(() => {
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
});

test("a release installs the binary, show, the tag's kit skill and hc pin, and runs the installers", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "--release", "v0.0.1");
  expect(r.code).toBe(0);
  expect(Bun.spawnSync([bin(home), "build-id"]).stdout.toString().trim()).toBe("v0.0.1");
  expect(readlinkSync(bin(home, "show"))).toBe("shoji");
  expect(read(join(home, ".claude/skills/shoji-kit/SKILL.md"))).toBe("kit skill v0.0.1\n");
  expect(read(join(home, ".agents/skills/shoji-kit/SKILL.md"))).toBe("kit skill v0.0.1\n");
  expect(read(bin(home, "shoji.log"))).toBe("install-claude-hooks\ninstall-pi-extension\n");
  expect(read(join(home, "hc.log"))).toBe("hc 0.1.1\n");
  expect(r.out).toMatch(/installed shoji v0\.0\.1 \((linux|darwin)-(x64|arm64)\)/);
});

test("--release alone installs the latest release", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "--release");
  expect(r.code).toBe(0);
  expect(Bun.spawnSync([bin(home), "build-id"]).stdout.toString().trim()).toBe(LATEST);
});

test("a second run of the same release leaves the binary alone", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "--release", LATEST)).code).toBe(0);
  const before = statSync(bin(home));
  const r = await install(home, "--release", LATEST);
  expect(r.code).toBe(0);
  expect(r.out).toContain("already installed");
  const after = statSync(bin(home));
  expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
});

test("a newer release replaces the binary", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "--release", "v0.0.1")).code).toBe(0);
  expect((await install(home, "--release", LATEST)).code).toBe(0);
  expect(Bun.spawnSync([bin(home), "build-id"]).stdout.toString().trim()).toBe(LATEST);
  expect(read(join(home, ".claude/skills/shoji-kit/SKILL.md"))).toBe(`kit skill ${LATEST}\n`);
});

test("a checksum mismatch installs nothing", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "--release", "v0.0.3");
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch");
  expect(existsSync(bin(home))).toBe(false);
  expect(existsSync(join(home, ".claude"))).toBe(false);
});

test("an unknown release fails without touching the installed one", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "--release", "v0.0.1")).code).toBe(0);
  const r = await install(home, "--release", "v9.9.9");
  expect(r.code).not.toBe(0);
  expect(Bun.spawnSync([bin(home), "build-id"]).stdout.toString().trim()).toBe("v0.0.1");
});

test("--help prints the usage", async () => {
  const p = Bun.spawnSync(["bash", SCRIPT, "--help"]);
  expect(p.exitCode).toBe(0);
  expect(p.stdout.toString()).toContain("--release [vX.Y.Z]");
});
