// The update notice in the built client (ticket 37), against a stub releases page (a tiny local
// HTTP server whose /releases/latest redirects to a tag, as GitHub's does). The checkout acts as a
// packaged app through SHOJI_UPDATE_AS (read only in a checkout), installed one way or another:
// a newer release shows "vX.Y.Z available" in the sidebar footer, and a click shows the step for
// that install (the .deb's download, brew's and the curl install's command, the release page; a
// curl install into /Applications is known by install.sh's marker in the config dir);
// the same or an older release shows nothing; a failed check shows nothing and no error; × hides
// it until a newer one; the setting off makes no request at all, and a plain checkout never asks.
// Same setup as settings.spec.ts: scratch local hc, stand-in agent, headless, a config dir per client.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { LAPTOP_INSTALL } from "../src/shared/links";
import { appHcEnv, launchApp, stopHc } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let dir: string;
let server: Server;
let releases: string;
/** What the stub does: redirect /releases/latest to this tag, or answer 500. */
let stub: { tag: string; fail: boolean } = { tag: "v0.2.0", fail: false };
/** Every request the stub had, by path. */
const hits: string[] = [];
const latestHits = () => hits.filter((h) => h === "/releases/latest").length;

let app: ElectronApplication | null = null;
let page: Page;

test.beforeAll(async () => {
  dir = shortTempDir("shoji-update-");
  server = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (stub.fail) return void res.writeHead(500).end();
    if (req.url === "/releases/latest") return void res.writeHead(302, { Location: `/releases/tag/${stub.tag}` }).end();
    if (req.url?.startsWith("/releases/tag/")) return void res.writeHead(200, { "Content-Type": "text/html" }).end("<p>release</p>");
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  releases = `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`;
});

test.afterEach(async () => {
  await app?.close();
  app = null;
});

test.afterAll(async () => {
  server?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

interface As {
  version: string;
  execPath: string;
  platform?: string;
  arch?: string;
  home?: string;
  caskroom?: boolean;
}

/** Starts the client as `client` (its own config dir), as the packaged app `as` (none: a plain checkout). */
async function start(client: string, as: As | null, env: Record<string, string> = {}): Promise<void> {
  const seam: Record<string, string> = as ? { SHOJI_UPDATE_AS: JSON.stringify(as) } : {};
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1400, height: 800 }, client, { env: { SHOJI_RELEASES_URL: releases, ...seam, ...env } }));
}

const notice = () => page.getByTestId("update-notice");
const step = () => page.getByTestId("update-step");
const configOf = (client: string) => join(dir, `config${client}`);

/** Waits until the check has had its answer (the stub saw `latest` and, unless it failed, the tag page). */
async function checked(before: number): Promise<void> {
  await expect.poll(latestHits).toBeGreaterThan(before);
  // The answer reaches the window a moment after the stub sent it.
  await page.waitForTimeout(500);
}

const linux = { platform: "linux", arch: "x64" };
const mac = { platform: "darwin", arch: "arm64" };

test("a newer release on a .deb install: the notice, and a click shows the .deb for this arch, opened in the browser", async () => {
  stub = { tag: "v0.2.0", fail: false };
  await start("-deb", { version: "0.1.0", execPath: "/opt/Shoji/shoji-app", ...linux });
  await expect(notice()).toBeVisible();
  await expect(page.getByTestId("update-open")).toHaveText("v0.2.0 available");
  await expect(step()).toBeHidden();
  await app!.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { shojiOpened?: string[] }).shojiOpened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  await page.getByTestId("update-open").click();
  await expect(step()).toBeVisible();
  const url = `${releases}/download/v0.2.0/shoji_0.2.0_amd64.deb`;
  await expect(page.getByTestId("update-link")).toHaveText("Download the .deb ↗");
  await expect(page.getByTestId("update-link")).toHaveAttribute("data-url", url);
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT });
  await page.getByTestId("update-link").click();
  await expect.poll(() => app!.evaluate(() => (globalThis as { shojiOpened?: string[] }).shojiOpened)).toEqual([url]);
  // A second click folds the step away.
  await page.getByTestId("update-open").click();
  await expect(step()).toBeHidden();
});

test("brew (Shoji.app with a Caskroom): the command, copied; a prerelease is older than its release", async () => {
  stub = { tag: "v0.1.0", fail: false };
  await start("-brew", { version: "0.1.0-rc2", execPath: "/Applications/Shoji.app/Contents/MacOS/Shoji", caskroom: true, ...mac });
  await expect(page.getByTestId("update-open")).toHaveText("v0.1.0 available");
  await app!.evaluate(({ clipboard }) => {
    const written: string[] = [];
    (globalThis as { shojiWritten?: string[] }).shojiWritten = written;
    clipboard.writeText = async (t: string) => void written.push(t);
    if (clipboard.selection) clipboard.selection.writeText = async () => {};
  });
  await page.getByTestId("update-open").click();
  await expect(page.getByTestId("update-command")).toHaveText("brew upgrade --cask shoji");
  await page.getByTestId("update-copy").click();
  await expect(page.getByTestId("update-copy")).toHaveText("Copied");
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT.replace(/(\.png)?$/, "-brew.png") });
  await expect.poll(() => app!.evaluate(() => (globalThis as { shojiWritten?: string[] }).shojiWritten)).toEqual(["brew upgrade --cask shoji"]);
});

/** install.sh's marker in the client's config dir, as laptop mode writes it after installing to `path`. */
function marker(client: string, path: string): void {
  mkdirSync(configOf(client), { recursive: true });
  writeFileSync(join(configOf(client), ".install.json"), `${JSON.stringify({ schema: 1, method: "curl", path, version: "v0.1.0" })}\n`);
}

test("the curl install (under ~/.local/share/shoji): the one-liner", async () => {
  stub = { tag: "v0.2.0", fail: false };
  const home = join(dir, "home");
  await start("-curl", { version: "0.1.0", execPath: join(home, ".local/share/shoji/shoji-0.1.0-linux-x64/shoji-app"), home, ...linux });
  await page.getByTestId("update-open").click();
  await expect(notice()).toHaveAttribute("data-method", "curl");
  await expect(page.getByTestId("update-command")).toHaveText(LAPTOP_INSTALL);
});

test("the curl install into /Applications (install.sh's marker names the bundle): the one-liner, not the release page", async () => {
  stub = { tag: "v0.2.0", fail: false };
  marker("-curl-apps", "/Applications/Shoji.app");
  await start("-curl-apps", { version: "0.1.0", execPath: "/Applications/Shoji.app/Contents/MacOS/Shoji", ...mac });
  await page.getByTestId("update-open").click();
  await expect(notice()).toHaveAttribute("data-method", "curl");
  await expect(page.getByTestId("update-command")).toHaveText(LAPTOP_INSTALL);
});

test("a .dmg dragged to /Applications (no marker, or one for another copy): the release page", async () => {
  stub = { tag: "v0.2.0", fail: false };
  await start("-dmg", { version: "0.1.0", execPath: "/Applications/Shoji.app/Contents/MacOS/Shoji", ...mac });
  await page.getByTestId("update-open").click();
  // The release page is unknown's step too: the method says it was judged a .dmg.
  await expect(notice()).toHaveAttribute("data-method", "dmg");
  await expect(page.getByTestId("update-link")).toHaveText("Open the release page ↗");
  await expect(page.getByTestId("update-link")).toHaveAttribute("data-url", `${releases}/tag/v0.2.0`);
  await app!.close();

  // A curl install into ~/Applications left its marker; this copy is the one in /Applications.
  marker("-dmg", "/Users/u/Applications/Shoji.app");
  await start("-dmg", { version: "0.1.0", execPath: "/Applications/Shoji.app/Contents/MacOS/Shoji", home: "/Users/u", ...mac });
  await page.getByTestId("update-open").click();
  await expect(notice()).toHaveAttribute("data-method", "dmg");
});

for (const [what, tag] of [
  ["the same release", "v0.1.0"],
  ["an older release", "v0.0.9"],
] as const) {
  test(`${what}: no notice`, async () => {
    stub = { tag, fail: false };
    const before = latestHits();
    await start("-same", { version: "0.1.0", execPath: "/opt/Shoji/shoji-app", ...linux });
    await checked(before);
    await expect(notice()).toBeHidden();
  });
}

test("a failed check (an error answer, or nothing listening): no notice and no error", async () => {
  stub = { tag: "v0.2.0", fail: true };
  const before = latestHits();
  await start("-fail", { version: "0.1.0", execPath: "/opt/Shoji/shoji-app", ...linux });
  await checked(before);
  await expect(notice()).toBeHidden();
  await expect(page.getByTestId("error")).toBeHidden();
  await app!.close();
  // Port 1: nothing there.
  await start("-fail", { version: "0.1.0", execPath: "/opt/Shoji/shoji-app", ...linux }, { SHOJI_RELEASES_URL: "http://127.0.0.1:1/releases" });
  await page.waitForTimeout(1500);
  await expect(notice()).toBeHidden();
  await expect(page.getByTestId("error")).toBeHidden();
});

test("× hides it, across a restart, until a newer version", async () => {
  stub = { tag: "v0.2.0", fail: false };
  const as = { version: "0.1.0", execPath: "/opt/Shoji/shoji-app", ...linux };
  await start("-dismiss", as);
  await expect(page.getByTestId("update-open")).toHaveText("v0.2.0 available");
  await page.getByTestId("update-dismiss").click();
  await expect(notice()).toBeHidden();
  await expect.poll(() => JSON.parse(readFileSync(join(configOf("-dismiss"), ".update.json"), "utf8")).dismissed).toBe("0.2.0");
  await app!.close();

  const before = latestHits();
  await start("-dismiss", as);
  await checked(before);
  await expect(notice()).toBeHidden();
  await app!.close();

  stub = { tag: "v0.2.1", fail: false };
  await start("-dismiss", as);
  await expect(page.getByTestId("update-open")).toHaveText("v0.2.1 available");
});

test("the setting off: no request at all; turned on in the settings it checks; off again, the notice goes", async () => {
  stub = { tag: "v0.2.0", fail: false };
  mkdirSync(configOf("-off"), { recursive: true });
  writeFileSync(join(configOf("-off"), ".settings.json"), JSON.stringify({ schema: 1, "updates.check": false }));
  const before = latestHits();
  await start("-off", { version: "0.1.0", execPath: "/opt/Shoji/shoji-app", ...linux });
  await page.waitForTimeout(1500);
  expect(latestHits()).toBe(before);
  await expect(notice()).toBeHidden();

  await page.keyboard.press("ControlOrMeta+Comma");
  const section = page.getByTestId("settings").getByTestId("settings-section-updates");
  await expect(section.getByRole("heading")).toHaveText("Updates");
  const box = section.getByTestId("setting-updates.check").getByTestId("field-input");
  await expect(box).not.toBeChecked();
  await box.click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("update-open")).toHaveText("v0.2.0 available");
  expect(latestHits()).toBe(before + 1);

  await page.evaluate(() => window.shoji.settings.set("updates.check", false));
  await expect(notice()).toBeHidden();
});

test("a checkout (no packaged app to act as) never checks", async () => {
  stub = { tag: "v9.0.0", fail: false };
  const before = latestHits();
  await start("-checkout", null);
  await page.waitForTimeout(1500);
  expect(latestHits()).toBe(before);
  await expect(notice()).toBeHidden();
});
