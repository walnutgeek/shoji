// What the preload exposes to the renderer as `window.shoji`. Built on the runtime adapter's and
// the space model's types only, so the UI never sees hc.
import type { ClientLayout } from "../layout/engine";
import type { AttachOptions, Ended, LinkState, Size } from "../runtime/runtime";
import type { AgentKind } from "../space/doc";
import type { CloseCheck, SpaceView, UnplacedView } from "../space/spaces";
import type { Outcome } from "../keys/keymap";
import type { Rect } from "../viewer/view";

export type { AgentKind, ClientLayout, CloseCheck, Outcome, Rect, SpaceView, UnplacedView };
export type { TileView, TileStatus } from "../space/spaces";

export interface BoxState {
  box: string;
  spaces: SpaceView[];
  /** The box's unplaced terminals (in no space, with no parent in one), oldest first. */
  unplaced: UnplacedView[];
}

/** The line to the box, as the window shows it. */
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
}

export interface BoxApi {
  /** Resolves once the first attempt to reach the box is made, whether or not it got through. */
  link(): Promise<BoxLink>;
  /** Each change of the line's state. */
  onLink(cb: (link: BoxLink) => void): void;
}

export interface SpacesApi {
  /** The box's spaces, once it answers (rejects if it cannot be reached). Later changes come through `onState`. */
  state(): Promise<BoxState>;
  onState(cb: (state: BoxState) => void): void;
  /** Resolves the directory on the box (refusing one that isn't there) and starts the space; gives its id. */
  create(opts: { dir: string; agent: AgentKind; size?: Size }): Promise<string>;
  /** Directories on the box completing a path being typed, each ending in `/`. */
  completeDir(typed: string): Promise<string[]>;
  /** Names a space for every client; a blank name goes back to its project. */
  rename(spaceId: string, name: string): Promise<void>;
  /** Ends every terminal of the space and removes it, for every client. Doesn't ask. */
  remove(spaceId: string): Promise<void>;
  /** A new shell tile: `id` is the tile's id (so the renderer knows it as its own), `after` the tile it goes after in the row. */
  addShell(spaceId: string, opts?: { size?: Size; id?: string; after?: string }): Promise<void>;
  /** Another of the space's agent as a new tile (unpinned), placed like `addShell`. */
  addAgent(spaceId: string, opts?: { size?: Size; id?: string; after?: string }): Promise<void>;
  /** A viewer tile (the gateway's viewer page for the space's project), placed like `addShell`. */
  addViewer(spaceId: string, opts?: { id?: string; after?: string }): Promise<void>;
  /** Pins or unpins a tile in the shared doc. */
  setPinned(tileId: string, pinned: boolean): Promise<void>;
  /** Adds an unplaced terminal (`t9`) to a space as a tile, with `id` and `after` as for `addShell`. */
  place(terminal: string, spaceId: string, opts?: { id?: string; after?: string }): Promise<void>;
}

/** This client's own layout of each space (folds, focus, widths, use times), kept per box on this machine, never in the shared doc. */
export interface LayoutApi {
  /** What was saved for this box, by space id. */
  load(): Promise<Record<string, ClientLayout>>;
  save(spaceId: string, layout: ClientLayout): void;
}

/** Terminal tiles by tile id. */
export interface TileApi {
  /** Attach the tile's terminal at this size; output arrives through `onData`, starting with `history` lines of scrollback. */
  attach(tileId: string, size: Size, options?: AttachOptions): Promise<void>;
  detach(tileId: string): Promise<void>;
  /** A finished terminal's last screen, as text. */
  read(tileId: string): Promise<string>;
  /** Whether closing needs a yes first (a program other than the shell runs in it). */
  closeCheck(tileId: string): Promise<CloseCheck>;
  /** Ends the tile's terminal and removes the tile. */
  close(tileId: string): Promise<void>;
  onData(cb: (tileId: string, bytes: Uint8Array) => void): void;
  onEnd(cb: (tileId: string, ended: Ended) => void): void;
  /** The tile's line dropped ("reconnecting") or it was reattached ("connected"). */
  onLink(cb: (tileId: string, state: Exclude<LinkState, "closed">) => void): void;
  input(tileId: string, data: string): void;
  resize(tileId: string, size: Size): void;
  consumed(tileId: string, bytes: number): void;
}

/**
 * Viewer tiles: each shows its page in a view of its own over the window, which the main process
 * keeps where the renderer says the tile's body is. Its key presses come back through the key map.
 */
export interface ViewerApi {
  /** Puts the tile's view over `rect` (CSS px in this window), loading its page the first time; null hides it. */
  place(tileId: string, rect: Rect | null): void;
  /** Gives the keyboard to the tile's view, or (null) back to this window's page. */
  focus(tileId: string | null): void;
  /** Ends the tile's view. */
  drop(tileId: string): void;
  /** A key press in a view that the key map took: show it and run its command, as for a key typed here. */
  onKey(cb: (tileId: string, outcome: Outcome) => void): void;
  /** A view took the keyboard (you clicked in it). */
  onFocused(cb: (tileId: string) => void): void;
  /** You typed in a view. */
  onUsed(cb: (tileId: string) => void): void;
}

export interface ShojiApi {
  box: BoxApi;
  spaces: SpacesApi;
  tile: TileApi;
  layout: LayoutApi;
  viewer: ViewerApi;
}
