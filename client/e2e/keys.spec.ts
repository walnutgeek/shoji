// The Ctrl+B prefix keys in the built client: new tiles, moving focus, fold and unfold, pin,
// close, search, help and spaces, and that nothing typed after the prefix reaches the terminal
// except the literal Ctrl+B you ask for. Same setup as layout.spec.ts: scratch local hc,
// stand-in agent, headless ozone or xvfb, sizes derived from what the window actually got.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import { BoxSpaces } from "../src/space/spaces";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, minimums, row, screen as screenOf, setMainSize, zoomToFit, SHOWN_TILES, createSpace, prefix, stopHc, appHcEnv, anyTile, views, spineOf, spineName, tile } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let projectDir: string;
const ids = { agent: "", s1: "", s2: "", agent2: "" };

test.beforeAll(async () => {
  dir = shortTempDir("shoji-key-");
  projectDir = join(realpathSync(dir), "keys-project");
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

const tileIds = () => page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")!));
const layout = () => page.evaluate(() => window.shojiLayout());
const focused = async () => (await layout()).focus;
/** The tile holding the keyboard (its xterm's textarea, or anything else inside it). */
const keyboardIn = () => page.evaluate(() => (document.activeElement?.closest("[data-tile-id]") as HTMLElement | null)?.dataset.tileId ?? null);
const screen = (id: string) => screenOf(page, anyTile(page, id));

/** Ctrl+B, then one key. */

/** Runs a key command that adds a tile, and returns the new tile's id. */
async function added(key: string): Promise<string> {
  const before = new Set(await tileIds());
  await prefix(page, key);
  await expect.poll(async () => (await tileIds()).filter((i) => !before.has(i))).toHaveLength(1);
  return (await tileIds()).find((i) => !before.has(i))!;
}

test("prefix + s makes a new shell tile as a column right of the focused one and focuses it; prefix + c too", async () => {
  // Room for the agent and two shells side by side.
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil(row(est, 2) * 1.05), Math.ceil(est.height * 2.6));
  await createSpace(page, projectDir);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(1);
  ids.agent = (await tileIds())[0]!;
  await expect.poll(focused).toBe(ids.agent);
  const m = await minimums(page);
  await setMainSize(app, page, row(m, 2), Math.ceil(m.height * 2.3));

  ids.s1 = await added("s");
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.s1]], focus: ids.s1 });
  await expect.poll(keyboardIn).toBe(ids.s1);
  await expect.poll(() => screen(ids.s1)).toMatch(/\S/); // the shell's prompt
  ids.s2 = await added("c");
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.s1], [ids.s2]], focus: ids.s2 });
  await expect.poll(keyboardIn).toBe(ids.s2);
});

test("prefix + h j k l and the arrows move focus to the neighbouring column, keyboard included", async () => {
  await prefix(page, "h");
  await expect.poll(focused).toBe(ids.s1);
  await expect.poll(keyboardIn).toBe(ids.s1);
  await prefix(page, "ArrowLeft");
  await expect.poll(focused).toBe(ids.agent);
  await expect.poll(keyboardIn).toBe(ids.agent);
  await prefix(page, "l");
  await expect.poll(focused).toBe(ids.s1);
  await prefix(page, "ArrowRight");
  await expect.poll(focused).toBe(ids.s2);
  // At an edge, and up or down in a column of one, nothing moves; nor does anything else.
  await prefix(page, "j");
  await prefix(page, "k");
  await prefix(page, "l");
  await page.waitForTimeout(200);
  expect(await focused()).toBe(ids.s2);
  expect(await layout()).toMatchObject({ shown: [[ids.agent], [ids.s1], [ids.s2]], folded: [], autoFolded: [] });
  await expect.poll(keyboardIn).toBe(ids.s2);
});

test("prefix + f folds the focused tile's column, prefix + u unfolds it; focus moving onto a spine unfolds it too", async () => {
  await prefix(page, "f");
  await expect(spineOf(page, ids.s2)).toHaveAttribute("data-state", "folded");
  await expect(anyTile(page, ids.s2)).toBeHidden();
  // Focus goes to the nearest shown column, right first: none on the right, so s1.
  await expect.poll(focused).toBe(ids.s1);
  await expect.poll(keyboardIn).toBe(ids.s1);
  await prefix(page, "u");
  await expect(spineOf(page, ids.s2)).toHaveCount(0);
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.s1], [ids.s2]], folded: [], focus: ids.s2 });
  await expect.poll(keyboardIn).toBe(ids.s2);
  await prefix(page, "u");
  await expect(page.getByTestId("keys")).toContainText("Nothing is folded");

  // Fold s1 from s1: focus goes right, to s2. Then Ctrl+B h onto its spine unfolds it.
  await prefix(page, "h");
  await expect.poll(focused).toBe(ids.s1);
  await prefix(page, "f");
  await expect.poll(layout).toMatchObject({ folded: [ids.s1], focus: ids.s2 });
  await prefix(page, "h");
  await expect.poll(layout).toMatchObject({ folded: [], shown: [[ids.agent], [ids.s1], [ids.s2]], focus: ids.s1 });
  await expect.poll(keyboardIn).toBe(ids.s1);
  await prefix(page, "l");
  await expect.poll(focused).toBe(ids.s2);
});

test("prefix twice sends one literal Ctrl+B; no command key, unknown key or Escape after the prefix reaches the shell", async () => {
  // The shell reads three bytes, unbuffered, and prints them.
  await page.keyboard.type("stty -icanon min 1; head -c 3 | od -An -c; stty icanon\n");
  await page.waitForTimeout(500);
  await prefix(page, "Control+b"); // the literal: \x02
  await prefix(page, "q"); // no such command
  await expect(page.getByTestId("keys")).toContainText("q");
  await page.keyboard.press("Control+b");
  await page.keyboard.press("Escape"); // cancels
  // Pin the tile and unpin it again: commands, and its header shows the shared flag.
  await prefix(page, "t");
  await expect(tile(page, ids.s2).getByTestId("pin")).toHaveText("pinned");
  await prefix(page, "t");
  await expect(tile(page, ids.s2).getByTestId("pin")).toHaveText("pin");
  await page.keyboard.type("ab");
  // od shows exactly 002 (Ctrl+B), a, b: nothing else was read.
  await expect.poll(() => screen(ids.s2)).toMatch(/002\s+a\s+b\s*$/m);
  expect(await screen(ids.s2)).not.toMatch(/002\s+(q|t|033|002)/);
});

test("Shift+Enter sends ESC CR, the new line agents read, not the plain CR of Enter", async () => {
  await page.keyboard.type("stty -icanon -icrnl min 1; head -c 3 | od -An -c; stty icanon icrnl\n");
  await page.waitForTimeout(500);
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Enter");
  await expect.poll(() => screen(ids.s2)).toMatch(/033\s+\\r\s+\\r\s*$/m);
});

test("prefix + / searches the focused terminal: the find bar selects the match, and nothing typed there reaches the shell", async () => {
  await page.keyboard.type("echo needle-$((6*7))\n");
  await expect.poll(() => screen(ids.s2)).toMatch(/^needle-42$/m);
  const before = (await screen(ids.s2)).split("needle-42").length;
  await prefix(page, "/");
  const find = anyTile(page, ids.s2).getByTestId("find");
  await expect(find).toBeVisible();
  await expect(find).toBeFocused();
  await page.keyboard.type("needle-42");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate((id) => window.shojiTerms[id]!.getSelection(), ids.s2)).toBe("needle-42");
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-find.png") });
  await page.keyboard.press("Escape");
  await expect(find).toBeHidden();
  await expect.poll(keyboardIn).toBe(ids.s2);
  await page.waitForTimeout(300);
  expect((await screen(ids.s2)).split("needle-42").length).toBe(before);
});

test("the find bar counts matches ('2 of 3'), steps with its ↑ ↓ buttons, says 0 of 0 for none, and shows its keys", async () => {
  await page.keyboard.type("echo hay-$((3+4)) hay-$((3+4)) hay-$((3+4))\n");
  await expect.poll(() => screen(ids.s2)).toMatch(/^hay-7 hay-7 hay-7$/m);
  const before = await screen(ids.s2);
  await prefix(page, "/");
  const bar = anyTile(page, ids.s2).locator(".find");
  const count = bar.getByTestId("find-count");
  await expect(bar).toContainText("Enter / Shift+Enter");
  await page.keyboard.type("hay-7");
  await expect(count).toHaveText(/^[123] of 3$/);
  const at = () => count.textContent().then((t) => Number(t!.split(" ")[0]));
  const first = await at();
  await bar.getByTestId("find-next").click();
  await expect.poll(at).toBe((first % 3) + 1);
  await bar.getByTestId("find-prev").click();
  await expect.poll(at).toBe(first);
  // The buttons leave the keyboard in the find bar.
  await expect(bar.getByTestId("find")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(at).toBe((first % 3) + 1);
  await page.keyboard.type("-nowhere");
  await expect(count).toHaveText("0 of 0");
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await page.waitForTimeout(300);
  expect(await screen(ids.s2)).toBe(before);
});

test("prefix + v makes a viewer tile as a column right of the focused one, which prefix + x closes at once; prefix + ? lists the keys", async () => {
  const n = (await tileIds()).length;
  const viewer = await added("v");
  await expect(anyTile(page, viewer)).toHaveAttribute("data-type", "viewer");
  await expect.poll(focused).toBe(viewer);
  // Its page's view (this spec runs no gateway, so the page itself doesn't load); closing ends it.
  const viewIds = async () => Object.keys(await views(app));
  await expect.poll(viewIds).toEqual([viewer]);
  await prefix(page, "x");
  await expect(anyTile(page, viewer)).toHaveCount(0);
  await expect.poll(viewIds).toEqual([]);
  expect((await tileIds()).length).toBe(n);
  await expect.poll(focused).toBe(ids.s2);
  await expect.poll(keyboardIn).toBe(ids.s2);
  await prefix(page, "?");
  const help = page.getByTestId("help");
  await expect(help).toBeVisible();
  await expect(help).toContainText("fold the focused tile");
  await expect(help).toContainText("Ctrl+B");
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-help.png") });
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await expect.poll(keyboardIn).toBe(ids.s2);
});

test("prefix + a makes a new agent tile; prefix + x on it asks first, and on an idle shell closes at once", async () => {
  ids.agent2 = await added("a");
  await expect.poll(focused).toBe(ids.agent2);
  await expect(anyTile(page, ids.agent2)).toHaveAttribute("data-type", "agent");
  await expect.poll(() => screen(ids.agent2)).toContain(`stand-in-agent-in-${projectDir}`);
  await prefix(page, "x");
  await expect(anyTile(page, ids.agent2).getByTestId("confirm")).toBeVisible();
  await anyTile(page, ids.agent2).getByTestId("cancel-close").click();
  await expect(anyTile(page, ids.agent2)).toBeVisible();

  // Close an idle shell by key: unfold s1 if the new agent's column auto-folded it, focus it, close.
  if ((await layout()).autoFolded.includes(ids.s1)) await spineName(page, ids.s1).click();
  else await anyTile(page, ids.s1).locator(".term").click();
  await expect.poll(focused).toBe(ids.s1);
  await prefix(page, "x");
  await expect(anyTile(page, ids.s1)).toHaveCount(0);
  await expect(spineName(page, ids.s1)).toHaveCount(0);
  // Its column is gone: focus to the nearest shown column, right first.
  await expect.poll(focused).not.toBe(ids.s1);
});

test("prefix + n / p / 1-9 switch between the box's spaces", async () => {
  // A second space, made by another client of the box.
  const rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  const other = join(realpathSync(dir), "other-project");
  mkdirSync(other);
  const spaces = await BoxSpaces.open(rt, { agents: { claude: ["sh", "-c", "echo second-space; exec sleep 600"] }, viewer: false });
  try {
    await spaces.createSpace({ dir: other, agent: "claude" });
  } finally {
    spaces.close();
    rt.close();
  }
  await expect(page).toHaveTitle(/\/keys-project · local/);
  const first = await layout();
  await prefix(page, "n");
  await expect(page).toHaveTitle(/\/other-project · local/);
  // The shown tiles (the first space's stay mounted, hidden: it is the space used last).
  const shown = page.locator(`${SHOWN_TILES}:visible`);
  await expect(shown).toHaveCount(1);
  await expect(shown).toHaveAttribute("data-type", "agent");
  await expect.poll(async () => screen((await shown.getAttribute("data-tile-id"))!)).toContain("second-space");
  await prefix(page, "1");
  await expect(page).toHaveTitle(/\/keys-project · local/);
  // The first space comes back as this client left it.
  await expect.poll(async () => (await layout()).shown).toEqual(first.shown);
  await expect.poll(focused).toBe(first.focus);
  for (const id of first.shown.flat()) await expect(anyTile(page, id)).toBeVisible();
  await prefix(page, "p"); // wraps around to the last
  await expect(page).toHaveTitle(/\/other-project · local/);
  await prefix(page, "2"); // already shown: nothing changes
  await expect(page).toHaveTitle(/\/other-project · local/);
  await prefix(page, "9"); // no ninth space
  await expect(page).toHaveTitle(/\/other-project · local/);
});
