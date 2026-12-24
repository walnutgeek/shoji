// BoxRuntime over hc. hc's own addresses (`t7`) gain the box prefix (`box/t7`) on the way out
// and lose it on the way in; nothing hc-shaped leaves this file.
// Terminal links and watchers outlive a dropped line: after the link reconnects, each terminal
// link is attached again (`resumed`, so hc's first paint restores its screen) and each watcher
// resubscribes and gets a fresh snapshot.
import type {
  AttachHandlers,
  AttachOptions,
  BoxEvent,
  BoxRuntime,
  Doc,
  ExecOptions,
  ExecResult,
  Foreground,
  LinkState,
  ProgramStatus,
  Put,
  RunOptions,
  Size,
  SnapshotReason,
  TerminalAddress,
  TerminalInfo,
  TerminalLink,
  WatchHandlers,
} from "../runtime";
import { DocConflict, MAX_PUT_BYTES, NameTaken, TooLarge } from "../runtime";
import { HcError, type HcConnection } from "./connection";
import { grid, Kind, u32 } from "./frames";
import type { HcLink } from "./link";
import { findArgv, foundPrograms, loginArgv, startedProgram } from "../login-shell";
import { retryableOnce } from "../../shared/once";

interface HcTerminal {
  address: string;
  name?: string | null;
  state: string;
  cols: number;
  rows: number;
  pid?: number | null;
  foreground?: { pid: number; name: string } | null;
  reason?: string | null;
  exit_code?: number | null;
  status?: unknown;
  parent?: string | null;
  argv?: unknown;
  labels?: unknown;
}

interface SubscribeResult {
  seq: number;
  terminals: HcTerminal[];
  channel?: number | null;
}

const enc = new TextEncoder();
const DETACH_TIMEOUT_MS = 5_000;
/** One event line, even split over frames, must fit in this. */
const MAX_EVENT_LINE = 8 << 20;

export class HcBoxRuntime implements BoxRuntime {
  private terminalLinks = new Set<LiveTerminalLink>();
  private watchers = new Set<Watcher>();
  /** The box's `$SHELL` (the hc core's), or null when unset or not an absolute path: asked once (again only after a failed ask). */
  private readonly shell = retryableOnce(async () => {
    const r = await this.exec(["/bin/sh", "-c", 'printf %s "$SHELL"'], { timeoutS: 10 });
    const shell = r.stdout.trim();
    return r.code === 0 && shell.startsWith("/") ? shell : null;
  });
  /** The box's `$HOME`: asked once (again only after a failed ask). */
  private readonly homeDir = retryableOnce(async () => {
    const r = await this.exec(["/bin/sh", "-c", 'printf %s "$HOME"'], { timeoutS: 10 });
    const home = r.stdout.trim();
    if (r.code !== 0 || !home.startsWith("/")) throw new Error(`${this.box} has no usable $HOME`);
    return home;
  });

  constructor(
    readonly box: string,
    private readonly line: HcLink,
    readonly gatewayPort: number | null = null,
  ) {
    // An event subscription of our own, so hc's heartbeats keep the silence watchdog fed.
    if (line.conn) this.keepalive(line.conn);
    line.onState((s) => {
      if (s === "reconnecting") for (const a of this.terminalLinks) a.suspend();
      if (s === "closed") {
        for (const a of [...this.terminalLinks]) a.end({ reason: "closed" });
        for (const w of this.watchers) w.stop();
      }
    });
    line.onUp((conn) => {
      this.keepalive(conn);
      for (const w of this.watchers) void w.subscribe(conn, "reconnected");
      for (const a of this.terminalLinks) void a.reattach(conn);
    });
  }

  get link(): LinkState {
    return this.line.state;
  }

  get linkProblem(): string | null {
    return this.line.state === "reconnecting" ? this.line.problem : null;
  }

  retryNow(): void {
    this.line.retryNow();
  }

  onLink(cb: (state: LinkState) => void): () => void {
    return this.line.onState(cb);
  }

  watch(handlers: WatchHandlers): () => void {
    const w = new Watcher(this, handlers);
    this.watchers.add(w);
    if (this.line.state === "connected" && this.line.conn) void w.subscribe(this.line.conn, "subscribed");
    return () => {
      this.watchers.delete(w);
      w.stop();
    };
  }

  async run(options: RunOptions = {}): Promise<TerminalInfo> {
    const params: Record<string, unknown> = {};
    const conn = await this.line.ready();
    const argv = options.loginShell ? loginArgv(await this.shell.get(), options.argv) : options.argv;
    if (argv) params.argv = argv;
    if (options.cwd) params.cwd = options.cwd;
    if (options.name) params.name = options.name;
    if (options.size) params.size = { cols: options.size.cols, rows: options.size.rows };
    // On top of the core's environment (hc's `terminal.run` env), never in argv.
    if (options.env && Object.keys(options.env).length) params.env = { ...options.env };
    if (options.labels) params.labels = { ...options.labels };
    try {
      return this.info(await conn.call<HcTerminal>("terminal.run", params));
    } catch (e) {
      if (e instanceof HcError && e.kind === "name_taken") throw new NameTaken(options.name ?? "", e.message);
      throw e;
    }
  }

  async get(terminal: string): Promise<TerminalInfo | null> {
    const conn = await this.line.ready();
    try {
      return this.info(await conn.call<HcTerminal>("terminal.get", { terminal: this.local(terminal) }));
    } catch (e) {
      if (e instanceof HcError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async attach(address: TerminalAddress, size: Size, handlers: AttachHandlers, options: AttachOptions = {}): Promise<TerminalLink> {
    const conn = await this.line.ready();
    const a = new LiveTerminalLink(this, address, size, handlers, () => this.terminalLinks.delete(a), options.history ?? 0);
    await a.open(conn, false);
    this.terminalLinks.add(a);
    return a;
  }

  async kill(address: TerminalAddress): Promise<TerminalInfo> {
    const conn = await this.line.ready();
    return this.info(await conn.call<HcTerminal>("terminal.kill", { terminal: this.local(address) }));
  }

  async remove(address: TerminalAddress): Promise<void> {
    const conn = await this.line.ready();
    await conn.call("terminal.rm", { terminal: this.local(address) });
  }

  async read(address: TerminalAddress, lines = 0): Promise<string> {
    const conn = await this.line.ready();
    return (await conn.call<{ text: string }>("terminal.read", { terminal: this.local(address), lines })).text;
  }

  async put(terminal: TerminalAddress, name: string, bytes: Uint8Array): Promise<Put> {
    // Checked here too, so 11 MB of base64 never crosses the line only to be refused.
    if (bytes.byteLength > MAX_PUT_BYTES) throw new TooLarge(bytes.byteLength);
    const conn = await this.line.ready();
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
    try {
      return { path: (await conn.call<{ path: string }>("terminal.put", { terminal: this.local(terminal), name, data })).path };
    } catch (e) {
      // hc's own limit, should it ever be lower than ours: `invalid_params`, "at most 8 MB per put",
      // with the limit it names (ours when it names none).
      if (e instanceof HcError && e.kind === "invalid_params" && /\bat most\b/i.test(e.message)) {
        throw new TooLarge(bytes.byteLength, putLimit(e.message) ?? MAX_PUT_BYTES);
      }
      throw e;
    }
  }

  async exec(argv: string[], options: ExecOptions = {}): Promise<ExecResult> {
    const conn = await this.line.ready();
    const params: Record<string, unknown> = { argv: options.loginShell ? (loginArgv(await this.shell.get(), argv) ?? argv) : argv };
    if (options.cwd) params.cwd = options.cwd;
    if (options.timeoutS) params.timeout = options.timeoutS;
    if (options.env && Object.keys(options.env).length) params.env = options.env;
    const r = await conn.call<{ code: number | null; stdout: string; stderr: string }>("machine.exec", params);
    return { code: r.code ?? null, stdout: base64Text(r.stdout), stderr: base64Text(r.stderr) };
  }

  home(): Promise<string> {
    return this.homeDir.get();
  }

  async readFile(path: string): Promise<string | null> {
    const conn = await this.line.ready();
    try {
      return (await conn.call<{ text: string }>("file.read", { path })).text;
    } catch (e) {
      if (e instanceof HcError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async findPrograms(programs: readonly string[]): Promise<string[]> {
    if (!programs.length) return [];
    const r = await this.exec(findArgv(await this.shell.get(), programs), { timeoutS: 20 });
    return foundPrograms(r.stdout, programs);
  }

  async getDoc(name: string): Promise<Doc> {
    const conn = await this.line.ready();
    const r = await conn.call<{ value: unknown; version: number }>("doc.get", { name });
    return { value: r.value ?? null, version: r.version };
  }

  async setDoc(name: string, value: unknown, version: number): Promise<number> {
    const conn = await this.line.ready();
    try {
      return (await conn.call<{ version: number }>("doc.set", { name, value, version })).version;
    } catch (e) {
      if (e instanceof HcError && e.kind === "conflict") throw new DocConflict(name, e.message);
      throw e;
    }
  }

  close(): void {
    this.line.close();
  }

  /** @internal */
  local(terminal: string): string {
    const prefix = `${this.box}/`;
    return terminal.startsWith(prefix) ? terminal.slice(prefix.length) : terminal;
  }

  /** @internal */
  qualify(address: string): TerminalAddress {
    return `${this.box}/${address}`;
  }

  /** @internal */
  info(t: HcTerminal): TerminalInfo {
    return {
      address: this.qualify(t.address),
      name: t.name ?? null,
      state: t.state === "finished" ? "finished" : "live",
      size: { cols: t.cols, rows: t.rows },
      pid: typeof t.pid === "number" ? t.pid : null,
      foreground: foreground(t.foreground),
      reason: typeof t.reason === "string" ? t.reason : null,
      exitCode: typeof t.exit_code === "number" ? t.exit_code : null,
      status: programStatus(t.status),
      parent: typeof t.parent === "string" && t.parent ? this.qualify(t.parent) : null,
      argv: Array.isArray(t.argv) && t.argv.every((a) => typeof a === "string") ? startedProgram(t.argv as string[]) : null,
      labels: isRecord(t.labels) ? Object.fromEntries(Object.entries(t.labels).filter((l): l is [string, string] => typeof l[1] === "string")) : {},
    };
  }

  private keepalive(conn: HcConnection): void {
    void openEvents(conn, () => {}).catch(() => {});
  }
}

/** A tile's terminal link, kept across drops of the line. */
class LiveTerminalLink implements TerminalLink {
  private conn!: HcConnection;
  private channel = -1;
  private ended = false;
  private detaching: (() => void) | null = null;
  private connected = false;
  /** Set while reattaching: `onReattached` goes out before the first paint's bytes. */
  private announce = false;

  constructor(
    private readonly rt: HcBoxRuntime,
    readonly address: TerminalAddress,
    private size: Size,
    private readonly handlers: AttachHandlers,
    private readonly forget: () => void,
    private readonly history: number,
  ) {}

  async open(conn: HcConnection, resumed: boolean): Promise<void> {
    const params: Record<string, unknown> = { terminal: this.rt.local(this.address), cols: this.size.cols, rows: this.size.rows };
    if (resumed) params.resumed = true;
    else if (this.history > 0) params.history = this.history;
    const result = await conn.call<{ channel: number }>("terminal.attach", params, {
      onData: (bytes) => {
        this.announced();
        this.handlers.onData(bytes);
      },
      onClose: (reason) => {
        // A dropped line suspends instead (see suspend); hc's own CLOSE ends the terminal link.
        if (reason.reason === "connection_lost") return;
        this.end(reason);
      },
    });
    this.conn = conn;
    this.channel = result.channel;
    this.connected = true;
  }

  suspend(): void {
    if (this.ended || !this.connected) return;
    this.connected = false;
    this.announce = false;
    if (this.detaching) this.end({ reason: "detached" });
    else this.handlers.onReconnecting?.();
  }

  async reattach(conn: HcConnection): Promise<void> {
    if (this.ended || this.connected) return;
    this.announce = true;
    try {
      await this.open(conn, true);
      this.announced();
    } catch (e) {
      if (!(e instanceof HcError) || e.kind === "closed" || e.kind === "timeout") return; // the line went again; the next one retries
      this.end({ reason: e.kind }); // not_found, finished, unavailable: the terminal is gone or not attachable
    }
  }

  private announced(): void {
    if (!this.announce) return;
    this.announce = false;
    this.handlers.onReattached?.();
  }

  end(reason: Record<string, unknown>): void {
    if (this.ended) return;
    this.ended = true;
    this.connected = false;
    this.forget();
    this.detaching?.();
    this.handlers.onEnd({
      reason: typeof reason.reason === "string" ? reason.reason : "unknown",
      exitCode: typeof reason.exit_code === "number" ? reason.exit_code : null,
    });
  }

  private live(): boolean {
    return !this.ended && !this.detaching && this.connected;
  }

  input(data: string | Uint8Array): void {
    if (this.live()) this.conn.send(this.channel, Kind.DATA, typeof data === "string" ? enc.encode(data) : data);
  }

  resize(size: Size): void {
    this.size = size;
    if (this.live()) this.conn.send(this.channel, Kind.RESIZE, grid(size.cols, size.rows));
  }

  consumed(bytes: number): void {
    if (this.live() && bytes > 0) this.conn.send(this.channel, Kind.CREDIT, u32(bytes));
  }

  detach(): Promise<void> {
    if (this.ended || this.detaching) return Promise.resolve();
    if (!this.connected) {
      this.end({ reason: "detached" });
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const conn = this.conn;
      const channel = this.channel;
      const timer = setTimeout(() => {
        conn.dropStream(channel);
        this.end({ reason: "detached" });
      }, DETACH_TIMEOUT_MS);
      this.detaching = () => {
        clearTimeout(timer);
        resolve();
      };
      conn.send(channel, Kind.CLOSE);
    });
  }
}

/** One watcher's event subscription, opened again on each new connection. */
class Watcher {
  private generation = 0;
  private stopped = false;
  private snapshotted = false;
  /** The open subscription, closed again by `stop`. */
  private open: { conn: HcConnection; channel: number } | null = null;

  constructor(
    private readonly rt: HcBoxRuntime,
    private readonly handlers: WatchHandlers,
  ) {}

  async subscribe(conn: HcConnection, why: SnapshotReason): Promise<void> {
    if (this.stopped) return;
    const gen = ++this.generation;
    const current = () => gen === this.generation && !this.stopped;
    let seq = Infinity; // nothing counts until the snapshot is in
    const held: unknown[] = [];
    const onMessage = (msg: unknown) => {
      if (!current()) return;
      if (seq === Infinity) {
        held.push(msg);
        return;
      }
      this.onMessage(msg, (s) => (seq = s), () => seq);
    };
    let snap: SubscribeResult;
    try {
      snap = await openEvents(conn, onMessage);
    } catch {
      return; // the line went; the next connection resubscribes
    }
    const channel = typeof snap.channel === "number" ? snap.channel : -1;
    if (!current()) {
      if (channel >= 0) conn.send(channel, Kind.CLOSE);
      return;
    }
    if (channel >= 0) this.open = { conn, channel };
    seq = snap.seq;
    // A watcher added while the line was down still starts with "subscribed".
    this.handlers.onSnapshot(snap.terminals.map((t) => this.rt.info(t)), this.snapshotted ? why : "subscribed");
    this.snapshotted = true;
    for (const m of held.splice(0)) this.onMessage(m, (s) => (seq = s), () => seq);
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    if (this.open && !this.open.conn.ended) this.open.conn.send(this.open.channel, Kind.CLOSE);
    this.open = null;
  }

  private onMessage(msg: unknown, setSeq: (s: number) => void, getSeq: () => number): void {
    if (!isRecord(msg) || !isRecord(msg.params)) return;
    const p = msg.params;
    if (msg.method === "missed") {
      if (typeof p.seq !== "number" || !Array.isArray(p.terminals)) return;
      setSeq(p.seq);
      this.handlers.onSnapshot((p.terminals as HcTerminal[]).map((t) => this.rt.info(t)), "missed");
      return;
    }
    if (msg.method !== "event") return;
    // Events already in the latest snapshot are dropped.
    if (typeof p.seq === "number") {
      if (p.seq <= getSeq()) return;
      setSeq(p.seq);
    }
    const e = this.event(p);
    if (e) this.handlers.onEvent(e);
  }

  private event(p: Record<string, unknown>): BoxEvent | null {
    const data = isRecord(p.data) ? p.data : {};
    if (p.type === "doc") {
      if (typeof p.machine === "string" || typeof data.name !== "string" || typeof data.version !== "number") return null;
      return { type: "doc", name: data.name, version: data.version };
    }
    if (typeof p.terminal !== "string") return null;
    const address = this.rt.qualify(p.terminal);
    switch (p.type) {
      case "created":
      case "restarted":
        return isTerminal(data) ? { type: p.type, terminal: this.rt.info(data) } : null;
      case "finished":
        return {
          type: "finished",
          address,
          reason: typeof data.reason === "string" ? data.reason : null,
          exitCode: typeof data.exit_code === "number" ? data.exit_code : null,
        };
      case "removed":
        return { type: "removed", address };
      case "size":
        return typeof data.cols === "number" && typeof data.rows === "number" ? { type: "size", address, size: { cols: data.cols, rows: data.rows } } : null;
      case "title":
        return typeof data.title === "string" ? { type: "title", address, title: data.title } : null;
      case "status":
        return { type: "status", address, status: programStatus(data.status) };
      case "foreground":
        return { type: "foreground", address, foreground: foreground(p.data) };
      default:
        return null;
    }
  }
}

/**
 * `events.subscribe` on `conn`: its JSON lines go to `onMessage`, and every byte read is credited
 * back at once, so events never pile up behind credit (a stalled line still brings `missed`).
 */
async function openEvents(conn: HcConnection, onMessage: (msg: unknown) => void): Promise<SubscribeResult> {
  const dec = new TextDecoder();
  let partial = "";
  let channel = -1;
  let owed = 0;
  const result = await conn.call<SubscribeResult>(
    "events.subscribe",
    {},
    {
      onData: (bytes) => {
        if (channel === -1) owed += bytes.byteLength;
        else conn.send(channel, Kind.CREDIT, u32(bytes.byteLength));
        partial += dec.decode(bytes, { stream: true });
        if (partial.length > MAX_EVENT_LINE) partial = ""; // a broken line: hc's next `missed` or our resubscribe repairs it
        let nl: number;
        while ((nl = partial.indexOf("\n")) !== -1) {
          const line = partial.slice(0, nl);
          partial = partial.slice(nl + 1);
          if (!line.trim()) continue;
          try {
            onMessage(JSON.parse(line));
          } catch {}
        }
      },
      onClose: () => {},
    },
  );
  if (typeof result.channel === "number") {
    channel = result.channel;
    if (owed > 0) conn.send(channel, Kind.CREDIT, u32(owed));
  }
  return result;
}

/** hc's 7501 root record (`{state, app?, kind?, msg?, ...}`), or null. */
function programStatus(s: unknown): ProgramStatus | null {
  if (!isRecord(s) || typeof s.state !== "string") return null;
  const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
  return { state: s.state, app: text(s.app), kind: text(s.kind), message: text(s.msg) };
}

/** hc's foreground (its process group leader: `{pid, name, argv, cwd}`), as `{pid, name}`; null when unknown. */
function foreground(f: unknown): Foreground | null {
  return isRecord(f) && typeof f.pid === "number" ? { pid: f.pid, name: String(f.name) } : null;
}

const UNIT_BYTES: Record<string, number> = { b: 1, byte: 1, bytes: 1, kb: 1024, kib: 1024, mb: 1024 * 1024, mib: 1024 * 1024 };

/**
 * The limit in hc's refusal of a too large put, in bytes (hc's MB is MiB): "at most 8 MB per put".
 * hc's error has only its `kind` and a message, no field for the limit. Null when the message
 * names none, or doesn't say "at most" at all (another invalid_params).
 */
export function putLimit(message: string): number | null {
  const m = /\bat most\s+(\d+(?:\.\d+)?)\s*(bytes?|b|kib|kb|mib|mb)\b/i.exec(message);
  return m ? Math.floor(Number(m[1]) * UNIT_BYTES[m[2]!.toLowerCase()]!) : null;
}

function base64Text(b64: string): string {
  return Buffer.from(b64 ?? "", "base64").toString("utf8");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isTerminal(v: Record<string, unknown>): v is Record<string, unknown> & HcTerminal {
  return typeof v.address === "string" && typeof v.cols === "number" && typeof v.rows === "number";
}
