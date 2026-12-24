import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// scripts/install-desktop.sh's AppArmor advice, from copies of the checkout (the script and the icons),
// with a stand-in sysctl and profile directory: never the real /etc or ~/.local/share.
// The script is Linux only: it refuses to run on macOS.
const linux = test.skipIf(process.platform !== "linux");
const ROOT = join(import.meta.dir, "..");
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "shoji-desktop-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

function checkout(path: string) {
  mkdirSync(join(path, "scripts"), { recursive: true });
  cpSync(join(ROOT, "scripts", "install-desktop.sh"), join(path, "scripts", "install-desktop.sh"));
  cpSync(join(ROOT, "client", "resources"), join(path, "client", "resources"), { recursive: true });
  return path;
}

function box(restrict: string | null) {
  const dir = mkdtempSync(join(work, "box-"));
  const sysctl = join(dir, "userns");
  if (restrict !== null) writeFileSync(sysctl, `${restrict}\n`);
  mkdirSync(join(dir, "apparmor.d"));
  return { dir, sysctl, profiles: join(dir, "apparmor.d") };
}

function run(repo: string, b: ReturnType<typeof box>, ...args: string[]) {
  const p = Bun.spawnSync(["bash", join(repo, "scripts", "install-desktop.sh"), ...args], {
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: b.dir,
      XDG_DATA_HOME: join(b.dir, "share"),
      SHOJI_USERNS_SYSCTL: b.sysctl,
      SHOJI_APPARMOR_DIR: b.profiles,
      SHOJI_PACKAGED_DESKTOP: join(b.dir, "usr-share-applications", "shoji.desktop"),
    },
  });
  expect(p.exitCode).toBe(0);
  return p.stdout.toString();
}

// What pasting the printed `sudo tee` does: the heredoc's text into the profile file.
function paste(out: string, b: ReturnType<typeof box>) {
  const m = out.match(/^sudo tee (\S+) >\/dev\/null <<'PROFILE'\n([\s\S]*?)\nPROFILE\nsudo apparmor_parser -r \1$/m);
  expect(m).not.toBeNull();
  expect(m![1]).toBe(join(b.profiles, "shoji-electron"));
  writeFileSync(m![1]!, `${m![2]}\n`);
  return m![2]!;
}

linux("restricted, no profile: prints a profile for this checkout and its worktrees", () => {
  const repo = checkout(join(work, "a", "shoji"));
  const b = box("1");
  const out = run(repo, b);
  expect(out).toContain("installed");
  const profile = paste(out, b);
  expect(profile).toContain(`profile shoji-electron "${repo}{,/**}/client/node_modules/electron/dist/electron" flags=(unconfined) {`);
  expect(profile).toContain("  userns,");
  expect(profile).toStartWith("abi <abi/4.0>,");
  expect(out).not.toContain("--no-sandbox");
});

linux("once the profile is in, a rerun (or one from a worktree under the checkout) prints no advice", () => {
  const repo = checkout(join(work, "b", "shoji"));
  const b = box("1");
  paste(run(repo, b), b);
  expect(run(repo, b)).not.toContain("apparmor");
  const tree = checkout(join(repo, ".claude", "worktrees", "t1"));
  expect(run(tree, b)).not.toContain("apparmor");
});

linux("a moved checkout prints the commands again, with the new path", () => {
  const b = box("1");
  const old = checkout(join(work, "c", "shoji"));
  paste(run(old, b), b);
  const moved = join(work, "c", "shoji-moved");
  renameSync(old, moved);
  const out = run(moved, b);
  expect(paste(out, b)).toContain(`"${moved}{,/**}/`);
  // A sibling whose name starts with the old path isn't under it.
  expect(run(checkout(join(work, "c", "shoji-moved2")), b)).toContain("sudo tee");
});

linux("unrestricted or no such sysctl: no advice", () => {
  const repo = checkout(join(work, "d", "shoji"));
  expect(run(repo, box("0"))).not.toContain("apparmor");
  expect(run(repo, box(null))).not.toContain("apparmor");
});

linux("--remove prints how to remove the profile only when one is installed", () => {
  const repo = checkout(join(work, "e", "shoji"));
  const b = box("1");
  expect(run(repo, b, "--remove")).not.toContain("apparmor");
  paste(run(repo, b), b);
  const out = run(repo, b, "--remove");
  const file = join(b.profiles, "shoji-electron");
  expect(out).toContain(`sudo apparmor_parser -R ${file}\nsudo rm ${file}`);
});

linux("over the release app's entry (install.sh's laptop mode): replaces it, and says how to get it back", () => {
  const repo = checkout(join(work, "g", "shoji"));
  const b = box("0");
  const share = join(b.dir, "share");
  const app = join(share, "shoji", "app", "shoji-app");
  mkdirSync(dirname(app), { recursive: true });
  writeFileSync(app, "#!/bin/sh\n", { mode: 0o755 });
  mkdirSync(join(share, "applications"), { recursive: true });
  writeFileSync(join(share, "applications", "shoji.desktop"), `[Desktop Entry]\nExec="${app}"\nStartupWMClass=shoji\n`);
  expect(run(repo, b)).toContain(`This replaces the launcher entry of the Shoji release in ${join(share, "shoji", "app")}`);
  expect(readFileSync(join(share, "applications", "shoji.desktop"), "utf8")).toContain("run start");
  expect(run(repo, b)).not.toContain("release");
  expect(run(repo, b, "--remove")).toContain("run install.sh again to put it back");
});

linux("with the .deb installed: says this checkout's entry, of the same name, hides the package's", () => {
  const repo = checkout(join(work, "f", "shoji"));
  const b = box("0");
  expect(run(repo, b)).not.toContain("package");
  const packaged = join(b.dir, "usr-share-applications", "shoji.desktop");
  mkdirSync(dirname(packaged));
  writeFileSync(packaged, "[Desktop Entry]\n");
  expect(run(repo, b)).toContain(`Shoji's package is installed too: this checkout's entry hides its ${packaged} until --remove.`);
  expect(run(repo, b, "--remove")).toContain(`its launcher entry (${packaged}) is the one shown again`);
});
