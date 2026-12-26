import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `scripts/install.sh` against a fake GitHub Releases: no network, never the real HOME, and no bun on
// PATH, as on a box that has none.
// - The CLI modes (`<local|host> --release`, `--cli-only`): the setup itself is `shoji install-local`
//   (test/install-local.test.ts); here a stand-in binary logs that it was run, and from where. An ssh
//   host is this machine through a fake ssh and scp on PATH.
// - Laptop mode (no box): tiny stand-in app archives, the .tar.gz and the .zip, with a fake `uname`
//   for the OS and arch, and stand-ins for /Applications, the userns sysctl, AppArmor's directory
//   and the .deb's launcher entry.
// The script is POSIX sh, so it runs under `sh` (dash on Ubuntu; SHOJI_TEST_SH picks another).
const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "scripts", "install.sh");
const SH = process.env.SHOJI_TEST_SH ?? "sh";
const TARGETS = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"];
let work: string;
let fakeBin: string;
let unameBin: string;
let server: ReturnType<typeof Bun.serve>;
const releases: Record<string, Record<string, string | Uint8Array<ArrayBuffer>>> = {};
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
// A stand-in app executable: says which package it came from.
const fakeApp = (version: string, pkg: string) => `#!/bin/sh\necho "app ${version} ${pkg}"\n`;

// Files (all executable) into an archive, made by the system's tar or zip.
function archive(kind: "tar" | "zip", files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const dir = mkdtempSync(join(work, "pkg-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
    chmodSync(join(dir, path), 0o755);
  }
  const top = Object.keys(files)[0]!.split("/")[0]!;
  const name = kind === "tar" ? "out.tar.gz" : "out.zip"; // zip adds .zip to a name without it
  const cmd = kind === "tar" ? ["tar", "-czf", name, top] : ["zip", "-qry", name, top];
  const p = Bun.spawnSync(cmd, { cwd: dir });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr}`);
  const out = new Uint8Array(readFileSync(join(dir, name)));
  rmSync(dir, { recursive: true, force: true });
  return out;
}

function release(version: string, opts: { badSum?: boolean; fail?: boolean } = {}) {
  const ver = version.slice(1);
  const assets: Record<string, string | Uint8Array<ArrayBuffer>> = {};
  for (const t of TARGETS) assets[`shoji-${t}`] = fakeShoji(version, opts.fail);
  for (const a of ["x64", "arm64"]) {
    const top = `shoji-${ver}-linux-${a}`;
    assets[`${top}.tar.gz`] = archive("tar", {
      [`${top}/shoji-app`]: fakeApp(version, `linux-${a}`),
      [`${top}/resources/bin/shoji`]: fakeShoji(version),
    });
    // A stand-in .deb: a tarball of Shoji/, which the fake apt-get unpacks where /opt/Shoji would be.
    assets[`shoji_${ver}_${a === "x64" ? "amd64" : "arm64"}.deb`] = archive("tar", {
      "Shoji/shoji-app": fakeApp(version, `deb-${a}`),
      "Shoji/resources/bin/shoji": fakeShoji(version),
    });
    assets[`Shoji-${ver}-${a}.zip`] = archive("zip", {
      "Shoji.app/Contents/MacOS/Shoji": fakeApp(version, `darwin-${a}`),
      "Shoji.app/Contents/Resources/bin/shoji": fakeShoji(version),
    });
  }
  const sum = (s: string | Uint8Array<ArrayBuffer>) => (opts.badSum ? "0".repeat(64) : new Bun.CryptoHasher("sha256").update(s).digest("hex"));
  assets.SHA256SUMS = Object.keys(assets).map((f) => `${sum(assets[f]!)}  ${f}\n`).join("");
  releases[version] = assets;
}

const base = () => `http://127.0.0.1:${server.port}`;

type Run = { args: string[]; os?: string; piped?: boolean; shell?: string; env?: Record<string, string> };
// Async: the fake GitHub runs in this process, so a sync spawn would starve it. With `os` ("Linux
// x86_64", "Darwin arm64"), `uname` says that; `piped` gives the script on stdin, as
// `curl ... | sh -s -- <args>` does.
async function sh(home: string, o: Run) {
  const path = `${o.os ? `${unameBin}:` : ""}${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const p = Bun.spawn([o.shell ?? SH, ...(o.piped ? ["-s", "--", ...o.args] : [SCRIPT, ...o.args])], {
    env: { PATH: path, HOME: home, SHOJI_RELEASES_URL: `${base()}/releases`, ...(o.os ? { FAKE_UNAME: o.os } : {}), ...o.env },
    stdin: o.piped ? Bun.file(SCRIPT) : "ignore",
    stdout: "pipe", stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

async function install(home: string, host: string, ...args: string[]) {
  return sh(home, { args: [host, ...args] });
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
  // A machine that is $FAKE_UNAME ("Darwin arm64" and the like), with no Rosetta to ask about.
  unameBin = join(work, "unamebin");
  mkdirSync(unameBin);
  writeFileSync(join(unameBin, "uname"), `#!/bin/sh
case "$1" in -s) echo "\${FAKE_UNAME% *}" ;; -m) echo "\${FAKE_UNAME#* }" ;; *) echo "$FAKE_UNAME" ;; esac
`);
  writeFileSync(join(unameBin, "sysctl"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(unameBin, "uname"), 0o755);
  chmodSync(join(unameBin, "sysctl"), 0o755);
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

test("the README's old one-liner still works: piped into bash, `local --release`", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await sh(home, { args: ["local", "--release", "v0.0.1"], piped: true, shell: "bash" });
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(buildOf(home)).toBe("v0.0.1");
});

// --cli-only: this machine as a box, from a release.

test("--cli-only, piped into sh: the latest release's shoji, checked, then its install-local; no app", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await sh(home, { args: ["--cli-only"], piped: true });
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(buildOf(home)).toBe(LATEST);
  expect(ranFrom(home)).toEqual([expect.stringMatching(/\/shoji-(linux|darwin)-(x64|arm64)$/)]);
  expect(r.out).toMatch(/install: shoji v0\.0\.2 \((linux|darwin)-(x64|arm64)\) on this box \(local\)\n$/);
  expect(existsSync(join(home, ".local", "share", "shoji", "app"))).toBe(false);
  expect(existsSync(join(home, "Applications"))).toBe(false);

  const again = await sh(home, { args: ["--cli-only", "--version", LATEST], piped: true });
  expect(again.code).toBe(0);
  expect(again.out).toContain("nothing changed");
});

test("--cli-only with a checksum mismatch installs nothing", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await sh(home, { args: ["--cli-only", "--version", "v0.0.3"] });
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch");
  expect(readdirSync(home)).toEqual([]);
});

test("--cli-only takes no box: it sets up this machine", async () => {
  const home = mkdtempSync(join(work, "home-"));
  const r = await sh(home, { args: ["--cli-only", "box"] });
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("install.sh box --release");
});

// Laptop mode on Linux: the .tar.gz into ~/.local/share/shoji/app.

/**
 * A Linux laptop: stand-ins for the sysctl, /etc/apparmor.d, the .deb's launcher entry and
 * /opt/Shoji. With `apt`, a fake apt-get (it unpacks the stand-in .deb into /opt/Shoji's stand-in)
 * and a fake sudo, which fails with `sudo: "fail"`; both log their calls, and whether stdin had
 * anything (it mustn't: piped into sh, stdin is the rest of the script). Without, no apt-get.
 */
function linuxHome(restrict = "0", o: { apt?: boolean; sudo?: "ok" | "fail" } = {}) {
  const home = mkdtempSync(join(work, "home-"));
  const sys = mkdtempSync(join(work, "sys-"));
  writeFileSync(join(sys, "userns"), `${restrict}\n`);
  mkdirSync(join(sys, "apparmor.d"));
  const opt = join(sys, "opt", "Shoji");
  const log = join(sys, "root.log");
  const stub = (name: string, body: string) => {
    writeFileSync(join(sys, name), `#!/bin/sh\nif IFS= read -r line; then echo "stdin: $line" >> "${log}"; fi\necho "${name} $*" >> "${log}"\n${body}`);
    chmodSync(join(sys, name), 0o755);
    return join(sys, name);
  };
  const env: Record<string, string> = {
    SHOJI_USERNS_SYSCTL: join(sys, "userns"),
    SHOJI_APPARMOR_DIR: join(sys, "apparmor.d"),
    SHOJI_PACKAGED_DESKTOP: join(sys, "usr-share-applications", "shoji.desktop"),
    SHOJI_DEB_DIR: opt,
    SHOJI_APT_GET: o.apt
      ? stub("apt-get", `[ "$1 $2" = "install -y" ] || exit 3\nmkdir -p "${join(sys, "opt")}" && tar -xzf "$3" -C "${join(sys, "opt")}"\n`)
      : join(sys, "no-apt-get"),
    SHOJI_SUDO: stub("sudo", o.sudo === "fail" ? 'echo "sudo: a terminal is required to read the password" >&2\nexit 1\n' : 'exec "$@"\n'),
  };
  return { home, sys, opt, env, rootLog: () => read(log) };
}
const markerOf = (home: string) => join(home, ".config", "shoji", ".install.json");
const appDir = (home: string) => join(home, ".local", "share", "shoji", "app");
const entryOf = (home: string) => join(home, ".local", "share", "applications", "shoji.desktop");
const linux = (m: ReturnType<typeof linuxHome>, args: string[] = [], arch = "x86_64", piped = false) =>
  sh(m.home, { args, os: `Linux ${arch}`, env: m.env, piped });

test("laptop mode on Linux, piped into sh: the app in ~/.local/share/shoji/app, a launcher, an entry and the icon; not the CLI", async () => {
  const m = linuxHome();
  const r = await linux(m, [], "x86_64", true);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  const app = appDir(m.home);
  expect(read(join(app, "shoji-app"))).toContain(`app ${LATEST} linux-x64`);
  const launcher = bin(m.home, "shoji-app");
  expect(lstatSync(launcher).isSymbolicLink()).toBe(true);
  expect(readlinkSync(launcher)).toBe(join(app, "shoji-app"));
  expect(Bun.spawnSync([launcher]).stdout.toString()).toBe(`app ${LATEST} linux-x64\n`);

  const entry = read(entryOf(m.home));
  expect(entry).toContain(`Exec="${join(app, "shoji-app")}"\n`);
  expect(entry).toContain("StartupWMClass=shoji\n");
  expect(entry).toContain("Icon=shoji\n");
  expect(entry).toContain("Name=Shoji\n");
  // The script's own copy of the icon is the client's.
  expect(read(join(m.home, ".local", "share", "icons", "hicolor", "scalable", "apps", "shoji.svg")))
    .toBe(readFileSync(join(ROOT, "client", "resources", "icon.svg"), "utf8"));

  expect(r.out).toContain(`installed Shoji ${LATEST} in ${app}`);
  expect(r.out).toContain("Open Shoji to finish setting up");
  // How it was installed, for the app's update notice.
  expect(JSON.parse(read(markerOf(m.home)))).toEqual({ schema: 1, method: "curl", path: app, version: LATEST });
  // The app's setup screen runs install-local, not this.
  expect(existsSync(join(m.home, "install.log"))).toBe(false);
  expect(existsSync(bin(m.home))).toBe(false);
  // Nothing left over beside it.
  expect(readdirSync(join(m.home, ".local", "share", "shoji"))).toEqual(["app"]);
});

test("laptop mode: the marker goes where the client finds its config dir ($SHOJI_CONFIG_DIR, else $XDG_CONFIG_HOME/shoji)", async () => {
  const m = linuxHome();
  const xdg = join(m.home, "xdg-config");
  expect((await sh(m.home, { args: [], os: "Linux x86_64", env: { ...m.env, XDG_CONFIG_HOME: xdg } })).code).toBe(0);
  expect(JSON.parse(read(join(xdg, "shoji", ".install.json")))).toMatchObject({ method: "curl", path: appDir(m.home) });
  expect(existsSync(markerOf(m.home))).toBe(false);
  const own = join(m.home, "own-config");
  expect((await sh(m.home, { args: [], os: "Linux x86_64", env: { ...m.env, XDG_CONFIG_HOME: xdg, SHOJI_CONFIG_DIR: own } })).code).toBe(0);
  expect(JSON.parse(read(join(own, ".install.json")))).toMatchObject({ method: "curl", path: appDir(m.home) });
});

test("laptop mode on Linux arm64 takes the arm64 tarball, and --version picks the release", async () => {
  const m = linuxHome();
  const r = await linux(m, ["--version", "v0.0.1"], "aarch64");
  expect(r.code).toBe(0);
  expect(read(join(appDir(m.home), "shoji-app"))).toContain("app v0.0.1 linux-arm64");
});

test("laptop mode on Linux: a rerun changes nothing and says so; a newer release replaces the app and keeps shoji's state", async () => {
  const m = linuxHome();
  expect((await linux(m, ["--version", "v0.0.1"])).code).toBe(0);
  const entry = entryOf(m.home);
  const mtime = statSync(entry).mtimeMs;
  const again = await linux(m, ["--version", "v0.0.1"]);
  expect(again.code).toBe(0);
  expect(again.out).toContain("Shoji v0.0.1 is installed already");
  expect(again.out).toContain("nothing changed");
  expect(again.out).not.toMatch(/^installed /m);
  expect(statSync(entry).mtimeMs).toBe(mtime);

  // ~/.local/share/shoji is also the gateway's home: an upgrade replaces only app/.
  writeFileSync(join(m.home, ".local", "share", "shoji", "gateway.port"), "4000\n");
  writeFileSync(join(appDir(m.home), "stale-file"), "");
  const newer = await linux(m);
  expect(newer.code).toBe(0);
  expect(newer.out).toContain(`installed Shoji ${LATEST}`);
  expect(read(join(appDir(m.home), "shoji-app"))).toContain(`app ${LATEST}`);
  expect(existsSync(join(appDir(m.home), "stale-file"))).toBe(false);
  expect(read(join(m.home, ".local", "share", "shoji", "gateway.port"))).toBe("4000\n");
  expect(readdirSync(join(m.home, ".local", "share", "shoji")).sort()).toEqual(["app", "gateway.port"]);
});

test("laptop mode on Linux: a checksum mismatch installs nothing", async () => {
  const m = linuxHome();
  const r = await linux(m, ["--version", "v0.0.3"]);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch for shoji-0.0.3-linux-x64.tar.gz");
  expect(readdirSync(m.home)).toEqual([]);
});

test("laptop mode on Linux: a checksum mismatch leaves the installed app as it was", async () => {
  const m = linuxHome();
  expect((await linux(m, ["--version", "v0.0.1"])).code).toBe(0);
  const r = await linux(m, ["--version", "v0.0.3"]);
  expect(r.code).not.toBe(0);
  expect(read(join(appDir(m.home), "shoji-app"))).toContain("app v0.0.1");
});

test("laptop mode on Linux: a checkout's launcher entry (install-desktop.sh) stays, with a note", async () => {
  const m = linuxHome();
  const checkout = "[Desktop Entry]\nName=Shoji\nExec=\"/usr/bin/bun\" run start\nPath=/src/shoji/client\nStartupWMClass=shoji\n";
  mkdirSync(join(entryOf(m.home), ".."), { recursive: true });
  writeFileSync(entryOf(m.home), checkout);
  const r = await linux(m);
  expect(r.code).toBe(0);
  expect(read(entryOf(m.home))).toBe(checkout);
  expect(r.out).toContain("scripts/install-desktop.sh --remove, then run this again");
  expect(existsSync(join(appDir(m.home), "shoji-app"))).toBe(true);
});

test("laptop mode on Linux: with the .deb installed too, says this entry hides it", async () => {
  const m = linuxHome();
  mkdirSync(join(m.env.SHOJI_PACKAGED_DESKTOP, ".."), { recursive: true });
  writeFileSync(m.env.SHOJI_PACKAGED_DESKTOP, "[Desktop Entry]\n");
  const r = await linux(m);
  expect(r.code).toBe(0);
  expect(r.out).toContain(`Shoji's .deb is installed too: this entry hides its ${m.env.SHOJI_PACKAGED_DESKTOP}`);
});

test("laptop mode on Linux, user namespaces restricted, no apt: the tarball, with the .deb or the AppArmor profile to set up by hand; never --no-sandbox", async () => {
  const m = linuxHome("1");
  const r = await linux(m, [], "aarch64");
  expect(r.code).toBe(0);
  expect(r.out).toContain(`curl -fLO ${base()}/releases/download/${LATEST}/shoji_0.0.2_arm64.deb\nsudo apt install ./shoji_0.0.2_arm64.deb\n`);
  const profile = join(m.env.SHOJI_APPARMOR_DIR, "shoji-tarball");
  const mm = r.out.match(/^sudo tee (\S+) >\/dev\/null <<'PROFILE'\n([\s\S]*?)\nPROFILE\nsudo apparmor_parser -r \1$/m);
  expect(mm).not.toBeNull();
  expect(mm![1]).toBe(profile);
  // The profile names the real path: on macOS the temp dir is under /var, a link to /private/var.
  expect(mm![2]).toContain(`profile shoji-tarball "${join(realpathSync(appDir(m.home)), "shoji-app")}" flags=(unconfined) {\n  userns,`);
  expect(r.out).not.toContain("no-sandbox");
  expect(r.out.trimEnd().split("\n").at(-1)).toContain("Open Shoji to finish setting up");

  // Once the profile is in, it isn't printed again.
  writeFileSync(profile, `${mm![2]}\n`);
  const again = await linux(m, [], "aarch64");
  expect(again.out).not.toContain("apparmor");
  expect(again.out).toContain("nothing changed");
});

test("laptop mode on Linux, user namespaces restricted, with apt: the .deb, checked, then apt-get install with sudo; no tarball", async () => {
  const m = linuxHome("1", { apt: true });
  const r = await linux(m, [], "x86_64", true);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(r.out).toContain("so a tarball's sandbox can't start: installing the .deb, which sets that up, with sudo");
  // sudo, then apt-get with the downloaded .deb, and neither read the rest of the piped script.
  const calls = m.rootLog().trim().split("\n");
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatch(/^sudo \S+apt-get install -y \/\S+\/shoji_0\.0\.2_amd64\.deb$/);
  expect(calls[1]).toMatch(/^apt-get install -y \/\S+\/shoji_0\.0\.2_amd64\.deb$/);
  expect(read(join(m.opt, "shoji-app"))).toContain(`app ${LATEST} deb-x64`);
  expect(r.out).toContain(`installed Shoji ${LATEST} from the .deb in ${m.opt}`);
  expect(JSON.parse(read(markerOf(m.home)))).toEqual({ schema: 1, method: "curl", path: m.opt, version: LATEST });
  expect(existsSync(appDir(m.home))).toBe(false);
  expect(existsSync(bin(m.home, "shoji-app"))).toBe(false);
  expect(existsSync(entryOf(m.home))).toBe(false);
  expect(r.out).not.toContain("apparmor_parser");
  expect(r.out.trimEnd().split("\n").at(-1)).toBe("Open Shoji to finish setting up: from your app launcher, or run shoji-app");

  // A rerun of the same release asks for nothing.
  const again = await linux(m, [], "x86_64", true);
  expect(again.code).toBe(0);
  expect(again.out).toContain(`Shoji ${LATEST} is installed already in ${m.opt}`);
  expect(m.rootLog().trim().split("\n")).toHaveLength(2);
});

test("laptop mode on Linux: the .deb replaces a tarball install that can't start; shoji's state stays", async () => {
  const m = linuxHome("0", { apt: true });
  expect((await linux(m, ["--version", "v0.0.1"])).code).toBe(0);
  writeFileSync(join(m.home, ".local", "share", "shoji", "gateway.port"), "4000\n");
  const icon = join(m.home, ".local", "share", "icons", "hicolor", "scalable", "apps", "shoji.svg");
  expect(existsSync(icon)).toBe(true);
  writeFileSync(m.env.SHOJI_USERNS_SYSCTL!, "1\n");
  const r = await linux(m);
  expect(r.code).toBe(0);
  expect(read(join(m.opt, "shoji-app"))).toContain(`app ${LATEST} deb-x64`);
  for (const gone of [appDir(m.home), bin(m.home, "shoji-app"), entryOf(m.home), icon]) {
    expect(existsSync(gone)).toBe(false);
    expect(r.out).toContain(`removed ${gone}`);
  }
  expect(readdirSync(join(m.home, ".local", "share", "shoji"))).toEqual(["gateway.port"]);
  expect(JSON.parse(read(markerOf(m.home)))).toMatchObject({ path: m.opt, version: LATEST });
});

test("laptop mode on Linux: a tarball install its AppArmor profile lets start stays a tarball install", async () => {
  const m = linuxHome("0", { apt: true });
  expect((await linux(m, ["--version", "v0.0.1"])).code).toBe(0);
  const exe = join(realpathSync(appDir(m.home)), "shoji-app");
  writeFileSync(join(m.env.SHOJI_APPARMOR_DIR!, "shoji-tarball"), `profile shoji-tarball "${exe}" flags=(unconfined) {\n  userns,\n}\n`);
  writeFileSync(m.env.SHOJI_USERNS_SYSCTL!, "1\n");
  const r = await linux(m);
  expect(r.code).toBe(0);
  expect(read(join(appDir(m.home), "shoji-app"))).toContain(`app ${LATEST} linux-x64`);
  expect(m.rootLog()).toBe("");
  expect(existsSync(m.opt)).toBe(false);
});

test("laptop mode on Linux: when sudo can't run, nothing is installed and the commands are printed", async () => {
  const m = linuxHome("1", { apt: true, sudo: "fail" });
  const r = await linux(m, [], "aarch64", true);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain(`curl -fLO ${base()}/releases/download/${LATEST}/shoji_0.0.2_arm64.deb\nsudo apt install ./shoji_0.0.2_arm64.deb\n`);
  expect(r.err).toContain("install: the .deb isn't installed");
  expect(existsSync(m.opt)).toBe(false);
  expect(existsSync(appDir(m.home))).toBe(false);
  expect(existsSync(markerOf(m.home))).toBe(false);
});

test("laptop mode on Linux, user namespaces not restricted: no AppArmor advice", async () => {
  const m = linuxHome("0");
  const r = await linux(m);
  expect(r.out).not.toContain("apparmor");
  expect(r.out).not.toContain(".deb");
});

// Laptop mode on macOS: the .zip's Shoji.app into /Applications, else ~/Applications.

function macHome(writable = true) {
  const home = mkdtempSync(join(work, "home-"));
  const system = mkdtempSync(join(work, "Applications-"));
  if (!writable) chmodSync(system, 0o555);
  return { home, system, env: { SHOJI_SYSTEM_APPLICATIONS: system } };
}
const mac = (m: ReturnType<typeof macHome>, args: string[] = [], arch = "arm64") =>
  sh(m.home, { args, os: `Darwin ${arch}`, env: m.env });

test("laptop mode on macOS: Shoji.app into /Applications; a rerun changes nothing; a newer release replaces it", async () => {
  const m = macHome();
  const r = await mac(m, ["--version", "v0.0.1"]);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  const app = join(m.system, "Shoji.app");
  expect(read(join(app, "Contents", "MacOS", "Shoji"))).toContain("app v0.0.1 darwin-arm64");
  expect(r.out).toContain(`Open Shoji to finish setting up: open "${app}"`);
  expect(readdirSync(m.system)).toEqual(["Shoji.app"]);
  expect(existsSync(join(m.home, "Applications"))).toBe(false);
  expect(existsSync(join(m.home, "install.log"))).toBe(false);
  // Outside the bundle, whose signature a file inside would break.
  expect(JSON.parse(read(markerOf(m.home)))).toEqual({ schema: 1, method: "curl", path: app, version: "v0.0.1" });

  const again = await mac(m, ["--version", "v0.0.1"]);
  expect(again.code).toBe(0);
  expect(again.out).toContain("Shoji v0.0.1 is installed already");
  expect(again.out).toContain("nothing changed");

  writeFileSync(join(app, "Contents", "stale-file"), "");
  const newer = await mac(m);
  expect(newer.code).toBe(0);
  expect(read(join(app, "Contents", "MacOS", "Shoji"))).toContain(`app ${LATEST} darwin-arm64`);
  expect(JSON.parse(read(markerOf(m.home))).version).toBe(LATEST);
  expect(existsSync(join(app, "Contents", "stale-file"))).toBe(false);
  expect(readdirSync(m.system)).toEqual(["Shoji.app"]); // no stage dir left beside it
});

test("laptop mode on macOS x64, /Applications not writable: into ~/Applications, and found there next time", async () => {
  const m = macHome(false);
  const r = await mac(m, [], "x86_64");
  expect(r.code).toBe(0);
  const app = join(m.home, "Applications", "Shoji.app");
  expect(read(join(app, "Contents", "MacOS", "Shoji"))).toContain(`app ${LATEST} darwin-x64`);
  expect(readdirSync(m.system)).toEqual([]);

  chmodSync(m.system, 0o755); // writable now, but the app is in ~/Applications already
  const again = await mac(m, [], "x86_64");
  expect(again.out).toContain(`installed already in ${app}`);
  expect(readdirSync(m.system)).toEqual([]);
});

test("laptop mode on macOS: a checksum mismatch installs nothing", async () => {
  const m = macHome();
  const r = await mac(m, ["--version", "v0.0.3"]);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch for Shoji-0.0.3-arm64.zip");
  expect(readdirSync(m.system)).toEqual([]);
  expect(readdirSync(m.home)).toEqual([]);
});

test("laptop mode: an unknown release fails", async () => {
  const m = macHome();
  const r = await mac(m, ["--version", "v9.9.9"]);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("no release v9.9.9");
  expect(readdirSync(m.system)).toEqual([]);
});

test("--help prints the usage", async () => {
  const p = Bun.spawnSync([SH, SCRIPT, "--help"]);
  expect(p.exitCode).toBe(0);
  const out = p.stdout.toString();
  expect(out).toContain("--release [vX.Y.Z]");
  expect(out).toContain("--cli-only");
  expect(out).toContain("main/scripts/install.sh | sh -s -- --cli-only");
});
