// One box's agent entries (ticket 27), kept current: `~/.config/shoji/box.json` read through the
// runtime adapter (`readFile`, hc's `file.read`) when the line comes up and every few seconds
// after (hc has no file watch: a poll of one small file), and the kinds the box's login shell
// finds when the file lists none. Detection runs once per connection. Built on the runtime
// adapter only; the parsing and starting rules are `agents.ts`.
import type { BoxRuntime } from "../runtime/runtime";
import { BOX_CONFIG_PATH, choiceOf, DEFAULT_PROGRAMS, DETECTED_KINDS, detectedEntries, offeredEntries, parseBoxConfig, startOf, type AgentChoice, type AgentEntry, type AgentStart, type BoxConfig, type KindPrograms } from "./agents";

export interface BoxAgentsOptions {
  /** The program each kind runs when an entry gives none (`SHOJI_AGENTS`); default `claude`, `pi`. */
  programs?: Partial<KindPrograms>;
  /** Ask the login shell which kinds it finds (default true); off, a box without a list offers every kind (`SHOJI_AGENTS`, tests). */
  detect?: boolean;
  /** How often the file is read again while the line is up (ms, default 5000). */
  pollMs?: number;
}

/** Starts a space's or picker's entry by name; null when the box doesn't list it. What `BoxSpaces` needs. */
export interface AgentStarter {
  start(name: string): Promise<AgentStart | null>;
}

export class BoxAgents implements AgentStarter {
  private config: BoxConfig = { agents: null, problem: null };
  /** The file's text as last read (null: none); undefined before the first read. */
  private text: string | null | undefined = undefined;
  private readProblem: string | null = null;
  /** This connection's detection; null until asked, and again after a reconnect. */
  private detected: Promise<AgentEntry[]> | null = null;
  private detectedNow: AgentEntry[] = [];
  private loading: Promise<void> | null = null;
  private changeCbs = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopLink: () => void = () => {};
  private closed = false;
  private readonly programs: KindPrograms;
  private readonly detect: boolean;
  /** The first read (file, then detection if needed), done or failed. */
  readonly ready: Promise<void>;

  private constructor(
    private readonly rt: BoxRuntime,
    options: BoxAgentsOptions,
  ) {
    this.programs = { ...DEFAULT_PROGRAMS, ...options.programs };
    this.detect = options.detect ?? true;
    this.ready = this.load();
    this.stopLink = rt.onLink((state) => {
      if (state !== "connected" || this.closed) return;
      // A new connection: what the box has may have changed while it was down.
      this.detected = null;
      void this.load();
    });
    this.timer = setInterval(() => {
      if (this.rt.link === "connected") void this.load();
    }, options.pollMs ?? 5000);
  }

  static open(rt: BoxRuntime, options: BoxAgentsOptions = {}): BoxAgents {
    return new BoxAgents(rt, options);
  }

  /** What the box offers now, in order (shell besides, always). */
  entries(): AgentEntry[] {
    return offeredEntries(this.config, this.detectedNow);
  }

  /** What the window may see of them: never a command or env. Null until first read. */
  choices(): AgentChoice[] | null {
    return this.text === undefined ? null : this.entries().map((e) => choiceOf(e));
  }

  /** What is wrong with the box's file (or reading it), for the sidebar; null when nothing. */
  problem(): string | null {
    return this.config.problem ?? this.readProblem;
  }

  async start(name: string): Promise<AgentStart | null> {
    await this.ready;
    const entry = this.entries().find((e) => e.name === name);
    return entry ? startOf(entry, await this.rt.home(), this.programs) : null;
  }

  /** How each claude entry starts, for its account checks (ticket 28). */
  async claudeStarts(): Promise<{ name: string; start: AgentStart }[]> {
    await this.ready;
    const home = await this.rt.home();
    return this.entries()
      .filter((e) => e.kind === "claude")
      .map((e) => ({ name: e.name, start: startOf(e, home, this.programs) }));
  }

  /** Each change of the entries or the problem; returns an unsubscribe. */
  onChange(cb: () => void): () => void {
    this.changeCbs.add(cb);
    return () => this.changeCbs.delete(cb);
  }

  close(): void {
    this.closed = true;
    this.stopLink();
    if (this.timer) clearInterval(this.timer);
    this.changeCbs.clear();
  }

  /** Reads the file again (one read at a time), and detects when it lists nothing and this connection hasn't yet. */
  private load(): Promise<void> {
    this.loading ??= this.read().finally(() => (this.loading = null));
    return this.loading;
  }

  private async read(): Promise<void> {
    const before = this.snapshot();
    let text: string | null;
    try {
      text = await this.rt.readFile(`${await this.rt.home()}/${BOX_CONFIG_PATH}`);
      this.readProblem = null;
    } catch (e) {
      // The line went (the next connect reads it again), or the file can't be read: no list.
      text = null;
      this.readProblem = this.rt.link === "connected" ? `cannot read ~/${BOX_CONFIG_PATH}: ${(e as Error).message}` : this.readProblem;
    }
    const config = text === this.text ? this.config : parseBoxConfig(text);
    // Detected before the new config is taken, so no one sees a problem without its fallback.
    if (config.agents === null) this.detectedNow = await this.detectOnce();
    this.text = text;
    this.config = config;
    if (!this.closed && this.snapshot() !== before) for (const cb of this.changeCbs) cb();
  }

  private detectOnce(): Promise<AgentEntry[]> {
    if (!this.detect) return Promise.resolve(detectedEntries(DETECTED_KINDS));
    const program = (k: (typeof DETECTED_KINDS)[number]) => this.programs[k][0]!;
    this.detected ??= this.rt.findPrograms(DETECTED_KINDS.map(program)).then((found) => detectedEntries(DETECTED_KINDS.filter((k) => found.includes(program(k)))));
    const asked = this.detected;
    // A failed ask (the line dropped) is asked again next time.
    return asked.catch(() => {
      if (this.detected === asked) this.detected = null;
      return this.detectedNow;
    });
  }

  /** What subscribers see, to tell a real change from a re-read of the same. */
  private snapshot(): string {
    return JSON.stringify([this.entries(), this.problem()]);
  }
}
