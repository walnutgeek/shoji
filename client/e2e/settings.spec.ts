// The settings dialog in the built client (ticket 18): opened by Ctrl+, and by the gear in the
// sidebar footer; the terminal floor set there changes how many columns fit at once, without a
// restart; ↺ brings back the default; a value out of range shows its problem and changes nothing;
// the value is still there after a restart. Same setup as inspector.spec.ts: scratch local hc,
// stand-in agent, headless.
import { mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, minimums, row, setMainSize, zoomToFit, SHOWN_TILES, createSpace, stopHc, appHcEnv } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;

const launch = () => launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 });

test.beforeAll(async () => {
  dir = shortTempDir("shoji-settings-");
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
const terminal = () => dialog().getByTestId("setting-floor.terminal");
const input = () => terminal().getByTestId("field-input");
const shownColumns = async () => (await page.evaluate(() => window.shojiLayout())).shown.length;
const terminalFloor = async () => (await page.evaluate(() => window.shoji.settings.get()))["floor.terminal"];

async function addShell(): Promise<void> {
  const before = await page.locator(SHOWN_TILES).count();
  await page.getByTestId("add-shell").click();
  await expect(page.locator(SHOWN_TILES)).toHaveCount(before + 1);
}

test("Ctrl+, opens the settings and closes them; so does Escape", async () => {
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(dialog()).toBeVisible();
  await expect(dialog().getByText("Terminal floor")).toBeVisible();
  await expect(dialog().getByText("Viewer floor")).toBeVisible();
  await expect(input()).toHaveValue("60");
  await expect(terminal().getByTestId("field-unit")).toHaveText("cols");
  await expect(dialog().getByTestId("setting-floor.viewer").getByTestId("field-input")).toHaveValue("640");
  await expect(dialog().getByTestId("setting-floor.viewer").getByTestId("field-unit")).toHaveText("px");
  // At the defaults, no ↺.
  await expect(dialog().getByTestId("field-reset")).toHaveCount(2);
  for (const r of await dialog().getByTestId("field-reset").all()) await expect(r).toBeHidden();
  // The keyboard is in the first field.
  await expect(input()).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(dialog()).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(dialog()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
});

test("the gear opens them; the terminal floor changes how many columns fit, at once; ↺ brings back 60", async () => {
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil(row(est, 2) * 1.3), Math.ceil(est.height * 2.5));
  await createSpace(page, join(realpathSync(dir), "proj"));
  await expect(page.locator(SHOWN_TILES)).toHaveCount(1);
  await addShell();
  await addShell();
  const m = await minimums(page);
  // Room for three columns at 60, and 10 cells to spare: at 70 they no longer fit.
  await setMainSize(app, page, row(m, 2) + Math.ceil(10 * (await page.evaluate(() => window.shojiCell().width))), Math.ceil(m.height * 1.5));
  await expect.poll(shownColumns).toBe(3);

  await page.getByTestId("settings-open").click();
  await expect(dialog()).toBeVisible();
  await input().fill("70");
  await expect.poll(terminalFloor).toBe(70);
  await expect.poll(shownColumns).toBe(2);
  await expect(terminal().getByTestId("field-reset")).toBeVisible();
  // Still open, and what you typed is still there.
  await expect(dialog()).toBeVisible();
  await expect(input()).toHaveValue("70");

  await terminal().getByTestId("field-reset").click();
  await expect.poll(terminalFloor).toBe(60);
  await expect(input()).toHaveValue("60");
  await expect(terminal().getByTestId("field-reset")).toBeHidden();
  await expect.poll(shownColumns).toBe(3);
  // Reset drops the field from the file.
  expect(JSON.parse(readFileSync(join(dir, "config", ".settings.json"), "utf8"))).not.toHaveProperty("floor.terminal");

  // The gear again closes them.
  await page.getByTestId("settings-open").click();
  await expect(dialog()).toBeHidden();
});

test("a value out of range shows its problem and changes nothing", async () => {
  await page.getByTestId("settings-open").click();
  await input().fill("65");
  await expect.poll(terminalFloor).toBe(65);
  await input().fill("20");
  await expect(terminal().getByTestId("field-error")).toHaveText("40 to 200 cols");  await expect(input()).toHaveAttribute("aria-invalid", "true");
  await input().fill("abc");
  await expect(terminal().getByTestId("field-error")).toHaveText("a whole number");
  await input().press("Enter");
  // A moment for any commit to land: there is none.
  await page.waitForTimeout(500);
  expect(await terminalFloor()).toBe(65);
  // A good value clears the problem.
  await input().fill("72");
  await expect(terminal().getByTestId("field-error")).toBeHidden();
  await expect.poll(terminalFloor).toBe(72);
  // A click outside closes them.
  await page.getByTestId("main").click({ position: { x: 5, y: 5 } });
  await expect(dialog()).toBeHidden();
});

test("the value is still there after a restart", async () => {
  await app.close();
  ({ app, page } = await launch());
  expect(await terminalFloor()).toBe(72);
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(input()).toHaveValue("72");
  await expect(terminal().getByTestId("field-reset")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
});

test("settings that can't be read leave the dialog shut and say why", async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("settings:get");
    ipcMain.handle("settings:get", () => {
      throw new Error("settings unreadable");
    });
  });
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(page.getByTestId("error")).toContainText("settings unreadable");
  await expect(dialog()).toBeHidden();
  // It isn't stuck opening: the next try asks again.
  await page.getByTestId("error").evaluate((e) => e.remove());
  await page.getByTestId("settings-open").click();
  await expect(page.getByTestId("error")).toContainText("settings unreadable");
});
