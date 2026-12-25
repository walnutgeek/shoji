// One window, two boxes (ticket 18): `local` (a scratch hc) and `oma`, a second scratch hc reached
// through a fake ssh. Each box keeps its own line, doc, layout file and gateway port; the same
// project on both is two spaces. A box that drops greys only its own spaces. Space keys count
// the spaces you can see. "+ box" and × are remembered per client; SHOJI_BOX overrides them.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { scratchHcEnv } from "../src/runtime/connect";
import type { SpaceView } from "../src/shared/api";
import { fakeSsh, findHc, shortTempDir } from "../test/hc";
import { GAP_PX } from "../src/layout/limits";
import { newShell, launchApp, minimums, openNewSpace, row, screen as screenOf, setMainSize, SHOWN_TILES, typeInto, zoomToFit, createSpace, prefix, stopHc, appHcEnv, views, spaces } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

/** Reports blocked in a space on oma, working elsewhere, then says where it runs. */
const AGENT = [
  "sh",
  "-c",
  `s=working; case "$PWD" in */oma/*) s=blocked ;; esac; printf '\\033]7501;state=%s:app=claude-code\\033\\\\' "$s"; echo stand-in-agent-in-$(pwd); exec sleep 600`,
];

let app: ElectronApplication | undefined;
let page: Page;
let dir: string;
let root: string;
let omaEnv: NodeJS.ProcessEnv;
let ssh: ReturnType<typeof fakeSsh>;
const hcPath = () => (hc as { path: string }).path;

/** Both boxes, `local` first; another client (`client`) gets its own Electron profile and config dir. */
function launch(client = "", opts: { boxes?: string; viewer?: boolean; noWait?: boolean } = {}) {
  return launchApp(dir, hcPath(), { width: 1600, height: 900 }, client, {
    ssh: ssh.path,
    agents: { claude: AGENT },
    viewer: opts.viewer,
    noWait: opts.noWait,
    env: { SHOJI_BOX: opts.boxes ?? "local,oma" },
  });
}

test.beforeAll(async () => {
  dir = shortTempDir("shoji-box-");
  root = realpathSync(dir);
  for (const p of ["local/proj", "oma/proj", "oma/other"]) mkdirSync(join(root, p), { recursive: true });
  omaEnv = scratchHcEnv(process.env, join(dir, "oma-hc"));
  ssh = fakeSsh(hcPath(), omaEnv, dir);
  ({ app, page } = await launch("", { viewer: true }));
  const m = await minimums(page);
  // Room for the agent and a shell, or the agent and its viewer, whichever is wider.
  const width = Math.max(row(m, 1), Math.ceil(m.agent + GAP_PX + m.viewer));
  await zoomToFit(app, page, width, Math.ceil(m.height * 1.5));
  await setMainSize(app, page, width, Math.ceil(m.height * 1.5));
});

test.afterAll(async () => {
  await app?.close();
  ssh?.cleanup();
  stopHc(hcPath(), appHcEnv(dir), omaEnv);
  rmSync(dir, { recursive: true, force: true });
});

const boxEl = (box: string, p: Page = page) => p.locator(`[data-testid=box][data-box="${box}"]`);
const entry = (box: string, project: string, p: Page = page) => boxEl(box, p).locator("[data-testid=space]", { hasText: project });
const stateOf = (box: string, p: Page = page): Promise<SpaceView[]> => spaces(p, box);

test("two boxes connect at once, each under its header; the same project on both is two spaces with their own tiles, layout and viewer", async () => {
  await expect(page.getByTestId("box")).toHaveCount(2);
  await expect(page.getByTestId("box-name")).toHaveText(["local", "oma"]);
  for (const b of ["local", "oma"]) await expect(boxEl(b).getByTestId("box-link")).toHaveAttribute("data-link", "connected");

  // The form starts at ~/ on a box with no spaces; one form at a time, under the box that opened it.
  await openNewSpace(page, "local");
  await expect(page.getByTestId("space-dir")).toHaveValue("~/");
  await expect(page.getByTestId("space-dir-label")).toHaveText("Directory on local");
  await openNewSpace(page, "oma");
  await expect(page.getByTestId("new-space")).toHaveCount(1);
  await expect(boxEl("oma").getByTestId("new-space")).toBeVisible();
  await expect(boxEl("local").getByTestId("new-space")).toHaveCount(0);
  // Completion runs on oma.
  await page.getByTestId("space-dir").fill(`${root}/oma/o`);
  await expect.poll(() => page.locator("#space-dir-options option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual([`${root}/oma/other/`]);
  await page.getByTestId("cancel-space").click();
  await expect(page.getByTestId("new-space")).toBeHidden();

  const l = await createSpace(page, join(root, "local", "proj"), { box: "local" });
  await expect(page).toHaveTitle(`${join(root, "local", "proj")} · local — Shoji`);
  const o = await createSpace(page, join(root, "oma", "proj"), { box: "oma" });
  await expect(page).toHaveTitle(`${join(root, "oma", "proj")} · oma — Shoji`);
  expect(l.project).toBe("proj");
  expect(o.project).toBe("proj");
  await expect(entry("local", "proj")).toHaveCount(1);
  await expect(entry("oma", "proj")).toHaveCount(1);
  await expect(entry("oma", "proj")).toHaveAttribute("data-selected", "true");
  // Each box's doc has only its own space.
  expect((await stateOf("local")).map((s) => s.dir)).toEqual([join(root, "local", "proj")]);
  expect((await stateOf("oma")).map((s) => s.dir)).toEqual([join(root, "oma", "proj")]);

  // The shown space's tiles are all oma's: its agent runs on oma.
  const agent = page.locator(`${SHOWN_TILES}[data-type=agent]`);
  await expect(agent).toHaveAttribute("data-box", "oma");
  await expect.poll(() => screenOf(page, agent)).toContain(`stand-in-agent-in-${root}/oma/proj`);
  await entry("local", "proj").click();
  await expect(page).toHaveTitle(`${join(root, "local", "proj")} · local — Shoji`);
  await expect(page.locator(`${SHOWN_TILES}[data-type=agent]`)).toHaveAttribute("data-box", "local");
  await expect.poll(() => screenOf(page, page.locator(`${SHOWN_TILES}[data-type=agent]`))).toContain(`stand-in-agent-in-${root}/local/proj`);

  // Each box's viewer tile loads through that box's own gateway port.
  const ports = await page.evaluate(async () => [(await window.shoji.box.link("local")).gatewayPort, (await window.shoji.box.link("oma")).gatewayPort]);
  expect(ports[0]).not.toBe(ports[1]);
  const viewerOf = (s: SpaceView) => s.tiles.find((t) => t.type === "viewer")!.id;
  const lv = viewerOf((await stateOf("local"))[0]!);
  const ov = viewerOf((await stateOf("oma"))[0]!);
  await expect.poll(async () => (await views(app!))[lv]?.url).toContain(`127.0.0.1:${ports[0]}/?project=proj`);
  await entry("oma", "proj").click();
  await expect.poll(async () => (await views(app!))[ov]?.url).toContain(`127.0.0.1:${ports[1]}/?project=proj`);

  // Each box's layout goes to its own file.
  const saved = (box: string) => {
    const f = join(dir, "config", `${box}.json`);
    return existsSync(f) ? Object.keys(JSON.parse(readFileSync(f, "utf8")).spaces) : [];
  };
  await expect.poll(() => saved("local")).toEqual([l.id]);
  await expect.poll(() => saved("oma")).toEqual([o.id]);

  // The next new space on oma starts beside the last one made there.
  await openNewSpace(page, "oma");
  await expect(page.getByTestId("space-dir")).toHaveValue(`${root}/oma/`);
  await page.getByTestId("space-dir").press("Escape");
  await expect(page.getByTestId("new-space")).toBeHidden();
});

test("a header shows its box's most urgent status, collapsed too; space keys skip a collapsed box", async () => {
  await expect(boxEl("oma").getByTestId("box-status")).toHaveAttribute("data-status", "blocked");
  await expect(boxEl("local").getByTestId("box-status")).toHaveAttribute("data-status", "working");
  await expect(boxEl("local").locator(".num")).toHaveText(["1"]);
  await expect(boxEl("oma").locator(".num")).toHaveText(["2"]);
  await page.locator(`${SHOWN_TILES}[data-type=agent]`).click();
  await prefix(page, "1");
  await expect(page).toHaveTitle(`${join(root, "local", "proj")} · local — Shoji`);

  await boxEl("oma").getByTestId("box-collapse").click();
  await expect(boxEl("oma").getByTestId("box-count")).toHaveText("1 space");
  await page.screenshot({ path: test.info().outputPath("oma-collapsed.png") });
  await expect(boxEl("oma").getByTestId("space")).toBeHidden();
  await expect(boxEl("oma").getByTestId("new-space-open")).toBeHidden();
  await expect(boxEl("oma").getByTestId("box-status")).toHaveAttribute("data-status", "blocked");
  await page.locator(`${SHOWN_TILES}[data-type=agent]`).click();
  await prefix(page, "2");
  await prefix(page, "n");
  await expect(page).toHaveTitle(`${join(root, "local", "proj")} · local — Shoji`);
  // Collapse is remembered per client.
  await expect.poll(() => JSON.parse(readFileSync(join(dir, "config", ".boxes.json"), "utf8")).collapsed).toEqual(["oma"]);

  await boxEl("oma").getByTestId("box-collapse").click();
  await expect(boxEl("oma").getByTestId("space")).toBeVisible();
  await page.locator(`${SHOWN_TILES}[data-type=agent]`).click();
  await prefix(page, "2");
  await expect(page).toHaveTitle(`${join(root, "oma", "proj")} · oma — Shoji`);
});

test("dropping one box greys only its spaces and the other keeps working; reconnecting restores it", async () => {
  await entry("local", "proj").click();
  await newShell(page);
  const shell = page.locator(`${SHOWN_TILES}[data-type=shell]`);
  await expect(shell).toHaveCount(1);

  ssh.setDown(true);
  ssh.kill();
  await expect(boxEl("oma").getByTestId("box-reconnecting-note")).toBeVisible({ timeout: 15_000 });
  await expect(boxEl("oma").getByTestId("box-link")).toHaveAttribute("data-link", "reconnecting");
  await expect(entry("oma", "proj")).toHaveAttribute("data-offline", "true");
  await expect(entry("oma", "proj").getByTestId("space-name")).toHaveText("proj");
  await expect(entry("local", "proj")).toHaveAttribute("data-offline", "false");
  await page.screenshot({ path: test.info().outputPath("oma-down.png") });
  // The banner is for the shown space's box only: local is fine.
  await expect(page.getByTestId("box-reconnecting")).toBeHidden();
  await typeInto(page, shell, "PS1='$ '; echo local-$((6*7))\n");
  await expect.poll(() => screenOf(page, shell)).toMatch(/^local-42$/m);

  // Opening oma's space shows it reconnecting.
  await entry("oma", "proj").click();
  await expect(page.getByTestId("box-reconnecting")).toContainText("Reconnecting to oma…");
  await expect(page.locator(`${SHOWN_TILES}[data-type=agent]`).getByTestId("reconnecting")).toBeVisible();

  ssh.setDown(false);
  await expect(boxEl("oma").getByTestId("box-link")).toHaveAttribute("data-link", "connected", { timeout: 20_000 });
  await expect(entry("oma", "proj")).toHaveAttribute("data-offline", "false");
  await expect(page.getByTestId("box-reconnecting")).toBeHidden();
  await expect(page.locator(`${SHOWN_TILES}[data-type=agent]`).getByTestId("reconnecting")).toBeHidden({ timeout: 15_000 });
});

test("+ box and × are remembered per client; SHOJI_BOX overrides the list and leaves it as it was", async () => {
  // A second client with nothing remembered and no SHOJI_BOX starts with local alone.
  const second = await launch("2", { boxes: "" });
  const p = second.page;
  try {
    await expect(p.getByTestId("box-name")).toHaveText(["local"]);
    await p.getByTestId("add-box").click();
    await p.getByTestId("add-box-input").fill("-oProxyCommand=x");
    await p.getByTestId("add-box-input").press("Enter");
    await expect(p.getByTestId("add-box-error")).toContainText("can't start with -");
    await p.getByTestId("add-box-input").fill("oma");
    await p.getByTestId("add-box-input").press("Enter");
    await expect(p.getByTestId("box-name")).toHaveText(["local", "oma"]);
    await expect(boxEl("oma", p).getByTestId("box-link")).toHaveAttribute("data-link", "connected", { timeout: 15_000 });
    // Its spaces come from oma's own doc: the same as the first client sees.
    await expect(entry("oma", "proj", p)).toHaveCount(1);
    const prefsFile = join(dir, "config2", ".boxes.json");
    expect(JSON.parse(readFileSync(prefsFile, "utf8")).boxes).toEqual(["local", "oma"]);

    await second.app.close();
    const again = await launch("2", { boxes: "" });
    await expect(again.page.getByTestId("box-name")).toHaveText(["local", "oma"]);
    // × forgets the box here only: nothing on oma changes.
    await boxEl("oma", again.page).getByTestId("box-header").hover();
    await boxEl("oma", again.page).getByTestId("box-forget").click();
    await expect(again.page.getByTestId("box-name")).toHaveText(["local"]);
    expect(JSON.parse(readFileSync(prefsFile, "utf8")).boxes).toEqual(["local"]);
    expect(await stateOf("oma")).toHaveLength(1);
    await again.app.close();

    // SHOJI_BOX wins over what is remembered, and doesn't overwrite it.
    const forced = await launch("2", { boxes: "oma" });
    await expect(forced.page.getByTestId("box-name")).toHaveText(["oma"]);
    await forced.app.close();
    expect(JSON.parse(readFileSync(prefsFile, "utf8")).boxes).toEqual(["local"]);
  } finally {
    await second.app.close().catch(() => {});
  }
});

test("a box that's down at startup lists its spaces greyed, by their last known names; opening one shows it reconnecting", async () => {
  // The title names the space as the sidebar does: renamed, its name.
  const o = (await stateOf("oma"))[0]!;
  await page.evaluate(([id]) => window.shoji.spaces.rename("oma", id!, "Server"), [o.id]);
  await entry("oma", "Server").click();
  await expect(page).toHaveTitle(`Server · ${join(root, "oma", "proj")} · oma — Shoji`);
  // What a sidebar row needs is remembered per client, for a later run.
  await expect.poll(() => JSON.parse(readFileSync(join(dir, "config", ".boxes.json"), "utf8")).known?.oma).toEqual([{ id: o.id, dir: o.dir, project: "proj", agent: "claude", name: "Server" }]);

  await app!.close();
  ssh.setDown(true);
  ({ app, page } = await launch("", { noWait: true }));
  await expect(boxEl("local").getByTestId("box-link")).toHaveAttribute("data-link", "connected");
  await expect(boxEl("oma").getByTestId("box-reconnecting-note")).toBeVisible({ timeout: 15_000 });
  await expect(entry("oma", "Server")).toHaveAttribute("data-offline", "true");
  await expect(entry("oma", "Server").getByTestId("space-name")).toHaveText("Server");
  await expect(entry("local", "proj")).toHaveAttribute("data-offline", "false");
  // No stale status while it's down.
  await expect(boxEl("oma").getByTestId("box-status")).toBeHidden();
  // Retried: soon after a relaunch that didn't wait (noWait), headless Chromium sometimes refuses to
  // capture ("Unable to capture screenshot") until the resized window has drawn a frame. It failed
  // this test in 5 CI runs (2026-12-17 to 12-25); the picture is for review, not an assertion.
  await expect(async () => {
    await page.screenshot({ path: test.info().outputPath("oma-down-at-startup.png") });
  }).toPass({ timeout: 10_000 });

  await entry("oma", "Server").click();
  await expect(page).toHaveTitle(`Server · ${join(root, "oma", "proj")} · oma — Shoji`);
  await expect(page.getByTestId("space-reconnecting")).toContainText("Reconnecting to oma…");
  await expect(page.getByTestId("box-reconnecting")).toContainText("Reconnecting to oma…");

  ssh.setDown(false);
  await expect(boxEl("oma").getByTestId("box-link")).toHaveAttribute("data-link", "connected", { timeout: 20_000 });
  await expect(entry("oma", "Server")).toHaveAttribute("data-offline", "false");
  await expect(page.getByTestId("space-reconnecting")).toBeHidden();
  await expect(page.locator(`${SHOWN_TILES}[data-type=agent]`)).toHaveAttribute("data-box", "oma");
  await expect(boxEl("oma").getByTestId("box-status")).toHaveAttribute("data-status", "blocked");
});
