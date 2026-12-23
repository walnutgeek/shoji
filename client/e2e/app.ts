// Launching the built client for e2e tests, on a scratch local hc, with its own config dir (the
// per-client layout is saved there, never in the real ~/.config).
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { FLOOR, GAP_PX, MIN_ROWS, SPINE_PX, TERMINAL_CHROME, VIEWER_CHROME } from "../src/layout/limits";
import { scratchHcEnv } from "../src/runtime/connect";
import type { SpaceAgent, SpaceView } from "../src/shared/api";
import type { Rect } from "../src/viewer/view";
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";

export interface Launched {
  app: ElectronApplication;
  page: Page;
}

/**
 * `dir`: the test's scratch dir (hc state in `hc/`, layouts in `config/`); `hc`: the herdr-core (or
 * relay) the app connects with. `client`: a name for a second client of the same box, which gets
 * its own Electron profile and layout config but the same hc.
 */
export interface LaunchOptions {
  agents?: Record<string, string[]>;
  /** A box reached over ssh (with `ssh`, a stand-in), instead of the local scratch hc. */
  box?: string;
  ssh?: string;
  /** The gateway supervisor the client starts as `shoji-gateway`, and its port on the box. Off by default: no spec but the gateway's runs one. */
  gateway?: { argv: string[]; port: number };
  /** Don't wait for the box's state to be shown (a box that can't be reached yet). */
  noWait?: boolean;
  /** A new space opens a viewer tile too, as it does outside tests. Off by default: most specs count terminal tiles. */
  viewer?: boolean;
  /** More environment for the app, and so for the scratch hc and the terminals it runs. */
  env?: Record<string, string>;
}

export async function launchApp(dir: string, hc: string, size: { width: number; height: number }, client = "", opts: LaunchOptions = {}): Promise<Launched> {
  const args = [join(import.meta.dirname, "..", "out", "main", "index.js"), `--user-data-dir=${join(dir, `electron${client}`)}`];
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) args.push("--ozone-platform=headless");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HERDR_") && !k.startsWith("HC_")) env[k] = v;
  const app = await electron.launch({
    args,
    env: {
      ...env,
      SHOJI_BOX: opts.box ?? "local",
      ...(opts.ssh ? { SHOJI_SSH: opts.ssh } : {}),
      SHOJI_GATEWAY: opts.gateway ? JSON.stringify(opts.gateway.argv) : "off",
      // Never the default 7717, which a real gateway on this machine may be using.
      SHOJI_GATEWAY_PORT: String(opts.gateway?.port ?? 1),
      SHOJI_SPACE_VIEWER: opts.viewer ? "on" : "off",
      SHOJI_HC: hc,
      SHOJI_HC_HOME: join(dir, "hc"),
      SHOJI_CONFIG_DIR: join(dir, `config${client}`),
      // Keep the scratch hc across restarts; the test stops it.
      SHOJI_HC_KEEP: "1",
      // Both kinds are stand-ins: a test never starts a real claude or pi.
      SHOJI_AGENTS: JSON.stringify({
        claude: ["sh", "-c", "echo stand-in-agent-in-$(pwd); exec sleep 600"],
        pi: ["sh", "-c", "echo stand-in-pi-in-$(pwd); exec sleep 600"],
        ...opts.agents,
      }),
      ...opts.env,
    },
  });
  const page = await app.firstWindow();
  // Size the window before waiting for the renderer: headless ozone starts it at 1x1, and macOS at
  // Electron's default 1000x700, and tiles attach at the size they are first laid out at.
  await resize(app, size.width, size.height);
  if (opts.noWait) return { app, page };
  await ready(page);
  console.log(`window: asked ${size.width}x${size.height}, got ${JSON.stringify(await windowInfo(app))}`);
  return { app, page };
}

/**
 * Waits for the renderer: its handlers and test hooks (window.shojiCell, …) exist only once its
 * script has run and the box answered, which a slow runner reaches well after the window opens.
 */
export function ready(page: Page): Promise<unknown> {
  return page.waitForSelector("html[data-ready=true]", { state: "attached", timeout: 30_000 });
}

/**
 * For a launch onto a box that already has tiles: they attached, with hc's first paint, at
 * whatever size the window had when the renderer first laid them out, which may be before the
 * test sized it. hc paints its screen row by row at the attach size, so a line wider than that
 * arrives as hard rows that no later widening rejoins. This reloads the renderer once the main
 * area is `width`x`height` (CSS px), so the tiles attach again, fresh, at that size; it checks the
 * size held across the reload.
 */
export async function reattachAt(page: Page, width: number, height: number): Promise<void> {
  await page.reload();
  await ready(page);
  const got = await page.getByTestId("main").evaluate((e) => ({ width: e.clientWidth, height: e.clientHeight }));
  if (got.width < width || got.height < height || got.width > width + 4 || got.height > height + 4) throw new Error(`after reloading, the main area is ${got.width}x${got.height}, not ${width}x${height}`);
}

export async function resize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setSize(w!, h!), [width, height]);
}

/** What the OS actually gave the window: its size and content size, the display's work area and scale. */
export function windowInfo(app: ElectronApplication) {
  return app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    const d = screen.getDisplayMatching(w.getBounds());
    return { size: w.getSize(), content: w.getContentSize(), zoom: w.webContents.getZoomFactor(), workArea: d.workArea, scale: d.scaleFactor };
  });
}

/** The window's chrome around the main area (sidebar, margins), in CSS px. */
function chrome(page: Page) {
  return page.getByTestId("main").evaluate((e) => ({ w: window.innerWidth - e.clientWidth, h: window.innerHeight - e.clientHeight }));
}

/**
 * Makes room for a main area (where tiles are laid out) of up to this size in CSS px. The OS may
 * not grant a window that big (macOS keeps windows inside the screen's work area), so the size it
 * actually got is read back, and if it is too small the page is zoomed out once, so the main area
 * can have the CSS size asked for: the layout works in CSS px, so what a test checks is unchanged.
 * Call it before there are tiles: changing the zoom later would briefly shrink the main area.
 */
export async function zoomToFit(app: ElectronApplication, page: Page, width: number, height: number): Promise<number> {
  const c = await chrome(page);
  const zoom = await app.evaluate(
    ({ BrowserWindow }, want) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      w.setContentSize(want.w, want.h);
      const [cw, ch] = w.getContentSize() as [number, number];
      const z = Math.min(1, cw / want.w, ch / want.h);
      w.webContents.setZoomFactor(z < 1 ? Math.floor(z * 0.98 * 1000) / 1000 : 1);
      return w.webContents.getZoomFactor();
    },
    { w: width + c.w, h: height + c.h },
  );
  console.log(`zoom: main up to ${width}x${height} css px needs zoom ${zoom}: ${JSON.stringify(await windowInfo(app))}`);
  return zoom;
}

/**
 * Gives the main area this size in CSS px (at the zoom `zoomToFit` chose), checking what it
 * actually got: at least the size asked for, and with zoom rounding at most a few px more.
 */
export async function setMainSize(app: ElectronApplication, page: Page, width: number, height: number): Promise<{ width: number; height: number }> {
  const main = page.getByTestId("main");
  const c = await chrome(page);
  await app.evaluate(
    ({ BrowserWindow }, want) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      const z = w.webContents.getZoomFactor();
      // A device px over at a fractional zoom: rounding may otherwise leave the main area a CSS px short.
      const slack = z < 1 ? 1 : 0;
      w.setContentSize(Math.ceil(want.w * z) + slack, Math.ceil(want.h * z) + slack);
    },
    { w: width + c.w, h: height + c.h },
  );
  const size = () => main.evaluate((e) => ({ width: e.clientWidth, height: e.clientHeight }));
  const ok = (s: { width: number; height: number }) => s.width >= width && s.height >= height && s.width <= width + 4 && s.height <= height + 4;
  let last = await size();
  for (let i = 0; i < 50 && !ok(last); i++) {
    await page.waitForTimeout(100);
    last = await size();
  }
  // The tiles follow at the main area's next ResizeObserver callback (`relayout`), not with its
  // clientWidth: two frames, or a tile's box read now may still be its old one.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  console.log(`main: asked ${width}x${height} css px, got ${last.width}x${last.height}; cell ${JSON.stringify(await page.evaluate(() => window.shojiCell()))}; ${JSON.stringify(await windowInfo(app))}`);
  if (!ok(last)) throw new Error(`main area is ${last.width}x${last.height}, asked ${width}x${height}: ${JSON.stringify(await windowInfo(app))}`);
  return last;
}

/**
 * Tiles of the shown space only (visible or folded). The space used before it stays mounted,
 * hidden, so a bare `[data-testid=tile]` can match another space's tiles.
 */
export const SHOWN_TILES = "[data-testid=tile][data-shown=true]";

/** A tile's whole xterm buffer, scrollback included, with soft-wrapped rows joined into their lines. */
export async function screen(page: Page, tile: Locator): Promise<string> {
  const id = await tile.getAttribute("data-tile-id");
  return page.evaluate((id) => {
    const b = window.shojiTerms[id!]!.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) {
      const row = b.getLine(i);
      const text = row?.translateToString(true) ?? "";
      if (row?.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join("\n");
  }, id);
}

export async function typeInto(page: Page, tile: Locator, text: string): Promise<void> {
  await tile.locator(".term").click();
  await page.keyboard.type(text);
}

/**
 * Column floors in CSS px for the terminal font the window actually has (it differs between OSes):
 * any terminal column (`agent` and `shell` alike: 60 cells), a viewer column; and a stacked tile's
 * least height.
 */
export async function minimums(page: Page) {
  const cell = await page.evaluate(() => window.shojiCell());
  const terminal = FLOOR.terminal * cell.width + TERMINAL_CHROME.x;
  return {
    agent: terminal,
    shell: terminal,
    viewer: FLOOR.viewer + VIEWER_CHROME.x,
    height: MIN_ROWS * cell.height + TERMINAL_CHROME.y,
  };
}

/**
 * Opens the new space form under a box's header (the first box's by default), unless it is open
 * there already. Ticket 18: the form opens from "+ new space" on each box.
 */
export async function openNewSpace(page: Page, box?: string): Promise<void> {
  const form = page.getByTestId("new-space");
  const header = box ? page.locator(`[data-testid=box][data-box="${box}"]`) : page.getByTestId("box").first();
  const on = await form.getAttribute("data-box");
  if ((await form.isVisible()) && (box === undefined || on === box)) return;
  await header.getByTestId("new-space-open").click();
  await form.waitFor({ state: "visible" });
}

/** Fills in the new space form under `box` (the first box by default) and submits it, without waiting for the space. */
export async function submitNewSpace(page: Page, path: string, opts: { box?: string; agent?: SpaceAgent } = {}): Promise<void> {
  await openNewSpace(page, opts.box);
  await page.getByTestId("space-dir").fill(path);
  if (opts.agent) await page.getByTestId("space-agent").selectOption(opts.agent);
  await page.getByTestId("create-space").click();
}

/** Creates a space from the form on `box` (default `local`, the first box in single-box specs) and gives it once the box lists it. */
export async function createSpace(page: Page, path: string, opts: { box?: string; agent?: SpaceAgent } = {}): Promise<SpaceView> {
  const box = opts.box ?? "local";
  const before = (await spaces(page, box)).length;
  await submitNewSpace(page, path, opts);
  await expect.poll(async () => (await spaces(page, box)).length).toBe(before + 1);
  return (await spaces(page, box)).at(-1)!;
}

/** The box's spaces (default `local`), as the window reads them. */
export function spaces(page: Page, box = "local"): Promise<SpaceView[]> {
  return page.evaluate(async (b) => (await window.shoji.spaces.state(b)).spaces, box);
}

/** A tile of the shown space, by id. */
export const tile = (page: Page, id: string): Locator => page.locator(`${SHOWN_TILES}[data-tile-id="${id}"]`);
/** A tile of any space still mounted (the one shown before stays mounted, hidden), by id. */
export const anyTile = (page: Page, id: string): Locator => page.locator(`[data-testid=tile][data-tile-id="${id}"]`);
/** The spine holding a tile's name (its column folded or auto-folded), by tile id. */
export const spineOf = (page: Page, id: string): Locator => page.locator("[data-testid=spine]", { has: page.locator(`[data-testid=spine-name][data-tile-id="${id}"]`) });
/** A tile's name on its column's spine, by tile id: a click unfolds the column and focuses the tile. */
export const spineName = (page: Page, id: string): Locator => page.locator(`[data-testid=spine-name][data-tile-id="${id}"]`);
/** A tile's fold control (in its column's top tile header). */
export const foldOf = (page: Page, id: string): Locator => tile(page, id).getByTestId("fold");
/** The + tile dialog (the footer's "+ tile", Ctrl+B A). */
export const tileDialog = (page: Page): Locator => page.getByTestId("tile-dialog");
/** A new shell tile by mouse: the footer's "+ tile", then the dialog's shell row. */
export async function newShell(page: Page): Promise<void> {
  await page.getByTestId("add-tile").click();
  await tileDialog(page).locator("[data-tile=shell]").click();
}

/** What the main process reports for each viewer tile's view (`Viewers.info`). */
export interface ViewInfo {
  url: string;
  visible: boolean;
  bounds: Rect;
  partition: string;
  zoom: number;
  focused: boolean;
  keyboard: boolean;
}
/** The window's viewer views, by tile id. */
export const views = (app: ElectronApplication): Promise<Record<string, ViewInfo>> =>
  app.evaluate(() => (globalThis as unknown as { shojiViewers: () => Record<string, ViewInfo> }).shojiViewers());

/** The bun on PATH, to run this repo's gateway and `show` with; empty if there is none (those specs skip). */
export function bunPath(): string {
  try {
    return execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

/** The prefix (`Ctrl+B`), then `key`. */
export async function prefix(page: Page, key: string): Promise<void> {
  await page.keyboard.press("Control+b");
  await page.keyboard.press(key);
}

/** The environment of the scratch hc `launchApp` runs for the local box, under the test's `dir`. */
export const appHcEnv = (dir: string): NodeJS.ProcessEnv => scratchHcEnv(process.env, join(dir, "hc"));

/** Stops each scratch hc (by its environment), ignoring one that isn't running. */
export function stopHc(hc: string, ...envs: NodeJS.ProcessEnv[]): void {
  for (const env of envs) {
    try {
      execFileSync(hc, ["server", "stop"], { env, stdio: "ignore", timeout: 10_000 });
    } catch {}
  }
}

/** Room for the agent and `shells` shell columns side by side, exactly, and `spines` spines. */
export const row = (m: { agent: number; shell: number }, shells: number, spines = 0) => Math.ceil(m.agent + shells * (m.shell + GAP_PX) + spines * (SPINE_PX + GAP_PX));
