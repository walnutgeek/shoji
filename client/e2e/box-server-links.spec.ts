// Terminal links to box servers (ticket 49): Ctrl+click (Cmd+click on macOS) on a
// `http://localhost:<port>/…` link printed in a shell tile opens it as the selected `local:<port>`
// tab of the space's viewer, through the page's #server= fragment and the gateway's
// p<port>.localhost proxy (ADR 0007). With no viewer in the space, a viewer tile is added next to
// the shell. No new window ever appears and nothing goes to the everyday browser (its
// `shell.openExternal` is stubbed to record URLs). The box server is a `Bun.serve` started here on
// a free port; the gateway is this repo's, as in artifact-links.spec.ts.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { freeLocalPort } from "../src/runtime/connect";
import { FLOOR, GAP_PX, VIEWER_CHROME } from "../src/layout/limits";
import { findHc, shortTempDir } from "../test/hc";
import { anyTile, appHcEnv, bunPath, createSpace, launchApp, minimums, newShell, screen, setMainSize, SHOWN_TILES, stopHc, typeInto, views, zoomToFit } from "./app";

const hc = findHc();
const CLI = join(import.meta.dirname, "..", "..", "src", "cli.ts");
const bun = bunPath();

test.skip("missing" in hc || !bun, "missing" in hc ? hc.missing : "no bun to run the gateway and the box server with");
test.describe.configure({ mode: "serial" });

const MODIFIER = process.platform === "darwin" ? "Meta" : "Control";
const VIEWER_MIN = FLOOR.viewer + VIEWER_CHROME.x;

let app: ElectronApplication;
let page: Page;
let dir: string;
let port: number;
let upstreamPort: number;
let upstream: ChildProcess | undefined;
let gatewayHome: string;
const ids = { agent: "", viewer: "", shell: "" };

test.beforeAll(async () => {
  dir = shortTempDir("shoji-bs-");
  port = await freeLocalPort();
  upstreamPort = await freeLocalPort();
  gatewayHome = join(dir, "gateway-home");
  // The box server: what an agent's dev server would be, on the box's (here, this machine's) loopback.
  const script = join(dir, "upstream.ts");
  writeFileSync(
    script,
    `Bun.serve({ hostname: "127.0.0.1", port: ${upstreamPort}, fetch: (req) => new Response("<h1>hello from " + new URL(req.url).pathname + "</h1>", { headers: { "content-type": "text/html" } }) });\n`,
  );
  upstream = spawn(bun, [script], { stdio: "ignore" });
  await expect.poll(() => fetch(`http://127.0.0.1:${upstreamPort}/`).then((r) => r.status, () => 0), { timeout: 10_000 }).toBe(200);
  const projectDir = join(realpathSync(dir), "bs");
  mkdirSync(projectDir);
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, "", {
    gateway: { argv: [bun, CLI, "gateway", "--supervise", "--port", String(port)], port },
    viewer: true,
    env: { SHOJI_HOME: gatewayHome, SHOJI_PORT: String(port), SHOJI_HERDR: "/bin/false" },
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
  upstream?.kill();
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
/** The selected tab in a viewer: its title, and the URL its frame shows. */
const selectedTab = (id: string) =>
  inViewer(id, `({ title: document.querySelector("#tabs .tab.sel .t")?.textContent || "", src: document.querySelector("iframe.on")?.getAttribute("src") || "" })`);
/** What the box server's page in a viewer says: its frame is cross-origin, so it is read from main. */
const serverText = (id: string) =>
  app.evaluate(async ({}, [id, host]) => {
    const wc = (globalThis as unknown as { shojiViewerContents: (id: string) => Electron.WebContents }).shojiViewerContents(id!);
    const f = wc.mainFrame.framesInSubtree.find((f) => f.url.includes(host!));
    return f ? String(await f.executeJavaScript("document.body.textContent")) : "";
  }, [id, `p${upstreamPort}.localhost`] as const);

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

const hello = () => `http://localhost:${upstreamPort}/hello`;

test("Ctrl+click on a box-local link opens it as the viewer's selected local:<port> tab: through the proxy, no reload, no window", async () => {
  // Printed as `$((n))`, so the link is only on the screen once echo has run, never in the command line.
  await typeInto(page, shell(), `clear; echo http://localhost:$((${upstreamPort}))/hello\n`);
  await expect.poll(() => cellOf(hello())).not.toBeNull();
  await inViewer(ids.viewer, `window.__notReloaded = true`);
  await ctrlClick(hello());
  await expect.poll(() => selectedTab(ids.viewer)).toEqual({ title: `local:${upstreamPort}`, src: `http://p${upstreamPort}.localhost:${port}/hello` });
  await expect.poll(() => serverText(ids.viewer), { timeout: 15_000 }).toBe("hello from /hello");
  await expect.poll(layout).toMatchObject({ focus: ids.viewer });
  expect(await inViewer(ids.viewer, `window.__notReloaded === true`)).toBe(true);
  // The fragment was taken and cleared: the page's URL is as it was.
  expect((await views(app))[ids.viewer]!.url).toBe(`http://127.0.0.1:${port}/?project=bs`);
  expect(await opened()).toEqual([]);
  expect(await windows()).toBe(1);
});

test("with no viewer in the space, a viewer tile is added next to the shell, showing the box server", async () => {
  await anyTile(page, ids.viewer).getByTestId("close").click();
  await expect(viewerTiles()).toHaveCount(0);
  await ctrlClick(hello());
  await expect(viewerTiles()).toHaveCount(1);
  const id = (await viewerTiles().getAttribute("data-tile-id"))!;
  expect(id).not.toBe(ids.viewer);
  await expect.poll(layout).toMatchObject({ shown: [[ids.agent], [ids.shell], [id]], focus: id });
  await expect.poll(() => selectedTab(id), { timeout: 15_000 }).toEqual({ title: `local:${upstreamPort}`, src: `http://p${upstreamPort}.localhost:${port}/hello` });
  await expect.poll(() => serverText(id), { timeout: 15_000 }).toBe("hello from /hello");
  expect(await opened()).toEqual([]);
  expect(await windows()).toBe(1);
});

test("the gateway's own port and a hostname still go to the everyday browser", async () => {
  const own = `http://localhost:${port}/api/artifacts`;
  const named = `http://example.com:${upstreamPort}/x`;
  // Printed as `$((n))`, so the link is only on the screen once echo has run, never in the command line.
  await typeInto(page, shell(), `clear; echo http://localhost:$((${port}))/api/artifacts; echo http://example.com:$((${upstreamPort}))/x\n`);
  await expect.poll(() => cellOf(named)).not.toBeNull();
  await ctrlClick(own);
  await expect.poll(opened).toEqual([own]);
  await ctrlClick(named);
  await expect.poll(opened).toEqual([own, named]);
  expect(await windows()).toBe(1);
});
