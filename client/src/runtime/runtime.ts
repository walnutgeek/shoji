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
  onEnd(ended: Ended): void;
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

/** One box's terminals. One per window in step 2. */
export interface BoxRuntime {
  readonly box: string;
  run(options?: RunOptions): Promise<TerminalInfo>;
  /** A terminal by address or by name; null when the box has none such. */
  get(terminal: TerminalAddress | string): Promise<TerminalInfo | null>;
  attach(address: TerminalAddress, size: Size, handlers: AttachHandlers): Promise<Attachment>;
  close(): void;
}
