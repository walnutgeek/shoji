import { html as d2hHtml, parse as d2hParse } from "diff2html";
import type { ColorSchemeType, DiffFile } from "diff2html/lib/types";
// @ts-ignore -- text import, bundled into the binary
import D2H_CSS from "diff2html/bundles/css/diff2html.min.css" with { type: "text" };
import { esc, md, page } from "./common";

export interface DiffStep {
  file: string;
  lines?: [number, number];
  note: string;
}

/** Diff walkthrough input after `show` has resolved `base` into `patch`. */
export interface Diff {
  title: string;
  summary?: string;
  patch: string;
  steps: DiffStep[];
}

export function validateDiff(x: any): Diff {
  if (!x || typeof x.title !== "string" || !x.title) throw new Error("diff: title is required");
  if (typeof x.patch !== "string") throw new Error("diff: patch is required (show resolves `base` into it)");
  if (!Array.isArray(x.steps) || x.steps.length === 0) throw new Error("diff: at least one step is required");
  for (const s of x.steps) {
    if (!s || typeof s.file !== "string" || typeof s.note !== "string") throw new Error("diff: each step needs file and note");
    if (s.lines != null && !(Array.isArray(s.lines) && s.lines.length === 2 && s.lines.every(Number.isInteger))) {
      throw new Error(`diff: lines for ${s.file} must be [start, end]`);
    }
  }
  return x as Diff;
}

function fileName(f: DiffFile) {
  return f.newName === "/dev/null" ? f.oldName : f.newName;
}

/** Keeps only the hunks overlapping [start, end] in the new file (old file for deletions). */
function slice(f: DiffFile, lines?: [number, number]): DiffFile {
  if (!lines) return f;
  const [a, b] = lines;
  const blocks = f.blocks.filter((blk) => {
    const nums = blk.lines.map((l) => l.newNumber ?? l.oldNumber).filter((n): n is number => typeof n === "number");
    if (!nums.length) return false;
    return Math.min(...nums) <= b && Math.max(...nums) >= a;
  });
  return { ...f, blocks: blocks.length ? blocks : f.blocks };
}

function render(files: DiffFile[]) {
  const opts = { drawFileList: false, matching: "lines" as const, colorScheme: "auto" as ColorSchemeType };
  return `<div class="fmt line-by-line">${d2hHtml(files, { ...opts, outputFormat: "line-by-line" })}</div>
<div class="fmt side-by-side">${d2hHtml(files, { ...opts, outputFormat: "side-by-side" })}</div>`;
}

const CSS = `
${D2H_CSS}
body { padding-bottom: 80px; }
.summary { max-width: 900px; margin: 8px 0 16px; }
.toolbar { position: sticky; top: 0; z-index: 5; background: var(--bg); padding: 8px 0; display: flex; gap: 8px; align-items: center; border-bottom: 1px solid var(--line); }
.toolbar .spacer { flex: 1; }
.step { border: 1px solid var(--line); border-radius: 10px; margin: 16px 0; background: var(--card); overflow: hidden; }
.step.current { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
.step header { padding: 10px 14px; border-bottom: 1px solid var(--line); }
.step header .loc { font: 13px ui-monospace, monospace; color: var(--muted); }
.step .note p { margin: 4px 0; }
.step .cbox { padding: 10px 14px; border-top: 1px solid var(--line); }
.missing { padding: 10px 14px; color: var(--muted); }
body.sbs .line-by-line, body:not(.sbs) .side-by-side { display: none; }
.d2h-file-wrapper { margin: 0; border: 0; border-radius: 0; }
.footer { position: fixed; bottom: 0; left: 0; right: 0; padding: 10px 24px; background: var(--bg); border-top: 1px solid var(--line); display: flex; gap: 8px; align-items: center; }
h2.also { font-size: 16px; margin-top: 28px; }
`;

export function renderDiff(d: Diff, rid?: string): string {
  const files = d2hParse(d.patch);
  const byName = new Map(files.map((f) => [fileName(f), f]));
  const mentioned = new Set(d.steps.map((s) => s.file));

  const steps = d.steps.map((s, i) => {
    const f = byName.get(s.file);
    const loc = esc(s.file) + (s.lines ? `:${s.lines[0]}-${s.lines[1]}` : "");
    return `<section class="step" id="step-${i + 1}" data-step="${i + 1}" data-file="${esc(s.file)}" data-lines='${JSON.stringify(s.lines ?? null)}'>
  <header><div class="loc">Step ${i + 1}/${d.steps.length} · ${loc}</div><div class="note">${md(s.note)}</div></header>
  ${f ? render([slice(f, s.lines)]) : `<div class="missing">No changes to ${esc(s.file)} in this diff.</div>`}
  ${rid ? `<div class="cbox"><textarea placeholder="Comment on this step (optional)"></textarea></div>` : ""}
</section>`;
  }).join("");

  const others = files.filter((f) => !mentioned.has(fileName(f)));
  const body = `
<h1>${esc(d.title)}</h1>
<div class="muted">${rid ? `Review ${esc(rid)} · ` : ""}${files.length} file${files.length === 1 ? "" : "s"} changed · ←/→ move between steps</div>
${d.summary ? `<div class="summary">${md(d.summary)}</div>` : ""}
<div class="toolbar"><button id="prev">← Prev</button><button id="next">Next →</button>
  <span class="muted" id="pos"></span><span class="spacer"></span><button id="fmt">Side by side</button></div>
${steps}
${others.length ? `<h2 class="also">Also changed (${others.length})</h2>${render(others)}` : ""}
${rid ? `<div class="footer"><button class="primary" id="approve">Approve</button><button id="changes">Request changes</button><span class="muted" id="done"></span></div>` : ""}`;

  const script = `
const steps = [...document.querySelectorAll(".step")];
let cur = -1;
function go(i) { if (!steps.length) return; cur = Math.max(0, Math.min(steps.length - 1, i));
  steps.forEach((s, j) => s.classList.toggle("current", j === cur));
  steps[cur].scrollIntoView({ behavior: "smooth", block: "start" });
  document.getElementById("pos").textContent = "Step " + (cur + 1) + " of " + steps.length; }
document.getElementById("prev").onclick = () => go(cur - 1);
document.getElementById("next").onclick = () => go(cur + 1);
document.getElementById("fmt").onclick = (e) => { const on = document.body.classList.toggle("sbs"); e.target.textContent = on ? "Unified" : "Side by side"; };
addEventListener("keydown", (e) => { if (e.target.tagName === "TEXTAREA") return;
  if (e.key === "ArrowRight") go(cur + 1); if (e.key === "ArrowLeft") go(cur - 1); });
function comments() { return steps.map((s) => ({ step: +s.dataset.step, file: s.dataset.file, lines: JSON.parse(s.dataset.lines),
  text: s.querySelector("textarea")?.value.trim() })).filter((c) => c.text).map((c) => c.lines ? c : (delete c.lines, c)); }
function send(verdict) { shojiAnswer({ verdict, comments: comments() }); }
document.getElementById("approve")?.addEventListener("click", () => send("approve"));
document.getElementById("changes")?.addEventListener("click", () => send("changes"));
window.onShojiAnswered = (a) => { document.querySelectorAll("button#approve,button#changes,textarea").forEach((b) => b.disabled = true);
  document.getElementById("done").textContent = "Answered: " + a.verdict; };`;
  return page({ title: d.title, body, css: CSS, script, rid });
}
