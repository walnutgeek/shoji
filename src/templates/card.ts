import { esc, md, page } from "./common";

export interface CardOption {
  key: string;
  label: string;
  summary?: string;
  pros?: string[];
  cons?: string[];
}

export interface Card {
  title: string;
  context?: string;
  options: CardOption[];
  recommend?: string;
  why?: string;
  allow_comment?: boolean;
}

export function validateCard(x: any): Card {
  if (!x || typeof x.title !== "string" || !x.title) throw new Error("card: title is required");
  if (!Array.isArray(x.options) || x.options.length < 2) throw new Error("card: at least 2 options are required");
  const keys = new Set<string>();
  for (const o of x.options) {
    if (!o || typeof o.key !== "string" || typeof o.label !== "string") throw new Error("card: each option needs key and label");
    if (keys.has(o.key)) throw new Error(`card: duplicate option key ${o.key}`);
    keys.add(o.key);
  }
  if (x.recommend != null && !keys.has(x.recommend)) throw new Error(`card: recommend ${x.recommend} is not an option key`);
  return x as Card;
}

const CSS = `
.context { margin: 8px 0 18px; max-width: 900px; }
.options { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
.opt { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px;
  display: flex; flex-direction: column; gap: 8px; }
.opt.rec { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
.opt h2 { font-size: 17px; margin: 0; display: flex; gap: 8px; align-items: baseline; }
.key { font: 12px ui-monospace, monospace; border: 1px solid var(--line); border-radius: 4px; padding: 0 5px; color: var(--muted); }
.star { color: var(--accent); font-size: 13px; font-weight: 600; }
.opt ul { margin: 0; padding-left: 18px; }
.pro::marker { content: "+  "; color: var(--ok); } .con::marker { content: "−  "; color: var(--bad); }
.opt .summary p { margin: 0; }
.opt button { margin-top: auto; }
.why { margin: 16px 0; padding: 10px 14px; border-left: 3px solid var(--accent); background: var(--accent-soft); border-radius: 0 6px 6px 0; }
.comment { margin-top: 14px; max-width: 900px; }
.comment-row { display: flex; gap: 8px; margin-top: 6px; }
`;

export function renderCard(c: Card, rid?: string): string {
  const opts = c.options.map((o, i) => `
  <section class="opt${o.key === c.recommend ? " rec" : ""}">
    <h2><span class="key">${i + 1}</span>${esc(o.key)} · ${esc(o.label)}${o.key === c.recommend ? ' <span class="star">★ recommended</span>' : ""}</h2>
    ${o.summary ? `<div class="summary">${md(o.summary)}</div>` : ""}
    ${(o.pros?.length || o.cons?.length) ? `<ul>${(o.pros ?? []).map((p) => `<li class="pro">${esc(p)}</li>`).join("")}${(o.cons ?? []).map((p) => `<li class="con">${esc(p)}</li>`).join("")}</ul>` : ""}
    ${rid ? `<button class="pick${o.key === c.recommend ? " primary" : ""}" data-key="${esc(o.key)}">Pick ${esc(o.key)}</button>` : ""}
  </section>`).join("");

  const body = `
  <h1>${esc(c.title)}</h1>
  ${rid ? `<div class="muted">Decision ${esc(rid)} · press 1–${c.options.length} to pick</div>` : ""}
  ${c.context ? `<div class="context">${md(c.context)}</div>` : ""}
  <div class="options">${opts}</div>
  ${c.why ? `<div class="why"><strong>Why ${esc(c.recommend ?? "")}:</strong> ${esc(c.why)}</div>` : ""}
  ${rid && c.allow_comment !== false ? `<div class="comment"><label class="muted" for="comment">Comment (optional; send alone to answer without picking)</label>
    <textarea id="comment"></textarea><div class="comment-row"><button id="send-comment">Send comment only</button></div></div>` : ""}
  <div id="done"></div>`;

  const script = `
const keys = ${JSON.stringify(c.options.map((o) => o.key))};
const comment = () => document.getElementById("comment")?.value.trim() || undefined;
function lock(answer) {
  document.querySelectorAll("button").forEach((b) => b.disabled = true);
  document.getElementById("done").innerHTML = '<div class="done">Answered: ' +
    (answer.pick ? "<strong>" + answer.pick + "</strong>" : "comment only") + (answer.comment ? " — " + answer.comment.replace(/</g, "&lt;") : "") + "</div>";
}
window.onShojiAnswered = lock;
function pick(key) { if (!RID) return; const a = { pick: key, comment: comment() }; shojiAnswer(a); }
document.querySelectorAll("button.pick").forEach((b) => b.onclick = () => pick(b.dataset.key));
document.getElementById("send-comment")?.addEventListener("click", () => { const c = comment(); if (c) shojiAnswer({ pick: null, comment: c }); });
addEventListener("keydown", (e) => {
  if (e.target.tagName === "TEXTAREA") return;
  const i = Number(e.key) - 1; if (i >= 0 && i < keys.length) pick(keys[i]);
});`;
  return page({ title: c.title, body, css: CSS, script, rid });
}
