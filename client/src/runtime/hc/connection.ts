// One framed connection to an hc core: a plain JSON-RPC `hello {"framed": true}`, then frames.
// Channel 0 carries JSON-RPC both ways; `terminal.attach` answers with a stream channel.
// Structure follows devswha/ovis server/herdr-core/connection.ts (MIT): one plain hello line,
// then framed bytes; frames on a channel whose call is not answered yet are held for it.
import { encodeFrame, FrameDecoder, Kind, type Frame } from "./frames";
import { openPipe, type Pipe, type Transport } from "./transport";

export const GENERATION = 1;
const CALL_TIMEOUT_MS = 15_000;

export class HcError extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
    this.name = "HcError";
  }
}

export interface Hello {
  version: string;
  core: { id: string; name: string };
  features: string[];
}

export interface StreamHandlers {
  onData(payload: Uint8Array): void;
  /** hc's JSON reason, or `{reason: "connection_lost"}` when the line went. */
  onClose(reason: Record<string, unknown>): void;
}

interface Pending {
  resolve(result: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
  stream?: StreamHandlers;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export class HcConnection {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private streams = new Map<number, StreamHandlers>();
  private early = new Map<number, Frame[]>();
  private dead: string | null = null;
  private decoder = new FrameDecoder();
  private endCbs: ((why: string) => void)[] = [];
  private heardAt = Date.now();
  private watchdog: ReturnType<typeof setInterval> | null = null;

  private constructor(private readonly pipe: Pipe) {}

  /**
   * `silenceMs`: end the connection when nothing at all arrives for this long. hc heartbeats every
   * 15 s on an event subscription, so with one open a silent line is a dead one (sleep, a network
   * change) even when ssh has not noticed yet.
   */
  static async open(transport: Transport, opts: { silenceMs?: number } = {}): Promise<{ conn: HcConnection; hello: Hello }> {
    const conn = new HcConnection(openPipe(transport));
    const hello = await conn.handshake();
    if (opts.silenceMs) conn.watch(opts.silenceMs);
    return { conn, hello };
  }

  /** Called once, when the connection ends for any reason, before its streams hear of it. */
  onEnd(cb: (why: string) => void): void {
    if (this.dead) cb(this.dead);
    else this.endCbs.push(cb);
  }

  get ended(): boolean {
    return this.dead !== null;
  }

  private watch(silenceMs: number): void {
    this.heardAt = Date.now();
    this.watchdog = setInterval(
      () => {
        if (Date.now() - this.heardAt > silenceMs) this.end(`no word from hc for ${Math.round(silenceMs / 1000)} s`);
      },
      Math.max(10, Math.min(1000, silenceMs / 4)),
    );
    this.watchdog.unref?.();
  }

  private handshake(): Promise<Hello> {
    return new Promise<Hello>((resolve, reject) => {
      let framed = false;
      let line = "";
      const timer = setTimeout(() => this.end(`hc did not answer hello within ${CALL_TIMEOUT_MS} ms`), CALL_TIMEOUT_MS);
      const fail = (why: string) => {
        clearTimeout(timer);
        reject(new HcError("closed", why));
      };
      this.pipe.onClose((why) => {
        if (!framed) fail(why);
        this.end(why);
      });
      this.pipe.onData((chunk) => {
        this.heardAt = Date.now();
        if (framed) return this.onBytes(chunk);
        const nl = chunk.indexOf(0x0a);
        line += dec.decode(nl === -1 ? chunk : chunk.subarray(0, nl), { stream: nl === -1 });
        if (nl === -1) return;
        framed = true;
        clearTimeout(timer);
        let msg: { result?: Hello & { generation?: number; framed?: boolean }; error?: { message?: string } };
        try {
          msg = JSON.parse(line);
        } catch {
          msg = { error: { message: `hc answered hello with ${line.slice(0, 200)}` } };
        }
        const r = msg.result;
        if (!r || r.generation !== GENERATION || r.framed !== true) {
          const why = msg.error?.message ?? `hc speaks generation ${r?.generation}, Shoji ${GENERATION}`;
          reject(new HcError("bad_hello", why));
          this.end(why);
          return;
        }
        resolve({ version: r.version, core: r.core, features: r.features ?? [] });
        if (nl + 1 < chunk.byteLength) this.onBytes(chunk.subarray(nl + 1));
      });
      this.pipe.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "hello", params: { generation: GENERATION, framed: true } }) + "\n"));
    });
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, stream?: StreamHandlers): Promise<T> {
    if (this.dead) return Promise.reject(new HcError("closed", this.dead));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HcError("timeout", `hc ${method} timed out`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as (r: unknown) => void, reject, timer, stream });
      this.send(0, Kind.DATA, enc.encode(JSON.stringify({ jsonrpc: "2.0", id, method, params })));
    });
  }

  send(channel: number, kind: number, payload?: Uint8Array): void {
    if (!this.dead) this.pipe.write(encodeFrame(channel, kind, payload));
  }

  /** Forget a stream locally (after this side's CLOSE was answered, or gave up waiting). */
  dropStream(channel: number): void {
    this.streams.delete(channel);
  }

  close(): void {
    this.end("closed by the client");
  }

  private onBytes(chunk: Uint8Array): void {
    let frames: Frame[];
    try {
      frames = this.decoder.push(chunk);
    } catch (e) {
      this.end((e as Error).message);
      return;
    }
    for (const f of frames) this.onFrame(f);
  }

  private onFrame(f: Frame): void {
    if (f.channel === 0) {
      if (f.kind === Kind.DATA) this.onMessage(f.payload);
      return;
    }
    const s = this.streams.get(f.channel);
    if (!s) {
      const held = this.early.get(f.channel) ?? [];
      held.push({ ...f, payload: f.payload.slice() });
      this.early.set(f.channel, held);
      return;
    }
    if (f.kind === Kind.DATA) s.onData(f.payload);
    else if (f.kind === Kind.CLOSE) {
      this.streams.delete(f.channel);
      s.onClose(parseReason(f.payload));
    }
  }

  private onMessage(payload: Uint8Array): void {
    let msg: { id?: number; result?: unknown; error?: { message?: string; data?: { kind?: string } } };
    try {
      msg = JSON.parse(dec.decode(payload));
    } catch {
      this.end("hc sent a message that is not JSON");
      return;
    }
    if (typeof msg.id !== "number") return; // notifications on channel 0: none expected in framed mode
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) {
      p.reject(new HcError(msg.error.data?.kind ?? "error", msg.error.message ?? "hc refused the call"));
      return;
    }
    const channel = (msg.result as { channel?: unknown } | null)?.channel;
    if (p.stream && typeof channel === "number") {
      this.streams.set(channel, p.stream);
      const held = this.early.get(channel) ?? [];
      this.early.delete(channel);
      p.resolve(msg.result);
      for (const f of held) this.onFrame(f);
      return;
    }
    p.resolve(msg.result);
  }

  private end(why: string): void {
    if (this.dead) return;
    this.dead = why;
    if (this.watchdog) clearInterval(this.watchdog);
    for (const cb of this.endCbs.splice(0)) cb(why);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new HcError("closed", why));
    }
    this.pending.clear();
    const streams = [...this.streams.values()];
    this.streams.clear();
    this.early.clear();
    for (const s of streams) s.onClose({ reason: "connection_lost" });
    this.pipe.kill();
  }
}

function parseReason(payload: Uint8Array): Record<string, unknown> {
  if (payload.byteLength === 0) return { reason: "detached" };
  try {
    const r: unknown = JSON.parse(dec.decode(payload));
    if (r && typeof r === "object" && !Array.isArray(r)) return r as Record<string, unknown>;
  } catch {}
  return { reason: "unknown" };
}
