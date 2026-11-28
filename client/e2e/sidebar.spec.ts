// The spaces sidebar in the built client: creating spaces (a directory completed from the box, the
// agent kind), switching by click and by key, which spaces' terminals stay attached, and a second
// client of the same box following along. Same setup as the other specs: scratch local hc,
// stand-in agents, headless ozone or xvfb, sizes derived from what the window actually got.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import type { BoxRuntime, Size } from "../src/runtime/runtime";
import type { SpaceView } from "../src/shared/api";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, openNewSpace, minimums, row, screen as screenOf, setMainSize, zoomToFit, createSpace, submitNewSpace, prefix, stopHc, appHcEnv } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

/** The size hc gives a terminal while no viewer is attached (its `headless` default). */
const HEADLESS: Size = { cols: 200, rows: 120 };

let app: ElectronApplication;
let page: Page;
let dir: string;
let root: string;
/** The test's own line to the box, for what hc says about terminals; it never attaches. */
let rt: BoxRuntime;

test.beforeAll(async () => {
  dir = shortTempDir("shoji-side-");
  root = realpathSync(dir);
  for (const p of ["alpha-project", "alpine-notes", "beta-project", "gamma-project", "delta-project"]) mkdirSync(join(root, p));
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }));
  rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
});

test.afterAll(async () => {
  rt?.close();
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const entries = (p: Page = page) => p.getByTestId("space");
const entry = (project: string, p: Page = page) => p.locator("[data-testid=space]", { hasText: project });
const selected = (p: Page = page) => p.locator("[data-testid=space][data-selected=true]");
const state = (p: Page = page): Promise<SpaceView[]> => p.evaluate(async () => (await window.shoji.spaces.state("local")).spaces);
const spaceOf = async (project: string) => (await state()).find((s) => s.project === project)!;
/** Tile ids the window's main process holds an attachment for. */
const attached = (): Promise<string[]> => app.evaluate(() => (globalThis as unknown as { shojiAttached: () => string[] }).shojiAttached().sort());
const sizeOf = async (address: string) => (await rt.get(address))?.size;
const tile = (id: string) => page.locator(`[data-testid=tile][data-tile-id="${id}"]`);

test("the sidebar creates spaces: a directory completed from the box, its agent kind; a missing directory is refused", async () => {
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil(row(est, 1) * 1.05), Math.ceil(est.height * 2.6));
  await expect(entries()).toHaveCount(0);
  await expect(page.getByTestId("unplaced")).toBeAttached(); // ticket 10's place in the sidebar

  // Completion from the box: directories only (alpine-notes is one, so it is offered too).
  await openNewSpace(page);
  const input = page.getByTestId("space-dir");
  await input.fill(`${root}/alp`);
  const options = page.locator("#space-dir-options option");
  await expect.poll(() => options.evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual([`${root}/alpha-project/`, `${root}/alpine-notes/`]);
  // Tab completes as far as the choices agree, then to the one left.
  await input.press("Tab");
  await expect(input).toHaveValue(`${root}/alp`);
  await input.pressSequentially("ha");
  await expect.poll(() => options.count()).toBe(1);
  await input.press("Tab");
  await expect(input).toHaveValue(`${root}/alpha-project/`);
  await expect(input).toBeFocused();

  await submitNewSpace(page, join(root, "nowhere"), { agent: "claude" });
  await expect(page.getByTestId("space-error")).toContainText("nowhere");
  await expect(entries()).toHaveCount(0);

  await createSpace(page, join(root, "alpha-project"), { agent: "claude" });
  await expect(entries()).toHaveCount(1);
  await expect(page.getByTestId("space-error")).toBeHidden();
  await expect(selected()).toContainText("alpha-project");
  await expect(selected()).toContainText("claude");
  await expect.poll(async () => screenOf(page, tile((await spaceOf("alpha-project")).tiles[0]!.id))).toContain(`stand-in-agent-in-${root}/alpha-project`);
  const m = await minimums(page);
  await setMainSize(app, page, row(m, 1), Math.ceil(m.height * 2.3));

  await createSpace(page, join(root, "beta-project"), { agent: "pi" });
  await expect(entries()).toHaveCount(2);
  // The new space is shown: its own agent kind runs in it.
  await expect(selected()).toContainText("beta-project");
  await expect(selected()).toContainText("pi");
  await expect(page.getByTestId("bar")).toContainText("beta-project");
  await expect.poll(async () => screenOf(page, tile((await spaceOf("beta-project")).tiles[0]!.id))).toContain(`stand-in-pi-in-${root}/beta-project`);
  // Sidebar order is the box's order, which the 1–9 keys follow.
  await expect(entries().nth(0)).toContainText("alpha-project");
  await expect(entries().nth(1)).toContainText("beta-project");
  // The project is the gateway's name for the directory.
  expect((await state()).map((s) => s.project)).toEqual(["alpha-project", "beta-project"]);
});

test("selecting a space by click or by key switches the main area and the strip, and the sidebar follows the keys", async () => {
  const alpha = await spaceOf("alpha-project");
  const beta = await spaceOf("beta-project");
  const stripIds = () => page.getByTestId("strip-tile").evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")));

  await entry("alpha-project").click();
  await expect(selected()).toContainText("alpha-project");
  await expect(page.getByTestId("bar")).toContainText("alpha-project");
  await expect.poll(stripIds).toEqual(alpha.tiles.map((t) => t.id));
  await expect(tile(alpha.tiles[0]!.id)).toBeVisible();
  await expect(tile(beta.tiles[0]!.id)).toBeHidden();
  // The keyboard goes back to the space's focused tile, so keys work right after a click.
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-tile-id]")?.getAttribute("data-tile-id") ?? null)).toBe(alpha.tiles[0]!.id);

  await prefix(page, "n");
  await expect(selected()).toContainText("beta-project");
  await expect.poll(stripIds).toEqual(beta.tiles.map((t) => t.id));
  await prefix(page, "1");
  await expect(selected()).toContainText("alpha-project");
  await expect.poll(stripIds).toEqual(alpha.tiles.map((t) => t.id));
  await expect(selected()).toHaveCount(1);
});

test("only the shown space and the one used just before it stay attached; switching back repaints the screen and its history", async () => {
  // alpha is shown: give it a shell with output that scrolls off its screen.
  await page.getByTestId("add-shell").click();
  await expect.poll(async () => (await spaceOf("alpha-project")).tiles.length).toBe(2);
  const alpha = await spaceOf("alpha-project");
  const shell = alpha.tiles[1]!;
  await expect.poll(() => screenOf(page, tile(shell.id))).toMatch(/\S/);
  await tile(shell.id).locator(".term").click();
  // A short prompt: a prompt that wraps is redrawn over the line above it on every resize.
  await page.keyboard.type("PS1='$ '; for i in $(seq 1 150); do echo row-$i; done; echo marker-$((6*7))\n");
  await expect.poll(() => screenOf(page, tile(shell.id))).toMatch(/^marker-42$/m);
  const rows = await page.evaluate((id) => window.shojiTerms[id]!.rows, shell.id);
  expect(rows).toBeLessThan(150); // row-1 is history, not on the screen

  await createSpace(page, join(root, "gamma-project"), { agent: "claude" });
  await expect(selected()).toContainText("gamma-project");
  const beta = await spaceOf("beta-project");
  const gamma = await spaceOf("gamma-project");
  await expect.poll(async () => (await attached()).includes(gamma.tiles[0]!.id)).toBe(true);
  // gamma shown, alpha used just before it: both attached, beta never shown since alpha.
  await entry("beta-project").click();
  await expect(selected()).toContainText("beta-project");
  await entry("gamma-project").click();
  await expect(selected()).toContainText("gamma-project");
  // Now: gamma shown, beta kept; alpha detached.
  const ids = (s: SpaceView) => s.tiles.map((t) => t.id);
  await expect.poll(attached).toEqual([...ids(beta), ...ids(gamma)].sort());
  // hc agrees: alpha's terminals have no viewer, so they are at hc's headless size.
  for (const t of alpha.tiles) await expect.poll(() => sizeOf(t.address!)).toEqual(HEADLESS);
  for (const t of [...beta.tiles, ...gamma.tiles]) expect(await sizeOf(t.address!)).not.toEqual(HEADLESS);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-sidebar.png") });

  // Back to alpha: a new xterm, filled by hc's first paint, history included.
  await entry("alpha-project").click();
  await expect(selected()).toContainText("alpha-project");
  await expect.poll(() => screenOf(page, tile(shell.id))).toMatch(/^marker-42$/m);
  const text = await screenOf(page, tile(shell.id));
  expect(text).toMatch(/^row-1$/m);
  expect(text).toMatch(/^row-150$/m);
  expect(text.indexOf("row-1\n")).toBeLessThan(text.indexOf("row-150"));
  await expect.poll(attached).toEqual([...ids(alpha), ...ids(gamma)].sort());
  for (const t of beta.tiles) await expect.poll(() => sizeOf(t.address!)).toEqual(HEADLESS);
  // Its terminals are back at their tiles' sizes.
  const cols = await page.evaluate((id) => window.shojiTerms[id]!.cols, shell.id);
  await expect.poll(() => sizeOf(shell.address!)).toEqual({ cols, rows });
});

test("a second client of the box lists the same spaces, and sees one created, renamed or removed live", async () => {
  const second = await launchApp(dir, (hc as { path: string }).path, { width: 1200, height: 800 }, "-2");
  try {
    const p2 = second.page;
    await expect(entries(p2)).toHaveCount(3);
    expect(await entries(p2).evaluateAll((es) => es.map((e) => e.querySelector("[data-testid=space-name]")!.textContent))).toEqual(["alpha-project", "beta-project", "gamma-project"]);

    await createSpace(page, join(root, "delta-project"), { agent: "pi" });
    await expect(entries(p2)).toHaveCount(4);
    await expect(entry("delta-project", p2)).toContainText("pi");
    const delta = await spaceOf("delta-project");

    // Renaming in the second client: the first shows the new name; the project stays.
    await entry("delta-project", p2).getByTestId("space-name").dblclick();
    const rename = p2.getByTestId("space-rename");
    await expect(rename).toBeFocused();
    await rename.fill("Delta work");
    await rename.press("Enter");
    await expect(entry("Delta work")).toBeVisible();
    await expect(entry("Delta work")).toContainText("delta-project");
    expect((await spaceOf("delta-project")).name).toBe("Delta work");

    // Removing asks first; Keep keeps it.
    await entry("Delta work", p2).hover();
    await entry("Delta work", p2).getByTestId("space-remove").click();
    await expect(p2.getByTestId("confirm-remove-space")).toContainText("End 1 terminal");
    await p2.getByTestId("cancel-remove-space").click();
    await expect(entries(p2)).toHaveCount(4);
    // Then it ends the space's terminals, for every client.
    await entry("Delta work", p2).hover();
    await entry("Delta work", p2).getByTestId("space-remove").click();
    await p2.getByTestId("confirm-remove-space").getByRole("button", { name: /remove/i }).click();
    await expect(entries()).toHaveCount(3);
    await expect(entries(p2)).toHaveCount(3);
    expect(await rt.get(delta.tiles[0]!.address!)).toBeNull();
    // The first client was showing delta: it falls back to the box's first space.
    await expect(selected()).toContainText("alpha-project");
  } finally {
    await second.app.close();
  }
});

test("after a restart this client shows the space it showed at quit; its window's place is kept beside its boxes", async () => {
  await entry("beta-project").click();
  await expect(selected()).toContainText("beta-project");
  const file = join(dir, "config", ".window.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8")) as { shown: string; window: { bounds: { width: number; height: number }; display: number } };
  const beta = await spaceOf("beta-project");
  await expect.poll(() => existsSync(file) && saved().shown).toBe(`local/${beta.id}`);
  const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getNormalBounds());
  await app.close();
  expect(saved().window.bounds).toMatchObject({ width: bounds.width, height: bounds.height });
  expect(typeof saved().window.display).toBe("number");
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }));
  await expect(selected()).toContainText("beta-project");
  await expect(page.getByTestId("bar")).toContainText("beta-project");
});
