// The window: the box's first space (the sidebar is ticket 07), its tiles laid out by the layout
// engine (`src/layout/engine.ts`) in a row of columns, and the strip listing every tile. Each live
// tile is an xterm.js (WebGL renderer) attached through the runtime adapter; a finished one shows
// its last screen and exit status. The engine's state is this client's own (saved per box through
// `window.shoji.layout`, never in the shared doc); only your own input events here count as use.
// Shoji's own commands are Ctrl+Space keys (`src/keys/keymap.ts`), handled before xterm sees them.
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { BINDINGS, cancel, idle, press, spaceTarget, type Command, type KeyState, type Outcome } from "../keys/keymap";
import { arrange, emptyLayout, fit, fold, focus, isVisible, neighbour, setWidth, sync, touch, unfold, type Cell, type ClientLayout, type LayoutTile, type Origin, type Screen } from "../layout/engine";
import { GAP_PX } from "../layout/limits";
import { AGENT_KINDS } from "../space/doc";
import type { AgentKind, BoxState, ShojiApi, SpaceView, TileStatus, TileView } from "../shared/api";

declare global {
  interface Window {
    shoji: ShojiApi;
    /** For the smoke test: each tile's xterm, by tile id. */
    shojiTerms: Record<string, Terminal>;
    /** For the smoke test: this client's layout of the shown space. */
    shojiLayout: () => ClientLayout;
    /** For the smoke test: the terminal font's cell, as the layout engine is given it. */
    shojiCell: () => Cell;
  }
}

interface TileUi {
  el: HTMLElement;
  label: HTMLElement;
  status: HTMLElement;
  overlay: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  attached: boolean;
  /** The last screen and exit status have been written (once the program ended). */
  ended: boolean;
}

const { spaces: api, tile: tileApi, layout: layoutApi } = window.shoji;
const bar = document.getElementById("bar")!;
const main = document.getElementById("main")!;
const strip = document.getElementById("strip")!;
const keysHint = document.getElementById("keys")!;
const help = document.getElementById("help")!;
help.onclick = () => closeHelp();
const tiles = new Map<string, TileUi>();
window.shojiTerms = {};
let shownSpace: string | null = null;
/** The space you chose with a space key; until then (or once it is gone) the box's first. */
let chosenSpace: string | null = null;

/** The shown space, this client's layout of it, and every space's saved layout. */
let space: SpaceView | null = null;
let layout: ClientLayout = emptyLayout();
let saved: Record<string, ClientLayout> = {};
/** The tile the window last put keyboard focus on, so focus is only moved when the layout's focus changes. */
let appliedFocus: string | null = null;
let focusingFromCode = false;
/**
 * Who asked for tiles that aren't in the doc yet: "user" for those you create here. A tile that
 * appears without an entry is another client's ("other"). Ticket 10 adds "agent", with the
 * parent tile as its anchor.
 */
const origins: Record<string, Origin> = {};
const anchors: Record<string, string> = {};
window.shojiLayout = () => layout;
window.shojiCell = () => cell();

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

let loaded = false;
let latest: BoxState | null = null;
api.onState((state) => {
  latest = state;
  if (loaded) render(state);
});
void Promise.all([layoutApi.load(), api.state()]).then(
  ([layouts, state]) => {
    saved = layouts;
    loaded = true;
    render(latest ?? state);
  },
  (e: Error) => {
    bar.replaceChildren(el("span", { class: "error" }, `cannot reach the box: ${e.message}`));
  },
);
// A smaller window auto-folds (rule 3); a bigger one leaves folded tiles folded.
new ResizeObserver(() => relayout()).observe(main);

function render(state: BoxState): void {
  const space = state.spaces.find((s) => s.id === chosenSpace) ?? state.spaces[0] ?? null;
  document.title = space ? `Shoji — ${state.box} · ${space.project}` : `Shoji — ${state.box}`;
  if ((space?.id ?? null) !== shownSpace || !bar.hasChildNodes()) renderBar(space);
  if ((space?.id ?? null) !== shownSpace) {
    layout = (space && saved[space.id]) || emptyLayout();
    appliedFocus = null;
  }
  shownSpace = space?.id ?? null;
  showSpace(space);
}

function showSpace(shown: SpaceView | null): void {
  space = shown;
  const want = shown?.tiles ?? [];
  for (const [id, t] of tiles) {
    if (want.some((w) => w.id === id)) continue;
    tiles.delete(id);
    delete window.shojiTerms[id];
    if (t.attached) void tileApi.detach(id);
    t.term.dispose();
    t.el.remove();
  }
  for (const tile of want) {
    // Placement is absolute, from the layout: a tile is never moved in the DOM (that would take
    // the keyboard focus away from it).
    update(tile, tiles.get(tile.id) ?? mount(tile));
  }
  relayout();
}

// --- Layout -----------------------------------------------------------------------------------

function layoutTiles(): LayoutTile[] {
  return (space?.tiles ?? []).map((t) => ({ id: t.id, type: t.type, pinned: t.pinned }));
}

let measured: Cell | null = null;
/**
 * The terminal font's cell in CSS px, as xterm itself lays it out (its renderer rounds to device
 * px, which differs between WebGL and DOM renderers). xterm has no public API for this, so it is
 * read from a mounted terminal's render dimensions, falling back to measuring the font.
 */
function cell(): Cell {
  for (const t of tiles.values()) {
    try {
      const c = (t.term as unknown as { _core: { _renderService: { dimensions: { css: { cell: Cell } } } } })._core._renderService.dimensions.css.cell;
      if (c.width > 0 && c.height > 0) return { width: c.width, height: c.height };
    } catch {}
  }
  if (measured) return measured;
  const probe = el("span", { style: "position:absolute;visibility:hidden;white-space:pre;line-height:normal;font-family:monospace;font-size:14px" }, "W".repeat(32));
  document.body.append(probe);
  const r = probe.getBoundingClientRect();
  probe.remove();
  measured = { width: r.width / 32, height: r.height };
  return measured;
}

function screen(): Screen | null {
  if (main.clientWidth === 0 || main.clientHeight === 0) return null;
  return { width: main.clientWidth, height: main.clientHeight, cell: cell() };
}

/** Brings the layout in line with the space's tiles and the window (placing new tiles, auto-folding), then shows it. */
function relayout(): void {
  const s = screen();
  if (!space || !s) return apply();
  const lt = layoutTiles();
  const next = fit(sync(layout, lt, s, Date.now(), origins, anchors), lt, s);
  for (const t of lt) {
    delete origins[t.id];
    delete anchors[t.id];
  }
  commit(next);
}

/** Takes a new layout: saves it if it changed, and shows it. */
function commit(next: ClientLayout, show = true): void {
  if (JSON.stringify(next) !== JSON.stringify(layout) && space) {
    layout = next;
    saved[space.id] = next;
    layoutApi.save(space.id, next);
  }
  if (show) apply();
}

/** Places the visible tiles where the engine says, hides folded ones, redraws the strip, and moves keyboard focus if the layout's focus moved. */
function apply(): void {
  const s = screen();
  const lt = layoutTiles();
  const g = s && space ? arrange(layout, lt, s) : { columns: [], overflow: false };
  const placed = new Set<string>();
  for (const col of g.columns) {
    for (const p of col.tiles) {
      const t = tiles.get(p.id);
      if (!t) continue;
      placed.add(p.id);
      Object.assign(t.el.style, { display: "", left: `${col.x}px`, top: `${p.y}px`, width: `${col.width}px`, height: `${p.height}px` });
    }
  }
  for (const tile of space?.tiles ?? []) {
    const t = tiles.get(tile.id);
    if (t && placed.has(tile.id)) activate(tile, t);
  }
  for (const [id, t] of tiles) {
    t.el.dataset.visible = String(placed.has(id));
    t.el.classList.toggle("focused", layout.focus === id);
    if (!placed.has(id)) t.el.style.display = "none";
  }
  main.dataset.overflow = String(g.overflow);
  renderDividers(g.columns);
  renderStrip();
  if (layout.focus !== appliedFocus) {
    appliedFocus = layout.focus;
    const t = layout.focus ? tiles.get(layout.focus) : undefined;
    if (t && !t.el.contains(document.activeElement)) {
      // Moving the keyboard there is the window's doing, not a use of the tile.
      focusingFromCode = true;
      t.term.focus();
      focusingFromCode = false;
    }
  }
}

/** Handles between columns: dragging one sets your preferred width for the column on its left. */
function renderDividers(columns: { x: number; width: number; tiles: { id: string }[] }[]): void {
  for (const d of main.querySelectorAll(".divider")) d.remove();
  columns.slice(0, -1).forEach((col) => {
    const d = el("div", { class: "divider", "data-testid": "divider" });
    Object.assign(d.style, { left: `${col.x + col.width}px`, width: `${GAP_PX}px` });
    const top = col.tiles[0]!.id;
    d.onpointerdown = (e) => {
      e.preventDefault();
      d.setPointerCapture(e.pointerId);
      const [x0, w0] = [e.clientX, col.width];
      d.onpointermove = (m) => commit(setWidth(layout, top, w0 + m.clientX - x0));
      d.onpointerup = () => {
        d.onpointermove = null;
        d.onpointerup = null;
      };
    };
    main.append(d);
  });
}

/** Every tile of the space in row order: visible ones highlighted, folded ones dimmed, badged ones marked. */
function renderStrip(): void {
  const items = (space?.tiles ?? []).map((tile) => {
    const shown = isVisible(layout, tile.id);
    const badged = layout.badged.includes(tile.id);
    const b = el(
      "button",
      {
        class: `item ${shown ? "visible" : "folded"}${layout.focus === tile.id ? " focused" : ""}${badged ? " badged" : ""}`,
        "data-testid": "strip-tile",
        "data-tile-id": tile.id,
        "data-state": shown ? "visible" : "folded",
        "data-badged": String(badged),
        title: shown ? "Visible" : "Folded: click to unfold",
      },
      `${tile.type} ${tile.terminal}${tile.pinned ? " ·pinned" : ""}`,
    );
    if (badged) b.append(el("span", { class: "badge" }, " ⚑"));
    b.onclick = () => userUnfold(tile.id);
    return b;
  });
  strip.replaceChildren(...items);
}

// --- Your actions: the only things that count as use (rule 4) -----------------------------------

/** Clicking a folded tile in the strip unfolds it next to the focused tile (which may auto-fold others); a visible one is focused. */
function userUnfold(id: string): void {
  const s = screen();
  if (!s) return;
  appliedFocus = null; // the click took the keyboard to the strip: give it back to the focused tile
  commit(unfold(layout, layoutTiles(), s, id, Date.now()));
}

/** You fold a tile (its header's fold button, or Ctrl+Space f). */
function userFold(id: string): void {
  commit(fold(layout, id));
}

function userFocus(id: string): void {
  if (layout.focus === id) return userTouch(id);
  appliedFocus = id; // the click or focus already put the keyboard there
  commit(focus(layout, id, Date.now()));
}

const lastTouch = new Map<string, number>();
/** Typing, clicks, scrolling: noted at most once a second per tile, which is all LRU needs. */
function userTouch(id: string): void {
  const now = Date.now();
  if (now - (lastTouch.get(id) ?? 0) < 1000) return;
  lastTouch.set(id, now);
  commit(touch(layout, id, now), false);
}

/** A new terminal tile of yours (the "+ shell" button, or a key): next to the focused tile (rule 2), in the shared row too. */
function newTile(type: "agent" | "shell"): void {
  if (!space) return hint("No space yet: create one first");
  const id = crypto.randomUUID().slice(0, 8);
  origins[id] = "user";
  const opts = { id, after: layout.focus ?? undefined };
  void (type === "agent" ? api.addAgent(space.id, opts) : api.addShell(space.id, opts)).catch((e: Error) => {
    delete origins[id];
    report(e);
  });
}

function renderBar(space: SpaceView | null): void {
  if (space) {
    const add = el("button", { "data-testid": "add-shell" }, "+ shell");
    add.onclick = () => newTile("shell");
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
  const foldBtn = el("button", { class: "fold", "data-testid": "fold", title: "Fold" }, "–");
  const close = el("button", { class: "close", "data-testid": "close", title: "Close" }, "×");
  const termEl = el("div", { class: "term" });
  const overlay = el("div", { class: "reconnecting", "data-testid": "reconnecting", "aria-live": "polite" }, el("span", {}, "Reconnecting…"));
  termEl.append(overlay);
  const root = el("section", { class: "tile", "data-testid": "tile", "data-tile-id": tile.id, "data-type": tile.type }, el("header", {}, label, status, foldBtn, close), termEl);
  root.style.display = "none"; // until the layout places it
  main.append(root);

  const term = new Terminal({ scrollback: 10_000, fontFamily: "monospace", fontSize: 14, allowProposedApi: true });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const search = new SearchAddon();
  term.loadAddon(search);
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
  foldBtn.onclick = () => userFold(tile.id);
  // Your own input is use (rule 4); terminal output never reaches these handlers.
  root.addEventListener("pointerdown", () => userFocus(tile.id));
  root.addEventListener("focusin", () => {
    if (!focusingFromCode) userFocus(tile.id);
  });
  root.addEventListener("keydown", () => userTouch(tile.id), true);
  root.addEventListener("paste", () => userTouch(tile.id), true);
  root.addEventListener("wheel", () => userTouch(tile.id), { capture: true, passive: true });

  const t: TileUi = { el: root, label, status, overlay, term, fit, search, attached: false, ended: false };
  tiles.set(tile.id, t);
  window.shojiTerms[tile.id] = term;
  return t;
}

function update(tile: TileView, t: TileUi): void {
  t.label.textContent = tile.type + (tile.pinned ? " · pinned" : "");
  t.status.textContent = statusText(tile.status);
  t.status.classList.toggle("finished", tile.status.state !== "live");
  t.el.dataset.state = tile.status.state;
  if (t.el.style.display !== "none") activate(tile, t);
}

/**
 * A shown tile's terminal: attach it (live) or show its last screen (finished), once. Never while
 * the tile is still hidden: its xterm has no size then (80x24 by default), and hc would paint the
 * screen at that size, hard-wrapping long lines. A tile folded later stays attached.
 */
function activate(tile: TileView, t: TileUi): void {
  if (tile.status.state === "live" && !t.attached && !t.ended) {
    t.fit.fit();
    t.attached = true;
    tileApi.attach(tile.id, { cols: t.term.cols, rows: t.term.rows }).then(
      () => {},
      () => {
        // Finished or gone between the state and the attach: the next state shows it.
        t.attached = false;
      },
    );
  } else if (tile.status.state === "finished" && !t.attached && !t.ended) {
    t.fit.fit();
    t.ended = true;
    void tileApi.read(tile.id).then(
      (text) => t.term.write(`${text.replace(/\n/g, "\r\n")}\r\n\x1b[2m[${statusText(tile.status)}]\x1b[0m\r\n`),
      () => {},
    );
  }
}

// --- Keys: Ctrl+Space, then one key (src/keys/keymap.ts) ------------------------------------------

let keys: KeyState = idle();
// Capture on the window runs before xterm's own listener on its textarea: a consumed key is
// stopped here, so the terminal never sees the prefix or the key after it.
window.addEventListener(
  "keydown",
  (e) => {
    const r = press(keys, { key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, composing: e.isComposing });
    keys = r.state;
    if (!r.outcome.consume) {
      if (e.key === "Escape" && !help.hidden) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeHelp();
      }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    showOutcome(r.outcome);
    if (r.outcome.type === "command") runCommand(r.outcome.command);
  },
  true,
);
// Leaving the window cancels an armed prefix, so coming back never runs a stray command.
window.addEventListener("blur", () => {
  if (!keys.armed) return;
  keys = cancel(keys);
  showOutcome({ type: "cancelled", consume: true });
});

let hintTimer: ReturnType<typeof setTimeout> | null = null;
/** A short message by the strip: the prefix waiting, or what a key did not do. */
function hint(text: string, ms = 2500): void {
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = null;
  keysHint.textContent = text;
  keysHint.hidden = text === "";
  if (text && ms > 0) hintTimer = setTimeout(() => hint(""), ms);
}

function showOutcome(o: Outcome): void {
  if (o.type === "armed" || o.type === "waiting") hint("Ctrl+Space … (? for keys, Esc to cancel)", 0);
  else if (o.type === "unknown") hint(`Ctrl+Space ${o.key}: no such key (Ctrl+Space ? lists them)`);
  else hint("");
}

/** Runs a key command. Each counts as your use of the tile it acts on (rule 4). */
function runCommand(c: Command): void {
  const id = layout.focus;
  const t = id ? tiles.get(id) : undefined;
  switch (c.type) {
    case "focus": {
      const to = id ? neighbour(layout, id, c.dir) : null;
      if (to) commit(focus(layout, to, Date.now()));
      return;
    }
    case "new":
      if (c.tile === "viewer") return hint("Viewer tiles aren't built yet (ticket 12)");
      return newTile(c.tile);
    case "fold":
      if (id) userFold(id);
      return;
    case "unfold": {
      const last = layout.folded[layout.folded.length - 1];
      if (!last) return hint("Nothing is folded");
      return userUnfold(last);
    }
    case "pin": {
      const tile = space?.tiles.find((x) => x.id === id);
      if (!tile) return;
      userTouch(tile.id);
      void api.setPinned(tile.id, !tile.pinned).catch(report);
      return;
    }
    case "close":
      if (id) void closeTile(id);
      return;
    case "space": {
      const to = latest ? spaceTarget(latest.spaces.map((s) => s.id), shownSpace, c.to) : null;
      if (!to || !latest) return;
      chosenSpace = to;
      render(latest);
      return;
    }
    case "search":
      if (t) openFind(id!, t);
      return;
    case "help":
      return help.hidden ? openHelp() : closeHelp();
    case "literal":
      if (!id || !t?.attached) return;
      userTouch(id);
      tileApi.input(id, c.data);
      return;
  }
}

/** The find bar in a terminal tile: Enter finds the next match, Shift+Enter the previous, Escape closes. */
function openFind(id: string, t: TileUi): void {
  let bar = t.el.querySelector<HTMLElement>(".find");
  if (!bar) {
    const input = el("input", { "data-testid": "find", placeholder: "Find", spellcheck: "false" }) as HTMLInputElement;
    const count = el("span", { class: "count", "data-testid": "find-count" });
    const close = el("button", { title: "Close (Esc)" }, "×");
    bar = el("div", { class: "find" }, input, count, close);
    const opts = { decorations: { matchBackground: "#5a4a1e", activeMatchBackground: "#b58900", matchOverviewRuler: "#b58900", activeMatchColorOverviewRuler: "#ffcf66" } };
    const shut = () => {
      t.search.clearDecorations();
      t.term.clearSelection();
      bar!.remove();
      t.term.focus();
    };
    const results = t.search.onDidChangeResults(({ resultIndex, resultCount }) => {
      count.textContent = input.value ? (resultCount === 0 ? "no match" : `${resultIndex + 1}/${resultCount}`) : "";
    });
    input.oninput = () => {
      if (input.value) t.search.findNext(input.value, { ...opts, incremental: true });
      else t.search.clearDecorations();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (input.value) (e.shiftKey ? t.search.findPrevious : t.search.findNext).call(t.search, input.value, opts);
      } else if (e.key === "Escape") {
        e.preventDefault();
        results.dispose();
        shut();
      }
    };
    close.onclick = () => {
      results.dispose();
      shut();
    };
    t.el.querySelector("header")!.after(bar);
    // The bar takes rows from the terminal: refit it now, not on the next frame.
    t.fit.fit();
  }
  userTouch(id);
  bar.querySelector("input")!.select();
  bar.querySelector("input")!.focus();
}

function openHelp(): void {
  const rows = BINDINGS.map((b) => el("tr", {}, el("td", { class: "keys" }, b.keys.length > 2 ? `${b.keys[0]}–${b.keys[b.keys.length - 1]}` : b.keys.join("  ")), el("td", {}, b.help)));
  help.replaceChildren(el("h2", {}, "Ctrl+Space, then:"), el("table", {}, ...rows), el("p", {}, "Any other key does nothing and never reaches the terminal. Esc closes this."));
  help.hidden = false;
}

function closeHelp(): void {
  help.hidden = true;
  const t = layout.focus ? tiles.get(layout.focus) : undefined;
  t?.term.focus();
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
