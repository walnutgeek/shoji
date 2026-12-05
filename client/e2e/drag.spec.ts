// Dragging tiles and columns in the built client (predictable layout, ticket 05): a tile by its
// title (thirds of the tile under the pointer: a side makes a new column, top or bottom stacks,
// the centre swaps; the gap between columns makes a new column), a column by its grip or its
// spine. A wireframe shows where it lands, red where it is refused (a spine, a column of 3);
// Escape cancels; the drop is one doc write that a second client follows. Same setup as
// layout.spec.ts: scratch local hc, stand-in agent, headless.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import { findHc, shortTempDir } from "../test/hc";
import { anyTile, appHcEnv, createSpace, foldOf, launchApp, minimums, row, setMainSize, SHOWN_TILES, spineName, spineOf, stopHc, tile, zoomToFit } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let projectDir: string;
const ids = { agent: "", s1: "", s2: "", s3: "" };
let height = 0;

const launch = async (client = "") => launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, client);

test.beforeAll(async () => {
  dir = shortTempDir("shoji-drag-");
  projectDir = join(realpathSync(dir), "proj");
  mkdirSync(projectDir);
  ({ app, page } = await launch());
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const layout = () => page.evaluate(() => window.shojiLayout());
const wire = () => page.getByTestId("wireframe");
const docColumns = async () => {
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  try {
    return ((await rt.getDoc("shoji")).value as { spaces: { columns: { id: string; tiles: string[] }[] }[] }).spaces[0]!.columns;
  } finally {
    rt.close();
  }
};

async function addShell(): Promise<string> {
  const before = new Set(await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id"))));
  await page.getByTestId("add-shell").click();
  await expect.poll(async () => (await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")))).filter((i) => !before.has(i))).toHaveLength(1);
  const all = await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")));
  return all.find((i) => !before.has(i))!;
}

/** The middle of an element, in page px. */
async function middle(l: Locator): Promise<{ x: number; y: number }> {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/** A point of a tile: at fractions of its width and height. */
async function at(id: string, fx: number, fy: number): Promise<{ x: number; y: number }> {
  const b = (await tile(page, id).boundingBox())!;
  return { x: b.x + b.width * fx, y: b.y + b.height * fy };
}
/** The middle of the gap left of a tile's column. */
async function gapLeftOf(id: string): Promise<{ x: number; y: number }> {
  const b = (await tile(page, id).boundingBox())!;
  return { x: b.x - 2, y: b.y + b.height / 2 };
}
const title = (id: string) => tile(page, id).getByTestId("tile-title");
const grip = (id: string) => tile(page, id).getByTestId("grip");

/** Presses on `from`, and moves to `to` in steps, still pressed. */
async function pressAndMove(from: Locator, to: { x: number; y: number }): Promise<void> {
  const p = await middle(from);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 10, p.y + 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
}
/** Drags `from` to `to`; checks the wireframe showed it (refused or not) before letting go. */
async function drag(from: Locator, to: { x: number; y: number }, refused = false): Promise<void> {
  await pressAndMove(from, to);
  await expect(wire()).toBeVisible();
  await expect(wire()).toHaveAttribute("data-refused", String(refused));
  await page.mouse.up();
  await expect(page.getByTestId("drag-layer")).toHaveCount(0);
}

test("setup: an agent and three shells side by side, each column with its grip first in the column controls", async () => {
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil(row(est, 3) * 1.05), Math.ceil(est.height * 4));
  await createSpace(page, projectDir);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(1);
  ids.agent = (await page.locator(SHOWN_TILES).getAttribute("data-tile-id")) ?? "";
  const m = await minimums(page);
  height = Math.ceil(m.height * 3.6);
  await setMainSize(app, page, row(m, 3), height);
  ids.s1 = await addShell();
  ids.s2 = await addShell();
  ids.s3 = await addShell();
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]], shown: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]], focus: ids.s3 });
  const controls = tile(page, ids.s1).getByTestId("column-controls");
  await expect(controls).toBeVisible();
  expect(await controls.evaluate((e) => (e.firstElementChild as HTMLElement).dataset.testid)).toBe("grip");
});

test("a tile dropped on the bottom third of another stacks below it; the focused tile stays focused", async () => {
  await drag(title(ids.s3), await at(ids.s2, 0.5, 0.85));
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s1], [ids.s2, ids.s3]], focus: ids.s3 });
  // Only the top tile of a stack has the column controls.
  await expect(tile(page, ids.s2).getByTestId("column-controls")).toBeVisible();
  await expect(tile(page, ids.s3).getByTestId("column-controls")).toBeHidden();
  await expect(page.getByTestId("main")).toHaveAttribute("data-overflow", "false");
});

test("pulled out of its stack by its own tile's right third: a new column right of it, shown here", async () => {
  await drag(title(ids.s3), await at(ids.s3, 0.9, 0.5));
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]], shown: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]], autoFolded: [], focus: ids.s3 });
  const cols = await docColumns();
  expect(cols.map((c) => c.tiles)).toEqual([[ids.agent], [ids.s1], [ids.s2], [ids.s3]]);
});

test("the centre of another tile swaps them; dragging doesn't focus the dragged tile", async () => {
  await drag(title(ids.s1), await at(ids.s2, 0.5, 0.5));
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s2], [ids.s1], [ids.s3]], focus: ids.s3 });
});

test("the gap between two columns: a new column there", async () => {
  await drag(title(ids.s3), await gapLeftOf(ids.s2));
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s3], [ids.s2], [ids.s1]], shown: [[ids.agent], [ids.s3], [ids.s2], [ids.s1]], focus: ids.s3 });
});

test("a column of 3 refuses a fourth, in red; a drop there changes nothing", async () => {
  await drag(title(ids.s2), await at(ids.s3, 0.5, 0.9));
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s3, ids.s2], [ids.s1]] });
  await drag(title(ids.s1), await at(ids.s2, 0.5, 0.9));
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s3, ids.s2, ids.s1]] });
  await drag(title(ids.agent), await at(ids.s3, 0.5, 0.1), true);
  await page.waitForTimeout(300);
  expect(await layout()).toMatchObject({ row: [[ids.agent], [ids.s3, ids.s2, ids.s1]] });
});

test("a spine refuses a tile, in red", async () => {
  await foldOf(page, ids.agent).click();
  await expect.poll(layout).toMatchObject({ folded: [ids.agent] });
  await drag(title(ids.s1), await middle(spineOf(page, ids.agent)), true);
  await page.waitForTimeout(300);
  expect(await layout()).toMatchObject({ row: [[ids.agent], [ids.s3, ids.s2, ids.s1]], folded: [ids.agent] });
});

test("Escape cancels a drag: nothing moves", async () => {
  const before = await layout();
  await pressAndMove(title(ids.s1), await at(ids.s3, 0.9, 0.5));
  await expect(wire()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("drag-layer")).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await layout()).toEqual(before);
});

test("a spine is dragged to another place and stays a spine; a column by its grip", async () => {
  const m = await page.getByTestId("main").boundingBox();
  // The agent's spine to the right end of the row.
  await drag(spineOf(page, ids.agent), { x: m!.x + m!.width - 3, y: m!.y + 100 });
  await expect.poll(layout).toMatchObject({ row: [[ids.s3, ids.s2, ids.s1], [ids.agent]], folded: [ids.agent] });
  await expect(spineOf(page, ids.agent)).toHaveAttribute("data-state", "folded");
  // The stack by its grip, back to the right of the spine.
  await drag(grip(ids.s3), { x: m!.x + m!.width - 3, y: m!.y + 100 });
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s3, ids.s2, ids.s1]], folded: [ids.agent] });
});

test("a click without a drag still does what it did: a title focuses, a spine name unfolds", async () => {
  await title(ids.s2).click();
  await expect.poll(async () => (await layout()).focus).toBe(ids.s2);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-tile-id]")?.getAttribute("data-tile-id"))).toBe(ids.s2);
  await spineName(page, ids.agent).click();
  await expect.poll(layout).toMatchObject({ folded: [], focus: ids.agent, shown: [[ids.agent], [ids.s3, ids.s2, ids.s1]] });
});

test("a drop that makes the row not fit auto-folds the column farthest from the focused one", async () => {
  const m = await minimums(page);
  // Room for two columns and a spine; pulling s1 out right makes three.
  await setMainSize(app, page, row(m, 1, 1), height);
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.s3, ids.s2, ids.s1]], focus: ids.agent });
  await drag(title(ids.s1), await at(ids.s1, 0.9, 0.5));
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s3, ids.s2], [ids.s1]], autoFolded: [ids.s1], shown: [[ids.agent], [ids.s3, ids.s2]], focus: ids.agent });
  await expect(anyTile(page, ids.s1)).toBeHidden();
  await setMainSize(app, page, row(m, 3), height);
  await expect.poll(layout).toMatchObject({ autoFolded: [], shown: [[ids.agent], [ids.s3, ids.s2], [ids.s1]] });
});

test("a second client sees the result of a drag", async () => {
  const second = await launch("2");
  try {
    const other = () => second.page.evaluate(() => window.shojiLayout());
    await expect.poll(other).toMatchObject({ row: [[ids.agent], [ids.s3, ids.s2], [ids.s1]] });
    await drag(title(ids.s2), await gapLeftOf(ids.s1));
    await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s3], [ids.s2], [ids.s1]] });
    await expect.poll(other).toMatchObject({ row: [[ids.agent], [ids.s3], [ids.s2], [ids.s1]] });
    expect((await docColumns()).map((c) => c.tiles)).toEqual([[ids.agent], [ids.s3], [ids.s2], [ids.s1]]);
  } finally {
    await second.app.close();
  }
});
