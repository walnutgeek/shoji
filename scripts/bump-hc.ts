// Moves HC_VERSION in mise.toml to the latest herdr-core release, for the weekly bump job (.github/workflows/bump.yml).
// Usage: bun run scripts/bump-hc.ts   (HERDR_RELEASES_URL points elsewhere, as for install-hc.sh)
// Prints the new version and writes `version=<it>` to $GITHUB_OUTPUT; prints nothing and leaves
// mise.toml alone when the pin is current. Never moves the pin back.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hcVersion } from "./hc-pin";

// The builds install-hc.sh picks from; a release without one of them would break that box.
const TARGETS = ["linux-x86_64", "linux-aarch64", "macos-aarch64", "macos-x86_64"];

// The version in a release manifest (core/latest.json), once it has every target.
export function latestHc(manifest: unknown): string {
  const m = manifest as { version?: unknown; targets?: Record<string, unknown> } | null;
  const version = m?.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`no version in latest.json: ${JSON.stringify(version)}`);
  }
  const missing = TARGETS.filter((t) => !m?.targets?.[t]);
  if (missing.length) throw new Error(`hc ${version} has no ${missing.join(", ")} build`);
  return version;
}

export function isNewer(a: string, b: string): boolean {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

export function withHcVersion(toml: string, version: string): string {
  const re = /^HC_VERSION = "[^"]+"$/m;
  if (!re.test(toml)) throw new Error("HC_VERSION missing from mise.toml");
  return toml.replace(re, `HC_VERSION = "${version}"`);
}

if (import.meta.main) {
  const releases = process.env.HERDR_RELEASES_URL ?? "https://releases.herdr.dev";
  const res = await fetch(`${releases}/core/latest.json`);
  if (!res.ok) throw new Error(`cannot fetch ${res.url}: ${res.status}`);
  const latest = latestHc(await res.json());
  const pinned = hcVersion();
  if (isNewer(latest, pinned)) {
    const file = join(import.meta.dir, "..", "mise.toml");
    writeFileSync(file, withHcVersion(readFileSync(file, "utf8"), latest));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${latest}\n`);
    console.log(latest);
  } else {
    console.error(`HC_VERSION ${pinned} is current (latest ${latest})`);
  }
}
