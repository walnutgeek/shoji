// The terminal font in the built client (tickets 21, 22): with no settings file a terminal is in
// the bundled JetBrains Mono at 14; a new size or line height in the settings dialog re-fits open
// terminals at once (their cols and rows change, the pty gets the resize, the layout's cell
// follows); the font field's dropdown lists JetBrains Mono first, then this machine's monospace
// fonts, and picking one applies it at once; a font that isn't installed says so in the field,
// falls back to the system's monospace font, and nothing breaks, a restart included. Which fonts
// are installed differs between machines (and CI may have only one or two), so the dropdown is
// checked for its first entry and order, and a second entry is picked only if there is one. Same setup as settings.spec.ts: scratch local hc, stand-in agent,
// headless.
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { orderFonts } from "../src/settings/font-list";
import { launchApp, createSpace, screen as screenOf, setMainSize, SHOWN_TILES, stopHc, appHcEnv, typeInto, zoomToFit } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;

/** Room for the agent and a shell side by side even at 20 px (two 60-column floors of 12 px cells), zoomed out on a small screen. */
const MAIN = { width: 1800, height: 700 };
async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const l = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 });
  await zoomToFit(l.app, l.page, MAIN.width, MAIN.height);
  await setMainSize(l.app, l.page, MAIN.width, MAIN.height);
  return l;
}

test.beforeAll(async () => {
  dir = shortTempDir("shoji-font-");
  mkdirSync(join(realpathSync(dir), "proj"));
  ({ app, page } = await launch());
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const dialog = () => page.getByTestId("settings");
const field = (key: string) => dialog().getByTestId(`setting-${key}`).getByTestId("field-input");
const shell = () => page.locator(`${SHOWN_TILES}[data-type=shell]`).first();
const shellId = async () => (await shell().getAttribute("data-tile-id"))!;
/** The shell's xterm: its font options and size. */
const termOf = async () =>
  page.evaluate((id) => {
    const t = window.shojiTerms[id]!;
    return { fontFamily: t.options.fontFamily, fontSize: t.options.fontSize, lineHeight: t.options.lineHeight, cols: t.cols, rows: t.rows };
  }, await shellId());
const cell = () => page.evaluate(() => window.shojiCell());

/** Sets a setting in the dialog, as you would, and closes it. */
async function set(key: string, value: string): Promise<void> {
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(dialog()).toBeVisible();
  await field(key).fill(value);
  await expect.poll(() => page.evaluate(async (k) => String((await window.shoji.settings.get())[k as "terminal.font"]), key)).toBe(value);
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
}

const fontField = () => dialog().getByTestId("setting-terminal.font");
const options = () => fontField().getByTestId("font-option");

/** The pty's size as the shell sees it matches the xterm's. */
async function ptyMatches(): Promise<void> {
  const { rows, cols } = await termOf();
  await typeInto(page, shell(), "clear; stty size\n");
  await expect.poll(() => screenOf(page, shell())).toMatch(new RegExp(`^${rows} ${cols}$`, "m"));
}

test("with no settings file a terminal renders in the bundled JetBrains Mono at 14", async () => {
  expect(existsSync(join(dir, "config", ".settings.json"))).toBe(false);
  // With no terminal mounted yet the cell is measured from the font, as xterm measures it.
  const measured = await cell();
  await createSpace(page, join(realpathSync(dir), "proj"));
  await page.getByTestId("add-shell").click();
  await expect(shell()).toBeVisible();
  expect(await termOf()).toMatchObject({ fontFamily: '"JetBrains Mono", monospace', fontSize: 14, lineHeight: 1 });
  // The terminal lays out the same row height; the width as well, within xterm's DOM renderer's rounding (the WebGL one floors it).
  const laid = await cell();
  expect(laid.height).toBe(measured.height);
  expect(Math.abs(laid.width - measured.width)).toBeLessThan(1);
  // The bundled face is loaded (from the build's fonts/, not an installed copy), and the page uses it.
  const faces = await page.evaluate(() => [...document.fonts].map((f) => ({ family: f.family.replace(/"/g, ""), weight: f.weight, status: f.status })));
  expect(faces).toContainEqual({ family: "JetBrains Mono", weight: "400", status: "loaded" });
  expect(await page.evaluate(() => document.fonts.check('14px "JetBrains Mono"'))).toBe(true);
  // The build put the faces and their licence beside the page.
  for (const name of ["JetBrainsMono-Regular.woff2", "JetBrainsMono-Bold.woff2", "OFL.txt"]) {
    expect(existsSync(join(import.meta.dirname, "..", "out", "renderer", "fonts", name)), name).toBe(true);
  }
  await ptyMatches();
});

test("a new size re-fits open terminals at once: fewer cols and rows, the pty resized, a bigger cell", async () => {
  const before = await termOf();
  const was = await cell();
  await expect(page.locator(SHOWN_TILES).filter({ visible: true })).toHaveCount(2);
  await set("terminal.fontSize", "20");
  await expect.poll(async () => (await termOf()).fontSize).toBe(20);
  await expect.poll(async () => (await termOf()).cols).toBeLessThan(before.cols);
  expect((await termOf()).rows).toBeLessThan(before.rows);
  const now = await cell();
  expect(now.width).toBeGreaterThan(was.width);
  expect(now.height).toBeGreaterThan(was.height);
  // Both still fit, so the shell's column is as wide as before.
  await expect(page.locator(SHOWN_TILES).filter({ visible: true })).toHaveCount(2);
  await ptyMatches();
});

test("a new line height re-fits too: fewer rows, as many cols, a taller cell", async () => {
  const before = await termOf();
  const was = await cell();
  await set("terminal.lineHeight", "1.5");
  await expect.poll(async () => (await termOf()).rows).toBeLessThan(before.rows);
  expect(await termOf()).toMatchObject({ lineHeight: 1.5, cols: before.cols });
  const now = await cell();
  expect(now.width).toBeCloseTo(was.width, 5);
  expect(now.height).toBeGreaterThan(was.height * 1.3);
  await ptyMatches();
});

test("the font dropdown lists JetBrains Mono first, then the installed monospace fonts; picking one applies it at once", async () => {
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(dialog()).toBeVisible();
  await expect(fontField().getByTestId("font-list")).toBeHidden();
  await fontField().getByTestId("font-open").click();
  await expect(fontField().getByTestId("font-list")).toBeVisible();
  await expect(options().first()).toHaveAttribute("data-font", "JetBrains Mono");
  await expect(options().first()).toContainText("bundled");
  // Each entry is drawn in its own font.
  expect(await options().first().evaluate((li) => getComputedStyle(li).fontFamily)).toBe('"JetBrains Mono", monospace');
  // The list is filled in once the fonts are counted; then no name is in it twice.
  await expect(fontField().getByTestId("font-list")).toHaveAttribute("aria-busy", "false");
  const fonts = await options().evaluateAll((lis) => lis.map((li) => li.getAttribute("data-font")!));
  expect(new Set(fonts.map((f) => f.toLowerCase())).size).toBe(fonts.length);
  // In the dropdown's order: the bundled one, the popular ones installed, the rest A to Z.
  expect(fonts).toEqual(orderFonts(fonts.slice(1)));
  const listed = await page.evaluate(() => typeof window.queryLocalFonts);
  test.info().annotations.push({ type: "fonts", description: `queryLocalFonts: ${listed}; listed: ${fonts.join(", ")}` });
  await expect(fontField().getByTestId("font-note")).toBeHidden();

  // Typing narrows the list to the names holding what is typed.
  await fontField().getByTestId("field-input").fill("jetbr");
  await expect.poll(() => options().evaluateAll((lis) => lis.map((li) => li.getAttribute("data-font")!))).toEqual(fonts.filter((f) => f.toLowerCase().includes("jetbr")));
  // ArrowDown and Enter pick the highlighted entry (the first).
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(fontField().getByTestId("font-list")).toBeHidden();
  await expect(fontField().getByTestId("field-input")).toHaveValue("JetBrains Mono");
  await expect(fontField().getByTestId("field-error")).toBeHidden();

  const other = fonts[1];
  if (other === undefined) {
    test.info().annotations.push({ type: "skipped", description: "no installed monospace font besides the bundled one here, so none to pick" });
  } else {
    await fontField().getByTestId("font-open").click();
    await options().nth(1).click();
    await expect(fontField().getByTestId("font-list")).toBeHidden();
    await expect(fontField().getByTestId("field-input")).toHaveValue(other);
    await expect.poll(() => page.evaluate(async () => (await window.shoji.settings.get())["terminal.font"])).toBe(other);
    await expect.poll(async () => (await termOf()).fontFamily).toBe(`"${other}", monospace`);
    await expect(fontField().getByTestId("font-note")).toBeHidden();
    await ptyMatches();
  }
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
});

test("a font that isn't installed says so in the field and falls back to monospace; the terminal still works, after a restart too", async () => {
  await set("terminal.font", "No Such Font 21");
  await expect.poll(async () => (await termOf()).fontFamily).toBe('"No Such Font 21", monospace');
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(fontField().getByTestId("font-note")).toHaveText("not installed — using the fallback");
  await expect(fontField().getByTestId("field-input")).toHaveValue("No Such Font 21");
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
  const c = await cell();
  expect(c.width).toBeGreaterThan(0);
  expect(c.height).toBeGreaterThan(0);
  await ptyMatches();
  await typeInto(page, shell(), "echo font-$((20+1))\n");
  await expect.poll(() => screenOf(page, shell())).toMatch(/^font-21$/m);

  // Starting with it set doesn't wait for a font that never loads.
  await app.close();
  const started = Date.now();
  ({ app, page } = await launch());
  expect(Date.now() - started).toBeLessThan(30_000);
  await expect(shell()).toBeVisible();
  expect(await termOf()).toMatchObject({ fontFamily: '"No Such Font 21", monospace', fontSize: 20, lineHeight: 1.5 });
  await ptyMatches();
});
