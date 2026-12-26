// The window: the sidebar listing each box's spaces (`sidebar.ts`), and the shown space's row of
// columns (shared in the doc) laid out by the column engine (`src/layout/columns.ts`): shown
// columns, and spines for folded and auto-folded ones in their place. Each live tile is an
// xterm.js (WebGL renderer) attached through the runtime adapter; a finished one shows its last
// screen, and under it the finished strip (`finished-strip.ts`), which offers to start it again
// under the same tile: then the tile has a new terminal, and its xterm starts over. Only the shown
// space's tiles and those of the space used just before it stay attached (`src/space/attached-spaces.ts`). The engine's state (folds, focus, use, badges) is this
// client's own, by column id (saved per box through `window.shoji.layout`, never in the shared
// doc); only your own input events here count as use. How the state follows the row, arrivals
// included, is `src/layout/follow.ts`.
// Shoji's own commands are Ctrl+B keys (`src/keys/keymap.ts`), handled before xterm sees them.
// A tile an agent started (`hc run` from its terminal) is a new column right of its agent's
// (placed by the doc): shown if it fits, else auto-folded with a badge, never folding anything or
// taking focus. The sidebar lists the box's unplaced terminals, which you add to the shown space
// from there.
// Rendering is factored per column (`renderColumn`: its tiles, and the column controls in the top
// tile's header, `columnControls`) and per spine (`renderSpine`), for the edge, drag and inspector
// tickets to hook into. A tile is dragged by its title, a column by its grip or spine (`drag.ts`).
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
import { BINDINGS, cancel, idle, isSettingsKey, press, spaceTarget, type Command, type KeyPress, type KeyState, type Outcome } from "../keys/keymap";
import { arrange, columnOf, emptyState, fold, focus, lastUsedIn, moveFocus, unfoldLast, type Arrangement, type Cell, type ClientState, type Column, type Floors, type Row, type Screen, type TileDrop } from "../layout/columns";
import { follow, isLegacy, legacyColumns, migrate, shown as showArrived, tileView, touch, type LegacyLayout, type SavedLayout, type ShowKind, type TileView as LayoutView } from "../layout/follow";
import { inspect, tileFacts } from "../layout/inspect";
import { viewerForLink } from "../layout/link-viewer";
import { classifyLink, LABEL_MAX, URL_MAX } from "../links/box-server";
import { newColumnLine } from "../layout/new-column";
import { limitProblem } from "../layout/width-limits";
import { defaultSettings, floorsOf, type Settings } from "../settings/settings";
import { fontToLoad, hasFaceToLoad, measureFont, sameFont, termFont, xtermCell, type TermFont } from "../settings/terminal-font";
import { attachedSpaces } from "../space/attached-spaces";
import { Attention, mostUrgent, type Shown } from "../space/attention";
import { pickShown, refKey, splitRef, visibleSpaces } from "../space/box-set";
import { columnIdFor, spaceEntry } from "../space/doc";
import { accountOfTile, isUnknownAgent } from "../space/agents";
import { finishedStrip, restartKey, type FinishedBox, type StartAgain } from "../space/finished";
import { spineLabel, tileLabel, windowTitle } from "../space/label";
import { covered, type Rect } from "../viewer/view";
import type { BoxLink, BoxList, BoxState, FeedShown, ShojiApi, SpaceView, TileView } from "../shared/api";
import { setCopyOnSelect, takeCopies, takeSelections } from "./clipboard";
import { takeAttachments } from "./attach";
import { takeLinks } from "./links";
import { coverViewer, onPopups, popup, popupRects, rectOf, uncoverViewer, type Coverable } from "./popups";
import { AgentMissing, choicesOf, renderUsage } from "./agent-ui";
import { Inspector } from "./inspector";
import { TileDialog } from "./tile-dialog";
import { SettingsDialog } from "./settings-dialog";
import { SetupScreen } from "./setup-screen";
import { BoxCliNotices } from "./box-cli-notice";
import { Edges } from "./edges";
import { Drags } from "./drag";
import { FinishedStripUi } from "./finished-strip";
import { UpdateNoticeUi } from "./update-notice";
import { el, Sidebar, statusText } from "./sidebar";

declare global {
  interface Window {
    shoji: ShojiApi;
    /** For the smoke test: each tile's xterm, by tile id. */
    shojiTerms: Record<string, Terminal>;
    /** For the smoke test: this client's layout of the shown space, in tiles (`tileView`), and its state by column id. */
    shojiLayout: () => LayoutView & { state: ClientState | null };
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
  /**
   * The column controls at the start of the header, shown only while the tile is its column's top
   * tile (`columnControls`): the grip, the fold control and the info button.
   */
  controls: HTMLElement;
  /** Marks the tile badged in its header (it is also marked on its spine, while folded). */
  badge: HTMLElement;
  pin: HTMLElement;
}

interface TermUi extends TileParts {
  kind: "terminal";
  /** Its claude account's usage, only while a limit is above 80% (ticket 28). */
  usage: HTMLElement;
  overlay: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  /** The terminal it shows (`box/t7`): another one once the tile is started again, and events from the old one are ignored. */
  address: string | null;
  attached: boolean;
  /** Its program ended and its last screen is written. */
  ended: boolean;
  /** Under the terminal once its program ended. */
  strip: FinishedStripUi;
}

/**
 * A viewer tile: its view covers `body`, which shows a note only while there is no page over it,
 * and a dimmed snapshot of the page while a popup is over the tile (`cover`).
 */
interface ViewerUi extends TileParts, Coverable {
  kind: "viewer";
}

type TileUi = TermUi | ViewerUi;

const { box: boxApi, spaces: api, tile: tileApi, layout: layoutApi, viewer: viewerApi, settings: settingsApi } = window.shoji;
const main = document.getElementById("main")!;
const keysHint = document.getElementById("keys")!;
const help = document.getElementById("help")!;
const errorLine = document.getElementById("error")!;
errorLine.querySelector("button")!.onclick = () => (errorLine.hidden = true);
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
/** Spaces (keys) shown in this window, most recent first: the attached-spaces policy keeps the one before the shown one attached. */
let recentSpaces: string[] = [];
/** A terminal's scrollback in a tile, and the history hc paints first when a tile attaches. */
const SCROLLBACK = 10_000;

/** The shown space and its box, this client's state of it (null: none yet), and every space's saved layout, per box. */
let space: SpaceView | null = null;
let spaceBox: string | null = null;
let layout: ClientState | null = null;
/** This client's floors (a setting, ticket 17); null until read, and nothing is laid out before. */
let floors: Floors | null = null;
/** The shown space's old saved layout (before ticket 03), migrated on its first layout. */
let legacy: LegacyLayout | null = null;
/** The row as last laid out for the shown space (in this session): a focused tile gone from it moves focus as a close does. */
let lastRow: Row | null = null;
const saved = new Map<string, Record<string, SavedLayout>>();
/** The tile the window last put keyboard focus on, so focus is only moved when the layout's focus changes. */
let appliedFocus: string | null = null;
let focusingFromCode = false;
/** Tiles you made here that the doc doesn't have yet: their new column is focused when it comes (`follow`). By tile id. */
const mine = new Set<string>();
/** Viewers reopened here for a review that the doc doesn't have yet: like an agent's tile, badged if they land auto-folded. */
const reopened = new Set<string>();
/** Spaces (keys) whose columns this client asked to write as the shared ones (migration). */
const adopting = new Set<string>();
/**
 * What each tile's agent status shows here, by tile key: as reported, except that a turn that
 * ended while you weren't looking shows `done` until you look (src/space/attention.ts). Fed from
 * every state the main process pushes (hc's status events, for every space, attached or not).
 */
const attention = new Attention();
window.shojiLayout = () => {
  const r = space ? rowOf(space) : null;
  return { ...tileView(r ?? { columns: [], tiles: [] }, layout ?? emptyState()), state: layout };
};
window.shojiCell = () => cell();

/** A tile of the shown space's box, by its id there. */
const keyOf = (id: string): string => refKey(spaceBox ?? "", id);

/** A terminal tile's ui, if `key` is one. */
function termUi(key: string | null | undefined): TermUi | undefined {
  const t = key ? tiles.get(key) : undefined;
  return t?.kind === "terminal" ? t : undefined;
}

tileApi.onData((key, address, bytes) => {
  const t = termUi(key);
  if (t && t.address !== address) return; // its link is over: nothing to acknowledge
  // Acknowledge output once xterm has written it: that is hc's credit flow control.
  if (t) t.term.write(bytes, () => tileApi.consumed(key, bytes.byteLength));
  else tileApi.consumed(key, bytes.byteLength);
});
tileApi.onEnd((key, address, ended) => {
  const t = termUi(key);
  if (!t || t.address !== address) return;
  t.attached = false;
  if (ended.reason === "detached" || ended.reason === "closed") return;
  t.ended = true; // the tile's next state says how, in its finished strip
  // Found gone on reattaching after a dropped line: it won't say "connected" itself.
  t.overlay.classList.toggle("shown", links.get(t.box)?.link === "reconnecting");
});
// While the line is down the screen stays as it was, dimmed under a "reconnecting" overlay;
// hc's first paint after reattaching brings it up to date.
tileApi.onLink((key, address, state) => {
  const t = termUi(key);
  if (t?.address === address) t.overlay.classList.toggle("shown", state === "reconnecting");
});

// --- Boxes: the list, each one's line and state ---------------------------------------------------

let boxList: BoxList = { boxes: [], collapsed: [], lastDir: {}, lastAgent: {}, known: {}, notSetUp: [] };
/** A box this client doesn't reach until this machine is set up (`BoxList.notSetUp`). */
const notSetUp = (box: string) => boxList.notSetUp.includes(box);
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
const agentMissing = new AgentMissing(main);
const noSpace = el("div", { class: "no-space", "data-testid": "no-space" }, "No space yet: make one in the sidebar.");
noSpace.hidden = true;
main.append(noSpace);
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
  if (waiting) spaceWait.firstElementChild!.textContent = notSetUp(waiting) ? `Shoji isn't set up on this machine yet: Set up… under ${waiting} in the sidebar.` : `${down(waiting) ? "Reconnecting" : "Connecting"} to ${waiting}…`;
  agentMissing.render(waiting ? null : space, spaceBox, choicesOf(states, spaceBox));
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
    // Not set up: not even tried, until a list says it is.
    if (notSetUp(b)) continue;
    if (!links.has(b)) void boxApi.link(b).then(showLink, () => {});
    load(b);
  }
  render();
  markReady();
  setupScreen.refresh();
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
  if (state.box === spaceBox && state.agents) tileDialog.refresh(state.agents);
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
  if (floors && boxList.boxes.every((b) => loaded.has(b) || notSetUp(b))) document.documentElement.dataset.ready = "true";
}
// Coming back to the window is looking at its focused tile again.
window.addEventListener("focus", () => apply());
// A smaller window auto-folds the column farthest from the focused one; a bigger one brings auto-folded ones back, the last folded first.
new ResizeObserver(() => relayout()).observe(main);

/** The boxes as the sidebar and the space keys see them, in the order added: a box not reached yet lists its known spaces. */
function boxesNow() {
  return boxList.boxes.map((box) => {
    const state = states.get(box) ?? null;
    const spaces = state?.spaces ?? (boxList.known[box] ?? []).map((k): SpaceView => ({ ...k, tiles: [], columns: [], sharedColumns: false }));
    return { box, collapsed: boxList.collapsed.includes(box), state, link: links.get(box) ?? null, spaces, notSetUp: notSetUp(box) };
  });
}

const sidebar = new Sidebar(document.getElementById("sidebar")!, {
  spaces: api,
  boxes: boxApi,
  select: (key) => selectSpace(key),
  placeTerminal: (box, terminal) => placeTerminal(box, terminal),
  spaceStatus: (box, s) => ({ shown: mostUrgent(s.tiles.map((t) => attention.of(refKey(box, t.id)))), badged: spaceBadged(box, s) }),
  newTile: () => (tileDialog.open ? tileDialog.close() : openTileDialog()),
  setUp: () => setupScreen.show(),
  help: () => toggleHelp(),
  report: (e) => report(e),
});

/** Whether `layout` came from the shown space's box's saved layouts (false while they are still being read). */
let layoutRead = false;
function render(): void {
  const boxes = boxesNow();
  const key = pickShown(boxes, chosenSpace);
  const at = key ? splitRef(key) : null;
  const box = at ? at.box : null;
  const shown = at ? (boxes.find((b) => b.box === at.box)?.spaces.find((s) => s.id === at.id) ?? null) : null;
  const focused = key && key === shownSpace ? (layout?.focus ?? null) : null;
  for (const b of boxes) for (const s of b.spaces) for (const t of s.tiles) attention.observe(refKey(b.box, t.id), t.agentStatus?.state ?? null, key === shownSpace && t.id === focused && document.hasFocus());
  attention.keep(boxes.flatMap((b) => b.spaces.flatMap((s) => s.tiles.map((t) => refKey(b.box, t.id)))));
  document.title = windowTitle(shown, shown ? box : (boxList.boxes[0] ?? null));
  noSpace.hidden = shown !== null;
  noSpace.textContent = boxList.boxes.length > 0 && boxList.boxes.every(notSetUp) ? "Shoji isn't set up on this machine yet: Set up… in the sidebar." : "No space yet: make one in the sidebar.";
  if (key !== shownSpace) {
    // What the dialog offered, and what went wrong, was about the space shown before.
    tileDialog.close();
    errorLine.hidden = true;
  }
  // A space shown before its box's layouts were read (known from an earlier run) takes its saved layout once they are.
  if (key !== shownSpace || (!layoutRead && at && loaded.has(at.box))) {
    const was = at ? saved.get(at.box)?.[at.id] : undefined;
    layout = was && !isLegacy(was) ? was : null;
    legacy = was && isLegacy(was) ? was : null;
    lastRow = null;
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
  boxCliNotices.render(boxList.boxes);
  if (formAfterSetup && boxList.boxes.includes(formAfterSetup)) {
    sidebar.openForm(formAfterSetup);
    if (sidebar.formOpen(formAfterSetup)) formAfterSetup = null;
  }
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

/**
 * The space's row as the engine takes it: its shared columns and tiles. A space with no columns
 * shared yet (written before schema 3) shows the columns this client writes for it (`adopt`):
 * from its old layout if it has one, else one column per tile.
 */
function rowOf(s: SpaceView): Row {
  const tiles = s.tiles.map((t) => ({ id: t.id, type: t.type, pinned: t.pinned }));
  const columns = edges.columns(s.id) ?? (!s.sharedColumns && legacy && s === space ? legacyColumns(legacy, s.tiles.map((t) => t.id)) : s.columns);
  return { columns, tiles };
}

/** The cell measured from the font (no terminal mounted), and the device pixel ratio it was measured at (a zoom changes it). */
let measured: { cell: Cell; dpr: number } | null = null;
/** The terminal font (a setting, ticket 21) every terminal has; null until the settings are read. */
let font: TermFont | null = null;
/**
 * The terminal font's cell in CSS px, as xterm itself lays it out (its renderer rounds to device
 * px, which differs between WebGL and DOM renderers). xterm has no public API for this, so it is
 * read from a mounted terminal's render dimensions, falling back to measuring the font (the
 * terminal font set) as xterm does (`xtermCell`).
 */
function cell(): Cell {
  for (const t of tiles.values()) {
    if (t.kind !== "terminal") continue;
    try {
      const c = (t.term as unknown as { _core: { _renderService: { dimensions: { css: { cell: Cell } } } } })._core._renderService.dimensions.css.cell;
      if (c.width > 0 && c.height > 0) return { width: c.width, height: c.height };
    } catch {}
  }
  const dpr = window.devicePixelRatio;
  if (measured && measured.dpr === dpr) return measured.cell;
  // As xterm measures its char (CharSizeService): a "W" on a canvas, the font's ascent plus descent for its height.
  const f = font ?? termFont(defaultSettings());
  const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
  ctx.font = measureFont(f);
  const w = ctx.measureText("W");
  measured = { cell: xtermCell({ width: w.width, height: w.fontBoundingBoxAscent + w.fontBoundingBoxDescent }, f.lineHeight, dpr), dpr };
  return measured.cell;
}

/** How long a font face may take to load before the terminals go on without it (in the fallback). */
const FONT_WAIT_MS = 3000;
/**
 * Loads the font the settings name, so no cell is measured in the fallback first. Only a page
 * @font-face (the bundled font) has anything to load, and only a slow one is waited for, up to
 * `FONT_WAIT_MS`. An installed font, or one not there at all, needs nothing: null, so the caller
 * goes on at once rather than a tick later.
 */
function loadFont(s: Settings): Promise<unknown> | null {
  if (!hasFaceToLoad(s, [...document.fonts].map((f) => f.family))) return null;
  return Promise.race([document.fonts.load(fontToLoad(s)).catch(() => []), new Promise((done) => setTimeout(done, FONT_WAIT_MS))]);
}

/**
 * Sets a new terminal font on every mounted terminal and re-fits each (which resizes its pty);
 * the cell is measured again, and the caller lays the space out again (a larger cell can fold
 * columns, as a higher floor does).
 */
function applyFont(f: TermFont): void {
  font = f;
  measured = null;
  for (const t of tiles.values()) {
    if (t.kind !== "terminal") continue;
    t.term.options.fontFamily = f.fontFamily;
    t.term.options.fontSize = f.fontSize;
    t.term.options.lineHeight = f.lineHeight;
    t.fit.fit();
  }
}

/** Counts settings taken, so a font that loads after a newer change doesn't undo it. */
let settingsSeen = 0;
/**
 * The settings as read at start and after every change: a new floor lays the space out again at
 * once (settle folds or unfolds); a new terminal font is loaded first if it has a face to load
 * (nothing is laid out before the bundled font is), then set on every terminal (`applyFont`) and
 * the space laid out again.
 */
function takeSettings(s: Settings): void {
  setCopyOnSelect(s["terminal.copyOnSelect"]);
  const seen = ++settingsSeen;
  const f = termFont(s);
  const take = () => {
    if (seen !== settingsSeen) return;
    if (!sameFont(font, f)) applyFont(f);
    floors = floorsOf(s);
    relayout();
    markReady();
  };
  const loading = sameFont(font, f) ? null : loadFont(s);
  if (loading) void loading.then(take);
  else take();
}
settingsApi.get().then(takeSettings, (e: Error) => {
  report(new Error(`cannot read the settings: ${e.message}; using the defaults`));
  takeSettings(defaultSettings());
});
settingsApi.onChange(takeSettings);

function screen(): Screen | null {
  if (!floors || main.clientWidth === 0 || main.clientHeight === 0) return null;
  return { width: main.clientWidth, height: main.clientHeight, cell: cell(), floors };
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

/** The shown space's viewer after a show there (`shown` in follow.ts): back for a review, badged for an artifact; a closed one is reopened. */
function viewerFor(l: ClientState, r: Row, s: Screen): ClientState {
  const key = shownSpace;
  const what = key ? shows.get(key) : undefined;
  if (!key || !what || !space || !spaceBox) return l;
  shows.delete(key);
  const out = showArrived(r, l, s, space.tiles, what);
  if (out.open) {
    // A new column right of the agent's (the doc places it), arriving as an agent's tile would.
    const id = crypto.randomUUID().slice(0, 8);
    reopened.add(id);
    void api.addViewer(spaceBox, space.id, { id, after: out.open.after ?? undefined, unlessOne: true }).catch((e: Error) => {
      reopened.delete(id);
      report(e);
    });
  }
  return out.state;
}

/** Tiles of the space an agent started there: their columns arrive with a badge when they land auto-folded. */
function agentTiles(s: SpaceView): Set<string> {
  return new Set(s.tiles.filter((t) => isAgentTile(s, t)).map((t) => t.id));
}

function isAgentTile(s: SpaceView, t: TileView): boolean {
  return t.parent !== null && s.tiles.some((x) => x.id === t.parent);
}

/**
 * Brings this client's state in line with the shown space's row and the window (`follow`: the
 * rule, arrivals, your new tiles, a focused tile gone), then shows it. Not before the box's saved
 * layouts are read: an empty state would overwrite them.
 */
function relayout(): void {
  const s = screen();
  if (!space || !spaceBox || !s || !loaded.has(spaceBox)) return apply();
  const r = rowOf(space);
  adopt(spaceBox, space, r);
  // Followed from, not taken as, `layout`: then `commit` saves it even when `follow` changes
  // nothing, and the old layout is gone from the saved file.
  const from = legacy ? migrate(legacy, r.columns) : layout;
  legacy = null;
  const agents = agentTiles(space);
  for (const id of reopened) agents.add(id);
  let next = follow(r, lastRow, from, s, { mine, agents }, Date.now());
  for (const t of r.tiles) {
    mine.delete(t.id);
    reopened.delete(t.id);
  }
  next = viewerFor(next, r, s);
  lastRow = r;
  commit(next);
}

/**
 * Migration (schema 3): a space with no shared columns gets this client's, once per space and
 * run (the first client to write them wins; the doc ignores the rest). Not into a newer doc.
 */
function adopt(box: string, s: SpaceView, r: Row): void {
  const key = refKey(box, s.id);
  if (s.sharedColumns || adopting.has(key) || states.get(box)?.newerDoc) return;
  adopting.add(key);
  void api.adoptColumns(box, s.id, r.columns).catch((e: Error) => {
    adopting.delete(key);
    report(e);
  });
}

/** Takes a new state: saves it if it changed, and shows it. */
function commit(next: ClientState, show = true): void {
  if (JSON.stringify(next) !== JSON.stringify(layout) && space && spaceBox && loaded.has(spaceBox)) {
    layout = next;
    const mine = saved.get(spaceBox) ?? {};
    mine[space.id] = next;
    saved.set(spaceBox, mine);
    layoutApi.save(spaceBox, space.id, next);
  }
  if (show) apply();
}

/** The spines on screen, by column id: kept across renders, so a click on one is never lost to a redraw. */
const spines = new Map<string, HTMLElement>();

/** The column inspector (`inspector.ts`): from a column's info button or a right-click on its spine; drawn again on every `apply`. */
const inspector = new Inspector({
  model: (column) => {
    const s = screen();
    return space && layout && s ? inspect(rowOf(space), layout, s, column, tileFacts(space)) : null;
  },
  // As a double-click on the column's edge: shown here at once, then written.
  reset: (column) => edges.reset(column),
  limitProblem: (column, value) => {
    const s = screen();
    return space && s ? limitProblem(rowOf(space), s, column, value) : "nothing shown";
  },
  // As a drag of the column's edge: shown here at once, then written.
  setLimit: (column, which, value) => edges.setLimit(column, which, value),
  // As for the settings: the keyboard comes to this page while you type, and goes back to the focused tile after.
  typing: () => keyboardToPage(),
  doneTyping: () => keyboardToFocusedTile(),
});

/** The handles on column edges and between stacked tiles (ticket 04): drags followed live here, written to the doc once. */
const edges = new Edges({
  main,
  space: () => (space && spaceBox && loaded.has(spaceBox) ? space.id : null),
  row: () => (space ? rowOf(space) : null),
  state: () => layout,
  screen,
  show: (next) => commit(next),
  refresh: () => relayout(),
  write: (spaceId, w) => {
    const box = spaceBox!;
    if (w.kind === "heights") return api.setHeights(box, spaceId, w.column, w.heights);
    return w.min === null && w.max === null ? api.clearWidthLimits(box, spaceId, w.column) : api.setWidthLimits(box, spaceId, w.column, { min: w.min, max: w.max });
  },
  report,
});

/**
 * Draws the shown space as the engine arranges it: each column (`renderColumn`) or spine
 * (`renderSpine`) in its place; tiles not placed are hidden. Moves the keyboard if the focus moved.
 */
function apply(): void {
  const s = screen();
  const r = space ? rowOf(space) : null;
  const g: Arrangement = s && r && layout ? arrange(r, layout, s) : { columns: [], overflow: false };
  const placed = new Set<string>();
  const shownSpines = new Set<string>();
  g.columns.forEach((at, i) => {
    const c = r!.columns[i]!;
    if (at.spine) {
      renderSpine(c, at);
      shownSpines.add(c.id);
    } else for (const id of renderColumn(c, at)) placed.add(id);
  });
  edges.render(g);
  for (const [id, sp] of spines) {
    if (shownSpines.has(id)) continue;
    sp.remove();
    spines.delete(id);
  }
  for (const tile of space?.tiles ?? []) {
    const t = termUi(keyOf(tile.id));
    if (t && placed.has(keyOf(tile.id))) activate(tile, t);
  }
  const focus = layout?.focus ?? null;
  const focusKey = focus ? keyOf(focus) : null;
  for (const [key, t] of tiles) {
    t.el.dataset.visible = String(placed.has(key));
    // Whether the tile is the shown space's (shown or on a spine), not a kept space's hidden one.
    t.el.dataset.shown = String(t.box === spaceBox && (space?.tiles.some((x) => keyOf(x.id) === key) ?? false));
    t.el.classList.toggle("focused", focusKey === key);
    const badged = t.box === spaceBox && !!layout?.badged.includes(splitRef(key).id);
    t.badge.hidden = !badged;
    if (!placed.has(key)) t.el.style.display = "none";
  }
  main.dataset.overflow = String(g.overflow);
  inspector.refresh();
  tileDialog.place();
  placeViewers();
  // Looking at a tile (it has the focus in a focused window) sees a turn that ended there.
  if (focusKey && document.hasFocus()) attention.look(focusKey);
  renderAttention();
  if (focus !== appliedFocus) {
    appliedFocus = focus;
    const t = focusKey ? tiles.get(focusKey) : undefined;
    if (t) giveKeyboard(t);
  }
}

/**
 * A shown column: its tiles where the engine put them, and the column controls in its top tile's
 * header only. Gives the keys of the tiles it placed.
 */
function renderColumn(c: Column, at: Arrangement["columns"][number]): string[] {
  const placed: string[] = [];
  at.tiles.forEach((p, j) => {
    const t = tiles.get(keyOf(p.id));
    if (!t) return;
    placed.push(keyOf(p.id));
    Object.assign(t.el.style, { display: "", left: `${at.x}px`, top: `${p.y}px`, width: `${at.width}px`, height: `${p.height}px` });
    t.el.dataset.column = c.id;
    columnControls(t, c, j === 0);
  });
  return placed;
}

/**
 * The column controls in a tile's header: shown on the column's top tile only. The fold control
 * folds the column, the grip drags it (`drag.ts`), the info button opens the inspector (`inspector.ts`).
 */
function columnControls(t: TileUi, c: Column, top: boolean): void {
  t.controls.hidden = !top;
  t.controls.dataset.column = c.id;
}

/**
 * A folded or auto-folded column: a spine in its place, its tiles' names written vertically in
 * stack order, with their badges and agent status dots. Folded: solid; auto-folded: dashed and
 * dimmed. A click on a name unfolds the column and focuses that tile; elsewhere on the spine, the
 * tile you used last in it. Hover shows the full names.
 */
function renderSpine(c: Column, at: Arrangement["columns"][number]): void {
  let sp = spines.get(c.id);
  if (!sp) {
    sp = el("div", { class: "spine", "data-testid": "spine", "data-column-id": c.id });
    // A drag moves the column, still folded; a click without one unfolds (below).
    sp.onpointerdown = (e) => drags.press(e, { kind: "column", column: c.id });
    sp.onclick = (e) => {
      const name = (e.target as HTMLElement).closest<HTMLElement>("[data-testid=spine-name]");
      const col = space ? columnOf(rowOf(space), name?.dataset.tileId ?? sp!.dataset.top ?? "") : null;
      if (!col || !layout) return;
      userUnfold(name?.dataset.tileId ?? lastUsedIn(layout, col));
    };
    sp.oncontextmenu = (e) => {
      e.preventDefault();
      inspector.open(c.id, e.clientX, e.clientY);
    };
    spines.set(c.id, sp);
    main.append(sp);
  }
  const auto = !!layout?.autoFolded.includes(c.id);
  sp.dataset.state = auto ? "auto-folded" : "folded";
  sp.dataset.top = c.tiles[0] ?? "";
  Object.assign(sp.style, { left: `${at.x}px`, width: `${at.width}px` });
  const views = c.tiles.flatMap((id) => space?.tiles.find((t) => t.id === id) ?? []);
  const names = views.map((tile) => {
    const badged = !!layout?.badged.includes(tile.id);
    const status = attention.of(keyOf(tile.id));
    return { tile, badged, status, text: `${tile.parent ? "↳ " : ""}${spineLabel(tile)}` };
  });
  sp.title = `${auto ? "Auto-folded for lack of room: comes back by itself" : "Folded: click a name to unfold"}\n${names.map((n) => n.text + (n.status ? ` · ${statusTitle(n.tile, n.status)}` : "")).join("\n")}`;
  const sig = JSON.stringify(names.map((n) => [n.tile.id, n.badged, n.status, n.text]));
  if (sp.dataset.sig === sig) return;
  sp.dataset.sig = sig;
  sp.replaceChildren(
    ...names.map((n) => {
      const name = el(
        "span",
        { class: `name${n.badged ? " badged" : ""}`, "data-testid": "spine-name", "data-tile-id": n.tile.id, "data-badged": String(n.badged), "data-status": n.status ?? "" },
        el("span", { class: "sdot", "data-status": n.status ?? "" }),
        n.badged ? el("span", { class: "flag", "data-testid": "spine-badge" }, "⚑ ") : "",
        n.text,
      );
      if (n.tile.parent) name.dataset.parent = n.tile.parent;
      return name;
    }),
  );
}

/**
 * Dragging a tile by its title or a column by its grip or spine (`drag.ts`). A drop is one doc
 * write; the doc's change comes back as any other does, and the rule runs on it (`relayout`).
 */
const drags = new Drags({
  main,
  layoutNow() {
    const s = screen();
    if (!space || !layout || !s) return null;
    const row = rowOf(space);
    return { row, arrangement: arrange(row, layout, s), size: { width: s.width, height: s.height } };
  },
  // Escape cancels the drag: the keyboard comes to this page from a viewer's view (taken down for its snapshot).
  started: () => keyboardToPage(),
  ended: () => keyboardToFocusedTile(),
  dropTile: (tile, drop) => userMoveTile(tile, drop),
  dropColumn: (column, index) => userMoveColumn(column, index),
});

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
 * Brings the keyboard to this page from a viewer's view, if one has it: for something over the
 * tiles (the help, the + tile dialog, the settings, the inspector's fields, a drag's Escape).
 */
function keyboardToPage(): void {
  if (!viewerKeyboard) return;
  viewerKeyboard = false;
  viewerApi.focus(null);
}

/** Gives the keyboard back to the focused tile, once what took it to this page is done. */
function keyboardToFocusedTile(): void {
  const t = layout?.focus ? tiles.get(keyOf(layout.focus)) : undefined;
  if (t) giveKeyboard(t);
}

/**
 * Keeps each viewer tile's view over its body: shown only while the tile is visible in the shown
 * space (not on a spine) and no popup is over it. A popup over it (`popup` in popups.ts) swaps the
 * view for a dimmed snapshot of it, taken first, and the view comes back when the popup closes.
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

// --- Your actions: the only things that count as use ---------------------------------------------

/** Runs an engine action on the shown space's row, this client's state and the window, and takes its result. */
function act(f: (r: Row, l: ClientState, s: Screen) => ClientState, show = true): void {
  const s = screen();
  if (!space || !layout || !s) return;
  commit(f(rowOf(space), layout, s), show);
}

/** A click on a name on a spine (or `Ctrl+B u`): unfolds the column and focuses that tile; if the row no longer fits, the farthest from it auto-folds. */
function userUnfold(id: string): void {
  appliedFocus = null; // the click took the keyboard to the spine: give it to the focused tile
  act((r, l, s) => focus(r, l, s, id, Date.now()));
}

/** You fold a tile's column (its fold control, or Ctrl+B f): focus goes to the nearest shown column, right first. */
function userFold(id: string): void {
  act((r, l, s) => {
    const c = columnOf(r, id);
    return c ? fold(r, l, s, c.id) : l;
  });
}

/**
 * You drop a dragged tile. A new column it makes is laid out here by the rule, as yours (not as an
 * arrival from another client): unfolded, and if the row no longer fits, the farthest auto-folds.
 * The focused tile stays focused.
 */
function userMoveTile(tile: string, drop: TileDrop): void {
  if (!space || !spaceBox || !layout) return;
  if (drop.kind === "column") {
    const id = columnIdFor(rowOf(space).columns, tile);
    if (!layout.seen.includes(id)) commit({ ...layout, seen: [...layout.seen, id] }, false);
  }
  void api.moveTile(spaceBox, tile, drop, cell()).catch(report);
}

/** You drop a dragged column (by its grip or spine) in the gap `index`: a spine stays a spine. */
function userMoveColumn(column: string, index: number): void {
  if (!space || !spaceBox) return;
  void api.moveColumn(spaceBox, space.id, column, index).catch(report);
}

/** A click on a tile's title (a press without a drag): focuses the tile and gives it the keyboard. */
function userFocusTitle(id: string): void {
  if (layout?.focus === id) {
    userTouch(id);
    const t = tiles.get(keyOf(id));
    if (t) giveKeyboard(t);
    return;
  }
  appliedFocus = null; // the press left the keyboard where it was: give it to the newly focused tile
  act((r, l, s) => focus(r, l, s, id, Date.now()));
}

function userFocus(id: string): void {
  if (layout?.focus === id) return userTouch(id);
  appliedFocus = id; // the click or focus already put the keyboard there
  act((r, l, s) => focus(r, l, s, id, Date.now()));
}

const lastTouch = new Map<string, number>();
/** Typing, clicks, scrolling: noted at most once a second per tile, which is all "used last" needs. */
function userTouch(id: string): void {
  const now = Date.now();
  if (now - (lastTouch.get(id) ?? 0) < 1000) return;
  lastTouch.set(id, now);
  act((_r, l) => touch(l, id, now), false);
}

/** The column the focused tile is in, if any. */
function focusedColumn(): string | undefined {
  return space && layout?.focus ? (columnOf(rowOf(space), layout.focus)?.id ?? undefined) : undefined;
}

/**
 * A new tile of yours (from the + tile dialog, or a key): a new column right of the focused one,
 * focused, in the shared row too. An agent tile is the entry `agent`, else the space's own; a shell
 * space has none, so there it opens the dialog. A space's own entry the box no longer lists can't start.
 */
function newTile(type: "agent" | "shell" | "viewer", agent?: string): void {
  if (!space || !spaceBox) return hint("No space yet: create one first");
  if (type === "agent" && !agent && !spaceEntry(space)) return openTileDialog();
  if (type === "agent" && !agent && isUnknownAgent(space, choicesOf(states, spaceBox))) return hint(`unknown agent ${space.agent}: pick another (Ctrl+B A)`);
  const id = crypto.randomUUID().slice(0, 8);
  mine.add(id);
  const after = focusedColumn();
  const opts = after ? { id, afterColumn: after } : { id };
  const [box, sp] = [spaceBox, space.id];
  void (type === "agent" ? api.addAgent(box, sp, agent ? { ...opts, agent } : opts) : type === "viewer" ? api.addViewer(box, sp, opts) : api.addShell(box, sp, opts)).catch((e: Error) => {
    mine.delete(id);
    report(e);
  });
}

/**
 * A Ctrl/Cmd+clicked link in a terminal tile (ticket 45). An artifact of the terminal's box, or a
 * server on the box's own localhost (a box server, ticket 49), opens as a selected tab in a viewer
 * of its space (`viewerForLink`), unfolded and focused, or in a new viewer tile next to the
 * terminal when the space has none. Any other link (`classifyLink`) goes to the everyday browser,
 * through the main process.
 */
function openTerminalLink(box: string, tileId: string, url: string): void {
  const l = links.get(box);
  const link = classifyLink(url, l ? [l.gatewayPort, l.boxGatewayPort] : []);
  const s = screen();
  if (link.kind === "outside" || box !== spaceBox || !space || !layout || !s || !space.tiles.some((t) => t.id === tileId)) return window.shoji.link.open(url);
  const open = (key: string) =>
    link.kind === "artifact" ? viewerApi.open(key, link.path) : viewerApi.server(key, { port: link.port, path: link.path, label: box.slice(0, LABEL_MAX), url: url.slice(0, URL_MAX) });
  const choice = viewerForLink(rowOf(space), layout, s, tileId, Date.now());
  if (choice.kind === "use") {
    appliedFocus = null; // the click left the keyboard in the terminal: give it to the viewer
    commit(choice.state);
    open(keyOf(choice.viewer));
    return;
  }
  // As + tile → viewer adds one (`newTile`), focused when it comes, but right of the terminal.
  const id = crypto.randomUUID().slice(0, 8);
  mine.add(id);
  const key = refKey(box, id);
  open(key); // ahead of the tile: its view's first load carries the fragment
  void api.addViewer(box, space.id, choice.afterColumn ? { id, afterColumn: choice.afterColumn } : { id }).catch((e: Error) => {
    mine.delete(id);
    viewerApi.drop(key);
    report(e);
  });
}

// --- Sidebar (`sidebar.ts`): what it asks of the window --------------------------------------------

/** You add one of a box's unplaced terminals to the shown space (on that box): like a tile you made, a new column right of the focused one, focused. */
function placeTerminal(box: string, terminal: string): void {
  if (!space || spaceBox !== box) return hint(`Show a space on ${box} first`);
  const id = crypto.randomUUID().slice(0, 8);
  mine.add(id);
  void api.place(box, terminal, space.id, { id, after: layout?.focus ?? undefined }).catch((e: Error) => {
    mine.delete(id);
    report(e);
  });
}

/** Shows a space (by key), as Ctrl+B n/p/1–9 do; the keyboard goes back to its focused tile. */
function selectSpace(key: string): void {
  chosenSpace = key;
  appliedFocus = null;
  render();
}

/**
 * A tile's header: the column controls first (shown on its column's top tile only: the grip, the
 * fold control and the info button), then its badge, title, agent
 * status, `extra`, status, pin toggle and close. The title drags the tile; a click on it focuses.
 */
function tileHeader(box: string, tile: TileView, extra: HTMLElement[]) {
  const key = refKey(box, tile.id);
  const label = el("span", { class: "title", "data-testid": "tile-title", title: "Drag to move this tile" });
  // A press on the title is a drag or, without one, a click that focuses the tile.
  label.onpointerdown = (e) => {
    if (box !== spaceBox) return;
    e.stopPropagation();
    drags.press(e, { kind: "tile", tile: tile.id });
  };
  label.onclick = () => {
    if (box === spaceBox) userFocusTitle(tile.id);
  };
  const status = el("span", { class: "status", "data-testid": "status" });
  const agent = el("span", { class: "agent-status", "data-testid": "agent-status", "data-status": "" });
  const badge = el("span", { class: "badge", "data-testid": "tile-badge", title: "An agent wants you here" }, "⚑");
  badge.hidden = true;
  const button = (cls: string, title: string, text: string, onclick: () => void) => {
    const b = el("button", { class: cls, "data-testid": cls, title }, text);
    // Not a click on the tile: folding or closing another column leaves the focus where it is.
    b.onpointerdown = (e) => e.stopPropagation();
    b.onclick = () => {
      if (box === spaceBox) onclick();
    };
    return b;
  };
  const grip = el("span", { class: "grip", "data-testid": "grip", title: "Drag to move this column" }, "⋮⋮");
  const controls = el("span", { class: "column-controls", "data-testid": "column-controls" }, grip, button("fold", "Fold this column (Ctrl+B f)", "›‹", () => userFold(tile.id)));
  grip.onpointerdown = (e) => {
    e.stopPropagation();
    if (box === spaceBox && controls.dataset.column) drags.press(e, { kind: "column", column: controls.dataset.column });
  };
  controls.hidden = true;
  controls.append(inspector.button(() => box === spaceBox));
  const pin =button("pin", "Pinned: its column auto-folds last (Ctrl+B t)", "pin", () => {
    const now = space?.tiles.find((t) => t.id === tile.id);
    if (now) void api.setPinned(box, tile.id, !now.pinned).catch(report);
  });
  const close = button("close", "Close", "×", () => void closeTile(key));
  const header = el("header", {}, controls, badge, label, agent, ...extra, status, pin, close);
  return { key, header, label, status, agent, controls, badge, pin };
}

function mount(box: string, tile: TileView): TermUi {
  const usage = el("span", { class: "usage-badge", "data-testid": "usage-badge" });
  usage.hidden = true;
  const attaching = el("span", { class: "attach-status", "data-testid": "attach-status", "aria-live": "polite" });
  attaching.hidden = true;
  const { key, header, label, status, agent, controls, badge, pin } = tileHeader(box, tile, [usage, attaching]);
  const termEl = el("div", { class: "term" });
  const strip = new FinishedStripUi((what) => {
    if (box !== spaceBox) return;
    if (what === "close") void closeTile(key);
    else if (what === "focus") userFocusTitle(tile.id);
    else startAgain(key, what);
  });
  const overlay = el("div", { class: "reconnecting", "data-testid": "reconnecting", "aria-live": "polite" }, el("span", {}, "Reconnecting…"));
  // A box that's down: its tiles can't attach until it's back.
  overlay.classList.toggle("shown", links.get(box)?.link === "reconnecting");
  termEl.append(overlay);
  const root = el("section", { class: "tile", "data-testid": "tile", "data-tile-id": tile.id, "data-box": box, "data-type": tile.type }, header, termEl, strip.root);
  root.style.display = "none"; // until the layout places it
  main.append(root);

  // In the terminal font set (ticket 21): nothing is mounted before the settings are read.
  const term = new Terminal({ scrollback: SCROLLBACK, ...(font ?? termFont(defaultSettings())), allowProposedApi: true });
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
  // Pastes and file drops hand files over as attachments (attach.ts); Ctrl+V is its key.
  const pasteKey = takeAttachments({ root, term, key, line: attaching, tile: tileApi, clipboard: window.shoji.clipboard });
  // Shift+Enter: xterm sends a plain \r, the same as Enter, so agents submit. ESC CR is what
  // Claude Code and pi read as a new line (what their terminal setup binds Shift+Enter to).
  term.attachCustomKeyEventHandler((e) => {
    if (!pasteKey(e)) return false;
    if (e.key !== "Enter" || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return true;
    if (e.type === "keydown") {
      e.preventDefault(); // no keypress after it, which xterm would send as \r
      tileApi.input(key, "\x1b\r");
    }
    return false;
  });
  term.onResize(({ cols, rows }) => tileApi.resize(key, { cols, rows }));
  takeCopies(term, () => label.textContent || tile.type, window.shoji.clipboard);
  takeSelections(term, () => label.textContent || tile.type, window.shoji.clipboard);
  // Ctrl/Cmd+click on a link: an artifact opens in a viewer, anything else in the everyday browser.
  takeLinks(term, (url) => openTerminalLink(box, tile.id, url));
  new ResizeObserver(() => fit.fit()).observe(termEl);
  // Your own input is use; terminal output never reaches these handlers.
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

  const t: TermUi = { kind: "terminal", box, key, el: root, label, status, agent, controls, badge, pin, usage, overlay, term, fit, search, address: tile.address, attached: false, ended: false, strip };
  tiles.set(key, t);
  window.shojiTerms[tile.id] = term;
  return t;
}

/** A viewer tile: a header like a terminal's, and a body its view (made by the main process) covers. */
function mountViewer(box: string, tile: TileView): ViewerUi {
  const { key, header, label, status, agent, controls, badge, pin } = tileHeader(box, tile, []);
  const body = el("div", { class: "viewer-body", "data-testid": "viewer-body" });
  const root = el("section", { class: "tile viewer", "data-testid": "tile", "data-tile-id": tile.id, "data-box": box, "data-type": tile.type }, header, body);
  root.style.display = "none"; // until the layout places it
  main.append(root);
  root.addEventListener("pointerdown", () => {
    if (box === spaceBox) userFocus(tile.id);
  });
  // The body is resized by the layout, and moved with the main area: the view follows it.
  new ResizeObserver(() => placeViewers()).observe(body);
  const t: ViewerUi = { kind: "viewer", box, key, el: root, label, status, agent, controls, badge, pin, body, placed: "null", cover: null };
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
  if (id && layout?.focus !== id) userFocus(id);
  // A click in a page beside the + tile dialog is a press outside it, which this page doesn't hear.
  tileDialog.close();
});
viewerApi.onUsed((key) => {
  const id = shownId(key);
  if (id) userTouch(id);
});

function update(box: string, tile: TileView, t: TileUi): void {
  const state = states.get(box);
  t.pin.textContent = tile.pinned ? "pinned" : "pin";
  t.pin.classList.toggle("on", tile.pinned);
  const parent = tile.parent ? state?.spaces.flatMap((s) => s.tiles).find((x) => x.id === tile.parent) : undefined;
  if (t.kind === "viewer") {
    const project = state?.spaces.find((s) => s.tiles.some((x) => x.id === tile.id))?.project;
    t.label.textContent = "viewer" + (project ? ` · ${project}` : "") + (tile.pinned ? " · pinned" : "");
    t.el.dataset.state = "live";
    return;
  }
  if (tile.address !== t.address) takeTerminal(tile, t);
  t.label.textContent = tileLabel(tile, parent?.terminal);
  t.status.textContent = statusText(tile.status);
  t.status.classList.toggle("finished", tile.status.state !== "live");
  t.el.dataset.state = tile.status.state;
  renderTileStatus(tile, t);
  renderUsage(t.usage, accountOfTile(state, tile));
  // Before the terminal is attached or read: the strip takes rows from it.
  t.strip.render(finishedStrip(tile, finishedBox(box)));
  if (t.el.style.display !== "none") activate(tile, t);
}

/** The tile was started again, here or by another client: its old terminal is let go, and its xterm starts empty on the new one. */
function takeTerminal(tile: TileView, t: TermUi): void {
  if (t.attached) void tileApi.detach(t.key);
  t.address = tile.address;
  t.attached = false;
  t.ended = false;
  t.strip.starting = false;
  t.strip.error = null;
  // A full reset, written: it comes after whatever xterm still has to write of the old screen.
  t.term.write("\x1bc");
}

/** What the finished strip needs to know of a tile's box. */
function finishedBox(box: string): FinishedBox {
  return { down: links.get(box)?.link === "reconnecting", choices: choicesOf(states, box) };
}

/**
 * You start a finished tile again (its strip's button, or its key). The tile's next state brings the
 * new terminal (`takeTerminal`); if it can't start, the old screen stays and the strip says why.
 */
function startAgain(key: string, how: StartAgain): void {
  const t = termUi(key);
  const id = shownId(key);
  const tile = id ? space!.tiles.find((x) => x.id === id) : undefined;
  if (!t || !tile?.terminal || t.strip.starting) return;
  userFocusTitle(tile.id);
  const { address } = t;
  const done = (error: string | null) => {
    if (t.address !== address) return;
    t.strip.starting = false;
    t.strip.error = error;
    render();
  };
  t.strip.starting = true;
  t.strip.error = null;
  render();
  tileApi.restart(key, tile.terminal, { cols: t.term.cols, rows: t.term.rows }, how === "resume").then((r) => done(r.error), (e: Error) => done(e.message));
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
    const { address } = t;
    // A tile is attached only while its xterm is empty (just mounted, or started again): hc paints its history first.
    tileApi.attach(t.key, { cols: t.term.cols, rows: t.term.rows }, { history: SCROLLBACK }).then(
      (attached) => {
        if (t.address !== address) return; // started again meanwhile
        if (!attached) {
          // Finished or gone between the state and the attach: the next state shows it, or the one that came meanwhile.
          t.attached = false;
          const now = states.get(t.box)?.spaces.flatMap((s) => s.tiles).find((x) => refKey(t.box, x.id) === t.key);
          if (now && now.status.state !== "live" && t.el.style.display !== "none") update(t.box, now, t);
        } else if (links.get(t.box)?.link !== "reconnecting") t.overlay.classList.remove("shown");
      },
      () => {
        if (t.address === address) t.attached = false;
      },
    );
  } else if (tile.status.state === "finished" && !t.attached && !t.ended) {
    t.fit.fit();
    t.ended = true;
    const { address } = t;
    void tileApi.read(t.key).then(
      // Null: gone from its box (its hc was ended); only the strip is left to show.
      (text) => {
        if (text && t.address === address) t.term.write(text.replace(/\n/g, "\r\n"));
      },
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
    const k: KeyPress = { key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, composing: e.isComposing, repeat: e.repeat };
    // The + tile dialog, while open, takes every key: none reaches a terminal or the key map.
    if (tileDialog.open) {
      if (k.composing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      return tileDialog.press(k);
    }
    // Ctrl+, (Cmd+, on macOS) opens the settings, or closes them; not while the prefix waits for its key.
    if (!keys.armed && isSettingsKey(k, MAC)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return settingsDialog.toggle();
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
/** A short message at the bottom: the prefix waiting, or what a key did not do. */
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

/** Runs a key command. Each counts as your use of the tile it acts on. */
function runCommand(c: Command): void {
  const id = layout?.focus ?? null;
  const t = termUi(id ? keyOf(id) : null);
  switch (c.type) {
    case "focus":
      // Onto a spine unfolds it; between shown columns nothing else changes.
      return act((r, l, s) => moveFocus(r, l, s, c.dir, Date.now()));
    case "new":
      return newTile(c.tile);
    case "pick-tile":
      return openTileDialog();
    case "fold":
      if (id) userFold(id);
      return;
    case "unfold":
      if (!layout?.folded.length) return hint("Nothing is folded by you");
      return act((r, l, s) => unfoldLast(r, l, s, Date.now()));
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
    case "restart": {
      const does = restartKey(c.key, space?.tiles.find((x) => x.id === id) ?? null, finishedBox(spaceBox ?? ""));
      if ("hint" in does) return hint(does.hint);
      return startAgain(keyOf(id!), does.start);
    }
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
      return toggleHelp();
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

/** `Ctrl+B ?`, or the ? in the sidebar footer. */
function toggleHelp(): void {
  if (help.hidden) openHelp();
  else closeHelp();
}

function openHelp(): void {
  const rows = BINDINGS.map((b) => el("tr", {}, el("td", { class: "keys" }, b.keys.length > 2 ? `${b.keys[0]}–${b.keys[b.keys.length - 1]}` : b.keys.join("  ")), el("td", {}, b.help)));
  help.replaceChildren(el("h2", {}, "Ctrl+B, then:"), el("table", {}, ...rows), el("p", {}, "Any other key does nothing and never reaches the terminal. Esc closes this."));
  help.hidden = false;
  // The help is shown over the tiles: viewer views (over this page) step aside, and the keyboard comes here for Esc.
  popup(help, true);
  keyboardToPage();
}

function closeHelp(): void {
  help.hidden = true;
  popup(help, false);
  keyboardToFocusedTile();
}

// --- The + tile dialog (the footer's "+ tile", Ctrl+B A; `a` in a shell space): what the new tile is --

const tileDialog = new TileDialog(document.getElementById("tile-dialog")!, {
  main,
  opener: document.querySelector<HTMLElement>("[data-testid=add-tile]")!,
  line() {
    const s = screen();
    return space && layout && s ? newColumnLine(arrange(rowOf(space), layout, s), s, focusedColumn()) : null;
  },
  chosen: (row) => (row.tile === "agent" ? newTile("agent", row.choice.name) : newTile(row.tile)),
  closed: () => keyboardToFocusedTile(),
});

/** Opens the dialog over the tiles for the shown space; the keyboard comes to this page, as for the help. */
function openTileDialog(): void {
  if (!space || !spaceBox) return hint("No space yet: create one first");
  if (!help.hidden) closeHelp();
  settingsDialog.close();
  tileDialog.show({ box: spaceBox, choices: choicesOf(states, spaceBox), own: spaceEntry(space) });
  // The box's claude accounts are checked again unless checked in the last minute; the rows follow.
  api.tileDialogOpened(spaceBox);
  keyboardToPage();
}

// --- The settings dialog (the sidebar's gear; Ctrl+, or Cmd+, on macOS): this client's floors -----

const MAC = navigator.userAgent.includes("Mac");

const settingsDialog = new SettingsDialog(settingsApi, document.querySelector<HTMLElement>("[data-testid=settings-open]")!, {
  // As for the help: the keyboard comes to this page, and goes back to the focused tile after.
  opened() {
    if (!help.hidden) closeHelp();
    keyboardToPage();
  },
  closed: () => keyboardToFocusedTile(),
  report,
  setUpAgain: () => setupScreen.show(true),
});

// --- Setting up this machine (ticket 36) and ssh boxes without shoji -----------------------------

/** After a first-run setup on a client with no boxes: the box whose new space form opens once listed. */
let formAfterSetup: string | null = null;
const setupScreen = new SetupScreen(window.shoji.setup, document.getElementById("sidebar")!, {
  opened() {
    if (!help.hidden) closeHelp();
    settingsDialog.close();
    keyboardToPage();
  },
  closed: () => keyboardToFocusedTile(),
  openForm(box) {
    formAfterSetup = box;
    render();
  },
  // A box that isn't set up has its own Set up…, so the sidebar's top needn't say it too.
  boxSaysIt: () => boxList.notSetUp.length > 0,
  report,
});
void setupScreen.start();
const boxCliNotices = new BoxCliNotices(boxApi, (text) => window.shoji.clipboard.write(text), (box) => sidebar.slot(box));
// The update notice (ticket 37), above the sidebar footer's line.
new UpdateNoticeUi(document.getElementById("update")!, window.shoji.update, window.shoji.clipboard);

/** Closes (by tile key) at once, or first asks in the tile while a program other than the shell runs in it. */
async function closeTile(id: string): Promise<void> {
  const t = tiles.get(id);
  if (!t || t.el.querySelector(".confirm")) return;
  // What you are closing: not what another client starts in the tile while this asks.
  const address = t.kind === "terminal" ? t.address : null;
  try {
    const check = await tileApi.closeCheck(id);
    // A closing tile neither reattaches nor reads its screen when its terminal ends.
    const close = async () => {
      if (t.kind === "terminal") {
        if (t.address !== address) return;
        t.ended = true;
      }
      await tileApi.close(id, address && splitRef(address).id, cell());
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

// --- Agent status: on each tile, on spines, and per space and box in the sidebar --------------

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

/**
 * A tile an agent started in the space is badged in its layout here, or is new since you last
 * looked at the space, in a column new since then too (one only moved by another client is not). (A space shows the most urgent status of its tiles: every tile
 * whose program reports counts, a shell tile too, since hc clears a shell's status when its prompt
 * is back.)
 */
function spaceBadged(box: string, s: SpaceView): boolean {
  const isShown = refKey(box, s.id) === shownSpace;
  const l = isShown ? layout : saved.get(box)?.[s.id];
  if (!isShown && shows.has(refKey(box, s.id))) return true;
  if (!l) return false;
  if (s.tiles.some((t) => l.badged.includes(t.id))) return true;
  if (isShown || isLegacy(l) || !l.seen.length) return false;
  const agents = agentTiles(s);
  return s.columns.some((c) => !l.seen.includes(c.id) && c.tiles.some((t) => agents.has(t) && !l.seenTiles.includes(t)));
}

function statusTitle(tile: TileView, shown: Shown): string {
  const said = tile.agentStatus;
  const what = shown === "done" ? "done: finished while you weren't looking" : shown;
  return [what, said?.kind, said?.message].filter(Boolean).join(" · ");
}

/** What went wrong, in the sidebar above its footer, until you dismiss it, show another space, or something else does. */
function report(e: Error): void {
  errorLine.querySelector("span")!.textContent = e.message;
  errorLine.hidden = false;
}
