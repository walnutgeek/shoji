import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startGateway, type Gateway } from "../src/gateway";

let home: string;
let gw: Gateway;
let base: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "shoji-test-"));
  gw = startGateway({ home, port: 0 });
  base = `http://127.0.0.1:${gw.port}`;
});

afterEach(() => {
  gw.stop();
  rmSync(home, { recursive: true, force: true });
});

const card = {
  title: "Storage for job queue",
  context: "We need a durable queue.",
  options: [
    { key: "A", label: "SQLite", summary: "embedded" },
    { key: "B", label: "Postgres", summary: "server" },
  ],
  recommend: "B",
  why: "Already running Postgres.",
};

async function post(path: string, body: unknown) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

test("health endpoint reports ok", async () => {
  const res = await fetch(base + "/api/health");
  expect(await res.json()).toEqual({ ok: true, home });
});

test("a card review is pending until answered, then the waiter gets the answer", async () => {
  const created = await post("/api/artifacts", {
    kind: "card", project: "api", slug: "storage", review: true, payload: card,
  });
  expect(created.status).toBe(201);
  const rid = created.json.rid as string;
  expect(rid).toMatch(/^r\d+$/);

  const pending = await (await fetch(base + "/api/reviews?state=pending")).json() as any[];
  expect(pending.map((r) => r.rid)).toEqual([rid]);

  const waiter = fetch(`${base}/api/reviews/${rid}/wait?timeout=5`).then((r) => r.json());
  const answered = await post(`/api/reviews/${rid}/answer`, { pick: "B", comment: "go" });
  expect(answered.status).toBe(200);

  expect(await waiter).toEqual({
    rid, state: "answered", answer: { pick: "B", label: "Postgres", comment: "go" },
  });
  const after = await (await fetch(base + "/api/reviews?state=pending")).json() as any[];
  expect(after).toEqual([]);
});

test("waiting on an unanswered review times out as pending", async () => {
  const { json } = await post("/api/artifacts", {
    kind: "card", project: "api", slug: "storage", review: true, payload: card,
  });
  const res = await (await fetch(`${base}/api/reviews/${json.rid}/wait?timeout=0.2`)).json();
  expect(res).toEqual({ rid: json.rid, state: "pending" });
});

test("re-showing the same slug adds a version and serves the rendered card", async () => {
  const v1 = await post("/api/artifacts", { kind: "card", project: "api", slug: "storage", payload: card });
  const v2 = await post("/api/artifacts", {
    kind: "card", project: "api", slug: "storage", payload: { ...card, title: "Storage, revised" },
  });
  expect(v1.json.version).toBe(1);
  expect(v2.json.version).toBe(2);
  expect(v2.json.id).toBe(v1.json.id);

  const html = await (await fetch(base + v2.json.url)).text();
  expect(html).toContain("Storage, revised");
  expect(html).toContain("Postgres");
});

test("reviews survive a gateway restart", async () => {
  const { json } = await post("/api/artifacts", {
    kind: "card", project: "api", slug: "storage", review: true, payload: card,
  });
  gw.stop();
  gw = startGateway({ home, port: 0 });
  base = `http://127.0.0.1:${gw.port}`;
  const pending = await (await fetch(base + "/api/reviews?state=pending")).json() as any[];
  expect(pending.map((r) => r.rid)).toEqual([json.rid]);
});

test("showing a slug again supersedes its unanswered review and releases the waiter", async () => {
  const first = await post("/api/artifacts", { kind: "card", project: "api", slug: "q", review: true, payload: card });
  const waiter = fetch(`${base}/api/reviews/${first.json.rid}/wait?timeout=10`).then((r) => r.json());
  const second = await post("/api/artifacts", { kind: "card", project: "api", slug: "q", review: true, payload: card });

  expect(await waiter).toEqual({
    rid: first.json.rid, state: "superseded", artifact: "api/q", superseded_by: { version: 2, rid: second.json.rid },
  });
  const old = await post(`/api/reviews/${first.json.rid}/answer`, { pick: "A" });
  expect(old.status).toBe(409);
  const pending = (await (await fetch(`${base}/api/reviews?state=pending`)).json()) as any[];
  expect(pending.map((r) => r.rid)).toEqual([second.json.rid]);
});

test("a gateway closes stale reviews left by an older version on start", async () => {
  const first = await post("/api/artifacts", { kind: "card", project: "api", slug: "q", review: true, payload: card });
  gw.stop();
  // An older gateway added v2 without superseding v1's review.
  const { Store } = await import("../src/store");
  new Store(home).addVersion({ project: "api", slug: "q", kind: "card", title: "t", agent: "" }, () => {});
  gw = startGateway({ home, port: 0 });
  base = `http://127.0.0.1:${gw.port}`;
  const r = (await (await fetch(`${base}/api/reviews/${first.json.rid}`)).json()) as any;
  expect(r.state).toBe("superseded");
});

// ---- nudge, with a scripted herdr ----

function fakeHerdr(states: string[], terminal = "term_1") {
  const prompts: string[] = [];
  let i = 0;
  const run = async (_socket: string, args: string[]) => {
    if (args[1] === "get") {
      const s = states[Math.min(i++, states.length - 1)]!;
      return s === "gone" ? { ok: false, json: null }
        : { ok: true, json: { result: { agent: { agent_status: s, terminal_id: terminal } } } };
    }
    prompts.push(`${args[2]} ${args[3]}`);
    return { ok: true, json: { result: {} } };
  };
  return { run, prompts };
}

const target = { pane: "w1:p1", terminal: "term_1", socket: "/tmp/h.sock" };

async function nudgeGateway(states: string[], terminal?: string) {
  gw.stop();
  const fake = fakeHerdr(states, terminal);
  gw = startGateway({ home, port: 0, nudge: { run: fake.run, everyMs: 20, graceMs: 50, maxMs: 5000 } });
  base = `http://127.0.0.1:${gw.port}`;
  const { json } = await post("/api/artifacts", { kind: "card", project: "api", slug: "n", review: true, payload: card, herdr: target });
  return { ...fake, rid: json.rid as string };
}
const review = async (rid: string) => (await (await fetch(`${base}/api/reviews/${rid}`)).json()) as any;
async function settled(rid: string) {
  const { Store } = await import("../src/store");
  for (let i = 0; i < 100; i++) { const r = new Store(home).review(rid); if (r?.nudge) return r.nudge; await Bun.sleep(20); }
  throw new Error("nudge never finished");
}

test("an unawaited answer is typed into the pane after the agent finishes working", async () => {
  const h = await nudgeGateway(["working", "working", "idle"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("sent");
  expect(h.prompts).toEqual([`w1:p1 shoji: ${h.rid} answered — run: show --await ${h.rid}`]);
});

test("no nudge when an agent was awaiting the answer", async () => {
  const h = await nudgeGateway(["idle"]);
  const waiter = fetch(`${base}/api/reviews/${h.rid}/wait?timeout=5`);
  await Bun.sleep(50);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  await waiter;
  await Bun.sleep(200);
  expect(h.prompts).toEqual([]);
});

test("no nudge when the agent awaits during the grace period", async () => {
  const h = await nudgeGateway(["idle"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  await fetch(`${base}/api/reviews/${h.rid}/wait?timeout=1`);
  expect(await settled(h.rid)).toBe("delivered");
  expect(h.prompts).toEqual([]);
});

test("no nudge into a pane that now runs a different terminal", async () => {
  const h = await nudgeGateway(["idle"], "term_other");
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("gone");
  expect(h.prompts).toEqual([]);
});

test("a killed --await does not count as listening", async () => {
  const h = await nudgeGateway(["idle"]);
  const ac = new AbortController();
  fetch(`${base}/api/reviews/${h.rid}/wait?timeout=5`, { signal: ac.signal }).catch(() => {});
  await Bun.sleep(50);
  ac.abort();
  await Bun.sleep(50);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("sent");
});

test("a request cannot choose the program the gateway runs", async () => {
  const { json } = await post("/api/artifacts", {
    kind: "card", project: "api", slug: "x", review: true, payload: card, herdr: { ...target, bin: "/tmp/evil" },
  });
  const { Store } = await import("../src/store");
  expect(new Store(home).review(json.rid)!.herdr).toEqual(target);
});

test("artifacts and reviews can be listed for one project (a space's viewer tile)", async () => {
  const a = await post("/api/artifacts", { kind: "card", project: "api", slug: "storage", review: true, payload: card });
  const b = await post("/api/artifacts", { kind: "card", project: "web", slug: "theme", review: true, payload: card });
  const arts = async (q: string) => ((await (await fetch(`${base}/api/artifacts${q}`)).json()) as any[]).map((x) => x.id).sort();
  const revs = async (q: string) => ((await (await fetch(`${base}/api/reviews${q}`)).json()) as any[]).map((x) => x.rid).sort();
  expect(await arts("")).toEqual(["api/storage", "web/theme"]);
  expect(await arts("?project=api")).toEqual(["api/storage"]);
  expect(await arts("?project=nothing")).toEqual([]);
  expect(await revs("?project=web")).toEqual([b.json.rid]);
  expect(await revs("?state=pending&project=api")).toEqual([a.json.rid]);
  expect(await revs("?state=answered&project=api")).toEqual([]);
});
