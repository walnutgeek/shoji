// The setup screen (ticket 36), from a checkout: SHOJI_BUNDLED_SHOJI stands in for the packaged
// app's own shoji, a real binary compiled here with build id v0.1.0-rc3, so "Set up" runs the real
// `install-local` against a temporary HOME. hc comes from a fake release service on this machine
// (HERDR_RELEASES_URL), never downloaded for real; the app's local box is the usual scratch hc.
// Also: an ssh box without shoji (or of another release) shows the one-liner to run there.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { scratchHcEnv } from "../src/runtime/connect";
import { BOX_INSTALL } from "../src/shared/links";
import { fakeSsh, findHc, pinnedHcVersion, shortTempDir } from "../test/hc";
import { appHcEnv, launchApp, stopHc } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

const BUNDLED_BUILD = "v0.1.0-rc3";
const PIN = pinnedHcVersion();
const ROOT = join(import.meta.dirname, "..", "..");
const hcPath = () => (hc as { path: string }).path;

let work: string;
let bundled: string;
let server: Server;
let releases: string;
const dirs: string[] = [];
let app: ElectronApplication | undefined;

/** A stand-in herdr-core for HOME's ~/.local/bin: reports its version; the app never runs it. */
const fakeCore = (version: string) => `#!/bin/sh\n[ "$1" = --version ] && echo "hc ${version}"\n`;
/** A stand-in installed shoji that gives `build`. */
const fakeShoji = (build: string) => `#!/bin/sh\n[ "$1" = build-id ] && echo ${build}\n`;

function put(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

test.beforeAll(async () => {
  work = shortTempDir("shoji-setup-");
  bundled = join(work, "bundled", "shoji");
  // As scripts/build.ts builds one for this machine, with the release's build id.
  execFileSync("bun", ["build", "--compile", "--define", `SHOJI_BUILD=${JSON.stringify(BUNDLED_BUILD)}`, join(ROOT, "src", "cli.ts"), "--outfile", bundled], { stdio: "pipe" });
  if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", bundled]);
  // hc's release: a manifest for every target and one archive of a stand-in herdr-core.
  const rel = join(work, "hc-release");
  put(join(rel, "herdr-core"), fakeCore(PIN));
  execFileSync("tar", ["-czf", join(rel, "a.tgz"), "-C", rel, "herdr-core"]);
  const archive = readFileSync(join(rel, "a.tgz"));
  const sha256 = createHash("sha256").update(archive).digest("hex");
  server = createServer((req, res) => {
    const m = (req.url ?? "").match(/^\/core\/([^/]+)\/(manifest\.json|herdr-core-(.+)\.tar\.gz)$/);
    if (!m || m[1] !== PIN) return void res.writeHead(404).end("not found");
    if (m[2] !== "manifest.json") return void res.end(archive);
    const targets = Object.fromEntries(["linux-x86_64", "linux-aarch64", "macos-aarch64", "macos-x86_64"].map((t) => [t, { url: `${releases}/core/${PIN}/herdr-core-${t}.tar.gz`, sha256 }]));
    res.end(JSON.stringify({ version: PIN, targets }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  releases = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

test.afterAll(async () => {
  stopHc(hcPath(), ...dirs.map(appHcEnv));
  await new Promise((r) => server?.close(r));
  for (const d of [...dirs, work]) if (d) rmSync(d, { recursive: true, force: true });
});

/** A test's own dir (scratch hc, config) and its temporary HOME, empty but for `files`. */
function scratch(files: Record<string, string> = {}): { dir: string; home: string } {
  const dir = shortTempDir("shoji-setup-t-");
  dirs.push(dir);
  const home = join(dir, "home");
  mkdirSync(home);
  for (const [p, text] of Object.entries(files)) put(join(home, p), text);
  return { dir, home };
}

/** The app on `home`, with the bundled stand-in; `boxes` "" leaves the client's remembered list to say. */
async function launch(dir: string, home: string, opts: { boxes?: string; ssh?: string; releases?: string } = {}): Promise<Page> {
  const launched = await launchApp(dir, hcPath(), { width: 1400, height: 900 }, "", {
    ssh: opts.ssh,
    env: {
      SHOJI_BOX: opts.boxes ?? "local",
      SHOJI_BUNDLED_SHOJI: bundled,
      HOME: home,
      // What install-local reads besides HOME, pinned inside it whatever the machine running this has.
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
      SHOJI_HOME: join(home, ".local", "share", "shoji"),
      HERDR_RELEASES_URL: opts.releases ?? releases,
    },
  });
  app = launched.app;
  return launched.page;
}

const buildOf = (home: string) => execFileSync(join(home, ".local", "bin", "shoji"), ["build-id"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }).trim();
const need = (page: Page) => page.evaluate(() => window.shoji.setup.need());

test("a fresh HOME and no boxes: the first-run screen lists each change; Skip hooks leaves settings.json alone, then local's new space form opens", async () => {
  const SETTINGS = '{ "theme": "dark" }\n';
  const { dir, home } = scratch({ ".claude/settings.json": SETTINGS });
  let page = await launch(dir, home, { boxes: "" });
  const screen = page.getByTestId("setup");
  await expect(screen).toBeVisible();
  await expect(screen.locator("h2")).toHaveText("Set up Shoji on this machine");
  const steps = screen.getByTestId("setup-step");
  await expect(steps).toHaveCount(7);
  expect(await steps.evaluateAll((li) => li.map((e) => (e as HTMLElement).dataset.step))).toEqual(["binary", "show", "skill-claude", "skill-agents", "claude-hooks", "pi-extension", "hc"]);
  await expect(screen.locator("[data-step=binary]")).toContainText(`will createshojicopy shoji ${BUNDLED_BUILD} to ~/.local/bin/shoji`);
  await expect(screen.locator("[data-step=hc]")).toContainText(`download hc ${PIN} into ~/.local/bin/herdr-core`);
  await expect(screen.locator("[data-step=claude-hooks] .verb")).toHaveText(/^will (create|update)$/);
  await expect(screen).toContainText("the agents' status dots won't work");

  await screen.getByTestId("setup-skip-hooks").click();
  await expect(screen.getByTestId("setup-done")).toBeVisible({ timeout: 30_000 });
  await expect(screen.locator("h2")).toHaveText("Shoji is set up");
  await expect(screen.locator("[data-step=claude-hooks]")).toHaveAttribute("data-action", "skip");
  await expect(screen.locator("[data-step=claude-hooks] .verb")).toHaveText("skipped");
  await expect(screen.locator("[data-step=binary] .verb")).toHaveText("created");
  await expect(screen.getByTestId("setup-hooks-skipped")).toBeVisible();
  expect(readFileSync(join(home, ".claude", "settings.json"), "utf8")).toBe(SETTINGS);
  expect(existsSync(join(home, ".pi", "agent", "extensions", "shoji-status.ts"))).toBe(false);
  expect(buildOf(home)).toBe(BUNDLED_BUILD);
  expect(execFileSync(join(home, ".local", "bin", "herdr-core"), ["--version"], { encoding: "utf8" }).trim()).toBe(`hc ${PIN}`);
  expect(await need(page)).toEqual({ kind: "none" });

  await screen.getByTestId("setup-done").click();
  await expect(screen).toBeHidden();
  await expect(page.getByTestId("setup-notice")).toBeHidden();
  const form = page.getByTestId("new-space");
  await expect(form).toBeVisible();
  await expect(form).toHaveAttribute("data-box", "local");
  expect(JSON.parse(readFileSync(join(dir, "config", ".boxes.json"), "utf8")).boxes).toEqual(["local"]);
  // The choice is remembered, so the next start's dry run leaves the hooks out too: no screen.
  expect(JSON.parse(readFileSync(join(dir, "config", ".settings.json"), "utf8"))["setup.skipHooks"]).toBe(true);
  await app!.close();
  page = await launch(dir, home, { boxes: "" });
  expect(await need(page)).toEqual({ kind: "none" });
  await expect(page.getByTestId("setup")).toBeHidden();
  await expect(page.getByTestId("setup-notice")).toBeHidden();
});

test("Not now (Escape) on a first run: the local box says it isn't set up and isn't reached; its Set up… opens the screen again; Set up writes the hooks and reaches it", async () => {
  const { dir, home } = scratch();
  const page = await launch(dir, home);
  const screen = page.getByTestId("setup");
  await expect(screen.getByTestId("setup-run")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(screen).toBeHidden();
  const local = page.locator('[data-testid=box][data-box="local"]');
  await expect(local).toHaveAttribute("data-link", "not-set-up");
  await expect(local.getByTestId("box-not-set-up-note")).toHaveText("not set up");
  await expect(local.getByTestId("box-not-set-up")).toContainText("Shoji isn't set up on this machine yet.");
  if (process.env.SHOJI_E2E_SHOT) await page.screenshot({ path: process.env.SHOJI_E2E_SHOT });
  await expect(local.getByTestId("new-space-open")).toBeHidden();
  await expect(page.getByTestId("no-space")).toHaveText("Shoji isn't set up on this machine yet: Set up… in the sidebar.");
  await expect(local.getByTestId("box-reconnecting-note")).toBeHidden();
  await expect(page.getByTestId("box-reconnecting")).toBeHidden();
  // The box says it, so the sidebar's top doesn't as well.
  const notice = page.getByTestId("setup-notice");
  await expect(notice).toBeHidden();
  // Not even tried: no hc was started for it.
  await page.waitForTimeout(500);
  expect(readdirSync(join(dir, "hc"))).toEqual([]);

  await local.getByTestId("box-setup").click();
  await expect(screen.getByTestId("setup-run")).toBeVisible();
  await screen.getByTestId("setup-not-now").click();
  await expect(screen).toBeHidden();
  await local.getByTestId("box-setup").click();

  await screen.getByTestId("setup-run").click();
  await expect(screen.getByTestId("setup-done")).toBeVisible({ timeout: 30_000 });
  await expect(screen.locator("[data-step=claude-hooks] .verb")).toHaveText(/^(created|updated)$/);
  await expect(screen.locator("[data-step=hc] .verb")).toHaveText("created");
  expect(readFileSync(join(home, ".claude", "settings.json"), "utf8")).toContain("claude-status.sh");
  expect(existsSync(join(home, ".pi", "agent", "extensions", "shoji-status.ts"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(screen).toBeHidden();
  await expect(notice).toBeHidden();
  // Set up now: the local box is reached.
  await expect(local).toHaveAttribute("data-link", "connected", { timeout: 30_000 });
  await expect(local.getByTestId("box-not-set-up")).toBeHidden();
  await expect(local.getByTestId("new-space-open")).toBeVisible();
  await expect(page.getByTestId("no-space")).toHaveText("No space yet: make one in the sidebar.");
  // SHOJI_BOX gave the boxes: no form opens.
  await expect(page.getByTestId("new-space")).toBeHidden();
});

test("a step that fails (hc's download) is shown with its error; Try again shows the plan again; the next start offers to finish", async () => {
  const { dir, home } = scratch();
  // Nothing listens there: install-hc.sh can't fetch the manifest.
  let page = await launch(dir, home, { releases: "http://127.0.0.1:9" });
  const screen = page.getByTestId("setup");
  await screen.getByTestId("setup-run").click();
  await expect(screen.getByTestId("setup-retry")).toBeVisible({ timeout: 30_000 });
  await expect(screen.locator("h2")).toHaveText("Setup didn't finish");
  await expect(screen.locator("[data-step=hc]")).toHaveAttribute("data-failed", "true");
  await expect(screen.locator("[data-step=hc] .verb")).toHaveText("failed");
  await expect(screen.locator("[data-step=hc]").getByTestId("setup-step-error")).toContainText("cannot fetch http://127.0.0.1:9/core/");
  await expect(screen.locator("[data-step=binary] .verb")).toHaveText("created");
  // The binary is in place now, yet the setup isn't done: install-local's dry run says so.
  expect(await need(page)).toEqual({ kind: "unfinished", bundled: BUNDLED_BUILD });

  await screen.getByTestId("setup-retry").click();
  await expect(screen.getByTestId("setup-run")).toBeVisible();
  await expect(screen.locator("h2")).toHaveText("Finish setting up Shoji on this machine");
  await expect(screen.locator("[data-step=binary] .verb")).toHaveText("ok");
  await expect(screen.locator("[data-step=hc] .verb")).toHaveText("will create");
  await screen.getByTestId("setup-not-now").click();
  await expect(page.getByTestId("setup-notice")).toContainText("Setting up Shoji on this machine didn't finish.");
  await expect(page.getByTestId("setup-notice").getByTestId("setup-reopen")).toHaveText("Finish…");

  // A new start judges by more than the binary: the screen is back, to finish.
  await app!.close();
  page = await launch(dir, home);
  await expect(page.getByTestId("setup").locator("h2")).toHaveText("Finish setting up Shoji on this machine");
  await expect(page.getByTestId("setup").locator("[data-step=hc] .verb")).toHaveText("will create");
  await page.getByTestId("setup").getByTestId("setup-run").click();
  await expect(page.getByTestId("setup").getByTestId("setup-done")).toBeVisible({ timeout: 30_000 });
  expect(await need(page)).toEqual({ kind: "none" });
});

test("an older release installed: the upgrade screen updates it, once; the next start shows nothing", async () => {
  const { dir, home } = scratch({ ".local/bin/shoji": fakeShoji("v0.1.0-rc2"), ".local/bin/herdr-core": fakeCore(PIN) });
  let page = await launch(dir, home);
  const screen = page.getByTestId("setup");
  await expect(screen.locator("h2")).toHaveText("Update Shoji on this machine");
  await expect(screen).toContainText(`This app is Shoji ${BUNDLED_BUILD}; this machine has shoji v0.1.0-rc2.`);
  await expect(screen.locator("[data-step=binary]")).toContainText(`will updateshojireplace ~/.local/bin/shoji (shoji v0.1.0-rc2) with shoji ${BUNDLED_BUILD}`);
  await expect(screen.locator("[data-step=hc]")).toContainText("ok");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("setup-notice")).toContainText(`Shoji ${BUNDLED_BUILD} is ready to update this machine (it has v0.1.0-rc2).`);
  // Not now on an upgrade: the local box keeps working with the shoji it has.
  await expect(page.locator('[data-testid=box][data-box="local"]')).toHaveAttribute("data-link", "connected");
  await expect(page.locator('[data-testid=box][data-box="local"]').getByTestId("box-not-set-up")).toBeHidden();
  await page.getByTestId("setup-reopen").click();
  await screen.getByTestId("setup-run").click();
  await expect(screen.getByTestId("setup-done")).toBeVisible({ timeout: 30_000 });
  await expect(screen.locator("[data-step=binary] .verb")).toHaveText("updated");
  expect(buildOf(home)).toBe(BUNDLED_BUILD);
  await screen.getByTestId("setup-done").click();
  await expect(page.getByTestId("setup-notice")).toBeHidden();

  await app!.close();
  page = await launch(dir, home);
  expect(await need(page)).toEqual({ kind: "none" });
  await expect(page.getByTestId("setup")).toBeHidden();
  await expect(page.getByTestId("setup-notice")).toBeHidden();
});

test("a newer release installed: no screen, a hint that the app is older; a checkout build after this release: nothing", async () => {
  const newer = scratch({ ".local/bin/shoji": fakeShoji("v0.2.0") });
  let page = await launch(newer.dir, newer.home);
  const notice = page.getByTestId("setup-notice");
  await expect(notice).toHaveText(`This app (Shoji ${BUNDLED_BUILD}) is older than the shoji installed here (v0.2.0): update the app.×`);
  await expect(page.getByTestId("setup")).toBeHidden();
  await notice.getByTestId("setup-hint-dismiss").click();
  await expect(notice).toBeHidden();
  await app!.close();

  const dev = scratch({ ".local/bin/shoji": fakeShoji("v9.0.0+1-1f3916f-20261226T101500Z") });
  page = await launch(dev.dir, dev.home);
  expect(await need(page)).toEqual({ kind: "none" });
  await expect(page.getByTestId("setup")).toBeHidden();
  await expect(page.getByTestId("setup-notice")).toBeHidden();
});

test("+ box with an ssh box without shoji: the one-liner to run there, with a copy button; another release there is said too", async () => {
  // A checkout build after this release here, so no screen is in the way (and no dry run).
  const { dir, home } = scratch({ ".local/bin/shoji": fakeShoji("v9.0.0+1-1f3916f-20261226T101500Z") });
  const omaHome = join(dir, "oma-hc");
  const omaEnv = scratchHcEnv(process.env, omaHome);
  const ssh = fakeSsh(hcPath(), omaEnv, dir);
  try {
    const page = await launch(dir, home, { ssh: ssh.path });
    await app!.evaluate(({ clipboard }) => {
      const written: string[] = [];
      (globalThis as { written?: string[] }).written = written;
      clipboard.writeText = async (t: string) => void written.push(t);
      clipboard.readText = async () => "";
      if (clipboard.selection) clipboard.selection.writeText = async () => {};
    });
    await page.getByTestId("add-box").click();
    await page.getByTestId("add-box-input").fill("oma");
    await page.getByTestId("add-box-submit").click();
    const oma = page.locator('[data-testid=box][data-box="oma"]');
    const cli = oma.getByTestId("box-cli");
    await expect(cli).toHaveAttribute("data-state", "missing", { timeout: 30_000 });
    await expect(cli).toContainText("oma has no shoji. Run this there to install it:");
    await expect(cli.getByTestId("box-cli-command")).toHaveText(BOX_INSTALL);
    await expect(cli.getByTestId("box-cli-checkout")).toHaveText("scripts/install.sh oma --release");
    await cli.getByTestId("box-cli-command-copy").click();
    await expect(cli.getByTestId("box-cli-command-copy")).toHaveText("Copied");
    expect(await app!.evaluate(() => (globalThis as { written?: string[] }).written)).toEqual([BOX_INSTALL]);

    put(join(omaHome, ".local", "bin", "shoji"), fakeShoji("v0.1.0-rc2"));
    await cli.getByTestId("box-cli-check").click();
    await expect(cli).toHaveAttribute("data-state", "mismatch");
    await expect(cli).toContainText(`oma has shoji v0.1.0-rc2, and this app is ${BUNDLED_BUILD}. Run this there to update it:`);

    put(join(omaHome, ".local", "bin", "shoji"), fakeShoji(BUNDLED_BUILD));
    await cli.getByTestId("box-cli-check").click();
    await expect(oma.getByTestId("box-cli")).toHaveCount(0);
  } finally {
    await app?.close();
    app = undefined;
    ssh.cleanup();
    stopHc(hcPath(), omaEnv);
  }
});

test("a checkout build from before build ids had a tag: older than this release, the update screen opens and replaces it", async () => {
  const old = "1f3916f-20261224T193522Z";
  const { dir, home } = scratch({ ".local/bin/shoji": fakeShoji(old) });
  const page = await launch(dir, home);
  const screen = page.getByTestId("setup");
  await expect(screen).toBeVisible();
  await expect(screen.locator("h2")).toHaveText("Update Shoji on this machine");
  await expect(screen).toContainText(`this machine has shoji ${old}`);
  await screen.getByTestId("setup-run").click();
  await expect(screen.getByTestId("setup-done")).toBeVisible({ timeout: 30_000 });
  expect(buildOf(home)).toBe(BUNDLED_BUILD);
});

test("a checkout build after this release is left alone; Set up again in the settings replaces it anyway", async () => {
  const mine = "v9.0.0+1-1f3916f-20261226T101500Z";
  const { dir, home } = scratch({ ".local/bin/shoji": fakeShoji(mine) });
  const page = await launch(dir, home);
  expect(await need(page)).toEqual({ kind: "none" });
  const screen = page.getByTestId("setup");
  await expect(screen).toBeHidden();

  await page.keyboard.press("ControlOrMeta+Comma");
  const settings = page.getByTestId("settings");
  await expect(settings.getByTestId("settings-builds")).toHaveText(new RegExp(`· shoji CLI ${mine.replace(/[+.]/g, "\\$&")}$`));
  await settings.getByTestId("settings-setup-again").click();
  await expect(settings).toBeHidden();
  await expect(screen).toBeVisible();
  await expect(screen.locator("h2")).toHaveText("Set up Shoji on this machine again");
  await expect(screen.locator("[data-step=binary] .verb")).toHaveText("will update");
  await screen.getByTestId("setup-run").click();
  await expect(screen.getByTestId("setup-done")).toBeVisible({ timeout: 30_000 });
  expect(buildOf(home)).toBe(BUNDLED_BUILD);
  await screen.getByTestId("setup-done").click();
  await expect(screen).toBeHidden();
});
