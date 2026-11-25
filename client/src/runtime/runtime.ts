// The runtime adapter: everything layout and UI code may know about terminals on a box.
// No hc protocol type appears here (ADR 0001); src/runtime/hc/ is one implementation behind it.

/** A box-qualified terminal address, `box/t7`, so more boxes per window need no migration. */
export type TerminalAddress = string;

export interface Size {
  cols: number;
  rows: number;
}

export interface RunOptions {
  /** Program and arguments; omitted means the box's own shell. */
  argv?: string[];
  cwd?: string;
  /** Unique among the box's live terminals. */
  name?: string;
  size?: Size;
}

export interface TerminalInfo {
  address: TerminalAddress;
  name: string | null;
  state: "live" | "finished";
  size: Size;
}

/** Why an attachment ended: the program exited, the viewer detached, or the line to the box went. */
export interface Ended {
  reason: string;
  exitCode: number | null;
}

export interface AttachHandlers {
  /**
   * Program output, starting with the first paint (the current screen). Call
   * `Attachment.consumed` once the bytes are written out: output stops while
   * too many bytes are unacknowledged.
   */
  onData(bytes: Uint8Array): void;
  /** The attachment is over for good. Not called for a dropped line: see `onReconnecting`. */
  onEnd(ended: Ended): void;
  /**
   * The line to the box dropped. The attachment is kept and comes back by itself once the box
   * answers again; until then input is dropped. Show the tile as reconnecting, not blank.
   */
  onReconnecting?(): void;
  /**
   * Reattached after a drop, at the latest size given to `resize`. hc's first paint follows
   * through `onData` and restores the screen.
   */
  onReattached?(): void;
}

export interface Attachment {
  readonly address: TerminalAddress;
  /** Keys and pastes, as the terminal emulator produced them. */
  input(data: string | Uint8Array): void;
  resize(size: Size): void;
  /** Acknowledge output bytes the viewer has written out. */
  consumed(bytes: number): void;
  detach(): Promise<void>;
}

/**
 * The line to the box: up; dropped and being re-established (with backoff, by itself); or ended
 * by `close()`.
 */
export type LinkState = "connected" | "reconnecting" | "closed";

/** Why a watcher gets a whole new snapshot. */
export type SnapshotReason = "subscribed" | "reconnected" | "missed";

/** A change on the box, after the snapshot it applies to. Other kinds are added as tiles need them. */
export type BoxEvent =
  | { type: "created"; terminal: TerminalInfo }
  /** A kept terminal's program was replaced (attach again) */
  | { type: "restarted"; terminal: TerminalInfo }
  | { type: "finished"; address: TerminalAddress; reason: string | null; exitCode: number | null }
  | { type: "removed"; address: TerminalAddress }
  | { type: "size"; address: TerminalAddress; size: Size }
  | { type: "title"; address: TerminalAddress; title: string }
  /** The status the program reported (OSC 7501), or null when cleared. */
  | { type: "status"; address: TerminalAddress; status: string | null }
  /** A doc changed: read it again. */
  | { type: "doc"; name: string; version: number };

export interface WatchHandlers {
  /**
   * Every live terminal on the box. Comes first, and again after a reconnect or when events were
   * missed: replace what you had, and re-read any docs, since doc changes are not replayed.
   */
  onSnapshot(terminals: TerminalInfo[], why: SnapshotReason): void;
  /** Changes after the latest snapshot, in order. */
  onEvent(event: BoxEvent): void;
}

/** One box's terminals. One per window in step 2. */
export interface BoxRuntime {
  readonly box: string;
  readonly link: LinkState;
  /** Line state changes; returns an unsubscribe. */
  onLink(cb: (state: LinkState) => void): () => void;
  /** Follow the box's terminals: a snapshot, then events; kept across reconnects. Returns a stop. */
  watch(handlers: WatchHandlers): () => void;
  run(options?: RunOptions): Promise<TerminalInfo>;
  /** A terminal by address or by name; null when the box has none such. */
  get(terminal: TerminalAddress | string): Promise<TerminalInfo | null>;
  // run, get and attach called while reconnecting wait for the line; after close() they fail.
  attach(address: TerminalAddress, size: Size, handlers: AttachHandlers): Promise<Attachment>;
  /** Ends the line and every attachment (`reason: "closed"`); nothing on the box ends. */
  close(): void;
}
