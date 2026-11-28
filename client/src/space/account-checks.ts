// One box's claude accounts (ticket 28), kept current: each claude entry is checked when the line
// comes up, every 10 minutes while it is up, and when the picker opens if its last check is over a
// minute old. A check runs the entry's program as `<program> auth status` and, when logged in,
// `<program> -p /usage`, on the box through its login shell with the entry's env (as the agent
// itself starts), one check at a time per box. `/usage` makes no model request (it reads the
// plan's usage endpoint), but that endpoint is rate limited: hence the schedule. Built on the
// runtime adapter only; reading the output is `claude-account.ts`.
//
// A reading holds the account's email: it goes to the window for the picker, and nowhere else.
// Nothing here logs a reading or a command's output.
import type { BoxRuntime } from "../runtime/runtime";
import type { AgentStart } from "./agents";
import { readingOf, type AccountReading } from "./claude-account";

/** The box's claude entries and how each starts (`BoxAgents`). */
export interface AccountSource {
  claudeStarts(): Promise<{ name: string; start: AgentStart }[]>;
  /** The entries changed; returns an unsubscribe. */
  onChange(cb: () => void): () => void;
}

export interface AccountChecksOptions {
  /** How often every entry is checked again while the line is up (ms, default 10 minutes). */
  everyMs?: number;
  /** The picker opening checks only readings older than this (ms, default a minute). */
  freshMs?: number;
}

const AUTH_TIMEOUT_S = 20;
const USAGE_TIMEOUT_S = 60;

export class AccountChecks {
  private readingsNow = new Map<string, AccountReading>();
  /** Entry names waiting for a check, in order; `running` is the one being checked. */
  private queue: string[] = [];
  private running: string | null = null;
  private changeCbs = new Set<() => void>();
  private timer: ReturnType<typeof setInterval>;
  private stops: (() => void)[] = [];
  private closed = false;
  private readonly freshMs: number;

  private constructor(
    private readonly rt: Pick<BoxRuntime, "exec" | "link" | "onLink">,
    private readonly source: AccountSource,
    options: AccountChecksOptions,
  ) {
    this.freshMs = options.freshMs ?? 60_000;
    this.stops.push(rt.onLink((state) => state === "connected" && this.checkAll()));
    this.stops.push(source.onChange(() => void this.entriesChanged()));
    this.timer = setInterval(() => this.checkAll(), options.everyMs ?? 10 * 60_000);
    this.checkAll();
  }

  static open(rt: Pick<BoxRuntime, "exec" | "link" | "onLink">, source: AccountSource, options: AccountChecksOptions = {}): AccountChecks {
    return new AccountChecks(rt, source, options);
  }

  /** The entry's latest reading; null before its first check. */
  reading(name: string): AccountReading | null {
    return this.readingsNow.get(name) ?? null;
  }

  /** The picker opened: entries not checked in the last minute are checked again. */
  opened(): void {
    void this.enqueue((name) => {
      const r = this.readingsNow.get(name);
      return !r || Date.now() - r.at > this.freshMs;
    });
  }

  /** A reading changed; returns an unsubscribe. */
  onChange(cb: () => void): () => void {
    this.changeCbs.add(cb);
    return () => this.changeCbs.delete(cb);
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    for (const stop of this.stops) stop();
    this.changeCbs.clear();
    this.queue = [];
  }

  private checkAll(): void {
    void this.enqueue(() => true);
  }

  /** Entries came or went: new ones are checked, gone ones forgotten. */
  private async entriesChanged(): Promise<void> {
    const names = await this.names();
    let changed = false;
    for (const name of [...this.readingsNow.keys()]) {
      if (!names.includes(name)) changed = this.readingsNow.delete(name) || changed;
    }
    this.queue = this.queue.filter((n) => names.includes(n));
    if (changed) this.changed();
    await this.enqueue((name) => !this.readingsNow.has(name));
  }

  private async names(): Promise<string[]> {
    try {
      return (await this.source.claudeStarts()).map((s) => s.name);
    } catch {
      return [];
    }
  }

  /** Queues the entries `want` picks (none already waiting or being checked), while the line is up. */
  private async enqueue(want: (name: string) => boolean): Promise<void> {
    if (this.closed || this.rt.link !== "connected") return;
    for (const name of await this.names()) {
      if (want(name) && name !== this.running && !this.queue.includes(name)) this.queue.push(name);
    }
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.running !== null) return;
    while (!this.closed && this.queue.length && this.rt.link === "connected") {
      const name = this.queue.shift()!;
      this.running = name;
      try {
        await this.check(name);
      } finally {
        this.running = null;
      }
    }
  }

  private async check(name: string): Promise<void> {
    // Its start as of now: the file may have changed since it was queued.
    const entry = (await this.source.claudeStarts().catch(() => [])).find((s) => s.name === name);
    const program = entry?.start.argv[0];
    if (!entry || !program) return;
    const options = { loginShell: true, env: entry.start.env };
    // A failed exec: if the line dropped, the next connect checks again, so what was read stays;
    // anything else reads as unknown (no usage, or no account).
    const run = (args: string[], timeoutS: number) => this.rt.exec([program, ...args], { ...options, timeoutS }).catch(() => (this.rt.link === "connected" ? null : undefined));
    const auth = await run(["auth", "status"], AUTH_TIMEOUT_S);
    if (auth === undefined) return;
    const loggedIn = auth !== null && readingOf(0, auth, null).auth?.loggedIn === true;
    const usage = loggedIn ? await run(["-p", "/usage"], USAGE_TIMEOUT_S) : null;
    if (usage === undefined) return;
    const reading: AccountReading = auth ? readingOf(Date.now(), auth, usage) : { at: Date.now(), auth: null, usage: [] };
    if (this.closed || !(await this.names()).includes(name)) return;
    this.readingsNow.set(name, reading);
    this.changed();
  }

  private changed(): void {
    for (const cb of this.changeCbs) cb();
  }
}
