// The pinned herdr-core (hc) version, from mise.toml: the one place it lives.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function hcVersion(): string {
  const toml = readFileSync(join(import.meta.dir, "..", "mise.toml"), "utf8");
  const m = toml.match(/^HC_VERSION = "([^"]+)"$/m);
  if (!m) throw new Error("HC_VERSION missing from mise.toml");
  return m[1]!;
}
