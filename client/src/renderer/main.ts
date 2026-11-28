// The window: the sidebar listing each box's spaces (`sidebar.ts`), the shown space's tiles
// laid out by the layout engine (`src/layout/engine.ts`) in a row of columns, and the strip
// listing every tile. Each live tile is an xterm.js (WebGL renderer) attached through the runtime
// adapter; a finished one shows its last screen and exit status. Only the shown space's tiles and
// those of the space used just before it stay attached (`src/space/attachment.ts`). The engine's state is this client's own (saved per box through
// `window.shoji.layout`, never in the shared doc); only your own input events here count as use.
// Shoji's own commands are Ctrl+B keys (`src/keys/keymap.ts`), handled before xterm sees them.
// A tile an agent started (`hc run` from its terminal) is placed next to that agent by rules 6 and
// 7: visible if it fits, else folded with a badge, never folding anything or taking focus. The
// sidebar lists the box's unplaced terminals, which you add to the shown space from there.
// A viewer tile is a header here and, over its body, a view of its own that the main process
// keeps on the rect this page reports (`window.shoji.viewer`): the gateway's viewer page for the
// space's project. Keys typed in it come back through the same key map.
// The window reaches several boxes (ticket 18): a space belongs to one box, and spaces and tiles
// are known here by their key, `box/id` (`src/space/box-set.ts`). Each box's state, line and
// layouts are kept apart; a box that's down never holds up the others.
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { BINDINGS, cancel, idle, press, spaceTarget, type Command, type KeyPress, type KeyState, type Outcome } from "../keys/keymap";
import { arrange, emptyLayout, fit, fold, focus, isVisible, neighbour, setWidth, sync, touch, unfold, type Cell, type ClientLayout, type LayoutTile, type Origin, type Screen } from "../layout/engine";
import { arrived, type ShowKind } from "../layout/arrival";
import { GAP_PX } from "../layout/limits";
import { attachedSpaces } from "../space/attachment";
import { Attention, mostUrgent, type Shown } from "../space/attention";
import { pickShown, refKey, splitRef, visibleSpaces } from "../space/box-set";
import { spaceEntry, spaceName } from "../space/doc";
import { isUnknownAgent, tileEntry, type AgentChoice } from "../space/agents";
import { usageBadge } from "../space/claude-account";
import { stripLabel, tileLabel } from "../space/label";
import { covered, type Rect } from "../viewer/view";
import type { BoxLink, BoxList, BoxState, FeedShown, ShojiApi, SpaceView, TileView } from "../shared/api";
import { takeCopies } from "./clipboard";
import { coverViewer, onPopups, popup, popupRects, rectOf, uncoverViewer, type Coverable } from "./popups";
import { AgentPicker } from "./picker";
import { el, Sidebar, statusText } from "./sidebar";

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
  /** The tile's box, and its key there (`box/id`). */
  box: string;
  key: string;
  el: HTMLElement;
  label: HTMLElement;
  status: HTMLElement;
  /** The agent's status (OSC 7501), as this screen shows it. */
  agent: HTMLElement;
}

interface TermUi extends TileParts {
  kind: "terminal";
  /** Its claude account's usage, only while a limit is above 80% (ticket 28). */
  usage: HTMLElement;
  overlay: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  attached: boolean;
  /** The last screen and exit status have been written (once the program ended). */
  ended: boolean;
}

/**
 * A viewer tile: its view covers `body`, which shows a note only while there is no page over it,
 * and a dimmed snapshot of the page while a popup is over the tile (`cover`).
 */
interface ViewerUi extends TileParts, Coverable {
  kind: "viewer";
}

type TileUi = TermUi | ViewerUi;

const { box: boxApi, spaces: api, tile: tileApi, layout: layoutApi, viewer: viewerApi } = window.shoji;
const bar = document.getElementById("bar")!;
const main = document.getElementById("main")!;
const strip = document.getElementById("strip")!;
const keysHint = document.getElementById("keys")!;
const help = document.getElementById("help")!;
help.onclick = () => closeHelp();
/** Mounted tiles, by tile key (`box/id`). */
const tiles = new Map<string, TileUi>();
window.shojiTerms = {};
/** The shown space's key (`box/id`). */
let shownSpace: string | null = null;
/** The space (key) you chose in the sidebar or with a space key, at start the one shown at the last quit; else (or once it is gone) the first you can see. */
let chosenSpace: string | null = null;
/** The shown space as last told to main, which keeps it for the next start. */
let reportedShown: string | null = null;
/** Spaces (keys) shown in this window, most recent first: the attachment policy keeps the one before the shown one attached. */
let recentSpaces: string[] = [];
/** A terminal's scrollback in a tile, and the history hc paints first when a tile attaches. */
const SCROLLBACK = 10_000;

/** The shown space and its box, this client's layout of it, and every space's saved layout, per box. */
let space: SpaceView | null = null;
let spaceBox: string | null = null;
let layout: ClientLayout = emptyLayout();
const saved = new Map<string, Record<string, ClientLayout>>();
/** The tile the window last put keyboard focus on, so focus is only moved when the layout's focus changes. */
let appliedFocus: string | null = null;
let focusingFromCode = false;
/**
 * Who asked for tiles that aren't in the doc yet: "user" for those you create here. A tile that
 * appears without an entry is another client's ("other"), or an agent's ("agent", anchored to
 * its parent tile: see `agentTiles`). By tile id, as the shown space's layout knows tiles.
 */
const origins: Record<string, Origin> = {};
/**
 * What each tile's agent status shows here, by tile key: as reported, except that a turn that
 * ended while you weren't looking shows `done` until you look (src/space/attention.ts). Fed from
 * every state the main process pushes (hc's status events, for every space, attached or not).
 */
const attention = new Attention();
const anchors: Record<string, string> = {};
window.shojiLayout = () => layout;
window.shojiCell = () => cell();

/** A tile of the shown space's box, by its id there. */
const keyOf = (id: string): string => refKey(spaceBox ?? "", id);

/** A terminal tile's ui, if `key` is one. */
function termUi(key: string | null | undefined): TermUi | undefined {
  const t = key ? tiles.get(key) : undefined;
  return t?.kind === "terminal" ? t : undefined;
}

tileApi.onData((key, bytes) => {
  const t = termUi(key);
  // Acknowledge output once xterm has written it: that is hc's credit flow control.
  if (t) t.term.write(bytes, () => tileApi.consumed(key, bytes.byteLength));
  else tileApi.consumed(key, bytes.byteLength);
});
tileApi.onEnd((key, ended) => {
  const t = termUi(key);
  if (!t) return;
  t.attached = false;
  if (ended.reason === "detached" || ended.reason === "closed") return;
  t.ended = true;
  t.term.write(`\r\n\x1b[2m[${ended.reason}${ended.exitCode === null ? "" : ` ${ended.exitCode}`}]\x1b[0m\r\n`);
});
// While the line is down the screen stays as it was, dimmed under a "reconnecting" overlay;
// hc's first paint after reattaching brings it up to date.
tileApi.onLink((key, state) => termUi(key)?.overlay.classList.toggle("shown", state === "reconnecting"));

// --- Boxes: the list, each one's line and state ---------------------------------------------------

let boxList: BoxList = { boxes: [], collapsed: [], lastDir: {}, lastAgent: {}, known: {} };
/** Each box's state as last known (kept while it's down), and its line. */
const states = new Map<string, BoxState>();
const links = new Map<string, BoxLink>();
/** Boxes whose first state (and layouts) came in, and those being read. */
const loaded = new Set<string>();
const loading = new Set<string>();

// A box's line: while the shown space's box is down (also when it couldn't be reached at
// startup, which is retried like a drop), a banner says so, and its tiles show their overlay.
const linkBanner = document.getElementById("link")!;
const spaceWait = el("div", { class: "reconnecting", "data-testid": "space-reconnecting", "aria-live": "polite" }, el("span", {}, ""));
main.append(spaceWait);
// A space whose agent entry its box no longer lists (ticket 27) still opens; with no agent tile
// left, this stands where one would be.
const agentMissing = el("div", { class: "reconnecting", "data-testid": "unknown-agent" }, el("span", {}, ""));
main.append(agentMissing);

/** A box's agent entries (names, kinds, notes); null until its first state, or until it has read them. */
function choicesOf(box: string | null): AgentChoice[] | null {
  return box ? (states.get(box)?.agents ?? null) : null;
}

/** What the bar and the placeholder call the shown space's agent: its entry name, or "unknown agent <name>". */
function agentLabel(s: SpaceView, box: string | null): string {
  return isUnknownAgent(s, choicesOf(box)) ? `unknown agent ${s.agent}` : s.agent;
}
function showLink(l: BoxLink): void {
  if (!boxList.boxes.includes(l.box)) return;
  links.set(l.box, l);
  const down = l.link === "reconnecting";
  for (const t of tiles.values()) {
    if (t.box !== l.box) continue;
    if (t.kind === "viewer") viewerNote(t);
    // A tile not attached yet hears nothing from its own line: the box's says it for it.
    else if (down || !t.attached) t.overlay.classList.toggle("shown", down);
  }
  renderBanner();
  placeViewers();
  // Also for a box not read yet: its header and known spaces show the line.
  render();
}
boxApi.onLink(showLink);

/** The banner names the shown space's box while it's down; with no space shown, any box that's down. */
function renderBanner(): void {
  const down = (b: string | null) => (b ? links.get(b)?.link === "reconnecting" : false);
  const box = down(spaceBox) ? spaceBox : space ? null : (boxList.boxes.find(down) ?? null);
  const l = box ? links.get(box) : undefined;
  linkBanner.hidden = !l;
  if (l) linkBanner.textContent = `Reconnecting to ${l.box}…${l.problem ? ` (${l.problem})` : ""}`;
  // A space known only from an earlier run (its box not reached yet) has no tiles to show their
  // own overlays: the main area shows one for it.
  const waiting = space && spaceBox && !states.has(spaceBox) ? spaceBox : null;
  spaceWait.classList.toggle("shown", waiting !== null);
  if (waiting) spaceWait.firstElementChild!.textContent = `${down(waiting) ? "Reconnecting" : "Connecting"} to ${waiting}…`;
  const missing = !waiting && space && !space.tiles.some((t) => t.type === "agent") && isUnknownAgent(space, choicesOf(spaceBox)) ? space : null;
  agentMissing.classList.toggle("shown", missing !== null);
  if (missing) agentMissing.firstElementChild!.textContent = `unknown agent ${missing.agent}: it isn't in ${spaceBox}'s box.json any more (Ctrl+B A picks another)`;
}

function takeList(list: BoxList): void {
  const gone = boxList.boxes.filter((b) => !list.boxes.includes(b));
  boxList = list;
  for (const b of gone) {
    states.delete(b);
    early.delete(b);
    links.delete(b);
    saved.delete(b);
    loaded.delete(b);
  }
  for (const b of list.boxes) {
    if (!links.has(b)) void boxApi.link(b).then(showLink, () => {});
    load(b);
  }
  render();
  markReady();
}
boxApi.onList(takeList);
void boxApi
  .lastSpace()
  .then((k) => void (chosenSpace ??= k), () => {})
  .then(() => boxApi.list())
  .then(takeList);

api.onState((state) => {
  if (!boxList.boxes.includes(state.box)) return;
  states.set(state.box, state);
  markEarly(state.box);
  if (state.box === spaceBox && state.agents) agentPicker.refresh(state.agents);
  if (loaded.has(state.box)) render();
});
// A box's state arrives once it is reached (which may take retries). Reading it can still fail
// (the line dropping mid-read): then it is asked for again, while the box is still listed.
function load(box: string): void {
  if (loaded.has(box) || loading.has(box)) return;
  loading.add(box);
  void Promise.all([layoutApi.load(box), api.state(box)]).then(
    ([layouts, state]) => {
      loading.delete(box);
      if (!boxList.boxes.includes(box)) return;
      saved.set(box, layouts);
      if (!states.has(box)) states.set(box, state);
      markEarly(box);
      loaded.add(box);
      render();
      markReady();
    },
    (e: Error) => {
      loading.delete(box);
      if (!boxList.boxes.includes(box)) return;
      report(new Error(`cannot read ${box}: ${e.message}; trying again`));
      setTimeout(() => load(box), 2000);
    },
  );
}
/** Tests wait for this: every box's state is shown and every handler and test hook is in place. */
function markReady(): void {
  if (boxList.boxes.every((b) => loaded.has(b))) document.documentElement.dataset.ready = "true";
}
// Coming back to the window is looking at its focused tile again.
window.addEventListener("focus", () => apply());
// A smaller window auto-folds (rule 3); a bigger one leaves folded tiles folded.
new ResizeObserver(() => relayout()).observe(main);

/** The boxes as the sidebar and the space keys see them, in the order added: a box not reached yet lists its known spaces. */
function boxesNow() {
  return boxList.boxes.map((box) => {
    const state = states.get(box) ?? null;
    const spaces = state?.spaces ?? (boxList.known[box] ?? []).map((k): SpaceView => ({ ...k, tiles: [] }));
    return { box, collapsed: boxList.collapsed.includes(box), state, link: links.get(box) ?? null, spaces };
  });
}

const sidebar = new Sidebar(document.getElementById("sidebar")!, {
  spaces: api,
  boxes: boxApi,
  select: (key) => selectSpace(key),
  placeTerminal: (box, terminal) => placeTerminal(box, terminal),
  spaceStatus: (box, s) => ({ shown: mostUrgent(s.tiles.map((t) => attention.of(refKey(box, t.id)))), badged: spaceBadged(box, s) }),
  report: (e) => report(e),
});

let barFor = "";
/** Whether `layout` came from the shown space's box's saved layouts (false while they are still being read). */
let layoutRead = false;
function render(): void {
  const boxes = boxesNow();
  const key = pickShown(boxes, chosenSpace);
  const at = key ? splitRef(key) : null;
  const box = at ? at.box : null;
  const shown = at ? (boxes.find((b) => b.box === at.box)?.spaces.find((s) => s.id === at.id) ?? null) : null;
  const focused = key && key === shownSpace ? layout.focus : null;
  for (const b of boxes) for (const s of b.spaces) for (const t of s.tiles) attention.observe(refKey(b.box, t.id), t.agentStatus?.state ?? null, key === shownSpace && t.id === focused && document.hasFocus());
  attention.keep(boxes.flatMap((b) => b.spaces.flatMap((s) => s.tiles.map((t) => refKey(b.box, t.id)))));
  document.title = shown ? `Shoji — ${box} · ${spaceName(shown)}` : boxList.boxes[0] ? `Shoji — ${boxList.boxes[0]}` : "Shoji";
  const barKey = shown ? `${key}\n${shown.name ?? ""}\n${agentLabel(shown, box)}` : "";
  if (barKey !== barFor || !bar.hasChildNodes()) renderBar(shown, box);
  barFor = barKey;
  // A space shown before its box's layouts were read (known from an earlier run) takes its saved layout once they are.
  if (key !== shownSpace || (!layoutRead && at && loaded.has(at.box))) {
    layout = (at && saved.get(at.box)?.[at.id]) || emptyLayout();
    layoutRead = !!at && loaded.has(at.box);
    appliedFocus = null;
  }
  shownSpace = key;
  // Kept for the next start, unless a space to restore is still missing only because its box isn't read yet.
  if (key && key !== reportedShown && (key === chosenSpace || !chosenSpace || boxList.boxes.every((b) => loaded.has(b)))) {
    reportedShown = key;
    boxApi.setLastSpace(key);
  }
  spaceBox = box;
  const all = boxes.flatMap((b) => b.spaces.map((s) => ({ key: refKey(b.box, s.id), box: b.box, space: s })));
  const r = attachedSpaces(recentSpaces, shownSpace, all.map((x) => x.key));
  recentSpaces = r.recent;
  showSpace(shown, all.filter((x) => x.key !== shownSpace && r.attached.includes(x.key)));
  renderBanner();
  const numbers = new Map(visibleSpaces(boxes).slice(0, 9).map((k, i) => [k, i + 1] as const));
  sidebar.render({ boxes, shown: shownSpace, numbers, lastDir: boxList.lastDir, lastAgent: boxList.lastAgent });
}

/**
 * Shows a space's tiles. Tiles of the `kept` spaces that are mounted stay so, hidden and attached;
 * every other tile is detached and disposed, and gets hc's first paint when shown again.
 */
function showSpace(shown: SpaceView | null, kept: { box: string; space: SpaceView }[]): void {
  space = shown;
  const want = new Map((shown?.tiles ?? []).map((t) => [keyOf(t.id), t] as const));
  const keep = new Map(kept.flatMap((k) => k.space.tiles.map((t) => [refKey(k.box, t.id), { box: k.box, tile: t }] as const)));
  for (const [key, t] of tiles) {
    if (want.has(key)) continue;
    const k = keep.get(key);
    if (k) {
      t.el.style.display = "none";
      update(k.box, k.tile, t);
      continue;
    }
    tiles.delete(key);
    if (t.kind === "viewer") viewerApi.drop(key);
    else {
      if (window.shojiTerms[splitRef(key).id] === t.term) delete window.shojiTerms[splitRef(key).id];
      if (t.attached) void tileApi.detach(key);
      t.term.dispose();
    }
    t.el.remove();
  }
  for (const [key, tile] of want) {
    // Placement is absolute, from the layout: a tile is never moved in the DOM (that would take
    // the keyboard focus away from it).
    update(spaceBox!, tile, tiles.get(key) ?? (tile.type === "viewer" ? mountViewer(spaceBox!, tile) : mount(spaceBox!, tile)));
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

// --- What agents show (ticket 22): a new review brings the space's viewer back ---------------------

/**
 * Spaces (keys) an agent showed something for that this window hasn't acted on yet: "review" (a
 * new review) wins over "artifact". The shown space acts at once; another space's sidebar row is
 * badged until you show it, which acts then, as for an agent's tile started while you were away.
 */
const shows = new Map<string, ShowKind>();
/** Shows heard for a box whose state isn't read yet (a pending review read on the feed's first connect): marked once it is. */
const early = new Map<string, FeedShown[]>();
function markShown(box: string, shown: FeedShown): void {
  for (const s of states.get(box)?.spaces ?? []) {
    if (s.project !== shown.project) continue;
    const key = refKey(box, s.id);
    shows.set(key, shown.review ? "review" : (shows.get(key) ?? "artifact"));
  }
}
function markEarly(box: string): void {
  for (const shown of early.get(box) ?? []) markShown(box, shown);
  early.delete(box);
}
boxApi.onShown((box, shown) => {
  if (!states.has(box)) return void early.set(box, [...(early.get(box) ?? []), shown]);
  markShown(box, shown);
  render();
});

/** The shown space's viewer after a show there (`arrived`): back by rule 6 for a review, badged for an artifact; a closed one is opened again. */
function viewerFor(l: ClientLayout, lt: LayoutTile[], s: Screen): ClientLayout {
  const key = shownSpace;
  const what = key ? shows.get(key) : undefined;
  if (!key || !what || !space || !spaceBox || !loaded.has(spaceBox)) return l;
  shows.delete(key);
  const r = arrived(l, lt, s, what, Date.now());
  if (r.open) {
    // Placed when it is in the doc, as a tile its agent asked for, next to the agent tile.
    const id = crypto.randomUUID().slice(0, 8);
    origins[id] = "agent";
    if (r.open.after) anchors[id] = r.open.after;
    void api.addViewer(spaceBox, space.id, { id, after: r.open.after ?? undefined, unlessOne: true }).catch((e: Error) => {
      delete origins[id];
      delete anchors[id];
      report(e);
    });
  }
  return r.layout;
}

/** Brings the layout in line with the space's tiles and the window (placing new tiles, auto-folding), then shows it. */
function relayout(): void {
  const s = screen();
  if (!space || !s) return apply();
  const lt = layoutTiles();
  agentTiles(space, layout);
  let next = fit(sync(layout, lt, s, Date.now(), origins, anchors), lt, s);
  for (const t of lt) {
    delete origins[t.id];
    delete anchors[t.id];
  }
  next = viewerFor(next, lt, s);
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
  // Not before the box's saved layouts are read: an empty one would overwrite them.
  if (JSON.stringify(next) !== JSON.stringify(layout) && space && spaceBox && loaded.has(spaceBox)) {
    layout = next;
    const mine = saved.get(spaceBox) ?? {};
    mine[space.id] = next;
    saved.set(spaceBox, mine);
    layoutApi.save(spaceBox, space.id, next);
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
      const t = tiles.get(keyOf(p.id));
      if (!t) continue;
      placed.add(keyOf(p.id));
      Object.assign(t.el.style, { display: "", left: `${col.x}px`, top: `${p.y}px`, width: `${col.width}px`, height: `${p.height}px` });
    }
  }
  for (const tile of space?.tiles ?? []) {
    const t = termUi(keyOf(tile.id));
    if (t && placed.has(keyOf(tile.id))) activate(tile, t);
  }
  const focusKey = layout.focus ? keyOf(layout.focus) : null;
  for (const [key, t] of tiles) {
    t.el.dataset.visible = String(placed.has(key));
    // Whether the tile is the shown space's (visible or folded), not a kept space's hidden one.
    t.el.dataset.shown = String(t.box === spaceBox && (space?.tiles.some((x) => keyOf(x.id) === key) ?? false));
    t.el.classList.toggle("focused", focusKey === key);
    if (!placed.has(key)) t.el.style.display = "none";
  }
  main.dataset.overflow = String(g.overflow);
  placeViewers();
  renderDividers(g.columns);
  // Looking at a tile (it has the focus in a focused window) sees a turn that ended there.
  if (focusKey && document.hasFocus()) attention.look(focusKey);
  renderAttention();
  renderStrip();
  if (layout.focus !== appliedFocus) {
    appliedFocus = layout.focus;
    const t = focusKey ? tiles.get(focusKey) : undefined;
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
    viewerApi.focus(t.key);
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
 * space and no popup is over it. A popup over it (`popup` in popups.ts) swaps the view for a
 * dimmed snapshot of it, taken first, and the view comes back when the popup closes.
 */
function placeViewers(): void {
  const bodies = new Map<string, Rect>();
  for (const [id, t] of tiles) {
    if (t.kind !== "viewer") continue;
    if (t.el.dataset.visible !== "true" || t.el.dataset.shown !== "true" || links.get(t.box)?.gatewayPort == null) continue;
    const r = rectOf(t.body);
    if (r.width > 0 && r.height > 0) bodies.set(id, r);
  }
  const under = covered(bodies, popupRects());
  for (const [id, t] of tiles) {
    if (t.kind !== "viewer") continue;
    let rect = bodies.get(id) ?? null;
    if (rect && under.has(id)) {
      if (!t.cover) coverViewer(t, () => viewerApi.snapshot(id), placeViewers);
      if (t.cover!.pending) continue; // the view stays up until its picture is taken
      rect = null;
    } else if (t.cover) {
      uncoverViewer(t);
      viewerNote(t);
    }
    // The page's zoom too: the view's bounds are in window px, so a new zoom moves it.
    const key = JSON.stringify(rect && { ...rect, zoom: window.devicePixelRatio });
    if (key === t.placed) continue;
    t.placed = key;
    viewerApi.place(id, rect);
  }
}

onPopups(() => placeViewers());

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
    const status = attention.of(keyOf(tile.id));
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
      `${tile.parent ? "↳ " : ""}${stripLabel(tile)}`,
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

/** You fold a tile (its header's fold button, or Ctrl+B f). */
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

/**
 * A new tile of yours (the "+ shell" button, or a key): next to the focused tile (rule 2), in the
 * shared row too. An agent tile is the entry `agent`, else the space's own; a shell space has none,
 * so there it opens the agent picker. A space's own entry the box no longer lists can't start.
 */
function newTile(type: "agent" | "shell" | "viewer", agent?: string): void {
  if (!space || !spaceBox) return hint("No space yet: create one first");
  if (type === "agent" && !agent && !spaceEntry(space)) return openAgentPicker();
  if (type === "agent" && !agent && isUnknownAgent(space, choicesOf(spaceBox))) return hint(`unknown agent ${space.agent}: pick another (Ctrl+B A)`);
  const id = crypto.randomUUID().slice(0, 8);
  origins[id] = "user";
  const opts = { id, after: layout.focus ?? undefined };
  const [box, sp] = [spaceBox, space.id];
  void (type === "agent" ? api.addAgent(box, sp, agent ? { ...opts, agent } : opts) : type === "viewer" ? api.addViewer(box, sp, opts) : api.addShell(box, sp, opts)).catch((e: Error) => {
    delete origins[id];
    report(e);
  });
}

function renderBar(space: SpaceView | null, box: string | null): void {
  if (space) {
    const add = el("button", { "data-testid": "add-shell" }, "+ shell");
    add.onclick = () => newTile("shell");
    const named = space.name ? [el("strong", {}, space.name), el("span", {}, space.project)] : [el("strong", {}, space.project)];
    bar.replaceChildren(...named, el("span", {}, `${agentLabel(space, box)} · ${space.dir}`), add);
    return;
  }
  bar.replaceChildren(el("span", { class: "empty" }, "No space yet: make one in the sidebar."));
}

// --- Sidebar (`sidebar.ts`): what it asks of the window --------------------------------------------

/** You add one of a box's unplaced terminals to the shown space (on that box): like a tile you made, next to the focused one, and focused. */
function placeTerminal(box: string, terminal: string): void {
  if (!space || spaceBox !== box) return hint(`Show a space on ${box} first`);
  const id = crypto.randomUUID().slice(0, 8);
  origins[id] = "user";
  void api.place(box, terminal, space.id, { id, after: layout.focus ?? undefined }).catch((e: Error) => {
    delete origins[id];
    report(e);
  });
}

/** Shows a space (by key), as Ctrl+B n/p/1–9 do; the keyboard goes back to its focused tile. */
function selectSpace(key: string): void {
  chosenSpace = key;
  appliedFocus = null;
  render();
}

function mount(box: string, tile: TileView): TermUi {
  const key = refKey(box, tile.id);
  const label = el("span", {});
  const status = el("span", { class: "status", "data-testid": "status" });
  const agent = el("span", { class: "agent-status", "data-testid": "agent-status", "data-status": "" });
  const usage = el("span", { class: "usage-badge", "data-testid": "usage-badge" });
  usage.hidden = true;
  const foldBtn = el("button", { class: "fold", "data-testid": "fold", title: "Fold" }, "–");
  const close = el("button", { class: "close", "data-testid": "close", title: "Close" }, "×");
  const termEl = el("div", { class: "term" });
  const overlay = el("div", { class: "reconnecting", "data-testid": "reconnecting", "aria-live": "polite" }, el("span", {}, "Reconnecting…"));
  // A box that's down: its tiles can't attach until it's back.
  overlay.classList.toggle("shown", links.get(box)?.link === "reconnecting");
  termEl.append(overlay);
  const root = el("section", { class: "tile", "data-testid": "tile", "data-tile-id": tile.id, "data-box": box, "data-type": tile.type }, el("header", {}, label, agent, usage, status, foldBtn, close), termEl);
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
  term.onData((data) => tileApi.input(key, data));
  term.onResize(({ cols, rows }) => tileApi.resize(key, { cols, rows }));
  takeCopies(term, () => label.textContent || tile.type, window.shoji.clipboard);
  new ResizeObserver(() => fit.fit()).observe(termEl);
  close.onclick = () => void closeTile(key);
  foldBtn.onclick = () => userFold(tile.id);
  // Your own input is use (rule 4); terminal output never reaches these handlers.
  const mine = (f: () => void) => () => {
    if (box === spaceBox) f();
  };
  root.addEventListener("pointerdown", mine(() => userFocus(tile.id)));
  root.addEventListener("focusin", mine(() => {
    if (!focusingFromCode) userFocus(tile.id);
  }));
  root.addEventListener("keydown", mine(() => userTouch(tile.id)), true);
  root.addEventListener("paste", mine(() => userTouch(tile.id)), true);
  root.addEventListener("wheel", mine(() => userTouch(tile.id)), { capture: true, passive: true });

  const t: TermUi = { kind: "terminal", box, key, el: root, label, status, agent, usage, overlay, term, fit, search, attached: false, ended: false };
  tiles.set(key, t);
  window.shojiTerms[tile.id] = term;
  return t;
}

/** A viewer tile: a header like a terminal's, and a body its view (made by the main process) covers. */
function mountViewer(box: string, tile: TileView): ViewerUi {
  const key = refKey(box, tile.id);
  const label = el("span", {});
  const status = el("span", { class: "status", "data-testid": "status" });
  const agent = el("span", { class: "agent-status", "data-testid": "agent-status", "data-status": "" });
  const foldBtn = el("button", { class: "fold", "data-testid": "fold", title: "Fold" }, "–");
  const close = el("button", { class: "close", "data-testid": "close", title: "Close" }, "×");
  const body = el("div", { class: "viewer-body", "data-testid": "viewer-body" });
  const root = el("section", { class: "tile viewer", "data-testid": "tile", "data-tile-id": tile.id, "data-box": box, "data-type": tile.type }, el("header", {}, label, agent, status, foldBtn, close), body);
  root.style.display = "none"; // until the layout places it
  main.append(root);
  close.onclick = () => void closeTile(key);
  foldBtn.onclick = () => userFold(tile.id);
  root.addEventListener("pointerdown", () => {
    if (box === spaceBox) userFocus(tile.id);
  });
  // The body is resized by the layout, and moved with the main area: the view follows it.
  new ResizeObserver(() => placeViewers()).observe(body);
  const t: ViewerUi = { kind: "viewer", box, key, el: root, label, status, agent, body, placed: "null", cover: null };
  tiles.set(key, t);
  viewerNote(t);
  return t;
}

/** What a viewer tile's body says where no page is over it: its own box's gateway. */
function viewerNote(t: ViewerUi): void {
  if (t.cover) return; // its snapshot stays until the popup closes
  const l = links.get(t.box);
  const port = l?.gatewayPort;
  t.body.textContent = !l ? "" : l.link === "reconnecting" ? `Reconnecting to ${t.box}…` : port == null ? "No gateway for this box." : `Loading the viewer from 127.0.0.1:${port}…`;
}

/** The shown space's tile id for a tile key, if it is one of the shown space's. */
function shownId(key: string): string | null {
  const { box, id } = splitRef(key);
  return box === spaceBox && space?.tiles.some((t) => t.id === id) ? id : null;
}

// A view's keys, focus and typing, as this page's would be for a terminal tile.
viewerApi.onKey((_key, outcome) => {
  if (outcome.type === "armed" || outcome.type === "waiting") keys = { armed: true };
  else keys = idle();
  showOutcome(outcome);
  if (outcome.type === "command") runCommand(outcome.command);
});
viewerApi.onFocused((key) => {
  viewerKeyboard = true;
  const id = shownId(key);
  if (!id || layout.focus === id) return;
  userFocus(id);
});
viewerApi.onUsed((key) => {
  const id = shownId(key);
  if (id) userTouch(id);
});

function update(box: string, tile: TileView, t: TileUi): void {
  const state = states.get(box);
  const parent = tile.parent ? state?.spaces.flatMap((s) => s.tiles).find((x) => x.id === tile.parent) : undefined;
  if (t.kind === "viewer") {
    const project = state?.spaces.find((s) => s.tiles.some((x) => x.id === tile.id))?.project;
    t.label.textContent = "viewer" + (project ? ` · ${project}` : "") + (tile.pinned ? " · pinned" : "");
    t.el.dataset.state = "live";
    return;
  }
  t.label.textContent = tileLabel(tile, parent?.terminal);
  t.status.textContent = statusText(tile.status);
  t.status.classList.toggle("finished", tile.status.state !== "live");
  t.el.dataset.state = tile.status.state;
  renderTileStatus(tile, t);
  renderUsage(box, tile, t);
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
    tileApi.attach(t.key, { cols: t.term.cols, rows: t.term.rows }, { history: SCROLLBACK }).then(
      () => {
        if (links.get(t.box)?.link !== "reconnecting") t.overlay.classList.remove("shown");
      },
      () => {
        // Finished or gone between the state and the attach: the next state shows it.
        t.attached = false;
      },
    );
  } else if (tile.status.state === "finished" && !t.attached && !t.ended) {
    t.fit.fit();
    t.ended = true;
    void tileApi.read(t.key).then(
      (text) => t.term.write(`${text.replace(/\n/g, "\r\n")}\r\n\x1b[2m[${statusText(tile.status)}]\x1b[0m\r\n`),
      () => {},
    );
  }
}

// --- Keys: Ctrl+B, then one key (src/keys/keymap.ts) ----------------------------------------------

let keys: KeyState = idle();
// Capture on the window runs before xterm's own listener on its textarea: a consumed key is
// stopped here, so the terminal never sees the prefix or the key after it.
window.addEventListener(
  "keydown",
  (e) => {
    const k: KeyPress = { key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, composing: e.isComposing };
    // The agent picker, while open, takes every key: none reaches a terminal or the key map.
    if (agentPicker.open) {
      if (k.composing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      return agentPicker.press(k);
    }
    const r = press(keys, k);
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
  if (o.type === "armed" || o.type === "waiting") hint("Ctrl+B … (? for keys, Esc to cancel)", 0);
  else if (o.type === "unknown") hint(`Ctrl+B ${o.key}: no such key (Ctrl+B ? lists them)`);
  else hint("");
}

/** Runs a key command. Each counts as your use of the tile it acts on (rule 4). */
function runCommand(c: Command): void {
  const id = layout.focus;
  const t = termUi(id ? keyOf(id) : null);
  switch (c.type) {
    case "focus": {
      const to = id ? neighbour(layout, id, c.dir) : null;
      if (to) commit(focus(layout, to, Date.now()));
      return;
    }
    case "new":
      return newTile(c.tile);
    case "pick-agent":
      return openAgentPicker();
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
      if (!tile || !spaceBox) return;
      userTouch(tile.id);
      void api.setPinned(spaceBox, tile.id, !tile.pinned).catch(report);
      return;
    }
    case "close":
      if (id) void closeTile(keyOf(id));
      return;
    case "space": {
      // Only the spaces you can see count: a collapsed box's are skipped.
      const to = spaceTarget(visibleSpaces(boxesNow()), shownSpace, c.to);
      if (!to) return;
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
      tileApi.input(t.key, c.data);
      return;
  }
}

/**
 * The find bar in a terminal tile: Enter or ↓ finds the next match, Shift+Enter or ↑ the previous,
 * Escape closes. The count ("2 of 3") is the search addon's, which reports results only with decorations on.
 */
function openFind(id: string, t: TermUi): void {
  let bar = t.el.querySelector<HTMLElement>(".find");
  if (!bar) {
    const input = el("input", { "data-testid": "find", placeholder: "Find", spellcheck: "false" }) as HTMLInputElement;
    const count = el("span", { class: "count", "data-testid": "find-count" });
    const prev = el("button", { type: "button", "data-testid": "find-prev", title: "Previous match (Shift+Enter)" }, "↑");
    const next = el("button", { type: "button", "data-testid": "find-next", title: "Next match (Enter)" }, "↓");
    const keysHint = el("span", { class: "find-hint" }, "Enter / Shift+Enter");
    const close = el("button", { type: "button", title: "Close (Esc)" }, "×");
    bar = el("div", { class: "find" }, input, count, prev, next, keysHint, close);
    const opts = { decorations: { matchBackground: "#5a4a1e", activeMatchBackground: "#b58900", matchOverviewRuler: "#b58900", activeMatchColorOverviewRuler: "#ffcf66" } };
    // resultIndex is -1 when no match is current (or past the addon's highlight limit).
    const showCount = (index: number, total: number) => {
      count.textContent = input.value ? `${total === 0 || index < 0 ? 0 : index + 1} of ${total}` : "";
      count.toggleAttribute("data-none", !!input.value && total === 0);
    };
    const results = t.search.onDidChangeResults(({ resultIndex, resultCount }) => showCount(resultIndex, resultCount));
    const shut = () => {
      results.dispose();
      t.search.clearDecorations();
      t.term.clearSelection();
      bar!.remove();
      t.term.focus();
    };
    const find = (back: boolean) => {
      if (input.value) (back ? t.search.findPrevious : t.search.findNext).call(t.search, input.value, opts);
    };
    input.oninput = () => {
      if (input.value) t.search.findNext(input.value, { ...opts, incremental: true });
      else {
        t.search.clearDecorations();
        showCount(-1, 0);
      }
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        find(e.shiftKey);
      } else if (e.key === "Escape") {
        e.preventDefault();
        shut();
      }
    };
    // The buttons leave the keyboard in the input, so typing and Enter carry on there.
    for (const [b, back] of [[prev, true], [next, false]] as const) {
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => find(back);
    }
    close.onclick = () => shut();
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
  help.replaceChildren(el("h2", {}, "Ctrl+B, then:"), el("table", {}, ...rows), el("p", {}, "Any other key does nothing and never reaches the terminal. Esc closes this."));
  help.hidden = false;
  // The help is shown over the tiles: viewer views (over this page) step aside, and the keyboard comes here for Esc.
  popup(help, true);
  if (viewerKeyboard) {
    viewerKeyboard = false;
    viewerApi.focus(null);
  }
}

function closeHelp(): void {
  help.hidden = true;
  popup(help, false);
  const t = layout.focus ? tiles.get(keyOf(layout.focus)) : undefined;
  if (t) giveKeyboard(t);
}

// --- The agent picker (Ctrl+B A; `a` in a shell space): which of the box's entries the new tile runs --

const agentPicker = new AgentPicker(document.getElementById("picker")!, {
  chosen(agent, forSpace) {
    if (forSpace !== shownSpace) return hint("The space changed: nothing was started");
    newTile("agent", agent);
  },
  closed() {
    const t = layout.focus ? tiles.get(keyOf(layout.focus)) : undefined;
    if (t) giveKeyboard(t);
  },
});

/** Opens the picker over the tiles for the shown space; the keyboard comes to this page, as for the help. */
function openAgentPicker(): void {
  if (!space || !shownSpace) return hint("No space yet: create one first");
  const choices = choicesOf(spaceBox);
  if (!choices) return hint(`Still reading ${spaceBox}'s agents`);
  if (!choices.length) return hint(`${spaceBox} offers no agents: list some in its ~/.config/shoji/box.json`);
  if (!help.hidden) closeHelp();
  agentPicker.show(shownSpace, choices, spaceEntry(space));
  // Its claude accounts are checked again unless checked in the last minute; the rows follow.
  if (spaceBox) api.pickerOpened(spaceBox);
  if (viewerKeyboard) {
    viewerKeyboard = false;
    viewerApi.focus(null);
  }
}

/** Closes (by tile key) at once, or first asks in the tile while a program other than the shell runs in it. */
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
      popup(ask, false);
      void close().catch(report);
    };
    no.onclick = () => {
      ask.remove();
      popup(ask, false);
      giveKeyboard(t);
    };
    t.el.querySelector("header")!.after(ask);
    popup(ask, true);
    yes.focus();
  } catch (e) {
    report(e as Error);
  }
}

// --- Agent status: on each tile, in the strip, and per space and box in the sidebar --------------

/** Every indicator again, from `attention` (after a state, or after you looked at a tile). */
function renderAttention(): void {
  for (const [box, state] of states) {
    for (const s of state.spaces) {
      for (const tile of s.tiles) {
        const t = tiles.get(refKey(box, tile.id));
        if (t) renderTileStatus(tile, t);
      }
    }
  }
  sidebar.renderStatus();
}

function renderTileStatus(tile: TileView, t: TileUi): void {
  const shown = attention.of(t.key);
  t.agent.dataset.status = shown ?? "";
  t.agent.textContent = shown ?? "";
  t.agent.title = shown ? statusTitle(tile, shown) : "";
}

/** An agent tile's usage badge (ticket 28): its entry's highest limit, while one is above 80%. Never the email. */
function renderUsage(box: string, tile: TileView, t: TermUi): void {
  const state = states.get(box);
  const space = state?.spaces.find((s) => s.tiles.some((x) => x.id === tile.id));
  const entry = space ? tileEntry(tile, space) : null;
  const badge = usageBadge((entry && state?.agents?.find((c) => c.name === entry)?.account) || null);
  t.usage.hidden = !badge;
  t.usage.textContent = badge?.text ?? "";
  t.usage.title = badge?.title ?? "";
}

/**
 * A tile an agent started in the space is badged in its layout here, or is new since you last
 * looked at it. (A space shows the most urgent status of its tiles: every tile whose program
 * reports counts, a shell tile too, since hc clears a shell's status when its prompt is back.)
 */
function spaceBadged(box: string, s: SpaceView): boolean {
  const isShown = refKey(box, s.id) === shownSpace;
  const l = isShown ? layout : saved.get(box)?.[s.id];
  if (!isShown && shows.has(refKey(box, s.id))) return true;
  if (!l) return false;
  if (s.tiles.some((t) => l.badged.includes(t.id))) return true;
  return !isShown && (l.columns.length > 0 || l.folded.length > 0) && s.tiles.some((t) => isNewAgentTile(s, l, t));
}

function statusTitle(tile: TileView, shown: Shown): string {
  const said = tile.agentStatus;
  const what = shown === "done" ? "done: finished while you weren't looking" : shown;
  return [what, said?.kind, said?.message].filter(Boolean).join(" · ");
}

function report(e: Error): void {
  bar.querySelector(".error")?.remove();
  bar.append(el("span", { class: "error", "data-testid": "error" }, e.message));
}
