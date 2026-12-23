// The + tile dialog and shell spaces in the built client. Agents are stand-ins that print their kind
// and directory. The sidebar's footer opens the dialog, and so does Ctrl+B A (in a shell space,
// Ctrl+B a too): the box's agents, the space's own first, then a shell and a viewer. It opens over
// the gap the new column goes in, which a line marks. A shell space opens one pinned shell tile and
// no agent.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { GAP_PX } from "../src/layout/limits";
import { findHc, shortTempDir } from "../test/hc";
import { newShell, appHcEnv, createSpace, launchApp, openNewSpace, prefix, screen, SHOWN_TILES, stopHc, spaces, foldOf, spineName, tile, tileDialog } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let root: string;
let hcPath: string;

test.beforeAll(async () => {
  hcPath = (hc as { path: string }).path;
  dir = shortTempDir("shoji-pick-");
  root = realpathSync(dir);
  for (const p of ["shelly", "agenty"]) mkdirSync(join(root, p));
  ({ app, page } = await launchApp(dir, hcPath, { width: 1600, height: 900 }));
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc(hcPath, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const spaceOf = async (project: string) => (await spaces(page)).find((s) => s.project === project)!;
const line = () => page.getByTestId("new-column-line");
const names = () => page.getByTestId("tile-dialog-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
const shownTiles = () => page.locator(SHOWN_TILES);
const selected = () => page.locator("[data-testid=tile-dialog-item][data-selected=true]").getAttribute("data-name");

/** Closes a tile without asking, on the terminal it has now. */
const closeTile = (id: string) =>
  page.evaluate(async (id) => {
    const tiles = (await window.shoji.spaces.state("local")).spaces.flatMap((s) => s.tiles);
    await window.shoji.tile.close(`local/${id}`, tiles.find((t) => t.id === id)!.terminal);
  }, id);

test("with no space: the main area says so, + tile is disabled, and the title names the box", async () => {
  await expect(page.getByTestId("main")).toContainText("No space yet: make one in the sidebar.");
  await expect(page.getByTestId("add-tile")).toBeDisabled();
  await expect(page).toHaveTitle("local — Shoji");
  await expect(page.getByTestId("bar")).toHaveCount(0);
  // Nothing above the main area.
  expect((await page.getByTestId("main").boundingBox())!.y).toBeLessThanOrEqual(4);
});

test("the new space form offers claude, pi and shell; a shell space opens one pinned shell tile, idle", async () => {
  await openNewSpace(page);
  // The box's agents come with its first detection, which may land after the form opens.
  await expect(page.getByTestId("space-agent").locator("option")).toHaveText(["claude", "pi", "shell"]);
  await expect(page.getByTestId("space-agent")).toHaveValue("claude");
  const s = await createSpace(page, join(root, "shelly"), { agent: "shell" });
  expect(s.agent).toBe("shell");
  expect(s.tiles.map((t) => [t.type, t.pinned])).toEqual([["shell", true]]);
  await expect(shownTiles()).toHaveCount(1);
  await expect(shownTiles().first()).toHaveAttribute("data-type", "shell");
  // No agent, so nothing to report: the sidebar's dot stays idle.
  const entry = page.locator("[data-testid=space]", { hasText: "shelly" });
  await expect(entry.getByTestId("space-status")).toHaveAttribute("data-status", "");
  await expect(entry).toContainText("shell");
  // The full path, on the row and in the window's title.
  await expect(entry).toHaveAttribute("title", join(root, "shelly"));
  await expect(page).toHaveTitle(`${join(root, "shelly")} · local — Shoji`);
  await expect(page.getByTestId("no-space")).toBeHidden();
  await expect(page.getByTestId("add-tile")).toBeEnabled();
});

test("the form starts at the box's last choice", async () => {
  await openNewSpace(page);
  expect(await page.getByTestId("space-agent").inputValue()).toBe("shell");
  await page.getByTestId("cancel-space").click();
});

test("Ctrl+B ? lists A", async () => {
  await prefix(page, "Shift+?");
  await expect(page.getByTestId("help")).toContainText("+ tile: pick any agent");
  await expect(page.getByTestId("help").locator("td.keys", { hasText: /^A$/ })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("help")).toBeHidden();
});

test("the footer's ? shows the same help, and hides it", async () => {
  await page.getByTestId("help-open").click();
  await expect(page.getByTestId("help")).toContainText("Ctrl+B, then:");
  await page.getByTestId("help-open").click();
  await expect(page.getByTestId("help")).toBeHidden();
});

test("in a shell space, Ctrl+B a opens the dialog; Esc closes it and starts nothing", async () => {
  await prefix(page, "a");
  await expect(tileDialog(page)).toBeVisible();
  // A claude entry also shows its account (ticket 28): this stand-in has none it can tell, pi none at all.
  expect(await page.getByTestId("tile-dialog-item").allTextContents()).toEqual([expect.stringMatching(/^1claude(checking account…|account unknown)$/), "2pi", "sshell", "vviewer"]);
  // No agent is the space's own: a does nothing.
  await page.keyboard.press("a");
  await expect(tileDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tileDialog(page)).toBeHidden();
  expect((await spaceOf("shelly")).tiles).toHaveLength(1);
  // The keyboard is back in the shell tile.
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-testid=tile]")?.getAttribute("data-type") ?? null)).toBe("shell");
});

test("arrows and Enter pick a kind: an unpinned agent tile of it, in the space's directory", async () => {
  await prefix(page, "a");
  await expect(tileDialog(page)).toBeVisible();
  expect(await selected()).toBe("claude");
  await page.keyboard.press("ArrowDown");
  expect(await selected()).toBe("pi");
  await page.keyboard.press("Enter");
  await expect(tileDialog(page)).toBeHidden();
  await expect.poll(async () => (await spaceOf("shelly")).tiles.map((t) => t.type)).toEqual(["shell", "agent"]);
  const added = (await spaceOf("shelly")).tiles[1]!;
  expect(added.pinned).toBe(false);
  const t = page.locator(`${SHOWN_TILES}[data-tile-id="${added.id}"]`);
  await expect.poll(() => screen(page, t)).toContain(`stand-in-pi-in-${join(root, "shelly")}`);
});

test("in an agent space, a opens its own agent and A the dialog, on that agent; a number picks another at once", async () => {
  const s = await createSpace(page, join(root, "agenty"), { agent: "pi" });
  await expect(shownTiles()).toHaveCount(1);
  await prefix(page, "a");
  await expect.poll(async () => (await spaceOf("agenty")).tiles.length).toBe(2);
  await expect(tileDialog(page)).toBeHidden();
  await prefix(page, "Shift+A");
  await expect(tileDialog(page)).toBeVisible();
  expect(await names()).toEqual(["pi", "claude", "shell", "viewer"]);
  expect(await selected()).toBe("pi");
  // Typed keys never reach a terminal while it is open: "x" does nothing.
  await page.keyboard.press("x");
  await expect(tileDialog(page)).toBeVisible();
  await page.keyboard.press("2");
  await expect(tileDialog(page)).toBeHidden();
  await expect.poll(async () => (await spaceOf("agenty")).tiles.length).toBe(3);
  // Two pi tiles (the space's and `a`'s) and one claude.
  const screens = async () => Promise.all((await spaceOf("agenty")).tiles.map((t) => screen(page, page.locator(`${SHOWN_TILES}[data-tile-id="${t.id}"]`)).catch(() => "")));
  const dirOf = join(root, "agenty");
  await expect.poll(async () => (await screens()).map((x) => (x.includes(`stand-in-pi-in-${dirOf}`) ? "pi" : x.includes(`stand-in-agent-in-${dirOf}`) ? "claude" : "?")).sort()).toEqual(["claude", "pi", "pi"]);
  expect(s.tiles[0]!.type).toBe("agent");
});

test("agent tiles name their entry, in headers and on spines, the space's own too", async () => {
  const [own, , other] = (await spaceOf("agenty")).columns.flatMap((c) => c.tiles);
  const named = async (id: string, text: string) => {
    const spine = spineName(page, id);
    await expect((await spine.count()) ? spine : tile(page, id).getByTestId("tile-title")).toContainText(text);
  };
  await named(own!, "agent · pi");
  await named(other!, "agent · claude");
  // The same on a spine.
  if (await spineName(page, own!).count()) await spineName(page, own!).click();
  await expect(tile(page, own!).getByTestId("tile-title")).toHaveText("agent · pi · pinned");
  await foldOf(page, own!).click();
  await expect(spineName(page, own!)).toContainText("agent · pi t");
  await spineName(page, own!).click();
  await expect(tile(page, own!)).toBeVisible();
});

/** The shown space's row: each column's tiles. */
const columns = () => page.evaluate(() => window.shojiLayout().row);
const middle = (b: { x: number; width: number }) => b.x + b.width / 2;

test("the dialog adds each kind of tile right of the focused column, where its line is, by mouse and by key", async () => {
  const first = (await columns())[0]![0]!;
  for (const [name, type, key] of [["claude", "agent", "2"], ["pi", "agent", "a"], ["shell", "shell", "s"], ["viewer", "viewer", "v"]] as const) {
    for (const by of ["mouse", "key"] as const) {
      // Focused in its header, whatever is in the tile.
      await tile(page, first).getByTestId("tile-title").click();
      await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(first);
      const before = await columns();
      if (by === "mouse") await page.getByTestId("add-tile").click();
      else await prefix(page, "Shift+A");
      await expect(tileDialog(page)).toBeVisible();
      // The line is in the gap right of the focused column, the dialog centred on it and in the main area's height.
      const [l, d, t, m] = await Promise.all([line(), tileDialog(page), tile(page, first), page.getByTestId("main")].map(async (x) => (await x.boundingBox())!));
      expect(Math.abs(middle(l!) - (t!.x + t!.width + GAP_PX / 2))).toBeLessThanOrEqual(1);
      expect(Math.abs(l!.height - m!.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(middle(d!) - middle(l!))).toBeLessThanOrEqual(1);
      expect(Math.abs(d!.y + d!.height / 2 - (m!.y + m!.height / 2))).toBeLessThanOrEqual(1);
      if (by === "mouse") await tileDialog(page).locator(`[data-name=${name}]`).click();
      else await page.keyboard.press(key);
      await expect(tileDialog(page)).toBeHidden();
      await expect(line()).toHaveCount(0);
      await expect.poll(async () => (await columns()).length).toBe(before.length + 1);
      const after = await columns();
      const added = after[1]![0]!;
      expect(after).toEqual([before[0], [added], ...before.slice(1)]);
      await expect(tile(page, added)).toHaveAttribute("data-type", type);
      await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(added);
      await closeTile(added);
      await expect.poll(columns).toEqual(before);
    }
  }
});

test("right of the last column the dialog is shifted to stay in the window, and the line still marks the place", async () => {
  await page.keyboard.press("Escape");
  const last = (await columns()).at(-1)![0]!;
  if (await spineName(page, last).count()) await spineName(page, last).click();
  await tile(page, last).getByTestId("tile-title").click();
  await page.getByTestId("add-tile").click();
  await expect(line()).toBeVisible();
  const width = await page.evaluate(() => window.innerWidth);
  const [l, d, t] = await Promise.all([line(), tileDialog(page), tile(page, last)].map(async (x) => (await x.boundingBox())!));
  // The line ends where the row does.
  expect(Math.abs(l!.x + l!.width - (t!.x + t!.width))).toBeLessThanOrEqual(1);
  expect(d!.x + d!.width).toBeLessThanOrEqual(width - 7);
  expect(middle(d!)).toBeLessThan(middle(l!));
  const before = await columns();
  // The button again closes it, and so does a press outside.
  await page.getByTestId("add-tile").click();
  await expect(tileDialog(page)).toBeHidden();
  await page.getByTestId("add-tile").click();
  await tile(page, last).locator(".term").click({ position: { x: 5, y: 5 } });
  await expect(tileDialog(page)).toBeHidden();
  await newShell(page);
  await expect.poll(async () => (await columns()).length).toBe(before.length + 1);
  expect((await columns()).slice(0, -1)).toEqual(before);
});

test("with no tiles the dialog is centred, with no line", async () => {
  for (const id of (await columns()).flat()) await closeTile(id);
  await expect(shownTiles()).toHaveCount(0);
  await prefix(page, "Shift+A");
  await expect(tileDialog(page)).toBeVisible();
  await expect(line()).toHaveCount(0);
  const [d, m] = [(await tileDialog(page).boundingBox())!, (await page.getByTestId("main").boundingBox())!];
  expect(Math.abs(middle(d) - middle(m))).toBeLessThanOrEqual(1);
  await page.keyboard.press("s");
  await expect(shownTiles()).toHaveCount(1);
});
