// One box's agent entries (ticket 27), kept current: `~/.config/shoji/box.json` read through the
// runtime adapter (`readFile`, hc's `file.read`) when the line comes up and every few seconds
// after (hc has no file watch: a poll of one small file), and the kinds the box's login shell
// finds when the file lists none. Detection runs once per connection. Built on the runtime
// adapter only; the parsing and starting rules are `agents.ts`.
import type { BoxRuntime } from "../runtime/runtime";
import { retryableOnce } from "../shared/once";
import { BOX_CONFIG_PATH, checkOf, choiceOf, DEFAULT_PROGRAMS, DETECTED_KINDS, detectedEntries, entryOfArgv, kindOfArgv, parseBoxConfig, startOf, type AgentChoice, type AgentEntry, type AgentStart, type BoxConfig, type EntryKind, type KindPrograms, type NamedStart } from "./agents";

export interface BoxAgentsOptions {
  /** The program each kind runs when an entry gives none (`SHOJI_AGENTS`); default `claude`, `pi`. */
  programs?: Partial<KindPrograms>;
  /** Ask the login shell which kinds it finds (default true); off, a box without a list offers every kind (`SHOJI_AGENTS`, tests). */
  detect?: boolean;
  /** How often the file is read again while the line is up (ms, default 5000). */
  pollMs?: number;
}

/** What `BoxSpaces` needs of the box's entries. */
export interface AgentStarter {
  /** How a space's entry, or one chosen in the + tile dialog, starts, by name; null when the box doesn't list it. */
  start(name: string): Promise<AgentStart | null>;
  /** The kind of the entry `name`; null when the box doesn't list it. */
  entryKind(name: string): EntryKind | null;
  /** The kind a terminal runs, from its argv (`kindOfArgv`); null: not an agent. */
  kindOf(argv: readonly string[] | null): EntryKind | null;
  /** The one entry a terminal can be running, from its argv (`entryOfArgv`); null when that can't be told. */
  entryOf(argv: readonly string[] | null): string | null;
}

export class BoxAgents implements AgentStarter {
  private config: BoxConfig = { agents: null, problem: null };
  /** The file's text as last read (null: none); undefined before the first read. */
  private text: string | null | undefined = undefined;
  private readProblem: string | null = null;
  /** This connection's detection: asked once, again after a reconnect or a failed ask. */
  private readonly detected = retryableOnce(() => this.findKinds());
  /** The box's home once known, for `kindOf`, which can't wait for it. */
  private homeNow: string | null = null;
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
      this.detected.reset();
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
    return this.config.agents ?? this.detectedNow;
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

  entryKind(name: string): EntryKind | null {
    return this.entries().find((e) => e.name === name)?.kind ?? null;
  }

  /** How each claude entry's account is checked (ticket 28, `checkOf`): the argv before `auth status`, and its env. */
  async claudeChecks(): Promise<NamedStart[]> {
    await this.ready;
    const home = await this.rt.home();
    return this.entries()
      .filter((e) => e.kind === "claude")
      .map((e) => ({ name: e.name, start: checkOf(e, home, this.programs) }));
  }

  kindOf(argv: readonly string[] | null): EntryKind | null {
    const home = this.homeNow ?? "~";
    const starts = this.entries().map((e) => ({ kind: e.kind, argv: startOf(e, home, this.programs).argv }));
    return kindOfArgv(argv, [...starts, ...DETECTED_KINDS.map((k) => ({ kind: k, argv: this.programs[k] }))]);
  }

  entryOf(argv: readonly string[] | null): string | null {
    const home = this.homeNow ?? "~";
    return entryOfArgv(argv, this.entries().map((e) => ({ name: e.name, start: startOf(e, home, this.programs) })));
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
      this.homeNow = await this.rt.home();
      text = await this.rt.readFile(`${this.homeNow}/${BOX_CONFIG_PATH}`);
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
    // A failed ask (the line dropped) is asked again next time.
    return this.detected.get().catch(() => this.detectedNow);
  }

  private async findKinds(): Promise<AgentEntry[]> {
    const program = (k: (typeof DETECTED_KINDS)[number]) => this.programs[k][0]!;
    const found = await this.rt.findPrograms(DETECTED_KINDS.map(program));
    return detectedEntries(DETECTED_KINDS.filter((k) => found.includes(program(k))));
  }

  /** What subscribers see, to tell a real change from a re-read of the same. */
  private snapshot(): string {
    return JSON.stringify([this.entries(), this.problem()]);
  }
}
