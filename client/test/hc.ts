// Finds the pinned hc for tests and gives each test file its own isolated hc session.
// hc: $SHOJI_HC, else ~/.local/bin/herdr-core (where CI installs it, ticket 01).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { scratchHcEnv } from "../src/runtime/connect";

export function pinnedHcVersion(): string {
  const toml = readFileSync(join(import.meta.dirname, "..", "..", "mise.toml"), "utf8");
  const m = toml.match(/^HC_VERSION = "([^"]+)"$/m);
  if (!m) throw new Error("HC_VERSION missing from mise.toml");
  return m[1]!;
}

/** The pinned hc binary, or why there is none (tests then skip). */
export function findHc(): { path: string } | { missing: string } {
  const path = process.env.SHOJI_HC || join(homedir(), ".local", "bin", "herdr-core");
  const want = `hc ${pinnedHcVersion()}`;
  if (!existsSync(path)) return { missing: `no hc at ${path} (set SHOJI_HC, or run scripts/install-hc.sh)` };
  const have = execFileSync(path, ["--version"], { encoding: "utf8" }).trim();
  if (have !== want) return { missing: `${path} is ${have}, the pin is ${want}` };
  return { path };
}

/**
 * A scratch HOME, XDG dirs and HC_SESSION, so the test's core is never the developer's.
 * `stop()` stops that core and removes the directory.
 */
/**
 * A temp dir short enough for hc's socket inside it: Unix socket paths max out around 104 bytes,
 * and macOS's tmpdir() is a long /var/folders/... path, so Unix uses /tmp.
 */
export function shortTempDir(prefix: string): string {
  return mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", prefix));
}

export function scratchHc(hc: string) {
  const dir = shortTempDir("shoji-hc-");
  const env = scratchHcEnv(process.env, dir, "shoji-test");
  return {
    env,
    stop() {
      try {
        execFileSync(hc, ["server", "stop"], { env, stdio: "ignore", timeout: 10_000 });
      } catch {
        // No core was running (e.g. it never started); nothing to stop.
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
