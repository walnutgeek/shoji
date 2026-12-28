// Resuming a finished agent tile's own session in the built client, on a scratch local hc. The
// agents are stand-ins that keep sessions as claude and pi do, and report them through the real
// claude hook and the real pi extension.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, prefix, screen as screenOf, spaces, stopHc, tile, typeInto } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let hcPath: string;
let dir: string;
let app: ElectronApplication;
let page: Page;
/** Tile ids: two claude tiles of one project, a pi, and an agent of kind other. */
let one: string;
let two: string;
let pi: string;
let aider: string;

const SRC = join(import.meta.dirname, "..", "..", "src");
/**
 * argv: kind, then the agent's own arguments. It says which session it is in, takes `new` for
 * another one (/clear, /new) and `bye` to end; claude also starts a nested claude with `nest`.
 */
const STAND_IN = `
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const [kind, ...args] = process.argv.slice(2);
const at = args.findIndex((a) => a === "--resume" || a === "--session");
let n = 0;
let id = at >= 0 && args[at + 1] ? args[at + 1] : kind + "-" + process.pid + "-" + ++n;
// As claude runs its hooks and its tools: through a shell, in a session of its own, on pipes.
const run = (script, input) => new Promise((done) => {
  const p = spawn("/bin/sh", ["-c", script], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  p.on("exit", done);
  p.stdin.end(input);
});
const handlers = {};
if (kind === "pi") (await import(${JSON.stringify(pathToFileURL(join(SRC, "pi", "shoji-status.ts")).href)})).default({ on: (e, h) => (handlers[e] ??= []).push(h) });
const report = async () => {
  if (kind === "claude") await run(${JSON.stringify(`'${join(SRC, "hooks", "claude-status.sh")}'`)}, JSON.stringify({ session_id: id, hook_event_name: "SessionStart", source: "startup" }));
  for (const h of handlers.session_start ?? []) await h({}, { mode: "tui", sessionManager: { getSessionId: () => id, getSessionFile: () => "/s.jsonl" } });
  if (kind === "pi") await new Promise((r) => setTimeout(r, 400));
};
if (at >= 0 && !args[at + 1]) console.log("pick a session:");
else { await report(); console.log("args [" + args.join(" ") + "] in " + id); }
for await (const line of createInterface({ input: process.stdin })) {
  if (line === "bye") process.exit(0);
  if (line === "new") { id = kind + "-" + process.pid + "-" + ++n; await report(); console.log("now in " + id); }
  if (line === "nest") { await run("'" + process.execPath + "' '" + process.argv[1] + "' claude; true", ""); console.log("nested done"); }
}
`;

test.beforeAll(async () => {
  hcPath = (hc as { path: string }).path;
  dir = shortTempDir("shoji-res-");
  const root = realpathSync(dir);
  mkdirSync(join(root, "proj"));
  const agent = join(root, "agent.mjs");
  writeFileSync(agent, STAND_IN);
  const at = join(dir, "hc", ".config", "shoji");
  mkdirSync(at, { recursive: true });
  const env = { SHOJI_HC: hcPath };
  const agents = [
    // A wrapper that passes its arguments on, as docs/client.md says it must.
    { name: "claude", kind: "claude", command: ["sh", "-c", `'${process.execPath}' '${agent}' claude "$@"`, "claude"], env },
    { name: "pi", kind: "pi", command: [process.execPath, agent, "pi"], env },
    { name: "aider", kind: "other", command: [process.execPath, agent, "other"], env },
  ];
  writeFileSync(join(at, "box.json"), JSON.stringify({ agents }));
  ({ app, page } = await launchApp(dir, hcPath, { width: 1900, height: 900 }));
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc(hcPath, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const strip = (id: string) => tile(page, id).getByTestId("finished-strip");
const content = (id: string) => screenOf(page, tile(page, id));
const view = async (id: string) => (await spaces(page))[0]!.tiles.find((t) => t.id === id)!;
/** The session the tile's agent last said it is in. */
const session = async (id: string) => [...(await content(id)).matchAll(/ in (\S+)$/gm)].at(-1)?.[1];
async function addAgent(key: string): Promise<string> {
  const before = (await spaces(page))[0]!.tiles.map((t) => t.id);
  await prefix(page, "Shift+A");
  await page.keyboard.press(key);
  await expect.poll(async () => (await spaces(page))[0]!.tiles.length).toBe(before.length + 1);
  const id = (await spaces(page))[0]!.tiles.find((t) => !before.includes(t.id))!.id;
  await expect.poll(() => session(id)).toBeTruthy();
  return id;
}
/** Starts the finished tile again, and waits until it is on its new terminal (whose screen may read as the old one's). */
async function again(id: string, act: () => Promise<void>): Promise<void> {
  const { terminal } = await view(id);
  await act();
  await expect.poll(async () => (await view(id)).terminal).not.toBe(terminal);
  await expect(strip(id)).toBeHidden();
}
async function end(id: string): Promise<void> {
  await typeInto(page, tile(page, id), "bye\n");
  await expect(tile(page, id).getByTestId("finished-text")).toHaveText("Agent exited (0)");
}

test("two claude tiles of one project each resume their own session: by the button, and by Ctrl+B r", async () => {
  one = (await createSpace(page, join(realpathSync(dir), "proj"), { agent: "claude" })).tiles[0]!.id;
  await expect.poll(() => session(one)).toBeTruthy();
  two = await addAgent("1");
  const [first, second] = [(await session(one))!, (await session(two))!];
  expect(first).not.toBe(second);
  await end(one);
  await end(two);
  await expect(strip(one).getByRole("button")).toHaveText(["Resume sessionCtrl+B r", "New sessionCtrl+B R", "CloseCtrl+B x"]);

  await again(one, () => strip(one).getByTestId("finished-resume").click());
  await expect.poll(() => content(one)).toContain(`args [--resume ${first}] in ${first}`);
  await tile(page, two).locator(".term").click();
  await again(two, () => prefix(page, "r"));
  await expect.poll(() => content(two)).toContain(`args [--resume ${second}] in ${second}`);
});

test("after /clear the newer session is resumed, whatever nested claude ran; New session starts afresh", async () => {
  const before = await session(one);
  await typeInto(page, tile(page, one), "new\n");
  await expect.poll(() => session(one)).not.toBe(before);
  const newer = (await session(one))!;
  await page.keyboard.type("nest\n");
  await expect.poll(() => content(one)).toContain("nested done");
  await end(one);
  await again(one, () => prefix(page, "r"));
  await expect.poll(() => content(one)).toContain(`args [--resume ${newer}] in ${newer}`);
  // Ended before anything was asked of it: still that session.
  await end(one);
  await again(one, () => prefix(page, "r"));
  await expect.poll(() => content(one)).toContain(`args [--resume ${newer}] in ${newer}`);
  await end(one);
  await again(one, () => prefix(page, "Shift+R"));
  await expect.poll(() => content(one)).toContain("args [] in ");
  expect(await session(one)).not.toBe(newer);
});

test("the same for pi, after /new", async () => {
  pi = await addAgent("2");
  const first = await session(pi);
  await typeInto(page, tile(page, pi), "new\n");
  await expect.poll(() => session(pi)).not.toBe(first);
  const newer = (await session(pi))!;
  await end(pi);
  await again(pi, () => strip(pi).getByTestId("finished-resume").click());
  await expect.poll(() => content(pi)).toContain(`args [--session ${newer}] in ${newer}`);
});

test("without an id the agent's own list of sessions opens", async () => {
  await end(two);
  const { terminal } = await view(two);
  execFileSync(hcPath, ["label", terminal!, "shoji-session="], { env: appHcEnv(dir) });
  await again(two, () => strip(two).getByTestId("finished-resume").click());
  await expect.poll(() => content(two)).toContain("pick a session:");
});

test("an agent of kind other has no Resume, and Ctrl+B r only hints", async () => {
  aider = await addAgent("3");
  await end(aider);
  await expect(strip(aider).getByRole("button")).toHaveText(["New sessionCtrl+B R", "CloseCtrl+B x"]);
  const { terminal } = await view(aider);
  await prefix(page, "r");
  await expect(page.getByTestId("keys")).toContainText("Ctrl+B R starts a new session here");
  expect((await view(aider)).terminal).toBe(terminal);
});
