import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT_SANDBOX, startGateway, type Gateway } from "../src/gateway";
import type { HcApi } from "../src/nudge";
import { BUILD_ID } from "../src/build";
import { shellHtml } from "../src/viewer/shell";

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

test("health endpoint reports ok, its home, build and pid", async () => {
  const res = await fetch(base + "/api/health");
  expect(await res.json()).toEqual({ ok: true, home, build: BUILD_ID, pid: process.pid });
});

test("the shell page carries the build it was served by, to notice a new gateway on reconnect", async () => {
  const other = startGateway({ home, port: 0, build: "b-test-7" });
  try {
    expect((await (await fetch(`http://127.0.0.1:${other.port}/api/health`)).json()).build).toBe("b-test-7");
    const html = await (await fetch(`http://127.0.0.1:${other.port}/`)).text();
    expect(html).toContain('const BUILD = "b-test-7"');
  } finally { other.stop(); }
});

test("the build goes into the page's script as a literal that can't end it", () => {
  expect(shellHtml(null)).toContain("const BUILD = null;");
  const page = shellHtml("x</script><b>");
  expect(page).toContain('const BUILD = "x\\u003c/script>\\u003cb>";');
  expect(page.match(/<\/script>/g)).toHaveLength(1);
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

describe("only the shell page can answer a review (#51)", () => {
  let rid: string;
  beforeEach(async () => {
    rid = (await post("/api/artifacts", { kind: "card", project: "api", slug: "guard", review: true, payload: card })).json.rid;
  });
  const answer = (headers: Record<string, string>, body = JSON.stringify({ pick: "A" })) =>
    fetch(`${base}/api/reviews/${rid}/answer`, { method: "POST", headers, body });
  const state = async () => ((await (await fetch(`${base}/api/reviews/${rid}`)).json()) as any).state;

  test("an answer from the gateway's own origin, in JSON, is accepted", async () => {
    const res = await answer({ origin: base, "content-type": "application/json; charset=utf-8" });
    expect(res.status).toBe(200);
    expect(await state()).toBe("answered");
  });

  test("the own origin is the host the request came in on, as through a forwarded port", async () => {
    const res = await answer({ host: "localhost:7777", origin: "http://localhost:7777", "content-type": "application/json" });
    expect(res.status).toBe(200);
  });

  test("a page rebound by DNS to the gateway's port (its own Host, its own Origin) gets 403", async () => {
    for (const host of [`evil.example:${gw.port}`, `192.168.1.5:${gw.port}`, `p5173.example:${gw.port}`]) {
      const res = await answer({ host, origin: `http://${host}`, "content-type": "application/json" });
      expect([host, res.status]).toEqual([host, 403]);
    }
    expect(await state()).toBe("pending");
  });

  test("a loopback Host of any spelling answers: 127.0.0.1, localhost, [::1]", async () => {
    for (const host of [`127.0.0.1:${gw.port}`, "LOCALHOST:7777", "[::1]:7777"]) {
      const res = await answer({ host, origin: new URL(`http://${host}`).origin, "content-type": "application/json", "x-try": host });
      expect([host, res.status === 200 || res.status === 409]).toEqual([host, true]); // 409: answered by an earlier spelling
    }
  });

  test("a foreign origin gets 403 and the review stays pending", async () => {
    for (const origin of [`http://p5173.localhost:${gw.port}`, "http://localhost:5173", "https://evil.example", "null",
      `https://127.0.0.1:${gw.port}`, `http://localhost:${gw.port}`]) {
      const res = await answer({ origin, "content-type": "application/json" });
      expect([origin, res.status]).toEqual([origin, 403]);
    }
    expect(await state()).toBe("pending");
  });

  test("a body that isn't JSON by its content type gets 4xx, even from the own origin", async () => {
    for (const headers of <Record<string, string>[]>[{ "content-type": "text/plain" }, { origin: base, "content-type": "text/plain;charset=UTF-8" },
      { origin: base, "content-type": "application/x-www-form-urlencoded" }, { origin: base }]) {
      const res = await answer(headers);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    expect(await state()).toBe("pending");
  });

  test("a client that isn't a browser (no Origin), in JSON, still answers", async () => {
    const res = await answer({ "content-type": "application/json" });
    expect(res.status).toBe(200);
    expect(await state()).toBe("answered");
  });
});

describe("an artifact never runs with the gateway's origin, and only the shell or a client makes one", () => {
  test("every artifact response is a CSP sandbox without allow-same-origin", async () => {
    const { json } = await post("/api/artifacts", { kind: "card", project: "api", slug: "csp", payload: card });
    const res = await fetch(base + json.url);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/^sandbox( |$)/);
    expect(csp).toContain("allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    // The same flags as an artifact tab's frame in the shell page.
    expect(shellHtml("v")).toContain(`"${ARTIFACT_SANDBOX}"`);
  });

  test("making an artifact has the answer's guard: a foreign Origin, a Host that isn't loopback, or a body that isn't JSON is refused", async () => {
    const body = JSON.stringify({ kind: "card", project: "api", slug: "guarded", payload: card });
    const make = (headers: Record<string, string>) => fetch(base + "/api/artifacts", { method: "POST", headers, body });
    expect((await make({ origin: `http://p5173.localhost:${gw.port}`, "content-type": "application/json" })).status).toBe(403);
    expect((await make({ host: `evil.example:${gw.port}`, origin: `http://evil.example:${gw.port}`, "content-type": "application/json" })).status).toBe(403);
    expect((await make({ "content-type": "text/plain" })).status).toBe(415);
    expect((await (await fetch(base + "/api/artifacts")).json() as any[]).some((a) => a.slug === "guarded")).toBe(false);
    expect((await make({ "content-type": "application/json" })).status).toBe(201);
    expect((await make({ origin: base, "content-type": "application/json" })).status).toBe(201);
  });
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

// ---- nudge over hc, with a scripted hc ----

/**
 * A fake hc: `follow` plays `script` (status words; "gone" ends the terminal, "drop" ends the
 * stream as a core restart does, and the next `follow` carries on), `stepMs` apart. `send` behaves
 * as hc's does for the current status: blocked refuses, `--if idle` refuses anything but idle.
 */
function fakeHc(script: string[], stepMs = 30) {
  const sends: { terminal: string; text: string; ifIdle: boolean }[] = [];
  let i = 0;
  let follows = 0;
  let current: string | null = null;
  const hc: HcApi = {
    async follow(_t, on, signal) {
      follows++;
      while (i < script.length && !signal.aborted) {
        const s = script[i++]!;
        if (s === "gone") { on({ kind: "gone" }); return "gone"; }
        if (s === "drop") return "ended";
        current = s;
        on({ kind: "status", state: s });
        await Bun.sleep(stepMs);
      }
      await new Promise((r) => signal.aborted ? r(null) : signal.addEventListener("abort", r));
      return "ended";
    },
    async send(t, text, ifIdle) {
      if (current === "blocked" || (ifIdle && current !== "idle")) return "busy";
      sends.push({ terminal: t.terminal, text, ifIdle });
      return "sent";
    },
  };
  return { hc, sends, follows: () => follows };
}

const hcTarget = { terminal: "t7", socket: "/tmp/hc-test/scratch.sock" };

async function hcGateway(script: string[], body: Record<string, unknown> = { hc: hcTarget }) {
  gw.stop();
  const fake = fakeHc(script);
  const herdr = fakeHerdr(["idle"]);
  gw = startGateway({ home, port: 0, nudge: { hc: fake.hc, run: herdr.run, everyMs: 20, graceMs: 50, maxMs: 5000 } });
  base = `http://127.0.0.1:${gw.port}`;
  const { json } = await post("/api/artifacts", { kind: "card", project: "api", slug: "n", review: true, payload: card, ...body });
  return { ...fake, herdrPrompts: herdr.prompts, rid: json.rid as string };
}

test("hc: an unawaited answer is sent into the terminal once it reports idle, with --if idle", async () => {
  const h = await hcGateway(["working", "working", "idle"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("sent");
  expect(h.sends).toEqual([{ terminal: "t7", text: `shoji: ${h.rid} answered — run: show --await ${h.rid}`, ifIdle: true }]);
});

test("hc: done ends a turn too, and is sent without --if (hc has no --if done)", async () => {
  const h = await hcGateway(["working", "done"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("sent");
  expect(h.sends.map((s) => s.ifIdle)).toEqual([false]);
});

test("hc: nothing is sent while blocked; the next idle gets it", async () => {
  const h = await hcGateway(["working", "blocked", "blocked", "working", "idle"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("sent");
  expect(h.sends).toHaveLength(1);
});

test("hc: no nudge when an agent was awaiting the answer", async () => {
  const h = await hcGateway(["idle"]);
  const waiter = fetch(`${base}/api/reviews/${h.rid}/wait?timeout=5`);
  await Bun.sleep(50);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  await waiter;
  await Bun.sleep(200);
  expect(h.sends).toEqual([]);
  expect(h.follows()).toBe(0);
});

test("hc: no nudge when the agent fetches the answer itself before it goes idle", async () => {
  const h = await hcGateway(["working", "working", "working", "working", "working", "working", "working", "working", "idle"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  await Bun.sleep(100); // past the grace period, following the terminal
  expect(h.follows()).toBe(1);
  await fetch(`${base}/api/reviews/${h.rid}/wait?timeout=1`);
  expect(await settled(h.rid)).toBe("delivered");
  await Bun.sleep(200);
  expect(h.sends).toEqual([]);
});

test("hc: no nudge into a terminal that is gone", async () => {
  const h = await hcGateway(["working", "gone"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("gone");
  expect(h.sends).toEqual([]);
});

test("hc: a dropped event stream (core restart) is followed again", async () => {
  const h = await hcGateway(["working", "drop", "idle"]);
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("sent");
  expect(h.follows()).toBe(2);
});

test("hc: an hc terminal wins over a herdr pane on the same review", async () => {
  const h = await hcGateway(["idle"], { hc: hcTarget, herdr: target });
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  expect(await settled(h.rid)).toBe("sent");
  expect(h.sends).toHaveLength(1);
  expect(h.herdrPrompts).toEqual([]);
});

test("hc: an answer left undelivered by a stopped gateway is nudged by the next one", async () => {
  const h = await hcGateway(["working"]); // never idle under this gateway
  await post(`/api/reviews/${h.rid}/answer`, { pick: "A" });
  await Bun.sleep(100);
  gw.stop();
  const { Store } = await import("../src/store");
  expect(new Store(home).review(h.rid)!.nudge).toBeUndefined(); // stopping isn't an outcome
  const next = fakeHc(["idle"]);
  gw = startGateway({ home, port: 0, nudge: { hc: next.hc, everyMs: 20, graceMs: 10, maxMs: 5000 } });
  base = `http://127.0.0.1:${gw.port}`;
  expect(await settled(h.rid)).toBe("sent");
  expect(next.sends).toHaveLength(1);
});

test("hc: a request cannot smuggle a program, flags or a shell into the hc target", async () => {
  const stored = async (hc: unknown) => {
    const { json } = await post("/api/artifacts", { kind: "card", project: "api", slug: "x", review: true, payload: card, hc });
    const { Store } = await import("../src/store");
    return new Store(home).review(json.rid)!.hc;
  };
  expect(await stored({ ...hcTarget, bin: "/tmp/evil" })).toEqual(hcTarget);
  expect(await stored({ terminal: "t12b", socket: "/run/user/1000/herdr-core/default.sock" }))
    .toEqual({ terminal: "t12b", socket: "/run/user/1000/herdr-core/default.sock" });
  for (const terminal of ["--force", "t1; rm -rf ~", "t1 --force", "shoji-gateway", "t", "t1\n", "T1", 7, "t".padEnd(40, "1")])
    expect(await stored({ ...hcTarget, terminal })).toBeUndefined();
  for (const socket of ["relative.sock", "/tmp/a\nb.sock", "/" + "x".repeat(200), 5, ""])
    expect(await stored({ ...hcTarget, socket })).toBeUndefined();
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
