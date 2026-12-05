// The column layout in the built client (predictable layout, ticket 03): floors in real terminal
// cells; a shrink auto-folds the column farthest from the focused one into a spine and a grow
// brings it back, so a round trip returns the same layout; a fold of yours survives; moving focus
// moves nothing; pinned columns fold last; a click on a spine unfolds. This client's state is kept
// by column id in its own config dir, the columns in the shared doc (schema 3), and an old saved
// layout is migrated. Same setup as tile.spec.ts: scratch local hc, stand-in agent, headless.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, minimums as minimumsOf, row, setMainSize, zoomToFit, SHOWN_TILES, createSpace, stopHc, appHcEnv, anyTile, spineOf, spineName, foldOf, prefix, tile } from "./app";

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
  dir = shortTempDir("shoji-lay-");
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

const cols = (id: string) => page.evaluate((id) => window.shojiTerms[id]!.cols, id);
const minimums = () => minimumsOf(page);
const layout = () => page.evaluate(() => window.shojiLayout());
const docOf = async () => {
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  try {
    return await rt.getDoc("shoji");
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

test("columns are at least their floor in real cells: 80 columns, the agent too", async () => {
  const est = await minimums();
  await zoomToFit(app, page, Math.ceil(row(est, 3) * 1.05), Math.ceil(est.height * 2.5));
  await createSpace(page, projectDir);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(1);
  ids.agent = (await page.locator(SHOWN_TILES).getAttribute("data-tile-id")) ?? "";
  ids.s1 = await addShell();
  const m = await minimums();
  height = Math.ceil(m.height * 1.5);
  await setMainSize(app, page, row(m, 1), height);
  await expect(anyTile(page, ids.agent)).toBeVisible();
  await expect(anyTile(page, ids.s1)).toBeVisible();
  await expect(page.getByTestId("main")).toHaveAttribute("data-overflow", "false");
  await expect.poll(() => cols(ids.agent)).toBeGreaterThanOrEqual(80);
  await expect.poll(() => cols(ids.s1)).toBeGreaterThanOrEqual(80);
  await expect.poll(() => cols(ids.agent)).toBeLessThanOrEqual(82);
  await expect.poll(() => cols(ids.s1)).toBeLessThanOrEqual(82);
  // The new tile is a column right of the focused one, focused; the columns are in the shared doc.
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s1]], focus: ids.s1 });
  await expect.poll(async () => JSON.stringify((await docOf()).value)).toContain(`"tiles":["${ids.s1}"]`);
});

test("a shrink auto-folds the column farthest from the focused one into a dashed spine; a grow brings it back: the same layout", async () => {
  const m = await minimums();
  await setMainSize(app, page, row(m, 3), height);
  // Each new shell goes right of the focused one: agent, s1, s2, s3; focus on s3.
  ids.s2 = await addShell();
  ids.s3 = await addShell();
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]], shown: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]], focus: ids.s3 });
  const full = await layout();

  // Room for two shown columns and two spines: the farthest unpinned (s1, then s2) fold; the agent is pinned.
  await setMainSize(app, page, row(m, 1, 2), height);
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.s3]], autoFolded: [ids.s1, ids.s2], folded: [] });
  await expect(anyTile(page, ids.s1)).toBeHidden();
  await expect(spineOf(page, ids.s1)).toHaveAttribute("data-state", "auto-folded");
  await expect(spineOf(page, ids.s1)).toHaveCSS("border-left-style", "dashed");
  await expect(spineName(page, ids.s1)).toHaveCSS("opacity", "0.55");
  await expect(spineOf(page, ids.s1)).toHaveAttribute("title", /Auto-folded/);
  await expect(page.getByTestId("spine")).toHaveCount(2);
  // Spines stand in their columns' places: between the agent and s3.
  const x = async (l: ReturnType<typeof spineOf>) => (await l.boundingBox())!.x;
  expect(await x(spineOf(page, ids.s1))).toBeGreaterThan(await x(tile(page, ids.agent)));
  expect(await x(spineOf(page, ids.s2))).toBeLessThan(await x(tile(page, ids.s3)));
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-spines.png") });

  // Focus moves between shown columns change nothing.
  await tile(page, ids.agent).locator(".term").click();
  await expect.poll(async () => (await layout()).focus).toBe(ids.agent);
  expect(await layout()).toMatchObject({ shown: [[ids.agent], [ids.s3]], autoFolded: [ids.s1, ids.s2] });
  await tile(page, ids.s3).locator(".term").click();
  await expect.poll(async () => (await layout()).focus).toBe(ids.s3);

  // Back to the full width: the same layout as before, in reverse order of folding.
  await setMainSize(app, page, row(m, 3), height);
  await expect.poll(layout).toMatchObject({ row: full.row, shown: full.shown, autoFolded: [], folded: [], focus: ids.s3 });
  await expect(page.getByTestId("spine")).toHaveCount(0);
});

test("a fold of yours is a solid spine and survives a shrink and a grow", async () => {
  const m = await minimums();
  await foldOf(page, ids.s2).click();
  await expect.poll(layout).toMatchObject({ folded: [ids.s2], shown: [[ids.agent], [ids.s1], [ids.s3]], focus: ids.s3 });
  await expect(spineOf(page, ids.s2)).toHaveAttribute("data-state", "folded");
  await expect(spineOf(page, ids.s2)).toHaveCSS("border-left-style", "solid");
  await expect(spineName(page, ids.s2)).toHaveCSS("opacity", "1");
  await setMainSize(app, page, row(m, 1, 2), height);
  await expect.poll(layout).toMatchObject({ folded: [ids.s2], autoFolded: [ids.s1], shown: [[ids.agent], [ids.s3]] });
  await setMainSize(app, page, row(m, 3), height);
  await expect.poll(layout).toMatchObject({ folded: [ids.s2], autoFolded: [], shown: [[ids.agent], [ids.s1], [ids.s3]] });
});

test("a click on a name on a spine unfolds the column and focuses the tile; with no room the farthest from it auto-folds", async () => {
  const m = await minimums();
  await setMainSize(app, page, row(m, 2, 1), height);
  await expect.poll(layout).toMatchObject({ folded: [ids.s2], shown: [[ids.agent], [ids.s1], [ids.s3]] });
  await spineName(page, ids.s2).click();
  // s2 (position 2) is shown and focused; the farthest unpinned from it is s3 (a tie with s1, the rightmost goes).
  await expect.poll(layout).toMatchObject({ folded: [], autoFolded: [ids.s3], shown: [[ids.agent], [ids.s1], [ids.s2]], focus: ids.s2 });
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-tile-id]")?.getAttribute("data-tile-id"))).toBe(ids.s2);
});

test("pinned columns auto-fold last", async () => {
  const m = await minimums();
  // Pin s1 (Ctrl+B t on it), then focus the agent: s1 is the farthest unpinned no more.
  await tile(page, ids.s1).locator(".term").click();
  await prefix(page, "t");
  await expect(tile(page, ids.s1).getByTestId("pin")).toHaveText("pinned");
  await tile(page, ids.agent).locator(".term").click();
  await setMainSize(app, page, row(m, 3), height);
  await expect.poll(layout).toMatchObject({ autoFolded: [], shown: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]], focus: ids.agent });
  await setMainSize(app, page, row(m, 1, 2), height);
  // From the agent: s3 then s2 fold (unpinned, farthest first); s1 stays though it is farther than s2.
  await expect.poll(layout).toMatchObject({ autoFolded: [ids.s3, ids.s2], shown: [[ids.agent], [ids.s1]] });
  await setMainSize(app, page, row(m, 3), height);
  await expect.poll(layout).toMatchObject({ autoFolded: [] });
  await tile(page, ids.s1).locator(".term").click();
  await prefix(page, "t");
  await expect(tile(page, ids.s1).getByTestId("pin")).toHaveText("pin");
});

test("this client's state is kept by column id in its own config file, the columns in the shared doc; both come back after a restart", async () => {
  await foldOf(page, ids.s2).click();
  await tile(page, ids.s1).locator(".term").click();
  const file = join(dir, "config", "local.json");
  const saved = () => Object.values(JSON.parse(readFileSync(file, "utf8")).spaces as Record<string, { folded: string[]; focus: string; seen: string[] }>)[0]!;
  await expect.poll(() => existsSync(file) && saved().focus).toBe(ids.s1);
  await expect.poll(() => saved().folded).toHaveLength(1);
  const columns = (await layout()).state!;
  expect(saved().folded).toEqual(columns.folded);
  expect(saved().folded).toHaveLength(1);
  const doc = (await docOf()).value as { schema: number; spaces: { columns: { id: string; tiles: string[] }[] }[] };
  expect(doc.schema).toBe(3);
  expect(doc.spaces[0]!.columns.map((c) => c.tiles)).toEqual([[ids.agent], [ids.s1], [ids.s2], [ids.s3]]);
  expect(doc.spaces[0]!.columns.find((c) => c.tiles[0] === ids.s2)!.id).toBe(saved().folded[0]);
  expect(JSON.stringify(doc)).not.toMatch(/folded|focus|"used"|badged|seen/);

  await app.close();
  ({ app, page } = await launch());
  await expect.poll(layout).toMatchObject({ folded: [ids.s2], focus: ids.s1, row: [[ids.agent], [ids.s1], [ids.s2], [ids.s3]] });
  await expect(anyTile(page, ids.s2)).toBeHidden();
  await expect(anyTile(page, ids.s1)).toBeVisible();
});

test("migration: an old saved layout and a doc without columns; this client writes its columns, folds carry over, a second client takes the shared ones", async () => {
  await app.close();
  // The doc as an older client left it: no columns, schema 1; and that client's old layout file.
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  const { value, version } = await rt.getDoc("shoji");
  const doc = value as { schema: number; spaces: Record<string, unknown>[] };
  const spaceId = doc.spaces[0]!.id as string;
  const { columns: _c, ...space } = doc.spaces[0]!;
  await rt.setDoc("shoji", { ...doc, schema: 1, spaces: [space] }, version);
  rt.close();
  const file = join(dir, "config", "local.json");
  const old = { columns: [[ids.agent], [ids.s1, ids.s3]], folded: [ids.s2], badged: [], focus: ids.s1, used: { [ids.s1]: 5 }, widths: { [ids.agent]: 900 } };
  writeFileSync(file, JSON.stringify({ schema: 1, spaces: { [spaceId]: old } }));

  ({ app, page } = await launch());
  // The old columns (the stack too), the folded tile a column of its own, in the row's order.
  await expect.poll(async () => ((await docOf()).value as { spaces: { columns?: { tiles: string[] }[] }[] }).spaces[0]!.columns?.map((c) => c.tiles)).toEqual([[ids.agent], [ids.s1, ids.s3], [ids.s2]]);
  expect(((await docOf()).value as { schema: number }).schema).toBe(3);
  await expect.poll(layout).toMatchObject({ row: [[ids.agent], [ids.s1, ids.s3], [ids.s2]], folded: [ids.s2], focus: ids.s1 });
  await expect.poll(() => (JSON.parse(readFileSync(file, "utf8")).spaces[spaceId] as Record<string, unknown>).widths).toBeUndefined();
  expect(JSON.parse(readFileSync(file, "utf8")).spaces[spaceId]).toMatchObject({ used: { [ids.s1]: 5 } });

  // A second client of the box: the shared columns, nothing folded there.
  const second = await launch("2");
  try {
    await expect.poll(() => second.page.evaluate(() => window.shojiLayout())).toMatchObject({ row: [[ids.agent], [ids.s1, ids.s3], [ids.s2]], folded: [] });
    // Its new shell, right of its focused agent, arrives here unfocused, without a badge; with no
    // room it lands auto-folded and folds nothing.
    const before = await layout();
    await second.page.getByTestId("add-shell").click();
    await expect.poll(async () => (await layout()).row.length).toBe(4);
    const l = await layout();
    const added = l.row[1]![0]!;
    expect(l).toMatchObject({ focus: ids.s1, badged: [], folded: [ids.s2], shown: before.shown, autoFolded: [...before.autoFolded, added] });
    await expect(spineOf(page, added)).toHaveAttribute("data-state", "auto-folded");
  } finally {
    await second.app.close();
  }
});
