// The viewer shell (ADR 0006): a one-line strip of up to three viewer tabs, a history drawer of
// pending reviews and recent artifacts, and one sandboxed iframe per tab. Only this page talks to
// the answer API; artifacts run in opaque-origin iframes and can only postMessage. An answer is
// accepted solely from the frame whose tab shows that exact review.
// `/?project=<p>` lists (and opens new shows of) only that project's artifacts and reviews: a
// Shoji space's viewer tile opens it so for the space's project.
// `#open=<gateway path>` (on load, or set later without a reload) opens that artifact as the
// selected tab, any project's; the client uses it for links clicked in a terminal.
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
body { display: grid; grid-template-rows: 32px 1fr; }
header { display: flex; align-items: stretch; gap: 4px; padding: 0 4px; height: 32px; background: var(--side); border-bottom: 1px solid var(--line); min-width: 0; white-space: nowrap; }
#tabs { display: flex; gap: 2px; min-width: 0; flex: 0 1 auto; }
.tab { display: flex; align-items: center; gap: 4px; flex: 0 1 220px; min-width: 48px; padding: 0 2px 0 10px; margin-top: 4px;
  border: 1px solid transparent; border-bottom: 0; border-radius: 6px 6px 0 0; cursor: pointer; color: var(--muted); font-size: 13px; }
.tab:hover { color: var(--fg); }
.tab.sel { background: var(--bg); border-color: var(--line); color: var(--fg); }
.tab .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.tab.pending .t::before { content: "◆ "; color: var(--accent); }
.tab .p { font-size: 11px; color: var(--muted); max-width: 80px; overflow: hidden; text-overflow: ellipsis; }
.tab.new .t::after { content: " •"; color: var(--accent); }
.tab .x { font: inherit; border: 0; background: transparent; color: var(--muted); cursor: pointer; padding: 0 5px; border-radius: 4px; }
.tab .x:hover { background: var(--line); color: var(--fg); }
header > button { font: inherit; font-size: 12px; margin: 5px 0; padding: 0 8px; border: 1px solid var(--line); border-radius: 5px; background: transparent; color: var(--fg); cursor: pointer; flex: none; }
header > button.on { border-color: var(--accent); }
#buried { color: var(--accent); font-weight: 600; margin-left: 5px; }
#status { align-self: center; font-size: 11px; padding: 2px 8px; border-radius: 4px; color: #fff; background: #b3261e; font-weight: 600; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
main { position: relative; min-height: 0; }
/* Every tab's frame stays laid out (only the selected one visible), so a hidden tab keeps its
   scroll and a half-filled form. */
iframe { border: 0; width: 100%; height: 100%; display: block; background: var(--bg); position: absolute; inset: 0; visibility: hidden; }
iframe.on { visibility: visible; }
#hint { position: absolute; inset: 0; display: grid; place-items: center; color: var(--muted); }
#drawer { position: absolute; top: 0; left: 0; bottom: 0; width: min(340px, 100%); z-index: 1; overflow: auto; outline: 0;
  background: var(--side); border-right: 1px solid var(--line); box-shadow: 4px 0 16px rgba(0,0,0,.15); }
h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 14px 12px 4px; }
.item { display: flex; gap: 6px; align-items: flex-start; padding: 7px 12px; cursor: pointer; border-left: 3px solid transparent; }
.item > div { flex: 1; min-width: 0; }
.item:hover { background: var(--sel); }
.item.sel { background: var(--sel); border-left-color: var(--accent); }
.item .t { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item .m { font-size: 12px; color: var(--muted); }
.item .copy { font: inherit; font-size: 11px; border: 1px solid var(--line); border-radius: 4px; background: transparent; color: var(--muted); cursor: pointer; padding: 0 5px; visibility: hidden; flex: none; }
.item:hover .copy, .item .copy.done { visibility: visible; }
.pending .t::before { content: "◆ "; color: var(--accent); }
.badge { font-size: 11px; padding: 0 5px; border-radius: 4px; border: 1px solid currentColor; margin-left: 4px; }
.badge.ok { color: #3f8f4e; }
.badge.wait { color: var(--accent); }
.badge.chg { color: #b0812a; }
.empty { padding: 8px 12px; color: var(--muted); }
</style></head>
<body>
<header>
  <div id="tabs"></div>
  <button id="hist" title="History: pending reviews and recent artifacts">history<span id="buried" hidden></span></button>
  <span id="status" hidden>connecting…</span>
</header>
<main><div id="hint"><div>Nothing shown yet. Agents push here with <code>show</code>.</div></div>
  <div id="drawer" tabindex="-1" hidden>
    <h3>Pending reviews</h3><div id="pending"></div>
    <h3>Recent</h3><div id="recent"></div>
  </div></main>
<script>
const $ = (id) => document.getElementById(id);
const BUILD = ${buildLiteral}; // the gateway build that served this page
const MAX_TABS = 3;
const project = new URLSearchParams(location.search).get("project");
const mine = (x) => project === null || x.project === project;
const scoped = (path) => project === null ? path : path + (path.includes("?") ? "&" : "?") + "project=" + encodeURIComponent(project);
const urlOf = (a) => "/a/" + encodeURIComponent(a.project) + "/" + encodeURIComponent(a.slug) + "/v" + a.versions + "/";
if (project !== null) document.title = "Shoji · " + project;
let artifacts = [], pending = []; // this page's project's (all of them without ?project=)
const reviews = {};            // rid -> review (state, answer), of any project a tab shows
// The open tabs in strip order: { a: artifact, frame, used: last selected or used, unseen }.
let tabs = [], sel = null;     // sel: the selected tab's artifact id
let lastActivity = 0;
const scrolls = {};            // artifact id -> y
let started = false;           // the first load is done: tabs restored, #open= read
// The tabs survive a reload (a new gateway build reloads the page): per window, and per project.
const KEY = "shoji-tabs" + (project === null ? "" : ":" + project);
let saved = null;
try { saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch {}
function save() {
  try { sessionStorage.setItem(KEY, JSON.stringify({ tabs: tabs.map((t) => ({ id: t.a.id, project: t.a.project })), sel })); } catch {}
}

const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 60 ? "now" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d"; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");
const byId = (id) => artifacts.find((a) => a.id === id);
const tabOf = (id) => tabs.find((t) => t.a.id === id);
const busy = () => Date.now() - lastActivity < 10000;
// A review we haven't heard about yet is taken as pending: the safe guess for keeping its tab.
const isPending = (rid) => !!rid && (!reviews[rid] || reviews[rid].state === "pending");
const answered = (rid) => !!rid && reviews[rid]?.state === "answered";
const tellAnswered = (t) => { const r = reviews[t.a.rid];
  if (answered(t.a.rid)) t.frame.contentWindow?.postMessage({ type: "shoji-answered", answer: r.answer }, "*"); };

function go(t, keepScroll) {
  const y = keepScroll ? scrolls[t.a.id] : 0;
  t.frame.src = t.a.url + (y ? "#scroll=" + y : "");
}
// When a tab has to go to make room: an answered review first, then a plain artifact, then a
// pending review (the one thing you still owe an answer), the least recently used first in each.
function leaving(keep) {
  const group = (t) => answered(t.a.rid) ? 0 : isPending(t.a.rid) ? 2 : 1;
  return tabs.filter((t) => t.a.id !== keep).sort((x, y) => group(x) - group(y) || x.used - y.used)[0];
}
function addTab(a, keep) {
  if (tabs.length >= MAX_TABS) bury(leaving(keep));
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-popups allow-forms allow-modals");
  const t = { a, frame, used: Date.now(), unseen: false };
  // Reopening an answered review: tell the template so it locks and shows the answer.
  frame.addEventListener("load", () => tellAnswered(t));
  document.querySelector("main").appendChild(frame);
  tabs.push(t);
  go(t, false);
  // Another project's review isn't in this page's lists: ask for its state, to lock it if answered.
  if (a.rid && !reviews[a.rid]) fetch("/api/reviews/" + a.rid).then((r) => r.json()).then((r) => {
    if (r && r.rid && !reviews[r.rid]) { reviews[r.rid] = r; tellAnswered(t); render(); } }).catch(() => {});
  return t;
}
function bury(t) {
  if (!t) return;
  t.frame.remove();
  tabs = tabs.filter((x) => x !== t);
  if (sel === t.a.id) { const next = [...tabs].sort((x, y) => y.used - x.used)[0]; sel = next ? next.a.id : null; }
}
function select(t) {
  sel = t.a.id; t.unseen = false; t.used = Date.now();
  save(); render();
}
// Puts an artifact in a tab: its own if it has one (a newer version loads in place, keeping the
// scroll), else a new one. \`fresh\` is a show (or a newer version) rather than a reopen.
function place(a, { focus, fresh = true }) {
  let t = tabOf(a.id);
  if (t) {
    const newer = a.versions > t.a.versions;
    t.a = a;
    if (newer) go(t, true); else fresh = false;
  } else t = addTab(a, focus ? null : sel);
  if (focus || sel === null) select(t);
  else { if (fresh && sel !== a.id) t.unseen = true; save(); render(); }
}

function badge(rid) {
  const r = rid && reviews[rid]; if (!r) return "";
  if (r.state !== "answered") return '<span class="badge wait">pending</span>';
  const a = r.answer || {};
  const txt = a.verdict ? (a.verdict === "approve" ? "✓ approved" : "✎ changes")
    : a.pick ? "✓ " + a.pick + (a.label ? " " + a.label : "") : "✓ comment";
  return '<span class="badge ' + (a.verdict === "changes" ? "chg" : "ok") + '" title="' + esc(r.rid) + ' answered">' + esc(txt) + "</span>";
}
const copyBtn = '<button class="copy" title="Copy the link to this artifact">copy link</button>';

function render() {
  $("tabs").innerHTML = tabs.map((t) => '<div class="tab' + (t.a.id === sel ? " sel" : "") + (isPending(t.a.rid) ? " pending" : "") +
    (t.unseen ? " new" : "") + '" data-id="' + esc(t.a.id) + '" title="' + esc(location.origin + t.a.url) + '"><span class="t">' + esc(t.a.title) +
    "</span>" + (project !== null && t.a.project !== project ? '<span class="p">' + esc(t.a.project) + "</span>" : "") +
    '<button class="x" title="Close (it stays in history)">×</button></div>').join("");
  for (const t of tabs) t.frame.classList.toggle("on", t.a.id === sel);
  $("hint").hidden = tabs.length > 0;
  const buried = pending.filter((r) => !tabOf(r.artifact)).length;
  $("buried").hidden = buried === 0;
  $("buried").textContent = "◆" + buried;
  $("hist").title = "History: pending reviews and recent artifacts" + (buried ? " (" + buried + " pending review" + (buried > 1 ? "s" : "") + " not in a tab)" : "");
  $("pending").innerHTML = pending.length ? pending.map((r) =>
    '<div class="item pending' + (r.artifact === sel ? " sel" : "") + '" data-id="' + esc(r.artifact) + '"><div>' +
    '<div class="t">' + esc(r.title) + '</div><div class="m">' + esc(r.rid) + " · " + esc(r.kind) + " · " + esc(r.project) +
    (r.agent ? " · " + esc(r.agent) : "") + " · " + ago(r.created) + "</div></div>" + copyBtn + "</div>").join("")
    : '<div class="empty">none</div>';
  const groups = {};
  for (const a of artifacts.slice(0, 60)) (groups[a.project] ||= []).push(a);
  $("recent").innerHTML = Object.keys(groups).length ? Object.entries(groups).map(([p, as]) =>
    '<h3>' + esc(p) + "</h3>" + as.map((a) => '<div class="item' + (a.id === sel ? " sel" : "") + '" data-id="' + esc(a.id) +
    '"><div><div class="t">' + esc(a.title) + '</div><div class="m">' +
    esc(a.kind) + (a.versions > 1 ? " · v" + a.versions : "") + (a.agent ? " · " + esc(a.agent) : "") + " · " + ago(a.updated) +
    badge(a.rid) + "</div></div>" + copyBtn + "</div>").join("")).join("") : '<div class="empty">none</div>';
}

function drawer(open) {
  $("drawer").hidden = !open;
  $("hist").classList.toggle("on", open);
  if (open) { render(); $("drawer").focus(); }
}
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand("copy"); ta.remove(); }
  btn.textContent = "copied"; btn.classList.add("done");
  setTimeout(() => { btn.textContent = "copy link"; btn.classList.remove("done"); }, 1200);
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("#drawer") && !e.target.closest("#hist")) drawer(false); // a click outside it
  const tab = e.target.closest(".tab");
  if (tab) {
    const t = tabOf(tab.dataset.id); if (!t) return;
    if (e.target.closest(".x")) { bury(t); save(); render(); } else select(t);
    return;
  }
  if (e.target.closest("#hist")) { drawer($("drawer").hidden); return; }
  const it = e.target.closest(".item");
  if (it) {
    const a = byId(it.dataset.id); if (!a) return;
    if (e.target.closest(".copy")) { copy(location.origin + a.url, e.target.closest(".copy")); return; }
    place(a, { focus: true, fresh: false }); drawer(false);
  }
});
function cycle(step) {
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.a.id === sel);
  select(tabs[(i + step + tabs.length) % tabs.length]);
}
addEventListener("keydown", (e) => { lastActivity = Date.now();
  if (e.key === "Escape" && !$("drawer").hidden) drawer(false);
  if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); cycle(-1); }
  if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); cycle(1); } });
addEventListener("pointerdown", () => lastActivity = Date.now());
addEventListener("wheel", () => lastActivity = Date.now());

addEventListener("message", async (e) => {
  const t = tabs.find((t) => t.frame.contentWindow === e.source);
  if (!t || !e.data) return;
  const d = e.data;
  if (d.type === "shoji-scroll") { scrolls[t.a.id] = d.y; lastActivity = Date.now(); }
  if (d.type === "shoji-activity") {
    lastActivity = t.used = Date.now();
    // A click into the artifact is a click outside the drawer.
    if (!$("drawer").hidden) drawer(false);
  }
  if (d.type === "shoji-answer") {
    // Only the frame showing this exact review may answer it.
    if (!t.a.rid || d.rid !== t.a.rid) return;
    outbox.set(t.a.rid, d.answer);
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
      if (res.ok) { for (const t of tabs) if (t.a.rid === rid) t.frame.contentWindow?.postMessage({ type: "shoji-answered", answer: body.answer }, "*"); }
      else alert("Answer to " + rid + " failed: " + (body.error || res.status));
    }
  } finally { flushing = false; setStatus(); }
}
let online = false;
// Said only when something is wrong: the gateway is gone, or answers are waiting to be sent.
function setStatus() {
  const n = outbox.size, s = $("status");
  s.textContent = (online ? "live" : "offline — reconnecting…") + (n ? " · " + n + " answer" + (n > 1 ? "s" : "") + " not sent yet" : "");
  s.hidden = online && n === 0;
}

function onArtifact(a) {
  if (!mine(a) && !tabOf(a.id)) return;
  if (mine(a)) artifacts = [a, ...artifacts.filter((x) => x.id !== a.id)];
  // A new show takes the screen unless you used the page in the last 10 s; then it waits, dotted.
  place(a, { focus: !busy() });
}
function onReview(r) {
  reviews[r.rid] = { ...reviews[r.rid], ...r };
  if (mine(r)) {
    pending = pending.filter((x) => x.rid !== r.rid);
    if (r.state === "pending") pending.push(r);
  }
  if (r.state === "answered") for (const t of tabs) if (t.a.rid === r.rid) tellAnswered(t);
  render();
}

const listOf = async (p) => (await (await fetch("/api/artifacts?project=" + encodeURIComponent(p))).json());
// An artifact of any project, by id, from this page's list or else from the gateway.
async function find(id, p) {
  return (mine({ project: p }) && byId(id)) || (await listOf(p).catch(() => [])).find((x) => x.id === id);
}
// \`#open=<path>\`, where path is a gateway artifact path (/a/<project>/<slug>/v<N>/...), as is or
// URI-encoded, or a full URL on this gateway. It opens the artifact's latest version.
async function openFromHash() {
  if (!location.hash.startsWith("#open=")) return;
  let v = location.hash.slice("#open=".length);
  history.replaceState(null, "", location.pathname + location.search); // so the same link can be opened again
  if (!v.startsWith("/")) { try { v = decodeURIComponent(v); } catch { return; } }
  let u; try { u = new URL(v, location.href); } catch { return; }
  const parts = u.pathname.split("/");
  if (u.origin !== location.origin || parts[1] !== "a" || !parts[2] || !parts[3] || !/^v[0-9]+$/.test(parts[4] || "")) return;
  let p, id;
  try { p = decodeURIComponent(parts[2]); id = p + "/" + decodeURIComponent(parts[3]); } catch { return; }
  const a = await find(id, p);
  if (a) place(a, { focus: true, fresh: false }); // asked for: selected even if you're busy
}
addEventListener("hashchange", () => { if (started) openFromHash(); });

async function load() {
  artifacts = await (await fetch(scoped("/api/artifacts"))).json();
  const all = await (await fetch(scoped("/api/reviews"))).json();
  for (const r of all) reviews[r.rid] = r;
  pending = all.filter((r) => r.state === "pending");
  if (!started) {
    started = true;
    for (const s of (saved && saved.tabs) || []) { const a = await find(s.id, s.project); if (a && !tabOf(a.id)) addTab(a, null); }
    sel = tabOf(saved && saved.sel) ? saved.sel : tabs.length ? tabs[tabs.length - 1].a.id : null;
    if (sel) select(tabOf(sel));
    await openFromHash();
    if (!tabs.length) {
      // A fresh page: the newest pending review, else the newest artifact.
      const newest = (xs, k) => xs.reduce((m, x) => !m || x[k] > m[k] ? x : m, null);
      const r = newest(pending, "created"), a = (r && byId(r.artifact)) || newest(artifacts, "updated");
      if (a) place(a, { focus: true, fresh: false });
    }
  } else {
    // Back after an outage: anything shown meanwhile loads in its tab.
    for (const t of tabs) { const a = byId(t.a.id); if (a && a.versions > t.a.versions) place(a, { focus: false }); }
  }
  save(); render();
}
// The gateway was replaced by another build (a reinstall): this page may be stale too, so once
// any unsent answers reached the new gateway, reload it (on the same URL, so \`?project=\` stays;
// the tabs come back from sessionStorage).
async function reloadIfRebuilt() {
  if (BUILD === null) return;
  let h;
  try { h = await (await fetch("/api/health", { cache: "no-store" })).json(); } catch { return; }
  if (h.build === BUILD) return;
  await flush();
  if (outbox.size) return; // not sent yet: try again on the next reconnect
  save();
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
    // Back after an outage: the selected frame may hold an error page ("refused to connect"), so reload it.
    const t = tabOf(sel);
    if (wasOffline && t) { const y = scrolls[t.a.id]; t.frame.src = t.a.url + "?r=" + Date.now() + (y ? "#scroll=" + y : ""); }
    const back = wasOffline;
    wasOffline = false; online = true; lastBeat = Date.now(); setStatus(); load(); flush();
    if (back) reloadIfRebuilt();
  };
  es.onerror = () => { online = false; wasOffline = true; setStatus(); };
  es.addEventListener("ping", () => { lastBeat = Date.now(); });
  es.onmessage = (m) => { lastBeat = Date.now(); const ev = JSON.parse(m.data);
    if (ev.type === "artifact") onArtifact({ ...ev.artifact, url: urlOf(ev.artifact) });
    if (ev.type === "review") onReview(ev.review); };
}
setInterval(render, 60000);
setInterval(() => {
  if (es.readyState === EventSource.CLOSED || Date.now() - lastBeat > 40000) { online = false; wasOffline = true; setStatus(); connect(); }
}, 5000);
connect();
</script></body></html>`;
}
