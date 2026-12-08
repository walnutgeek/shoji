// Attachments (tickets 15 and 16): pasting an image or copied files into a terminal tile, or
// dropping files on it, puts them beside its terminal and types their paths; text pastes as
// before. The main process's clipboard reads are stubbed for the spec, so it never touches the
// clipboard of the machine running it; a paste event and a drop are made in the page.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, minimums, row, screen as screenOf, setMainSize, SHOWN_TILES, stopHc, typeInto, zoomToFit } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let filesDir: string;

const MB = 1024 * 1024;
/** A 1x1 PNG. */
const PNG = [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")];

test.beforeAll(async () => {
  dir = shortTempDir("shoji-att-");
  const projectDir = join(realpathSync(dir), "att-project");
  filesDir = join(realpathSync(dir), "files");
  mkdirSync(projectDir);
  mkdirSync(join(filesDir, "a folder"), { recursive: true });
  writeFileSync(join(filesDir, "notes one.txt"), "first file\n");
  writeFileSync(join(filesDir, "two.bin"), Buffer.from([0, 1, 2, 255]));
  writeFileSync(join(filesDir, "named.bin"), Buffer.from([7, 8, 9]));
  writeFileSync(join(filesDir, "big.mov"), Buffer.alloc(11 * MB));
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }));
  const est = await minimums(page);
  const size = { width: Math.ceil(row(est, 1) * 1.1), height: Math.ceil(est.height * 1.4) };
  await zoomToFit(app, page, size.width, size.height);
  await setMainSize(app, page, size.width, size.height);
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
const screen = () => screenOf(page, shell());
const status = () => shell().getByTestId("attach-status");

/** Stubs what the main process reads from the clipboard: its text, and data by type. */
async function clipboardHolds(text: string, data: Record<string, string | number[]>): Promise<void> {
  await app.evaluate(({ clipboard }, { text, data }) => {
    const blob = (v: string | number[]) => new Blob([typeof v === "string" ? v : new Uint8Array(v)]);
    const item = { types: Object.keys(data), getType: async (t: string) => blob(data[t]!) };
    clipboard.read = async () => (Object.keys(data).length ? [item] : []) as never;
    clipboard.readText = async () => text;
  }, { text, data });
}

/**
 * Types `printf` and a marker before the cursor, to show what gets typed after it on Enter. The
 * marker is split in two quoted halves, so only the output has it whole.
 */
async function startLine(marker: string): Promise<void> {
  await typeInto(page, shell(), `clear; printf '${marker[0]}''${marker.slice(1)}'; printf '<%s>' `);
}

/** The paths printed for a line started with `startLine(marker)`. */
async function printed(marker: string): Promise<string[]> {
  const m = (await screen()).match(new RegExp(`${marker}((?:<[^>]*>)*)`, "g"))?.at(-1) ?? "";
  return [...m.slice(marker.length).matchAll(/<([^>]*)>/g)].map((x) => x[1]!);
}

test("Ctrl+V with only an image on the clipboard attaches it as paste-HHMMSS.png and types its path", async () => {
  await clipboardHolds("", { "image/png": PNG });
  await startLine("IMG");
  await page.keyboard.press("Control+V");
  await expect.poll(screen).toMatch(/paste-\d{6}\.png $/m);
  await page.keyboard.press("Enter");
  await expect.poll(() => printed("IMG")).toHaveLength(1);
  const [path] = await printed("IMG");
  expect(path).toMatch(/\/paste-\d{6}\.png$/);
  expect([...readFileSync(path!)]).toEqual(PNG);
  await expect(status()).toBeHidden();
});

test("Ctrl+V with text on the clipboard still sends ^V, even with an image there too", async () => {
  await clipboardHolds("some text", { "text/plain": "some text", "image/png": PNG });
  // One raw byte, shown in hex: ^V is 16.
  await typeInto(page, shell(), "clear; stty -icanon -iexten -echo; head -c 1 | od -An -tx1; stty sane\n");
  await page.waitForTimeout(500);
  await page.keyboard.press("Control+V");
  await expect.poll(screen).toMatch(/^\s*16\s*$/m);
});

/** Makes a paste event on the shell tile's terminal carrying `text`, as a paste or a middle-click does. */
async function pasteEvent(text: string): Promise<void> {
  const id = await shell().getAttribute("data-tile-id");
  await page.evaluate(({ id, text }) => {
    const dt = new DataTransfer();
    if (text) dt.setData("text/plain", text);
    const textarea = window.shojiTerms[id!]!.textarea!;
    textarea.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { id, text });
}

/** Counts the main process's reads of the clipboard from now on (`clipboardReads`). */
async function countReads(): Promise<void> {
  await app.evaluate(({ clipboard }) => {
    const g = globalThis as { clipboardReads?: number };
    g.clipboardReads = 0;
    const read = clipboard.read;
    clipboard.read = (...a: Parameters<typeof read>) => {
      g.clipboardReads!++;
      return read(...a);
    };
  });
}
const clipboardReads = () => app.evaluate(() => (globalThis as { clipboardReads?: number }).clipboardReads);

test("a paste event with text pastes the text as before, without asking for an attachment", async () => {
  await clipboardHolds("echo pasted-$((2*3))", { "text/plain": "echo pasted-$((2*3))", "image/png": PNG });
  await typeInto(page, shell(), "clear; ");
  await pasteEvent("echo pasted-$((2*3))");
  await expect.poll(screen).toContain("echo pasted-$((2*3))");
  await page.keyboard.press("Enter");
  await expect.poll(screen).toMatch(/^pasted-6$/m);
});

test("a paste event's text that can't name files is pasted with no clipboard read at all", async () => {
  await clipboardHolds("", { "image/png": PNG });
  await countReads();
  await typeInto(page, shell(), "clear; ");
  await pasteEvent("echo direct/$((3*4))");
  await expect.poll(screen).toContain("echo direct/$((3*4))");
  await page.keyboard.press("Enter");
  await expect.poll(screen).toMatch(/^direct\/12$/m);
  expect(await clipboardReads()).toBe(0);
});

test("a middle-click's paste of the selection pastes it, not the clipboard's files or image", async () => {
  // The clipboard has copied files, named by its text; the primary selection is other text.
  const uris = pathToFileURL(join(filesDir, "named.bin")).href;
  await clipboardHolds(join(filesDir, "named.bin"), { "text/uri-list": uris, "image/png": PNG });
  await typeInto(page, shell(), "clear; ");
  // Text that might name files: the main process is asked, and the event's text decides.
  await pasteEvent("echo selected-$((5*5))");
  await expect.poll(screen).toContain("echo selected-$((5*5))");
  await page.keyboard.press("Enter");
  await expect.poll(screen).toMatch(/^selected-25$/m);
  await expect(status()).toBeHidden();
});

test("a paste event whose text only names the copied files attaches them", async () => {
  const path = join(filesDir, "named.bin");
  await clipboardHolds(path, { "text/uri-list": pathToFileURL(path).href });
  await startLine("NAMED");
  await pasteEvent(path);
  await expect.poll(screen).toMatch(/named\.bin $/m);
  await page.keyboard.press("Enter");
  await expect.poll(() => printed("NAMED")).toHaveLength(1);
  expect([...readFileSync((await printed("NAMED"))[0]!)]).toEqual([7, 8, 9]);
});

test("a paste event (Cmd+V, Ctrl+Shift+V, the menu) with only an image attaches it too", async () => {
  await clipboardHolds("", { "image/png": PNG });
  await startLine("EVT");
  await pasteEvent("");
  await expect.poll(screen).toMatch(/paste-\d{6}\.png $/m);
  await page.keyboard.press("Enter");
  await expect.poll(() => printed("EVT")).toHaveLength(1);
  expect([...readFileSync((await printed("EVT"))[0]!)]).toEqual(PNG);
});

test("copied files are attached in order; a folder and a file over 8 MB are skipped, saying why", async () => {
  const names = ["notes one.txt", "big.mov", "a folder", "two.bin"];
  const uris = names.map((n) => pathToFileURL(join(filesDir, n)).href).join("\r\n");
  // Nautilus's text names the files: not text to paste.
  await clipboardHolds(names.map((n) => join(filesDir, n)).join("\n"), { "text/uri-list": uris });
  await startLine("FILES");
  await page.keyboard.press("Control+V");
  await expect(status()).toHaveText("big.mov is 11 MB; attachments are limited to 8 MB · a folder is a folder; attach files instead");
  await expect.poll(screen).toMatch(/two\.bin $/m);
  await page.keyboard.press("Enter");
  await expect.poll(() => printed("FILES")).toHaveLength(2);
  const [one, two] = await printed("FILES");
  // hc puts a space in a name as `_`.
  expect(one).toMatch(/\/notes_one\.txt$/);
  expect(readFileSync(one!, "utf8")).toBe("first file\n");
  expect([...readFileSync(two!)]).toEqual([0, 1, 2, 255]);
  // The note goes after a few seconds.
  await expect(status()).toBeHidden({ timeout: 10_000 });
});

/** Drops files made in the page (name, bytes) on the shell tile, after dragging them over it. */
async function drop(files: { name: string; size?: number; text?: string }[]): Promise<void> {
  const id = await shell().getAttribute("data-tile-id");
  await page.evaluate(({ id, files }) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([f.text ?? new Uint8Array(f.size ?? 0)], f.name));
    const target = document.querySelector(`[data-tile-id="${id}"] .term`)!;
    target.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true }));
    target.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
    (window as { dropHighlighted?: boolean }).dropHighlighted = target.closest("[data-tile-id]")!.classList.contains("file-drop");
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { id, files });
}

test("files dropped on a terminal tile are attached and their paths typed, the big one skipped", async () => {
  await startLine("DROP");
  await drop([{ name: "dropped.txt", text: "dropped bytes" }, { name: "huge.bin", size: 9 * MB }, { name: "it's here.md", text: "# hi" }]);
  expect(await page.evaluate(() => (window as { dropHighlighted?: boolean }).dropHighlighted)).toBe(true);
  await expect(shell()).not.toHaveClass(/file-drop/);
  await expect(status()).toHaveText("huge.bin is 9 MB; attachments are limited to 8 MB");
  await expect.poll(screen).toMatch(/here\.md'? $/m);
  await page.keyboard.press("Enter");
  await expect.poll(() => printed("DROP")).toHaveLength(2);
  const [a, b] = await printed("DROP");
  expect(readFileSync(a!, "utf8")).toBe("dropped bytes");
  expect(b).toMatch(/here\.md$/);
  expect(readFileSync(b!, "utf8")).toBe("# hi");
});
