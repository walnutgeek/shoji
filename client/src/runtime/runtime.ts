// The runtime adapter: everything layout and UI code may know about terminals on a box.
// No hc protocol type appears here (ADR 0001); src/runtime/hc/ is one implementation behind it.

/**
 * hc's own variables, and herdr's (a herdr pane hands its `HERDR_*` to every child): never passed
 * on to hc or to a program Shoji starts, and never set by an agent entry. The one rule for both.
 */
export function isHcVar(name: string): boolean {
  return name.startsWith("HC_") || name.startsWith("HERDR_");
}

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
  /** Unique among the box's live terminals: `run` throws `NameTaken` otherwise. */
  name?: string;
  size?: Size;
  /**
   * Start it through the box's login, interactive shell (`$SHELL -lic 'exec …'`), so a PATH set
   * in the user's rc files applies; with no argv, that shell itself, login and interactive (a
   * shell tile; `loginArgv` in `login-shell.ts`). The terminal's `argv` still reads as the
   * program's own (the shell alone for a shell tile), and after `exec` its foreground is that
   * program.
   */
  loginShell?: boolean;
  /**
   * Set for this program on top of the box's environment (an agent entry's env, ticket 27). It
   * never shows in the terminal's argv. Keep values out of logs: they may be secrets.
   */
  env?: Record<string, string>;
  /** Labels it has from the start (`TerminalInfo.labels`). */
  labels?: Record<string, string>;
}

/** What runs in a terminal's foreground right now: its process group leader. */
export interface Foreground {
  pid: number;
  /** As the OS names it: `bash`, `vim`, `node`. */
  name: string;
}

/**
 * What the program in a terminal last said about itself through OSC 7501 (hc's Program Status
 * Protocol), in its own words: `state` is idle, working, blocked, done or error (other words are
 * kept as said). Nothing is inferred from the screen (ADR 0004).
 */
export interface ProgramStatus {
  state: string;
  /** Who said it, e.g. `claude-code`, `pi`; null when unsaid. */
  app: string | null;
  /** For blocked: permission, question or auth, when said. */
  kind: string | null;
  /** A line about it, e.g. "approve Bash: rm x"; null when unsaid. */
  message: string | null;
}

export interface TerminalInfo {
  address: TerminalAddress;
  name: string | null;
  state: "live" | "finished";
  size: Size;
  /** The program the terminal was started with; null once unknown. */
  pid: number | null;
  /**
   * What runs in it now (refreshed about twice a second); null when finished or not yet known.
   * An idle shell is its own foreground (`foreground.pid === pid`).
   */
  foreground: Foreground | null;
  /** Set once finished: `exited`, `killed`, `server_stop`, ... */
  reason: string | null;
  exitCode: number | null;
  /** Its program's own status report; null if it never said, cleared it, or has exited. */
  status: ProgramStatus | null;
  /**
   * The terminal it was started from (`hc run` inside another terminal: an agent's sub-agent, dev
   * server, test watcher), set once at start; null when started from outside any terminal, as the
   * client's own are.
   */
  parent: TerminalAddress | null;
  /**
   * The program and arguments it was started with (for `loginShell`, the program the shell
   * execs, not the shell); null when unknown.
   */
  argv: string[] | null;
  /**
   * Free-form `key: value` marks on it, set when it was run or later by any program on the box (so
   * check what you read), and kept once it has finished. As of when this was read: no event follows
   * a change, so `get` it for the current ones.
   */
  labels: Record<string, string>;
}

/** A doc's value (opaque JSON, null when never written or deleted) and its version (0 when never written). */
export interface Doc {
  value: unknown;
  version: number;
}

/** `setDoc` was given a version that is no longer current: read again, reapply, retry. */
export class DocConflict extends Error {
  constructor(
    readonly doc: string,
    message: string,
  ) {
    super(message);
    this.name = "DocConflict";
  }
}

/** `run` was given a name a live terminal on the box already has. */
export class NameTaken extends Error {
  constructor(
    readonly terminalName: string,
    message: string,
  ) {
    super(message);
    this.name = "NameTaken";
  }
}

/** The most `put` takes in one file: 8 MB (MiB) of raw bytes, hc's limit. */
export const MAX_PUT_BYTES = 8 * 1024 * 1024;

/** `put` was given more than `limit` bytes; nothing was sent. */
export class TooLarge extends Error {
  constructor(
    readonly size: number,
    readonly limit: number = MAX_PUT_BYTES,
  ) {
    super(`${size} bytes is more than the ${limit} a file can be`);
    this.name = "TooLarge";
  }
}

/** Where a file `put` beside a terminal landed, as the terminal's box sees it. */
export interface Put {
  path: string;
}

export interface ExecOptions {
  cwd?: string;
  /** Seconds before it (and all it started) is ended; a timeout is a result (`code` null), not an error. */
  timeoutS?: number;
  /** Through the box's login, interactive shell, as `RunOptions.loginShell` (its rc output may come first). */
  loginShell?: boolean;
  /** Set for this program on top of the box's environment, as `RunOptions.env`. Never logged. */
  env?: Record<string, string>;
}

export interface ExecResult {
  /** Null when a signal ended it. */
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Why a terminal link ended: the program exited, the viewer detached, or the line to the box went. */
export interface Ended {
  reason: string;
  exitCode: number | null;
}

export interface AttachHandlers {
  /**
   * Program output, starting with the first paint (the current screen). Call
   * `TerminalLink.consumed` once the bytes are written out: output stops while
   * too many bytes are unacknowledged.
   */
  onData(bytes: Uint8Array): void;
  /** The terminal link is over for good. Not called for a dropped line: see `onReconnecting`. */
  onEnd(ended: Ended): void;
  /**
   * The line to the box dropped. The terminal link is kept and comes back by itself once the box
   * answers again; until then input is dropped. Show the tile as reconnecting, not blank.
   */
  onReconnecting?(): void;
  /**
   * Reattached after a drop, at the latest size given to `resize`. hc's first paint follows
   * through `onData` and restores the screen.
   */
  onReattached?(): void;
}

export interface AttachOptions {
  /**
   * Lines of scrollback to paint before the screen, for a viewer that starts empty (a newly
   * mounted tile). Only the first attach sends them: a reattach after a dropped line repaints the
   * screen only, since the viewer still has its history.
   */
  history?: number;
}

export interface TerminalLink {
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
  /** What runs in its foreground changed: a command started or ended at its shell's prompt. */
  | { type: "foreground"; address: TerminalAddress; foreground: Foreground | null }
  /** The program reported a new status (OSC 7501), or null: cleared, or its program ended. */
  | { type: "status"; address: TerminalAddress; status: ProgramStatus | null }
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
  /**
   * The line's state. A box that can't be reached when connecting starts out `reconnecting`, and
   * is retried with the same backoff as a dropped line.
   */
  readonly link: LinkState;
  /** While reconnecting: why the line is down (the last attempt's failure); null otherwise. */
  readonly linkProblem: string | null;
  /**
   * The port on this machine that reaches the box's gateway: for ssh, forwarded on the same ssh
   * that carries the line (so it is up exactly when the line is), the same port after every
   * reconnect; for a local box, the gateway's own port. Null when no gateway was asked for.
   */
  readonly gatewayPort: number | null;
  /** While reconnecting: try again now rather than after the backoff (hc was just installed). */
  retryNow(): void;
  /** Line state changes; returns an unsubscribe. */
  onLink(cb: (state: LinkState) => void): () => void;
  /** Follow the box's terminals: a snapshot, then events; kept across reconnects. Returns a stop. */
  watch(handlers: WatchHandlers): () => void;
  run(options?: RunOptions): Promise<TerminalInfo>;
  /** A terminal by address or by name; null when the box has none such. */
  get(terminal: TerminalAddress | string): Promise<TerminalInfo | null>;
  // run, get and attach called while reconnecting wait for the line; after close() they fail.
  attach(address: TerminalAddress, size: Size, handlers: AttachHandlers, options?: AttachOptions): Promise<TerminalLink>;
  /** End a terminal's program (hangup, then terminate, then kill); the record stays, finished. */
  kill(address: TerminalAddress): Promise<TerminalInfo>;
  /** Forget a finished terminal. */
  remove(address: TerminalAddress): Promise<void>;
  /** A terminal's screen as text, plus `lines` of history above it; live or finished. */
  read(address: TerminalAddress, lines?: number): Promise<string>;
  /**
   * Write `bytes` to a file named `name` beside a live terminal, on its box, for its program to
   * read (an attachment). It lands in a folder of the terminal's own, removed with the terminal;
   * a taken name gets a suffix, so always use the returned path. Types nothing. More than
   * `MAX_PUT_BYTES` throws `TooLarge`.
   */
  put(terminal: TerminalAddress, name: string, bytes: Uint8Array): Promise<Put>;
  /** Run one program on the box without a terminal (60 s at most by default). */
  exec(argv: string[], options?: ExecOptions): Promise<ExecResult>;
  /** The box's home directory (the hc core's `$HOME`), asked once per runtime. */
  home(): Promise<string>;
  /** A text file on the box (absolute path); null when there is none. Other failures (no permission) throw. */
  readFile(path: string): Promise<string | null>;
  /**
   * Which of `programs` the box's login, interactive shell finds on its PATH (as `loginShell`
   * starts them), in the order asked.
   */
  findPrograms(programs: readonly string[]): Promise<string[]>;
  /**
   * Shared JSON docs on the box, versioned: `setDoc` writes only at the current version and
   * otherwise throws `DocConflict`. Changes arrive as `doc` events to watchers; re-read on every
   * snapshot too, since changes made while disconnected are not replayed. Values stay under 1 MiB.
   */
  getDoc(name: string): Promise<Doc>;
  /** Returns the new version. */
  setDoc(name: string, value: unknown, version: number): Promise<number>;
  /** Ends the line and every terminal link (`reason: "closed"`); nothing on the box ends. */
  close(): void;
}
