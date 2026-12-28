// Back, forward and refresh in a box server tab (#53). Each box server tab has its own list of the
// pages it went to, kept by Electron main; the keys (Alt+←/→, Ctrl+R and F5 on Linux; Cmd+[/]/R on
// macOS) and the strip's ← → ↻ walk it, and never another tab's. The box servers are `Bun.serve`s
// started here, with linked pages, counting the requests for each. The gateway runs in a loop that
// reads its build id from a file, so a test can bring back "another build" and see the viewer page
// reload itself, as after a reinstall.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { freeLocalPort } from "../src/runtime/connect";
import { FLOOR, GAP_PX, VIEWER_CHROME } from "../src/layout/limits";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, bunPath, createSpace, launchApp, minimums, newShell, setMainSize, SHOWN_TILES, stopHc, typeInto, zoomToFit } from "./app";

const hc = findHc();
const CLI = join(import.meta.dirname, "..", "..", "src", "cli.ts");
const bun = bunPath();

test.skip("missing" in hc || !bun, "missing" in hc ? hc.missing : "no bun to run the gateway and the box servers with");
test.describe.configure({ mode: "serial" });

const MAC = process.platform === "darwin";
const MODIFIER = MAC ? "Meta" : "Control";
const VIEWER_MIN = FLOOR.viewer + VIEWER_CHROME.x;
/** The platform's keys, as `sendInputEvent` names them. */
const KEYS = MAC
  ? { back: [["[", ["meta"]]], forward: [["]", ["meta"]]], reload: [["r", ["meta"]]] }
  : { back: [["Left", ["alt"]]], forward: [["Right", ["alt"]]], reload: [["r", ["control"]], ["F5", []]] };

let app: ElectronApplication;
let page: Page;
let dir: string;
let port: number;
let gatewayHome: string;
let buildFile: string;
const ups: { port: number; proc: ChildProcess }[] = [];
const ids = { viewer: "", shell: "" };

test.beforeAll(async () => {
  dir = shortTempDir("shoji-bsn-");
  port = await freeLocalPort();
  gatewayHome = join(dir, "gateway-home");
  buildFile = join(dir, "build-id");
  writeFileSync(buildFile, "nav-build-1");
  // A box server: each page says where it is and links to the next (/ → /a → /b → /); /counts
  // says how many times each page was asked for.
  const script = join(dir, "upstream.ts");
  writeFileSync(
    script,
    `const counts = {};
Bun.serve({ hostname: "127.0.0.1", port: Number(process.argv[2]), fetch(req) {
  const p = new URL(req.url).pathname;
  if (p === "/counts") return Response.json(counts);
  if (p === "/favicon.ico") return new Response("", { status: 404 });
  counts[p] = (counts[p] ?? 0) + 1;
  const next = { "/": "/a", "/a": "/b" }[p] ?? "/";
  return new Response('<!doctype html><p id="at">at ' + p + '</p><a id="next" href="' + next + '">next</a>', { headers: { "content-type": "text/html" } });
} });
`,
  );
  for (let i = 0; i < 2; i++) {
    const p = await freeLocalPort();
    ups.push({ port: p, proc: spawn(bun, [script, String(p)], { stdio: "ignore" }) });
    await expect.poll(() => fetch(`http://127.0.0.1:${p}/counts`).then((r) => r.status, () => 0), { timeout: 10_000 }).toBe(200);
  }
  const projectDir = join(realpathSync(dir), "bsn");
  mkdirSync(projectDir);
  const loop = `while :; do SHOJI_HOME='${gatewayHome}' SHOJI_BUILD_ID="$(cat '${buildFile}')" '${bun}' '${CLI}' gateway --port ${port}; sleep 0.2; done`;
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1600, height: 900 }, "", {
    gateway: { argv: ["sh", "-c", loop], port },
    viewer: true,
    env: { SHOJI_HOME: gatewayHome, SHOJI_PORT: String(port), SHOJI_HERDR: "/bin/false" },
  }));
  // The everyday browser, stubbed to record what it was asked to open.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { shojiOpened?: string[] }).shojiOpened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  const est = await minimums(page);
  await zoomToFit(app, page, Math.ceil((2 * est.agent + 3 * GAP_PX + 2 * VIEWER_MIN) * 1.05), Math.ceil(est.height * 2.5));
  await createSpace(page, projectDir);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(2);
  const m = await minimums(page);
  await setMainSize(app, page, Math.ceil(2 * m.agent + 2 * GAP_PX + VIEWER_MIN), Math.ceil(m.height * 2 + GAP_PX + 2));
  ids.viewer = (await page.locator(`${SHOWN_TILES}[data-type=viewer]`).getAttribute("data-tile-id"))!;
  await expect.poll(() => inViewer(`document.getElementById("status")?.textContent`), { timeout: 30_000 }).toBe("live");
  await newShell(page);
  await expect(page.locator(SHOWN_TILES)).toHaveCount(3);
  ids.shell = (await shell().getAttribute("data-tile-id"))!;
});

test.afterAll(async () => {
  for (const u of ups) u.proc.kill();
  await app?.close();
  if (!dir) return;
  const pid = gatewayPid();
  stopHc((hc as { path: string }).path, appHcEnv(dir));
  try {
    if (pid && execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`${CLI} gateway`)) process.kill(pid, "SIGKILL");
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

const gatewayPid = () => {
  const f = join(gatewayHome, "gateway.pid");
  return existsSync(f) ? Number(readFileSync(f, "utf8").trim()) : 0;
};
const shell = () => page.locator(`${SHOWN_TILES}[data-type=shell]`);
type Contents = (id: string) => Electron.WebContents;
/** Runs `code` in the viewer's page (the gateway's shell page). */
const inViewer = (code: string) =>
  app.evaluate(({}, [id, code]) => (globalThis as unknown as { shojiViewerContents: Contents }).shojiViewerContents(id!).executeJavaScript(code!), [ids.viewer, code] as const);
/**
 * Runs `code` in a box server tab's frame (cross-origin: from main); "" with no such frame, or when
 * it doesn't answer in a second (a frame navigating away may never answer).
 */
const inServer = (n: number, code: string) =>
  app.evaluate(async ({}, [id, host, code]) => {
    const wc = (globalThis as unknown as { shojiViewerContents: Contents }).shojiViewerContents(id!);
    const f = wc.mainFrame.frames.find((f) => f.url.includes(host!));
    if (!f) return "";
    const late = new Promise<string>((resolve) => setTimeout(() => resolve(""), 1000));
    return Promise.race([f.executeJavaScript(code!).then(String), late]);
  }, [ids.viewer, `//p${ups[n]!.port}.localhost:`, code] as const);
/** The page box server `n`'s tab is on, as it says. */
const at = (n: number) => inServer(n, `document.getElementById("at")?.textContent || ""`).catch(() => "");
/** How often box server `n` served each page. */
const counts = async (n: number): Promise<Record<string, number>> => (await fetch(`http://127.0.0.1:${ups[n]!.port}/counts`)).json();
const serverId = (n: number) => `server:${ups[n]!.port}`;
const selected = () => inViewer(`document.querySelector("#tabs .tab.sel")?.dataset.id || ""`);
const tooltip = (n: number) => inViewer(`document.querySelector('.tab[data-id="${serverId(n)}"]')?.title || ""`);
/** The strip's ← → ↻: shown, and dimmed. */
const buttons = () =>
  inViewer(`["nav-back", "nav-forward", "nav-reload"].map((id) => { const b = document.getElementById(id); return { shown: !!b && !b.hidden, dimmed: !!b && b.disabled }; })`) as Promise<{ shown: boolean; dimmed: boolean }[]>;

/** One key press in the viewer, through the window's real input path, so `before-input-event` sees it. */
async function key(keyCode: string, modifiers: string[]): Promise<void> {
  await app.evaluate(
    ({}, [id, keyCode, modifiers]) => {
      const wc = (globalThis as unknown as { shojiViewerContents: Contents }).shojiViewerContents(id as string);
      const mods = modifiers as Electron.InputEvent["modifiers"];
      wc.sendInputEvent({ type: "keyDown", keyCode: keyCode as string, modifiers: mods });
      if ((keyCode as string).length === 1) wc.sendInputEvent({ type: "char", keyCode: keyCode as string, modifiers: mods });
      wc.sendInputEvent({ type: "keyUp", keyCode: keyCode as string, modifiers: mods });
    },
    [ids.viewer, keyCode, modifiers] as const,
  );
}
const press = async (what: keyof typeof KEYS, i = 0) => key(KEYS[what][i]![0] as string, KEYS[what][i]![1] as string[]);

/** A real click on an element of the viewer's page, by CSS selector. */
async function clickInViewer(selector: string): Promise<void> {
  const r = (await inViewer(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`)) as { x: number; y: number };
  await app.evaluate(
    ({}, [id, x, y]) => {
      const wc = (globalThis as unknown as { shojiViewerContents: Contents }).shojiViewerContents(id as string);
      const z = wc.getZoomFactor();
      const p = { x: Math.round((x as number) * z), y: Math.round((y as number) * z) };
      wc.sendInputEvent({ type: "mouseMove", ...p });
      wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...p });
      wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...p });
    },
    [ids.viewer, r.x, r.y] as const,
  );
}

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
/** A modified click a few cells into `text` on the shell's screen. */
async function ctrlClick(text: string) {
  const c = (await cellOf(text))!;
  const box = (await shell().locator(".xterm-screen").boundingBox())!;
  const p = { x: box.x + (c.x + 3.5) * (box.width / c.cols), y: box.y + (c.y + 0.5) * (box.height / c.rows) };
  await page.mouse.move(p.x - 40, p.y);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.keyboard.down(MODIFIER);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up(MODIFIER);
}
const link = (n: number) => `http://localhost:${ups[n]!.port}/`;
/** Follows box server `n`'s page's link, as a click in it would. */
async function next(n: number, want: string) {
  await inServer(n, `document.getElementById("next").click()`);
  await expect.poll(() => at(n), { timeout: 10_000 }).toBe(want);
}

test("Ctrl+click on a box-local link opens a box server tab; clicks in it go to /a and /b", async () => {
  // Printed as `$((n))`, so the links are only on the screen once echo has run, never in the command line.
  await typeInto(page, shell(), `clear; echo http://localhost:$((${ups[0]!.port}))/; echo http://localhost:$((${ups[1]!.port}))/\n`);
  await expect.poll(() => cellOf(link(1))).not.toBeNull();
  await ctrlClick(link(0));
  await expect.poll(selected).toBe(serverId(0));
  await expect.poll(() => at(0), { timeout: 15_000 }).toBe("at /");
  // ← and → have nowhere to go yet; ↻ is on.
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: true }, { shown: true, dimmed: true }, { shown: true, dimmed: false }]);
  await next(0, "at /a");
  await next(0, "at /b");
});

test(`${MAC ? "Cmd+[" : "Alt+←"} goes back to /a, then to /; ${MAC ? "Cmd+]" : "Alt+→"} goes forward; the tooltip follows`, async () => {
  await press("back");
  await expect.poll(() => at(0)).toBe("at /a");
  await expect.poll(() => tooltip(0)).toBe(`http://localhost:${ups[0]!.port}/a`);
  await press("back");
  await expect.poll(() => at(0)).toBe("at /");
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: true }, { shown: true, dimmed: false }, { shown: true, dimmed: false }]);
  await press("forward");
  await expect.poll(() => at(0)).toBe("at /a");
  await press("forward");
  await expect.poll(() => at(0)).toBe("at /b");
  await expect.poll(() => tooltip(0)).toBe(`http://localhost:${ups[0]!.port}/b`);
  // At the end, → has nowhere to go: pressing it changes nothing.
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: false }, { shown: true, dimmed: true }, { shown: true, dimmed: false }]);
  const before = await counts(0);
  await press("forward");
  await page.waitForTimeout(300);
  expect(await at(0)).toBe("at /b");
  expect(await counts(0)).toEqual(before);
});

test("the buttons do the same: ← is dimmed at the start, → at the end", async () => {
  await clickInViewer("#nav-back");
  await expect.poll(() => at(0)).toBe("at /a");
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: false }, { shown: true, dimmed: false }, { shown: true, dimmed: false }]);
  await clickInViewer("#nav-back");
  await expect.poll(() => at(0)).toBe("at /");
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: true }, { shown: true, dimmed: false }, { shown: true, dimmed: false }]);
  await clickInViewer("#nav-forward");
  await expect.poll(() => at(0)).toBe("at /a");
  await clickInViewer("#nav-forward");
  await expect.poll(() => at(0)).toBe("at /b");
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: false }, { shown: true, dimmed: true }, { shown: true, dimmed: false }]);
});

test(`↻ and ${MAC ? "Cmd+R" : "Ctrl+R and F5"} reload the current page`, async () => {
  const n = async () => (await counts(0))["/b"] ?? 0;
  const start = await n();
  // A mark in the page that a reload drops: each reload is waited for until the new page is in.
  const mark = () => inServer(0, `window.__mark = 1; "marked"`);
  const reloaded = () => inServer(0, `window.__mark === undefined && document.getElementById("at")?.textContent`);
  expect(await mark()).toBe("marked");
  await clickInViewer("#nav-reload");
  await expect.poll(n).toBe(start + 1);
  await expect.poll(reloaded).toBe("at /b");
  for (let i = 0; i < KEYS.reload.length; i++) {
    expect(await mark()).toBe("marked");
    await press("reload", i);
    await expect.poll(n).toBe(start + 2 + i);
    await expect.poll(reloaded).toBe("at /b");
  }
  expect(await at(0)).toBe("at /b");
  // A reload isn't a page: back still goes to /a.
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: false }, { shown: true, dimmed: true }, { shown: true, dimmed: false }]);
});

test("after a gateway rebuild reload, the tab reopens at /b, and back still goes to /a", async () => {
  await inViewer(`window.__mark = 1`);
  const before = gatewayPid();
  expect(before).toBeGreaterThan(1); // never 0: process.kill(0) would signal this test's own process group
  writeFileSync(buildFile, "nav-build-2");
  process.kill(before, "SIGTERM");
  // The gateway comes back as another build: the viewer page reloads itself.
  await expect.poll(() => inViewer(`window.__mark === undefined && document.getElementById("status")?.textContent`).catch(() => false), { timeout: 30_000 }).toBe("live");
  expect(gatewayPid()).not.toBe(before);
  await expect.poll(selected).toBe(serverId(0));
  await expect.poll(() => at(0), { timeout: 15_000 }).toBe("at /b");
  expect(await tooltip(0)).toBe(`http://localhost:${ups[0]!.port}/b`);
  // The tab's list outlived the page.
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: false }, { shown: true, dimmed: true }, { shown: true, dimmed: false }]);
  await press("back");
  await expect.poll(() => at(0)).toBe("at /a");
  await press("forward");
  await expect.poll(() => at(0)).toBe("at /b");
});

test("with two box server tabs, back in one never moves the other", async () => {
  await ctrlClick(link(1));
  await expect.poll(selected).toBe(serverId(1));
  await expect.poll(() => at(1), { timeout: 15_000 }).toBe("at /");
  await next(1, "at /a");
  await press("back");
  await expect.poll(() => at(1)).toBe("at /");
  await page.waitForTimeout(300);
  expect(await at(0)).toBe("at /b");
  // Nowhere back in this one, though the other tab has pages behind it.
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: true }, { shown: true, dimmed: false }, { shown: true, dimmed: false }]);
  await press("back");
  await page.waitForTimeout(300);
  expect([await at(1), await at(0)]).toEqual(["at /", "at /b"]);

  // The other way round.
  await clickInViewer(`.tab[data-id="${serverId(0)}"]`);
  await expect.poll(selected).toBe(serverId(0));
  await expect.poll(buttons).toEqual([{ shown: true, dimmed: false }, { shown: true, dimmed: true }, { shown: true, dimmed: false }]);
  await press("back");
  await expect.poll(() => at(0)).toBe("at /a");
  await page.waitForTimeout(300);
  expect(await at(1)).toBe("at /");
});

test("a box server tab's frame stays on its own host: the gateway's origin or another port's host go to the browser", async () => {
  await clickInViewer(`.tab[data-id="${serverId(1)}"]`);
  await expect.poll(selected).toBe(serverId(1));
  const opened = () => app.evaluate(() => (globalThis as { shojiOpened?: string[] }).shojiOpened!.slice());
  const before = (await opened()).length;
  const away = [`http://127.0.0.1:${port}/`, `http://p${ups[0]!.port}.localhost:${port}/`];
  for (const url of away) await inServer(1, `location.href = ${JSON.stringify(url)}; ""`);
  await expect.poll(async () => (await opened()).slice(before)).toEqual(away);
  await page.waitForTimeout(300);
  expect([await at(1), await at(0)]).toEqual(["at /", "at /a"]);
  // A link on its own host still navigates in the tab.
  await next(1, "at /a");
});

test("with an artifact tab selected, the keys do nothing in Shoji: they reach the page", async () => {
  const card = { title: "Pick", options: [{ key: "A", label: "a" }, { key: "B", label: "b" }], recommend: "A" };
  const res = await fetch(`http://127.0.0.1:${port}/api/artifacts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "card", project: "bsn", slug: "card", payload: card }) });
  expect(res.ok).toBe(true);
  await expect.poll(() => inViewer(`!!document.querySelector('.tab[data-id="bsn/card"]')`)).toBe(true);
  await clickInViewer(`.tab[data-id="bsn/card"]`);
  await expect.poll(selected).toBe("bsn/card");
  await expect.poll(async () => (await buttons()).map((b) => b.shown)).toEqual([false, false, false]);
  // The keyboard in the shell page, where its own listener sees what reaches it.
  await inViewer(`window.__mark = 1; window.__keys = []; document.activeElement?.blur(); addEventListener("keydown", (e) => __keys.push(e.key), true); 0`);
  const before = [await counts(0), await counts(1)];
  // Cmd+R on macOS would reach a checkout's Developer menu (reload) instead: back and forward only there.
  const keys = MAC ? [KEYS.back[0]!, KEYS.forward[0]!] : [...KEYS.reload, KEYS.forward[0]!];
  for (const [k, mods] of keys) await key(k as string, mods as string[]);
  await expect.poll(() => inViewer(`__keys.length`)).toBe(keys.length);
  await page.waitForTimeout(500);
  expect(await inViewer(`window.__mark`)).toBe(1); // the viewer page wasn't reloaded
  expect([await counts(0), await counts(1)]).toEqual(before); // nor a box server's page
  expect([await at(0), await at(1)]).toEqual(["at /a", "at /a"]);
});
