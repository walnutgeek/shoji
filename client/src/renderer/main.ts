// The window: the sidebar listing the box's spaces (and making new ones), the shown space's tiles
// laid out by the layout engine (`src/layout/engine.ts`) in a row of columns, and the strip
// listing every tile. Each live tile is an xterm.js (WebGL renderer) attached through the runtime
// adapter; a finished one shows its last screen and exit status. Only the shown space's tiles and
// those of the space used just before it stay attached (`src/space/attachment.ts`). The engine's state is this client's own (saved per box through
// `window.shoji.layout`, never in the shared doc); only your own input events here count as use.
// Shoji's own commands are Ctrl+Space keys (`src/keys/keymap.ts`), handled before xterm sees them.
// A tile an agent started (`hc run` from its terminal) is placed next to that agent by rules 6 and
// 7: visible if it fits, else folded with a badge, never folding anything or taking focus. The
// sidebar lists the box's unplaced terminals, which you add to the shown space from there.
// A viewer tile is a header here and, over its body, a view of its own that the main process
// keeps on the rect this page reports (`window.shoji.viewer`): the gateway's viewer page for the
// space's project. Keys typed in it come back through the same key map.
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { BINDINGS, cancel, idle, press, spaceTarget, type Command, type KeyState, type Outcome } from "../keys/keymap";
import { arrange, emptyLayout, fit, fold, focus, isVisible, neighbour, setWidth, sync, touch, unfold, type Cell, type ClientLayout, type LayoutTile, type Origin, type Screen } from "../layout/engine";
import { GAP_PX } from "../layout/limits";
import { attachedSpaces } from "../space/attachment";
import { Attention, mostUrgent, type Shown } from "../space/attention";
import { AGENT_KINDS, spaceName } from "../space/doc";
import type { AgentKind, BoxLink, BoxState, ShojiApi, SpaceView, TileStatus, TileView, UnplacedView } from "../shared/api";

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

interface TileParts {
  el: HTMLElement;
  label: HTMLElement;
  status: HTMLElement;
  /** The agent's status (OSC 7501), as this screen shows it. */
  agent: HTMLElement;
}

interface TermUi extends TileParts {
  kind: "terminal";
  overlay: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  attached: boolean;
  /** The last screen and exit status have been written (once the program ended). */
  ended: boolean;
}

/** A viewer tile: its view covers `body`, which shows a note only while there is no page over it. */
interface ViewerUi extends TileParts {
  kind: "viewer";
  body: HTMLElement;
  /** The rect last sent for its view (JSON), so it is sent only when it moves. */
  placed: string;
}

type TileUi = TermUi | ViewerUi;

const { box: boxApi, spaces: api, tile: tileApi, layout: layoutApi, viewer: viewerApi } = window.shoji;
const bar = document.getElementById("bar")!;
const spaceList = document.getElementById("space-list")!;
const main = document.getElementById("main")!;
const strip = document.getElementById("strip")!;
const keysHint = document.getElementById("keys")!;
const help = document.getElementById("help")!;
help.onclick = () => closeHelp();
const tiles = new Map<string, TileUi>();
window.shojiTerms = {};
let shownSpace: string | null = null;
/** The space you chose in the sidebar or with a space key; until then (or once it is gone) the box's first. */
let chosenSpace: string | null = null;
/** Spaces shown in this window, most recent first: the attachment policy keeps the one before the shown one attached. */
let recentSpaces: string[] = [];
/** A terminal's scrollback in a tile, and the history hc paints first when a tile attaches. */
const SCROLLBACK = 10_000;

/** The shown space, this client's layout of it, and every space's saved layout. */
let space: SpaceView | null = null;
let layout: ClientLayout = emptyLayout();
let saved: Record<string, ClientLayout> = {};
/** The tile the window last put keyboard focus on, so focus is only moved when the layout's focus changes. */
let appliedFocus: string | null = null;
let focusingFromCode = false;
/**
 * Who asked for tiles that aren't in the doc yet: "user" for those you create here. A tile that
 * appears without an entry is another client's ("other"), or an agent's ("agent", anchored to
 * its parent tile: see `agentTiles`).
 */
const origins: Record<string, Origin> = {};
/**
 * What each tile's agent status shows here: as reported, except that a turn that ended while you
 * weren't looking shows `done` until you look (src/space/attention.ts). Fed from every state the
 * main process pushes (hc's status events, for every space, attached or not): nothing is polled.
 */
const attention = new Attention();
const anchors: Record<string, string> = {};
window.shojiLayout = () => layout;
window.shojiCell = () => cell();

/** A terminal tile's ui, if `id` is one. */
function termUi(id: string | null | undefined): TermUi | undefined {
  const t = id ? tiles.get(id) : undefined;
  return t?.kind === "terminal" ? t : undefined;
}

tileApi.onData((id, bytes) => {
  const t = termUi(id);
  // Acknowledge output once xterm has written it: that is hc's credit flow control.
  if (t) t.term.write(bytes, () => tileApi.consumed(id, bytes.byteLength));
  else tileApi.consumed(id, bytes.byteLength);
});
tileApi.onEnd((id, ended) => {
  const t = termUi(id);
  if (!t) return;
  t.attached = false;
  if (ended.reason === "detached" || ended.reason === "closed") return;
  t.ended = true;
  t.term.write(`\r\n\x1b[2m[${ended.reason}${ended.exitCode === null ? "" : ` ${ended.exitCode}`}]\x1b[0m\r\n`);
});
// While the line is down the screen stays as it was, dimmed under a "reconnecting" overlay;
// hc's first paint after reattaching brings it up to date.
tileApi.onLink((id, state) => termUi(id)?.overlay.classList.toggle("shown", state === "reconnecting"));

// The box's line: while it is down (also when the box couldn't be reached at startup, which is
// retried like a drop), a banner says so; tiles show their own overlay as well.
const linkBanner = document.getElementById("link")!;
/** The box's line as last reported; viewer tiles need its gateway port. */
let boxLink: BoxLink | null = null;
function showLink(l: BoxLink): void {
  boxLink = l;
  linkBanner.hidden = l.link !== "reconnecting";
  linkBanner.textContent = `Reconnecting to ${l.box}…${l.problem ? ` (${l.problem})` : ""}`;
  for (const t of tiles.values()) if (t.kind === "viewer") viewerNote(t);
  placeViewers();
}
boxApi.onLink(showLink);
void boxApi.link().then(showLink, () => {});

let loaded = false;
let latest: BoxState | null = null;
api.onState((state) => {
  latest = state;
  if (loaded) render(state);
});
// The box's state arrives once it is reached (which may take retries). Reading it can still fail
// (the line dropping mid-read): then it is asked for again.
function load(): void {
  void Promise.all([layoutApi.load(), api.state()]).then(
    ([layouts, state]) => {
      saved = layouts;
      loaded = true;
      render(latest ?? state);
      // Tests wait for this: the box's state is shown and every handler and test hook is in place.
      document.documentElement.dataset.ready = "true";
    },
    (e: Error) => {
      bar.replaceChildren(el("span", { class: "error" }, `cannot read the box: ${e.message}; trying again`));
      setTimeout(load, 2000);
    },
  );
}
load();
// Coming back to the window is looking at its focused tile again.
window.addEventListener("focus", () => apply());
// A smaller window auto-folds (rule 3); a bigger one leaves folded tiles folded.
new ResizeObserver(() => relayout()).observe(main);

let barFor = "";
function render(state: BoxState): void {
  const space = state.spaces.find((s) => s.id === chosenSpace) ?? state.spaces[0] ?? null;
  const focused = space && space.id === shownSpace ? layout.focus : null;
  for (const s of state.spaces) for (const t of s.tiles) attention.observe(t.id, t.agentStatus?.state ?? null, t.id === focused && document.hasFocus());
  attention.keep(state.spaces.flatMap((s) => s.tiles.map((t) => t.id)));
  document.title = space ? `Shoji — ${state.box} · ${space.project}` : `Shoji — ${state.box}`;
  const barKey = space ? `${space.id}\n${space.name ?? ""}` : "";
  if (barKey !== barFor || !bar.hasChildNodes()) renderBar(space);
  barFor = barKey;
  if ((space?.id ?? null) !== shownSpace) {
    layout = (space && saved[space.id]) || emptyLayout();
    appliedFocus = null;
  }
  shownSpace = space?.id ?? null;
  const r = attachedSpaces(recentSpaces, shownSpace, state.spaces.map((s) => s.id));
  recentSpaces = r.recent;
  showSpace(space, state.spaces.filter((s) => s.id !== shownSpace && r.attached.includes(s.id)));
  renderSidebar(state);
}

/**
 * Shows a space's tiles. Tiles of the `kept` spaces that are mounted stay so, hidden and attached;
 * every other tile is detached and disposed, and gets hc's first paint when shown again.
 */
function showSpace(shown: SpaceView | null, kept: SpaceView[]): void {
  space = shown;
  const want = shown?.tiles ?? [];
  const keep = new Map(kept.flatMap((s) => s.tiles.map((t) => [t.id, t] as const)));
  for (const [id, t] of tiles) {
    if (want.some((w) => w.id === id)) continue;
    const k = keep.get(id);
    if (k) {
      t.el.style.display = "none";
      update(k, t);
      continue;
    }
    tiles.delete(id);
    if (t.kind === "viewer") viewerApi.drop(id);
    else {
      delete window.shojiTerms[id];
      if (t.attached) void tileApi.detach(id);
      t.term.dispose();
    }
    t.el.remove();
  }
  for (const tile of want) {
    // Placement is absolute, from the layout: a tile is never moved in the DOM (that would take
    // the keyboard focus away from it).
    update(tile, tiles.get(tile.id) ?? (tile.type === "viewer" ? mountViewer(tile) : mount(tile)));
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
    if (t.kind !== "terminal") continue;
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
  agentTiles(space, layout);
  const next = fit(sync(layout, lt, s, Date.now(), origins, anchors), lt, s);
  for (const t of lt) {
    delete origins[t.id];
    delete anchors[t.id];
  }
  commit(next);
}

/**
 * Tiles an agent started that this client hasn't laid out yet: rules 6 and 7 place them next to
 * their parent tile. Only in a space this client has laid out before (while it was away, too); on
 * a first look at a space every tile is simply there already, as another client's would be.
 */
function agentTiles(s: SpaceView, l: ClientLayout): void {
  if (l.columns.length === 0 && l.folded.length === 0) return;
  for (const t of s.tiles) {
    if (!isNewAgentTile(s, l, t) || t.id in origins) continue;
    origins[t.id] = "agent";
    anchors[t.id] = t.parent!;
  }
}

function isNewAgentTile(s: SpaceView, l: ClientLayout, t: TileView): boolean {
  return t.parent !== null && s.tiles.some((x) => x.id === t.parent) && !isVisible(l, t.id) && !l.folded.includes(t.id);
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
    const t = termUi(tile.id);
    if (t && placed.has(tile.id)) activate(tile, t);
  }
  for (const [id, t] of tiles) {
    t.el.dataset.visible = String(placed.has(id));
    // Whether the tile is the shown space's (visible or folded), not a kept space's hidden one.
    t.el.dataset.shown = String(space?.tiles.some((x) => x.id === id) ?? false);
    t.el.classList.toggle("focused", layout.focus === id);
    if (!placed.has(id)) t.el.style.display = "none";
  }
  main.dataset.overflow = String(g.overflow);
  placeViewers();
  renderDividers(g.columns);
  // Looking at a tile (it has the focus in a focused window) sees a turn that ended there.
  if (layout.focus && document.hasFocus()) attention.look(layout.focus);
  renderAttention();
  renderStrip();
  if (layout.focus !== appliedFocus) {
    appliedFocus = layout.focus;
    const t = layout.focus ? tiles.get(layout.focus) : undefined;
    if (t) giveKeyboard(t);
  }
}

/** While a viewer's view has the keyboard: this page's own focus is then not where you type. */
let viewerKeyboard = false;
window.addEventListener("focus", () => (viewerKeyboard = false));

/** Puts the keyboard in a tile: a terminal's xterm, or a viewer's view. The window's doing, not a use of the tile. */
function giveKeyboard(t: TileUi): void {
  if (t.kind === "viewer") {
    viewerKeyboard = true;
    viewerApi.focus(t.el.dataset.tileId!);
    return;
  }
  if (!viewerKeyboard && t.el.contains(document.activeElement)) return;
  if (viewerKeyboard) viewerApi.focus(null);
  viewerKeyboard = false;
  focusingFromCode = true;
  t.term.focus();
  focusingFromCode = false;
}

/**
 * Keeps each viewer tile's view over its body: shown only while the tile is visible in the shown
 * space and nothing of this page's is over it (the help).
 */
function placeViewers(): void {
  for (const [id, t] of tiles) {
    if (t.kind !== "viewer") continue;
    const shown = t.el.dataset.visible === "true" && t.el.dataset.shown === "true" && help.hidden && boxLink?.gatewayPort != null;
    let rect: { x: number; y: number; width: number; height: number } | null = null;
    if (shown) {
      const r = t.body.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) rect = { x: r.x, y: r.y, width: r.width, height: r.height };
    }
    // The page's zoom too: the view's bounds are in window px, so a new zoom moves it.
    const key = JSON.stringify(rect && { ...rect, zoom: window.devicePixelRatio });
    if (key === t.placed) continue;
    t.placed = key;
    viewerApi.place(id, rect);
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
    const status = attention.of(tile.id);
    const b = el(
      "button",
      {
        class: `item ${shown ? "visible" : "folded"}${layout.focus === tile.id ? " focused" : ""}${badged ? " badged" : ""}`,
        "data-testid": "strip-tile",
        "data-tile-id": tile.id,
        "data-state": shown ? "visible" : "folded",
        "data-badged": String(badged),
        "data-status": status ?? "",
        title: (shown ? "Visible" : "Folded: click to unfold") + (status ? ` · ${statusTitle(tile, status)}` : ""),
      },
      el("span", { class: "sdot", "data-status": status ?? "" }),
      `${tile.parent ? "↳ " : ""}${tile.type}${tile.terminal ? ` ${tile.terminal}` : ""}${tile.pinned ? " ·pinned" : ""}`,
    );
    if (tile.parent) b.dataset.parent = tile.parent;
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

/** A new tile of yours (the "+ shell" button, or a key): next to the focused tile (rule 2), in the shared row too. */
function newTile(type: "agent" | "shell" | "viewer"): void {
  if (!space) return hint("No space yet: create one first");
  const id = crypto.randomUUID().slice(0, 8);
  origins[id] = "user";
  const opts = { id, after: layout.focus ?? undefined };
  void (type === "agent" ? api.addAgent(space.id, opts) : type === "viewer" ? api.addViewer(space.id, opts) : api.addShell(space.id, opts)).catch((e: Error) => {
    delete origins[id];
    report(e);
  });
}

function renderBar(space: SpaceView | null): void {
  if (space) {
    const add = el("button", { "data-testid": "add-shell" }, "+ shell");
    add.onclick = () => newTile("shell");
    const named = space.name ? [el("strong", {}, space.name), el("span", {}, space.project)] : [el("strong", {}, space.project)];
    bar.replaceChildren(...named, el("span", {}, `${space.agent} · ${space.dir}`), add);
    return;
  }
  bar.replaceChildren(el("span", { class: "empty" }, "No space yet: make one in the sidebar."));
}

// --- Sidebar: the box's spaces, in the box's order (the order Ctrl+Space 1–9 follow) ----------------

interface EntryUi {
  li: HTMLElement;
  root: HTMLElement;
  dot: HTMLElement;
  flag: HTMLElement;
  name: HTMLElement;
  num: HTMLElement;
  sub: HTMLElement;
}
const entries = new Map<string, EntryUi>();
/** The space whose name is being edited, and the one whose removal is being asked about. */
let renaming: string | null = null;
let removing: string | null = null;

function renderSidebar(state: BoxState): void {
  const gone = new Set(entries.keys());
  state.spaces.forEach((s, i) => {
    gone.delete(s.id);
    const e = entries.get(s.id) ?? makeEntry(s.id);
    e.num.textContent = i < 9 ? String(i + 1) : "";
    if (renaming !== s.id) e.name.textContent = spaceName(s);
    e.sub.textContent = s.name ? `${s.agent} · ${s.project}` : s.agent;
    e.root.title = s.dir;
    renderSpaceStatus(s, e);
    e.root.dataset.selected = String(s.id === shownSpace);
    if (s.id === shownSpace) e.root.setAttribute("aria-current", "true");
    else e.root.removeAttribute("aria-current");
    renderRemoval(s, e);
    // Moved only when out of place: moving a node takes the keyboard focus away from it.
    if (spaceList.children[i] !== e.li) spaceList.insertBefore(e.li, spaceList.children[i] ?? null);
  });
  for (const id of gone) {
    entries.get(id)!.li.remove();
    entries.delete(id);
    if (renaming === id) renaming = null;
    if (removing === id) removing = null;
  }
  spaceList.querySelector(".empty")?.remove();
  if (state.spaces.length === 0) spaceList.append(el("li", { class: "empty" }, "No spaces yet."));
  renderUnplaced(state.unplaced);
}

// --- Unplaced: the box's terminals in no space and with no parent in one (the shared doc's list) ---

const unplacedSection = document.getElementById("unplaced")!;
const unplacedList = unplacedSection.querySelector("ul")!;

/** One row per unplaced terminal; + adds it to the shown space, next to the focused tile, as yours. */
function renderUnplaced(list: UnplacedView[]): void {
  unplacedSection.hidden = list.length === 0;
  const into = space ? spaceName(space) : null;
  const rows = list.map((u) => {
    const add = el("button", { type: "button", class: "place", "data-testid": "place-terminal", title: into ? `Add to ${into}` : "Make a space first" }, "+");
    (add as HTMLButtonElement).disabled = !into;
    add.onclick = () => placeTerminal(u.terminal);
    const status = statusText(u.status);
    return el(
      "li",
      { class: "unplaced", "data-testid": "unplaced-terminal", "data-terminal": u.terminal, title: `${u.label}\n${u.address}${status ? ` · ${status}` : ""}` },
      el("span", { class: "label" }, u.label),
      el("span", { class: "num" }, u.terminal),
      add,
    );
  });
  unplacedList.replaceChildren(...rows);
}

/** You add an unplaced terminal to the shown space: like a tile you made, next to the focused one, and focused. */
function placeTerminal(terminal: string): void {
  if (!space) return hint("No space yet: create one first");
  const id = crypto.randomUUID().slice(0, 8);
  origins[id] = "user";
  void api.place(terminal, space.id, { id, after: layout.focus ?? undefined }).catch((e: Error) => {
    delete origins[id];
    report(e);
  });
}

function makeEntry(id: string): EntryUi {
  const name = el("span", { class: "name", "data-testid": "space-name" });
  const num = el("span", { class: "num", title: "Ctrl+Space and this number" });
  const remove = el("button", { class: "remove", "data-testid": "space-remove", title: "Remove space", type: "button" }, "×");
  const sub = el("span", { class: "sub" });
  // The space's most urgent agent status.
  const dot = el("span", { class: "dot", "data-testid": "space-status", "data-status": "" });
  // An agent's tile there landed folded (or will, once you look): a badge (rule 6).
  const flag = el("span", { class: "flag", "data-testid": "space-badge", "data-badged": "false", title: "An agent started a tile here" });
  const root = el("div", { class: "space", "data-testid": "space", "data-space-id": id, role: "button", tabindex: "0" }, dot, name, flag, num, remove, sub);
  root.onclick = () => selectSpace(id);
  root.onkeydown = (e) => {
    if (e.target === root && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      selectSpace(id);
    }
  };
  name.ondblclick = (e) => {
    e.stopPropagation();
    startRename(id);
  };
  remove.onclick = (e) => {
    e.stopPropagation();
    removing = id;
    if (latest) renderSidebar(latest);
    entries.get(id)?.root.querySelector<HTMLElement>("[data-testid=cancel-remove-space]")?.focus();
  };
  const e: EntryUi = { li: el("li", {}, root), root, dot, flag, name, num, sub };
  entries.set(id, e);
  return e;
}

/** Shows a space, as Ctrl+Space n/p/1–9 do; the keyboard goes back to its focused tile. */
function selectSpace(id: string): void {
  chosenSpace = id;
  appliedFocus = null;
  if (latest) render(latest);
}

function startRename(id: string): void {
  const e = entries.get(id);
  const s = latest?.spaces.find((x) => x.id === id);
  if (!e || !s || renaming === id) return;
  renaming = id;
  const input = el("input", { "data-testid": "space-rename", value: s.name ?? s.project, spellcheck: "false", "aria-label": "Space name" }) as HTMLInputElement;
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    renaming = null;
    const name = input.value;
    e.name.textContent = save && name.trim() ? name.trim() : spaceName(s);
    if (save) void api.rename(id, name).catch(report);
    if (latest) renderSidebar(latest);
  };
  input.onkeydown = (k) => {
    if (k.key === "Enter") {
      k.preventDefault();
      finish(true);
    } else if (k.key === "Escape") {
      k.preventDefault();
      finish(false);
    }
  };
  input.onblur = () => finish(true);
  input.onclick = (k) => k.stopPropagation();
  e.name.replaceChildren(input);
  input.focus();
  input.select();
}

/** Removing a space asks first, in its entry: it ends the space's terminals. */
function renderRemoval(s: SpaceView, e: EntryUi): void {
  const shown = e.root.querySelector(".confirm");
  if (removing !== s.id) return shown?.remove();
  const live = s.tiles.filter((t) => t.status.state === "live").length;
  const text = live === 0 ? "Remove this space?" : `End ${live} terminal${live === 1 ? "" : "s"} and remove this space?`;
  if (shown) {
    shown.querySelector("span")!.textContent = text;
    return;
  }
  const yes = el("button", { type: "button" }, "Remove");
  const no = el("button", { type: "button", "data-testid": "cancel-remove-space" }, "Keep");
  const ask = el("div", { class: "confirm", "data-testid": "confirm-remove-space" }, el("span", {}, text), yes, no);
  ask.onclick = (c) => c.stopPropagation();
  yes.onclick = () => {
    removing = null;
    ask.remove();
    void api.remove(s.id).catch(report);
  };
  no.onclick = () => {
    removing = null;
    ask.remove();
  };
  e.root.append(ask);
}

// --- New space: a directory on the box (completed from it) and the agent kind ----------------------

const newSpace = document.getElementById("new-space") as HTMLFormElement;
const dirInput = document.getElementById("space-dir") as HTMLInputElement;
const dirOptions = document.getElementById("space-dir-options")!;
const agentSelect = document.getElementById("space-agent") as HTMLSelectElement;
const createButton = newSpace.querySelector<HTMLButtonElement>("[data-testid=create-space]")!;
const spaceError = newSpace.querySelector<HTMLElement>("[data-testid=space-error]")!;
agentSelect.replaceChildren(...AGENT_KINDS.map((a) => el("option", { value: a }, a)));

/** The latest completions, and what was typed when they were asked for. */
let completion = { for: "\0", dirs: [] as string[] };
let completing = 0;
let completeTimer: ReturnType<typeof setTimeout> | null = null;

function complete(typed: string): Promise<string[]> {
  if (completion.for === typed) return Promise.resolve(completion.dirs);
  const n = ++completing;
  return api.completeDir(typed).then(
    (dirs) => {
      if (n === completing) {
        completion = { for: typed, dirs };
        dirOptions.replaceChildren(...dirs.map((d) => el("option", { value: d })));
      }
      return dirs;
    },
    () => [],
  );
}

dirInput.oninput = () => {
  spaceError.hidden = true;
  if (completeTimer) clearTimeout(completeTimer);
  completeTimer = setTimeout(() => void complete(dirInput.value), 120);
};
// Tab completes like a shell: as far as the choices agree. It moves on only when nothing is left to complete.
dirInput.onkeydown = (e) => {
  if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  const typed = dirInput.value;
  if (!typed) return;
  const known = completion.for === typed;
  if (known && (completion.dirs.length === 0 || (completion.dirs.length === 1 && completion.dirs[0] === typed))) return;
  e.preventDefault();
  void complete(typed).then((dirs) => {
    if (dirInput.value !== typed) return;
    const common = commonPrefix(dirs);
    if (common.length <= typed.length) return;
    dirInput.value = common;
    void complete(common);
  });
};

newSpace.onsubmit = (e) => {
  e.preventDefault();
  const dir = dirInput.value.trim();
  if (!dir) {
    dirInput.focus();
    return;
  }
  createButton.disabled = true;
  spaceError.hidden = true;
  void api.create({ dir, agent: agentSelect.value as AgentKind }).then(
    (id) => {
      createButton.disabled = false;
      dirInput.value = "";
      chosenSpace = id;
      appliedFocus = null;
      if (latest) render(latest);
    },
    (err: Error) => {
      createButton.disabled = false;
      // Electron prefixes errors thrown in the main process; keep only what went wrong.
      spaceError.textContent = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
      spaceError.hidden = false;
    },
  );
};

function commonPrefix(xs: string[]): string {
  if (xs.length === 0) return "";
  let p = xs[0]!;
  for (const x of xs) while (!x.startsWith(p)) p = p.slice(0, -1);
  return p;
}

function mount(tile: TileView): TermUi {
  const label = el("span", {});
  const status = el("span", { class: "status", "data-testid": "status" });
  const agent = el("span", { class: "agent-status", "data-testid": "agent-status", "data-status": "" });
  const foldBtn = el("button", { class: "fold", "data-testid": "fold", title: "Fold" }, "–");
  const close = el("button", { class: "close", "data-testid": "close", title: "Close" }, "×");
  const termEl = el("div", { class: "term" });
  const overlay = el("div", { class: "reconnecting", "data-testid": "reconnecting", "aria-live": "polite" }, el("span", {}, "Reconnecting…"));
  termEl.append(overlay);
  const root = el("section", { class: "tile", "data-testid": "tile", "data-tile-id": tile.id, "data-type": tile.type }, el("header", {}, label, agent, status, foldBtn, close), termEl);
  root.style.display = "none"; // until the layout places it
  main.append(root);

  const term = new Terminal({ scrollback: SCROLLBACK, fontFamily: "monospace", fontSize: 14, allowProposedApi: true });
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

  const t: TermUi = { kind: "terminal", el: root, label, status, agent, overlay, term, fit, search, attached: false, ended: false };
  tiles.set(tile.id, t);
  window.shojiTerms[tile.id] = term;
  return t;
}

/** A viewer tile: a header like a terminal's, and a body its view (made by the main process) covers. */
function mountViewer(tile: TileView): ViewerUi {
  const label = el("span", {});
  const status = el("span", { class: "status", "data-testid": "status" });
  const agent = el("span", { class: "agent-status", "data-testid": "agent-status", "data-status": "" });
  const foldBtn = el("button", { class: "fold", "data-testid": "fold", title: "Fold" }, "–");
  const close = el("button", { class: "close", "data-testid": "close", title: "Close" }, "×");
  const body = el("div", { class: "viewer-body", "data-testid": "viewer-body" });
  const root = el("section", { class: "tile viewer", "data-testid": "tile", "data-tile-id": tile.id, "data-type": tile.type }, el("header", {}, label, agent, status, foldBtn, close), body);
  root.style.display = "none"; // until the layout places it
  main.append(root);
  close.onclick = () => void closeTile(tile.id);
  foldBtn.onclick = () => userFold(tile.id);
  root.addEventListener("pointerdown", () => userFocus(tile.id));
  // The body is resized by the layout, and moved with the main area: the view follows it.
  new ResizeObserver(() => placeViewers()).observe(body);
  const t: ViewerUi = { kind: "viewer", el: root, label, status, agent, body, placed: "null" };
  tiles.set(tile.id, t);
  viewerNote(t);
  return t;
}

/** What a viewer tile's body says where no page is over it. */
function viewerNote(t: ViewerUi): void {
  const port = boxLink?.gatewayPort;
  t.body.textContent = boxLink === null ? "" : port == null ? "No gateway for this box." : `Loading the viewer from 127.0.0.1:${port}…`;
}

// A view's keys, focus and typing, as this page's would be for a terminal tile.
viewerApi.onKey((_id, outcome) => {
  if (outcome.type === "armed" || outcome.type === "waiting") keys = { armed: true };
  else keys = idle();
  showOutcome(outcome);
  if (outcome.type === "command") runCommand(outcome.command);
});
viewerApi.onFocused((id) => {
  viewerKeyboard = true;
  if (!space?.tiles.some((t) => t.id === id) || layout.focus === id) return;
  userFocus(id);
});
viewerApi.onUsed((id) => userTouch(id));

function update(tile: TileView, t: TileUi): void {
  const parent = tile.parent ? latest?.spaces.flatMap((s) => s.tiles).find((x) => x.id === tile.parent) : undefined;
  if (t.kind === "viewer") {
    const project = latest?.spaces.find((s) => s.tiles.some((x) => x.id === tile.id))?.project;
    t.label.textContent = "viewer" + (project ? ` · ${project}` : "") + (tile.pinned ? " · pinned" : "");
    t.el.dataset.state = "live";
    return;
  }
  t.label.textContent = tile.type + (tile.pinned ? " · pinned" : "") + (parent ? ` · from ${parent.terminal}` : "");
  t.status.textContent = statusText(tile.status);
  t.status.classList.toggle("finished", tile.status.state !== "live");
  t.el.dataset.state = tile.status.state;
  renderTileStatus(tile, t);
  if (t.el.style.display !== "none") activate(tile, t);
}

/**
 * A shown tile's terminal: attach it (live) or show its last screen (finished), once. Never while
 * the tile is still hidden: its xterm has no size then (80x24 by default), and hc would paint the
 * screen at that size, hard-wrapping long lines. A tile folded later stays attached.
 */
function activate(tile: TileView, t: TermUi): void {
  if (tile.status.state === "live" && !t.attached && !t.ended) {
    t.fit.fit();
    t.attached = true;
    // A tile is attached only while its xterm is new (just mounted): hc paints its history first.
    tileApi.attach(tile.id, { cols: t.term.cols, rows: t.term.rows }, { history: SCROLLBACK }).then(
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
  const t = termUi(id);
  switch (c.type) {
    case "focus": {
      const to = id ? neighbour(layout, id, c.dir) : null;
      if (to) commit(focus(layout, to, Date.now()));
      return;
    }
    case "new":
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
      return selectSpace(to);
    }
    case "search":
      if (t) openFind(id!, t);
      else if (id) hint("Search is for terminal tiles");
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
function openFind(id: string, t: TermUi): void {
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
  // The help is shown over the tiles: viewer views (over this page) step aside, and the keyboard comes here for Esc.
  placeViewers();
  if (viewerKeyboard) {
    viewerKeyboard = false;
    viewerApi.focus(null);
  }
}

function closeHelp(): void {
  help.hidden = true;
  placeViewers();
  const t = layout.focus ? tiles.get(layout.focus) : undefined;
  if (t) giveKeyboard(t);
}

/** Closes at once, or first asks in the tile while a program other than the shell runs in it. */
async function closeTile(id: string): Promise<void> {
  const t = tiles.get(id);
  if (!t || t.el.querySelector(".confirm")) return;
  try {
    const check = await tileApi.closeCheck(id);
    // A closing tile neither reattaches nor reads its screen when its terminal ends.
    const close = () => {
      if (t.kind === "terminal") t.ended = true;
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
      giveKeyboard(t);
    };
    t.el.querySelector("header")!.after(ask);
    yes.focus();
  } catch (e) {
    report(e as Error);
  }
}

// --- Agent status: on each tile, in the strip, and per space in the sidebar ----------------------

/** Every indicator again, from `attention` (after a state, or after you looked at a tile). */
function renderAttention(): void {
  if (!latest) return;
  for (const s of latest.spaces) {
    const e = entries.get(s.id);
    if (e) renderSpaceStatus(s, e);
    for (const tile of s.tiles) {
      const t = tiles.get(tile.id);
      if (t) renderTileStatus(tile, t);
    }
  }
}

function renderTileStatus(tile: TileView, t: TileUi): void {
  const shown = attention.of(tile.id);
  t.agent.dataset.status = shown ?? "";
  t.agent.textContent = shown ?? "";
  t.agent.title = shown ? statusTitle(tile, shown) : "";
}

/**
 * A space shows the most urgent status of its tiles. Every tile whose program reports counts, a
 * shell tile too: only an agent reports, and hc clears a shell's status when its prompt is back.
 */
function renderSpaceStatus(s: SpaceView, e: EntryUi): void {
  const shown = mostUrgent(s.tiles.map((t) => attention.of(t.id)));
  e.dot.dataset.status = shown ?? "";
  e.dot.title = shown ? `${shown}${shown === "done" ? " (finished while you weren't looking)" : ""}` : "";
  const badged = spaceBadged(s);
  e.flag.dataset.badged = String(badged);
  e.flag.textContent = badged ? "⚑" : "";
}

/** A tile an agent started in the space is badged in its layout here, or is new since you last looked at it. */
function spaceBadged(s: SpaceView): boolean {
  const l = s.id === shownSpace ? layout : saved[s.id];
  if (!l) return false;
  if (s.tiles.some((t) => l.badged.includes(t.id))) return true;
  return s.id !== shownSpace && (l.columns.length > 0 || l.folded.length > 0) && s.tiles.some((t) => isNewAgentTile(s, l, t));
}

function statusTitle(tile: TileView, shown: Shown): string {
  const said = tile.agentStatus;
  const what = shown === "done" ? "done: finished while you weren't looking" : shown;
  return [what, said?.kind, said?.message].filter(Boolean).join(" · ");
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
