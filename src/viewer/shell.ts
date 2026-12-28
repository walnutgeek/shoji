// The viewer shell (ADR 0006): a one-line strip of up to three viewer tabs, a history drawer of
// pending reviews and recent artifacts, and one sandboxed iframe per tab. Only this page talks to
// the answer API; artifacts run in opaque-origin iframes and can only postMessage. An answer is
// accepted solely from the frame whose tab shows that exact review.
// `/?project=<p>` lists (and opens new shows of) only that project's artifacts and reviews: a
// Shoji space's viewer tile opens it so for the space's project.
// `#open=<gateway path>` (on load, or set later without a reload) opens that artifact as the
// selected tab, any project's; the client uses it for links clicked in a terminal.
// `#server=<port>&path=…&label=…&url=…` (see serverTarget; read like `#open=`) opens a box server
// tab (ADR 0007): a frame on `http://p<port>.localhost:<gateway port><path>`, which the gateway
// proxies to the box's own loopback port. Its label is `<label>:<port>` with a ⚙ mark, and its
// tooltip the page it is on (the link clicked, until it goes elsewhere). The same port again navigates its tab. It is sandboxed like an artifact
// plus `allow-same-origin`, so a dev server's storage and cookies work. It is another site than the
// shell, where a cookie with no SameSite would be dropped as Lax, so the gateway marks such a one
// `SameSite=None; Secure` (src/box-server.ts); one the server sets Lax or Strict is still dropped. Its origin
// still isn't the shell's, and the shell takes no messages from it, an answer least of all. It leaves to make room
// as a plain artifact would, but it is no artifact: never in history, so a closed one is forgotten.
// It is kept across a reload like the other tabs, and reopens at the page it was on.
// In a Shoji viewer tile, the page has the client's preload (`window.shojiViewer`, #53): while a box
// server tab is selected, ← → ↻ at the strip's right end go back, forward and refresh in it. Electron
// main keeps each box server tab's pages (its frame is another origin's), and tells the page where
// one is now and whether back and forward go anywhere. Without the preload (a plain browser) there
// are no buttons; artifact tabs never have them.
import { artifactUrl, mostRecentlyUsed, openTarget, serverTarget, tabToClose } from "./tabs";

// `build` is the gateway build serving the page (null: don't check), written into the page's
// script here, so the page and the gateway can't disagree on how it gets there.
export function shellHtml(build: string | null): string {
  // As a JS literal inside <script>: no "<" in it, so it can't end the script.
  const buildLiteral = JSON.stringify(build).replace(/</g, "\\u003c");
  // The tab rules, each under its own name (the release build renames the functions themselves).
  const embedded = Object.entries({ tabToClose, mostRecentlyUsed, artifactUrl, openTarget, serverTarget })
    .map(([name, fn]) => "const " + name + " = " + fn.toString() + ";").join("\n");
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
.tab.server .t::before { content: "⚙ "; }
.tab .p { font-size: 11px; color: var(--muted); max-width: 80px; overflow: hidden; text-overflow: ellipsis; }
.tab.new .t::after { content: " •"; color: var(--accent); }
.tab .x { font: inherit; border: 0; background: transparent; color: var(--muted); cursor: pointer; padding: 0 5px; border-radius: 4px; }
.tab .x:hover { background: var(--line); color: var(--fg); }
header > button { font: inherit; font-size: 12px; margin: 5px 0; padding: 0 8px; border: 1px solid var(--line); border-radius: 5px; background: transparent; color: var(--fg); cursor: pointer; flex: none; }
header > button.on { border-color: var(--accent); }
#hist { display: flex; align-items: center; padding: 0 6px; color: var(--muted); }
#hist:hover, #hist.on { color: var(--fg); }
#hist svg { display: block; }
#buried { color: var(--accent); font-weight: 600; margin-left: 4px; }
/* Back, forward and refresh for a box server tab, at the strip's right end (#53). */
#nav-back { margin-left: auto; }
header > button.nav { font-size: 14px; padding: 0 7px; }
header > button.nav:disabled { opacity: .35; cursor: default; }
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
  <button id="hist" title="History: pending reviews and recent artifacts" aria-label="History"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg><span id="buried" hidden></span></button>
  <div id="tabs"></div>
  <span id="status" hidden>connecting…</span>
  <button id="nav-back" class="nav" data-nav="back" title="Back" aria-label="Back" hidden>←</button>
  <button id="nav-forward" class="nav" data-nav="forward" title="Forward" aria-label="Forward" hidden>→</button>
  <button id="nav-reload" class="nav" data-nav="reload" title="Refresh" aria-label="Refresh" hidden>↻</button>
</header>
<main><div id="hint"><div>Nothing shown yet. Agents push here with <code>show</code>.</div></div>
  <div id="drawer" tabindex="-1" hidden>
    <h3>Pending reviews</h3><div id="pending"></div>
    <h3>Recent</h3><div id="recent"></div>
  </div></main>
<script>
const $ = (id) => document.getElementById(id);
const BUILD = ${buildLiteral}; // the gateway build that served this page
${embedded}
const MAX_TABS = 3;
const project = new URLSearchParams(location.search).get("project");
const mine = (x) => project === null || x.project === project;
const scoped = (path) => project === null ? path : path + (path.includes("?") ? "&" : "?") + "project=" + encodeURIComponent(project);
if (project !== null) document.title = "Shoji · " + project;
let artifacts = [], pending = []; // this page's project's (all of them without ?project=)
const reviews = {};            // rid -> review (state, answer), of any project a tab shows
// The open tabs in strip order: { artifact, frame, used: last selected or used, unseen,
// loadedAt: when its frame last finished loading anything, an error page included }. A box
// server's tab has a stand-in for its artifact (see serverTab), with \`server\` set, and \`nav\`:
// what the client last said about its back and forward (see NAV).
let tabs = [], selected = null;
let lastActivity = 0;
const scrolls = {};            // artifact id -> y
let started = false;           // the first load is done: tabs restored, #open= read
// The tabs survive a reload (a new gateway build reloads the page): per window, and per project.
const KEY = "shoji-tabs" + (project === null ? "" : ":" + project);
let saved = null;
try { saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch {}
function save() {
  try { sessionStorage.setItem(KEY, JSON.stringify({ tabs: tabs.map((tab) => tab.artifact.server ? { server: tab.artifact.server }
    : { id: tab.artifact.id, project: tab.artifact.project }),
    sel: selected ? selected.artifact.id : null })); } catch {}
}

const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 60 ? "now" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d"; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");
const byId = (id) => artifacts.find((a) => a.id === id);
const tabOf = (id) => tabs.find((tab) => tab.artifact.id === id);
const busy = () => Date.now() - lastActivity < 10000;
// A review we haven't heard about yet is taken as pending: the safe guess for keeping its tab.
const isPending = (rid) => !!rid && (!reviews[rid] || reviews[rid].state === "pending");
const answered = (rid) => !!rid && reviews[rid]?.state === "answered";
const kindOf = (tab) => answered(tab.artifact.rid) ? "answered" : isPending(tab.artifact.rid) ? "pending" : "plain";
const tellAnswered = (tab) => { const r = reviews[tab.artifact.rid];
  if (answered(tab.artifact.rid)) tab.frame.contentWindow?.postMessage({ type: "shoji-answered", answer: r.answer }, "*"); };

// Loads the tab's artifact in its frame: at the top, or where you had scrolled to. \`bust\` makes
// the URL one the frame hasn't loaded before, so it navigates even off an error page.
function navigate(tab, { keepScroll = false, bust = false } = {}) {
  if (tab.artifact.server) { tab.frame.src = tab.artifact.url; return; } // the box server's own URL, as is
  const y = keepScroll ? scrolls[tab.artifact.id] : 0;
  tab.frame.src = tab.artifact.url + (bust ? "?r=" + Date.now() : "") + (y ? "#scroll=" + y : "");
}
// \`keep\` is the tab that must not make room (see tabToClose).
function addTab(a, keep) {
  if (tabs.length >= MAX_TABS) closeTab(tabToClose(tabs, keep, kindOf));
  const frame = document.createElement("iframe");
  // A box server gets an origin of its own (p<port>.localhost), never the shell's.
  frame.setAttribute("sandbox", "allow-scripts allow-popups allow-forms allow-modals" + (a.server ? " allow-same-origin" : ""));
  const tab = { artifact: a, frame, used: Date.now(), unseen: false, loadedAt: 0 };
  frame.addEventListener("load", () => {
    tab.loadedAt = Date.now();
    // Reopening an answered review: tell the template so it locks and shows the answer.
    tellAnswered(tab);
  });
  document.querySelector("main").appendChild(frame);
  tabs.push(tab);
  navigate(tab);
  // Another project's review isn't in this page's lists: ask for its state, to lock it if answered.
  if (a.rid && !reviews[a.rid]) fetch("/api/reviews/" + a.rid).then((r) => r.json()).then((r) => {
    if (r && r.rid && !reviews[r.rid]) { reviews[r.rid] = r; tellAnswered(tab); render(); } }).catch(() => {});
  return tab;
}
// Closes a tab; its artifact stays in history. If it was the selected one, the most recently
// used of the rest is selected.
function closeTab(tab) {
  if (!tab) return;
  tab.frame.remove();
  tabs = tabs.filter((x) => x !== tab);
  if (selected === tab) selected = mostRecentlyUsed(tabs) || null;
}
function select(tab) {
  selected = tab; tab.unseen = false; tab.used = Date.now();
  save(); render();
}
// Puts an artifact in a tab: its own if it has one (a newer version loads in place, keeping the
// scroll), else a new one. \`fresh\` is a show (or a newer version) rather than a reopen.
function showInTab(a, { focus, fresh = true }) {
  let tab = tabOf(a.id);
  if (tab) {
    const newer = a.versions > tab.artifact.versions;
    tab.artifact = a;
    if (newer) navigate(tab, { keepScroll: true }); else fresh = false;
  } else tab = addTab(a, focus ? null : selected);
  if (focus || selected === null) select(tab);
  else { if (fresh && selected !== tab) tab.unseen = true; save(); render(); }
}
// A box server's tab (\`s\` as serverTarget gives it), one per port: its own if open, navigated to
// the new path, else a new one. It only opens on your click, so it is always selected.
const serverTab = (s) => ({ id: "server:" + s.port, server: s, title: s.label + ":" + s.port,
  url: "http://p" + s.port + ".localhost" + (location.port ? ":" + location.port : "") + s.path });
function showServer(s) {
  const a = serverTab(s);
  let tab = tabOf(a.id);
  if (tab) { tab.artifact = a; navigate(tab); } else tab = addTab(a, null);
  select(tab);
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

// The client's viewer preload (client/src/preload/viewer.ts), in a Shoji viewer tile only: Electron
// main keeps each box server tab's back and forward, since its frame is another origin's. The page
// tells it which box server tab is selected, asks it to go back, forward or refresh, and hears
// where a box server tab is now. In a plain browser there is none, and no buttons.
const NAV = window.shojiViewer || null;
let navPort; // the selected box server's port main was last told (null: none)
if (NAV) NAV.onState((st) => {
  const tab = tabOf("server:" + st.port);
  if (!tab) return;
  tab.nav = st;
  // On another page than its link's, the tab keeps that one, for its tooltip and to reopen there
  // after a reload or an outage: as the box names it, at the link's host.
  let path = null;
  try { const u = new URL(st.url); path = u.pathname + u.search + u.hash; } catch {}
  const s = tab.artifact.server;
  if (path && path !== s.path) {
    let origin = "http://localhost:" + s.port;
    try { origin = new URL(s.url).origin; } catch {}
    tab.artifact = serverTab({ ...s, path, url: (origin + path).slice(0, 2048) });
    save();
  }
  render();
});
function renderNav() {
  const s = selected && selected.artifact.server ? selected : null;
  const port = s ? s.artifact.server.port : null;
  if (NAV && port !== navPort) { navPort = port; NAV.select(port); }
  for (const id of ["nav-back", "nav-forward", "nav-reload"]) $(id).hidden = !NAV || !s;
  $("nav-back").disabled = !(s && s.nav && s.nav.canBack);
  $("nav-forward").disabled = !(s && s.nav && s.nav.canForward);
}

function render() {
  renderNav();
  const selId = selected ? selected.artifact.id : null;
  $("tabs").innerHTML = tabs.map((tab) => { const a = tab.artifact;
    return '<div class="tab' + (tab === selected ? " sel" : "") + (isPending(a.rid) ? " pending" : "") + (a.server ? " server" : "") +
    (tab.unseen ? " new" : "") + '" data-id="' + esc(a.id) + '" title="' + esc(a.server ? a.server.url : location.origin + a.url) + '"><span class="t">' + esc(a.title) +
    "</span>" + (!a.server && project !== null && a.project !== project ? '<span class="p">' + esc(a.project) + "</span>" : "") +
    '<button class="x" title="' + (a.server ? "Close" : "Close (it stays in history)") + '">×</button></div>'; }).join("");
  for (const tab of tabs) tab.frame.classList.toggle("on", tab === selected);
  $("hint").hidden = tabs.length > 0;
  const buried = pending.filter((r) => !tabOf(r.artifact)).length;
  $("buried").hidden = buried === 0;
  $("buried").textContent = "◆" + buried;
  $("hist").title = "History: pending reviews and recent artifacts" + (buried ? " (" + buried + " pending review" + (buried > 1 ? "s" : "") + " not in a tab)" : "");
  $("pending").innerHTML = pending.length ? pending.map((r) =>
    '<div class="item pending' + (r.artifact === selId ? " sel" : "") + '" data-id="' + esc(r.artifact) + '"><div>' +
    '<div class="t">' + esc(r.title) + '</div><div class="m">' + esc(r.rid) + " · " + esc(r.kind) + " · " + esc(r.project) +
    (r.agent ? " · " + esc(r.agent) : "") + " · " + ago(r.created) + "</div></div>" + copyBtn + "</div>").join("")
    : '<div class="empty">none</div>';
  const groups = {};
  for (const a of artifacts.slice(0, 60)) (groups[a.project] ||= []).push(a);
  $("recent").innerHTML = Object.keys(groups).length ? Object.entries(groups).map(([p, as]) =>
    '<h3>' + esc(p) + "</h3>" + as.map((a) => '<div class="item' + (a.id === selId ? " sel" : "") + '" data-id="' + esc(a.id) +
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
  const tabEl = e.target.closest(".tab");
  if (tabEl) {
    const tab = tabOf(tabEl.dataset.id); if (!tab) return;
    if (e.target.closest(".x")) { closeTab(tab); save(); render(); } else select(tab);
    return;
  }
  if (e.target.closest("#hist")) { drawer($("drawer").hidden); return; }
  const nav = e.target.closest("header > button.nav");
  if (nav) { if (NAV) NAV.nav(nav.dataset.nav); return; }
  const it = e.target.closest(".item");
  if (it) {
    const a = byId(it.dataset.id); if (!a) return;
    if (e.target.closest(".copy")) { copy(location.origin + a.url, e.target.closest(".copy")); return; }
    showInTab(a, { focus: true, fresh: false }); drawer(false);
  }
});
function cycle(step) {
  if (!tabs.length) return;
  const i = tabs.indexOf(selected);
  select(tabs[(i + step + tabs.length) % tabs.length]);
}
addEventListener("keydown", (e) => { lastActivity = Date.now();
  if (e.key === "Escape" && !$("drawer").hidden) drawer(false);
  if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); cycle(-1); }
  if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); cycle(1); } });
addEventListener("pointerdown", () => lastActivity = Date.now());
addEventListener("wheel", () => lastActivity = Date.now());
// A click into an artifact moves the focus into its frame, and the shell's window loses it. That
// is using the page, and a click outside the drawer. The templates say so with shoji-activity
// too, but a freeform page doesn't.
addEventListener("blur", () => {
  const tab = tabs.find((t) => t.frame === document.activeElement);
  if (!tab) return;
  lastActivity = tab.used = Date.now();
  if (!$("drawer").hidden) drawer(false);
});

addEventListener("message", async (e) => {
  const tab = tabs.find((t) => t.frame.contentWindow === e.source);
  // A box server isn't a Shoji page: nothing it posts is taken, an answer least of all.
  if (!tab || !e.data || tab.artifact.server) return;
  const d = e.data;
  if (d.type === "shoji-scroll") { scrolls[tab.artifact.id] = d.y; lastActivity = Date.now(); }
  if (d.type === "shoji-activity") {
    lastActivity = tab.used = Date.now();
    // A click into the artifact is a click outside the drawer.
    if (!$("drawer").hidden) drawer(false);
  }
  if (d.type === "shoji-answer") {
    // Only the frame showing this exact review may answer it.
    if (!tab.artifact.rid || d.rid !== tab.artifact.rid) return;
    outbox.set(tab.artifact.rid, d.answer);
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
      if (res.ok) {
        // As the feed will say soon after; the frame locks now.
        reviews[rid] = { ...reviews[rid], rid, state: "answered", answer: body.answer };
        for (const tab of tabs) if (tab.artifact.rid === rid) tellAnswered(tab);
      }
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
  showInTab(a, { focus: !busy() });
}
function onReview(r) {
  reviews[r.rid] = { ...reviews[r.rid], ...r };
  if (mine(r)) {
    pending = pending.filter((x) => x.rid !== r.rid);
    if (r.state === "pending") pending.push(r);
  }
  if (r.state === "answered") for (const tab of tabs) if (tab.artifact.rid === r.rid) tellAnswered(tab);
  render();
}

const listOf = async (p) => (await (await fetch("/api/artifacts?project=" + encodeURIComponent(p))).json());
// An artifact of any project, by id, from this page's list or else from the gateway.
async function findArtifact(id, p) {
  return (mine({ project: p }) && byId(id)) || (await listOf(p).catch(() => [])).find((x) => x.id === id);
}
// \`#open=<path>\` (see openTarget) opens the artifact's latest version; \`#server=\` (see
// serverTarget) a box server.
async function openFromHash() {
  const open = location.hash.startsWith("#open="), server = location.hash.startsWith("#server=");
  if (!open && !server) return;
  const value = location.hash.slice(location.hash.indexOf("=") + 1);
  history.replaceState(null, "", location.pathname + location.search); // so the same link can be opened again
  if (server) { const s = serverTarget(value); if (s) showServer(s); return; }
  const target = openTarget(value, location.href);
  if (!target) return;
  const a = await findArtifact(target.id, target.project);
  if (a) showInTab(a, { focus: true, fresh: false }); // asked for: selected even if you're busy
}
addEventListener("hashchange", () => { if (started) openFromHash(); });

async function load() {
  artifacts = await (await fetch(scoped("/api/artifacts"))).json();
  const all = await (await fetch(scoped("/api/reviews"))).json();
  for (const r of all) reviews[r.rid] = r;
  pending = all.filter((r) => r.state === "pending");
  if (!started) {
    started = true;
    for (const s of (saved && saved.tabs) || []) {
      const a = s.server ? serverTab(s.server) : await findArtifact(s.id, s.project);
      if (a && !tabOf(a.id)) addTab(a, null);
    }
    const restored = tabOf(saved && saved.sel) || mostRecentlyUsed(tabs);
    if (restored) select(restored);
    await openFromHash();
    if (!tabs.length) {
      // A fresh page: the newest pending review, else the newest artifact.
      const newest = (xs, k) => xs.reduce((m, x) => !m || x[k] > m[k] ? x : m, null);
      const r = newest(pending, "created"), a = (r && byId(r.artifact)) || newest(artifacts, "updated");
      if (a) showInTab(a, { focus: true, fresh: false });
    }
  } else {
    // Back after an outage: anything shown meanwhile loads in its tab.
    for (const tab of tabs) { const a = byId(tab.artifact.id); if (a && a.versions > tab.artifact.versions) showInTab(a, { focus: false }); }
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
// \`offlineSince\`: when the outage under way was noticed, else null. A gateway that stops closes
// the feed at once, so that is when its frames start getting error pages.
let es = null, lastBeat = 0, offlineSince = null;
function wentOffline() {
  online = false;
  if (offlineSince === null) offlineSince = Date.now();
  setStatus();
}
function connect() {
  if (es) es.close();
  es = new EventSource("/api/feed");
  lastBeat = Date.now();
  es.onopen = () => {
    // Back after an outage: a frame that loaded anything since the gateway went away may hold an
    // error page ("refused to connect"), so it reloads. So does the selected one, whatever it
    // did. The other hidden tabs keep what they have, a half-filled form included.
    const back = offlineSince !== null;
    if (back) for (const tab of tabs) if (tab === selected || tab.loadedAt >= offlineSince) navigate(tab, { keepScroll: true, bust: true });
    offlineSince = null; online = true; lastBeat = Date.now(); setStatus(); load(); flush();
    if (back) reloadIfRebuilt();
  };
  es.onerror = wentOffline;
  es.addEventListener("ping", () => { lastBeat = Date.now(); });
  es.onmessage = (m) => { lastBeat = Date.now(); const ev = JSON.parse(m.data);
    if (ev.type === "artifact") onArtifact({ ...ev.artifact, url: artifactUrl(ev.artifact) });
    if (ev.type === "review") onReview(ev.review); };
}
setInterval(render, 60000);
setInterval(() => {
  if (es.readyState === EventSource.CLOSED || Date.now() - lastBeat > 40000) { wentOffline(); connect(); }
}, 5000);
connect();
</script></body></html>`;
}
