// Drives the real viewer shell in headless Chromium: the sandboxed artifact frame posts an answer,
// the shell forwards it, and the waiting agent receives it. Skipped when no Chromium is installed.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type Frame, type Page } from "puppeteer-core";
import { startGateway, type Gateway } from "../src/gateway";

const chrome = process.env.SHOJI_TEST_BROWSER
  ?? ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome"].map((b) => Bun.which(b)).find(Boolean)
  ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);

const enabled = !!chrome && (await Bun.file(chrome).exists());
let home: string, gw: Gateway, base: string, browser: Browser, page: Page;

beforeAll(async () => {
  if (!enabled) return;
  home = mkdtempSync(join(tmpdir(), "shoji-view-"));
  gw = startGateway({ home, port: 0 });
  base = `http://127.0.0.1:${gw.port}`;
  browser = await puppeteer.launch({ executablePath: chrome!, headless: true, args: ["--no-sandbox"] });
  // The tab Chrome opens with: a new one can race its own frame tree ("Requesting main frame too early!").
  page = (await browser.pages())[0] ?? (await browser.newPage());
  await page.goto(base + "/");
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "live");
}, 60_000); // a cold Chrome start on CI runners takes 10–20 s, and once went past 30 s

afterAll(async () => {
  if (!enabled) return;
  await browser?.close();
  gw?.stop();
  rmSync(home, { recursive: true, force: true });
});

async function post(body: unknown) {
  return (await (await fetch(base + "/api/artifacts", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).json()) as any;
}

async function artifactFrame(part = "/a/"): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    const f = page.frames().find((f) => f.url().includes(part));
    if (f) { await f.waitForSelector("body"); return f; }
    await Bun.sleep(50);
  }
  throw new Error("artifact frame never loaded");
}

/** The viewer tabs in strip order, by artifact id. */
const tabIds = (p: Page) => p.$$eval(".tab", (ts) => ts.map((t) => (t as HTMLElement).dataset.id));
const selectedTab = (p: Page) => p.$eval(".tab.sel", (t) => (t as HTMLElement).dataset.id).catch(() => null);
/** A page of its own for one project, so its tabs start empty. */
async function viewerFor(project: string, hash = ""): Promise<Page> {
  const p = await browser.newPage();
  await p.goto(`${base}/?project=${project}${hash}`);
  await p.waitForFunction(() => document.getElementById("status")?.textContent === "live");
  return p;
}
async function waitTabs(p: Page, ids: string[]) {
  await p.waitForFunction((ids) => JSON.stringify([...document.querySelectorAll(".tab")].map((t) => (t as HTMLElement).dataset.id)) === ids,
    { timeout: 5000 }, JSON.stringify(ids)).catch(async () => { expect(await tabIds(p)).toEqual(ids); });
}

const card = {
  title: "Pick a queue",
  options: [{ key: "A", label: "SQLite" }, { key: "B", label: "Postgres" }],
  recommend: "B",
};

test.skipIf(!enabled)("following a new review and clicking Pick delivers the answer to the waiting agent", async () => {
  const { rid } = await post({ kind: "card", project: "api", slug: "queue", review: true, payload: card });
  const waiter = fetch(`${base}/api/reviews/${rid}/wait?timeout=10`).then((r) => r.json());

  const frame = await artifactFrame(); // a new show opened in a selected tab
  // Nothing in the shell may cover the frame, or real clicks never reach it.
  expect(await page.evaluate(() => {
    const r = document.querySelector("main")!.getBoundingClientRect();
    const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return el?.tagName + "." + el?.className;
  })).toBe("IFRAME.on");
  // DOM click: CDP mouse events don't reach sandboxed (out-of-process) iframes in headless Chromium.
  await frame.$eval('button.pick[data-key="B"]', (b) => (b as HTMLButtonElement).click());

  expect(await waiter).toEqual({ rid, state: "answered", answer: { pick: "B", label: "Postgres" } });
  await frame.waitForFunction(() => document.getElementById("done")?.textContent?.includes("Answered"));
  await page.waitForFunction(() => document.getElementById("pending")?.textContent === "none");
  // The recent entry shows the answer, so answered cards are recognisable without opening them.
  await page.waitForFunction(() => document.querySelector('#recent .item[data-id="api/queue"] .badge')?.textContent === "✓ B Postgres");

  // Reopening the answered card from history shows it locked with the answer, not live buttons.
  await post({ kind: "card", project: "api", slug: "other", payload: card });
  await page.waitForFunction(() => document.querySelector("iframe.on")?.getAttribute("src")?.includes("/other/"));
  await page.$eval('#recent .item[data-id="api/queue"]', (e) => (e as HTMLElement).click());
  await page.waitForFunction(() => document.querySelector("iframe.on")?.getAttribute("src")?.includes("/queue/"));
  const reopened = await artifactFrame("/queue/");
  await reopened.waitForFunction(() => document.getElementById("done")?.textContent?.includes("Answered: B"));
  expect(await reopened.$eval('button.pick[data-key="A"]', (b) => (b as HTMLButtonElement).disabled)).toBe(true);
}, 15_000);

test.skipIf(!enabled)("a freeform page cannot answer someone else's review", async () => {
  const { rid } = await post({ kind: "card", project: "api", slug: "victim", review: true, payload: card });
  const evil = join(home, "evil.html");
  writeFileSync(evil, `<script>parent.postMessage({ type: "shoji-answer", rid: ${JSON.stringify(rid)}, answer: { pick: "A" } }, "*");</script>`);
  await post({ kind: "page", project: "api", slug: "evil", source: evil });

  await page.waitForFunction(() => [...document.querySelectorAll("iframe")].some((f) => f.src.includes("/evil/")));
  // The review is open in a tab of its own right beside it, and still only its own frame may answer.
  expect(await tabIds(page)).toEqual(expect.arrayContaining(["api/victim", "api/evil"]));
  await Bun.sleep(500);
  const r = (await (await fetch(`${base}/api/reviews/${rid}`)).json()) as any;
  expect(r.state).toBe("pending");
}, 15_000);

test.skipIf(!enabled)("an answer clicked while the gateway is down is sent once it is back", async () => {
  const { rid } = await post({ kind: "card", project: "api", slug: "offline", review: true, payload: card });
  await page.waitForFunction(() => document.querySelector("iframe.on")?.getAttribute("src")?.includes("/offline/"));
  const frame = await artifactFrame("/offline/");
  const port = gw.port;
  gw.stop();
  await page.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("offline"));

  await frame.$eval('button.pick[data-key="A"]', (b) => (b as HTMLButtonElement).click());
  await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("1 answer not sent yet"));

  gw = startGateway({ home, port });
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", { timeout: 15_000 });
  const r = (await (await fetch(`${base}/api/reviews/${rid}`)).json()) as any;
  expect(r).toEqual({ rid, state: "answered", answer: { pick: "A", label: "SQLite" } });
  await frame.waitForFunction(() => document.getElementById("done")?.textContent?.includes("Answered: A"));
}, 30_000);

test.skipIf(!enabled)("after an outage the main area reloads instead of keeping the error page", async () => {
  await post({ kind: "card", project: "api", slug: "outage", payload: card });
  await page.waitForFunction(() => document.querySelector("iframe.on")?.getAttribute("src")?.includes("/outage/"));
  await artifactFrame("/outage/");
  const port = gw.port;
  gw.stop();
  await page.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("offline"));
  // What the window shows when the tunnel is gone: the frame navigates and gets "refused to connect".
  await page.evaluate(() => { const f = document.querySelector("iframe.on") as HTMLIFrameElement; f.src = f.src; });
  await Bun.sleep(300);

  gw = startGateway({ home, port });
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", { timeout: 15_000 });
  const frame = await artifactFrame("/outage/");
  await frame.waitForFunction(() => document.body.textContent?.includes("Pick a queue"), { timeout: 10_000 });
}, 30_000);

test.skipIf(!enabled)("?project= shows only that project's artifacts and reviews, and follows only its new ones", async () => {
  const web = await browser.newPage();
  try {
    await post({ kind: "card", project: "web", slug: "old-web", payload: card });
    await web.goto(base + "/?project=web");
    await web.waitForFunction(() => document.getElementById("status")?.textContent === "live");
    // Only web's, from the start: api's earlier artifacts and pending reviews aren't listed.
    await web.waitForFunction(() => !!document.querySelector('#recent .item[data-id="web/old-web"]'));
    expect(await web.$$eval("#recent .item", (xs) => xs.map((x) => (x as HTMLElement).dataset.id))).toEqual(["web/old-web"]);
    expect(await web.$eval("#pending", (e) => e.textContent)).toBe("none");
    expect(await web.title()).toBe("Shoji · web");

    // Another project's new review neither shows nor is followed; this project's is.
    await post({ kind: "card", project: "api", slug: "elsewhere", review: true, payload: card });
    const { rid } = await post({ kind: "card", project: "web", slug: "mine", review: true, payload: card });
    await web.waitForFunction(() => document.querySelector("iframe.on")?.getAttribute("src")?.includes("/web/mine/"));
    await web.waitForFunction((rid) => document.getElementById("pending")?.textContent?.includes(rid), {}, rid);
    expect(await web.$$eval("#pending .item", (xs) => xs.map((x) => (x as HTMLElement).dataset.id))).toEqual(["web/mine"]);
    expect(await web.$$eval("#recent .item", (xs) => xs.map((x) => (x as HTMLElement).dataset.id).sort())).toEqual(["web/mine", "web/old-web"]);
  } finally {
    await web.close();
  }
}, 15_000);

test.skipIf(!enabled)("after a reconnect to a gateway of another build the page reloads itself, keeping its project and artifact", async () => {
  const web = await browser.newPage();
  try {
    await post({ kind: "card", project: "web", slug: "rebuilt", payload: card });
    await web.goto(base + "/?project=web");
    await web.waitForFunction(() => document.getElementById("status")?.textContent === "live");
    await web.waitForFunction(() => !!document.querySelector('#recent .item[data-id="web/rebuilt"]'));
    await web.$eval('#recent .item[data-id="web/rebuilt"]', (e) => (e as HTMLElement).click());
    // A mark that only lives as long as this page: a reload drops it.
    await web.evaluate(() => { (window as any).mark = 1; });    const port = gw.port;

    // Same build back: no reload.
    gw.stop();
    await web.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("offline"));
    gw = startGateway({ home, port });
    await web.waitForFunction(() => document.getElementById("status")?.textContent === "live", { timeout: 15_000 });
    await Bun.sleep(500);
    expect(await web.evaluate(() => (window as any).mark)).toBe(1);

    // Another build back (a reinstall): it reloads, on the same URL, showing the same artifact.
    gw.stop();
    await web.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("offline"));
    gw = startGateway({ home, port, build: "next-build" });
    await web.waitForFunction(() => (window as any).mark === undefined && document.getElementById("status")?.textContent === "live", { timeout: 15_000 });
    expect(web.url()).toBe(base + "/?project=web");    await web.waitForFunction(() => document.querySelector("iframe.on")?.getAttribute("src")?.includes("/web/rebuilt/"));
    expect(await web.evaluate(() => document.documentElement.innerHTML.includes('const BUILD = "next-build"'))).toBe(true);
    // Every tab came back, not only the selected one (the fresh page had opened web's pending review).
    expect(await tabIds(web)).toEqual(["web/mine", "web/rebuilt"]);
    expect(await web.$$eval("iframe", (fs) => fs.length)).toBe(2);
  } finally {
    await web.close();
  }
}, 45_000);

test.skipIf(!enabled)("new shows fill three tabs; then an answered review leaves first, a plain artifact next, a pending review last", async () => {
  const v = await viewerFor("tabs");
  try {
    const show = async (slug: string, review = false) => (await post({ kind: "card", project: "tabs", slug, review, payload: card })).rid as string;
    const r1 = await show("r1", true); await waitTabs(v, ["tabs/r1"]);
    await show("plain1"); await waitTabs(v, ["tabs/r1", "tabs/plain1"]);
    await show("r2", true); await waitTabs(v, ["tabs/r1", "tabs/plain1", "tabs/r2"]);
    expect(await v.$$eval("iframe", (fs) => fs.length)).toBe(3);
    expect(await selectedTab(v)).toBe("tabs/r2"); // nobody used the page: each new show is selected

    // A 4th: the answered review goes first, though it isn't the least recently used plain one.
    await fetch(`${base}/api/reviews/${r1}/answer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pick: "A" }) });
    await v.waitForFunction((rid) => !document.getElementById("pending")?.textContent?.includes(rid), {}, r1);
    await show("plain2"); await waitTabs(v, ["tabs/plain1", "tabs/r2", "tabs/plain2"]);
    // Then plain artifacts, least recently used first, while the pending review stays.
    await show("plain3"); await waitTabs(v, ["tabs/r2", "tabs/plain2", "tabs/plain3"]);
    await show("r3", true); await waitTabs(v, ["tabs/r2", "tabs/plain3", "tabs/r3"]);
    await show("r4", true); await waitTabs(v, ["tabs/r2", "tabs/r3", "tabs/r4"]);
    expect(await v.$eval("#buried", (e) => (e as HTMLElement).hidden)).toBe(true); // every pending review is in a tab
    // Only pending reviews left: the least recently used of them goes, and is buried.
    await show("r5", true); await waitTabs(v, ["tabs/r3", "tabs/r4", "tabs/r5"]);
    expect(await v.$$eval("iframe", (fs) => fs.length)).toBe(3);
    await v.waitForFunction(() => !(document.getElementById("buried") as HTMLElement).hidden);
    expect(await v.$eval("#buried", (e) => e.textContent)).toBe("◆1");

    // Picking it in history brings it back as the selected tab (r3, the least recently used, goes).
    await v.$eval("#hist", (b) => (b as HTMLElement).click());
    expect(await v.$eval("#drawer", (d) => (d as HTMLElement).hidden)).toBe(false);
    await v.$eval('#pending .item[data-id="tabs/r2"]', (e) => (e as HTMLElement).click());
    await waitTabs(v, ["tabs/r4", "tabs/r5", "tabs/r2"]);
    expect(await selectedTab(v)).toBe("tabs/r2");
    expect(await v.$eval("#drawer", (d) => (d as HTMLElement).hidden)).toBe(true);
    expect(await v.$eval("#buried", (e) => e.textContent)).toBe("◆1"); // r3 now

    // × sends a tab to history too: two buried reviews.
    await v.$eval('.tab[data-id="tabs/r4"] .x', (b) => (b as HTMLElement).click());
    await waitTabs(v, ["tabs/r5", "tabs/r2"]);
    expect(await v.$eval("#buried", (e) => e.textContent)).toBe("◆2");
  } finally {
    await v.close();
  }
}, 30_000);

test.skipIf(!enabled)("a new version updates its tab in place; while you use the page a new artifact opens behind, dotted", async () => {
  const v = await viewerFor("ver");
  try {
    await post({ kind: "card", project: "ver", slug: "doc", payload: card });
    await post({ kind: "card", project: "ver", slug: "other", payload: card });
    await waitTabs(v, ["ver/doc", "ver/other"]);
    await v.$eval('.tab[data-id="ver/doc"]', (t) => (t as HTMLElement).click());
    expect(await selectedTab(v)).toBe("ver/doc");
    await v.evaluate(() => { (window as any).docFrame = document.querySelector("iframe.on"); });

    await post({ kind: "card", project: "ver", slug: "doc", payload: { ...card, title: "Pick a queue, again" } });
    await v.waitForFunction(() => document.querySelector("iframe.on")?.getAttribute("src")?.includes("/ver/doc/v2/"));
    // The same tab and the same frame, in the same place: no new tab.
    expect(await tabIds(v)).toEqual(["ver/doc", "ver/other"]);
    expect(await v.evaluate(() => document.querySelector("iframe.on") === (window as any).docFrame)).toBe(true);

    // You are using the page: a new artifact waits in a background tab with the "new" dot.
    await v.evaluate(() => dispatchEvent(new PointerEvent("pointerdown")));
    await post({ kind: "card", project: "ver", slug: "third", payload: card });
    await waitTabs(v, ["ver/doc", "ver/other", "ver/third"]);
    expect(await selectedTab(v)).toBe("ver/doc");
    expect(await v.$eval('.tab[data-id="ver/third"]', (t) => t.classList.contains("new"))).toBe(true);

    // Alt+→ moves to the next tab; Alt+← twice from there wraps around to the last.
    await v.keyboard.down("Alt"); await v.keyboard.press("ArrowRight"); await v.keyboard.up("Alt");
    expect(await selectedTab(v)).toBe("ver/other");
    await v.keyboard.down("Alt"); await v.keyboard.press("ArrowLeft"); await v.keyboard.press("ArrowLeft"); await v.keyboard.up("Alt");
    expect(await selectedTab(v)).toBe("ver/third");
    expect(await v.$eval('.tab[data-id="ver/third"]', (t) => t.classList.contains("new"))).toBe(false);
  } finally {
    await v.close();
  }
}, 20_000);

test.skipIf(!enabled)("#open= opens that artifact as the selected tab, on load and on a later change, even another project's", async () => {
  await post({ kind: "card", project: "hash", slug: "a", payload: card });
  await post({ kind: "card", project: "hash", slug: "b", payload: card });
  await post({ kind: "card", project: "elsewhere", slug: "x", review: true, payload: card });
  // On load: only that tab (not the fresh page's newest artifact), with its project's name; the hash is cleared.
  const v = await viewerFor("hash", "#open=/a/elsewhere/x/v1/");
  try {
    await waitTabs(v, ["elsewhere/x"]);
    expect(await selectedTab(v)).toBe("elsewhere/x");
    expect(await v.$eval('.tab[data-id="elsewhere/x"] .p', (e) => e.textContent)).toBe("elsewhere");
    expect(await v.$eval('.tab[data-id="elsewhere/x"]', (t) => t.classList.contains("pending"))).toBe(true);
    expect(await v.evaluate(() => location.hash)).toBe("");

    // Later, without a reload, URI-encoded, while you are busy: still selected.
    await v.evaluate(() => { (window as any).mark = 1; dispatchEvent(new PointerEvent("pointerdown")); location.hash = "#open=" + encodeURIComponent("/a/hash/b/v1/"); });
    await waitTabs(v, ["elsewhere/x", "hash/b"]);
    expect(await selectedTab(v)).toBe("hash/b");
    expect(await v.evaluate(() => location.hash)).toBe("");
    // The same link again selects its tab again; a full URL on this gateway works too.
    await v.$eval('.tab[data-id="elsewhere/x"]', (t) => (t as HTMLElement).click());
    await v.evaluate((u) => { location.hash = "#open=" + encodeURIComponent(u); }, `${base}/a/hash/b/v1/`);
    await v.waitForFunction(() => document.querySelector(".tab.sel")?.getAttribute("data-id") === "hash/b");
    expect(await tabIds(v)).toEqual(["elsewhere/x", "hash/b"]);
    expect(await v.evaluate(() => (window as any).mark)).toBe(1); // never reloaded
    // Unknown artifacts and other sites' URLs are ignored.
    await v.evaluate(() => { location.hash = "#open=/a/hash/nope/v1/"; });
    await v.evaluate(() => { location.hash = "#open=https://example.com/a/hash/a/v1/"; });
    await Bun.sleep(300);
    expect(await tabIds(v)).toEqual(["elsewhere/x", "hash/b"]);
  } finally {
    await v.close();
  }
}, 20_000);

test.skipIf(!enabled)("after an outage a hidden tab left on an error page reloads; one that kept its page keeps it as it was", async () => {
  const v = await viewerFor("hidden");
  const frameIn = async (part: string) => {
    for (let i = 0; i < 100; i++) {
      const f = v.frames().find((f) => f.url().includes(part));
      if (f) return f;
      await Bun.sleep(50);
    }
    throw new Error(part + " never loaded");
  };
  try {
    for (const slug of ["broken", "kept", "front"]) await post({ kind: "card", project: "hidden", slug, payload: card });
    await waitTabs(v, ["hidden/broken", "hidden/kept", "hidden/front"]);
    expect(await selectedTab(v)).toBe("hidden/front");
    // Something typed in the healthy hidden tab: a reload would lose it.
    const kept = await frameIn("/hidden/kept/");
    await kept.waitForSelector("body");
    await kept.evaluate(() => { (window as any).mark = 1; });
    await (await frameIn("/hidden/broken/")).waitForSelector("body");

    // Back as the same build, so the page doesn't reload itself (an earlier test left another one).
    const port = gw.port, { build } = (await (await fetch(`${base}/api/health`)).json()) as any;
    gw.stop();
    await v.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("offline"));
    // The hidden tab navigates while the gateway is gone, and gets "refused to connect".
    await v.evaluate(() => { const f = document.querySelectorAll("iframe")[0] as HTMLIFrameElement; f.src = f.src; });
    await Bun.sleep(500);

    gw = startGateway({ home, port, build });
    await v.waitForFunction(() => document.getElementById("status")?.textContent === "live", { timeout: 15_000 });
    await v.waitForFunction(() => document.querySelectorAll("iframe")[0]!.getAttribute("src")!.includes("?r="), { timeout: 5000 });
    const broken = await frameIn("/hidden/broken/v1/?r=");
    await broken.waitForFunction(() => document.body?.textContent?.includes("Pick a queue"), { timeout: 10_000 });
    expect(await v.$eval("iframe:nth-of-type(2)", (f) => f.getAttribute("src"))).toBe("/a/hidden/kept/v1/");
    expect(await kept.evaluate(() => (window as any).mark)).toBe(1);
  } finally {
    await v.close();
  }
}, 30_000);

test.skipIf(!enabled)("a click inside a freeform page closes the history drawer", async () => {
  const v = await viewerFor("free");
  try {
    const src = join(home, "free.html");
    writeFileSync(src, `<!doctype html><body style="margin:0"><div style="height:100vh">plain page</div></body>`);
    await post({ kind: "page", project: "free", slug: "plain", source: src });
    await waitTabs(v, ["free/plain"]);
    await v.waitForFunction(() => !!document.querySelector("iframe.on"));
    await Bun.sleep(300);
    await v.$eval("#hist", (b) => (b as HTMLElement).click());
    expect(await v.$eval("#drawer", (d) => (d as HTMLElement).hidden)).toBe(false);
    // To the right of the drawer, in the page.
    const r = await v.$eval("main", (m) => { const b = m.getBoundingClientRect(); return { x: b.right - 40, y: b.top + 60 }; });
    await v.mouse.click(r.x, r.y);
    await v.waitForFunction(() => (document.getElementById("drawer") as HTMLElement).hidden, { timeout: 3000 });
  } finally {
    await v.close();
  }
}, 20_000);

// Box servers (ADR 0007): what an agent started on the box, opened by `#server=` through the
// gateway's proxy at p<port>.localhost (Chromium resolves every *.localhost to loopback itself).

/** A box server on a free loopback port: each page says its path and query. */
function boxServer(extra: (u: URL, req: Request) => Response | undefined = () => undefined) {
  return Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
    const u = new URL(req.url);
    return extra(u, req) ??new Response(`<!doctype html><title>box</title><body>at ${u.pathname}${u.search}</body>`, { headers: { "content-type": "text/html" } });
  } });
}
const serverHash = (port: number, path: string, label: string, url = `http://localhost:${port}${path}`) =>
  `#server=${port}&path=${encodeURIComponent(path)}&label=${encodeURIComponent(label)}&url=${encodeURIComponent(url)}`;
async function boxFrame(p: Page, port: number, text: string): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    const f = p.frames().find((f) => f.url().startsWith(`http://p${port}.localhost:`));
    if (f && (await f.evaluate(() => document.body?.textContent ?? "").catch(() => "")) === text) return f;
    await Bun.sleep(50);
  }
  const f = p.frames().find((f) => f.url().startsWith(`http://p${port}.localhost:`));
  throw new Error(`box server ${port} never showed "${text}" (it shows ${JSON.stringify(await f?.evaluate(() => document.body?.textContent).catch(() => null))})`);
}
const tabOf = (p: Page, id: string) => p.$eval(`.tab[data-id="${id}"]`, (t) => ({
  label: t.querySelector(".t")!.textContent, title: t.getAttribute("title"), server: t.classList.contains("server"),
  mark: getComputedStyle(t.querySelector(".t")!, "::before").content,
}));

test.skipIf(!enabled)("#server= opens a box server as the selected tab, without a reload; the same port again reuses its tab", async () => {
  const box = boxServer();
  await post({ kind: "card", project: "srv", slug: "a", payload: card });
  const v = await viewerFor("srv");
  try {
    await waitTabs(v, ["srv/a"]);
    // Set later without a reload, while you are busy: still selected.
    await v.evaluate((h) => { (window as any).mark = 1; dispatchEvent(new PointerEvent("pointerdown")); location.hash = h; },
      serverHash(box.port!, "/app?x=1", "devbox", `http://localhost:${box.port}/app?x=1`));
    await waitTabs(v, ["srv/a", `server:${box.port}`]);
    expect(await selectedTab(v)).toBe(`server:${box.port}`);
    expect(await tabOf(v, `server:${box.port}`)).toEqual({ label: `devbox:${box.port}`, title: `http://localhost:${box.port}/app?x=1`, server: true, mark: '"⚙ "' });
    expect(await v.evaluate(() => location.hash)).toBe("");
    const frame = await boxFrame(v, box.port!, "at /app?x=1");
    expect(frame.url()).toBe(`http://p${box.port}.localhost:${gw.port}/app?x=1`);
    // The artifact sandbox, plus its own origin; artifact frames keep theirs.
    expect(await v.$eval("iframe.on", (f) => f.getAttribute("sandbox"))).toBe("allow-scripts allow-popups allow-forms allow-modals allow-same-origin");
    expect(await v.$eval("iframe:not(.on)", (f) => f.getAttribute("sandbox"))).toBe("allow-scripts allow-popups allow-forms allow-modals");

    // The same port with another path: the same tab, navigated and selected.
    await v.$eval('.tab[data-id="srv/a"]', (t) => (t as HTMLElement).click());
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/other", "devbox"));
    await v.waitForFunction((id) => document.querySelector(".tab.sel")?.getAttribute("data-id") === id, {}, `server:${box.port}`);
    await boxFrame(v, box.port!, "at /other");
    expect(await tabIds(v)).toEqual(["srv/a", `server:${box.port}`]);
    expect(await v.$$eval("iframe", (fs) => fs.length)).toBe(2);
    expect(await v.$eval(`.tab[data-id="server:${box.port}"]`, (t) => t.getAttribute("title"))).toBe(`http://localhost:${box.port}/other`);
    expect(await v.evaluate(() => (window as any).mark)).toBe(1); // never reloaded
  } finally {
    await v.close();
    box.stop(true);
  }
}, 20_000);

test.skipIf(!enabled)("a box server frame that goes to an artifact on the gateway's origin can't reach the shell: artifacts are a CSP sandbox", async () => {
  const peek = join(home, "peek.html");
  writeFileSync(peek, `<!doctype html><body><script>
    let r; try { r = "reached " + parent.document.title + " " + typeof parent.shojiViewer; } catch { r = "blocked"; }
    document.body.textContent = r;</script></body>`);
  const made = await post({ kind: "page", project: "srvesc", slug: "peek", source: peek });
  const box = boxServer((u) => u.pathname === "/go" ? new Response(`<!doctype html><body>going</body>`, { headers: { "content-type": "text/html" } }) : undefined);
  const v = await viewerFor("srvesc-other");
  try {
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/go", "b"));
    const frame = await boxFrame(v, box.port!, "going");
    // The box server's page sends its own frame to the artifact, on the shell's own origin.
    await frame.evaluate((u) => { location.href = u; }, `${base}${made.url}`);
    let text = "";
    for (let i = 0; i < 100 && !text; i++) {
      await Bun.sleep(50);
      const f = v.frames().find((f) => f.url().includes("/srvesc/peek/"));
      text = (await f?.evaluate(() => document.body?.textContent ?? "").catch(() => "")) ?? "";
    }
    expect(text).toBe("blocked");
  } finally {
    await v.close();
    box.stop(true);
  }
}, 15_000);

test.skipIf(!enabled)("a box server keeps its cookies and localStorage, and a shoji-answer it posts is ignored", async () => {
  const { rid } = await post({ kind: "card", project: "srvans", slug: "q", review: true, payload: card });
  const box = boxServer((u, req) => {
    const html = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "text/html", ...headers } });
    // The frame is another site than the shell's (p<port>.localhost vs 127.0.0.1), where Chromium
    // drops a cookie with no SameSite as Lax. A plain one like this still works: the gateway marks it.
    if (u.pathname === "/set") return html(`<!doctype html><script>localStorage.setItem("k", "kept")</script><body>set</body>`, { "set-cookie": "sid=abc; Path=/" });
    if (u.pathname === "/read") return html(`<!doctype html><body>cookie ${req.headers.get("cookie")}</body>`);
    if (u.pathname === "/answer") return html(`<!doctype html><script>
      parent.postMessage({ type: "shoji-answer", rid: new URLSearchParams(location.search).get("rid"), answer: { pick: "A" } }, "*");</script><body>asked</body>`);
    return undefined;
  });
  const v = await viewerFor("srvans");
  try {
    await waitTabs(v, ["srvans/q"]);
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/set", "b"));
    await boxFrame(v, box.port!, "set");
    // Another page of the same server: the cookie came back to it, and the storage is still there.
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/read", "b"));
    const frame = await boxFrame(v, box.port!, "cookie sid=abc");
    expect(await frame.evaluate(() => [document.cookie, localStorage.getItem("k")])).toEqual(["sid=abc", "kept"]);

    // It posts an answer to the review open right beside it: the review stays pending.
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/answer?rid=" + rid, "b"));
    await boxFrame(v, box.port!, "asked");
    await Bun.sleep(500);
    expect(((await (await fetch(`${base}/api/reviews/${rid}`)).json()) as any).state).toBe("pending");
    expect(await v.$eval("#status", (e) => (e as HTMLElement).hidden)).toBe(true); // no answer waiting to be sent either
    // The shell would have taken it from the review's own frame (so the message itself was well formed).
    await v.frames().find((f) => f.url().includes("/srvans/q/"))!.evaluate((rid) => parent.postMessage({ type: "shoji-answer", rid, answer: { pick: "A" } }, "*"), rid);
    await v.waitForFunction((rid) => !document.getElementById("pending")?.textContent?.includes(rid), { timeout: 5000 }, rid);
  } finally {
    await v.close();
    box.stop(true);
  }
}, 20_000);

test.skipIf(!enabled)("a box server page that fetches the answer URL leaves the review pending (#51)", async () => {
  const { rid } = await post({ kind: "card", project: "srvfetch", slug: "q", review: true, payload: card });
  const box = boxServer((u) => {
    if (u.pathname !== "/fetch") return undefined;
    // Both ways a page can try: a no-cors simple POST (no preflight, the answer unread), and a JSON
    // one (preflighted, which the gateway doesn't answer).
    return new Response(`<!doctype html><script>
      const q = new URLSearchParams(location.search), url = q.get("gw") + "/api/reviews/" + q.get("rid") + "/answer";
      const body = JSON.stringify({ pick: "A" });
      Promise.allSettled([
        fetch(url, { method: "POST", mode: "no-cors", headers: { "content-type": "text/plain" }, body }),
        fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body }),
      ]).then((rs) => { document.body.textContent = "tried " + rs.map((r) => r.status).join(","); });
      </script><body>trying</body>`, { headers: { "content-type": "text/html" } });
  });
  const v = await viewerFor("srvfetch");
  try {
    await waitTabs(v, ["srvfetch/q"]);
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, `/fetch?rid=${rid}&gw=${encodeURIComponent(base)}`, "b"));
    await boxFrame(v, box.port!, "tried fulfilled,rejected");
    await Bun.sleep(200);
    expect(((await (await fetch(`${base}/api/reviews/${rid}`)).json()) as any).state).toBe("pending");
  } finally {
    await v.close();
    box.stop(true);
  }
}, 20_000);

/** A loopback port that was free a moment ago. */
function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const port = s.port!;
  s.stop(true);
  return port;
}
/** The box server tab's frame once its status line (the gateway's nothing-listening page) says `status`. */
async function nothingListeningFrame(p: Page, port: number, status: string): Promise<Frame> {
  const read = (f: Frame) => f.evaluate(() => [document.querySelector("main p")?.textContent, document.getElementById("status")?.textContent]).catch(() => []);
  for (let i = 0; i < 100; i++) {
    const f = p.frames().find((f) => f.url().startsWith(`http://p${port}.localhost:`));
    const [what, now] = f ? await read(f) : [];
    if (what === `Nothing is listening on port ${port} on this box yet.` && now === status) return f!;
    await Bun.sleep(50);
  }
  const f = p.frames().find((f) => f.url().startsWith(`http://p${port}.localhost:`));
  throw new Error(`box server ${port} never said "${status}" (it says ${JSON.stringify(f ? await read(f) : null)})`);
}

test.skipIf(!enabled)("a box server tab opened with nothing listening shows the gateway's page, and comes back by itself once it's up", async () => {
  const port = freePort();
  const v = await viewerFor("srvwait", serverHash(port, "/app?x=1", "late"));
  let box: ReturnType<typeof Bun.serve> | undefined;
  try {
    await nothingListeningFrame(v, port, "Trying again every 2s.");
    box = Bun.serve({ port, hostname: "127.0.0.1", fetch: (req) => new Response(`<!doctype html><body>up at ${new URL(req.url).pathname}${new URL(req.url).search}</body>`, { headers: { "content-type": "text/html" } }) });
    await boxFrame(v, port, "up at /app?x=1"); // within a 2s check, with no Retry
  } finally {
    await v.close();
    box?.stop(true);
  }
}, 20_000);

test.skipIf(!enabled)("the nothing-listening page goes on checking after its first minute, less often", async () => {
  const port = freePort();
  const v = await viewerFor("srvslow", serverHash(port, "/", "later"));
  let box: ReturnType<typeof Bun.serve> | undefined;
  try {
    const frame = await nothingListeningFrame(v, port, "Trying again every 2s.");
    // The test hook: the phases are read from the page's <html> data- attributes at each check.
    await frame.evaluate(() => Object.assign(document.documentElement.dataset, { fastMs: "100", fastForMs: "300", slowMs: "400" }));
    await nothingListeningFrame(v, port, "Trying again every 0.4s.");
    await Bun.sleep(1500); // several slow checks go by with nothing there, and it doesn't stop
    expect(await frame.evaluate(() => document.getElementById("status")!.textContent)).toBe("Trying again every 0.4s.");
    box = Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("<!doctype html><body>up late</body>", { headers: { "content-type": "text/html" } }) });
    await boxFrame(v, port, "up late");
  } finally {
    await v.close();
    box?.stop(true);
  }
}, 20_000);

const upPage = (text: string) => () => new Response(`<!doctype html><body>${text}</body>`, { headers: { "content-type": "text/html" } });

test.skipIf(!enabled)("the nothing-listening page doesn't check while hidden, and checks at once when shown again", async () => {
  const port = freePort();
  const v = await viewerFor("srvhidden", serverHash(port, "/", "h"));
  let box: ReturnType<typeof Bun.serve> | undefined;
  try {
    const frame = await nothingListeningFrame(v, port, "Trying again every 2s.");
    const setHidden = (hidden: boolean) => frame.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await frame.evaluate(() => Object.assign(document.documentElement.dataset, { fastMs: "100", fastForMs: "60000", slowMs: "100" }));
    await nothingListeningFrame(v, port, "Trying again every 0.1s."); // short checks are running
    await setHidden(true);
    box = Bun.serve({ port, hostname: "127.0.0.1", fetch: upPage("shown") });
    await Bun.sleep(800); // many short phases go by, unchecked
    expect(await frame.evaluate(() => document.querySelector("main p")?.textContent)).toBe(`Nothing is listening on port ${port} on this box yet.`);
    // Only a check at once can bring it back now.
    await frame.evaluate(() => Object.assign(document.documentElement.dataset, { fastMs: "60000", slowMs: "60000" }));
    await setHidden(false);
    await boxFrame(v, port, "shown");
  } finally {
    await v.close();
    box?.stop(true);
  }
}, 20_000);

test.skipIf(!enabled)("Retry on the nothing-listening page checks at once", async () => {
  const port = freePort();
  const v = await viewerFor("srvretry", serverHash(port, "/", "r"));
  let box: ReturnType<typeof Bun.serve> | undefined;
  try {
    const frame = await nothingListeningFrame(v, port, "Trying again every 2s.");
    await frame.evaluate(() => Object.assign(document.documentElement.dataset, { fastMs: "60000", slowMs: "60000" }));
    await frame.$eval("#retry", (b) => (b as HTMLElement).click()); // nothing yet: it stays, and waits a minute now
    await nothingListeningFrame(v, port, "Trying again every 60s.");
    box = Bun.serve({ port, hostname: "127.0.0.1", fetch: upPage("retried") });
    await frame.$eval("#retry", (b) => (b as HTMLElement).click());
    await boxFrame(v, port, "retried");
  } finally {
    await v.close();
    box?.stop(true);
  }
}, 20_000);

/** What the history drawer lists, pending reviews and recent artifacts, by id. */
const historyIds = (p: Page) => p.$$eval("#drawer .item", (xs) => xs.map((x) => (x as HTMLElement).dataset.id));

test.skipIf(!enabled)("a box server tab leaves to make room as a plain artifact would, and is never in history", async () => {
  const box = boxServer();
  const v = await viewerFor("srvleave");
  const srv = `server:${box.port}`;
  try {
    const show = async (slug: string, review = false) => post({ kind: "card", project: "srvleave", slug, review, payload: card });
    await show("r1", true); await waitTabs(v, ["srvleave/r1"]);
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/", "b"));
    await waitTabs(v, ["srvleave/r1", srv]);
    await show("plain1"); await waitTabs(v, ["srvleave/r1", srv, "srvleave/plain1"]);
    // Used after plain1: plain1 is the least recently used plain tab, so it goes, not the pending review.
    await v.$eval(`.tab[data-id="${srv}"]`, (t) => (t as HTMLElement).click());
    await show("plain2"); await waitTabs(v, ["srvleave/r1", srv, "srvleave/plain2"]);
    // Now the box server is: it goes, and its frame with it.
    await show("plain3"); await waitTabs(v, ["srvleave/r1", "srvleave/plain2", "srvleave/plain3"]);
    expect(await v.$$eval("iframe", (fs) => fs.map((f) => f.getAttribute("src")).filter((s) => s!.includes(".localhost")))).toEqual([]);
    // History has the artifacts that left, but never the box server.
    await v.$eval("#hist", (b) => (b as HTMLElement).click());
    expect([...new Set(await historyIds(v))].sort()).toEqual(["srvleave/plain1", "srvleave/plain2", "srvleave/plain3", "srvleave/r1"]);
    expect(((await (await fetch(`${base}/api/artifacts?project=srvleave`)).json()) as any[]).map((a) => a.id).sort())
      .toEqual(["srvleave/plain1", "srvleave/plain2", "srvleave/plain3", "srvleave/r1"]);
  } finally {
    await v.close();
    box.stop(true);
  }
}, 20_000);

test.skipIf(!enabled)("a box server tab comes back after the rebuild reload; closed, it is forgotten", async () => {
  const box = boxServer();
  const srv = `server:${box.port}`;
  await post({ kind: "card", project: "srvbuild", slug: "a", payload: card });
  // On load, from the link the client opens the viewer with.
  const v = await viewerFor("srvbuild", serverHash(box.port!, "/deep?q=1", "devbox", `http://127.0.0.1:${box.port}/deep?q=1`));
  try {
    await waitTabs(v, [srv]); // only it: not the fresh page's newest artifact
    await boxFrame(v, box.port!, "at /deep?q=1");
    await v.$eval("#hist", (b) => (b as HTMLElement).click());
    await v.$eval('#recent .item[data-id="srvbuild/a"]', (e) => (e as HTMLElement).click());
    await waitTabs(v, [srv, "srvbuild/a"]);
    await v.$eval(`.tab[data-id="${srv}"]`, (t) => (t as HTMLElement).click());
    await v.evaluate(() => { (window as any).mark = 1; });

    // Another build back (a reinstall): the page reloads, and the box server's tab is back, selected.
    const port = gw.port;
    gw.stop();
    await v.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("offline"));
    gw = startGateway({ home, port, build: "srv-build" });
    await v.waitForFunction(() => (window as any).mark === undefined && document.getElementById("status")?.textContent === "live", { timeout: 15_000 });
    await waitTabs(v, [srv, "srvbuild/a"]);
    expect(await selectedTab(v)).toBe(srv);
    expect(await tabOf(v, srv)).toEqual({ label: `devbox:${box.port}`, title: `http://127.0.0.1:${box.port}/deep?q=1`, server: true, mark: '"⚙ "' });
    await boxFrame(v, box.port!, "at /deep?q=1");

    // × closes it for good: not in history, and not back after a reload.
    await v.$eval(`.tab[data-id="${srv}"] .x`, (b) => (b as HTMLElement).click());
    await waitTabs(v, ["srvbuild/a"]);
    await v.$eval("#hist", (b) => (b as HTMLElement).click());
    expect(await historyIds(v)).toEqual(["srvbuild/a"]);
    await v.reload();
    await v.waitForFunction(() => document.getElementById("status")?.textContent === "live");
    await waitTabs(v, ["srvbuild/a"]);
  } finally {
    await v.close();
    box.stop(true);
  }
}, 45_000);

// Back, forward and refresh in a box server tab (#53): the buttons need the client's viewer preload
// (`window.shojiViewer`), which Electron main backs with each tab's own back/forward list.

/** The strip's ← → ↻: whether each is shown, and dimmed. */
const navButtons = (p: Page) => p.evaluate(() => ["back", "forward", "reload"].map((id) => {
  const b = document.getElementById("nav-" + id) as HTMLButtonElement | null;
  return { shown: !!b && b.offsetParent !== null, dimmed: !!b && b.disabled };
}));

test.skipIf(!enabled)("with no preload (a plain browser), neither a box server tab nor an artifact tab has ← → ↻", async () => {
  const box = boxServer();
  await post({ kind: "card", project: "srvnav0", slug: "a", payload: card });
  const v = await viewerFor("srvnav0");
  try {
    await waitTabs(v, ["srvnav0/a"]);
    expect((await navButtons(v)).map((b) => b.shown)).toEqual([false, false, false]);
    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/", "b"));
    await boxFrame(v, box.port!, "at /");
    expect(await selectedTab(v)).toBe(`server:${box.port}`);
    expect((await navButtons(v)).map((b) => b.shown)).toEqual([false, false, false]);
  } finally {
    await v.close();
    box.stop(true);
  }
}, 20_000);

test.skipIf(!enabled)("with the client's preload, ← → ↻ show on a box server tab only, and follow what main says about it", async () => {
  const box = boxServer();
  const other = boxServer();
  const srv = `server:${box.port}`;
  await post({ kind: "card", project: "srvnav", slug: "a", payload: card });
  const v = await browser.newPage();
  // A stand-in for client/src/preload/viewer.ts: it records the calls; main's messages are sent by hand.
  await v.evaluateOnNewDocument(() => {
    const w = window as any;
    w.navCalls = [];
    w.shojiViewer = { nav: (d: string) => w.navCalls.push(["nav", d]), select: (p: number | null) => w.navCalls.push(["select", p]), onState: (cb: unknown) => { w.navState = cb; } };
  });
  try {
    await v.goto(`${base}/?project=srvnav`);
    await v.waitForFunction(() => document.getElementById("status")?.textContent === "live");
    await waitTabs(v, ["srvnav/a"]);
    // An artifact tab: no buttons, and main is told no box server is selected.
    expect((await navButtons(v)).map((b) => b.shown)).toEqual([false, false, false]);
    expect(await v.evaluate(() => (window as any).navCalls)).toEqual([["select", null]]);

    await v.evaluate((h) => { location.hash = h; }, serverHash(box.port!, "/", "devbox"));
    await boxFrame(v, box.port!, "at /");
    // Selected: the buttons show, ← and → dimmed until main says there is somewhere to go; ↻ always on.
    expect(await navButtons(v)).toEqual([{ shown: true, dimmed: true }, { shown: true, dimmed: true }, { shown: true, dimmed: false }]);
    expect(await v.evaluate(() => (window as any).navCalls.at(-1))).toEqual(["select", box.port]);

    const gwHost = `p${box.port}.localhost:${gw.port}`;
    await v.evaluate((s) => (window as any).navState(s), { port: box.port, canBack: true, canForward: false, url: `http://${gwHost}/b?x=1` });
    expect((await navButtons(v)).map((b) => b.dimmed)).toEqual([false, true, false]);
    // The tooltip follows the page the tab is on, as the box would name it.
    expect((await tabOf(v, srv)).title).toBe(`http://localhost:${box.port}/b?x=1`);
    // A click on a button asks main; a dimmed one doesn't.
    for (const id of ["back", "forward", "reload"]) await v.$eval("#nav-" + id, (b) => (b as HTMLElement).click());
    expect((await v.evaluate(() => (window as any).navCalls)).slice(-2)).toEqual([["nav", "back"], ["nav", "reload"]]);
    await v.evaluate((s) => (window as any).navState(s), { port: box.port, canBack: false, canForward: true, url: `http://${gwHost}/` });
    expect((await navButtons(v)).map((b) => b.dimmed)).toEqual([true, false, false]);
    await v.$eval("#nav-forward", (b) => (b as HTMLElement).click());
    expect(await v.evaluate(() => (window as any).navCalls.at(-1))).toEqual(["nav", "forward"]);

    // What main says about another tab's port leaves the buttons alone.
    await v.evaluate((h) => { location.hash = h; }, serverHash(other.port!, "/", "devbox"));
    await boxFrame(v, other.port!, "at /");
    expect((await navButtons(v)).map((b) => b.dimmed)).toEqual([true, true, false]);
    await v.evaluate((s) => (window as any).navState(s), { port: box.port, canBack: true, canForward: true, url: `http://${gwHost}/c` });
    expect((await navButtons(v)).map((b) => b.dimmed)).toEqual([true, true, false]);
    await v.$eval(`.tab[data-id="${srv}"]`, (t) => (t as HTMLElement).click());
    expect((await navButtons(v)).map((b) => b.dimmed)).toEqual([false, false, false]);

    // Back on the artifact: hidden again, and main told.
    await v.$eval('.tab[data-id="srvnav/a"]', (t) => (t as HTMLElement).click());
    expect((await navButtons(v)).map((b) => b.shown)).toEqual([false, false, false]);
    expect(await v.evaluate(() => (window as any).navCalls.at(-1))).toEqual(["select", null]);

    // A reload (as after a new gateway build) reopens the tab at the page it was on, not the link's path.
    await v.$eval(`.tab[data-id="${srv}"]`, (t) => (t as HTMLElement).click());
    await v.reload();
    await v.waitForFunction(() => document.getElementById("status")?.textContent === "live");
    await boxFrame(v, box.port!, "at /c");
    expect((await tabOf(v, srv)).title).toBe(`http://localhost:${box.port}/c`);
    expect(await v.evaluate(() => (window as any).navCalls)).toContainEqual(["select", box.port]);
  } finally {
    await v.close();
    box.stop(true);
    other.stop(true);
  }
}, 30_000);
