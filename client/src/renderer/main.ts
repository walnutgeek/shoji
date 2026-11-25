// The window: the box's first space, its terminal tiles in one fixed row (the layout engine is
// ticket 05, the sidebar ticket 07). Each live tile is an xterm.js (WebGL renderer) attached
// through the runtime adapter; a finished one shows its last screen and exit status.
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { AGENT_KINDS } from "../space/doc";
import type { AgentKind, BoxState, ShojiApi, SpaceView, TileStatus, TileView } from "../shared/api";

declare global {
  interface Window {
    shoji: ShojiApi;
    /** For the smoke test: each tile's xterm, by tile id. */
    shojiTerms: Record<string, Terminal>;
  }
}

interface TileUi {
  el: HTMLElement;
  label: HTMLElement;
  status: HTMLElement;
  overlay: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  attached: boolean;
  /** The last screen and exit status have been written (once the program ended). */
  ended: boolean;
}

const { spaces: api, tile: tileApi } = window.shoji;
const bar = document.getElementById("bar")!;
const row = document.getElementById("row")!;
const tiles = new Map<string, TileUi>();
window.shojiTerms = {};
let shownSpace: string | null = null;

tileApi.onData((id, bytes) => {
  const t = tiles.get(id);
  // Acknowledge output once xterm has written it: that is hc's credit flow control.
  if (t) t.term.write(bytes, () => tileApi.consumed(id, bytes.byteLength));
  else tileApi.consumed(id, bytes.byteLength);
});
tileApi.onEnd((id, ended) => {
  const t = tiles.get(id);
  if (!t) return;
  t.attached = false;
  if (ended.reason === "detached" || ended.reason === "closed") return;
  t.ended = true;
  t.term.write(`\r\n\x1b[2m[${ended.reason}${ended.exitCode === null ? "" : ` ${ended.exitCode}`}]\x1b[0m\r\n`);
});
// While the line is down the screen stays as it was, dimmed under a "reconnecting" overlay;
// hc's first paint after reattaching brings it up to date.
tileApi.onLink((id, state) => tiles.get(id)?.overlay.classList.toggle("shown", state === "reconnecting"));

api.onState(render);
void api.state().then(render, (e: Error) => {
  bar.replaceChildren(el("span", { class: "error" }, `cannot reach the box: ${e.message}`));
});

function render(state: BoxState): void {
  const space = state.spaces[0] ?? null;
  document.title = space ? `Shoji — ${state.box} · ${space.project}` : `Shoji — ${state.box}`;
  if ((space?.id ?? null) !== shownSpace || !bar.hasChildNodes()) renderBar(space);
  shownSpace = space?.id ?? null;
  const want = space?.tiles ?? [];
  for (const [id, t] of tiles) {
    if (want.some((w) => w.id === id)) continue;
    tiles.delete(id);
    delete window.shojiTerms[id];
    if (t.attached) void tileApi.detach(id);
    t.term.dispose();
    t.el.remove();
  }
  for (const tile of want) {
    const t = tiles.get(tile.id) ?? mount(tile);
    row.append(t.el); // in row order
    update(tile, t);
  }
}

function renderBar(space: SpaceView | null): void {
  if (space) {
    const add = el("button", { "data-testid": "add-shell" }, "+ shell");
    add.onclick = () => void api.addShell(space.id).catch(report);
    bar.replaceChildren(el("strong", {}, space.project), el("span", {}, `${space.agent} · ${space.dir}`), add);
    return;
  }
  const dir = el("input", { "data-testid": "space-dir", placeholder: "project directory on the box" }) as HTMLInputElement;
  const agent = el("select", { "data-testid": "space-agent" }, ...AGENT_KINDS.map((a) => el("option", { value: a }, a))) as HTMLSelectElement;
  const create = el("button", { "data-testid": "create-space" }, "Create space");
  const form = el("form", {}, el("span", {}, "New space:"), dir, agent, create);
  form.style.display = "contents";
  form.onsubmit = (e) => {
    e.preventDefault();
    if (dir.value.trim()) void api.create({ dir: dir.value.trim(), agent: agent.value as AgentKind }).catch(report);
  };
  bar.replaceChildren(form);
}

function mount(tile: TileView): TileUi {
  const label = el("span", {});
  const status = el("span", { class: "status", "data-testid": "status" });
  const close = el("button", { class: "close", "data-testid": "close", title: "Close" }, "×");
  const termEl = el("div", { class: "term" });
  const overlay = el("div", { class: "reconnecting", "data-testid": "reconnecting", "aria-live": "polite" }, el("span", {}, "Reconnecting…"));
  termEl.append(overlay);
  const root = el("section", { class: "tile", "data-testid": "tile", "data-tile-id": tile.id, "data-type": tile.type }, el("header", {}, label, status, close), termEl);
  row.append(root);

  const term = new Terminal({ scrollback: 10_000, fontFamily: "monospace", fontSize: 14, allowProposedApi: true });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(termEl);
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch (e) {
    console.warn("WebGL renderer unavailable, using the DOM renderer", e);
  }
  fit.fit();
  term.onData((data) => tileApi.input(tile.id, data));
  term.onResize(({ cols, rows }) => tileApi.resize(tile.id, { cols, rows }));
  new ResizeObserver(() => fit.fit()).observe(termEl);
  close.onclick = () => void closeTile(tile.id);

  const t: TileUi = { el: root, label, status, overlay, term, fit, attached: false, ended: false };
  tiles.set(tile.id, t);
  window.shojiTerms[tile.id] = term;
  return t;
}

function update(tile: TileView, t: TileUi): void {
  t.label.textContent = tile.type + (tile.pinned ? " · pinned" : "");
  t.status.textContent = statusText(tile.status);
  t.status.classList.toggle("finished", tile.status.state !== "live");
  t.el.dataset.state = tile.status.state;
  if (tile.status.state === "live" && !t.attached && !t.ended) {
    t.attached = true;
    tileApi.attach(tile.id, { cols: t.term.cols, rows: t.term.rows }).then(
      () => {
        if (document.activeElement === document.body) t.term.focus();
      },
      () => {
        // Finished or gone between the state and the attach: the next state shows it.
        t.attached = false;
      },
    );
  } else if (tile.status.state === "finished" && !t.attached && !t.ended) {
    t.ended = true;
    void tileApi.read(tile.id).then(
      (text) => t.term.write(`${text.replace(/\n/g, "\r\n")}\r\n\x1b[2m[${statusText(tile.status)}]\x1b[0m\r\n`),
      () => {},
    );
  }
}

/** Closes at once, or first asks in the tile while a program other than the shell runs in it. */
async function closeTile(id: string): Promise<void> {
  const t = tiles.get(id);
  if (!t || t.el.querySelector(".confirm")) return;
  try {
    const check = await tileApi.closeCheck(id);
    // A closing tile neither reattaches nor reads its screen when its terminal ends.
    const close = () => {
      t.ended = true;
      return tileApi.close(id);
    };
    if (!check.ask) return await close();
    const yes = el("button", { "data-testid": "confirm-close" }, `End ${check.program} and close`);
    const no = el("button", { "data-testid": "cancel-close" }, "Keep");
    const ask = el("div", { class: "confirm", "data-testid": "confirm" }, el("span", {}, `${check.program} is still running.`), yes, no);
    yes.onclick = () => {
      ask.remove();
      void close().catch(report);
    };
    no.onclick = () => {
      ask.remove();
      t.term.focus();
    };
    t.el.querySelector("header")!.after(ask);
    yes.focus();
  } catch (e) {
    report(e as Error);
  }
}

function statusText(s: TileStatus): string {
  if (s.state === "live") return "";
  if (s.state === "missing") return "gone";
  return s.exitCode === null ? (s.reason ?? "finished") : `exited ${s.exitCode}`;
}

function report(e: Error): void {
  bar.querySelector(".error")?.remove();
  bar.append(el("span", { class: "error", "data-testid": "error" }, e.message));
}

function el(tag: string, attrs: Record<string, string>, ...children: (Node | string)[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}
