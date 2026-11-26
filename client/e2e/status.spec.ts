// Agent status in the built client: what an agent reports (OSC 7501) shows on its tile, in the
// strip, and per space in the sidebar (most urgent wins), live from hc's events; `done` means a turn
// ended while you weren't looking, and reads idle once you look. The agent is a stand-in that
// reports whatever state the test types into it (from its own line to the box, not the window).
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import type { Attachment, BoxRuntime } from "../src/runtime/runtime";
import type { SpaceView } from "../src/shared/api";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, openNewSpace, minimums, row, SHOWN_TILES, zoomToFit, setMainSize } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

/** Says idle as it starts (like claude's SessionStart), then reports each state typed into it. */
const REPORTER = [
  "sh",
  "-c",
  `stty -echo; printf '\\033]7501;state=idle:app=claude-code\\033\\\\'; echo stand-in-agent-in-$(pwd); while read -r s m; do printf '\\033]7501;state=%s:app=claude-code%s\\033\\\\' "$s" "\${m:+:kind=permission:msg=$(printf %s "$m" | base64)}"; done`,
];

let app: ElectronApplication;
let page: Page;
let dir: string;
let root: string;
let rt: BoxRuntime;
const lines = new Map<string, Attachment>();

test.beforeAll(async () => {
  dir = shortTempDir("shoji-stat-");
  root = realpathSync(dir);
  for (const p of ["alpha", "beta"]) mkdirSync(join(root, p));
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, "", { agents: { claude: REPORTER } }));
  rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
  const m = await minimums(page);
  await zoomToFit(app, page, row(m, 1), Math.ceil(m.height * 1.5));
  await setMainSize(app, page, row(m, 1), Math.ceil(m.height * 1.5));
});

test.afterAll(async () => {
  for (const a of lines.values()) await a.detach().catch(() => {});
  rt?.close();
  await app?.close();
  if (dir) {
    try {
      execFileSync((hc as { path: string }).path, ["server", "stop"], { env: scratchHcEnv(process.env, join(dir, "hc")), stdio: "ignore", timeout: 10_000 });
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

const spaces = (): Promise<SpaceView[]> => page.evaluate(async () => (await window.shoji.spaces.state("local")).spaces);
const spaceOf = async (project: string) => (await spaces()).find((s) => s.project === project)!;
const tile = (id: string) => page.locator(`${SHOWN_TILES}[data-tile-id="${id}"]`);
const onTile = (id: string) => tile(id).getByTestId("agent-status");
const inStrip = (id: string) => page.locator(`[data-testid=strip-tile][data-tile-id="${id}"]`);
const dotOf = (project: string) => page.locator("[data-testid=space]", { hasText: project }).getByTestId("space-status");

/** The agent in this tile reports `state` (with a permission message, for blocked). */
async function report(tileId: string, state: string, message = ""): Promise<void> {
  const t = (await spaces()).flatMap((s) => s.tiles).find((x) => x.id === tileId)!;
  let a = lines.get(tileId);
  if (!a) {
    a = await rt.attach(t.address!, { cols: 120, rows: 30 }, { onData: () => {}, onEnd: () => {} });
    lines.set(tileId, a);
  }
  a.input(`${state}${message ? ` ${message}` : ""}\r`);
}

/**
 * Looking at a tile needs the window to have focus, as in herdr. A CI display may start the window
 * unfocused, so give it focus and check it took.
 */
async function focusWindow(): Promise<void> {
  await app.evaluate(({ app: a, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    if (process.platform === "darwin") a.focus({ steal: true });
    w.show();
    w.focus();
    w.webContents.focus();
  });
  await expect.poll(() => page.evaluate(() => document.hasFocus()), { message: "the window never got the focus" }).toBe(true);
}

async function prefix(key: string): Promise<void> {
  await page.keyboard.press("Control+b");
  await page.keyboard.press(key);
}

async function createSpace(path: string): Promise<SpaceView> {
  await openNewSpace(page);
  await page.getByTestId("space-dir").fill(path);
  await page.getByTestId("space-agent").selectOption("claude");
  const before = (await spaces()).length;
  await page.getByTestId("create-space").click();
  await expect.poll(async () => (await spaces()).length).toBe(before + 1);
  return (await spaces()).at(-1)!;
}

test("an agent's status shows on its tile, in the strip and on its space, and follows it live", async () => {
  const alpha = await createSpace(join(root, "alpha"));
  const agent = alpha.tiles[0]!.id;
  await expect(onTile(agent)).toHaveAttribute("data-status", "idle");
  await expect(inStrip(agent)).toHaveAttribute("data-status", "idle");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "idle");

  await report(agent, "working");
  await expect(onTile(agent)).toHaveAttribute("data-status", "working");
  await expect(onTile(agent)).toHaveText("working");
  await expect(inStrip(agent)).toHaveAttribute("data-status", "working");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "working");

  // A plain shell says nothing, and the space follows its agents.
  await tile(agent).locator(".term").click();
  await prefix("s");
  await expect.poll(async () => (await spaceOf("alpha")).tiles.length).toBe(2);
  const shell = (await spaceOf("alpha")).tiles[1]!.id;
  await expect(tile(shell)).toBeVisible();
  await expect(onTile(shell)).toHaveAttribute("data-status", "");
  await expect(inStrip(shell)).toHaveAttribute("data-status", "");

  await report(agent, "blocked", "approve Bash: rm x");
  await expect(onTile(agent)).toHaveAttribute("data-status", "blocked");
  await expect(onTile(agent)).toHaveAttribute("title", /permission · approve Bash: rm x/);
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "blocked");
  await report(agent, "error");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "error");
  await report(agent, "working");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "working");
});

test("a space shows its most urgent agent: blocked over working; and status keeps coming for a space not shown", async () => {
  const alpha = await spaceOf("alpha");
  const agent = alpha.tiles[0]!.id;
  await tile(agent).locator(".term").click();
  await prefix("a");
  await expect.poll(async () => (await spaceOf("alpha")).tiles.length).toBe(3);
  const second = (await spaceOf("alpha")).tiles.find((t) => t.type === "agent" && t.id !== agent)!.id;
  await expect(inStrip(second)).toHaveAttribute("data-status", "idle");
  await report(second, "blocked", "approve Edit");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "blocked");
  await report(second, "working");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "working");

  // Beta is shown now; alpha's tiles are another space's, and its status still arrives.
  await createSpace(join(root, "beta"));
  await expect(page.locator("[data-testid=space][data-selected=true]")).toContainText("beta");
  await expect(dotOf("beta")).toHaveAttribute("data-status", "idle");
  await report(second, "blocked", "approve Edit");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "blocked");
  await report(second, "working"); // the next test's background
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "working");
});

test("done means it finished while you weren't looking: it shows until you focus the tile, then reads idle", async () => {
  const alpha = await spaceOf("alpha");
  const agent = alpha.tiles[0]!.id;
  const second = alpha.tiles.find((t) => t.type === "agent" && t.id !== agent)!.id; // still working
  // Alpha isn't shown (beta is): its first agent finishes a turn unseen.
  await report(agent, "done");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "done");

  await focusWindow();
  // Showing alpha with another tile focused: still done there.
  await page.locator("[data-testid=space]", { hasText: "alpha" }).click();
  await tile(second).locator(".term").click();
  await expect(onTile(agent)).toHaveAttribute("data-status", "done");
  await expect(inStrip(agent)).toHaveAttribute("data-status", "done");
  // Focusing the tile is looking at it.
  await tile(agent).locator(".term").click();
  await expect(onTile(agent)).toHaveAttribute("data-status", "idle");
  await expect(inStrip(agent)).toHaveAttribute("data-status", "idle");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "working"); // the second agent

  // A turn that ends while you watch the tile was seen: idle, not done.
  await report(agent, "working");
  await expect(onTile(agent)).toHaveAttribute("data-status", "working");
  await report(agent, "done");
  await expect(onTile(agent)).toHaveText("idle");
  await report(second, "idle"); // ...and the second ends unwatched: done
  await expect(onTile(second)).toHaveAttribute("data-status", "done");
  await expect(dotOf("alpha")).toHaveAttribute("data-status", "done");
});
