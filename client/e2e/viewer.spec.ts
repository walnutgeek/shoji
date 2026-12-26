// The viewer tile in the built client (ticket 12), and the spec's smoke test: open a space, type
// into a shell tile, `show card --review` from it, click a pick in the viewer tile, and the command
// prints the answer. The gateway is this repo's `shoji gateway --supervise`, run by the client as
// `shoji-gateway` on the scratch hc, with a temp SHOJI_HOME and a free port (never 7717). `show`
// in the shell is this repo's CLI too, found first on the terminals' PATH. Then: the viewer tile
// keeps Ctrl+B working while it has the keyboard, follows the layout (fold, unfold, a new
// tile, a resize, a space switch), and each viewer tile has its own session.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { freeLocalPort } from "../src/runtime/connect";
import { FLOOR, GAP_PX, VIEWER_CHROME } from "../src/layout/limits";
import type { Rect } from "../src/viewer/view";
import { findHc, shortTempDir } from "../test/hc";
import { newShell, launchApp, minimums, screen, setMainSize, SHOWN_TILES, zoomToFit, createSpace, stopHc, appHcEnv, bunPath, anyTile, views, spineName, tileDialog } from "./app";

const hc = findHc();
const CLI = join(import.meta.dirname, "..", "..", "src", "cli.ts");
const bun = bunPath();

test.skip("missing" in hc || !bun, "missing" in hc ? hc.missing : "no bun to run the gateway and show with");
test.describe.configure({ mode: "serial" });


let app: ElectronApplication;
let page: Page;
let dir: string;
let port: number;
let gatewayHome: string;
let projectDir: string;
const ids = { agent: "", viewer: "", shell: "", viewer2: "" };
const VIEWER_MIN = FLOOR.viewer + VIEWER_CHROME.x;

test.beforeAll(async () => {
  dir = shortTempDir("shoji-vw-");
  port = await freeLocalPort();
  gatewayHome = join(dir, "gateway-home");
  // `show` for the terminals: this repo's CLI, ahead of anything else on PATH.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "show"), `#!/bin/sh\nexec "${bun}" "${CLI}" show "$@"\n`);
  chmodSync(join(bin, "show"), 0o755);
  // Not in a git repo, so its project is the directory's name, for `show` and the space alike.
  projectDir = join(realpathSync(dir), "viewer-demo");
  mkdirSync(projectDir);
  writeFileSync(join(projectDir, "card.json"), JSON.stringify({ title: "Pick a queue", options: [{ key: "A", label: "SQLite" }, { key: "B", label: "Postgres" }], recommend: "B" }));
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, "", {
    gateway: { argv: [bun, CLI, "gateway", "--supervise", "--port", String(port)], port },
    viewer: true,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      // The gateway's store, and the port `show` would start one on if none answered: never the real ones.
      SHOJI_HOME: gatewayHome,
      SHOJI_PORT: String(port),
      // Nothing here may reach a herdr (HERDR_* is stripped too).
      SHOJI_HERDR: "/bin/false",
    },
  }));
});

test.afterAll(async () => {
  await app?.close();
  if (!dir) return;
  const pidFile = join(gatewayHome, "gateway.pid");
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
  // Ends every terminal: the supervisor and its gateway go with theirs.
  stopHc((hc as { path: string }).path, appHcEnv(dir));
  // In case the gateway outlived its terminal: only if the pid is still this repo's gateway.
  try {
    if (pid && execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`${CLI} gateway`)) process.kill(pid, "SIGKILL");
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

const view = async (id: string) => (await views(app))[id];
/**
 * Whether the tile's view has the keyboard: Shoji gave it the keyboard, and Chromium reports the
 * view focused. Chromium reports focus only inside the OS's key window, which a CI runner's macOS
 * may not make Shoji's (other apps own the screen there); then only Shoji's side can be checked,
 * and the keys below still go to the view itself.
 */
async function hasKeyboard(id: string): Promise<boolean> {
  const v = await view(id);
  const windowFocused = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isFocused());
  return !!v?.keyboard && (v.focused || !windowFocused);
}
/** Runs `code` in a viewer tile's page (the viewer shell, not the artifact frame). */
const inViewer = (id: string, code: string) =>
  app.evaluate(({}, [id, code]) => (globalThis as unknown as { shojiViewerContents: (id: string) => Electron.WebContents }).shojiViewerContents(id!).executeJavaScript(code!), [id, code] as const);
/** A viewer tile's body as this page lays it out, in window px (the view's bounds should match). */
async function bodyRect(id: string): Promise<Rect> {
  const zoom = await page.evaluate(() => window.devicePixelRatio);
  const r = await anyTile(page, id).getByTestId("viewer-body").evaluate((e) => e.getBoundingClientRect().toJSON() as Rect);
  const x = Math.round(r.x * zoom);
  const y = Math.round(r.y * zoom);
  return { x, y, width: Math.round((r.x + r.width) * zoom) - x, height: Math.round((r.y + r.height) * zoom) - y };
}
async function expectOnBody(id: string): Promise<void> {
  await expect.poll(async () => (await view(id))?.visible).toBe(true);
  const want = await bodyRect(id);
  await expect.poll(async () => (await view(id))?.bounds).toEqual(want);
}
/** A key as typed into the view's page: through the window's real input path, so `before-input-event` sees it. */
async function keyInViewer(id: string, keyCode: string, modifiers: string[] = []): Promise<void> {
  await app.evaluate(
    ({}, [id, keyCode, modifiers]) => {
      const wc = (globalThis as unknown as { shojiViewerContents: (id: string) => Electron.WebContents }).shojiViewerContents(id as string);
      const mods = modifiers as Electron.InputEvent["modifiers"];
      wc.sendInputEvent({ type: "keyDown", keyCode: keyCode as string, modifiers: mods });
      if ((keyCode as string).length === 1) wc.sendInputEvent({ type: "char", keyCode: keyCode as string, modifiers: mods });
      wc.sendInputEvent({ type: "keyUp", keyCode: keyCode as string, modifiers: mods });
    },
    [id, keyCode, modifiers] as const,
  );
}
/** A real left click at a point of the view's page (CSS px of that page). */
async function clickInViewer(id: string, x: number, y: number): Promise<void> {
  await app.evaluate(
    ({}, [id, x, y]) => {
      const wc = (globalThis as unknown as { shojiViewerContents: (id: string) => Electron.WebContents }).shojiViewerContents(id as string);
      const z = wc.getZoomFactor();
      const at = { x: Math.round((x as number) * z), y: Math.round((y as number) * z) };
      wc.sendInputEvent({ type: "mouseMove", ...at });
      wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...at });
      wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...at });
    },
    [id, x, y] as const,
  );
}
test("smoke: a card shown from a shell tile is answered by a click in the space's viewer tile", async () => {
  // The agent, a shell and the viewer side by side: exactly the floors (room for a second viewer later).
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil((2 * est.agent + 3 * GAP_PX + 2 * VIEWER_MIN) * 1.05), Math.ceil(est.height * 2.5));

  // A new space opens its agent and a viewer tile.
  await createSpace(page, projectDir);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(2);
  const shown = await page.locator(SHOWN_TILES).evaluateAll((es) => es.map((e) => [e.getAttribute("data-type"), e.getAttribute("data-tile-id")]));
  expect(shown.map(([type]) => type)).toEqual(["agent", "viewer"]);
  ids.agent = shown[0]![1]!;
  ids.viewer = shown[1]![1]!;
  const m = await minimums(page);
  await setMainSize(app, page, Math.ceil(2 * m.agent + 2 * GAP_PX + VIEWER_MIN), Math.ceil(m.height * 2 + GAP_PX + 2));
  await expect(anyTile(page, ids.viewer)).toContainText("viewer · viewer-demo");

  // Its page: the viewer for this space's project, through the gateway's port, once the gateway is up.
  await expect.poll(async () => (await view(ids.viewer))?.url, { timeout: 30_000 }).toBe(`http://127.0.0.1:${port}/?project=viewer-demo`);
  await expect.poll(() => inViewer(ids.viewer, `document.getElementById("status")?.textContent`), { timeout: 30_000 }).toBe("live");
  await expectOnBody(ids.viewer);
  expect((await view(ids.viewer))!.bounds.width).toBeGreaterThanOrEqual(Math.floor(FLOOR.viewer * (await page.evaluate(() => window.devicePixelRatio))) - 1);

  // Focus the viewer (a click on its title), then a shell: a column right of it; the viewer stays.
  await anyTile(page, ids.viewer).getByTestId("tile-title").click();
  await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(ids.viewer);
  await newShell(page);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(3);
  ids.shell = (await page.locator(`${SHOWN_TILES}[data-type=shell]`).getAttribute("data-tile-id"))!;
  await expect.poll(() => page.evaluate(() => window.shojiLayout().shown)).toEqual([[ids.agent], [ids.viewer], [ids.shell]]);
  await expectOnBody(ids.viewer);

  // Type into the shell: show the card as a review, which waits for the answer.
  const shell = anyTile(page, ids.shell);
  await shell.locator(".term").click();
  await page.keyboard.type("echo typed-$((6*7)); show card --review < card.json\n");
  await expect.poll(() => screen(page, shell)).toContain("typed-42");

  // The viewer opens the new review in a selected tab; a real click on its pick answers it.
  await expect.poll(() => inViewer(ids.viewer, `document.querySelector("iframe.on")?.getAttribute("src") || ""`), { timeout: 15_000 }).toContain("/a/viewer-demo/");
  await expect.poll(() => inViewer(ids.viewer, `document.getElementById("pending").textContent`)).toContain("Pick a queue");
  // Its page as Playwright sees it: the view's own page (the window's is the renderer). The card
  // runs in the viewer's sandboxed frame, a process of its own: the click goes to that frame.
  const viewerPage = app.windows().find((w) => w.url() === `http://127.0.0.1:${port}/?project=viewer-demo`)!;
  expect(viewerPage).toBeTruthy();
  await viewerPage.frameLocator("iframe.on").locator('button.pick[data-key="B"]').click();

  // The command prints the answer in the shell tile.
  await expect.poll(() => screen(page, shell), { timeout: 15_000 }).toMatch(/r\d+ answered: B \(Postgres\)/);
  await expect.poll(() => inViewer(ids.viewer, `document.getElementById("pending").textContent`)).toBe("none");
  // The click was a use of the viewer tile, which took the focus.
  await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(ids.viewer);
  // The window's page doesn't show the views over it: their pages are captured on their own.
  await page.screenshot({ path: test.info().outputPath("answered-window.png") });
  await viewerPage.screenshot({ path: test.info().outputPath("answered-viewer.png") });
});

test("with the viewer focused, Ctrl+B keys are Shoji's and never reach its page; other keys do", async () => {
  // Make the window the OS's key window if it can be, so Chromium's own focus is checked too.
  const key = await app.evaluate(({ app, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    if (process.platform === "darwin") app.focus({ steal: true });
    w.focus();
    return w.isFocused();
  });
  console.log(`window is the key window: ${key}`);
  await inViewer(ids.viewer, `window.__keys = []; addEventListener("keydown", (e) => __keys.push(e.key), true); 0`);
  await expect.poll(() => hasKeyboard(ids.viewer)).toBe(true);

  // Ctrl+B ? shows the help over the tiles: the view steps aside for a dimmed snapshot of its
  // page (ticket 25), never the "Loading…" note; Esc (here) closes it and the live view is back.
  const body = anyTile(page, ids.viewer).getByTestId("viewer-body");
  await keyInViewer(ids.viewer, "b", ["control"]);
  await expect(page.getByTestId("keys")).toBeVisible();
  await keyInViewer(ids.viewer, "?", ["shift"]);
  await expect(page.getByTestId("help")).toBeVisible();
  await expect.poll(async () => (await view(ids.viewer))?.visible).toBe(false);
  const snapshot = body.getByTestId("viewer-snapshot");
  await expect(snapshot).toBeVisible();
  expect(await snapshot.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  await expect.poll(() => snapshot.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(body).not.toContainText("Loading");
  await page.screenshot({ path: test.info().outputPath("help-over-viewer.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("help")).toBeHidden();
  await expectOnBody(ids.viewer);
  await expect(snapshot).toHaveCount(0);
  await expect.poll(() => hasKeyboard(ids.viewer)).toBe(true);

  // A capture that fails leaves the body dimmed and empty, still never "Loading…".
  // The view's own capture is stubbed in the main process, as clipboard.spec stubs the clipboard.
  const failCaptures = (fail: boolean) =>
    app.evaluate((_e, [id, fail]) => {
      const wc = (globalThis as unknown as { shojiViewerContents: (id: string) => { capturePage?: unknown } }).shojiViewerContents(id as string);
      if (fail) wc.capturePage = () => Promise.reject(new Error("capture stubbed to fail"));
      else delete wc.capturePage; // back to WebContents.prototype's
    }, [ids.viewer, fail] as const);
  await failCaptures(true);
  await keyInViewer(ids.viewer, "b", ["control"]);
  await keyInViewer(ids.viewer, "?", ["shift"]);
  await expect(page.getByTestId("help")).toBeVisible();
  await expect.poll(async () => (await view(ids.viewer))?.visible).toBe(false);
  await expect(body).toHaveClass(/covered/);
  await expect(snapshot).toHaveCount(0);
  await expect(body).toHaveText("");
  await page.keyboard.press("Escape");
  await failCaptures(false);
  await expect(page.getByTestId("help")).toBeHidden();
  await expectOnBody(ids.viewer);
  await expect(body).not.toHaveClass(/covered/);
  await expect.poll(() => hasKeyboard(ids.viewer)).toBe(true);

  // Ctrl+B A: the + tile dialog and the line marking the new column's place (right of the viewer)
  // are popups too. The viewer they are over shows the snapshot; keys come to the dialog, not the
  // page; Esc closes it and the keyboard goes back to the viewer.
  await keyInViewer(ids.viewer, "b", ["control"]);
  await keyInViewer(ids.viewer, "A", ["shift"]);
  await expect(tileDialog(page)).toBeVisible();
  await expect.poll(async () => (await view(ids.viewer))?.visible).toBe(false);
  await expect(snapshot).toBeVisible();
  const [line, v] = [(await page.getByTestId("new-column-line").boundingBox())!, (await anyTile(page, ids.viewer).boundingBox())!];
  expect(Math.abs(line.x + line.width / 2 - (v.x + v.width + GAP_PX / 2))).toBeLessThanOrEqual(1);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("[data-testid=tile-dialog-item][data-selected=true]")).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("tile-dialog-over-viewer.png") });
  await page.keyboard.press("Escape");
  await expect(tileDialog(page)).toBeHidden();
  await expectOnBody(ids.viewer);
  await expect(snapshot).toHaveCount(0);
  await expect.poll(() => hasKeyboard(ids.viewer)).toBe(true);

  // A key that is no command goes to the page; the prefix and its key never do.
  await keyInViewer(ids.viewer, "q");
  await keyInViewer(ids.viewer, "b", ["control"]);
  await keyInViewer(ids.viewer, "l", ["control"]);
  // Ctrl+B l: focus to the column on the right (the shell), and the keyboard with it.
  await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(ids.shell);
  await expect.poll(async () => { const v = await view(ids.viewer); return [v?.keyboard, v?.focused]; }).toEqual([false, false]);
  expect(await inViewer(ids.viewer, `__keys`)).toEqual(["q"]);
  await page.keyboard.type("echo back-in-shell\n");
  await expect.poll(() => screen(page, anyTile(page, ids.shell))).toContain("back-in-shell");
});

test("while a drag is on, the viewer shows its snapshot, so the wireframe draws over it; Escape brings the view back", async () => {
  const before = await page.evaluate(() => window.shojiLayout());
  const body = anyTile(page, ids.viewer).getByTestId("viewer-body");
  const from = (await anyTile(page, ids.shell).getByTestId("tile-title").boundingBox())!;
  const over = (await body.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2, { steps: 8 });
  // The drag is on (not cancelled by a blur or a pointercancel) before its view is asked to step aside.
  await expect(page.locator("body")).toHaveClass(/\bdragging\b/);
  await expect.poll(async () => (await view(ids.viewer))?.visible).toBe(false);
  await expect(body.getByTestId("viewer-snapshot")).toBeVisible();
  // Over the viewer's centre: a swap, drawn over its snapshot.
  await page.mouse.move(over.x + over.width / 2 + 2, over.y + over.height / 2, { steps: 2 });
  await expect(page.getByTestId("wireframe")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expectOnBody(ids.viewer);
  await expect(body.getByTestId("viewer-snapshot")).toHaveCount(0);
  expect((await page.evaluate(() => window.shojiLayout())).row).toEqual(before.row);
});

test("the viewer folds and unfolds like any tile, follows a resize, and a second viewer has its own session", async () => {
  // Focus it with a click in its page, then fold it with its keys: the view is hidden.
  await clickInViewer(ids.viewer, 300, 10);
  await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(ids.viewer);
  await keyInViewer(ids.viewer, "b", ["control"]);
  await keyInViewer(ids.viewer, "f");
  await expect.poll(() => page.evaluate(() => window.shojiLayout().folded)).toEqual([ids.viewer]);
  await expect.poll(async () => (await view(ids.viewer))?.visible).toBe(false);
  await expect(anyTile(page, ids.viewer)).toBeHidden();

  // Unfolding it from its spine: placed (and shown) again, on its body.
  await spineName(page, ids.viewer).click();
  await expect.poll(() => page.evaluate(() => window.shojiLayout().folded)).toEqual([]);
  await expectOnBody(ids.viewer);

  // A taller window: the view follows its body.
  const m = await minimums(page);
  await setMainSize(app, page, Math.ceil(2 * m.agent + 3 * GAP_PX + 2 * VIEWER_MIN), Math.ceil(m.height * 2.4));
  await expectOnBody(ids.viewer);

  // Ctrl+B v, from the viewer: a second viewer tile, a column right of it (there is room).
  await expect.poll(() => page.evaluate(() => window.shojiLayout().focus)).toBe(ids.viewer);
  await keyInViewer(ids.viewer, "b", ["control"]);
  await keyInViewer(ids.viewer, "v");
  await expect(page.locator(`${SHOWN_TILES}[data-type=viewer]`)).toHaveCount(2);
  ids.viewer2 = (await page.locator(`${SHOWN_TILES}[data-type=viewer]`).evaluateAll((es) => es.map((e) => e.getAttribute("data-tile-id")))).find((i) => i !== ids.viewer)!;
  await expect.poll(() => page.evaluate(() => window.shojiLayout().shown)).toEqual([[ids.agent], [ids.viewer], [ids.viewer2], [ids.shell]]);
  await expect.poll(() => inViewer(ids.viewer2, `document.getElementById("status")?.textContent`), { timeout: 15_000 }).toBe("live");
  await expectOnBody(ids.viewer);
  await expectOnBody(ids.viewer2);
  // The same page and origin, but separate sessions: what one stores, the other doesn't see.
  const [a, b] = [(await view(ids.viewer))!, (await view(ids.viewer2))!];
  expect(a.url).toBe(b.url);
  expect(a.partition).not.toBe(b.partition);
  await inViewer(ids.viewer, `localStorage.setItem("probe", "first"); document.cookie = "probe=first"; 0`);
  expect(await inViewer(ids.viewer, `localStorage.getItem("probe")`)).toBe("first");
  expect(await inViewer(ids.viewer2, `[localStorage.getItem("probe"), document.cookie]`)).toEqual([null, ""]);
  expect(
    await app.evaluate(({ session }, [x, y]) => {
      const c = (globalThis as unknown as { shojiViewerContents: (id: string) => Electron.WebContents }).shojiViewerContents;
      return [c(x!).session !== c(y!).session, c(x!).session !== session.defaultSession, c(x!).session.isPersistent()];
    }, [ids.viewer, ids.viewer2] as const),
  ).toEqual([true, true, false]);
});

test("another space's viewer is hidden while that space isn't shown; closing a viewer tile ends its view", async () => {
  const other = join(realpathSync(dir), "other-proj");
  mkdirSync(other);
  await createSpace(page, other);
  await expect(page.locator(`${SHOWN_TILES}[data-type=viewer]`)).toHaveCount(1);
  const otherViewer = (await page.locator(`${SHOWN_TILES}[data-type=viewer]`).getAttribute("data-tile-id"))!;
  await expect.poll(async () => (await view(otherViewer))?.url, { timeout: 15_000 }).toBe(`http://127.0.0.1:${port}/?project=other-proj`);
  await expectOnBody(otherViewer);
  await expect.poll(async () => [(await view(ids.viewer))?.visible, (await view(ids.viewer2))?.visible]).toEqual([false, false]);

  // Back to the first space: its viewers come back where they were; the other's goes.
  await page.locator(`[data-testid=space]`).first().click();
  await expectOnBody(ids.viewer);
  await expectOnBody(ids.viewer2);
  await expect.poll(async () => (await view(otherViewer))?.visible).toBe(false);

  // Closing one (its header's ×): no question asked, and its view is gone.
  await anyTile(page, ids.viewer2).getByTestId("close").click();
  await expect(anyTile(page, ids.viewer2)).toHaveCount(0);
  await expect.poll(async () => Object.keys(await views(app)).includes(ids.viewer2)).toBe(false);
  await expectOnBody(ids.viewer);
});
