// What the preload exposes to the renderer as `window.shoji`. Built on the runtime adapter's
// types only, so the UI never sees hc.
import type { Ended, LinkState, Size } from "../runtime/runtime";

export interface TileApi {
  /** Attach the window's terminal tile at this size; output arrives through `onData`. */
  open(size: Size): Promise<{ box: string; address: string }>;
  onData(cb: (bytes: Uint8Array) => void): void;
  onEnd(cb: (ended: Ended) => void): void;
  /** The tile's line dropped ("reconnecting") or it was reattached ("connected"). */
  onLink(cb: (state: Exclude<LinkState, "closed">) => void): void;
  input(data: string): void;
  resize(size: Size): void;
  consumed(bytes: number): void;
}

export interface ShojiApi {
  tile: TileApi;
}
