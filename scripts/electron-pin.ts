// The Electron release Shoji.app is built from (nix/electron.json) must be the one the client resolves:
// client/bun.lock owns the version.
// Usage: bun run scripts/electron-pin.ts            fail if nix/electron.json is for another electron than client/bun.lock (CI runs this)
//        bun run scripts/electron-pin.ts --update   download that electron for each system and rewrite nix/electron.json
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The release zip nix/shoji-app.nix fetches for each Nix system. */
export const ASSETS: Record<string, string> = {
  "aarch64-darwin": "darwin-arm64",
  "x86_64-darwin": "darwin-x64",
};

export interface Pin { version: string; hashes: Record<string, string> }

/** The electron package bun.lock resolved (its `packages` entry, not the workspace's range). */
export function lockElectron(lock: string): string {
  const m = lock.match(/^\s*"electron": \["electron@([^"]+)"/m);
  if (!m) throw new Error("electron missing from client/bun.lock");
  return m[1]!;
}

/** Why the app's electron differs from the client's, or null when it doesn't. */
export function pinProblem(lock: string, pin: Pin): string | null {
  const want = lockElectron(lock);
  const fix = "run: bun run scripts/electron-pin.ts --update";
  if (pin.version !== want) return `nix/electron.json is for electron ${pin.version}, client/bun.lock has ${want}; ${fix}`;
  const missing = Object.keys(ASSETS).filter((s) => !pin.hashes?.[s]);
  if (missing.length) return `nix/electron.json has no hash for ${missing.join(", ")}; ${fix}`;
  return null;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const lock = readFileSync(join(root, "client", "bun.lock"), "utf8");
  const file = join(root, "nix", "electron.json");
  if (process.argv.includes("--update")) {
    const version = lockElectron(lock);
    const hashes: Record<string, string> = {};
    for (const [system, asset] of Object.entries(ASSETS)) {
      const url = `https://github.com/electron/electron/releases/download/v${version}/electron-v${version}-${asset}.zip`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      // The SRI form Nix's fetchurl takes.
      hashes[system] = "sha256-" + createHash("sha256").update(new Uint8Array(await res.arrayBuffer())).digest("base64");
      console.log(`${system}: ${hashes[system]}`);
    }
    writeFileSync(file, JSON.stringify({ version, hashes }, null, 2) + "\n");
  } else {
    const problem = pinProblem(lock, JSON.parse(readFileSync(file, "utf8")));
    if (problem) { console.error(problem); process.exit(1); }
    console.log(`nix/electron.json matches client/bun.lock (electron ${lockElectron(lock)})`);
  }
}
