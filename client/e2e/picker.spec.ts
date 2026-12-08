// Shell spaces and the agent picker (ticket 21) in the built client. Agents are stand-ins that
// print their kind and directory. A shell space opens one pinned shell tile and no agent; Ctrl+B a
// opens the space's own kind (in a shell space: the picker), Ctrl+B A the picker of kinds.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, openNewSpace, prefix, screen, SHOWN_TILES, stopHc, spaces, picker } from "./app";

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
const shownTiles = () => page.locator(SHOWN_TILES);
const selected = () => page.locator("[data-testid=agent-picker-item][data-selected=true]").getAttribute("data-kind");

test("the new space form offers claude, pi and shell; a shell space opens one pinned shell tile, idle", async () => {
  await openNewSpace(page);
  // The box's agents come with its first detection, which may land after the form opens.
  await expect(page.getByTestId("space-agent").locator("option")).toHaveText(["claude", "pi", "shell"]);
  expect(await page.getByTestId("space-agent").inputValue()).toBe("claude");
  const s = await createSpace(page, join(root, "shelly"), { agent: "shell" });
  expect(s.agent).toBe("shell");
  expect(s.tiles.map((t) => [t.type, t.pinned])).toEqual([["shell", true]]);
  await expect(shownTiles()).toHaveCount(1);
  await expect(shownTiles().first()).toHaveAttribute("data-type", "shell");
  // No agent, so nothing to report: the sidebar's dot stays idle.
  const entry = page.locator("[data-testid=space]", { hasText: "shelly" });
  await expect(entry.getByTestId("space-status")).toHaveAttribute("data-status", "");
  await expect(entry).toContainText("shell");
});

test("the form starts at the box's last choice", async () => {
  await openNewSpace(page);
  expect(await page.getByTestId("space-agent").inputValue()).toBe("shell");
  await page.getByTestId("cancel-space").click();
});

test("Ctrl+B ? lists A", async () => {
  await prefix(page, "Shift+?");
  await expect(page.getByTestId("help")).toContainText("pick its kind");
  await expect(page.getByTestId("help").locator("td.keys", { hasText: /^A$/ })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("help")).toBeHidden();
});

test("in a shell space, Ctrl+B a opens the picker; Esc closes it and starts nothing", async () => {
  await prefix(page, "a");
  await expect(picker(page)).toBeVisible();
  // A claude entry also shows its account (ticket 28): this stand-in has none it can tell, pi none at all.
  expect(await page.getByTestId("agent-picker-item").allTextContents()).toEqual([expect.stringMatching(/^cclaude(checking account…|account unknown)$/), "ppi"]);
  await page.keyboard.press("Escape");
  await expect(picker(page)).toBeHidden();
  expect((await spaceOf("shelly")).tiles).toHaveLength(1);
  // The keyboard is back in the shell tile.
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-testid=tile]")?.getAttribute("data-type") ?? null)).toBe("shell");
});

test("arrows and Enter pick a kind: an unpinned agent tile of it, in the space's directory", async () => {
  await prefix(page, "a");
  await expect(picker(page)).toBeVisible();
  expect(await selected()).toBe("claude");
  await page.keyboard.press("ArrowDown");
  expect(await selected()).toBe("pi");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeHidden();
  await expect.poll(async () => (await spaceOf("shelly")).tiles.map((t) => t.type)).toEqual(["shell", "agent"]);
  const added = (await spaceOf("shelly")).tiles[1]!;
  expect(added.pinned).toBe(false);
  const t = page.locator(`${SHOWN_TILES}[data-tile-id="${added.id}"]`);
  await expect.poll(() => screen(page, t)).toContain(`stand-in-pi-in-${join(root, "shelly")}`);
});

test("in an agent space, a opens its own kind and A the picker, on another kind; a first letter picks at once", async () => {
  const s = await createSpace(page, join(root, "agenty"), { agent: "claude" });
  await expect(shownTiles()).toHaveCount(1);
  await prefix(page, "a");
  await expect.poll(async () => (await spaceOf("agenty")).tiles.length).toBe(2);
  await expect(picker(page)).toBeHidden();
  await prefix(page, "Shift+A");
  await expect(picker(page)).toBeVisible();
  expect(await selected()).toBe("pi");
  // Typed keys never reach a terminal while it is open: "x" does nothing.
  await page.keyboard.press("x");
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("p");
  await expect(picker(page)).toBeHidden();
  await expect.poll(async () => (await spaceOf("agenty")).tiles.length).toBe(3);
  // Two claude tiles (the space's and `a`'s) and one pi.
  const screens = async () => Promise.all((await spaceOf("agenty")).tiles.map((t) => screen(page, page.locator(`${SHOWN_TILES}[data-tile-id="${t.id}"]`)).catch(() => "")));
  const dirOf = join(root, "agenty");
  await expect.poll(async () => (await screens()).map((x) => (x.includes(`stand-in-pi-in-${dirOf}`) ? "pi" : x.includes(`stand-in-agent-in-${dirOf}`) ? "claude" : "?")).sort()).toEqual(["claude", "claude", "pi"]);
  expect(s.tiles[0]!.type).toBe("agent");
});
