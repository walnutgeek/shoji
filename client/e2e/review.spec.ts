// A new review brings the space's viewer back (ticket 22). The client hears what agents show on a
// box from its gateway's feed, so it knows of a review while the viewer is folded or closed. The
// gateway is this repo's `shoji gateway --supervise`, run by the client as `shoji-gateway` on the
// scratch hc, with a temp SHOJI_HOME and a free port (never 7717); the tests show artifacts by
// POSTing to it, as `show` does.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { freeLocalPort } from "../src/runtime/connect";
import { GAP_PX, MIN_WIDTH, VIEWER_CHROME } from "../src/layout/limits";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, minimums, setMainSize, SHOWN_TILES, stopHc, zoomToFit, bunPath, spaces, tile, inStrip, views } from "./app";

const hc = findHc();
const CLI = join(import.meta.dirname, "..", "..", "src", "cli.ts");
const bun = bunPath();

test.skip("missing" in hc || !bun, "missing" in hc ? hc.missing : "no bun to run the gateway with");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let port: number;
let gatewayHome: string;
let root: string;
const ids = { agent: "", viewer: "" };
const VIEWER_MIN = MIN_WIDTH.viewer.px + VIEWER_CHROME.x;

const launch = async () =>
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, "", {
    gateway: { argv: [bun, CLI, "gateway", "--supervise", "--port", String(port)], port },
    viewer: true,
    env: { SHOJI_HOME: gatewayHome, SHOJI_PORT: String(port), SHOJI_HERDR: "/bin/false" },
  }));

test.beforeAll(async () => {
  dir = shortTempDir("shoji-rv-");
  port = await freeLocalPort();
  gatewayHome = join(dir, "gateway-home");
  // Not in a git repo: each space's project is its directory's name.
  root = realpathSync(dir);
  for (const p of ["rev-one", "rev-two"]) mkdirSync(join(root, p));
  await launch();
});

test.afterAll(async () => {
  await app?.close();
  if (!dir) return;
  const pidFile = join(gatewayHome, "gateway.pid");
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
  stopHc((hc as { path: string }).path, appHcEnv(dir));
  // In case the gateway outlived its terminal: only if the pid is still this repo's gateway.
  try {
    if (pid && execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`${CLI} gateway`)) process.kill(pid, "SIGKILL");
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

const entry = (project: string) => page.locator("[data-testid=space]", { hasText: project });
const layout = () => page.evaluate(() => window.shojiLayout());
const viewers = () => page.locator(`${SHOWN_TILES}[data-type=viewer]`);
let n = 0;
/** What `show` does: a card for `project`, as a review or a plain artifact, through the gateway's API. */
async function show(project: string, review: boolean): Promise<void> {
  n++;
  const res = await fetch(`http://127.0.0.1:${port}/api/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "card", project, review, payload: { title: `Card ${n}`, options: [{ key: "A", label: "One" }, { key: "B", label: "Two" }] } }),
  });
  expect(res.status).toBe(201);
}

test("a folded viewer: a plain artifact badges it; a review unfolds it, if it fits, without taking focus", async () => {
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil((est.agent + GAP_PX + VIEWER_MIN) * 1.05), Math.ceil(est.height * 1.5));
  const space = await createSpace(page, join(root, "rev-one"));
  ids.agent = space.tiles[0]!.id;
  ids.viewer = space.tiles[1]!.id;
  const m = await minimums(page);
  await setMainSize(app, page, Math.ceil(m.agent + GAP_PX + VIEWER_MIN), Math.ceil(m.height + 2));
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent], [ids.viewer]] });
  // The gateway is up once the viewer's page is.
  await expect.poll(async () => (await views(app))[ids.viewer]?.url, { timeout: 30_000 }).toBe(`http://127.0.0.1:${port}/?project=rev-one`);
  // The client reads the box's gateway feed (a show made before that isn't heard).
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { shojiFeeds: () => Record<string, boolean> }).shojiFeeds().local), { timeout: 30_000 }).toBe(true);

  // You fold the viewer: focus goes back to the agent.
  await tile(page, ids.viewer).getByTestId("fold").click();
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent]], folded: [ids.viewer], focus: ids.agent });

  // A plain artifact: the viewer's strip item and the space's row get a badge; nothing moves.
  await show("rev-one", false);
  await expect(inStrip(page, ids.viewer)).toHaveAttribute("data-badged", "true");
  await expect(entry("rev-one").getByTestId("space-badge")).toHaveAttribute("data-badged", "true");
  expect(await layout()).toMatchObject({ columns: [[ids.agent]], folded: [ids.viewer], focus: ids.agent });

  // Another project's review on the box: not this space's.
  await show("elsewhere", true);
  await page.waitForTimeout(500);
  expect(await layout()).toMatchObject({ columns: [[ids.agent]], folded: [ids.viewer] });

  // A review: the viewer is back beside the agent, unbadged; the focus and keyboard stay on the agent.
  await show("rev-one", true);
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent], [ids.viewer]], folded: [], badged: [], focus: ids.agent });
  await expect.poll(async () => (await views(app))[ids.viewer]?.visible).toBe(true);
  await expect(entry("rev-one").getByTestId("space-badge")).toHaveAttribute("data-badged", "false");
});

test("a folded viewer with no room stays folded with a badge, and nothing else folds", async () => {
  await tile(page, ids.viewer).getByTestId("fold").click();
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent]], folded: [ids.viewer] });
  const m = await minimums(page);
  await setMainSize(app, page, Math.ceil(m.agent + 10), Math.ceil(m.height + 2));
  await show("rev-one", true);
  await expect(inStrip(page, ids.viewer)).toHaveAttribute("data-badged", "true");
  expect(await layout()).toMatchObject({ columns: [[ids.agent]], folded: [ids.viewer], focus: ids.agent });
  // Unfold it yourself, with room again.
  await setMainSize(app, page, Math.ceil(m.agent + GAP_PX + VIEWER_MIN), Math.ceil(m.height + 2));
  await inStrip(page, ids.viewer).click();
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent], [ids.viewer]], badged: [] });
});

test("a closed viewer: a review opens one again next to the agent, without taking focus; an artifact doesn't", async () => {
  await tile(page, ids.viewer).getByTestId("close").click();
  await expect(viewers()).toHaveCount(0);
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent]], focus: ids.agent });

  await show("rev-one", false);
  await page.waitForTimeout(500);
  await expect(viewers()).toHaveCount(0);

  await show("rev-one", true);
  await expect(viewers()).toHaveCount(1);
  const id = (await viewers().getAttribute("data-tile-id"))!;
  expect(id).not.toBe(ids.viewer);
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent], [id]], badged: [], focus: ids.agent });
  await expect.poll(async () => (await views(app))[id]?.url, { timeout: 15_000 }).toBe(`http://127.0.0.1:${port}/?project=rev-one`);
  await expect.poll(async () => (await views(app))[id]?.visible).toBe(true);
  // One viewer in the shared row, right after the agent.
  expect((await spaces(page)).find((s) => s.project === "rev-one")!.tiles.map((t) => t.type)).toEqual(["agent", "viewer"]);
  ids.viewer = id;
});

test("another space's review badges its sidebar row; showing that space then brings its viewer back", async () => {
  await tile(page, ids.viewer).getByTestId("close").click();
  await expect(viewers()).toHaveCount(0);
  await createSpace(page, join(root, "rev-two"));
  await expect(entry("rev-two")).toHaveAttribute("data-selected", "true");
  const flag = entry("rev-one").getByTestId("space-badge");
  await expect(flag).toHaveAttribute("data-badged", "false");

  await show("rev-one", true);
  await expect(flag).toHaveAttribute("data-badged", "true");
  // Nothing happened to the shown space.
  expect((await layout()).columns.flat()).toHaveLength(2);

  await entry("rev-one").click();
  await expect(entry("rev-one")).toHaveAttribute("data-selected", "true");
  await expect(viewers()).toHaveCount(1);
  const id = (await viewers().getAttribute("data-tile-id"))!;
  await expect.poll(layout).toMatchObject({ columns: [[ids.agent], [id]], focus: ids.agent });
  await expect(flag).toHaveAttribute("data-badged", "false");
});

const feedUp = () => app.evaluate(() => (globalThis as unknown as { shojiFeeds: () => Record<string, boolean> }).shojiFeeds().local);
const tilesOf = async (project: string) =>
  (await spaces(page)).find((s) => s.project === project)!.tiles.map((t) => t.type);

test("a review shown while the client wasn't listening brings the viewer back on connect; answered ones don't", async () => {
  // Every review so far answered, and the viewer closed: a restart reopens nothing.
  const pending = (await (await fetch(`http://127.0.0.1:${port}/api/reviews?state=pending&project=rev-one`)).json()) as { rid: string }[];
  expect(pending.length).toBeGreaterThan(0);
  for (const r of pending) {
    const res = await fetch(`http://127.0.0.1:${port}/api/reviews/${r.rid}/answer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pick: "A" }) });
    expect(res.status).toBe(200);
  }
  await viewers().getByTestId("close").click();
  await expect(viewers()).toHaveCount(0);
  await app.close();
  await launch();
  await expect(entry("rev-one")).toHaveAttribute("data-selected", "true");
  await expect.poll(feedUp, { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(1000);
  expect(await tilesOf("rev-one")).toEqual(["agent"]);

  // A review shown while the client is closed (its feed down, the gateway still up on the box).
  await app.close();
  await show("rev-one", true);
  await launch();
  await expect.poll(feedUp, { timeout: 30_000 }).toBe(true);
  await expect.poll(() => tilesOf("rev-one"), { timeout: 15_000 }).toEqual(["agent", "viewer"]);
  await expect(viewers()).toHaveCount(1);
  const id = (await viewers().getAttribute("data-tile-id"))!;
  await expect.poll(layout).toMatchObject({ focus: ids.agent });
  expect((await layout()).columns.flat()).toContain(id);
});
