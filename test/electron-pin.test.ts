import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ASSETS, lockElectron, pinProblem } from "../scripts/electron-pin";

// The lines of client/bun.lock that matter: the workspace's range and the resolved package.
const LOCK = `{
  "workspaces": {
    "": {
      "devDependencies": {
        "electron": "^45.5.0",
        "electron-vite": "^6.0.0",
      },
    },
  },
  "packages": {
    "electron": ["electron@45.5.0", "", { "bin": { "electron": "cli.js" } }, "sha512-x"],

    "electron-vite": ["electron-vite@6.0.0", "", {}, "sha512-y"],
  }
}
`;
const HASHES = Object.fromEntries(Object.keys(ASSETS).map((s) => [s, "sha256-x"]));

test("reads the resolved electron version from bun.lock, not electron-vite's or the range", () => {
  expect(lockElectron(LOCK)).toBe("45.5.0");
  expect(() => lockElectron(`{ "packages": {} }`)).toThrow(/electron/);
});

test("a pin for the lock's electron with every system's hash is fine", () => {
  expect(pinProblem(LOCK, { version: "45.5.0", hashes: HASHES })).toBeNull();
});

test("a pin for another electron is a problem, naming both versions and the fix", () => {
  const p = pinProblem(LOCK, { version: "45.4.0", hashes: HASHES });
  expect(p).toContain("45.4.0");
  expect(p).toContain("45.5.0");
  expect(p).toContain("--update");
});

test("a missing system's hash is a problem", () => {
  const { "x86_64-darwin": _, ...some } = HASHES;
  expect(pinProblem(LOCK, { version: "45.5.0", hashes: some })).toContain("x86_64-darwin");
});

test("the committed nix/electron.json matches client/bun.lock", () => {
  const root = join(import.meta.dir, "..");
  const pin = JSON.parse(readFileSync(join(root, "nix", "electron.json"), "utf8"));
  expect(pinProblem(readFileSync(join(root, "client", "bun.lock"), "utf8"), pin)).toBeNull();
});
