// Links in a shell tile (ticket 44): Ctrl+click (Cmd+click on macOS) on an OSC 8 hyperlink or on a
// bare https:// URL opens it through the main process, and no new window ever appears. A plain
// click opens nothing, and dragging across a link still selects it (and, with copy on select on,
// copies it). A window.open from the page is denied too, its http(s) URL opened the same way. The
// main process's `shell.openExternal` and clipboard are stubbed for the spec: they record each URL
// and each copy instead of starting the machine's browser or touching its clipboard.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { newShell, appHcEnv, createSpace, launchApp, minimums, row, setMainSize, SHOWN_TILES, stopHc, typeInto, zoomToFit } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;

const MODIFIER = process.platform === "darwin" ? "Meta" : "Control";

test.beforeAll(async () => {
  dir = shortTempDir("shoji-links-");
  const projectDir = join(realpathSync(dir), "links-project");
  mkdirSync(projectDir);
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }));
  // Room for the agent and a shell side by side, from the font's cell, as in clipboard.spec.ts.
  const est = await minimums(page);
  const size = { width: Math.ceil(row(est, 1) * 1.1), height: Math.ceil(est.height * 1.4) };
  await zoomToFit(app, page, size.width, size.height);
  await setMainSize(app, page, size.width, size.height);
  await app.evaluate(({ shell, clipboard }) => {
    const opened: string[] = [];
    (globalThis as { shojiOpened?: string[] }).shojiOpened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
    const copied: string[] = [];
    (globalThis as { shojiCopied?: string[] }).shojiCopied = copied;
    clipboard.writeText = async (t: string) => void copied.push(t);
    if (clipboard.selection) clipboard.selection.writeText = async () => {};
  });
  await createSpace(page, projectDir, { agent: "claude" });
  await newShell(page);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(2);
  // An OSC 8 link whose text is not its URL, and a bare URL, each on its own line. Printed with
  // printf's escapes, so the command line itself holds neither.
  await typeInto(page, shell(), `clear; printf '\\033]8;;https://example.com/osc8\\033\\\\osc-link-text\\033]8;;\\033\\\\\\n'; printf 'see https://example.com/%s for more\\n' bare\n`);
  await expect.poll(() => cellOf("osc-link-text")).not.toBeNull();
  await expect.poll(() => cellOf("https://example.com/bare")).not.toBeNull();
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const shell = () => page.locator(`${SHOWN_TILES}[data-type=shell]`);
const shellId = async () => (await shell().getAttribute("data-tile-id"))!;
const opened = () => app.evaluate(() => (globalThis as { shojiOpened?: string[] }).shojiOpened!);
const copied = () => app.evaluate(() => (globalThis as { shojiCopied?: string[] }).shojiCopied!);
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const selection = async () => page.evaluate((id) => window.shojiTerms[id]!.getSelection(), await shellId());
const pointer = () => shell().locator(".xterm-screen").evaluate((e) => e.classList.contains("xterm-cursor-pointer"));

/** Where `text` starts on the shell's screen (in cells), with the screen's size; null if not shown. */
async function cellOf(text: string) {
  return page.evaluate(({ id, text }) => {
    const t = window.shojiTerms[id]!;
    const b = t.buffer.active;
    for (let y = 0; y < t.rows; y++) {
      const x = (b.getLine(b.viewportY + y)?.translateToString(true) ?? "").indexOf(text);
      if (x >= 0) return { x, y, cols: t.cols, rows: t.rows };
    }
    return null;
  }, { id: await shellId(), text });
}

/** The page point `dx` cells into `text` on the shell's screen, halfway down its row. */
async function pointIn(text: string, dx: number) {
  const at = (await cellOf(text))!;
  const box = (await shell().locator(".xterm-screen").boundingBox())!;
  return { x: box.x + (at.x + dx) * (box.width / at.cols), y: box.y + (at.y + 0.5) * (box.height / at.rows) };
}

/** Moves onto the link, as a hand would before clicking: xterm finds the link under the mouse on a move. */
async function hover(text: string, dx = 3.5) {
  const p = await pointIn(text, dx);
  await page.mouse.move(p.x - 40, p.y);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  return p;
}

async function click(text: string, modifier: boolean) {
  await hover(text);
  if (modifier) await page.keyboard.down(MODIFIER);
  await page.mouse.down();
  await page.mouse.up();
  if (modifier) await page.keyboard.up(MODIFIER);
}

test("a plain click on either link opens nothing", async () => {
  await click("osc-link-text", false);
  await click("https://example.com/bare", false);
  await page.waitForTimeout(500);
  expect(await opened()).toEqual([]);
  expect(await windows()).toBe(1);
});

test("a link looks like one only while the modifier is held", async () => {
  await hover("https://example.com/bare");
  await page.waitForTimeout(100);
  expect(await pointer()).toBe(false);
  await page.keyboard.down(MODIFIER);
  await expect.poll(pointer).toBe(true);
  await page.keyboard.up(MODIFIER);
  await expect.poll(pointer).toBe(false);
  // Reaching an OSC 8 link with the modifier already held shows it as a link at once.
  await page.mouse.move(0, 0);
  await page.keyboard.down(MODIFIER);
  await hover("osc-link-text");
  await expect.poll(pointer).toBe(true);
  await page.keyboard.up(MODIFIER);
  await expect.poll(pointer).toBe(false);
});

test("Ctrl+click (Cmd+click on macOS) on an OSC 8 link opens its URL outside, with no new window", async () => {
  await click("osc-link-text", true);
  await expect.poll(opened).toEqual(["https://example.com/osc8"]);
  await page.waitForTimeout(300);
  expect(await windows()).toBe(1);
});

test("Ctrl+click (Cmd+click on macOS) on a bare URL opens it outside, with no new window", async () => {
  await click("https://example.com/bare", true);
  await expect.poll(opened).toEqual(["https://example.com/osc8", "https://example.com/bare"]);
  await page.waitForTimeout(300);
  expect(await windows()).toBe(1);
});

test("dragging across a link selects it as before, copies it with copy on select on, and opens nothing", async () => {
  await page.evaluate(() => window.shoji.settings.set("terminal.copyOnSelect", true));
  const before = await opened();
  const copiedBefore = await copied();
  const url = "https://example.com/bare";
  // From just inside its first cell to just inside its last: xterm rounds to the nearer cell edge.
  const from = await pointIn(url, 0.2);
  const to = await pointIn(url, url.length - 0.2);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(selection).toBe("https://example.com/bare");
  await expect.poll(copied).toEqual([...copiedBefore, "https://example.com/bare"]);
  await page.waitForTimeout(300);
  expect(await opened()).toEqual(before);
});

test("a window.open from the page is denied: an http(s) URL opens outside, anything else nowhere", async () => {
  const before = await opened();
  await page.evaluate(() => {
    window.open("https://example.com/popup");
    window.open("file:///etc/passwd");
    window.open("javascript:alert(1)");
  });
  await expect.poll(opened).toEqual([...before, "https://example.com/popup"]);
  await page.waitForTimeout(300);
  expect(await opened()).toEqual([...before, "https://example.com/popup"]);
  expect(await windows()).toBe(1);
});
