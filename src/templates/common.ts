import { marked } from "marked";

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function md(s: unknown): string {
  return marked.parse(String(s ?? ""), { async: false }) as string;
}

const BASE_CSS = `
:root { --bg:#fbfaf7; --fg:#1d1d1b; --muted:#6b6a65; --line:#e3e1da; --card:#fff;
  --accent:#b4532a; --accent-soft:#f6e7df; --ok:#2f7d4f; --bad:#a8322d; }
@media (prefers-color-scheme: dark) { :root { --bg:#17171a; --fg:#e8e6e1; --muted:#9a988f;
  --line:#2e2e33; --card:#1f1f23; --accent:#e08a5e; --accent-soft:#3a2a22; --ok:#5fb98a; --bad:#e0706a; } }
* { box-sizing: border-box; }
body { margin:0; padding:24px; background:var(--bg); color:var(--fg);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
h1 { font-size: 22px; margin: 0 0 4px; }
.muted { color: var(--muted); }
button { font: inherit; padding: 6px 14px; border-radius: 6px; border: 1px solid var(--line);
  background: var(--card); color: var(--fg); cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .5; cursor: default; }
textarea { width: 100%; font: inherit; padding: 8px; border-radius: 6px; border: 1px solid var(--line);
  background: var(--card); color: var(--fg); min-height: 60px; }
.done { padding: 10px 14px; border-radius: 6px; background: var(--accent-soft); margin: 12px 0; }
code { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 0.92em; }
`;

/**
 * Wraps a template body. `rid` present means the page is a review: it can post an answer
 * to the viewer shell via postMessage (the shell, not the page, talks to the gateway).
 */
export function page(opts: { title: string; body: string; css?: string; script?: string; rid?: string }): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)}</title><style>${BASE_CSS}${opts.css ?? ""}</style></head>
<body>${opts.body}
<script>
const RID = ${JSON.stringify(opts.rid ?? null)};
function shojiAnswer(answer) {
  if (!RID) return;
  parent.postMessage({ type: "shoji-answer", rid: RID, answer }, "*");
}
// Keep scroll across in-place reloads: report position, restore from #scroll=N.
const m = /scroll=(\\d+)/.exec(location.hash);
if (m) addEventListener("load", () => scrollTo(0, +m[1]));
let st; addEventListener("scroll", () => { clearTimeout(st); st = setTimeout(() =>
  parent.postMessage({ type: "shoji-scroll", y: Math.round(scrollY) }, "*"), 150); });
for (const ev of ["pointerdown", "keydown"]) addEventListener(ev, () => parent.postMessage({ type: "shoji-activity" }, "*"));
addEventListener("message", (e) => { if (e.data?.type === "shoji-answered" && window.onShojiAnswered) window.onShojiAnswered(e.data.answer); });
${opts.script ?? ""}
</script></body></html>`;
}
