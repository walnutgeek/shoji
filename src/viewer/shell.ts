// The viewer shell: sidebar of pending reviews and recent artifacts, sandboxed main frame.
// Only this page talks to the answer API; artifacts run in an opaque-origin iframe and
// can only postMessage. Answers are accepted solely from the frame showing the matching review.
// `/?project=<p>` shows (and follows) only that project's artifacts and reviews: a Shoji space's
// viewer tile opens it so for the space's project.
//
// `build` is the gateway build serving the page (null: don't check), written into the page's
// script here, so the page and the gateway can't disagree on how it gets there.
export function shellHtml(build: string | null): string {
  // As a JS literal inside <script>: no "<" in it, so it can't end the script.
  const buildLiteral = JSON.stringify(build).replace(/</g, "\\u003c");
  return /* html */ `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Shoji</title>
<style>
:root { --bg:#f4f2ec; --side:#ebe8df; --fg:#1d1d1b; --muted:#6b6a65; --line:#dcd9cf; --accent:#b4532a; --sel:#fff; }
@media (prefers-color-scheme: dark) { :root { --bg:#141416; --side:#1b1b1e; --fg:#e8e6e1; --muted:#8f8d85; --line:#2c2c31; --accent:#e08a5e; --sel:#26262b; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.4 ui-sans-serif, system-ui, -apple-system, sans-serif; }
body { display: grid; grid-template-columns: 290px 1fr; }
aside { background: var(--side); border-right: 1px solid var(--line); overflow: auto; display: flex; flex-direction: column; }
.top { display: flex; align-items: center; gap: 6px; padding: 10px 12px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--side); }
.top b { flex: 1; letter-spacing: .04em; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.top button { font: inherit; font-size: 12px; padding: 2px 8px; border: 1px solid var(--line); border-radius: 5px; background: transparent; color: var(--fg); cursor: pointer; }
.top button.on { border-color: var(--accent); color: var(--accent); }
h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 14px 12px 4px; }
.item { padding: 7px 12px; cursor: pointer; border-left: 3px solid transparent; }
.item:hover { background: var(--sel); }
.item.sel { background: var(--sel); border-left-color: var(--accent); }
.item.new .t::after { content: " •"; color: var(--accent); }
.item .t { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item .m { font-size: 12px; color: var(--muted); }
.pending .t::before { content: "◆ "; color: var(--accent); }
.badge { font-size: 11px; padding: 0 5px; border-radius: 4px; border: 1px solid currentColor; margin-left: 4px; }
.badge.ok { color: #3f8f4e; }
.badge.wait { color: var(--accent); }
.badge.chg { color: #b0812a; }
.empty { padding: 8px 12px; color: var(--muted); }
main { position: relative; }
iframe { border: 0; width: 100%; height: 100%; display: block; background: var(--bg); }
#hint { position: absolute; inset: 0; display: grid; place-items: center; color: var(--muted); }
#status { font-size: 11px; color: var(--muted); padding: 8px 12px; margin-top: auto; }
#status.off { color: #fff; background: #b3261e; font-weight: 600; }
@media (max-width: 700px) { body { grid-template-columns: 1fr; grid-template-rows: 40vh 1fr; } }
</style></head>
<body>
<aside>
  <div class="top"><b>SHOJI</b>
    <button id="back" title="Back (Alt+←)">←</button><button id="fwd" title="Forward (Alt+→)">→</button>
    <button id="follow" class="on" title="Switch to new artifacts automatically">follow</button></div>
  <h3>Pending reviews</h3><div id="pending"></div>
  <h3>Recent</h3><div id="recent"></div>
  <div id="status">connecting…</div>
</aside>
<main><div id="hint"><div>Nothing shown yet. Agents push here with <code>show</code>.</div></div>
  <iframe id="frame" sandbox="allow-scripts allow-popups allow-forms allow-modals" hidden></iframe></main>
<script>
const $ = (id) => document.getElementById(id);
const BUILD = ${buildLiteral}; // the gateway build that served this page
const frame = $("frame");
const project = new URLSearchParams(location.search).get("project");
const mine = (x) => project === null || x.project === project;
const scoped = (path) => project === null ? path : path + (path.includes("?") ? "&" : "?") + "project=" + encodeURIComponent(project);
if (project !== null) { document.title = "Shoji · " + project; document.querySelector(".top b").textContent = "SHOJI · " + project; }
let artifacts = [], pending = [];
const reviews = {};            // rid -> review (state, answer)
let current = null;            // { id, version, rid, url }
let hist = [], hpos = -1;
let follow = true, lastActivity = 0;
const scrolls = {};            // artifact id -> y
const unseen = new Set();
// Reloaded for a new gateway build (reloadIfRebuilt): the artifact to reopen once loaded.
let reopen = null;
try { reopen = sessionStorage.getItem("shoji-current"); sessionStorage.removeItem("shoji-current"); } catch {}

const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 60 ? "now" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d"; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");

function show(a, { push = true, keepScroll = false } = {}) {
  current = { id: a.id, version: a.versions, rid: a.rid, url: a.url };
  unseen.delete(a.id);
  const y = keepScroll ? scrolls[a.id] : 0;
  frame.hidden = false; $("hint").hidden = true;
  frame.src = a.url + (y ? "#scroll=" + y : "");
  if (push) { hist = hist.slice(0, hpos + 1); hist.push(a.id); hpos = hist.length - 1; }
  render();
}
const byId = (id) => artifacts.find((a) => a.id === id);
function badge(rid) {
  const r = rid && reviews[rid]; if (!r) return "";
  if (r.state !== "answered") return '<span class="badge wait">pending</span>';
  const a = r.answer || {};
  const txt = a.verdict ? (a.verdict === "approve" ? "✓ approved" : "✎ changes")
    : a.pick ? "✓ " + a.pick + (a.label ? " " + a.label : "") : "✓ comment";
  return '<span class="badge ' + (a.verdict === "changes" ? "chg" : "ok") + '" title="' + esc(r.rid) + ' answered">' + esc(txt) + "</span>";
}

function render() {
  $("pending").innerHTML = pending.length ? pending.map((r) =>
    '<div class="item pending' + (current && current.rid === r.rid ? " sel" : "") + '" data-id="' + esc(r.artifact) + '">' +
    '<div class="t">' + esc(r.title) + '</div><div class="m">' + esc(r.rid) + " · " + esc(r.kind) + " · " + esc(r.project) +
    (r.agent ? " · " + esc(r.agent) : "") + " · " + ago(r.created) + "</div></div>").join("")
    : '<div class="empty">none</div>';
  const groups = {};
  for (const a of artifacts.slice(0, 60)) (groups[a.project] ||= []).push(a);
  $("recent").innerHTML = Object.keys(groups).length ? Object.entries(groups).map(([p, as]) =>
    '<h3>' + esc(p) + "</h3>" + as.map((a) => '<div class="item' + (current && current.id === a.id ? " sel" : "") +
    (unseen.has(a.id) ? " new" : "") + '" data-id="' + esc(a.id) + '"><div class="t">' + esc(a.title) + '</div><div class="m">' +
    esc(a.kind) + (a.versions > 1 ? " · v" + a.versions : "") + (a.agent ? " · " + esc(a.agent) : "") + " · " + ago(a.updated) +
    badge(a.rid) + "</div></div>").join("")).join("") : '<div class="empty">none</div>';
  $("follow").classList.toggle("on", follow);
}

document.addEventListener("click", (e) => {
  const it = e.target.closest(".item"); if (!it) return;
  const a = byId(it.dataset.id); if (a) show(a);
});
// Reopening an answered review: tell the template so it locks and shows the answer.
frame.addEventListener("load", () => {
  const r = current && current.rid && reviews[current.rid];
  if (r && r.state === "answered") frame.contentWindow.postMessage({ type: "shoji-answered", answer: r.answer }, "*");
});
$("follow").onclick = () => { follow = !follow; render(); };
$("back").onclick = () => { if (hpos > 0) { hpos--; const a = byId(hist[hpos]); if (a) show(a, { push: false }); } };
$("fwd").onclick = () => { if (hpos < hist.length - 1) { hpos++; const a = byId(hist[hpos]); if (a) show(a, { push: false }); } };
addEventListener("keydown", (e) => { lastActivity = Date.now();
  if (e.altKey && e.key === "ArrowLeft") $("back").click(); if (e.altKey && e.key === "ArrowRight") $("fwd").click(); });
addEventListener("pointerdown", () => lastActivity = Date.now());
addEventListener("wheel", () => lastActivity = Date.now());

addEventListener("message", async (e) => {
  if (e.source !== frame.contentWindow || !e.data) return;
  const d = e.data;
  if (d.type === "shoji-scroll" && current) { scrolls[current.id] = d.y; lastActivity = Date.now(); }
  if (d.type === "shoji-activity") lastActivity = Date.now();
  if (d.type === "shoji-answer") {
    // Only the frame showing this exact review may answer it.
    if (!current || !current.rid || d.rid !== current.rid) return;
    outbox.set(current.rid, d.answer);
    flush();
  }
});

// Answers wait here until the gateway has them, so a click while offline is never lost.
const outbox = new Map();      // rid -> answer
let flushing = false;
async function flush() {
  if (flushing) return; flushing = true;
  try {
    for (const [rid, answer] of [...outbox]) {
      let res;
      try { res = await fetch("/api/reviews/" + rid + "/answer", { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify(answer) }); }
      catch { setStatus(); return; } // offline: retried on reconnect
      const body = await res.json().catch(() => ({}));
      outbox.delete(rid);
      if (res.ok) { if (current && current.rid === rid) frame.contentWindow.postMessage({ type: "shoji-answered", answer: body.answer }, "*"); }
      else alert("Answer to " + rid + " failed: " + (body.error || res.status));
    }
  } finally { flushing = false; setStatus(); }
}
let online = false;
function setStatus() {
  const n = outbox.size, s = $("status");
  s.textContent = (online ? "live" : "offline — reconnecting…") + (n ? " · " + n + " answer" + (n > 1 ? "s" : "") + " not sent yet" : "");
  s.classList.toggle("off", !online || n > 0);
}

function onArtifact(a) {
  if (!mine(a)) return;
  const prev = byId(a.id);
  artifacts = [a, ...artifacts.filter((x) => x.id !== a.id)];
  if (current && current.id === a.id && prev && a.versions > prev.versions) { show(a, { push: false, keepScroll: true }); return; }
  const busy = Date.now() - lastActivity < 10000;
  if (follow && !busy) show(a); else { unseen.add(a.id); render(); }
}
function onReview(r) {
  if (!mine(r)) return;
  reviews[r.rid] = { ...reviews[r.rid], ...r };
  pending = pending.filter((x) => x.rid !== r.rid);
  if (r.state === "pending") pending.push(r);
  if (r.state === "answered" && current && current.rid === r.rid)
    frame.contentWindow.postMessage({ type: "shoji-answered", answer: r.answer }, "*");
  render();
}

async function load() {
  artifacts = await (await fetch(scoped("/api/artifacts"))).json();
  const all = await (await fetch(scoped("/api/reviews"))).json();
  for (const r of all) reviews[r.rid] = r;
  pending = all.filter((r) => r.state === "pending");
  const a = reopen && !current && byId(reopen);
  reopen = null;
  if (a) show(a); else render();
}
// The gateway was replaced by another build (a reinstall): this page may be stale too, so once
// any unsent answers reached the new gateway, reload it (on the same URL, so \`?project=\` stays).
async function reloadIfRebuilt() {
  if (BUILD === null) return;
  let h;
  try { h = await (await fetch("/api/health", { cache: "no-store" })).json(); } catch { return; }
  if (h.build === BUILD) return;
  await flush();
  if (outbox.size) return; // not sent yet: try again on the next reconnect
  try { if (current) sessionStorage.setItem("shoji-current", current.id); } catch {}
  location.reload();
}
// The browser's own EventSource retry gives up on some failures and never notices a silently dead
// connection, so the shell watches the gateway's 15 s pings and reconnects itself.
let es = null, lastBeat = 0, wasOffline = false;
function connect() {
  if (es) es.close();
  es = new EventSource("/api/feed");
  lastBeat = Date.now();
  es.onopen = () => {
    // Back after an outage: the frame may hold an error page ("refused to connect"), so reload it.
    if (wasOffline && current) { const y = scrolls[current.id]; frame.src = current.url + "?r=" + Date.now() + (y ? "#scroll=" + y : ""); }
    const back = wasOffline;
    wasOffline = false; online = true; lastBeat = Date.now(); setStatus(); load(); flush();
    if (back) reloadIfRebuilt();
  };
  es.onerror = () => { online = false; wasOffline = true; setStatus(); };
  es.addEventListener("ping", () => { lastBeat = Date.now(); });
  es.onmessage = (m) => { lastBeat = Date.now(); const ev = JSON.parse(m.data);
    if (ev.type === "artifact") onArtifact({ ...ev.artifact, url: "/a/" + encodeURIComponent(ev.artifact.project) + "/" +
      encodeURIComponent(ev.artifact.slug) + "/v" + ev.artifact.versions + "/" });
    if (ev.type === "review") onReview(ev.review); };
}
setInterval(render, 60000);
setInterval(() => {
  if (es.readyState === EventSource.CLOSED || Date.now() - lastBeat > 40000) { online = false; wasOffline = true; setStatus(); connect(); }
}, 5000);
connect();
</script></body></html>`;
}
