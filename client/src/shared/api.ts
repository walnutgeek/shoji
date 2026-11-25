// What the preload exposes to the renderer as `window.shoji`. Built on the runtime adapter's and
// the space model's types only, so the UI never sees hc.
import type { Ended, LinkState, Size } from "../runtime/runtime";
import type { AgentKind } from "../space/doc";
import type { CloseCheck, SpaceView } from "../space/spaces";

export type { AgentKind, CloseCheck, SpaceView };
export type { TileView, TileStatus } from "../space/spaces";

export interface BoxState {
  box: string;
  spaces: SpaceView[];
}

export interface SpacesApi {
  /** The box's spaces, once it answers (rejects if it cannot be reached). Later changes come through `onState`. */
  state(): Promise<BoxState>;
  onState(cb: (state: BoxState) => void): void;
  create(opts: { dir: string; agent: AgentKind; size?: Size }): Promise<void>;
  addShell(spaceId: string, size?: Size): Promise<void>;
}

/** Terminal tiles by tile id. */
export interface TileApi {
  /** Attach the tile's terminal at this size; output arrives through `onData`. */
  attach(tileId: string, size: Size): Promise<void>;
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

export interface ShojiApi {
  spaces: SpacesApi;
  tile: TileApi;
}
