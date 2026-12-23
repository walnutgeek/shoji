// Dragging edges in the built client (predictable layout, ticket 04): a column's right edge sets
// its width limits (wider: the minimum, stopping before anything folds; narrower: the maximum; a
// double-click clears both), a line between stacked tiles sets their height shares. The layout
// follows a drag live; the shared doc is written once when it ends, Escape puts it back, and a
// second client of the box shows the new widths and heights. Scratch local hc, headless.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import { findHc, shortTempDir } from "../test/hc";
import { GAP_PX } from "../src/layout/limits";
import { newShell, launchApp, minimums, row, setMainSize, zoomToFit, SHOWN_TILES, createSpace, stopHc, appHcEnv, tile } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
const ids = { agent: "", s1: "", s2: "" };
/** A device px, in CSS px: at a fractional zoom (CI's macOS screen needs 0.694) sizes snap to device px, ~1.44 CSS px. */
const PX = 1.5;
let main = { width: 0, height: 0 };
/** The zoom the window got to fit the main area (below 1 on a small screen). */
let zoom = 1;
const EXTRA = 300;

const launch = (client = "") => launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, client);

interface DocColumn {
  id: string;
  tiles: string[];
  heights: number[];
  min: { value: number; unit: string } | null;
  max: { value: number; unit: string } | null;
}
async function docOf() {
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  try {
    const { value, version } = await rt.getDoc("shoji");
    return { version, columns: (value as { spaces: { columns: DocColumn[] }[] }).spaces[0]!.columns, value };
  } finally {
    rt.close();
  }
}
const columnOf = async (id: string) => (await docOf()).columns.find((c) => c.tiles.includes(id))!;
const layout = () => page.evaluate(() => window.shojiLayout());
const widthOf = async (p: Page, id: string) => (await tile(p, id).boundingBox())!.width;
const heightOf = async (p: Page, id: string) => (await tile(p, id).boundingBox())!.height;
const columnId = (id: string) => tile(page, id).getAttribute("data-column");
const edgeOf = async (id: string) => page.locator(`[data-testid=edge][data-column-id="${await columnId(id)}"]`);

/** Presses on a handle and moves it by (dx, dy); `release: false` leaves the button down. */
async function drag(handle: Awaited<ReturnType<typeof edgeOf>>, dx: number, dy: number, release = true): Promise<void> {
  const b = (await handle.boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 });
  await page.mouse.move(x + dx, y + dy, { steps: 3 });
  if (release) await page.mouse.up();
}

async function addShell(): Promise<string> {
  const before = new Set(await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id"))));
  await newShell(page);
  await expect.poll(async () => (await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")))).filter((i) => !before.has(i))).toHaveLength(1);
  const all = await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")));
  return all.find((i) => !before.has(i))!;
}

test.beforeAll(async () => {
  dir = shortTempDir("shoji-edge-");
  const projectDir = join(realpathSync(dir), "proj");
  mkdirSync(projectDir);
  ({ app, page } = await launch());
  const est = await minimums(page);
  zoom = await zoomToFit(app, page, Math.ceil((row(est, 2) + EXTRA) * 1.05), Math.ceil(est.height * 3.5));
  await createSpace(page, projectDir);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(1);
  ids.agent = (await page.locator(SHOWN_TILES).getAttribute("data-tile-id")) ?? "";
  ids.s1 = await addShell();
  ids.s2 = await addShell();
  const m = await minimums(page);
  main = await setMainSize(app, page, row(m, 2) + EXTRA, Math.ceil(m.height * 3));
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.s1], [ids.s2]], focus: ids.s2 });
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handles on every column's right edge but the last, with the resize cursor", async () => {
  await expect(page.getByTestId("edge")).toHaveCount(2);
  await expect(await edgeOf(ids.agent)).toHaveCSS("cursor", "col-resize");
  await expect(await edgeOf(ids.agent)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await (await edgeOf(ids.agent)).hover();
  await expect(await edgeOf(ids.agent)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.mouse.move(5, 5);
  await expect(await edgeOf(ids.s1)).toHaveCount(1);
  await expect(await edgeOf(ids.s2)).toHaveCount(0);
});

test("a wider drag sets the minimum, follows live, writes the doc once at the end, and stops before anything folds", async () => {
  const m = await minimums(page);
  const before = await docOf();
  const w0 = await widthOf(page, ids.agent);
  await drag(await edgeOf(ids.agent), 2000, 0, false);
  // Live here, nothing written yet.
  await expect.poll(() => widthOf(page, ids.agent)).toBeGreaterThan(w0 + EXTRA / 2);
  expect((await docOf()).version).toBe(before.version);
  await page.mouse.up();
  await expect.poll(async () => (await columnOf(ids.agent)).min?.unit).toBe("cells");
  expect((await docOf()).version).toBe(before.version + 1);
  // Nothing folded: the shells are at their floor (give or take the cell the minimum is rounded down by).
  expect(await layout()).toMatchObject({ shown: [[ids.agent], [ids.s1], [ids.s2]], autoFolded: [], folded: [] });
  const cell = await page.evaluate(() => window.shojiCell());
  for (const id of [ids.s1, ids.s2]) {
    expect(await widthOf(page, id)).toBeGreaterThanOrEqual(m.shell - 1);
    expect(await widthOf(page, id)).toBeLessThan(m.shell + cell.width + 1);
  }
  const min = (await columnOf(ids.agent)).min!.value;
  expect(min).toBeGreaterThan(60);
  expect(min).toBeLessThanOrEqual(60 + Math.ceil(EXTRA / cell.width));
});

test("Escape puts a drag back and writes nothing", async () => {
  const before = await docOf();
  const w0 = await widthOf(page, ids.agent);
  await drag(await edgeOf(ids.agent), -200, 0, false);
  await expect.poll(() => widthOf(page, ids.agent)).toBeLessThan(w0 - 100);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(() => widthOf(page, ids.agent)).toBe(w0);
  await page.waitForTimeout(300);
  expect((await docOf()).version).toBe(before.version);
});

test("a double-click on the edge clears both limits", async () => {
  const edge = await edgeOf(ids.agent);
  await edge.dblclick();
  await expect.poll(async () => (await columnOf(ids.agent)).min).toBeNull();
  expect((await columnOf(ids.agent)).max).toBeNull();
  // Equal shares again (within a px each way, which a fractional zoom can stretch a little).
  await expect.poll(async () => Math.abs((await widthOf(page, ids.agent)) - (await widthOf(page, ids.s2)))).toBeLessThanOrEqual(2 * PX);
});

test("a narrower drag sets the maximum and gives the room to the other columns", async () => {
  const m = await minimums(page);
  const before = await docOf();
  await drag(await edgeOf(ids.s1), -1000, 0);
  await expect.poll(async () => (await columnOf(ids.s1)).max).toEqual({ value: 60, unit: "cells" });
  expect((await docOf()).version).toBe(before.version + 1);
  await expect.poll(async () => Math.abs((await widthOf(page, ids.s1)) - m.shell)).toBeLessThanOrEqual(PX);
  const rest = main.width - m.shell - 2 * GAP_PX;
  expect(Math.abs((await widthOf(page, ids.agent)) - rest / 2)).toBeLessThanOrEqual(PX);
  expect(Math.abs((await widthOf(page, ids.s2)) - rest / 2)).toBeLessThanOrEqual(PX);
});

test("a drag of the line between stacked tiles sets their height shares, neither below 12 rows", async () => {
  const m = await minimums(page);
  // Stack s2 under s1 in the doc (dragging tiles into a stack is ticket 05's).
  const { value } = await docOf();
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  try {
    const { version } = await rt.getDoc("shoji");
    const doc = structuredClone(value) as { spaces: { columns: DocColumn[] }[] };
    const cols = doc.spaces[0]!.columns;
    const c1 = cols.find((c) => c.tiles.includes(ids.s1))!;
    c1.tiles = [ids.s1, ids.s2];
    c1.heights = [0.5, 0.5];
    doc.spaces[0]!.columns = cols.filter((c) => !c.tiles.includes(ids.s2) || c === c1);
    await rt.setDoc("shoji", doc, version);
  } finally {
    rt.close();
  }
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s1, ids.s2]] });
  const divider = page.locator(`[data-testid=divider][data-column-id="${await columnId(ids.s1)}"]`);
  await expect(divider).toHaveCount(1);
  await expect(divider).toHaveCSS("cursor", "row-resize");
  const h0 = await heightOf(page, ids.s1);
  const before = await docOf();
  await drag(divider, 0, 60);
  await expect.poll(async () => Math.abs((await heightOf(page, ids.s1)) - (h0 + 60))).toBeLessThanOrEqual(PX);
  await expect.poll(async () => (await columnOf(ids.s1)).heights[0]).toBeGreaterThan(0.5);
  expect((await docOf()).version).toBe(before.version + 1);
  // Far down: s2 stops at 12 rows.
  await drag(divider, 0, 2000);
  await expect.poll(() => heightOf(page, ids.s2)).toBeLessThan(m.height + 2);
  expect(Math.abs((await heightOf(page, ids.s2)) - m.height)).toBeLessThanOrEqual(1);
});

test("a second client shows the new widths and heights", async () => {
  const want = { s1: await widthOf(page, ids.s1), agent: await widthOf(page, ids.agent), s1h: await heightOf(page, ids.s1), s2h: await heightOf(page, ids.s2) };
  const second = await launch("2");
  try {
    // At the first client's zoom (a small screen's, CI's macOS): a cell's CSS width, and so a
    // width in cells, depends on it.
    await second.app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(z), zoom);
    // The space first, so its tiles are laid out before the size is set.
    await expect.poll(async () => (await second.page.evaluate(() => window.shojiLayout()))?.row).toEqual([[ids.agent], [ids.s1, ids.s2]]);
    // Its main area may come out a few px off the first's (zoom rounding): the unclamped agent column takes the
    // difference in width, and s1 the one in height, as s2 is at its 12 rows.
    const got = await setMainSize(second.app, second.page, main.width, main.height);
    await expect.poll(() => second.page.evaluate(() => window.shojiLayout())).toMatchObject({ row: [[ids.agent], [ids.s1, ids.s2]], shown: [[ids.agent], [ids.s1, ids.s2]] });
    await expect.poll(async () => Math.abs((await widthOf(second.page, ids.s1)) - want.s1)).toBeLessThanOrEqual(PX);
    expect(Math.abs((await widthOf(second.page, ids.agent)) - (want.agent + got.width - main.width))).toBeLessThanOrEqual(PX);
    expect(Math.abs((await heightOf(second.page, ids.s1)) - (want.s1h + got.height - main.height))).toBeLessThanOrEqual(PX);
    expect(Math.abs((await heightOf(second.page, ids.s2)) - want.s2h)).toBeLessThanOrEqual(PX);
  } finally {
    await second.app.close();
  }
});
