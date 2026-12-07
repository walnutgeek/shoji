// The bun release the flake fetches (nix/bun.json) must be the one mise.toml pins: mise.toml owns the version.
// Usage: bun run scripts/bun-pin.ts            fail if nix/bun.json is for another bun than mise.toml (CI runs this)
//        bun run scripts/bun-pin.ts --update   download mise.toml's bun for each system and rewrite nix/bun.json
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The release zip the flake fetches for each Nix system: always the one `bun build --compile` treats as the host. */
export const ASSETS: Record<string, string> = {
  "x86_64-linux": "bun-linux-x64",
  "aarch64-linux": "bun-linux-aarch64",
  "x86_64-darwin": "bun-darwin-x64",
  "aarch64-darwin": "bun-darwin-aarch64",
};

export interface Pin { version: string; hashes: Record<string, string> }

export function miseBun(toml: string): string {
  const m = toml.match(/^bun = "([^"]+)"$/m);
  if (!m) throw new Error("bun missing from mise.toml");
  return m[1]!;
}

/** Why the flake's bun differs from mise.toml's, or null when it doesn't. */
export function pinProblem(toml: string, pin: Pin): string | null {
  const want = miseBun(toml);
  const fix = "run: bun run scripts/bun-pin.ts --update";
  if (pin.version !== want) return `nix/bun.json is for bun ${pin.version}, mise.toml pins ${want}; ${fix}`;
  const missing = Object.keys(ASSETS).filter((s) => !pin.hashes?.[s]);
  if (missing.length) return `nix/bun.json has no hash for ${missing.join(", ")}; ${fix}`;
  return null;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const toml = readFileSync(join(root, "mise.toml"), "utf8");
  const file = join(root, "nix", "bun.json");
  if (process.argv.includes("--update")) {
    const version = miseBun(toml);
    const hashes: Record<string, string> = {};
    for (const [system, asset] of Object.entries(ASSETS)) {
      const url = `https://github.com/oven-sh/bun/releases/download/bun-v${version}/${asset}.zip`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      // The SRI form Nix's fetchurl takes.
      hashes[system] = "sha256-" + createHash("sha256").update(new Uint8Array(await res.arrayBuffer())).digest("base64");
      console.log(`${system}: ${hashes[system]}`);
    }
    writeFileSync(file, JSON.stringify({ version, hashes }, null, 2) + "\n");
  } else {
    const problem = pinProblem(toml, JSON.parse(readFileSync(file, "utf8")));
    if (problem) { console.error(problem); process.exit(1); }
    console.log(`nix/bun.json matches mise.toml (bun ${miseBun(toml)})`);
  }
}
