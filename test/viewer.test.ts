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
  page = await browser.newPage();
  await page.goto(base + "/");
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "live");
}, 30_000); // a cold Chrome start on CI runners can exceed the 5 s default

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

async function artifactFrame(): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    const f = page.frames().find((f) => f.url().includes("/a/"));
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
