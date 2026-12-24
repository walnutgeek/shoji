// Where Shoji is installed from (shared/links.ts): one script URL, both commands built from it, and
// the same commands as scripts/install.sh's own help gives.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { BOX_INSTALL, INSTALL_SH_URL, LAPTOP_INSTALL, RELEASES_URL } from "../src/shared/links";

test("the script on main, the releases page", () => {
  expect(INSTALL_SH_URL).toBe("https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh");
  expect(RELEASES_URL).toBe("https://github.com/walnutgeek/shoji/releases");
});

test("the laptop command installs the app; the box command the CLI only", () => {
  expect(LAPTOP_INSTALL).toBe(`curl -fsSL ${INSTALL_SH_URL} | sh`);
  expect(BOX_INSTALL).toBe(`curl -fsSL ${INSTALL_SH_URL} | sh -s -- --cli-only`);
});

test("install.sh's help gives the same two commands", () => {
  const script = readFileSync(join(import.meta.dirname, "..", "..", "scripts", "install.sh"), "utf8");
  expect(script).toContain(`    ${LAPTOP_INSTALL}\n`);
  expect(script).toContain(`    ${BOX_INSTALL}\n`);
});
