// Smoke test of the built client on a scratch local hc: create a space, shell tiles in a row, a
// dropped line, finished and closed tiles, and the space restored after quitting and reopening.
// Run `bun run build` first (`bun run test:e2e` does). Linux without a display uses Chromium's
// headless ozone platform; CI runs under xvfb instead. The agent is a stand-in command.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { scratchHcEnv } from "../src/runtime/connect";
import { findHc, relay, shortTempDir } from "../test/hc";

const hc = findHc();

test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let projectDir: string;
let line: ReturnType<typeof relay>;

async function launch(): Promise<void> {
  const args = [join(import.meta.dirname, "..", "out", "main", "index.js"), `--user-data-dir=${join(dir, "electron")}`];
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) args.push("--ozone-platform=headless");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HERDR_") && !k.startsWith("HC_")) env[k] = v;
  app = await electron.launch({
    args,
    env: {
      ...env,
      SHOJI_BOX: "local",
      SHOJI_HC: line.transport.command,
      SHOJI_HC_HOME: join(dir, "hc"),
      // Keep the scratch hc across the restart test; afterAll stops it.
      SHOJI_HC_KEEP: "1",
      SHOJI_AGENTS: JSON.stringify({ claude: ["sh", "-c", "echo stand-in-agent-in-$(pwd); exec sleep 600"] }),
    },
  });
  page = await app.firstWindow();
  // Headless ozone starts the window at 1x1 until it is sized.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1200, 700));
}

test.beforeAll(async () => {
  dir = shortTempDir("shoji-e2e-");
  // Long enough that a prompt showing the path wraps in a tile, as CI's prompts do.
  projectDir = join(realpathSync(dir), "My Project with a long name that wraps");
  mkdirSync(projectDir);
  // The app reaches hc through a relay the test can kill, standing in for a dropped ssh.
  line = relay((hc as { path: string }).path, {}, dir);
  await launch();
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

const tiles = () => page.getByTestId("tile");
const tileOf = (type: string, n = 0) => page.locator(`[data-testid=tile][data-type=${type}]`).nth(n);

/** A tile's whole xterm buffer, scrollback included, with soft-wrapped rows joined into their lines. */
async function screen(tile: ReturnType<typeof tileOf>): Promise<string> {
  const id = await tile.getAttribute("data-tile-id");
  return page.evaluate((id) => {
    const b = window.shojiTerms[id!]!.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) {
      const row = b.getLine(i);
      const text = row?.translateToString(true) ?? "";
      if (row?.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join("\n");
  }, id);
}

async function typeInto(tile: ReturnType<typeof tileOf>, text: string): Promise<void> {
  await tile.locator(".term").click();
  await page.keyboard.type(text);
}

test("creating a space starts its agent as a pinned tile; a shell tile takes typing and its size", async () => {
  await page.getByTestId("space-dir").fill(projectDir);
  await page.getByTestId("space-agent").selectOption("claude");
  await page.getByTestId("create-space").click();
  await expect(page).toHaveTitle(/my-project-with-a-long-name-that-wraps/);
  await expect(tiles()).toHaveCount(1);
  const agent = tileOf("agent");
  await expect(agent.locator("header")).toContainText("pinned");
  await expect.poll(() => screen(agent)).toContain(`stand-in-agent-in-${projectDir}`);

  await page.getByTestId("add-shell").click();
  await expect(tiles()).toHaveCount(2);
  const shell = tileOf("shell");
  await expect(shell.locator("header")).not.toContainText("pinned");
  await typeInto(shell, "echo tile-$((6*7)); pwd\n");
  await expect.poll(() => screen(shell)).toMatch(/^tile-42$/m);
  expect(await screen(shell)).toContain(`\n${projectDir}\n`);

  // Two tiles share the row; shrinking the window shrinks them, and the shell follows.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 500));
  const id = await shell.getAttribute("data-tile-id");
  await expect.poll(() => page.evaluate((id) => window.shojiTerms[id!]!.cols, id)).toBeLessThan(60);
  const size = await page.evaluate((id) => `${window.shojiTerms[id!]!.rows} ${window.shojiTerms[id!]!.cols}`, id);
  await typeInto(shell, "stty size\n");
  await expect.poll(() => screen(shell)).toContain(`\n${size}\n`);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT });
});

test("a dropped line shows tiles as reconnecting, then reattaches with the screen restored", async () => {
  const shell = tileOf("shell");
  // A dropped line leaves the terminal with no viewer, and hc then resizes it to its headless
  // size (200x120) until we are back. The shell redraws its prompt on each resize, and a prompt
  // that wraps (a long path, CI's hostnames) is redrawn over the line above it: the box's real
  // screen changes. A short prompt keeps the shell's redraws off the marker, so what this checks
  // is only that hc's first paint brings back the screen.
  await typeInto(shell, "PS1='$ '\n");
  await typeInto(shell, "clear; echo before-$((40+2))\n");
  await expect.poll(() => screen(shell)).toMatch(/^before-42$/m);
  const overlay = shell.getByTestId("reconnecting");
  await expect(overlay).toBeHidden();

  line.setDown(true); // the box stays unreachable until we say, so the overlay can be seen
  line.kill();
  await expect(overlay).toBeVisible();
  await expect(tileOf("agent").getByTestId("reconnecting")).toBeVisible();
  await expect(overlay).toHaveText(/reconnecting/i);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-reconnecting.png") });
  // Wipe the tile's screen, so only hc's first paint can bring the output back.
  const id = await shell.getAttribute("data-tile-id");
  await page.evaluate((id) => window.shojiTerms[id!]!.reset(), id);
  line.setDown(false);
  await expect(overlay).toBeHidden({ timeout: 15_000 });
  await expect.poll(() => screen(shell)).toMatch(/^before-42$/m);
  await typeInto(shell, "echo after-$((50+5))\n");
  await expect.poll(() => screen(shell)).toMatch(/^after-55$/m);
});

test("a shell whose program exited stays as a tile showing the exit status", async () => {
  await page.getByTestId("add-shell").click();
  await expect(tiles()).toHaveCount(3);
  const second = tileOf("shell", 1);
  await typeInto(second, "exit 7\n"); // read by the shell once it is ready, whatever its prompt
  await expect(second.getByTestId("status")).toHaveText("exited 7");
  await expect(tiles()).toHaveCount(3);
});

test("close asks first while a program other than the shell runs, then ends the terminal", async () => {
  const shell = tileOf("shell");
  await typeInto(shell, "sleep 300\n");
  // hc samples the foreground about twice a second: give it a few samples to see `sleep`.
  await page.waitForTimeout(1500);
  await shell.getByTestId("close").click();
  await expect(shell.getByTestId("confirm")).toContainText("sleep is still running");
  await shell.getByTestId("cancel-close").click();
  await expect(shell.getByTestId("confirm")).toHaveCount(0);
  await expect(tiles()).toHaveCount(3);

  await shell.getByTestId("close").click();
  await shell.getByTestId("confirm-close").click();
  await expect(tiles()).toHaveCount(2);
});

test("after quitting and reopening, the space comes back with its tiles, screens and exit status", async () => {
  const agentId = await tileOf("agent").getAttribute("data-tile-id");
  const finishedId = await tileOf("shell").getAttribute("data-tile-id");
  await app.close(); // quitting ends no terminal
  await launch();

  await expect(page).toHaveTitle(/my-project-with-a-long-name-that-wraps/);
  await expect(tiles()).toHaveCount(2);
  const agent = tileOf("agent");
  expect(await agent.getAttribute("data-tile-id")).toBe(agentId);
  await expect(agent.locator("header")).toContainText("pinned");
  await expect.poll(() => screen(agent)).toContain(`stand-in-agent-in-${projectDir}`); // hc's first paint
  const finished = tileOf("shell");
  expect(await finished.getAttribute("data-tile-id")).toBe(finishedId);
  await expect(finished.getByTestId("status")).toHaveText("exited 7");
  await expect.poll(() => screen(finished)).toContain("exit 7"); // its last screen

  // A finished tile closes without asking.
  await finished.getByTestId("close").click();
  await expect(tiles()).toHaveCount(1);
  await expect(page.getByTestId("confirm")).toHaveCount(0);
});
