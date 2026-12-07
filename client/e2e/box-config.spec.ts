// A box's agent entries (ticket 27) in the built client: a `~/.config/shoji/box.json` in the
// scratch box's home with two claude entries, one with its own CLAUDE_CONFIG_DIR. Both are
// stand-ins that print the variable, so the test sees the entry's env reach the process it
// starts (and not the other entry's, nor a shell tile). Then the file goes bad (a sidebar warning,
// detection takes over), and the space's entry is removed ("unknown agent").
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, openNewSpace, prefix, screen, SHOWN_TILES, spaces, stopHc, typeInto, picker } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let root: string;
let home: string;
let hcPath: string;

/** A stand-in claude: says which entry it is and its CLAUDE_CONFIG_DIR, then waits. */
const standIn = (label: string) => ["sh", "-c", `echo ${label} cfg=[$CLAUDE_CONFIG_DIR]; exec sleep 600`];
const twoClaudes = {
  agents: [
    { name: "claude", kind: "claude", command: standIn("plain-claude") },
    { name: "claude-ultra", kind: "claude", command: standIn("ultra-claude"), env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" }, note: "renews 12 Dec" },
  ],
};
const writeConfig = (v: unknown) => writeFileSync(join(home, ".config", "shoji", "box.json"), typeof v === "string" ? v : JSON.stringify(v));

test.beforeAll(async () => {
  hcPath = (hc as { path: string }).path;
  dir = shortTempDir("shoji-boxcfg-");
  root = realpathSync(dir);
  // The scratch hc's HOME (`appHcEnv`): where the box's box.json lives. As the box spells it (`~`
  // expands to this), not resolved: on macOS /tmp is /private/tmp.
  home = join(dir, "hc");
  mkdirSync(join(home, ".config", "shoji"), { recursive: true });
  mkdirSync(join(root, "proj"));
  writeConfig(twoClaudes);
  ({ app, page } = await launchApp(dir, hcPath, { width: 1600, height: 900 }, "", { env: { CLAUDE_CONFIG_DIR: "" } }));
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc(hcPath, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const spaceOf = async () => (await spaces(page)).find((s) => s.project === "proj")!;
const tileText = (id: string) => screen(page, page.locator(`${SHOWN_TILES}[data-tile-id="${id}"]`)).catch(() => "");

test("the new space form lists the box's entries, then shell", async () => {
  await openNewSpace(page);
  await expect.poll(() => page.getByTestId("space-agent").locator("option").allTextContents()).toEqual(["claude", "claude-ultra", "shell"]);
  await page.getByTestId("cancel-space").click();
});

test("a space of claude-ultra starts its command with its env, ~ expanded on the box; the doc remembers the name", async () => {
  const s = await createSpace(page, join(root, "proj"), { agent: "claude-ultra" });
  expect(s.agent).toBe("claude-ultra");
  const agent = s.tiles[0]!;
  await expect.poll(() => tileText(agent.id), { timeout: 15_000 }).toContain(`ultra-claude cfg=[${home}/.claude-ultra]`);
  await expect(page.locator("[data-testid=space]", { hasText: "proj" })).toContainText("claude-ultra");
});

test("Ctrl+B A lists both entries, with the note; the plain one starts without the other's env", async () => {
  await prefix(page, "Shift+A");
  await expect(picker(page)).toBeVisible();
  const items = page.getByTestId("agent-picker-item");
  expect(await items.evaluateAll((els) => els.map((e) => e.getAttribute("data-name")))).toEqual(["claude", "claude-ultra"]);
  await expect(items.nth(1)).toContainText("renews 12 Dec");
  await expect(items.nth(1).getByTestId("agent-picker-kind")).toHaveText("claude");
  // It opens on the first entry other than the space's own.
  await expect(items.nth(0)).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeHidden();
  await expect.poll(async () => (await spaceOf()).tiles.length).toBe(2);
  await expect.poll(async () => tileText((await spaceOf()).tiles[1]!.id), { timeout: 15_000 }).toContain("plain-claude cfg=[]");
});

test("Ctrl+B a opens the space's own entry again, env and all; a shell tile gets none of it", async () => {
  const before = new Set((await spaceOf()).tiles.map((t) => t.id));
  await prefix(page, "a");
  await expect.poll(async () => (await spaceOf()).tiles.length).toBe(3);
  const added = (await spaceOf()).tiles.find((t) => !before.has(t.id))!;
  expect(added.type).toBe("agent");
  await expect.poll(() => tileText(added.id), { timeout: 15_000 }).toContain(`ultra-claude cfg=[${home}/.claude-ultra]`);
  await page.getByTestId("add-shell").click();
  await expect.poll(async () => (await spaceOf()).tiles.filter((t) => t.type === "shell").length).toBe(1);
  const shell = (await spaceOf()).tiles.find((t) => t.type === "shell")!;
  const shellTile = page.locator(`${SHOWN_TILES}[data-tile-id="${shell.id}"]`);
  await expect.poll(() => tileText(shell.id), { timeout: 15_000 }).toMatch(/\$ *$|\S/);
  await typeInto(page, shellTile, 'echo "shell-cfg=[$CLAUDE_CONFIG_DIR]"\n');
  await expect.poll(() => tileText(shell.id), { timeout: 15_000 }).toContain("shell-cfg=[]");
});

test("a bad box.json is named under the box, and the box falls back to detection (here SHOJI_AGENTS: claude and pi)", async () => {
  writeConfig({ agents: [{ name: "two words", kind: "claude" }] });
  const warning = page.locator("[data-testid=box][data-box=local]").getByTestId("box-agents-problem");
  await expect(warning).toBeVisible({ timeout: 15_000 });
  await expect(warning).toContainText('agents[0]: name "two words"');
  await openNewSpace(page);
  await expect.poll(() => page.getByTestId("space-agent").locator("option").allTextContents()).toEqual(["claude", "pi", "shell"]);
  await page.getByTestId("cancel-space").click();
  // The space's own entry is gone with the list: it still opens, and says so.
  await expect(page.locator("[data-testid=space]", { hasText: "proj" })).toContainText("unknown agent claude-ultra", { timeout: 15_000 });
  await expect(page.getByTestId("bar")).toContainText("unknown agent claude-ultra");
  await prefix(page, "a");
  await expect(page.getByTestId("keys")).toContainText("unknown agent claude-ultra");
  expect((await spaceOf()).tiles.length).toBe(4);
});

test("fixed again: the warning goes and the entry is back", async () => {
  writeConfig(twoClaudes);
  const warning = page.locator("[data-testid=box][data-box=local]").getByTestId("box-agents-problem");
  await expect(warning).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("[data-testid=space]", { hasText: "proj" })).not.toContainText("unknown agent", { timeout: 15_000 });
});
