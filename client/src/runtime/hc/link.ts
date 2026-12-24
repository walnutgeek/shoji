// The line to one box's hc, kept up: when a connection ends (killed ssh, a silent line, a core
// restart), or the first one can't be made (offline at startup), open a new one with backoff, 1 s
// doubling up to 10 s, the way step 1's Tunnel does. Whoever uses the line (re-)establishes its own
// state (subscriptions, terminal links) in `onUp`.
import type { LinkState } from "../runtime";
import { HcConnection, HcError } from "./connection";
import type { Transport } from "./transport";

export interface Backoff {
  firstMs: number;
  maxMs: number;
}

export interface LinkOptions {
  /** Reconnect delays. Default 1 s, doubling up to 10 s. */
  backoff?: Backoff;
  /**
   * End a connection that has sent nothing for this long (hc heartbeats every 15 s). Default 45 s,
   * matching ssh's ServerAliveInterval=15 × ServerAliveCountMax=3.
   */
  silenceMs?: number;
}

export const DEFAULT_BACKOFF: Backoff = { firstMs: 1000, maxMs: 10_000 };
export const DEFAULT_SILENCE_MS = 45_000;

/** The wait before the next attempt, given the previous wait (none before the first). */
export function backoffDelay(previous: number | undefined, b: Backoff): number {
  return previous === undefined ? b.firstMs : Math.min(previous * 2, b.maxMs);
}

export class HcLink {
  state: LinkState;
  /** Why the line is down, while reconnecting: the last attempt's failure, or what ended the connection. */
  problem: string | null = null;
  private upCbs: ((conn: HcConnection) => void)[] = [];
  private stateCbs: ((s: LinkState) => void)[] = [];
  private waiters: { resolve(c: HcConnection): void; reject(e: Error): void }[] = [];
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** The wait the pending retry was scheduled with, so one made early keeps the backoff going. */
  private retryDelay: number | undefined;

  private current: HcConnection | null = null;

  private constructor(
    private readonly transport: Transport,
    private readonly opts: Required<LinkOptions>,
    first: HcConnection | null,
  ) {
    this.state = first ? "connected" : "reconnecting";
    if (first) this.adopt(first);
  }

  /**
   * Makes the first attempt and resolves either way: connected, or reconnecting with the next
   * attempt scheduled (`onUp` then fires for the first connection too).
   */
  static async open(transport: Transport, opts: LinkOptions = {}): Promise<HcLink> {
    const full = { backoff: opts.backoff ?? DEFAULT_BACKOFF, silenceMs: opts.silenceMs ?? DEFAULT_SILENCE_MS };
    try {
      const { conn } = await HcConnection.open(transport, { silenceMs: full.silenceMs });
      return new HcLink(transport, full, conn);
    } catch (e) {
      const link = new HcLink(transport, full, null);
      link.problem = (e as Error).message;
      link.schedule(undefined);
      return link;
    }
  }

  /** The live connection now, or the next one; rejects once the link is closed. */
  ready(): Promise<HcConnection> {
    if (this.state === "connected") return Promise.resolve(this.current!);
    if (this.state === "closed") return Promise.reject(new HcError("closed", "the box's line is closed"));
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  /** The connection now, whatever its state (for sends that may be dropped); null before the first. */
  get conn(): HcConnection | null {
    return this.current;
  }

  /** Each new connection after a drop, and the first one if it came only after retrying. */
  onUp(cb: (conn: HcConnection) => void): void {
    this.upCbs.push(cb);
  }

  onState(cb: (s: LinkState) => void): () => void {
    this.stateCbs.push(cb);
    return () => {
      this.stateCbs = this.stateCbs.filter((c) => c !== cb);
    };
  }

  close(): void {
    if (this.state === "closed") return;
    if (this.retry) clearTimeout(this.retry);
    this.setState("closed");
    for (const w of this.waiters.splice(0)) w.reject(new HcError("closed", "the box's line is closed"));
    this.current?.close();
  }

  private adopt(conn: HcConnection): void {
    this.current = conn;
    conn.onEnd((why) => {
      if (this.state !== "connected" || conn !== this.current) return;
      this.problem = why;
      this.setState("reconnecting");
      this.schedule(undefined);
    });
  }

  private schedule(previous: number | undefined): void {
    const delay = backoffDelay(previous, this.opts.backoff);
    this.retryDelay = delay;
    this.retry = setTimeout(() => void this.attempt(delay), delay);
  }

  /** While waiting out the backoff: the next attempt now (something it needed was just installed). */
  retryNow(): void {
    if (this.state !== "reconnecting" || !this.retry) return;
    clearTimeout(this.retry);
    this.retry = null;
    void this.attempt(this.retryDelay ?? this.opts.backoff.firstMs);
  }

  private async attempt(delay: number): Promise<void> {
    this.retry = null;
    let conn: HcConnection;
    try {
      ({ conn } = await HcConnection.open(this.transport, { silenceMs: this.opts.silenceMs }));
    } catch (e) {
      if (this.state !== "reconnecting") return;
      this.problem = (e as Error).message;
      this.schedule(delay);
      return;
    }
    if (this.state !== "reconnecting" || conn.ended) {
      conn.close();
      if (this.state === "reconnecting") this.schedule(delay);
      return;
    }
    this.adopt(conn);
    this.problem = null;
    this.setState("connected");
    for (const cb of this.upCbs) cb(conn);
    for (const w of this.waiters.splice(0)) w.resolve(conn);
  }

  private setState(s: LinkState): void {
    this.state = s;
    for (const cb of [...this.stateCbs]) cb(s);
  }
}
