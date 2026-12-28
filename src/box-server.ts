// Box servers through the gateway (ADR 0007): a request whose Host is p<port>.localhost goes to the
// box's own loopback <port>, websockets included. The response is passed through as it came, except a
// redirect back to the box's localhost:<port>, which would leave the proxy, and a Set-Cookie with no
// SameSite, which the viewer's cross-site frame would drop (crossSiteCookie).
import type { Server, ServerWebSocket } from "bun";

// Which box server a Host names: its port, "bad" for p<anything else>.localhost, or null for a host
// that isn't a box server's at all (the gateway's own requests).
export function boxServerPort(host: string | null): number | "bad" | null {
  const m = /^p([^.]*)\.localhost(?::\d*)?$/i.exec(host ?? "");
  if (!m) return null;
  const port = /^\d{1,5}$/.test(m[1]!) ? Number(m[1]) : 0;
  return port >= 1 && port <= 65535 ? port : "bad";
}

// Some dev servers listen only on IPv6, so a refused 127.0.0.1 gets a second try on [::1].
const LOOPBACKS = ["127.0.0.1", "[::1]"];
const LOCAL_HOSTS = ["localhost", ...LOOPBACKS];
const refused = (e: unknown) => (e as { code?: string })?.code === "ECONNREFUSED";

export interface BoxSocket {
  upstream: WebSocket;
  early: (string | ArrayBuffer)[]; // what the box server sent before the browser's side was open
  ws?: ServerWebSocket<BoxSocket>;
}

export async function proxyBoxServer(req: Request, port: number, server: Server<BoxSocket>): Promise<Response | undefined> {
  const url = new URL(req.url);
  if (port === server.port) return new Response("the gateway's own port is not a box server\n", { status: 400 });
  if (req.headers.get("upgrade")?.toLowerCase() === "websocket") return upgrade(req, url, port, server);
  // Buffered, so a refused first try can send it again.
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  for (const host of LOOPBACKS) {
    let res: Response;
    try {
      res = await fetch(`http://${host}:${port}${url.pathname}${url.search}`, {
        method: req.method, headers: req.headers, body, redirect: "manual", decompress: false,
      });
    } catch (e) {
      if (refused(e)) continue;
      return new Response(`box server on port ${port}: ${(e as Error).message}\n`, { status: 502 });
    }
    const headers = new Headers(res.headers);
    const location = headers.get("location");
    if (location) headers.set("location", ownLocation(location, port, url.port));
    const cookies = res.headers.getSetCookie();
    headers.delete("set-cookie");
    for (const c of cookies) headers.append("set-cookie", crossSiteCookie(c));
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
  return nothingListening(port);
}

// A redirect to the box's own localhost:<port> stays under the proxy; any other is left as it is.
function ownLocation(location: string, port: number, gatewayPort: string): string {
  let to: URL;
  try { to = new URL(location); } catch { return location; } // relative: already on this origin
  if (to.protocol !== "http:" || !LOCAL_HOSTS.includes(to.hostname)) return location;
  if ((to.port || "80") !== String(port)) return location;
  return `http://p${port}.localhost${gatewayPort ? ":" + gatewayPort : ""}${to.pathname}${to.search}${to.hash}`;
}

// The viewer frames a box server from another site (p<port>.localhost in a 127.0.0.1 page), where
// Chromium drops a cookie with no SameSite as Lax. So such a cookie is marked SameSite=None, and
// Secure, which *.localhost may set over http. One that names its own SameSite is left as it is.
export function crossSiteCookie(setCookie: string): string {
  const attrs = setCookie.split(";").slice(1).map((a) => a.split("=")[0]!.trim().toLowerCase());
  if (attrs.includes("samesite")) return setCookie;
  const base = setCookie.replace(/[;\s]+$/, "");
  return base + "; SameSite=None" + (attrs.includes("secure") ? "" : "; Secure");
}

// The handshake's own headers are made anew for the box server; the rest (cookies, origin) go along.
const HANDSHAKE = new Set(["connection", "upgrade", "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol"]);

// The box server's side opens first, so its chosen subprotocol can be answered to the browser.
async function upgrade(req: Request, url: URL, port: number, server: Server<BoxSocket>): Promise<Response | undefined> {
  const protocols = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { if (!HANDSHAKE.has(k)) headers[k] = v; });
  for (const host of LOOPBACKS) {
    const upstream = new WebSocket(`ws://${host}:${port}${url.pathname}${url.search}`, { headers, protocols } as any);
    upstream.binaryType = "arraybuffer";
    const data: BoxSocket = { upstream, early: [] };
    upstream.onmessage = (ev) => (data.ws ? data.ws.send(ev.data) : data.early.push(ev.data));
    const opened = await new Promise<boolean>((resolve) => {
      upstream.onopen = () => resolve(true);
      upstream.onerror = () => resolve(false);
      upstream.onclose = () => resolve(false);
    });
    if (!opened) continue;
    upstream.onclose = (ev) => { if (data.ws) closeWith(data.ws, ev.code, ev.reason); };
    const answer = upstream.protocol ? { "sec-websocket-protocol": upstream.protocol } : undefined;
    if (server.upgrade(req, { data, headers: answer })) return undefined;
    upstream.close();
    return new Response("websocket upgrade failed\n", { status: 400 });
  }
  return nothingListening(port);
}

export const boxSocketHandlers = {
  open(ws: ServerWebSocket<BoxSocket>) {
    ws.data.ws = ws;
    for (const m of ws.data.early.splice(0)) ws.send(m);
    if (ws.data.upstream.readyState >= WebSocket.CLOSING) ws.close();
  },
  message(ws: ServerWebSocket<BoxSocket>, m: string | Buffer) {
    if (ws.data.upstream.readyState === WebSocket.OPEN) ws.data.upstream.send(m as string | Uint8Array<ArrayBuffer>);
  },
  close(ws: ServerWebSocket<BoxSocket>, code: number, reason: string) {
    closeWith(ws.data.upstream, code, reason);
  },
};

// 1005 and 1006 only report a close; they can't be sent.
function closeWith(to: { close(code?: number, reason?: string): void }, code: number, reason: string) {
  const sendable = code === 1000 || (code >= 1001 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) || (code >= 3000 && code <= 4999);
  try { sendable ? to.close(code, reason) : to.close(); } catch { /* already closed */ }
}

// The page tries again by itself every 2s for the first minute, then every 10s for as long as it's
// open, but not while it's hidden; Retry checks at once. It polls rather than reloads, so it stays
// put until something answers; the header tells this page from a box server's 502.
export const NOTHING_LISTENING_HEADER = "x-shoji-nothing-listening";

function nothingListening(port: number): Response {
  return new Response(nothingListeningHtml(port), {
    status: 502,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", [NOTHING_LISTENING_HEADER]: "1" },
  });
}

export function nothingListeningHtml(port: number): string {
  return /* html */ `<!doctype html>
<html data-fast-ms="2000" data-fast-for-ms="60000" data-slow-ms="10000"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Port ${port}: nothing listening</title>
<style>
:root { --bg:#f4f2ec; --fg:#1d1d1b; --muted:#6b6a65; --line:#dcd9cf; --accent:#b4532a; }
@media (prefers-color-scheme: dark) { :root { --bg:#141416; --fg:#e8e6e1; --muted:#8f8d85; --line:#2c2c31; --accent:#e08a5e; } }
html, body { height: 100%; margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.4 ui-sans-serif, system-ui, -apple-system, sans-serif; }
body { display: grid; place-items: center; }
main { max-width: 420px; padding: 16px; text-align: center; }
p { margin: 0 0 12px; }
#status { color: var(--muted); font-size: 13px; }
button { font: inherit; font-size: 13px; padding: 4px 14px; border: 1px solid var(--accent); border-radius: 5px; background: transparent; color: var(--fg); cursor: pointer; }
</style></head><body><main>
<p>Nothing is listening on port ${port} on this box yet.</p>
<p id="status">Trying again every 2s.</p>
<button id="retry">Retry</button>
</main><script>
// The phases are read at every check from <html>'s data- attributes, which a test may shorten.
const phases = document.documentElement.dataset, started = Date.now(), statusLine = document.getElementById("status");
let timer = 0, checking = false;
function next() {
  clearTimeout(timer);
  const ms = Date.now() - started < Number(phases.fastForMs) ? Number(phases.fastMs) : Number(phases.slowMs);
  statusLine.textContent = "Trying again every " + ms / 1000 + "s.";
  if (!document.hidden) timer = setTimeout(check, ms);
}
async function check() {
  if (checking) return;
  checking = true;
  clearTimeout(timer);
  try {
    const res = await fetch(location.href, { cache: "no-store" });
    if (!res.headers.has("${NOTHING_LISTENING_HEADER}")) { location.reload(); return; }
  } catch {}
  checking = false;
  next();
}
document.addEventListener("visibilitychange", () => { if (document.hidden) clearTimeout(timer); else check(); });
document.getElementById("retry").onclick = check;
next();
</script></body></html>`;
}
