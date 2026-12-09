// OSC 52 copies from a shell tile (ticket 19): a write reaches the clipboard and shows a banner
// naming the tile, without taking the keyboard; a read is never answered. The main process's
// clipboard is stubbed for the spec, so it never touches the clipboard of the machine running
// it; the stub records what Shoji wrote to the clipboard and to the primary selection.
//
// Copy on select (ticket 23): a selection dragged in a shell tile is copied when the button comes
// up. On Linux the primary selection always gets it; the `terminal.copyOnSelect` box adds the
// clipboard and the banner. What it copied pastes back as it should (the paste a middle-click or
// Ctrl+Shift+V makes), and the paste copies nothing.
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

const shellId = async () => (await shell().getAttribute("data-tile-id"))!;
const selection = async () => page.evaluate((id) => window.shojiTerms[id]!.getSelection(), await shellId());
const setCopyOnSelect = (on: boolean) => page.evaluate((on) => window.shoji.settings.set("terminal.copyOnSelect", on), on);

/**
 * Prints `word` on the shell's screen and drags across it with the mouse. `whileDown` runs with
 * the button still down, the word selected.
 */
async function dragAcross(word: string, whileDown: () => Promise<void>): Promise<void> {
  const id = await shellId();
  // Printed in two halves, so the command line never holds the word itself.
  const half = Math.floor(word.length / 2);
  await typeInto(page, shell(), `printf '${word.slice(0, half)}%s\\n' ${word.slice(half)}\n`);
  const find = () => page.evaluate(({ id, word }) => {
    const t = window.shojiTerms[id]!;
    const b = t.buffer.active;
    for (let y = 0; y < t.rows; y++) {
      const x = (b.getLine(b.viewportY + y)?.translateToString(true) ?? "").indexOf(word);
      if (x >= 0) return { x, y, cols: t.cols, rows: t.rows };
    }
    return null;
  }, { id, word });
  await expect.poll(find).not.toBeNull();
  const at = (await find())!;
  const box = (await shell().locator(".xterm-screen").boundingBox())!;
  const cw = box.width / at.cols;
  const y = box.y + (at.y + 0.5) * (box.height / at.rows);
  // From just inside the word's first cell to just inside its last: xterm rounds to the nearer cell edge.
  await page.mouse.move(box.x + (at.x + 0.2) * cw, y);
  await page.mouse.down();
  await page.mouse.move(box.x + (at.x + word.length - 0.2) * cw, y, { steps: 5 });
  await expect.poll(selection).toBe(word);
  await whileDown();
  await page.mouse.up();
}

test("with copy on select off, a selection leaves the clipboard as it was; on Linux the primary selection has it", async () => {
  await expect(banner()).toBeHidden({ timeout: 5_000 });
  await setCopyOnSelect(false);
  const before = await written();
  await dragAcross("pickme", async () => {
    // Nothing while you drag.
    await page.waitForTimeout(200);
    expect(await written()).toEqual(before);
  });
  if (process.platform === "linux") await expect.poll(async () => (await written()).selection).toEqual([...before.selection, "pickme"]);
  else await page.waitForTimeout(300);
  expect((await written()).clipboard).toEqual(before.clipboard);
  await expect(banner()).toBeHidden();
});

test("with copy on select on, a selection reaches the clipboard (on Linux the primary selection too) and shows the banner", async () => {
  await setCopyOnSelect(true);
  const before = await written();
  await dragAcross("copyme", async () => {
    await page.waitForTimeout(200);
    expect(await written()).toEqual(before);
  });
  await expect.poll(async () => (await written()).clipboard).toEqual([...before.clipboard, "copyme"]);
  if (process.platform === "linux") expect((await written()).selection).toEqual([...before.selection, "copyme"]);
  await expect(banner()).toHaveText("Copied 6 characters from shell");
  // A plain click clears the selection after it, and copies nothing.
  await shell().locator(".term").click();
  await expect.poll(selection).toBe("");
  await page.waitForTimeout(300);
  expect(await written()).toEqual({ clipboard: [...before.clipboard, "copyme"], selection: [...before.selection, ...(process.platform === "linux" ? ["copyme"] : [])] });
});

/** Makes a paste event on the shell's terminal carrying `text`, as a middle-click (the primary selection) or Ctrl+Shift+V does. */
async function pasteEvent(text: string): Promise<void> {
  await page.evaluate(({ id, text }) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    window.shojiTerms[id]!.textarea!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { id: await shellId(), text });
}

test("after a copy on select, pasting what was copied (a middle-click, Ctrl+Shift+V) types it, and copies nothing more", async () => {
  await expect(banner()).toBeHidden({ timeout: 5_000 });
  // A paste asks the main process whether it is files or an image: nothing of the kind here.
  await app.evaluate(({ clipboard }) => void (clipboard.read = async () => [] as never));
  await setCopyOnSelect(true);
  await dragAcross("pasteme", async () => {});
  await expect.poll(async () => (await written()).clipboard.at(-1)).toBe("pasteme");
  const after = await written();
  await typeInto(page, shell(), "clear; echo got-");
  // What the copy wrote is what a middle-click (Linux's primary selection) or Ctrl+Shift+V would paste.
  await pasteEvent(process.platform === "linux" ? after.selection.at(-1)! : after.clipboard.at(-1)!);
  // The paste first asks the main process about files, so it lands a moment later: wait for it on the line.
  await expect.poll(() => screenOf(page, shell())).toMatch(/echo got-pasteme/);
  await page.keyboard.press("Enter");
  await expect.poll(() => screenOf(page, shell())).toMatch(/^got-pasteme$/m);
  // The paste, and the typing, wrote nothing.
  await page.waitForTimeout(300);
  expect(await written()).toEqual(after);
});
