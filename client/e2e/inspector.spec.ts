// The column inspector in the built client (predictable layout, ticket 06): a popover from a
// column's info button or a right-click on its spine; it follows the layout while open (its place
// in the auto-fold order changes as focus moves); reset widths clears the column's limits in the
// shared doc; Escape or a click outside closes it. Its minimum and maximum are fields (ticket 19):
// what you type is set in the shared doc, each with a reset of its own. Same setup as
// layout.spec.ts: scratch local hc,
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
const limitOf = (which: "min" | "max") => inspector().getByTestId(`limit-${which}`);
const inputOf = (which: "min" | "max") => limitOf(which).getByTestId("field-input");
/** The limit's field shows `value` in the column's unit, and where it comes from (`(type floor)`, `(set)`, or nothing for none). */
async function expectLimit(which: "min" | "max", value: string, source: string): Promise<void> {
  await expect(inputOf(which)).toHaveValue(value);
  await expect(limitOf(which).getByTestId("field-unit")).toHaveText("cols");
  await expect(field(which).getByTestId("limit-source")).toHaveText(source);
}
/** Types `text` in the limit's field and presses Enter, which sets it at once. */
async function typeLimit(which: "min" | "max", text: string): Promise<void> {
  await inputOf(which).fill(text);
  await inputOf(which).press("Enter");
}

async function withDoc<T>(f: (rt: Awaited<ReturnType<typeof connectBox>>) => Promise<T>): Promise<T> {
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  try {
    return await f(rt);
  } finally {
    rt.close();
  }
}

/** The column as stored in the shared doc. */
async function storedOf(column: string) {
  return withDoc(async (rt) => spaceColumns(findSpace(parseDoc((await rt.getDoc("shoji")).value), spaceId)!).find((c) => c.id === column));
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
  await expectLimit("min", "60", "(type floor)");
  await expectLimit("max", "", "");
  await expect(limitOf("min").getByTestId("field-reset")).toBeHidden();
  await expect(limitOf("max").getByTestId("field-reset")).toBeHidden();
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
  await expectLimit("min", "90", "(set)");
  await expectLimit("max", "120", "(set)");
  await inspector().getByTestId("inspector-reset").click();
  await expectLimit("min", "60", "(type floor)");
  await expectLimit("max", "", "");
  expect(await storedOf(column)).toMatchObject({ min: null, max: null });
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
});

test("a minimum typed in it is set in the shared doc: the column widens, or the others auto-fold", async () => {
  const column = (await columnOf(ids.s1))!;
  const s2Column = (await columnOf(ids.s2))!;
  const autoFolded = async () => (await page.evaluate(() => window.shojiLayout())).state?.autoFolded;
  const cell = await page.evaluate(() => window.shojiCell());
  await infoOf(ids.s1).click();
  await expectLimit("min", "60", "(type floor)");
  // 20 of the 40 cells to spare: it widens, and nothing folds.
  await typeLimit("min", "80");
  await expect.poll(() => storedOf(column)).toMatchObject({ min: { value: 80, unit: "cells" }, max: null });
  await expect(field("min").getByTestId("limit-source")).toHaveText("(set)");
  await expect(limitOf("min").getByTestId("field-reset")).toBeVisible();
  await expect.poll(async () => (await tile(page, ids.s1).boundingBox())!.width).toBeGreaterThanOrEqual(80 * cell.width);
  expect(await autoFolded()).toEqual([]);
  // More than there is room for: allowed, and s2 auto-folds to make it (the agent holds the focus).
  await typeLimit("min", "110");
  await expect.poll(() => storedOf(column)).toMatchObject({ min: { value: 110, unit: "cells" } });
  await expect.poll(autoFolded).toEqual([s2Column]);
  await expect(field("state")).toHaveText("shown");
  // The floor clears it, and s2 comes back.
  await typeLimit("min", "60");
  await expect.poll(() => storedOf(column)).toMatchObject({ min: null, max: null });
  await expect.poll(autoFolded).toEqual([]);
  await expect(limitOf("min").getByTestId("field-reset")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
});

test("each limit has its own reset; an empty maximum is none; a minimum below the floor is refused", async () => {
  const column = (await columnOf(ids.s1))!;
  await withDoc(async (rt) => {
    const d = await rt.getDoc("shoji");
    await rt.setDoc("shoji", setWidthLimits(parseDoc(d.value), spaceId, column, { min: 70, max: 90 }), d.version);
  });
  await infoOf(ids.s1).click();
  await expectLimit("min", "70", "(set)");
  await expectLimit("max", "90", "(set)");
  // Reset only the maximum: the minimum stays.
  await limitOf("max").getByTestId("field-reset").click();
  await expect.poll(() => storedOf(column)).toMatchObject({ min: { value: 70, unit: "cells" }, max: null });
  await expectLimit("max", "", "");
  await expectLimit("min", "70", "(set)");
  await expect(limitOf("max").getByTestId("field-reset")).toBeHidden();
  // Typed back, then cleared with an empty field.
  await typeLimit("max", "90");
  await expect.poll(() => storedOf(column)).toMatchObject({ max: { value: 90, unit: "cells" } });
  await typeLimit("max", "");
  await expect.poll(() => storedOf(column)).toMatchObject({ min: { value: 70, unit: "cells" }, max: null });
  // Below this client's floor: said beside the field, and nothing changes.
  await typeLimit("min", "50");
  await expect(limitOf("min").getByTestId("field-error")).toHaveText("the floor here is 60 cols");
  expect(await storedOf(column)).toMatchObject({ min: { value: 70, unit: "cells" } });
  await limitOf("min").getByTestId("field-reset").click();
  await expect.poll(() => storedOf(column)).toMatchObject({ min: null, max: null });
  await expect(limitOf("min").getByTestId("field-error")).toBeHidden();
  await expectLimit("min", "60", "(type floor)");
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
});

test("limits set by a drag show the same way, and edit the same way", async () => {
  const column = (await columnOf(ids.agent))!;
  const edge = page.locator(`[data-testid=edge][data-column-id="${column}"]`);
  const b = (await edge.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 1000, b.y + b.height / 2, { steps: 4 });
  await page.mouse.move(b.x + 2000, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await storedOf(column))?.min?.value ?? 0).toBeGreaterThan(60);
  const min = (await storedOf(column))!.min!.value;
  await infoOf(ids.agent).click();
  await expectLimit("min", String(min), "(set)");
  // A maximum below the minimum lowers the minimum to match, as a drag does.
  await typeLimit("max", "70");
  await expect.poll(() => storedOf(column)).toMatchObject({ min: { value: 70, unit: "cells" }, max: { value: 70, unit: "cells" } });
  await expectLimit("min", "70", "(set)");
  await inspector().getByTestId("inspector-reset").click();
  await expect.poll(() => storedOf(column)).toMatchObject({ min: null, max: null });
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
  await expectLimit("min", "60", "(type floor)");
  await page.evaluate(() => window.shoji.settings.set("floor.terminal", 70));
  await expectLimit("min", "70", "(type floor)");
  await page.keyboard.press("Escape");
  await expect(inspector()).toBeHidden();
  // Two terminal columns of 200 don't fit: the agent's auto-folds (the focused one never does).
  const agentColumn = (await columnOf(ids.agent))!;
  await page.evaluate(() => window.shoji.settings.set("floor.terminal", 200));
  await expect.poll(autoFolded).toEqual([agentColumn]);
  await page.evaluate(() => window.shoji.settings.reset("floor.terminal"));
  await expect.poll(autoFolded).toEqual([]);
  expect(await page.evaluate(() => window.shoji.settings.get())).toMatchObject({ "floor.terminal": 60, "floor.viewer": 640 });
  // A value out of range is refused, and changes nothing.
  expect(await page.evaluate(() => window.shoji.settings.set("floor.terminal", 20).then(() => "set", (e: Error) => e.message))).toContain("40 to 200 cols");
  expect((await page.evaluate(() => window.shoji.settings.get()))["floor.terminal"]).toBe(60);
});
