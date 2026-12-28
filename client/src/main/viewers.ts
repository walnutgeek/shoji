// Viewer tiles in the window: one `WebContentsView` per viewer tile, each with its own in-memory
// session partition, loading the gateway's viewer page for the space's project. The renderer lays
// tiles out and tells this where each viewer tile's body is (or that it is hidden: folded, another
// space, the help shown over it); this keeps the view on that rect.
//
// Key presses in a view go to its page, not to the renderer, so each goes through Shoji's key map
// here first (`before-input-event`): the Ctrl+B prefix and the key after it never reach the
// page, and their outcome is sent to the renderer, which runs the command as for any tile.
//
// A terminal's artifact link (ticket 45) or box server link (ticket 49) opens in a viewer through
// its page's fragment, `#open=<path>` or `#server=<port>&…`, which the page reads on load and on
// every change: setting only the fragment doesn't reload it. The page's URL as `place` compares it
// never has one.
//
// Back, forward and refresh in a box server tab (#53, ADR 0006): the tab is a cross-origin frame
// in the page, and `history.back()` in it would walk the page's whole session history, so this
// keeps each box server tab's own pages (`BackForward`, by port), from its frame's navigations
// (`did-frame-navigate`, `did-navigate-in-page`), for as long as the view lives: a reload of the
// page keeps them. The page's preload (`src/preload/viewer.ts`, main frame only) says which tab is
// selected and asks to go back, forward or refresh; only calls from the page's own frame are taken.
// Back and forward run `location.replace` in the tab's frame; refresh reloads the frame. The
// browser keys for them (`boxServerNavKey`) are caught here only while a box server tab is
// selected and the prefix isn't armed; otherwise they reach the page.
import { join } from "node:path";
import { BrowserWindow, WebContentsView, webFrameMain, type WebContents, type WebFrameMain } from "electron";
import { boxServerNavKey, cancel, idle, press, type KeyState, type Outcome } from "../keys/keymap";
import { BackForward, leavesBoxServer, serverHost, serverPortOf } from "../viewer/back-forward";
import { keyPressOf, onGateway, partitionOf, viewBounds, type Rect } from "../viewer/view";
import { NAV_ACTIONS, NAV_CHANNELS, type NavAction, type ViewerNavState } from "../shared/viewer-nav";
import { withFragment } from "../links/artifact";
import { denyWindows, openLink } from "./links";

/** What the renderer is told about its viewer tiles. */
export interface ViewerEvents {
  /** A key press the key map took (the prefix, a command, ...): the renderer shows and runs it. */
  key(tileId: string, outcome: Outcome): void;
  /** You clicked in the view, which took the keyboard: it is now the focused tile. */
  focused(tileId: string): void;
  /** You typed or clicked in the view: a use of the tile (rule 4). */
  used(tileId: string): void;
}

interface Viewer {
  view: WebContentsView;
  /** The page, without a fragment. */
  url: string;
  port: number;
  retry: ReturnType<typeof setTimeout> | null;
  /** A fragment to open (`open=…`, `server=…`), until the page has taken it: a load tried again still carries it. */
  open: string | null;
  /** Each box server tab's back and forward, by port: kept across reloads of the page, not app restarts. */
  lists: Map<number, BackForward>;
  /** The page's selected tab, as its preload says: a box server's port, or null. */
  selected: number | null;
}

/** A page that couldn't load (the gateway not up yet, the line down) is tried again this often. */
const RETRY_MS = 1000;
/** How long a view that took focus unasked waits for the click that would explain it. */
const GIVE_BACK_MS = 150;
/**
 * How long a snapshot waits for its capture before going on without one: a backstop for a capture
 * that never comes, well past a slow one (CI's macOS can take over 500 ms).
 */
const SNAPSHOT_WAIT_MS = 3000;

export class Viewers {
  private views = new Map<string, Viewer>();
  /** Fragments to open in views not made yet (a viewer tile just added for a link): their first load carries the fragment. */
  private early = new Map<string, string>();
  /** One keyboard: the prefix armed in one view carries to the next key in any. */
  private keys: KeyState = idle();
  /**
   * Where the keyboard should be: a viewer tile's view, or (null) the renderer. Only your click in
   * a view, or the renderer asking, moves it there: a view that takes focus by itself (a page
   * loading) gives it back, so it never takes the keyboard from the tile you were typing in.
   */
  private keyboard: string | null = null;
  /**
   * A view that took focus unasked gives it back after this, unless a click in it follows: on
   * macOS the clicked view becomes first responder (and focused) before its mouseDown is seen.
   */
  private giveBack: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly win: BrowserWindow,
    private readonly events: ViewerEvents,
  ) {
    // The renderer reloading: its viewer tiles are placed again once it is back.
    win.webContents.on("did-start-loading", () => {
      for (const v of this.views.values()) v.view.setVisible(false);
    });
    win.on("closed", () => this.close());
    win.webContents.on("focus", () => (this.keyboard = null));
  }

  /** Shows the tile's view at `rect` (renderer CSS px), loading `url`; a null rect hides it. */
  place(tileId: string, rect: Rect | null, target: { url: string; port: number } | null): void {
    if (this.closed) return;
    let v = this.views.get(tileId);
    if (!rect || !target) {
      v?.view.setVisible(false);
      return;
    }
    if (!v) v = this.make(tileId, target);
    else if (v.url !== target.url) {
      if (v.port !== target.port) v.lists.clear(); // their hosts were on the old gateway port
      v.url = target.url;
      v.port = target.port;
      this.load(v);
    }
    const zoom = this.win.webContents.getZoomFactor();
    // The page sees the same CSS px as the renderer, so the viewer's 640 px minimum holds at any zoom.
    if (v.view.webContents.getZoomFactor() !== zoom) v.view.webContents.setZoomFactor(zoom);
    v.view.setBounds(viewBounds(rect, zoom));
    v.view.setVisible(true);
  }

  /**
   * Sets the tile's page's fragment to `fragment` (without its `#`: `open=<path>`, `server=…`),
   * which opens that as a selected tab; a view not made yet opens it on its first load. The caller
   * has checked what goes in it.
   */
  open(tileId: string, fragment: string): void {
    if (this.closed) return;
    const v = this.views.get(tileId);
    if (!v) return void this.early.set(tileId, fragment);
    v.open = fragment;
    // The same page with only a new fragment: Chromium navigates within the page, no reload.
    this.load(v);
  }

  /** Gives the keyboard to the tile's view, or (null) back to the renderer. */
  focus(tileId: string | null): void {
    if (this.closed) return;
    const v = tileId ? this.views.get(tileId) : undefined;
    this.keyboard = v ? tileId : null;
    this.cancelGiveBack();
    if (v) v.view.webContents.focus();
    else this.win.webContents.focus();
  }

  /** A PNG data URL of the tile's view as shown now; null without a shown view, or if the capture fails or is empty. */
  async snapshot(tileId: string): Promise<string | null> {
    const v = this.views.get(tileId);
    if (this.closed || !v || !v.view.getVisible() || v.view.webContents.isDestroyed()) return null;
    try {
      // A view Chromium isn't painting (off the screen, a window without a compositor) may never
      // be captured: the drag or popup waiting on it goes on without a picture.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), SNAPSHOT_WAIT_MS)));
      const image = await Promise.race([v.view.webContents.capturePage(), late]).finally(() => clearTimeout(timer));
      return !image || image.isEmpty() ? null : image.toDataURL();
    } catch {
      return null;
    }
  }

  /** Ends the tile's view (the tile was closed, or the renderer let it go). */
  drop(tileId: string): void {
    this.early.delete(tileId);
    const v = this.views.get(tileId);
    if (!v) return;
    this.views.delete(tileId);
    if (v.retry) clearTimeout(v.retry);
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(v.view);
    if (!v.view.webContents.isDestroyed()) v.view.webContents.close();
  }

  /** Ends the views of tiles no longer in any space. */
  keep(tileIds: ReadonlySet<string>): void {
    for (const id of [...this.views.keys()]) if (!tileIds.has(id)) this.drop(id);
  }

  /** For the e2e tests: each view, by tile id. */
  info(): Record<string, { url: string; visible: boolean; bounds: Rect; partition: string; zoom: number; focused: boolean; keyboard: boolean }> {
    return Object.fromEntries(
      [...this.views].map(([id, v]) => [
        id,
        { url: v.view.webContents.getURL(), visible: v.view.getVisible(), bounds: v.view.getBounds(), partition: partitionOf(id), zoom: v.view.webContents.getZoomFactor(), focused: v.view.webContents.isFocused(), keyboard: this.keyboard === id },
      ]),
    );
  }

  /** Every view's tile, for the e2e tests. */
  tiles(): string[] {
    return [...this.views.keys()];
  }

  /** The view's page, for the e2e tests. */
  contents(tileId: string): WebContents | undefined {
    return this.views.get(tileId)?.view.webContents;
  }

  close(): void {
    this.closed = true;
    this.cancelGiveBack();
    for (const id of [...this.views.keys()]) this.drop(id);
  }

  private make(tileId: string, target: { url: string; port: number }): Viewer {
    const view = new WebContentsView({
      // The preload runs in the page's main frame only: never in an artifact's or a box server's.
      webPreferences: { partition: partitionOf(tileId), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, preload: join(import.meta.dirname, "../preload/viewer.cjs") },
    });
    view.setBackgroundColor("#1e1e1e");
    view.setVisible(false);
    const v: Viewer = { view, url: target.url, port: target.port, retry: null, open: this.early.get(tileId) ?? null, lists: new Map(), selected: null };
    this.early.delete(tileId);
    const wc = view.webContents;
    // The page has its fragment: it opens the artifact itself (and clears the fragment).
    wc.on("did-finish-load", () => (v.open = null));
    wc.on("did-navigate-in-page", (_e, url, isMainFrame, processId, routingId) => {
      if (isMainFrame) v.open = null;
      else this.visited(v, url, processId, routingId);
    });
    wc.on("did-frame-navigate", (_e, url, _code, _status, isMainFrame, processId, routingId) => {
      // A new page: no tab is selected until it says so.
      if (isMainFrame) v.selected = null;
      else this.visited(v, url, processId, routingId);
    });
    // The page's preload, and only from the page's own frame.
    const fromPage = (e: { senderFrame: WebFrameMain | null }) => !wc.isDestroyed() && e.senderFrame?.frameTreeNodeId === wc.mainFrame.frameTreeNodeId;
    wc.ipc.on(NAV_CHANNELS.select, (e, port: unknown) => {
      if (!fromPage(e)) return;
      v.selected = typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
      if (v.selected !== null) this.tell(v, v.selected);
    });
    wc.ipc.on(NAV_CHANNELS.go, (e, to: unknown) => {
      if (fromPage(e) && NAV_ACTIONS.includes(to as NavAction)) this.go(v, to as NavAction);
    });
    // The page stays on the gateway; links elsewhere open in the everyday browser, never in here.
    wc.on("will-navigate", (e, url) => {
      if (onGateway(url, v.port)) return;
      e.preventDefault();
      openLink(url);
    });
    // A box server tab's frame stays on its own host (`leavesBoxServer`); a link off it goes to the
    // everyday browser too.
    wc.on("will-frame-navigate", (e) => {
      if (e.isMainFrame || !e.frame || !leavesBoxServer(e.frame.url, e.url, v.port)) return;
      e.preventDefault();
      openLink(e.url);
    });
    denyWindows(wc);
    wc.on("did-fail-load", (_e, code, _desc, _url, isMainFrame) => {
      // -3: aborted (a newer navigation took over), not a failure.
      if (!isMainFrame || code === -3 || this.closed) return;
      if (v.retry) clearTimeout(v.retry);
      v.retry = setTimeout(() => {
        v.retry = null;
        if (this.views.get(tileId) === v) this.load(v);
      }, RETRY_MS);
    });
    wc.on("before-input-event", (e, input) => {
      const k = keyPressOf(input);
      if (!k) return;
      const r = press(this.keys, k);
      this.keys = r.state;
      if (r.outcome.consume) {
        e.preventDefault();
        this.events.key(tileId, r.outcome);
        return;
      }
      // A browser's back, forward and refresh keys, in a box server tab only: anywhere else they reach the page.
      const to = v.selected === null ? null : boxServerNavKey(k, process.platform === "darwin");
      if (to) {
        e.preventDefault();
        this.go(v, to);
      }
      this.events.used(tileId);
    });
    wc.on("before-mouse-event", (_e, mouse) => {
      // Scrolling counts as use (layout rule 4), so a viewer being read isn't the LRU pick.
      if (mouse.type === "mouseWheel") return void this.events.used(tileId);
      if (mouse.type !== "mouseDown") return;
      this.cancelGiveBack();
      if (this.keyboard !== tileId) {
        this.keyboard = tileId;
        // A click gives the view the keyboard; say so explicitly, in case the click came before
        // the view was first responder, or focus was already handed back.
        wc.focus();
        this.events.focused(tileId);
      } else this.events.used(tileId);
    });
    wc.on("focus", () => {
      if (this.keyboard === tileId) return;
      this.cancelGiveBack();
      this.giveBack = setTimeout(() => {
        this.giveBack = null;
        if (this.closed || this.keyboard === tileId || this.views.get(tileId) !== v) return;
        const back = this.keyboard ? this.views.get(this.keyboard) : undefined;
        if (back) back.view.webContents.focus();
        else this.win.webContents.focus();
      }, GIVE_BACK_MS);
    });
    // The keyboard leaving the view cancels an armed prefix, as leaving the window does.
    wc.on("blur", () => {
      if (!this.keys.armed) return;
      this.keys = cancel(this.keys);
      this.events.key(tileId, { type: "cancelled", consume: true });
    });
    this.win.contentView.addChildView(view);
    this.views.set(tileId, v);
    this.load(v);
    return v;
  }

  private cancelGiveBack(): void {
    if (this.giveBack) clearTimeout(this.giveBack);
    this.giveBack = null;
  }

  /** A frame of the page went to `url`: a box server tab's frame (a child of the page's) adds it to its list. */
  private visited(v: Viewer, url: string, processId: number, routingId: number): void {
    const wc = v.view.webContents;
    const port = serverPortOf(url, v.port);
    if (port === null || wc.isDestroyed()) return;
    const frame = webFrameMain.fromId(processId, routingId);
    if (!frame || frame.parent?.frameTreeNodeId !== wc.mainFrame.frameTreeNodeId) return;
    let list = v.lists.get(port);
    if (!list) v.lists.set(port, (list = new BackForward(serverHost(port, v.port))));
    list.visit(url);
    this.tell(v, port);
  }

  /** Tells the page where a box server tab is, and whether back and forward go anywhere. */
  private tell(v: Viewer, port: number): void {
    const wc = v.view.webContents;
    const list = v.lists.get(port);
    const state: ViewerNavState = { port, ...(list ? list.state() : { canBack: false, canForward: false, url: null }) };
    if (!wc.isDestroyed()) wc.send(NAV_CHANNELS.state, state);
  }

  /**
   * Back, forward or refresh in the selected box server tab, run in its frame: back and forward
   * load the page they step to with `location.replace`, so the page's own session history (shared
   * by all its tabs) never grows from them.
   */
  private go(v: Viewer, to: NavAction): void {
    const wc = v.view.webContents;
    const port = v.selected;
    if (port === null || wc.isDestroyed()) return;
    const frame = wc.mainFrame.frames.find((f) => serverPortOf(f.url, v.port) === port);
    if (!frame) return;
    if (to === "reload") return void frame.reload();
    const list = v.lists.get(port);
    const url = list ? (to === "back" ? list.back() : list.forward()) : null;
    if (!url) return;
    this.tell(v, port);
    frame.executeJavaScript(`location.replace(${JSON.stringify(url)})`).catch(() => {});
  }

  private load(v: Viewer): void {
    v.view.webContents.loadURL(v.open ? withFragment(v.url, v.open) : v.url).catch(() => {}); // a failure comes through did-fail-load
  }
}
