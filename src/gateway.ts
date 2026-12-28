// The per-box gateway: stores artifacts, renders kit templates, queues reviews, serves the viewer shell,
// and proxies box servers: a request whose Host is p<port>.localhost goes to the box's loopback <port>
// (box-server.ts, ADR 0007). Every other host gets the routes below.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { Store, copyInto, slugify, type ArtifactMeta, type Kind, type Review } from "./store";
import { renderCard, validateCard } from "./templates/card";
import { renderDiff, validateDiff } from "./templates/diff";
import { isMarkdown, markdownTitle, renderMarkdown } from "./templates/markdown";
import { shellHtml } from "./viewer/shell";
import { BUILD_ID } from "./build";
import { boxServerPort, boxSocketHandlers, proxyBoxServer, type BoxSocket } from "./box-server";
import { hcBin, hcRunner, herdrBin, herdrRunner, nudge, nudgeHc, validHcTarget, validTarget, type HcApi, type HerdrRun } from "./nudge";

export interface Gateway {
  port: number;
  stop(): void;
}

interface CreateBody {
  kind: Kind;
  project: string;
  slug?: string;
  title?: string;
  agent?: string;
  review?: boolean;
  payload?: any; // card / diff input (diff with `patch` already resolved)
  source?: string; // page: path on this machine to copy
  herdr?: unknown; // the calling agent's herdr pane, see nudge.ts
  hc?: unknown; // the calling agent's hc terminal and its core's socket, see nudge.ts
}

export interface NudgeOptions {
  run?: HerdrRun;    // default: the herdr binary this gateway resolves (never one from a request)
  hc?: HcApi;        // default: the hc binary this gateway resolves (never one from a request)
  everyMs?: number;  // how often to check the agent's state
  graceMs?: number;  // wait before the first check, for an agent about to `--await` again
  maxMs?: number;    // give up after this long
}

type Event = { type: "artifact"; artifact: ArtifactMeta } | { type: "review"; review: Review };

const json = (data: unknown, status = 200) => Response.json(data, { status });

export function startGateway(opts: { home: string; port: number; hostname?: string; nudge?: NudgeOptions | false; build?: string }): Gateway {
  const store = new Store(opts.home);
  const build = opts.build ?? BUILD_ID;
  // The page knows which build served it, so after a reconnect it can tell a replaced gateway.
  const shellPage = shellHtml(build);
  const nudgeOpts = opts.nudge === false ? undefined : {
    run: opts.nudge?.run ?? herdrRunner(herdrBin()),
    hc: opts.nudge?.hc ?? hcRunner(hcBin()),
    everyMs: opts.nudge?.everyMs ?? 3000, graceMs: opts.nudge?.graceMs ?? 2000, maxMs: opts.nudge?.maxMs ?? 6 * 3600_000,
  };
  const waiters = new Map<string, Set<(r: Review) => void>>();
  const feeds = new Set<ReadableStreamDefaultController<string>>();

  function emit(ev: Event) {
    const line = `data: ${JSON.stringify(ev)}\n\n`;
    for (const c of feeds) {
      try { c.enqueue(line); } catch { feeds.delete(c); }
    }
  }

  function finish(done: Review) {
    store.saveReview(done);
    for (const w of waiters.get(done.rid) ?? []) w(done);
    waiters.delete(done.rid);
    emit({ type: "review", review: done });
  }

  // A pending review belongs to one version; once the artifact is shown again it can no longer be
  // answered (the viewer shows the new version), so close it and release anyone awaiting it.
  function supersedeStale(artifact?: string) {
    for (const r of store.reviews("pending")) {
      if (artifact && r.artifact !== artifact) continue;
      const [project, slug] = r.artifact.split("/") as [string, string];
      const meta = store.get(project, slug);
      if (!meta || meta.versions <= r.version) continue;
      finish({ ...r, state: "superseded", superseded_by: { version: meta.versions, rid: meta.rid ?? null } });
    }
  }
  supersedeStale(); // reviews left stale by gateways from before this rule

  // Ends hc nudges (and their `hc events` processes) when the gateway stops. An outcome isn't
  // saved then, so the next gateway resumes the nudge.
  const stopping = new AbortController();
  function startNudge(r: Review) {
    if (!nudgeOpts || !(r.hc || r.herdr)) return;
    const delivered = () => !!store.review(r.rid)?.delivered;
    // An agent in an hc terminal has both when hc's core was started from a herdr pane (the pane's
    // HERDR_* reach every terminal); hc's are then the agent's own, so hc wins. `show` records only one.
    const run = r.hc
      ? nudgeHc({ ...nudgeOpts, target: r.hc, rid: r.rid, delivered, signal: stopping.signal })
      : nudge({ ...nudgeOpts, target: r.herdr!, rid: r.rid, delivered });
    run
      .then((outcome) => {
        if (stopping.signal.aborted) return;
        const cur = store.review(r.rid);
        if (cur) store.saveReview({ ...cur, nudge: outcome });
      })
      .catch((e) => console.error(`nudge ${r.rid}:`, e));
  }
  // Answers that arrived while a previous gateway was running and were never picked up.
  for (const r of store.reviews("answered")) if (!r.delivered && !r.nudge && (r.hc || r.herdr)) startNudge(r);

  function create(b: CreateBody): Response {
    if (!b || !["card", "diff", "page"].includes(b.kind)) return json({ error: "kind must be card, diff or page" }, 400);
    if (b.review && b.kind === "page") return json({ error: "pages cannot be reviews; use card or diff" }, 400);
    let render: (vdir: string, rid?: string) => void;
    let title: string;
    let options: Review["options"];
    try {
      if (b.kind === "card") {
        const card = validateCard(b.payload);
        title = card.title;
        options = card.options.map((o) => ({ key: o.key, label: o.label }));
        render = (vdir, rid) => writeFileSync(`${vdir}/index.html`, renderCard(card, rid));
      } else if (b.kind === "diff") {
        const diff = validateDiff(b.payload);
        title = diff.title;
        render = (vdir, rid) => writeFileSync(`${vdir}/index.html`, renderDiff(diff, rid));
      } else {
        if (!b.source) throw new Error("page: source path is required");
        const src = b.source;
        if (isMarkdown(src) && statSync(src).isFile()) {
          // A markdown file is rendered, not copied: its relative links and images don't come along.
          const text = readFileSync(src, "utf8");
          title = b.title ?? markdownTitle(text) ?? src.split("/").pop()!;
          const t = title;
          render = (vdir) => writeFileSync(`${vdir}/index.html`, renderMarkdown(text, t));
        } else {
          title = b.title ?? src.split("/").filter(Boolean).pop()!;
          render = (vdir) => copyInto(src, vdir);
        }
      }
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
    const rid = b.review ? store.nextRid() : undefined;
    let meta: ArtifactMeta;
    try {
      meta = store.addVersion(
        { project: b.project, slug: b.slug ?? slugify(b.title ?? title), kind: b.kind, title: b.title ?? title, agent: b.agent ?? "" },
        (vdir) => render(vdir, rid),
      );
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
    if (rid) {
      const review: Review = {
        rid, artifact: meta.id, version: meta.versions, kind: b.kind, title: meta.title,
        project: meta.project, agent: meta.agent, created: new Date().toISOString(), state: "pending", options,
        herdr: validTarget(b.herdr),
        hc: validHcTarget(b.hc),
      };
      store.saveReview(review);
      meta.rid = rid;
      store.saveMeta(meta);
      emit({ type: "review", review });
    }
    supersedeStale(meta.id);
    emit({ type: "artifact", artifact: meta });
    return json({ id: meta.id, version: meta.versions, url: urlOf(meta), rid }, 201);
  }

  function answer(rid: string, body: any): Response {
    const r = store.review(rid);
    if (!r) return json({ error: `no review ${rid}` }, 404);
    if (r.state === "answered") return json({ error: `${rid} is already answered` }, 409);
    if (r.state === "superseded") return json({ error: `${rid} was replaced by v${r.superseded_by?.version}` }, 409);
    let a: Record<string, unknown>;
    if (r.kind === "card") {
      const pick = body?.pick ?? null;
      const opt = r.options?.find((o) => o.key === pick);
      if (pick !== null && !opt) return json({ error: `unknown option ${pick}` }, 400);
      if (pick === null && !body?.comment) return json({ error: "answer needs a pick or a comment" }, 400);
      a = { pick, label: opt?.label ?? null, ...(body?.comment ? { comment: String(body.comment) } : {}) };
    } else {
      if (!["approve", "changes"].includes(body?.verdict)) return json({ error: "verdict must be approve or changes" }, 400);
      a = { verdict: body.verdict, comments: Array.isArray(body.comments) ? body.comments : [] };
    }
    const listening = (waiters.get(rid)?.size ?? 0) > 0;
    const done: Review = { ...r, state: "answered", answer: a, answered: new Date().toISOString(), delivered: listening };
    finish(done);
    if (!listening) startNudge(done);
    return json(publicReview(done));
  }

  async function wait(rid: string, timeoutSec: number, signal?: AbortSignal): Promise<Response> {
    const r = store.review(rid);
    if (!r) return json({ error: `no review ${rid}` }, 404);
    if (r.state === "answered" && !r.delivered) store.saveReview({ ...r, delivered: true });
    if (r.state !== "pending") return json(publicReview(r));
    const result = await new Promise<Review | null>((resolve) => {
      const set = waiters.get(rid) ?? new Set();
      waiters.set(rid, set);
      const fn = (rv: Review) => { clearTimeout(t); resolve(rv); };
      const t = setTimeout(() => { set.delete(fn); resolve(null); }, Math.max(0, timeoutSec) * 1000);
      set.add(fn);
      // A killed `show --await` no longer counts as listening, so the answer gets nudged instead.
      signal?.addEventListener("abort", () => { clearTimeout(t); set.delete(fn); resolve(null); });
    });
    return json(result ? publicReview(result) : { rid, state: "pending" });
  }

  const server = Bun.serve<BoxSocket>({
    port: opts.port,
    hostname: opts.hostname ?? "127.0.0.1",
    idleTimeout: 0, // long polls and the SSE feed stay open
    websocket: boxSocketHandlers,
    async fetch(req, srv) {
      // A box server's host name is the proxy's, whatever the path (see box-server.ts).
      const boxPort = boxServerPort(req.headers.get("host"));
      if (boxPort === "bad") return new Response("a box server's port is 1-65535\n", { status: 400 });
      if (boxPort !== null) return proxyBoxServer(req, boxPort, srv);
      const url = new URL(req.url);
      const p = url.pathname;
      if (p === "/") return new Response(shellPage, { headers: { "content-type": "text/html; charset=utf-8" } });
      // `home` tells a gateway starting up whether the one already on its port shares its store;
      // `build` whether it runs the same code (see build.ts), and `pid` which process to stop if not.
      if (p === "/api/health") return json({ ok: true, home: opts.home, build, pid: process.pid });
      if (p === "/api/artifacts" && req.method === "POST") return writeGuard(req) ?? create(await req.json().catch(() => null) as CreateBody);
      // `?project=` lists one project's only: a space's viewer tile shows its own project.
      const project = url.searchParams.get("project");
      const ofProject = (x: { project: string }) => project === null || x.project === project;
      if (p === "/api/artifacts") return json(store.list().filter(ofProject).map((m) => ({ ...m, url: urlOf(m) })));
      if (p === "/api/reviews") {
        const state = url.searchParams.get("state") as Review["state"] | null;
        return json(store.reviews(state ?? undefined).filter(ofProject).map(({ options, ...r }) => r));
      }
      let m = /^\/api\/reviews\/(r\d+)\/answer$/.exec(p);
      if (m && req.method === "POST") return writeGuard(req) ?? answer(m[1]!, await req.json().catch(() => null));
      m = /^\/api\/reviews\/(r\d+)\/wait$/.exec(p);
      if (m) return wait(m[1]!, Number(url.searchParams.get("timeout") ?? 100), req.signal);
      m = /^\/api\/reviews\/(r\d+)$/.exec(p);
      if (m) { const r = store.review(m[1]!); return r ? json(publicReview(r)) : json({ error: "not found" }, 404); }
      if (p === "/api/feed") {
        let ctl!: ReadableStreamDefaultController<string>;
        const ping = setInterval(() => { try { ctl.enqueue("event: ping\ndata: {}\n\n"); } catch { clearInterval(ping); } }, 15000);
        const stream = new ReadableStream<string>({
          start(c) { ctl = c; feeds.add(c); c.enqueue(": hello\n\n"); },
          cancel() { feeds.delete(ctl); clearInterval(ping); },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
      }
      m = /^\/a\/([^/]+)\/([^/]+)\/v(\d+)(?:\/(.*))?$/.exec(p);
      if (m) {
        const f = store.resolve(decodeURIComponent(m[1]!), decodeURIComponent(m[2]!), Number(m[3]), decodeURIComponent(m[4] ?? ""));
        if (!f) return new Response("not found", { status: 404 });
        return new Response(Bun.file(f), { headers: { "content-security-policy": `sandbox ${ARTIFACT_SANDBOX}` } });
      }
      return new Response("not found", { status: 404 });
    },
  });

  return { port: server.port!, stop: () => { stopping.abort(); server.stop(true); } };
}

/**
 * Only the shell page, or a client that isn't a browser (the `show` CLI), may answer a review or
 * make an artifact, not another page in the same browser (#51): a box
 * server tab (ADR 0007), an artifact frame (Origin `null`), or any site. A browser always sends
 * `Origin` on a POST from a page, so one that isn't the gateway's own origin, as the request came
 * in (any host: 127.0.0.1, localhost, a port forwarded from the box), gets 403. A request with no
 * `Origin` comes from a client that isn't a browser, such as a script or a test, and may answer.
 * Requiring JSON makes a cross-origin browser POST need a CORS preflight, which the gateway never
 * grants, so a page can't send a "simple" text/plain one either. The gateway listens on 127.0.0.1
 * only, so a Host that isn't loopback is a page that DNS rebinding pointed at the port: its Origin
 * matches its Host, and it gets 403 too.
 */
function writeGuard(req: Request): Response | null {
  const own = ownOrigin(req.headers.get("host"));
  const origin = req.headers.get("origin");
  if (own === null || (origin !== null && origin !== own)) {
    return json({ error: "only the shell page or a client may do this" }, 403);
  }
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json") return json({ error: "the body must be application/json" }, 415);
  return null;
}

/**
 * Artifacts are agent-authored, so wherever one loads it runs sandboxed like an artifact tab's frame,
 * with an origin of its own, never the gateway's. Even in a frame that has `allow-same-origin` (a box
 * server tab whose page navigated it here), it can't reach the shell. Same flags as shell.ts's frames.
 */
export const ARTIFACT_SANDBOX = "allow-scripts allow-popups allow-forms allow-modals";

// The gateway's origin as the request reached it, or null for a Host that isn't loopback.
function ownOrigin(host: string | null): string | null {
  if (!host) return null;
  let url: URL;
  try { url = new URL(`http://${host}`); } catch { return null; }
  return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ? url.origin : null;
}

function urlOf(m: ArtifactMeta) {
  return `/a/${encodeURIComponent(m.project)}/${encodeURIComponent(m.slug)}/v${m.versions}/`;
}

function publicReview(r: Review) {
  if (r.state === "answered") return { rid: r.rid, state: r.state, answer: r.answer };
  if (r.state === "superseded") return { rid: r.rid, state: r.state, artifact: r.artifact, superseded_by: r.superseded_by };
  return { rid: r.rid, state: r.state };
}

