// Finished tiles in the built client, on a scratch local hc behind a relay the test can cut: the
// strip under a terminal whose program ended, starting it again under the same tile (its buttons
// and keys, also with a second client), a start that fails, and that typing starts nothing.
// Agents are stand-in commands from box.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox } from "../src/runtime/connect";
import type { BoxRuntime } from "../src/runtime/runtime";
import { findHc, relay, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, newShell, prefix, screen as screenOf, spaces, stopHc, tile, typeInto } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let hcPath: string;
let dir: string;
let root: string;
let app: ElectronApplication;
let page: Page;
let second: { app: ElectronApplication; page: Page };
let line: ReturnType<typeof relay>;
let rt: BoxRuntime;
let agent: string;
let shell: string;

/** Says who and which start it is, then ends with the number typed into it. */
const script = 'echo "$WHO-start"; read -r code; echo last-words; exit "$code"';
const entries = [
  { name: "claude", kind: "claude", command: ["sh", "-c", script], env: { WHO: "claude" } },
  { name: "ultra", kind: "claude", command: ["sh", "-c", script], env: { WHO: "ultra" } },
];
function boxJson(agents: unknown[]): void {
  const at = join(dir, "hc", ".config", "shoji");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "box.json"), JSON.stringify({ agents }));
}

test.beforeAll(async () => {
  hcPath = (hc as { path: string }).path;
  dir = shortTempDir("shoji-fin-");
  root = realpathSync(dir);
  mkdirSync(join(root, "proj"));
  boxJson(entries);
  line = relay(hcPath, {}, dir);
  ({ app, page } = await launchApp(dir, line.transport.command, { width: 1700, height: 800 }));
  rt = await connectBox("local", { kind: "local", command: hcPath, env: appHcEnv(dir) });
});

test.afterAll(async () => {
  rt?.close();
  await second?.app.close();
  await app?.close();
  line?.cleanup();
  if (dir) {
    stopHc(hcPath, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const strip = (id: string, p = page) => tile(p, id).getByTestId("finished-strip");
const text = (id: string, p = page) => tile(p, id).getByTestId("finished-text");
const view = async (id: string) => (await spaces(page))[0]!.tiles.find((t) => t.id === id)!;
const content = (id: string, p = page) => screenOf(p, tile(p, id));
const place = async () => {
  const s = (await spaces(page))[0]!;
  return { columns: s.columns, tiles: s.tiles.map((t) => ({ id: t.id, pinned: t.pinned, entry: t.entry, order: t.order })) };
};
/** The tile the keyboard is in, and that it is in its terminal. */
const keyboardIn = () => page.evaluate(() => (document.activeElement?.closest(".term") ? document.activeElement.closest("[data-testid=tile]")!.getAttribute("data-tile-id") : null));
const terminals = () => JSON.parse(execFileSync(hcPath, ["ls", "--json", "--all"], { env: appHcEnv(dir), encoding: "utf8" })) as unknown;

test("after exit 0 the strip names it and offers a new session; the keyboard stays, and typing starts nothing", async () => {
  const s = await createSpace(page, join(root, "proj"), { agent: "claude" });
  await prefix(page, "Shift+A");
  await page.keyboard.press("2"); // ultra: an entry of its own, which starting again must keep
  await expect.poll(async () => (await spaces(page))[0]!.tiles.length).toBe(2);
  agent = (await spaces(page))[0]!.tiles.find((t) => t.id !== s.tiles[0]!.id)!.id;
  await expect.poll(() => content(agent)).toContain("ultra-start");
  await expect(strip(agent)).toBeHidden();
  const { terminal } = await view(agent);

  await typeInto(page, tile(page, agent), "0\n");
  await expect(text(agent)).toHaveText("Agent exited (0)");
  await expect(strip(agent).getByTestId("finished-restart")).toHaveText("New sessionCtrl+B R");
  await expect(strip(agent).getByTestId("finished-close")).toHaveText("CloseCtrl+B x");
  // The last screen is all there, above the strip, with no ending written into it.
  await expect.poll(() => content(agent)).toContain("last-words");
  expect(await content(agent)).not.toContain("[exited");
  expect(await keyboardIn()).toBe(agent);
  // You were typing when it ended.
  await page.keyboard.type("Rr x R\n ");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  // The key for #42 starts nothing yet.
  await prefix(page, "r");
  await expect(page.getByTestId("keys")).toContainText("Ctrl+B R starts a new session here");
  await page.waitForTimeout(300);
  expect((await view(agent)).terminal).toBe(terminal);
  await expect(strip(agent)).toBeVisible();
});

test("Ctrl+B R starts its own entry again in the same tile, on every client; the old screen is gone and it takes typing", async () => {
  second = await launchApp(dir, hcPath, { width: 1700, height: 800 }, "-b");
  await expect(text(agent, second.page)).toHaveText("Agent exited (0)");
  await expect.poll(() => content(agent, second.page)).toContain("last-words");
  await page.evaluate(([box, id]) => window.shoji.spaces.setPinned(box!, id!, true), ["local", agent]);
  await expect.poll(async () => (await view(agent)).pinned).toBe(true);
  const before = await place();
  const old = (await view(agent)).terminal!;

  await prefix(page, "Shift+R");
  for (const p of [page, second.page]) {
    await expect(strip(agent, p)).toBeHidden();
    await expect.poll(() => content(agent, p)).toContain("ultra-start");
    expect(await content(agent, p)).not.toContain("last-words");
  }
  expect((await view(agent)).terminal).not.toBe(old);
  expect(await place()).toEqual(before);
  expect(await rt.get(`local/${old}`)).toBeNull();
  // It is attached: what is typed arrives, here with a crash as its answer.
  expect(await keyboardIn()).toBe(agent);
  await page.keyboard.type("3\n");
  for (const p of [page, second.page]) await expect(text(agent, p)).toHaveText("Agent exited (3)");
});

test("two clients starting it at once leave one new terminal, and both show it", async () => {
  const old = (await view(agent)).terminal!;
  const click = (p: Page) => strip(agent, p).getByTestId("finished-restart").click();
  await Promise.all([click(page), click(second.page)]);
  for (const p of [page, second.page]) {
    await expect(strip(agent, p)).toBeHidden();
    await expect.poll(() => content(agent, p)).toContain("ultra-start");
  }
  const now = (await view(agent)).terminal!;
  expect(now).not.toBe(old);
  // The box has the two tiles' terminals and no other.
  await expect.poll(() => JSON.stringify(terminals()).match(/"address":"[^"]+"/g)?.length).toBe(2);
  expect(await page.evaluate(() => window.shoji.spaces.state("local").then((s) => s.unplaced))).toEqual([]);
  // Typing from the one that lost reaches it too.
  await typeInto(second.page, tile(second.page, agent), "0\n");
  await expect(text(agent)).toHaveText("Agent exited (0)");
});

test("a start that fails keeps the old screen and says why, in the strip", async () => {
  // The note says when the box's file was read again.
  boxJson([entries[0], { ...entries[1], command: ["shoji-no-such-agent"], note: "broken" }]);
  await expect.poll(() => page.evaluate(() => window.shoji.spaces.state("local").then((s) => s.agents?.at(-1)?.note)), { timeout: 15_000 }).toBe("broken");
  await strip(agent).getByTestId("finished-restart").click();
  await expect(strip(agent).getByTestId("finished-error")).toHaveText("Could not start: shoji-no-such-agent isn't found on the box");
  await expect(text(agent)).toHaveText("Agent exited (0)");
  expect(await content(agent)).toContain("last-words");
  await expect(strip(agent).getByTestId("finished-restart")).toBeVisible();
});

test("an entry the box no longer lists offers only Close", async () => {
  boxJson([entries[0]]);
  await expect(text(agent)).toHaveText("Agent exited (0) · unknown agent ultra", { timeout: 15_000 });
  await expect(strip(agent).getByRole("button")).toHaveCount(1);
  await expect(strip(agent).getByTestId("finished-error")).toHaveCount(0); // the last start's
  const { terminal } = await view(agent);
  await prefix(page, "Shift+R");
  await expect(page.getByTestId("keys")).toContainText("unknown agent ultra");
  expect((await view(agent)).terminal).toBe(terminal);
  boxJson(entries);
  await expect(strip(agent).getByTestId("finished-restart")).toBeVisible({ timeout: 15_000 });
});

test("a killed shell offers a new shell (Ctrl+B r), and Ctrl+B x closes a finished tile without asking", async () => {
  await newShell(page);
  await expect.poll(async () => (await spaces(page))[0]!.tiles.filter((t) => t.type === "shell").length).toBe(1);
  shell = (await spaces(page))[0]!.tiles.find((t) => t.type === "shell")!.id;
  const first = await view(shell);
  await rt.kill(first.address!);
  await expect(text(shell)).toHaveText("Shell killed");
  await expect(strip(shell).getByTestId("finished-restart")).toHaveText("New shellCtrl+B r");
  await tile(page, shell).locator(".term").click();
  await prefix(page, "r");
  await expect(strip(shell)).toBeHidden();
  await expect.poll(async () => (await view(shell)).terminal).not.toBe(first.terminal);
  await page.keyboard.type("echo again-$((6*7)); pwd\n");
  await expect.poll(() => content(shell)).toMatch(/^again-42$/m);
  expect(await content(shell)).toContain(join(root, "proj"));

  await tile(page, agent).locator(".term").click();
  await prefix(page, "x");
  await expect(tile(page, agent)).toHaveCount(0);
});

test("no strip while the box is reconnecting; after its core restarted, and with a terminal gone from the box, the tile can be started again", async () => {
  await typeInto(page, tile(page, shell), "exit 7\n");
  await expect(text(shell)).toHaveText("Shell exited (7)");
  line.setDown(true);
  line.kill();
  await expect(tile(page, shell).getByTestId("reconnecting")).toBeVisible();
  await expect(strip(shell)).toBeHidden();
  // The box's core stops meanwhile, ending its terminals, and starts afresh.
  await second.app.close();
  rt.close();
  stopHc(hcPath, appHcEnv(dir));
  await expect(strip(shell)).toBeHidden();
  line.setDown(false);
  const first = (await spaces(page))[0]!.tiles[0]!.id;
  await expect(text(first)).toHaveText("Agent ended (server stop)", { timeout: 20_000 });
  await expect(tile(page, first).getByTestId("reconnecting")).toBeHidden();
  await strip(first).getByTestId("finished-restart").click();
  await expect(strip(first)).toBeHidden();
  await expect.poll(() => content(first)).toContain("claude-start");

  rt = await connectBox("local", { kind: "local", command: hcPath, env: appHcEnv(dir) });
  const { address } = await view(first);
  await rt.kill(address!);
  await rt.remove(address!);
  await expect(text(first)).toHaveText("Agent gone from its box");
  await strip(first).getByTestId("finished-restart").click();
  await expect(strip(first)).toBeHidden();
  await expect.poll(async () => (await view(first)).status.state).toBe("live");
  expect((await view(first)).address).not.toBe(address);
});
