// Where the packaged app finds its own `shoji` (electron-builder's extraResources: bin/shoji).
// Pure, no Electron; temp dirs only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { bundledShoji } from "../src/main/bundled";

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

test("a packaged app's resources hold bin/shoji: its path", () => {
  dir = mkdtempSync(join(tmpdir(), "shoji-res-"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "shoji"), "");
  expect(bundledShoji(dir)).toBe(join(dir, "bin", "shoji"));
});

test("a checkout's Electron resources have none: null", () => {
  dir = mkdtempSync(join(tmpdir(), "shoji-res-"));
  expect(bundledShoji(dir)).toBeNull();
  expect(bundledShoji("")).toBeNull();
});
