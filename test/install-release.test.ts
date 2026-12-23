import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `scripts/install.sh <local|host> --release` against a fake GitHub Releases: no network, never the
// real HOME, and no bun on PATH, as on a box that has none. The setup itself is `shoji install-local`
// (test/install-local.test.ts); here a stand-in binary logs that it was run, and from where.
// An ssh host is this machine through a fake ssh and scp on PATH.
const SCRIPT = join(import.meta.dir, "..", "scripts", "install.sh");
const TARGETS = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"];
let work: string;
let fakeBin: string;
let server: ReturnType<typeof Bun.serve>;
const releases: Record<string, Record<string, string>> = {};
const LATEST = "v0.0.2";

// A stand-in shoji: reports its build; `install-local` logs where it ran from and copies itself
// into ~/.local/bin, as the real one does.
const fakeShoji = (version: string, fail = false) => `#!/bin/sh
case "$1" in
  build-id) echo "${version}" ;;
  install-local)
    echo "install-local $0" >> "$HOME/install.log"
    ${fail ? 'echo "hc: something broke" >&2; exit 1' : ""}
    mkdir -p "$HOME/.local/bin"
    if cmp -s "$0" "$HOME/.local/bin/shoji"; then echo "nothing changed"; else
      cp "$0" "$HOME/.local/bin/shoji.new" && mv -f "$HOME/.local/bin/shoji.new" "$HOME/.local/bin/shoji"; echo "installed shoji ${version}"; fi ;;
  *) exit 9 ;;
esac
`;

function release(version: string, opts: { badSum?: boolean; fail?: boolean } = {}) {
  const assets: Record<string, string> = {};
  for (const t of TARGETS) assets[`shoji-${t}`] = fakeShoji(version, opts.fail);
  const sum = (s: string) => (opts.badSum ? "0".repeat(64) : new Bun.CryptoHasher("sha256").update(s).digest("hex"));
  assets.SHA256SUMS = TARGETS.map((t) => `${sum(assets[`shoji-${t}`]!)}  shoji-${t}\n`).join("");
  releases[version] = assets;
}

const base = () => `http://127.0.0.1:${server.port}`;

// Async: the fake GitHub runs in this process, so a sync spawn would starve it.
async function install(home: string, host: string, ...args: string[]) {
  const p = Bun.spawn(["bash", SCRIPT, host, ...args], {
    env: { PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, SHOJI_RELEASES_URL: `${base()}/releases` },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

const bin = (home: string, name = "shoji") => join(home, ".local", "bin", name);
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const buildOf = (home: string) => Bun.spawnSync([bin(home), "build-id"]).stdout.toString().trim();
const ranFrom = (home: string) => read(join(home, "install.log")).trim().split("\n").map((l) => l.replace(/^install-local /, ""));

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "shoji-release-"));
  // ssh and scp to "box", which is this machine with the same HOME; each call is logged.
  fakeBin = join(work, "fakebin");
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, "ssh"), `#!/bin/sh
while [ "$1" = -n ]; do shift; done
echo "ssh $1" >> "$HOME/ssh.log"; shift
cd "$HOME" && exec bash -c "$*"
`);
  writeFileSync(join(fakeBin, "scp"), `#!/bin/sh
[ "$1" = -q ] && shift
echo "scp $2" >> "$HOME/ssh.log"
cp "$1" "\${2#*:}"
`);
  chmodSync(join(fakeBin, "ssh"), 0o755);
  chmodSync(join(fakeBin, "scp"), 0o755);
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/releases/latest") return Response.redirect(`${base()}/releases/tag/${LATEST}`, 302);
      if (path.startsWith("/releases/tag/")) return new Response("release page");
      const m = path.match(/^\/releases\/download\/([^/]+)\/([^/]+)$/);
      const body = m && releases[m[1]!]?.[m[2]!];
      return body == null ? new Response("not found", { status: 404 }) : new Response(body);
    },
  });
  release("v0.0.1");
  release(LATEST);
  release("v0.0.3", { badSum: true });
  release("v0.0.4", { fail: true });
});

afterAll(() => {
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
});

test("a release is checked, then its own install-local sets the machine up", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "local", "--release", "v0.0.1");
  expect(r.code).toBe(0);
  expect(buildOf(home)).toBe("v0.0.1");
  // Run from where it was downloaded, not from ~/.local/bin.
  expect(ranFrom(home)).toEqual([expect.stringMatching(/\/shoji-(linux|darwin)-(x64|arm64)$/)]);
  expect(ranFrom(home)[0]).not.toContain(home);
  expect(r.out).toContain("installed shoji v0.0.1");
  expect(r.out).toMatch(/install: shoji v0\.0\.1 \((linux|darwin)-(x64|arm64)\) on this box \(local\)\n$/);
});

test("--release alone installs the latest release", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "local", "--release");
  expect(r.code).toBe(0);
  expect(buildOf(home)).toBe(LATEST);
});

test("a second run of the same release changes nothing", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "local", "--release", LATEST)).code).toBe(0);
  const r = await install(home, "local", "--release", LATEST);
  expect(r.code).toBe(0);
  expect(r.out).toContain("nothing changed");
});

test("a newer release replaces the binary", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "local", "--release", "v0.0.1")).code).toBe(0);
  expect((await install(home, "local", "--release", LATEST)).code).toBe(0);
  expect(buildOf(home)).toBe(LATEST);
});

test("a checksum mismatch installs nothing", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "local", "--release", "v0.0.3");
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch");
  expect(readdirSync(home)).toEqual([]);
});

test("an unknown release fails without touching the installed one", async () => {
  const home = mkdtempSync(join(work, "home-"));
  expect((await install(home, "local", "--release", "v0.0.1")).code).toBe(0);
  const r = await install(home, "local", "--release", "v9.9.9");
  expect(r.code).not.toBe(0);
  expect(buildOf(home)).toBe("v0.0.1");
});

test("a failing install-local fails the install", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "local", "--release", "v0.0.4");
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("something broke");
  expect(r.out).not.toContain("install: shoji");
});

test("over ssh: the release is uploaded to a temp dir and run there; then, in place, it is run without an upload", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "box", "--release", "v0.0.1");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(buildOf(home)).toBe("v0.0.1");
  const [first] = ranFrom(home);
  expect(first).toMatch(/\/shoji$/);
  expect(first).not.toBe(bin(home));
  expect(existsSync(first!)).toBe(false); // the temp dir is gone
  expect(read(join(home, "ssh.log"))).toContain(`scp box:${first}`);
  expect(r.out).toMatch(/\) on box box\n$/);

  writeFileSync(join(home, "ssh.log"), "");
  const again = await install(home, "box", "--release", "v0.0.1");
  expect(again.code).toBe(0);
  expect(again.out).toContain("nothing changed");
  expect(ranFrom(home)[1]).toBe(bin(home));
  expect(read(join(home, "ssh.log"))).not.toContain("scp");

  // A newer release goes up again.
  expect((await install(home, "box", "--release", LATEST)).code).toBe(0);
  expect(buildOf(home)).toBe(LATEST);
  expect(read(join(home, "ssh.log"))).toContain("scp box:");
});

test("over ssh, a failing install-local fails the install and still removes its temp dir", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await install(home, "box", "--release", "v0.0.4");
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("something broke");
  expect(existsSync(ranFrom(home)[0]!)).toBe(false);
});

test("--help prints the usage", async () => {
  const p = Bun.spawnSync(["bash", SCRIPT, "--help"]);
  expect(p.exitCode).toBe(0);
  expect(p.stdout.toString()).toContain("--release [vX.Y.Z]");
});
