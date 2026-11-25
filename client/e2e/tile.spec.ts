// Smoke test of the built client: one window, one terminal tile on a scratch local hc.
// Run `bun run build` first (`bun run test:e2e` does). Linux without a display uses
// Chromium's headless ozone platform; CI runs under xvfb instead.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { scratchHcEnv } from "../src/runtime/connect";
import { findHc, relay, shortTempDir } from "../test/hc";

const hc = findHc();

test.skip("missing" in hc, "missing" in hc ? hc.missing : "");

let app: ElectronApplication;
let page: Page;
let dir: string;
let line: ReturnType<typeof relay>;

test.beforeAll(async () => {
  dir = shortTempDir("shoji-e2e-");
  // The app reaches hc through a relay the test can kill, standing in for a dropped ssh.
  line = relay((hc as { path: string }).path, {}, dir);
  const args = [join(import.meta.dirname, "..", "out", "main", "index.js"), `--user-data-dir=${join(dir, "electron")}`];
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) args.push("--ozone-platform=headless");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HERDR_") && !k.startsWith("HC_")) env[k] = v;
  app = await electron.launch({
    args,
    env: { ...env, SHOJI_BOX: "local", SHOJI_HC: line.transport.command, SHOJI_HC_HOME: join(dir, "hc") },
  });
  page = await app.firstWindow();
});

test.afterAll(async () => {
  await app?.close();
  line?.cleanup();
  if (dir) {
    try {
      execFileSync((hc as { path: string }).path, ["server", "stop"], { env: scratchHcEnv(process.env, join(dir, "hc")), stdio: "ignore", timeout: 10_000 });
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The tile's whole xterm buffer, scrollback included. */
function screen(): Promise<string> {
  return page.evaluate(() => {
    const b = window.shojiTerm!.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  });
}

test("the tile shows a shell from hc, takes typing, and follows the window size", async () => {
  await expect(page).toHaveTitle(/local\/t\d+/);
  // Headless ozone starts the window at 1x1 until it is sized, which also exercises resize.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1000, 700));
  await expect.poll(() => page.evaluate(() => window.shojiTerm!.cols)).toBeGreaterThan(80);
  await page.keyboard.type("echo tile-$((6*7))\n");
  await expect.poll(screen).toMatch(/^tile-42$/m);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(700, 500));
  await expect.poll(() => page.evaluate(() => window.shojiTerm!.cols)).toBeLessThan(90);
  const size = await page.evaluate(() => `${window.shojiTerm!.rows} ${window.shojiTerm!.cols}`);
  await page.keyboard.type("stty size\n");
  await expect.poll(screen).toContain(`\n${size}\n`);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT });
});

test("a dropped line shows the tile as reconnecting, then reattaches with the screen restored", async () => {
  await page.keyboard.type("clear; echo before-$((40+2))\n");
  await expect.poll(screen).toMatch(/^before-42$/m);
  const overlay = page.getByTestId("reconnecting");
  await expect(overlay).toBeHidden();

  line.setDown(true); // the box stays unreachable until we say, so the overlay can be seen
  line.kill();
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveText(/reconnecting/i);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-reconnecting.png") });
  // Wipe the tile's screen, so only hc's first paint can bring the output back.
  await page.evaluate(() => window.shojiTerm!.reset());
  line.setDown(false);
  await expect(overlay).toBeHidden({ timeout: 15_000 });
  await expect.poll(screen).toMatch(/^before-42$/m);
  await page.keyboard.type("echo after-$((50+5))\n");
  await expect.poll(screen).toMatch(/^after-55$/m);
});
