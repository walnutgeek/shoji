// Terminal links to artifacts (ticket 45): Ctrl+click (Cmd+click on macOS) on an artifact URL that
// `show` printed in a shell tile opens it as the selected tab of the space's viewer, through the
// page's #open= fragment, so the page doesn't reload; a folded viewer unfolds and is focused. With
// no viewer in the space, a viewer tile is added next to the shell. No new window ever appears and
// nothing goes to the everyday browser (its `shell.openExternal` is stubbed to record URLs). The
// gateway and `show` are this repo's, as in viewer.spec.ts.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { freeLocalPort } from "../src/runtime/connect";
import { FLOOR, GAP_PX, VIEWER_CHROME } from "../src/layout/limits";
import { findHc, shortTempDir } from "../test/hc";
import { anyTile, appHcEnv, bunPath, createSpace, launchApp, minimums, newShell, screen, setMainSize, SHOWN_TILES, stopHc, typeInto, views, zoomToFit } from "./app";

const hc = findHc();
const CLI = join(import.meta.dirname, "..", "..", "src", "cli.ts");
const bun = bunPath();

test.skip("missing" in hc || !bun, "missing" in hc ? hc.missing : "no bun to run the gateway and show with");
test.describe.configure({ mode: "serial" });

const MODIFIER = process.platform === "darwin" ? "Meta" : "Control";
const VIEWER_MIN = FLOOR.viewer + VIEWER_CHROME.x;

let app: ElectronApplication;
let page: Page;
let dir: string;
let port: number;
let gatewayHome: string;
const ids = { agent: "", viewer: "", shell: "" };

test.beforeAll(async () => {
  dir = shortTempDir("shoji-al-");
  port = await freeLocalPort();
  gatewayHome = join(dir, "gateway-home");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "show"), `#!/bin/sh\nexec "${bun}" "${CLI}" show "$@"\n`);
  chmodSync(join(bin, "show"), 0o755);
  // A short project name, so each printed link fits on one line of the shell.
  const projectDir = join(realpathSync(dir), "lk");
  mkdirSync(projectDir);
  writeFileSync(join(projectDir, "one.html"), "<h1>one</h1>");
  writeFileSync(join(projectDir, "two.html"), "<h1>two</h1>");
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, "", {
    gateway: { argv: [bun, CLI, "gateway", "--supervise", "--port", String(port)], port },
    viewer: true,
    env: { PATH: `${bin}:${process.env.PATH}`, SHOJI_HOME: gatewayHome, SHOJI_PORT: String(port), SHOJI_HERDR: "/bin/false" },
  }));
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { shojiOpened?: string[] }).shojiOpened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  // The agent, a shell and the viewer side by side.
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil((2 * est.agent + 3 * GAP_PX + 2 * VIEWER_MIN) * 1.05), Math.ceil(est.height * 2.5));
  await createSpace(page, projectDir);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(2);
  const m = await minimums(page);
  await setMainSize(app, page, Math.ceil(2 * m.agent + 2 * GAP_PX + VIEWER_MIN), Math.ceil(m.height * 2 + GAP_PX + 2));
  const [agent, viewer] = await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")!));
  ids.agent = agent!;
  ids.viewer = viewer!;
  await expect.poll(() => inViewer(ids.viewer, `document.getElementById("status")?.textContent`), { timeout: 30_000 }).toBe("live");
  await newShell(page);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(3);
  ids.shell = (await shell().getAttribute("data-tile-id"))!;
});

test.afterAll(async () => {
  await app?.close();
  if (!dir) return;
  const pidFile = join(gatewayHome, "gateway.pid");
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
  stopHc((hc as { path: string }).path, appHcEnv(dir));
  try {
    if (pid && execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`${CLI} gateway`)) process.kill(pid, "SIGKILL");
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

const shell = () => page.locator(`${SHOWN_TILES}[data-type=shell]`);
const viewerTiles = () => page.locator(`${SHOWN_TILES}[data-type=viewer]`);
const layout = () => page.evaluate(() => window.shojiLayout());
const opened = () => app.evaluate(() => (globalThis as { shojiOpened?: string[] }).shojiOpened!);
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const inViewer = (id: string, code: string) =>
  app.evaluate(({}, [id, code]) => (globalThis as unknown as { shojiViewerContents: (id: string) => Electron.WebContents }).shojiViewerContents(id!).executeJavaScript(code!), [id, code] as const);
/** The selected tab's frame in a viewer: the artifact it shows. */
const selected = (id: string) => inViewer(id, `document.querySelector("iframe.on")?.getAttribute("src") || ""`);
const tabCount = (id: string) => inViewer(id, `document.querySelectorAll("#tabs .tab").length`);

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
  }, { id: ids.shell, text });
}

/** A modified click a few cells into `text` on the shell's screen, moving onto it first as a hand would. */
async function ctrlClick(text: string) {
  const at = (await cellOf(text))!;
  const box = (await shell().locator(".xterm-screen").boundingBox())!;
  const p = { x: box.x + (at.x + 3.5) * (box.width / at.cols), y: box.y + (at.y + 0.5) * (box.height / at.rows) };
  await page.mouse.move(p.x - 40, p.y);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.keyboard.down(MODIFIER);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up(MODIFIER);
}

const linkTo = (slug: string) => `http://127.0.0.1:${port}/a/lk/${slug}/v1/`;

test("Ctrl+click on an artifact link opens it as the viewer's selected tab: unfolded, focused, no reload, no window", async () => {
  await typeInto(page, shell(), "clear; show page one.html --slug one; show page two.html --slug two\n");
  await expect.poll(() => screen(page, shell()), { timeout: 15_000 }).toContain(linkTo("two"));
  // The viewer follows the shows: the newer one is selected.
  await expect.poll(() => selected(ids.viewer), { timeout: 15_000 }).toContain("/a/lk/two/");
  await expect.poll(() => tabCount(ids.viewer)).toBe(2);
  await inViewer(ids.viewer, `window.__notReloaded = true`);

  // Folded, and the shell focused: the link brings the viewer back.
  await anyTile(page, ids.viewer).getByTestId("fold").click();
  await expect.poll(layout).toMatchObject({ folded: [ids.viewer] });
  await ctrlClick(linkTo("one"));
  await expect.poll(() => selected(ids.viewer)).toContain("/a/lk/one/");
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.shell], [ids.viewer]], folded: [], focus: ids.viewer });
  await expect.poll(async () => (await views(app))[ids.viewer]?.keyboard).toBe(true);
  expect(await tabCount(ids.viewer)).toBe(2);
  expect(await inViewer(ids.viewer, `window.__notReloaded === true`)).toBe(true);
  // The fragment was taken and cleared: the page's URL is as it was.
  expect((await views(app))[ids.viewer]!.url).toBe(`http://127.0.0.1:${port}/?project=lk`);

  // The same link again, after another tab was picked: selected again.
  await inViewer(ids.viewer, `document.querySelector('#tabs .tab[data-id="lk/two"]').click()`);
  await expect.poll(() => selected(ids.viewer)).toContain("/a/lk/two/");
  await ctrlClick(linkTo("one"));
  await expect.poll(() => selected(ids.viewer)).toContain("/a/lk/one/");
  expect(await inViewer(ids.viewer, `window.__notReloaded === true`)).toBe(true);

  expect(await opened()).toEqual([]);
  expect(await windows()).toBe(1);
});

test("with no viewer in the space, a viewer tile is added next to the shell, showing the artifact", async () => {
  await anyTile(page, ids.viewer).getByTestId("close").click();
  await expect(viewerTiles()).toHaveCount(0);
  await ctrlClick(linkTo("two"));
  await expect(viewerTiles()).toHaveCount(1);
  const id = (await viewerTiles().getAttribute("data-tile-id"))!;
  expect(id).not.toBe(ids.viewer);
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.shell], [id]], focus: id });
  await expect.poll(() => selected(id), { timeout: 15_000 }).toContain("/a/lk/two/");
  await expect.poll(async () => (await views(app))[id]?.url).toBe(`http://127.0.0.1:${port}/?project=lk`);
  expect(await opened()).toEqual([]);
  expect(await windows()).toBe(1);
});

test("any other link still goes to the everyday browser", async () => {
  // Printed as `$((n))`, so the link is only on the screen once echo has run, never in the command line.
  await typeInto(page, shell(), `clear; echo http://127.0.0.1:$((${port}))/api/artifacts\n`);
  await expect.poll(() => cellOf(`http://127.0.0.1:${port}/api/artifacts`)).not.toBeNull();
  await ctrlClick(`http://127.0.0.1:${port}/api/artifacts`);
  await expect.poll(opened).toEqual([`http://127.0.0.1:${port}/api/artifacts`]);
  expect(await windows()).toBe(1);
});
