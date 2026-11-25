// The layout engine in the built client: minimum widths in real terminal cells, auto-fold of the
// least recently used unpinned tile when the window shrinks (terminal output not counting as use),
// the strip, unfolding from it, and this client's layout kept across a restart in its own config
// dir. Same setup as tile.spec.ts: scratch local hc, stand-in agent, headless ozone or xvfb.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import { GAP_PX, MIN_ROWS, MIN_WIDTH, TERMINAL_CHROME } from "../src/layout/limits";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, screen as screenOf, setMainSize, typeInto as typeIn, zoomToFit } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let projectDir: string;
const ids = { agent: "", s1: "", s2: "", s3: "" };

const launch = async () => ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }));

test.beforeAll(async () => {
  dir = shortTempDir("shoji-lay-");
  projectDir = join(realpathSync(dir), "proj");
  mkdirSync(projectDir);
  await launch();
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    try {
      execFileSync((hc as { path: string }).path, ["server", "stop"], { env: scratchHcEnv(process.env, join(dir, "hc")), stdio: "ignore", timeout: 10_000 });
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

const tile = (id: string) => page.locator(`[data-testid=tile][data-tile-id="${id}"]`);
const stripItem = (id: string) => page.locator(`[data-testid=strip-tile][data-tile-id="${id}"]`);
const cols = (id: string) => page.evaluate((id) => window.shojiTerms[id]!.cols, id);
const typeInto = (id: string, text: string) => typeIn(page, tile(id), text);

async function addShell(): Promise<string> {
  const before = new Set(await page.getByTestId("tile").evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id"))));
  await page.getByTestId("add-shell").click();
  await expect.poll(async () => (await page.getByTestId("tile").evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")))).filter((i) => !before.has(i))).toHaveLength(1);
  const all = await page.getByTestId("tile").evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")));
  return all.find((i) => !before.has(i))!;
}

/** Tile minimums in CSS px for the terminal font the window actually has (it differs between OSes). */
async function minimums() {
  const cell = await page.evaluate(() => window.shojiCell());
  return {
    agent: MIN_WIDTH.agent.cols * cell.width + TERMINAL_CHROME.x,
    shell: MIN_WIDTH.shell.cols * cell.width + TERMINAL_CHROME.x,
    height: MIN_ROWS * cell.height + TERMINAL_CHROME.y,
  };
}
/** Room for the agent and `shells` shell columns side by side, exactly. */
const row = (m: { agent: number; shell: number }, shells: number) => Math.ceil(m.agent + shells * (m.shell + GAP_PX));

test("tiles are at least their minimum width in real cells: agent 90 columns, shell 80", async () => {
  // Room for the agent and three shells side by side (with a margin: before any terminal exists
  // the cell is estimated from the font).
  const est = await minimums();
  await zoomToFit(app, page, Math.ceil(row(est, 3) * 1.05), Math.ceil(est.height * 2.5));

  await page.getByTestId("space-dir").fill(projectDir);
  await page.getByTestId("create-space").click();
  await expect(page.getByTestId("tile")).toHaveCount(1);
  ids.agent = (await page.getByTestId("tile").getAttribute("data-tile-id")) ?? "";
  ids.s1 = await addShell();
  // Exactly the two minimums side by side.
  const m = await minimums();
  await setMainSize(app, page, row(m, 1), Math.ceil(m.height * 1.5));
  await expect(tile(ids.agent)).toBeVisible();
  await expect(tile(ids.s1)).toBeVisible();
  await expect(page.getByTestId("main")).toHaveAttribute("data-overflow", "false");
  await expect.poll(() => cols(ids.agent)).toBeGreaterThanOrEqual(90);
  await expect.poll(() => cols(ids.s1)).toBeGreaterThanOrEqual(80);
  expect(await cols(ids.agent)).toBeLessThanOrEqual(92);
  expect(await cols(ids.s1)).toBeLessThanOrEqual(82);
});

test("a smaller window auto-folds the least recently used unpinned tile, the strip shows it dimmed, and clicking it unfolds it", async () => {
  // Room for the agent and three shells side by side, but too short for two tiles stacked: each
  // new shell goes beside the focused one.
  const m = await minimums();
  const height = Math.ceil(m.height * 1.5);
  await setMainSize(app, page, row(m, 3), height);
  ids.s2 = await addShell();
  ids.s3 = await addShell();
  const columns = () => page.evaluate(() => window.shojiLayout().columns);
  await expect.poll(columns).toEqual([[ids.agent], [ids.s1], [ids.s2], [ids.s3]]);

  // s1 is used first and then keeps printing; s2 and s3 are used after it. Output is not use, so
  // s1 stays the least recently used.
  await typeInto(ids.s1, "while :; do echo tick; sleep 0.2; done\n");
  await page.waitForTimeout(1100);
  await typeInto(ids.s2, "echo two\n");
  await page.waitForTimeout(1100);
  await typeInto(ids.s3, "echo three\n");
  await page.waitForTimeout(1500);
  await expect.poll(() => screenOf(page, tile(ids.s1))).toMatch(/tick\n(.*\n)*tick/);

  // Room for only two shells beside the agent: one must fold, and it is s1 (the pinned agent and
  // the focused s3 never auto-fold).
  await setMainSize(app, page, row(m, 2) + Math.floor(m.shell / 2), height);
  await expect.poll(columns).toEqual([[ids.agent], [ids.s2], [ids.s3]]);
  await expect(tile(ids.s1)).toBeHidden();
  await expect(tile(ids.s2)).toBeVisible();
  await expect(tile(ids.s3)).toBeVisible();
  await expect(tile(ids.agent)).toBeVisible();
  await expect(stripItem(ids.s1)).toHaveAttribute("data-state", "folded");
  await expect(stripItem(ids.s2)).toHaveAttribute("data-state", "visible");
  const opacity = (id: string) => stripItem(id).evaluate((e) => Number(getComputedStyle(e).opacity));
  expect(await opacity(ids.s1)).toBeLessThan(1);
  expect(await opacity(ids.s2)).toBe(1);
  await expect(page.getByTestId("strip-tile")).toHaveCount(4);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-folded.png") });

  // Clicking it unfolds it next to the focused s3 (beside it: there is no height to stack) and
  // focuses it; that forces a fold, of s2, now the least recently used.
  await stripItem(ids.s1).click();
  await expect.poll(columns).toEqual([[ids.agent], [ids.s3], [ids.s1]]);
  await expect(tile(ids.s1)).toBeVisible();
  await expect(stripItem(ids.s1)).toHaveAttribute("data-state", "visible");
  await expect(stripItem(ids.s2)).toHaveAttribute("data-state", "folded");
  await expect(tile(ids.s2)).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(ids.s1);
  // The folded terminal kept running all along.
  const before = (await screenOf(page, tile(ids.s1))).split("tick").length;
  await expect.poll(async () => (await screenOf(page, tile(ids.s1))).split("tick").length).toBeGreaterThan(before);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-unfolded.png") });

  // A bigger window unfolds nothing.
  await setMainSize(app, page, row(m, 3), height);
  await page.waitForTimeout(300);
  await expect(stripItem(ids.s2)).toHaveAttribute("data-state", "folded");
  await expect.poll(columns).toEqual([[ids.agent], [ids.s3], [ids.s1]]);
});

test("this client's folds and focus are kept in its own config file, not the shared doc, and come back after a restart", async () => {
  const file = join(dir, "config", "local.json");
  await expect.poll(() => existsSync(file) && JSON.parse(readFileSync(file, "utf8")).spaces).toBeTruthy();
  const saved = () => Object.values(JSON.parse(readFileSync(file, "utf8")).spaces as Record<string, { folded: string[]; focus: string }>)[0]!;
  await expect.poll(() => saved().folded).toContain(ids.s2);
  expect(saved().focus).toBe(ids.s1);
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  const doc = JSON.stringify((await rt.getDoc("shoji")).value);
  rt.close();
  expect(doc).toContain(ids.s2);
  expect(doc).not.toMatch(/folded|focus|"used"|widths|badged|columns/);

  await app.close();
  await launch();
  // The window is back at its launch size, so this layout is fitted to it again; what was folded
  // stays folded and the focused tile stays.
  await expect(page.getByTestId("strip-tile")).toHaveCount(4);
  await expect(stripItem(ids.s2)).toHaveAttribute("data-state", "folded");
  await expect(tile(ids.s2)).toBeHidden();
  await expect(tile(ids.s1)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(ids.s1);
});
