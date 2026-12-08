// Smoke test of the built client on a scratch local hc: create a space, shell tiles in a row, a
// file put beside a terminal, a dropped line, finished and closed tiles, and the space restored
// after quitting and reopening.
// Run `bun run build` first (`bun run test:e2e` does). Linux without a display uses Chromium's
// headless ozone platform; CI runs under xvfb instead. The agent is a stand-in command.
import { mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, relay, shortTempDir } from "../test/hc";
import { launchApp, minimums, reattachAt, row, screen as screenOf, setMainSize, SHOWN_TILES, typeInto as typeIn, zoomToFit, createSpace, stopHc, appHcEnv, spineName } from "./app";

const hc = findHc();

test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let projectDir: string;
let line: ReturnType<typeof relay>;
/** The main area this spec works in, from the window it actually got. */
let mainSize = { width: 0, height: 0 };

async function launch(): Promise<void> {
  ({ app, page } = await launchApp(dir, line.transport.command, { width: 1600, height: 900 }));
  // Room for the agent and a shell side by side, and two shells stacked: derived from the
  // terminal font's cell (estimated from the font until a terminal exists, hence the margin),
  // never from a fixed window size, which a small screen (CI's macOS: 1024x679) won't grant.
  const est = await minimums(page);
  mainSize = { width: Math.ceil(row(est, 1) * 1.1), height: Math.ceil(est.height * 2.4) };
  await zoomToFit(app, page, mainSize.width, mainSize.height);
  await setMainSize(app, page, mainSize.width, mainSize.height);
  // Reopening onto existing tiles: attach them at this size, not the window's size at startup.
  if ((await tiles().count()) > 0) await reattachAt(page, mainSize.width, mainSize.height);
}

test.beforeAll(async () => {
  dir = shortTempDir("shoji-e2e-");
  // Long enough that a prompt showing the path wraps in a tile, as CI's prompts do, and that the
  // agent's first line is longer than 80 columns (xterm's size before a tile is laid out).
  projectDir = join(realpathSync(dir), "My Project with a long name that wraps around");
  mkdirSync(projectDir);
  // The app reaches hc through a relay the test can kill, standing in for a dropped ssh.
  line = relay((hc as { path: string }).path, {}, dir);
  await launch();
});

test.afterAll(async () => {
  await app?.close();
  line?.cleanup();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const tiles = () => page.locator(SHOWN_TILES);
const tileOf = (type: string, n = 0) => page.locator(`${SHOWN_TILES}[data-type=${type}]`).nth(n);

const screen = (tile: ReturnType<typeof tileOf>) => screenOf(page, tile);
const typeInto = (tile: ReturnType<typeof tileOf>, text: string) => typeIn(page, tile, text);

test("creating a space starts its agent as a pinned tile; a shell tile takes typing and its size", async () => {
  await createSpace(page, projectDir, { agent: "claude" });
  await expect(page).toHaveTitle(/my-project-with-a-long-name-that-wraps-around/);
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

  // Two tiles side by side. A narrower window can't hold both: the pinned agent auto-folds (pin
  // only makes a column fold last; the focused one never does), and the shell follows its new size.
  const id = await shell.getAttribute("data-tile-id");
  const cols = await page.evaluate((id) => window.shojiTerms[id!]!.cols, id);
  await setMainSize(app, page, Math.floor(mainSize.width * 0.8), mainSize.height);
  await expect.poll(() => page.evaluate((id) => window.shojiTerms[id!]!.cols, id)).not.toBe(cols);
  await expect(tiles().filter({ visible: true })).toHaveCount(1);
  await expect(page.getByTestId("spine")).toHaveAttribute("data-state", "auto-folded");
  const size = await page.evaluate((id) => `${window.shojiTerms[id!]!.rows} ${window.shojiTerms[id!]!.cols}`, id);
  await typeInto(shell, "stty size\n");
  await expect.poll(() => screen(shell)).toContain(`\n${size}\n`);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT });
  await setMainSize(app, page, mainSize.width, mainSize.height);
});

test("the renderer puts a file beside a tile's terminal and gets its path; over 8 MB comes back too-large", async () => {
  const key = `local/${await tileOf("shell").getAttribute("data-tile-id")}`;
  const r = await page.evaluate((key) => window.shoji.tile.put(key, "shot.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7])), key);
  expect(r).toMatchObject({ path: expect.stringMatching(/\/shot\.png$/) });
  expect([...readFileSync((r as { path: string }).path)]).toEqual([0x89, 0x50, 0x4e, 0x47, 7]);
  const big = await page.evaluate((key) => window.shoji.tile.put(key, "big.bin", new Uint8Array(8 * 1024 * 1024 + 1)), key);
  expect(big).toEqual({ error: "too-large", size: 8 * 1024 * 1024 + 1, limit: 8 * 1024 * 1024 });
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
  // Nothing to put a file beside any more.
  const key = `local/${await second.getAttribute("data-tile-id")}`;
  expect(await page.evaluate((key) => window.shoji.tile.put(key, "late.txt", new Uint8Array([1])), key)).toEqual({ error: "gone" });
});

test("close asks first while a program other than the shell runs, then ends the terminal", async () => {
  const shell = tileOf("shell");
  const id = (await shell.getAttribute("data-tile-id"))!;
  // The new shell beside it took its room (there is room for two columns): unfold it.
  if (!(await shell.isVisible())) await spineName(page, id).click();
  await expect(shell.getByTestId("tile-title")).toHaveText("shell");
  await typeInto(shell, "sleep 300\n");
  // The header, and the name on its spine when folded, say what runs in the shell, from hc's foreground events.
  await expect(shell.getByTestId("tile-title")).toHaveText("shell · sleep");
  await shell.getByTestId("fold").click();
  await expect(spineName(page, id)).toContainText("shell · sleep");
  await spineName(page, id).click();
  await expect(shell).toBeVisible();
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

  await expect(page).toHaveTitle(/my-project-with-a-long-name-that-wraps-around/);
  await expect(tiles()).toHaveCount(2);
  const agent = tileOf("agent");
  expect(await agent.getAttribute("data-tile-id")).toBe(agentId);
  await expect(agent.locator("header")).toContainText("pinned");
  // hc's first paint, at the tile's width now: a narrower tile (a small screen's) gets the line as hard rows.
  await expect.poll(async () => (await screen(agent)).replace(/\n/g, "")).toContain(`stand-in-agent-in-${projectDir}`);
  const finished = tileOf("shell");
  expect(await finished.getAttribute("data-tile-id")).toBe(finishedId);
  await expect(finished.getByTestId("status")).toHaveText("exited 7");
  await expect.poll(() => screen(finished)).toContain("exit 7"); // its last screen

  // A finished tile closes without asking.
  await finished.getByTestId("close").click();
  await expect(tiles()).toHaveCount(1);
  await expect(page.getByTestId("confirm")).toHaveCount(0);
});
