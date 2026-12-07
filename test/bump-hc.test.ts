import { expect, test } from "bun:test";
import { isNewer, latestHc, withHcVersion } from "../scripts/bump-hc";

// scripts/bump-hc.ts: the HC_VERSION bump job's logic, without the network or the real mise.toml.
const TARGETS = ["linux-x86_64", "linux-aarch64", "macos-aarch64", "macos-x86_64"];
const manifest = (version: string, targets = TARGETS) => ({
  version,
  generation: 1,
  notes: "",
  targets: Object.fromEntries(targets.map((t) => [t, { url: `https://x/${t}.tar.gz`, sha256: "0".repeat(64) }])),
});

test("latestHc takes the version from latest.json", () => {
  expect(latestHc(manifest("0.1.23"))).toBe("0.1.23");
});

test("latestHc refuses a release missing a target install-hc.sh needs", () => {
  expect(() => latestHc(manifest("0.1.23", TARGETS.slice(0, 3)))).toThrow(/macos-x86_64/);
});

test("latestHc refuses something that isn't a version", () => {
  expect(() => latestHc(manifest("latest"))).toThrow(/version/);
  expect(() => latestHc({})).toThrow(/version/);
  expect(() => latestHc(null)).toThrow(/version/);
});

test("isNewer compares numerically, part by part", () => {
  expect(isNewer("0.1.23", "0.1.21")).toBe(true);
  expect(isNewer("0.1.10", "0.1.9")).toBe(true);
  expect(isNewer("0.2.0", "0.1.99")).toBe(true);
  expect(isNewer("0.1.21", "0.1.21")).toBe(false);
  expect(isNewer("0.1.20", "0.1.21")).toBe(false);
});

test("withHcVersion rewrites only the HC_VERSION line", () => {
  const toml = `[tools]\nbun = "1.4.4"\n\n[env]\n# The pin.\nHC_VERSION = "0.1.21"\n`;
  expect(withHcVersion(toml, "0.1.23")).toBe(toml.replace("0.1.21", "0.1.23"));
});

test("withHcVersion fails when there is no HC_VERSION line", () => {
  expect(() => withHcVersion(`[tools]\nbun = "1.4.4"\n`, "0.1.23")).toThrow(/HC_VERSION/);
});
