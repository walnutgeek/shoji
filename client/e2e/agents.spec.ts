// Agent-started tiles and the unplaced list in the built client. The space's agent is a stand-in
// that runs each line the test types into it (from the test's own line to the box, so the window's
// focus is left alone) as a shell command, the way an agent's tool runs `hc run`. Its tile is a new
// column right of the agent's: shown if it fits, else auto-folded with a badge, folding nothing;
// focus stays.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import type { BoxRuntime, TerminalLink } from "../src/runtime/runtime";
import type { SpaceView } from "../src/shared/api";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, minimums, row, screen as screenOf, setMainSize, zoomToFit, createSpace, stopHc, appHcEnv, spaces, tile, spineOf, spineName } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

const RUNNER = ["sh", "-c", "stty -echo; echo stand-in-agent-in-$(pwd); while read -r cmd; do eval \"$cmd\"; done"];

let app: ElectronApplication;
let page: Page;
let dir: string;
let root: string;
let rt: BoxRuntime;
let hcPath: string;
const lines = new Map<string, TerminalLink>();

test.beforeAll(async () => {
  hcPath = (hc as { path: string }).path;
  dir = shortTempDir("shoji-agt-");
  root = realpathSync(dir);
  for (const p of ["alpha", "beta"]) mkdirSync(join(root, p));
  ({ app, page } = await launchApp(dir, hcPath, { width: 1600, height: 900 }, "", { agents: { claude: RUNNER } }));
  rt = await connectBox("local", { kind: "local", command: hcPath, env: scratchHcEnv(process.env, join(dir, "hc")) });
  // Room for the agent and two shells side by side, and one tile high: a third tile doesn't fit.
  const m = await minimums(page);
  await zoomToFit(app, page, row(m, 2), Math.ceil(m.height * 1.5));
  await setMainSize(app, page, row(m, 2), Math.ceil(m.height * 1.5));
});

test.afterAll(async () => {
  for (const a of lines.values()) await a.detach().catch(() => {});
  rt?.close();
  await app?.close();
  if (dir) {
    stopHc(hcPath, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const spaceOf = async (project: string) => (await spaces(page)).find((s) => s.project === project)!;
const layout = () => page.evaluate(() => window.shojiLayout());
const entry = (project: string) => page.locator("[data-testid=space]", { hasText: project });
/** The tile the keyboard is in. */
const keyboardIn = () => page.evaluate(() => document.activeElement?.closest("[data-testid=tile]")?.getAttribute("data-tile-id") ?? null);

/** The agent in this tile runs `cmd` as its tool would. */
async function agentRuns(tileId: string, cmd: string): Promise<void> {
  const t = (await spaces(page)).flatMap((s) => s.tiles).find((x) => x.id === tileId)!;
  let a = lines.get(tileId);
  if (!a) {
    a = await rt.attach(t.address!, { cols: 120, rows: 30 }, { onData: () => {}, onEnd: () => {} });
    lines.set(tileId, a);
  }
  a.input(`${cmd}\r`);
}

/** A new space, once its agent tile is shown. */
async function newSpace(path: string): Promise<SpaceView> {
  const s = await createSpace(page, path);
  await expect(tile(page, s.tiles[0]!.id)).toBeVisible();
  return s;
}

let agent: string;
let shell: string;
let child: string;

test("an `hc run` from the agent tile opens a column right of it, shown since it fits; focus stays on your shell", async () => {
  const alpha = await newSpace(join(root, "alpha"));
  agent = alpha.tiles[0]!.id;
  await page.getByTestId("add-shell").click();
  await expect.poll(async () => (await spaceOf("alpha")).tiles.length).toBe(2);
  shell = (await spaceOf("alpha")).tiles[1]!.id;
  await expect.poll(layout).toMatchObject({ shown: [[agent], [shell]], focus: shell });
  await expect.poll(keyboardIn).toBe(shell);

  await agentRuns(agent, `'${hcPath}' run --bg -- sh -c 'echo dev-server-up; exec sleep 600'`);
  await expect.poll(async () => (await spaceOf("alpha")).tiles.length).toBe(3);
  child = (await spaceOf("alpha")).tiles[1]!.id;
  expect((await spaceOf("alpha")).tiles[1]).toMatchObject({ parent: agent, type: "shell", pinned: false });
  // In the row and on screen right after its agent; nothing folded, focus and keyboard untouched.
  await expect.poll(layout).toMatchObject({ row: [[agent], [child], [shell]], shown: [[agent], [child], [shell]], folded: [], autoFolded: [], badged: [], focus: shell });
  await expect(tile(page, child)).toBeVisible();
  await expect.poll(() => screenOf(page, tile(page, child))).toContain("dev-server-up");
  await expect(tile(page, child).locator("header")).toContainText("from ");
  expect(await keyboardIn()).toBe(shell);
  // Never used by you: agent activity is never use.
  expect((await layout()).used[child]).toBeUndefined();
});

test("one that doesn't fit lands auto-folded with a badge: no other column folds, focus doesn't move", async () => {
  // Exactly three columns' room, now that the terminals give the real cell (before, it was estimated).
  const m = await minimums(page);
  await setMainSize(app, page, row(m, 2), Math.ceil(m.height * 1.5));
  const before = await layout();
  await agentRuns(agent, `'${hcPath}' run --bg -- sleep 601`);
  await expect.poll(async () => (await spaceOf("alpha")).tiles.length).toBe(4);
  const second = (await spaceOf("alpha")).tiles.find((t) => ![agent, shell, child].includes(t.id))!.id;
  // Right of its agent's column and the sibling before it; even its spine doesn't fit, so the shown columns are squeezed.
  await expect.poll(layout).toMatchObject({ row: [[agent], [child], [second], [shell]], shown: before.shown, autoFolded: [second], folded: [], badged: [second], focus: shell });
  await expect(spineOf(page, second)).toHaveAttribute("data-state", "auto-folded");
  await expect(spineName(page, second)).toHaveAttribute("data-badged", "true");
  await expect(spineName(page, second)).toHaveAttribute("data-parent", agent);
  await expect(spineName(page, second)).toContainText("↳");
  await expect(tile(page, second)).toBeHidden();
  await expect(page.getByTestId("main")).toHaveAttribute("data-overflow", "true");
  // The shown space's own sidebar entry carries the badge too.
  await expect(entry("alpha").getByTestId("space-badge")).toHaveAttribute("data-badged", "true");
  expect(await keyboardIn()).toBe(shell);
});

test("a terminal with no parent in any space shows in the unplaced list; + adds it to the shown space, as your tile", async () => {
  await expect(page.getByTestId("unplaced")).toBeHidden();
  const outside = await rt.run({ argv: ["sleep", "602"] });
  const terminal = outside.address.split("/")[1]!;
  const item = page.locator(`[data-testid=unplaced-terminal][data-terminal="${terminal}"]`);
  await expect(item).toBeVisible({ timeout: 10_000 });
  await expect(item).toContainText("sleep 602");
  expect(((await rt.getDoc("shoji")).value as { unplaced: string[] }).unplaced).toEqual([terminal]);
  // Before it is added, nothing in the space changed.
  expect((await spaceOf("alpha")).tiles).toHaveLength(4);

  await item.getByTestId("place-terminal").click();
  await expect.poll(async () => (await spaceOf("alpha")).tiles.length).toBe(5);
  const placed = (await spaceOf("alpha")).tiles.find((t) => t.terminal === terminal)!;
  // Yours: a column right of the focused shell, focused; the farthest unpinned columns auto-folded to make room.
  await expect.poll(layout).toMatchObject({ focus: placed.id });
  const l = await layout();
  expect(l.row.at(-1)).toEqual([placed.id]);
  expect(l.shown.flat()).toContain(placed.id);
  expect(l.autoFolded).toContain(child);
  await expect(tile(page, placed.id)).toBeVisible();
  await expect(page.getByTestId("unplaced")).toBeHidden();
  await expect(item).toHaveCount(0);
  expect(((await rt.getDoc("shoji")).value as { unplaced: string[] }).unplaced).toEqual([]);
});

test("an agent's tile in a space you aren't looking at badges that space; it lands next to its agent when you come back", async () => {
  // Clear alpha's earlier badge first (unfolding the badged tile), so the next badge is the new tile's.
  const badged = (await layout()).badged[0]!;
  await spineName(page, badged).click();
  await expect.poll(async () => (await layout()).badged).toEqual([]);
  const before = await layout();
  await newSpace(join(root, "beta"));
  await expect(entry("beta")).toHaveAttribute("data-selected", "true");
  const flag = entry("alpha").getByTestId("space-badge");
  await expect(flag).toHaveAttribute("data-badged", "false");

  const had = (await spaceOf("alpha")).tiles.map((t) => t.id);
  await agentRuns(agent, `'${hcPath}' run --bg -- sleep 603`);
  await expect.poll(async () => (await spaceOf("alpha")).tiles.length).toBe(had.length + 1);
  await expect(flag).toHaveAttribute("data-badged", "true");
  const third = (await spaceOf("alpha")).tiles.find((t) => !had.includes(t.id))!;
  expect(third.parent).toBe(agent);
  await entry("alpha").click();
  // Alpha's main area is full: it lands auto-folded with a badge, nothing else folds, focus stays.
  await expect.poll(async () => (await layout()).badged).toEqual([third.id]);
  const l = await layout();
  expect(l.shown).toEqual(before.shown);
  expect(l.autoFolded).toEqual([...before.autoFolded, third.id]);
  expect(l.focus).toBe(before.focus);
  await expect(flag).toHaveAttribute("data-badged", "true");
});
