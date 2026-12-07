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

const card = {
  title: "Pick a queue",
  options: [{ key: "A", label: "SQLite" }, { key: "B", label: "Postgres" }],
  recommend: "B",
};

test.skipIf(!enabled)("following a new review and clicking Pick delivers the answer to the waiting agent", async () => {
  const { rid } = await post({ kind: "card", project: "api", slug: "queue", review: true, payload: card });
  const waiter = fetch(`${base}/api/reviews/${rid}/wait?timeout=10`).then((r) => r.json());

  const frame = await artifactFrame(); // follow mode switched to it
  // Nothing in the shell may cover the frame, or real clicks never reach it.
  expect(await page.evaluate(() => {
    const r = document.querySelector("main")!.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.id;
  })).toBe("frame");
  // DOM click: CDP mouse events don't reach sandboxed (out-of-process) iframes in headless Chromium.
  await frame.$eval('button.pick[data-key="B"]', (b) => (b as HTMLButtonElement).click());

  expect(await waiter).toEqual({ rid, state: "answered", answer: { pick: "B", label: "Postgres" } });
  await frame.waitForFunction(() => document.getElementById("done")?.textContent?.includes("Answered"));
  await page.waitForFunction(() => document.getElementById("pending")?.textContent === "none");
  // The recent entry shows the answer, so answered cards are recognisable without opening them.
  await page.waitForFunction(() => document.querySelector('#recent .item[data-id="api/queue"] .badge')?.textContent === "✓ B Postgres");

  // Reopening the answered card from the sidebar shows it locked with the answer, not live buttons.
  await post({ kind: "card", project: "api", slug: "other", payload: card });
  await page.waitForFunction(() => document.getElementById("frame")?.getAttribute("src")?.includes("/other/"));
  await page.$eval('#recent .item[data-id="api/queue"]', (e) => (e as HTMLElement).click());
  await page.waitForFunction(() => document.getElementById("frame")?.getAttribute("src")?.includes("/queue/"));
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
  await Bun.sleep(500);
  const r = (await (await fetch(`${base}/api/reviews/${rid}`)).json()) as any;
  expect(r.state).toBe("pending");
}, 15_000);

test.skipIf(!enabled)("an answer clicked while the gateway is down is sent once it is back", async () => {
  const { rid } = await post({ kind: "card", project: "api", slug: "offline", review: true, payload: card });
  await page.waitForFunction(() => document.getElementById("frame")?.getAttribute("src")?.includes("/offline/"));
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
  await page.waitForFunction(() => document.getElementById("frame")?.getAttribute("src")?.includes("/outage/"));
  await artifactFrame("/outage/");
  const port = gw.port;
  gw.stop();
  await page.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("offline"));
  // What the window shows when the tunnel is gone: the frame navigates and gets "refused to connect".
  await page.evaluate(() => { const f = document.getElementById("frame") as HTMLIFrameElement; f.src = f.src; });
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
    await web.waitForFunction(() => document.getElementById("frame")?.getAttribute("src")?.includes("/web/mine/"));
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
    expect(web.url()).toBe(base + "/?project=web");    await web.waitForFunction(() => document.getElementById("frame")?.getAttribute("src")?.includes("/web/rebuilt/"));
    expect(await web.evaluate(() => document.documentElement.innerHTML.includes('const BUILD = "next-build"'))).toBe(true);
  } finally {
    await web.close();
  }
}, 45_000);
