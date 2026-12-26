// What the preload exposes to the renderer as `window.shoji`. Built on the runtime adapter's and
// the space model's types only, so the UI never sees hc.
//
// One window reaches several boxes (ticket 18), each with its own line, doc, gateway and layout
// file. A space belongs to one box: space calls name the box; tile and viewer calls take the
// tile's key, `box/tileId` (`refKey` in src/space/box-set.ts), since tile ids are per box.
import type { Cell, Column, TileDrop } from "../layout/columns";
import type { SavedLayout } from "../layout/follow";
import type { AttachOptions, Ended, LinkState, Size } from "../runtime/runtime";
import type { AgentKind, SpaceAgent } from "../space/doc";
import type { AgentChoice } from "../space/agents";
import type { KnownSpace } from "../space/box-set";
import type { AgentTileOpts, CloseCheck, SpaceView, TileOpts, UnplacedView } from "../space/spaces";
import type { Outcome } from "../keys/keymap";
import type { Rect } from "../viewer/view";
import type { ServerTarget } from "../links/box-server";
import type { FeedShown } from "../space/feed";
import type { Builds } from "../settings/builds";
import type { SettingKey, Settings } from "../settings/settings";
import type { BoxCli, SetupNeed, SetupReport, SetupStep } from "../setup/setup";

import type { UpdateNotice } from "../update/update";

export type { SettingKey, Settings, UpdateNotice };
export type { BoxCli, SetupNeed, SetupReport, SetupStep };
export type { AgentChoice, AgentKind, Cell, Column, SavedLayout, TileDrop, CloseCheck, FeedShown, KnownSpace, Outcome, Rect, SpaceAgent, SpaceView, UnplacedView };
export type { TileView, TileStatus } from "../space/spaces";

export interface BoxState {
  box: string;
  spaces: SpaceView[];
  /** The box's unplaced terminals (in no space, with no parent in one), oldest first. */
  unplaced: UnplacedView[];
  /** Its doc was saved by a newer Shoji (a schema this client doesn't know): shown, never written. */
  newerDoc: boolean;
  /**
   * The agent entries it offers (ticket 27), in order: its `~/.config/shoji/box.json`, else the
   * kinds its login shell finds. Shell is offered besides, always. Names, kinds and notes only,
   * and a claude entry's account check (ticket 28: its email is for the + tile dialog alone); null until
   * first read.
   */
  agents: AgentChoice[] | null;
  /** What is wrong with its box.json (the agents are then detected instead), for the sidebar; null when nothing. */
  agentsProblem: string | null;
}

/** A box's line, as the window shows it. */
export interface BoxLink {
  box: string;
  /** `reconnecting` also while a box that couldn't be reached at startup is being retried. */
  link: LinkState;
  /** While reconnecting: why the line is down. */
  problem: string | null;
  /**
   * The port on this machine that reaches the box's gateway (forwarded on the same ssh as hc;
   * the same after every reconnect), for the viewer tile: `http://127.0.0.1:<port>/`. Null when
   * no gateway was asked for.
   */
  gatewayPort: number | null;
  /**
   * The port the box's gateway listens on there, which `show` on the box prints in its links
   * (`gatewayPort` itself on the local box), so a terminal's artifact link is known for one. Null
   * when no gateway was asked for.
   */
  boxGatewayPort: number | null;
}

/** The boxes this window reaches, in the order added, and what this client remembers about them. */
export interface BoxList {
  boxes: string[];
  /** Boxes whose spaces the sidebar hides. */
  collapsed: string[];
  /** Per box: where the new space form starts (the parent of the last space made there from here). */
  lastDir: Record<string, string>;
  /** Per box: the agent choice of the last space made there from here, where the form's choice starts. */
  lastAgent: Record<string, SpaceAgent>;
  /**
   * Per box: its spaces as last seen by this client (this run or an earlier one). The sidebar
   * lists them greyed until the box's state comes in, so a box down at startup still shows them.
   */
  known: Record<string, KnownSpace[]>;
  /**
   * Boxes this client doesn't reach until Shoji is set up on this machine: `local`, while the
   * packaged app has its own shoji to set it up with and ~/.local/bin/shoji is missing (ticket
   * 36's first run, also after Not now). The sidebar says so, with Set up….
   */
  notSetUp: string[];
}

export interface BoxApi {
  list(): Promise<BoxList>;
  /** Each change of the list (a box added or forgotten, collapsed, a space made). */
  onList(cb: (list: BoxList) => void): void;
  /** Connects to another box (an ssh host, or `local`) and remembers it on this client. */
  add(box: string): Promise<void>;
  /** Forgets the box on this client: its line is closed; nothing on the box is touched. */
  remove(box: string): Promise<void>;
  setCollapsed(box: string, collapsed: boolean): void;
  /** The space (key) this client showed when it last quit, to show again; null if none. */
  lastSpace(): Promise<string | null>;
  /** The space now on screen, kept for the next start. */
  setLastSpace(key: string | null): void;
  /** Resolves once the first attempt to reach the box is made, whether or not it got through. */
  link(box: string): Promise<BoxLink>;
  /** Each change of a box's line. */
  onLink(cb: (link: BoxLink) => void): void;
  /** Each artifact an agent shows on the box (its gateway's feed, ticket 22): for which project, and whether it is a review. */
  onShown(cb: (box: string, shown: FeedShown) => void): void;
  /**
   * An ssh box's shoji (ticket 36), as last asked on its line: null when not asked yet, or it
   * couldn't be (a local box is never asked: the setup screen is for it).
   */
  cli(box: string): Promise<BoxCli | null>;
  /** Asks the box again now (its "Check again"). */
  checkCli(box: string): Promise<BoxCli | null>;
  /** Each answer, when the box's line comes up and when asked again. */
  onCli(cb: (box: string, cli: BoxCli | null) => void): void;
}

/** Tile options: `id` is the tile's id (so the renderer knows it as its own), `after` the tile it goes after in the row. */

export interface SpacesApi {
  /** The box's spaces, once it answers (rejects if it cannot be reached). Later changes come through `onState`. */
  state(box: string): Promise<BoxState>;
  /** Each box's state, as it changes. */
  onState(cb: (state: BoxState) => void): void;
  /** Resolves the directory on the box (refusing one that isn't there) and starts the space; gives its id. */
  create(box: string, opts: { dir: string; agent: SpaceAgent; size?: Size }): Promise<string>;
  /** Directories on the box completing a path being typed, each ending in `/`. */
  completeDir(box: string, typed: string): Promise<string[]>;
  /** Names a space for every client; a blank name goes back to its project. */
  rename(box: string, spaceId: string, name: string): Promise<void>;
  /** Ends every terminal of the space and removes it, for every client. Doesn't ask. */
  remove(box: string, spaceId: string): Promise<void>;
  /** A new shell tile, placed by `opts`. */
  addShell(box: string, spaceId: string, opts?: TileOpts): Promise<void>;
  /** Another agent as a new tile (unpinned), placed like `addShell`: the entry `agent`, else the space's own (a shell space has none). */
  addAgent(box: string, spaceId: string, opts?: AgentTileOpts): Promise<void>;
  /**
   * A viewer tile (the box's gateway's viewer page for the space's project), placed like `addShell`.
   * `unlessOne`: only if the space has no viewer tile yet (one reopened for a review, ticket 22).
   */
  addViewer(box: string, spaceId: string, opts?: { id?: string; after?: string; afterColumn?: string; unlessOne?: boolean }): Promise<void>;
  /**
   * Writes the space's columns as the shared ones, when it has none yet (migration to schema 3:
   * the first upgraded client to open a space writes its own); changes nothing once it has them.
   */
  adoptColumns(box: string, spaceId: string, columns: Column[]): Promise<void>;
  /** Clears a column's width minimum and maximum, for every client (the inspector's reset widths, an edge's double-click). */
  clearWidthLimits(box: string, spaceId: string, columnId: string): Promise<void>;
  /**
   * Moves a tile (a drag by its title): to a new column, into a stack, or swapped (`TileDrop`), for
   * every client. `cell`: this window's, to convert the limits of a column that changes kind.
   */
  moveTile(box: string, tileId: string, drop: TileDrop, cell?: Cell): Promise<void>;
  /** Moves a column (a drag by its grip or spine) to the gap `index`, counted before the move, for every client. */
  moveColumn(box: string, spaceId: string, columnId: string, index: number): Promise<void>;
  /** The + tile dialog opened over a space of the box: its claude accounts are checked if their last check is over a minute old (ticket 28). */
  tileDialogOpened(box: string): void;
  /** Pins or unpins a tile in the box's shared doc. */
  setPinned(box: string, tileId: string, pinned: boolean): Promise<void>;
  /** Sets a column's height shares, top to bottom (a drag of a line between stacked tiles), in the box's shared doc. */
  setHeights(box: string, spaceId: string, columnId: string, heights: number[]): Promise<void>;
  /** Sets a column's width minimum and maximum in its unit (cells with a terminal, px with only viewers; null: none), in the box's shared doc. */
  setWidthLimits(box: string, spaceId: string, columnId: string, limits: { min?: number | null; max?: number | null }): Promise<void>;
  /** Adds one of the box's unplaced terminals (`t9`) to a space there as a tile, with `id` and `after` as for `addShell`. */
  place(box: string, terminal: string, spaceId: string, opts?: { id?: string; after?: string }): Promise<void>;
}

/** This client's own state of each space (folded columns, focus, use times, badges), kept per box on this machine, never in the shared doc. */
export interface LayoutApi {
  /** What was saved for this box, by space id. */
  load(box: string): Promise<Record<string, SavedLayout>>;
  save(box: string, spaceId: string, layout: SavedLayout): void;
}

/**
 * What came of putting a file beside a tile's terminal (an attachment): where it landed, as the
 * tile's box sees it; or why it didn't, for the UI to say. `too-large`: more than `limit` bytes
 * (8 MB), so nothing was sent. `gone`: the terminal finished, or its box no longer has it. Any
 * other failure (no such tile, a viewer tile) rejects instead.
 */
export type PutResult = { path: string } | { error: "too-large"; size: number; limit: number } | { error: "gone" };

/** Terminal tiles, by tile key (`box/tileId`). */
export interface TileApi {
  /**
   * Attach the tile's terminal at this size; output arrives through `onData`, starting with `history` lines of scrollback.
   * False when the terminal finished or is gone meanwhile (the tile's next state shows which).
   */
  attach(key: string, size: Size, options?: AttachOptions): Promise<boolean>;
  detach(key: string): Promise<void>;
  /** A finished terminal's last screen, as text; null when its box no longer has it. */
  read(key: string): Promise<string | null>;
  /**
   * Puts `bytes` in a file named `name` beside the tile's terminal, on its box, for its program to
   * read. A taken name gets a suffix, so use the returned path. Types nothing at the cursor.
   */
  put(key: string, name: string, bytes: Uint8Array): Promise<PutResult>;
  /** Whether closing needs a yes first (a program other than the shell runs in it). */
  closeCheck(key: string): Promise<CloseCheck>;
  /**
   * Ends the tile's terminal and removes the tile. `terminal`: the one (`t7`) you saw in it, null for a
   * viewer; a tile another client has started again since stays. `cell`: this window's, to convert
   * its column's width limits if the column changes kind.
   */
  close(key: string, terminal: string | null, cell?: Cell): Promise<void>;
  /**
   * Starts a finished tile again under the same tile, for every client (`BoxSpaces.restartTile`).
   * `finished`: the terminal (`t7`) that finished here; if another client was first, nothing more
   * starts. `resume`: its agent goes on with the session that ran there. Resolves with why it
   * didn't start (the tile is then as it was), or a null error.
   */
  restart(key: string, finished: string, size: Size, resume: boolean): Promise<{ error: string | null }>;
  // Each comes with the terminal it is from (`box/t7`): a tile started again is on another one, and
  // what is still on its way from the old one isn't its own any more.
  onData(cb: (key: string, address: string, bytes: Uint8Array) => void): void;
  onEnd(cb: (key: string, address: string, ended: Ended) => void): void;
  /** The tile's line dropped ("reconnecting") or it was reattached ("connected"). */
  onLink(cb: (key: string, address: string, state: Exclude<LinkState, "closed">) => void): void;
  input(key: string, data: string): void;
  resize(key: string, size: Size): void;
  consumed(key: string, bytes: number): void;
}

/**
 * Viewer tiles, by tile key (`box/tileId`): each shows its page in a view of its own over the
 * window, which the main process keeps where the renderer says the tile's body is. Its key presses
 * come back through the key map.
 */
export interface ViewerApi {
  /** Puts the tile's view over `rect` (CSS px in this window), loading its box's viewer page the first time; null hides it. */
  place(key: string, rect: Rect | null): void;
  /** Gives the keyboard to the tile's view, or (null) back to this window's page. */
  focus(key: string | null): void;
  /**
   * A picture of the tile's view as it is now (a PNG data URL), for its body to show while a popup
   * is over it (ticket 25). Null when there is no view shown, or the capture failed.
   */
  snapshot(key: string): Promise<string | null>;
  /** Ends the tile's view. */
  drop(key: string): void;
  /**
   * Opens the artifact at gateway path `path` as a selected tab in the tile's view (ticket 45):
   * only its page's fragment changes (`#open=`), so it doesn't reload. A view not made yet loads
   * with that fragment the first time. The main process takes only an artifact path.
   */
  open(key: string, path: string): void;
  /**
   * Opens a box server (ticket 49) as a selected tab in the tile's view, the same way, through
   * `#server=`. The main process takes only a checked target (`isServerTarget`).
   */
  server(key: string, target: ServerTarget): void;
  /** A key press in a view that the key map took: show it and run its command, as for a key typed here. */
  onKey(cb: (key: string, outcome: Outcome) => void): void;
  /** A view took the keyboard (you clicked in it). */
  onFocused(cb: (key: string) => void): void;
  /** You typed in a view. */
  onUsed(cb: (key: string) => void): void;
}

/**
 * A file a paste hands over, read by the main process: its name and size, and its bytes unless it
 * is a folder or over the 8 MB an attachment can be (then it is only named, to say so), or it
 * couldn't be read (`error` says why).
 */
export interface PastedFile {
  name: string;
  size: number;
  folder?: boolean;
  bytes?: Uint8Array;
  error?: string;
}

/**
 * What a paste in a terminal tile hands over (ticket 15): `text` and `nothing` paste as before (the
 * renderer has the text already, or sends Ctrl+V's byte); `files` and `image` are attached.
 */
export type Pasted = { kind: "text" | "nothing" } | { kind: "files" | "image"; files: PastedFile[] };

/** The system clipboard, through the main process. */
export interface ClipboardApi {
  /** Puts `text` on the clipboard (on Linux, the primary selection too): a terminal program's OSC 52 copy, or a selection with copy on select. */
  write(text: string): void;
  /** Puts `text` in the primary selection alone (ticket 23: a selection, on Linux); off Linux, nothing. */
  writePrimary(text: string): void;
  /**
   * What a paste you made in a terminal tile hands over. Asked only on your paste: nothing on a box
   * can ask. `text` is the paste event's own text, when there was an event; else the clipboard's counts.
   */
  pasted(text?: string): Promise<Pasted>;
}

/**
 * This client's settings (tickets 17, 20), kept by the main process in `<config>/.settings.json`.
 * The keys, kinds (whole number, stepped number, text, on/off), defaults and ranges are `SETTINGS`
 * in `settings/settings.ts` (pure: a form imports it and checks a value with `settingProblem`
 * before it sets it). Every kind goes over IPC as it is.
 */
export interface SettingsApi {
  /** Every setting's value; one not set is its default. */
  get(): Promise<Settings>;
  /** Sets one setting; gives every setting after. Rejects, changing nothing, when the key is unknown or the value out of range. */
  set<K extends SettingKey>(key: K, value: Settings[K]): Promise<Settings>;
  /** Puts one setting back to its default; gives every setting after. */
  reset(key: SettingKey): Promise<Settings>;
  /** Every change, from any window, with every setting after it. */
  onChange(cb: (settings: Settings) => void): void;
  /** This app's build and the installed `shoji` CLI's, for the bottom of the dialog (`settings/builds.ts`). */
  builds(): Promise<Builds>;
}

/** What a run of the bundled `shoji install-local` came to: its report, or why there is none. */
export interface SetupOutcome {
  report: SetupReport | null;
  error: string | null;
}

/**
 * The packaged app setting up this machine (ticket 36): the bundled `shoji install-local`, run by
 * the main process. From a checkout there is no bundled binary, and `need` is always `none`.
 */
export interface SetupApi {
  /** What this machine needs: the first-run, upgrade or unfinished screen, the hint that the app is older, or nothing. */
  need(): Promise<SetupNeed>;
  /** Each change of it (after a run, in any window). */
  onNeed(cb: (need: SetupNeed) => void): void;
  /** install-local's dry run: each change it would make. */
  plan(): Promise<SetupOutcome>;
  /**
   * Sets this machine up (`skipHooks`: leaves claude's and pi's settings alone). After a
   * first-run with no boxes remembered, `openForm` is the box whose new space form to open (local).
   */
  run(skipHooks: boolean): Promise<SetupOutcome & { need: SetupNeed; openForm: string | null }>;
}

/**
 * The update notice (ticket 37): a packaged app's daily check for a newer release, by the main
 * process (`main/update-check.ts`). Never in a checkout, nor with the `updates.check` setting off.
 */
export interface UpdateApi {
  /** The notice to show now, or null for none. */
  get(): Promise<UpdateNotice | null>;
  /** Every change: a newer release found, dismissed, or the check turned off (null). */
  onNotice(cb: (notice: UpdateNotice | null) => void): void;
  /** Hides the notice for `version` until a newer one. */
  dismiss(version: string): void;
  /** Opens the notice's link step in the browser (the main process's own URL, never one from here). */
  open(): void;
}

/** Links clicked in terminal tiles (ticket 44), opened by the main process. */
export interface LinkApi {
  /**
   * Opens a Ctrl/Cmd+clicked link in the everyday browser. The main process takes only http(s).
   * An artifact link of the terminal's box, or a link to a box server on it, is opened in a
   * viewer instead (`ViewerApi.open`, `ViewerApi.server`).
   */
  open(url: string): void;
}

export interface ShojiApi {
  box: BoxApi;
  spaces: SpacesApi;
  tile: TileApi;
  layout: LayoutApi;
  viewer: ViewerApi;
  clipboard: ClipboardApi;
  link: LinkApi;
  settings: SettingsApi;
  setup: SetupApi;
  update: UpdateApi;
}
