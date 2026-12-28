// The gateway's box server proxy: a request to p<port>.localhost reaches the box's own loopback <port>.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crossSiteCookie } from "../src/box-server";
import { startGateway, type Gateway } from "../src/gateway";

let home: string;
let gw: Gateway;
let base: string;
const upstreams: { stop(force?: boolean): void }[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "shoji-test-"));
  gw = startGateway({ home, port: 0, nudge: false });
  base = `http://127.0.0.1:${gw.port}`;
});

afterEach(() => {
  for (const u of upstreams.splice(0)) u.stop(true);
  gw.stop();
  rmSync(home, { recursive: true, force: true });
});

// A box server on a free port; `hostname` "::1" makes it IPv6-only.
function boxServer(fetch: (req: Request) => Response | Promise<Response>, hostname = "127.0.0.1") {
  const s = Bun.serve({ port: 0, hostname, fetch });
  upstreams.push(s);
  return s.port!;
}

// A request to the gateway as a viewer sends it, under the box server's host name.
function viaGateway(port: number | string, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", `p${port}.localhost:${gw.port}`);
  return fetch(base + path, { ...init, headers, redirect: "manual" });
}

test("a GET under p<port>.localhost reaches the box server at its root, root-relative assets included", async () => {
  const port = boxServer((req) => {
    const u = new URL(req.url);
    if (u.pathname === "/") return new Response('<script src="/static/app.js"></script>', { headers: { "content-type": "text/html" } });
    if (u.pathname === "/static/app.js") return new Response(`console.log(${JSON.stringify(u.search)})`, { headers: { "content-type": "text/javascript", "x-box": "yes" } });
    return new Response("nope", { status: 404 });
  });
  const page = await viaGateway(port, "/");
  expect(page.status).toBe(200);
  expect(await page.text()).toBe('<script src="/static/app.js"></script>');
  const asset = await viaGateway(port, "/static/app.js?v=3");
  expect(asset.status).toBe(200);
  expect(asset.headers.get("content-type")).toBe("text/javascript");
  expect(asset.headers.get("x-box")).toBe("yes");
  expect(await asset.text()).toBe('console.log("?v=3")');
});

test("a compressed response is passed through as it came", async () => {
  const port = boxServer(() => new Response(Bun.gzipSync("zipped body"), { headers: { "content-encoding": "gzip" } }));
  const res = await viaGateway(port, "/");
  expect(res.headers.get("content-encoding")).toBe("gzip");
  expect(await res.text()).toBe("zipped body");
});

test("a POST goes through with its method, query, headers and body unchanged", async () => {
  const port = boxServer(async (req) => Response.json({
    method: req.method, path: new URL(req.url).pathname + new URL(req.url).search,
    type: req.headers.get("content-type"), cookie: req.headers.get("cookie"), body: await req.text(),
  }, { status: 201 }));
  const res = await viaGateway(port, "/api/items?draft=1", {
    method: "POST", headers: { "content-type": "application/json", cookie: "sid=abc" }, body: '{"name":"x"}',
  });
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({ method: "POST", path: "/api/items?draft=1", type: "application/json", cookie: "sid=abc", body: '{"name":"x"}' });
});

test("a websocket is proxied both ways, with the box server's subprotocol", async () => {
  const up = Bun.serve<{ path: string }>({
    port: 0, hostname: "127.0.0.1",
    fetch(req, srv) {
      const protocol = req.headers.get("sec-websocket-protocol")?.split(",")[0]?.trim();
      return srv.upgrade(req, { data: { path: new URL(req.url).pathname }, headers: protocol ? { "sec-websocket-protocol": protocol } : undefined })
        ? undefined : new Response("no", { status: 400 });
    },
    websocket: {
      open(ws) { ws.send(`hello ${ws.data.path}`); },
      message(ws, m) { ws.send(`echo ${m}`); },
    },
  });
  upstreams.push(up);
  const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/hmr`, { headers: { host: `p${up.port}.localhost:${gw.port}` }, protocols: ["vite-hmr"] } as any);
  const got: string[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.onmessage = (ev) => { got.push(String(ev.data)); if (got.length === 1) ws.send("ping"); if (got.length === 2) resolve(); };
    ws.onerror = () => reject(new Error("websocket error"));
  });
  expect(ws.protocol).toBe("vite-hmr");
  expect(got).toEqual(["hello /hmr", "echo ping"]);
  ws.close();
});

test("a redirect to the box's own localhost:<port> stays under p<port>.localhost; others are left alone", async () => {
  // a dev server that knows its own port (the Host it gets is still the gateway's)
  const port: number = boxServer((req) => {
    const u = new URL(req.url);
    if (u.pathname === "/") return new Response(null, { status: 302, headers: { location: `http://localhost:${port}/login?next=%2F` } });
    if (u.pathname === "/v6") return new Response(null, { status: 302, headers: { location: `http://[::1]:${port}/x` } });
    if (u.pathname === "/away") return new Response(null, { status: 302, headers: { location: "http://localhost:1/elsewhere" } });
    return new Response(null, { status: 302, headers: { location: "/relative" } });
  });
  const res = await viaGateway(port, "/");
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`http://p${port}.localhost:${gw.port}/login?next=%2F`);
  expect((await viaGateway(port, "/v6")).headers.get("location")).toBe(`http://p${port}.localhost:${gw.port}/x`);
  expect((await viaGateway(port, "/away")).headers.get("location")).toBe("http://localhost:1/elsewhere");
  expect((await viaGateway(port, "/rel")).headers.get("location")).toBe("/relative");
});

// The viewer frames a box server from another site, where Chromium drops a cookie with no SameSite.
test("a cookie with no SameSite is made SameSite=None; Secure, and one that has SameSite is left alone", () => {
  expect(crossSiteCookie("sid=abc; Path=/")).toBe("sid=abc; Path=/; SameSite=None; Secure");
  expect(crossSiteCookie("sid=abc")).toBe("sid=abc; SameSite=None; Secure");
  expect(crossSiteCookie("sid=abc; Path=/; HttpOnly; Secure")).toBe("sid=abc; Path=/; HttpOnly; Secure; SameSite=None");
  expect(crossSiteCookie("sid=abc; secure")).toBe("sid=abc; secure; SameSite=None");
  expect(crossSiteCookie("sid=abc; Path=/;")).toBe("sid=abc; Path=/; SameSite=None; Secure");
  expect(crossSiteCookie("sid=abc; Path=/; samesite=lax")).toBe("sid=abc; Path=/; samesite=lax");
  expect(crossSiteCookie("sid=abc;SameSite = Strict; HttpOnly")).toBe("sid=abc;SameSite = Strict; HttpOnly");
  // "SameSite" or "Secure" inside the value, or inside another attribute's, is not that attribute.
  expect(crossSiteCookie("pref=SameSite=Lax; Path=/")).toBe("pref=SameSite=Lax; Path=/; SameSite=None; Secure");
  expect(crossSiteCookie("note=a; Path=/samesite=strict/secure")).toBe("note=a; Path=/samesite=strict/secure; SameSite=None; Secure");
});

test("each of several Set-Cookie headers is passed on, each made cross-site as it needs", async () => {
  const port = boxServer(() => {
    const headers = new Headers({ "x-box": "yes" });
    headers.append("set-cookie", "sid=abc; Path=/");
    headers.append("set-cookie", "theme=dark; Path=/; SameSite=Lax");
    headers.append("set-cookie", "csrf=x; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Secure");
    return new Response("ok", { headers });
  });
  const res = await viaGateway(port, "/");
  expect(res.headers.getSetCookie()).toEqual([
    "sid=abc; Path=/; SameSite=None; Secure",
    "theme=dark; Path=/; SameSite=Lax",
    "csrf=x; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Secure; SameSite=None",
  ]);
  expect(res.headers.get("x-box")).toBe("yes");
  expect(await res.text()).toBe("ok");
});

test("a box server listening only on IPv6 is reached on [::1]", async () => {
  const port = boxServer(() => new Response("from v6"), "::1");
  const res = await viaGateway(port, "/");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("from v6");
});

test("with nothing listening, the gateway's own page says so with 502 and keeps trying while it's open", async () => {
  const port = boxServer(() => new Response("x"));
  upstreams.pop()!.stop(true); // a port that was free a moment ago
  const res = await viaGateway(port, "/app");
  expect(res.status).toBe(502);
  expect(res.headers.get("content-type")).toContain("text/html");
  const html = await res.text();
  expect(html).toContain(`Nothing is listening on port ${port} on this box yet.`);
  expect(html).toMatch(/<button[^>]*id="retry"[^>]*>Retry<\/button>/);
  expect(html).toContain("location.reload()");
  // Every 2s for the first minute, then every 10s; never stops on its own.
  expect(html).toMatch(/<html [^>]*data-fast-ms="2000"/);
  expect(html).toMatch(/<html [^>]*data-fast-for-ms="60000"/);
  expect(html).toMatch(/<html [^>]*data-slow-ms="10000"/);
  expect(html).toContain('<p id="status">Trying again every 2s.</p>');
  expect(html).not.toMatch(/clearInterval|TRIES|Stopped trying/);
  expect(html).toContain("document.hidden");
  expect(html).toContain("--bg:#f4f2ec"); // the viewer page's palette
});

test("the gateway's own port and a port outside 1-65535 get a plain 400", async () => {
  for (const port of [gw.port, 0, 65536, "abc", ""]) {
    const res = await viaGateway(port, "/");
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toStartWith("text/plain");
  }
});

test("a request to the gateway under its own host is not proxied", async () => {
  const health = await fetch(base + "/api/health", { headers: { host: `127.0.0.1:${gw.port}` } });
  expect((await health.json()).ok).toBe(true);
  const other = await fetch(base + "/api/health", { headers: { host: `localhost:${gw.port}` } });
  expect((await other.json()).ok).toBe(true);
  // only the host decides: a p<port> path is the gateway's ordinary 404
  expect((await fetch(base + "/p3000.localhost/")).status).toBe(404);
});
