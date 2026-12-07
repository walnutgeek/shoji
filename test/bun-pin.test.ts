import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ASSETS, miseBun, pinProblem } from "../scripts/bun-pin";

const MISE = `[tools]\nbun = "1.4.4"\n\n[env]\nHC_VERSION = "0.1.21"\n`;
const HASHES = Object.fromEntries(Object.keys(ASSETS).map((s) => [s, "sha256-x"]));

test("reads the bun version from mise.toml", () => {
  expect(miseBun(MISE)).toBe("1.4.4");
  expect(() => miseBun("[tools]\n")).toThrow(/bun/);
});

test("a pin for mise.toml's bun with every system's hash is fine", () => {
  expect(pinProblem(MISE, { version: "1.4.4", hashes: HASHES })).toBeNull();
});

test("a pin for another bun is a problem, naming both versions and the fix", () => {
  const p = pinProblem(MISE, { version: "1.4.3", hashes: HASHES });
  expect(p).toContain("1.4.3");
  expect(p).toContain("1.4.4");
  expect(p).toContain("--update");
});

test("a missing system's hash is a problem", () => {
  const { "x86_64-darwin": _, ...some } = HASHES;
  expect(pinProblem(MISE, { version: "1.4.4", hashes: some })).toContain("x86_64-darwin");
});

test("the committed nix/bun.json matches mise.toml", () => {
  const root = join(import.meta.dir, "..");
  const pin = JSON.parse(readFileSync(join(root, "nix", "bun.json"), "utf8"));
  expect(pinProblem(readFileSync(join(root, "mise.toml"), "utf8"), pin)).toBeNull();
});
