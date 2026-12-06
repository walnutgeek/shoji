// OSC 52 copies from a shell tile (ticket 19): a write reaches the clipboard and shows a banner
// naming the tile, without taking the keyboard; a read is never answered. The main process's
// clipboard is stubbed for the spec, so it never touches the clipboard of the machine running
// it; the stub records what Shoji wrote to the clipboard and to the primary selection.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, minimums, row, screen as screenOf, setMainSize, SHOWN_TILES, stopHc, typeInto, zoomToFit } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;

type Written = { clipboard: string[]; selection: string[] };

test.beforeAll(async () => {
  dir = shortTempDir("shoji-clip-");
  const projectDir = join(realpathSync(dir), "clip-project");
  mkdirSync(projectDir);
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }));
  // Room for the agent and a shell side by side, from the font's cell, as in tile.spec.ts.
  const est = await minimums(page);
  const size = { width: Math.ceil(row(est, 1) * 1.1), height: Math.ceil(est.height * 1.4) };
  await zoomToFit(app, page, size.width, size.height);
  await setMainSize(app, page, size.width, size.height);
  await app.evaluate(({ clipboard }) => {
    const written = { clipboard: [] as string[], selection: [] as string[] };
    (globalThis as { shojiWritten?: Written }).shojiWritten = written;
    clipboard.writeText = async (t: string) => void written.clipboard.push(t);
    clipboard.readText = async () => {
      throw new Error("nothing may read the clipboard");
    };
    if (clipboard.selection) clipboard.selection.writeText = async (t: string) => void written.selection.push(t);
  });
  await createSpace(page, projectDir, { agent: "claude" });
  await page.getByTestId("add-shell").click();
  await expect(page.locator(SHOWN_TILES)).toHaveCount(2);
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const shell = () => page.locator(`${SHOWN_TILES}[data-type=shell]`);
const written = () => app.evaluate(() => (globalThis as { shojiWritten?: Written }).shojiWritten!);
const banner = () => page.getByTestId("copied");
const keyboardIn = () => page.evaluate(() => (document.activeElement?.closest("[data-tile-id]") as HTMLElement | null)?.dataset.tileId ?? null);

test("a program's OSC 52 copy reaches the clipboard, with a banner naming the tile that keeps the keyboard where it was", async () => {
  const id = await shell().getAttribute("data-tile-id");
  // `sh` runs in the foreground for a moment first, so the banner names it as the header does. The
  // OS names it: macOS's /bin/sh runs bash.
  const sh = process.platform === "darwin" ? "bash" : "sh";
  // "héllo wörld" is 11 characters, 13 bytes.
  await typeInto(page, shell(), `sh -c 'sleep 2; printf "\\033]52;c;%s\\007" aMOpbGxvIHfDtnJsZA=='\n`);
  await expect(shell().locator("header")).toContainText(`shell · ${sh}`);
  await expect(banner()).toBeVisible({ timeout: 10_000 });
  await expect(banner()).toHaveText(`Copied 11 characters from shell · ${sh}`);
  const w = await written();
  expect(w.clipboard).toEqual(["héllo wörld"]);
  if (process.platform === "linux") expect(w.selection).toEqual(["héllo wörld"]);
  expect(await keyboardIn()).toBe(id);
  // Gone after about 2 s.
  await expect(banner()).toBeHidden({ timeout: 5_000 });
});

test("a primary-selection copy is a clipboard copy too; invalid base64 is ignored", async () => {
  await typeInto(page, shell(), `printf '\\033]52;p;%s\\007' cHJpbWFyeQ==; printf '\\033]52;c;%s\\007' 'not*base64'\n`);
  await expect.poll(async () => (await written()).clipboard).toEqual(["héllo wörld", "primary"]);
  await expect(banner()).toHaveText("Copied 7 characters from shell");
  // The invalid one came after it in the same stream, and wrote nothing.
  await page.waitForTimeout(300);
  expect((await written()).clipboard).toHaveLength(2);
});

test("a read request is never answered: nothing comes back to the program", async () => {
  await expect(banner()).toBeHidden({ timeout: 5_000 });
  // An answer would arrive as input: `read` would get it (bash keeps partial input on timeout),
  // and the tty would echo it.
  await typeInto(page, shell(), `printf '\\033]52;c;?\\007'; read -r -t 2 got; echo "got:[$got]"\n`);
  await expect.poll(() => screenOf(page, shell())).toMatch(/^got:\[\]$/m);
  expect(await screenOf(page, shell())).not.toMatch(/\^\[\]52|52;c;[A-Za-z0-9+/=]/);
  expect((await written()).clipboard).toHaveLength(2);
  await expect(banner()).toBeHidden();
});
