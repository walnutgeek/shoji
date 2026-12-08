// The column inspector in the built client (predictable layout, ticket 06): a popover from a
// column's info button or a right-click on its spine; it follows the layout while open (its place
// in the auto-fold order changes as focus moves); reset widths clears the column's limits in the
// shared doc; Escape or a click outside closes it. Same setup as layout.spec.ts: scratch local hc,
// stand-in agent, headless.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import { parseDoc, setWidthLimits, spaceColumns, findSpace } from "../src/space/doc";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, minimums, row, setMainSize, zoomToFit, SHOWN_TILES, createSpace, stopHc, appHcEnv, spineOf, foldOf, prefix, tile } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let spaceId = "";
const ids = { agent: "", s1: "", s2: "" };

test.beforeAll(async () => {
  dir = shortTempDir("shoji-insp-");
  const projectDir = join(realpathSync(dir), "proj");
  mkdirSync(projectDir);
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }));
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const inspector = () => page.getByTestId("inspector");
const field = (name: string) => inspector().locator(`:scope > dl > dd[data-field="${name}"]`);
const infoOf = (id: string) => tile(page, id).getByTestId("column-info");
const columnOf = (id: string) => tile(page, id).getAttribute("data-column");
const focusOf = async () => (await page.evaluate(() => window.shojiLayout())).focus;

async function withDoc<T>(f: (rt: Awaited<ReturnType<typeof connectBox>>) => Promise<T>): Promise<T> {
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  try {
    return await f(rt);
  } finally {
    rt.close();
  }
}

async function addShell(): Promise<string> {
  const before = new Set(await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id"))));
  await page.getByTestId("add-shell").click();
  await expect.poll(async () => (await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")))).filter((i) => !before.has(i))).toHaveLength(1);
  const all = await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")));
  return all.find((i) => !before.has(i))!;
}

test("the info button opens the inspector near the pointer: the column, and each tile", async () => {
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil(row(est, 2) * 1.3), Math.ceil(est.height * 2.5));
  spaceId = (await createSpace(page, join(realpathSync(dir), "proj"))).id;
  await expect(page.locator(SHOWN_TILES)).toHaveCount(1);
  ids.agent = (await page.locator(SHOWN_TILES).getAttribute("data-tile-id")) ?? "";
  ids.s1 = await addShell();
  ids.s2 = await addShell();
  const m = await minimums(page);
  // Room for the three columns, and 40 cells to spare (for a minimum set later).
  await setMainSize(app, page, row(m, 2) + Math.ceil(40 * (await page.evaluate(() => window.shojiCell().width))), Math.ceil(m.height * 1.5));
  await expect.poll(async () => (await page.evaluate(() => window.shojiLayout())).shown).toEqual([[ids.agent], [ids.s1], [ids.s2]]);
  await expect.poll(focusOf).toBe(ids.s2);

  await expect(tile(page, ids.agent).getByTestId("column-controls").locator("button").last()).toHaveAttribute("data-testid", "column-info");
  const box = (await infoOf(ids.agent).boundingBox())!;
  await infoOf(ids.agent).click();
  await expect(inspector()).toBeVisible();
  await expect(inspector()).toHaveAttribute("data-column-id", (await columnOf(ids.agent))!);
  const at = (await inspector().boundingBox())!;
  expect(Math.abs(at.x - (box.x + box.width / 2))).toBeLessThan(40);
  expect(at.y).toBeGreaterThan(box.y);
  await expect(field("position")).toHaveText("1 of 3");
  await expect(field("state")).toHaveText("shown");
  await expect(field("pinned")).toHaveText("yes: auto-folds last");
  await expect(field("width")).toHaveText(/^\d+ cols \(\d+ px\)$/);
  await expect(field("min")).toHaveText("60 cols (type floor)");
  await expect(field("max")).toHaveText("none");
  // The agent is pinned: the unpinned s1 goes first, then the agent.
  await expect(field("folds")).toHaveText("folds 2nd if the window shrinks");
  const t = inspector().getByTestId("inspector-tile");
  await expect(t).toHaveCount(1);
  await expect(t).toHaveAttribute("data-tile-id", ids.agent);
  await expect(t.locator('dd[data-field="address"]')).toHaveText(/^local\/t\d+$/);
  await expect(t.locator('dd[data-field="type"]')).toHaveText("agent");
  await expect(t.locator('dd[data-field="size"]')).toHaveText(/^\d+ cols × \d+ rows$/);
  await expect(t.locator('dd[data-field="share"]')).toHaveText("100%");
  await expect(t.locator('dd[data-field="pinned"]')).toHaveText("yes");
  await expect(t.locator('dd[data-field="started"]')).toHaveText("a Shoji client");
  // A second click on the same button closes it.
  await infoOf(ids.agent).click();
  await expect(inspector()).toBeHidden();
});

test("it stays live: its place in the auto-fold order follows the focus", async () => {
  await infoOf(ids.s1).click();
  await expect(inspector()).toHaveAttribute("data-column-id", (await columnOf(ids.s1))!);
  // Focus on s2: s1 is the only other unpinned column.
  await expect(field("folds")).toHaveText("folds 1st if the window shrinks");
  await prefix(page, "h");
  await expect.poll(focusOf).toBe(ids.s1);
  await expect(field("folds")).toHaveText("never auto-folds while focused");
  await prefix(page, "h");
  await expect.poll(focusOf).toBe(ids.agent);
  // Focus on the agent: s2 is farther, so it goes first.
  await expect(field("folds")).toHaveText("folds 2nd if the window shrinks");
  await expect(inspector()).toBeVisible();
});

test("Escape closes it, and so does a click outside", async () => {
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
  await infoOf(ids.s2).click();
  await expect(inspector()).toBeVisible();
  await page.getByTestId("bar").click({ position: { x: 5, y: 5 } });
  await expect(inspector()).toBeHidden();
});

test("reset widths clears the column's limits in the shared doc", async () => {
  const column = (await columnOf(ids.s1))!;
  await withDoc(async (rt) => {
    const d = await rt.getDoc("shoji");
    await rt.setDoc("shoji", setWidthLimits(parseDoc(d.value), spaceId, column, { min: 90, max: 120 }), d.version);
  });
  await infoOf(ids.s1).click();
  await expect(field("min")).toHaveText("90 cols (set by drag)");
  await expect(field("max")).toHaveText("120 cols (set by drag)");
  await inspector().getByTestId("inspector-reset").click();
  await expect(field("min")).toHaveText("60 cols (type floor)");
  await expect(field("max")).toHaveText("none");
  const stored = await withDoc(async (rt) => spaceColumns(findSpace(parseDoc((await rt.getDoc("shoji")).value), spaceId)!).find((c) => c.id === column));
  expect(stored).toMatchObject({ min: null, max: null });
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
});

test("a right-click on a spine opens it for that column", async () => {
  await foldOf(page, ids.s1).click();
  await expect(spineOf(page, ids.s1)).toHaveAttribute("data-state", "folded");
  await spineOf(page, ids.s1).click({ button: "right" });
  await expect(inspector()).toBeVisible();
  await expect(inspector()).toHaveAttribute("data-column-id", (await spineOf(page, ids.s1).getAttribute("data-column-id"))!);
  await expect(field("state")).toHaveText("folded");
  await expect(field("width")).toHaveText("spine (24 px)");
  await expect(field("folds")).toHaveText("already a spine");
  await expect(inspector().getByTestId("inspector-tile").locator('dd[data-field="size"]')).toHaveText("folded");
  // The right-click didn't unfold it.
  await expect(spineOf(page, ids.s1)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
});

test("the floors are this client's settings: a change shows at once, folds what no longer fits, and a reset brings it back", async () => {
  const autoFolded = async () => (await page.evaluate(() => window.shojiLayout())).state?.autoFolded;
  await infoOf(ids.agent).click();
  await expect(field("min")).toHaveText("60 cols (type floor)");
  await page.evaluate(() => window.shoji.settings.set("floor.terminal", 70));
  await expect(field("min")).toHaveText("70 cols (type floor)");
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
  // Two terminal columns of 200 don't fit: the agent's auto-folds (the focused one never does).
  const agentColumn = (await columnOf(ids.agent))!;
  await page.evaluate(() => window.shoji.settings.set("floor.terminal", 200));
  await expect.poll(autoFolded).toEqual([agentColumn]);
  await page.evaluate(() => window.shoji.settings.reset("floor.terminal"));
  await expect.poll(autoFolded).toEqual([]);
  expect(await page.evaluate(() => window.shoji.settings.get())).toEqual({ "floor.terminal": 60, "floor.viewer": 640 });
  // A value out of range is refused, and changes nothing.
  expect(await page.evaluate(() => window.shoji.settings.set("floor.terminal", 20).then(() => "set", (e: Error) => e.message))).toContain("40 to 200 columns");
  expect((await page.evaluate(() => window.shoji.settings.get()))["floor.terminal"]).toBe(60);
});
